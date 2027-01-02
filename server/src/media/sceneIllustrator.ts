import type { Character } from '@rpg/shared';
import type { AIProvider } from '../ai/types.js';
import type { GameDatabase, VisualCanon } from '../db/database.js';
import { normalizeText } from '../engine/transactions.js';
import { readWhereabouts } from '../world/whereabouts.js';
import type { ImageGenerator, SceneReference } from './imageGenerator.js';
import { briefLook, describeLook, fallbackTranslatePortraitPrompt } from './portraitPrompt.js';
import { resolveVisualStyle } from './visualStyle.js';

/** Com mais gente que isto, o modelo mistura um com o outro. */
const MAX_VISIBLE = 4;
const MAX_CANON = 30;

/** Enquadramentos. Sem um escolhido para a ação, o modelo de imagem volta sempre ao retrato de frente. */
const SHOTS = {
  side_full_body: 'Full-body shot from the side, the whole movement visible',
  from_behind: 'Shot from behind the character, showing what is in front',
  low_angle: 'Low angle full-body shot',
  high_angle: 'High angle shot looking down at the whole action',
  over_shoulder: 'Over-the-shoulder shot of two people facing each other',
  wide: 'Wide shot, full-body figures inside the place',
  close_detail: 'Close shot of the hands and the object',
} as const;
type Shot = keyof typeof SHOTS;
const isShot = (v: unknown): v is Shot => typeof v === 'string' && v in SHOTS;

interface Seen {
  name: string;
  /** O que o corpo faz, começando pelo verbo. */
  does: string;
  /** Só para quem ainda não tem descrição. */
  look: string;
}

interface SceneReading {
  shots: Shot[];
  seen: Seen[];
  effect: string;
  placeLook: string;
}

export interface ScenePrompt {
  prompt: string;
  /** O mesmo momento em poucas palavras, para os modelos que perdem a ação em pedidos longos. */
  brief?: string;
  /** Retratos dos heróis na cena, para os modelos que aceitam imagem de referência. */
  references?: SceneReference[];
}

/** O que define a aparência. Se mudar na ficha, a descrição guardada é refeita. */
function lookSource(c: Character): string {
  return [c.race, c.archetype, c.appearance].join('|');
}

export function visibleCondition(c: Character): string {
  if (c.conditions.some((x) => normalizeText(x).startsWith('mort'))) return 'dead, lying on the ground';
  if (c.hpCurrent <= 0) return 'unconscious, lying on the ground';
  return c.hpCurrent <= c.hpMax / 3 ? 'badly wounded' : '';
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function parseReading(raw: string): SceneReading | undefined {
  try {
    const data = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? '') as Record<string, unknown>;
    const seen = (Array.isArray(data.seen) ? (data.seen as Array<Record<string, unknown> | null>) : [])
      .map((p) => ({ name: text(p?.name, 80), does: text(p?.does, 220).replace(/[.\s]+$/, ''), look: text(p?.look, 160) }))
      .filter((p) => p.name);
    const effect = text(data.effect, 160).replace(/[.\s]+$/, '');
    if (!effect && !seen.some((p) => p.does)) return undefined;
    return { shots: (Array.isArray(data.shots) ? data.shots : [data.shots]).filter(isShot), seen, effect, placeLook: text(data.placeLook, 160) };
  } catch {
    return undefined;
  }
}

/** Mantém a primeira descrição de cada nome, para a mesma pessoa ou lugar não mudar de cara. */
function remember(known: Record<string, string>, fresh: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries({ ...fresh, ...known }).slice(-MAX_CANON));
}

const SYSTEM = `You are the art director of an RPG. From what happens in the scene, choose ONE instant a camera could capture and describe it in ENGLISH.
Return ONLY JSON:
{"seen":[{"name":"exact name","does":"12 to 22 words, starting with an action verb: what the body does, which hand or foot, what is held, toward what","look":"only for NEEDS LOOK: age, build, hair, clothes; max 14 words"}],"effect":"the one visible result of the action, max 14 words","shots":["best shot","second best"],"placeLook":"only for NEEDS LOOK: indoors or outdoors, kind of place, materials, light; max 14 words"}
Shots: ${Object.keys(SHOTS).join(', ')}.
Players wait for this answer: compact JSON, no extra text.
RULES:
- The instant is the strongest movement or the thing that changes. When the text only has waiting, silence or fear, show the body language of it: leaning, recoiling, reaching out, looking over the shoulder.
- Only what can be seen. Leave out sounds, smells, cold, thoughts, and words such as "waits", "feels", "refuses", "answers".
- "seen": the one who acts first, then everyone else who is in that place, each with an own movement. Only people and creatures the text shows there. Never add anyone.
- An object is called by what it is, in English, never by its Portuguese name. Equipment marked as equipped is in the hands when the action uses it; what hangs from a belt stays there.
- "look" is permanent appearance: no action, no pose, nothing held.
- A dead, unconscious or wounded character must be shown that way.`;

/** A IA às vezes encurta um nome. Volta ao nome completo quando só uma pessoa pode ser. */
function fullName(name: string, names: string[]): string {
  const words = (n: string) => normalizeText(n).split(' ');
  const exact = names.find((k) => normalizeText(k) === normalizeText(name));
  const close = names.filter((k) => words(name).every((w) => words(k).includes(w)));
  return exact ?? (close.length === 1 ? close[0] : name);
}

/** Nome próprio não diz nada ao modelo de imagem, e às vezes diz outra coisa: "Três-Velas" desenha velas. */
function withoutNames(s: string, tags: Array<{ name: string; tag: string }>): string {
  const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let out = s;
  for (const { name, tag } of tags) {
    const words = [...new Set(name.split(/[\s-]+/))].filter((w) => w.length > 2 && w[0] !== w[0].toLowerCase()).map(escape);
    const any = words.length > 0 ? `(?:${words.join('|')})` : escape(name);
    const whole = `${escape(name)}|${any}(?:[\\s-]+${any})*`;
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${whole})(?![\\p{L}\\p{N}])`, 'gu'), tag);
  }
  return out.replace(/\b(?:the|a|an) the\b/gi, 'the');
}

/** Como chamar alguém na imagem: o começo da descrição, que diz idade, povo e gênero. */
function tagOf(look: string, taken: string[]): string {
  const [head, ...rest] = look.split(',').map((x) => x.trim()).filter(Boolean);
  const first = `the ${(head ?? 'person').replace(/^(?:an?|the)\s+/i, '').split(' ').slice(0, 7).join(' ')}`;
  return taken.includes(first) && rest[0] ? `${first} with ${rest[0].replace(/^with\s+/i, '')}` : first;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Lê a cena e monta o pedido: enquadramento e ação primeiro, depois quem está nela, o lugar e o estilo. */
export async function buildScenePrompt(
  db: GameDatabase,
  campaignId: string,
  narration: string,
  llm?: { provider: AIProvider; model: string },
  drawn?: Pick<ImageGenerator, 'portraitOrigin'>
): Promise<ScenePrompt> {
  const camp = db.getCampaignById(campaignId);
  const party = db.listCharacters(campaignId);
  const canon = db.getVisualCanon(campaignId);
  const where = readWhereabouts(db, campaignId);
  const same = (a: string, b: string) => normalizeText(a) === normalizeText(b);
  const findKnown = (known: Record<string, string>, name: string) =>
    Object.entries(known).find(([n]) => same(n, name))?.[1];
  const hero = (n: string) => party.find((c) => same(c.name, n));
  const isAway = (n: string) => Object.keys(where.away).some((x) => same(x, n));

  /** O retrato só vale como fonte se foi desenhado para a aparência que está na ficha. */
  const portrait = (c: Character) => {
    const origin = c.portraitUrl ? drawn?.portraitOrigin?.(c.portraitUrl) : undefined;
    return origin && same(origin.appearance, c.appearance) ? origin : undefined;
  };
  const knownLook = (c: Character) =>
    portrait(c)?.look ?? (canon.characters[c.id]?.source === lookSource(c) ? canon.characters[c.id].look : undefined);

  const around = where.here.filter((n) => !hero(n) && !isAway(n));
  const npcs = db.listNPCs(campaignId);
  const placeKnown = findKnown(canon.places, where.place);
  const heroes = party.filter((c) => !isAway(c.name));

  const read = async (): Promise<SceneReading | undefined> => {
    if (!llm) return undefined;
    const roster = heroes.map((c) => {
      const gear = c.inventory.filter((i) => i.equipped).map((i) => i.name).join(', ');
      return [`- ${c.name}: ${c.race}, ${c.archetype}`, gear && `equipped: ${gear}`, visibleCondition(c)].filter(Boolean).join('; ');
    });
    const folk = around.map((n) => {
      const npc = npcs.find((x) => same(x.name, n));
      return `- ${n}: ${findKnown(canon.others, n) ?? `NEEDS LOOK (${text([npc?.role, npc?.publicSummary].filter(Boolean).join('. '), 200)})`}`;
    });
    const met = Object.entries(canon.others).filter(([n]) => !isAway(n) && !around.some((x) => same(x, n)));
    try {
      const res = await llm.provider.generate({
        model: llm.model,
        temperature: 0.2,
        signal: AbortSignal.timeout(20_000),
        messages: [
          { role: 'system', content: SYSTEM },
          {
            role: 'user',
            content: [
              `Theme: ${camp?.theme ?? ''}`,
              `Place: ${where.place}: ${placeKnown ?? 'NEEDS LOOK'}`,
              ...(camp?.contentLimits ? [`NEVER depict: ${camp.contentLimits}`] : []),
              `Player characters:\n${roster.join('\n') || '(none)'}`,
              ...(folk.length ? [`People near them:\n${folk.join('\n')}`] : []),
              ...(met.length ? [`People and creatures already described: ${met.map(([n]) => n).join(', ')}. Any other one NEEDS LOOK.`] : []),
              ...(Object.keys(where.away).length ? [`In another place, not visible: ${Object.keys(where.away).join(', ')}`] : []),
              `What happens:\n${narration.slice(-2500)}`,
              'JSON only, every value in ENGLISH, names as they are.',
            ].join('\n'),
          },
        ],
      });
      const reading = parseReading(res.text || '');
      const names = [...new Set([...party.map((c) => c.name), ...around, ...Object.keys(canon.others), ...Object.keys(where.away)])];
      return reading && { ...reading, seen: reading.seen.map((p) => ({ ...p, name: fullName(p.name, names) })) };
    } catch {
      // Sem a leitura da IA, a própria narração descreve a cena.
      return undefined;
    }
  };
  /** Pergunta à parte e só uma vez por aparência: junto com a cena, a IA misturava a pessoa com o momento. */
  const describe = async (c: Character): Promise<[string, string]> => {
    const fresh = knownLook(c) ?? (llm ? await describeLook({ ...c, theme: camp?.theme }, llm).catch(() => undefined) : undefined);
    return [c.id, fresh ?? ''];
  };
  const [reading, described] = await Promise.all([read(), Promise.all(heroes.map(describe)).then((l) => new Map(l))]);

  const mentioned = ` ${normalizeText(narration)} `;
  const seen: Seen[] = (reading?.seen ?? heroes.filter((c) => mentioned.includes(` ${normalizeText(c.name)} `)).map((c) => ({ name: c.name, does: '', look: '' })))
    .filter((p, i, all) => !isAway(p.name) && all.findIndex((x) => same(x.name, p.name)) === i)
    .slice(0, MAX_VISIBLE);

  const references: SceneReference[] = [];
  const tags: Array<{ name: string; tag: string }> = [];
  const shown = seen.map((p) => {
    const c = hero(p.name);
    const look = c ? described.get(c.id) || fallbackTranslatePortraitPrompt(c, false) : findKnown(canon.others, p.name) ?? p.look;
    const tag = look ? tagOf(look, tags.map((t) => t.tag)) : 'another person';
    tags.push({ name: p.name, tag });
    if (c && portrait(c)) references.push({ url: c.portraitUrl!, who: tag });
    return { ...p, look, tag, state: c ? visibleCondition(c) : '' };
  });
  const plain = (s: string) => withoutNames(s, tags).replace(/[.\s]+$/, '');
  const placeLook = placeKnown ?? reading?.placeLook ?? '';
  const options = reading?.shots.length ? reading.shots : (['wide'] as Shot[]);
  const shot = options.find((s) => s !== canon.lastShot) ?? options[0];

  if (reading) {
    // Relido agora: outra cena pode ter registrado algo enquanto a IA respondia.
    const latest = db.getVisualCanon(campaignId);
    const met = reading.seen.filter((p) => p.look && !hero(p.name) && !findKnown(latest.others, p.name)).map((p) => [p.name, p.look]);
    const looks = heroes.filter((c) => described.get(c.id)).map((c) => [c.id, { source: lookSource(c), look: described.get(c.id)! }]);
    db.saveVisualCanon(campaignId, {
      characters: { ...latest.characters, ...Object.fromEntries(looks) },
      places: where.place && placeLook && !findKnown(latest.places, where.place) ? remember(latest.places, { [where.place]: placeLook }) : latest.places,
      others: remember(latest.others, Object.fromEntries(met)),
      lastShot: shot,
    });
  }

  const told = reading ? '' : plain(text(narration.slice(-350), 350));
  const doing = shown.filter((p) => p.does).map((p) => ({ ...p, does: plain(p.does.replace(/^(?:he|she|they|it)\s+/i, '')) }));
  const effect = plain(reading?.effect ?? '');
  const setting = placeLook ? `Setting: ${placeLook}` : '';
  const join = (parts: string[]) => parts.filter(Boolean).map(capital).join('. ');
  return {
    prompt: join([
      SHOTS[shot],
      told,
      ...doing.map((p) => `${p.tag} ${p.does}`),
      effect,
      ...shown.filter((p) => p.look).map((p) => [`${p.tag}: ${p.look.replace(';', ',')}`, p.state].filter(Boolean).join(', ')),
      setting,
    ]).slice(0, 1800),
    brief: join([
      SHOTS[shot],
      told,
      ...shown.slice(0, 2).map((p) => [p.look ? briefLook(p.look) : p.tag, p.state, plain(p.does)].filter(Boolean).join(', ')),
      effect,
      placeLook,
    ]).slice(0, 700),
    references,
  };
}

/** Gera a ilustração sem publicar. `isCurrent` evita gastar geração com uma cena que já passou. */
export async function renderScene(
  db: GameDatabase,
  imageGen: ImageGenerator,
  campaignId: string,
  build: () => Promise<ScenePrompt>,
  isCurrent: () => boolean
): Promise<{ url: string; prompt: string } | undefined> {
  const cfg = db.getInternalAIConfig();
  if (cfg.imageProvider === 'off') return undefined;
  const { prompt, brief, references } = await build();
  const camp = db.getCampaignById(campaignId);
  const url = await imageGen.generateSceneImage(prompt, cfg, {
    style: resolveVisualStyle(camp?.visualStyle, camp?.theme),
    brief,
    references,
    isCurrent,
  });
  return url && isCurrent() ? { url, prompt } : undefined;
}

/**
 * Gera e publica a ilustração. Se outra narração pública chegar antes de a
 * imagem ficar pronta, o resultado é descartado para não ilustrar uma cena antiga.
 */
export async function illustrateScene(
  db: GameDatabase,
  imageGen: ImageGenerator,
  campaignId: string,
  build: () => Promise<ScenePrompt>,
  onReady?: () => void
): Promise<void> {
  const narrationId = db.getLatestPublicNarrationId(campaignId);
  const image = await renderScene(
    db,
    imageGen,
    campaignId,
    build,
    () => db.getLatestPublicNarrationId(campaignId) === narrationId
  );
  if (!image) return;
  db.updateCampaignMeta(campaignId, { sceneImageUrl: image.url, sceneImagePrompt: image.prompt });
  onReady?.();
}
