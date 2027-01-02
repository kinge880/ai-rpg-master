import type { Character } from '@rpg/shared';
import type { AIProvider } from '../ai/types.js';
import type { GameDatabase, VisualCanon } from '../db/database.js';
import { normalizeText } from '../engine/transactions.js';
import { readWhereabouts } from '../world/whereabouts.js';
import type { ImageGenerator, SceneReference } from './imageGenerator.js';
import { LOOK_RULES, fallbackTranslatePortraitPrompt } from './portraitPrompt.js';
import { resolveVisualStyle } from './visualStyle.js';

const MAX_CHARACTERS = 4;
const MAX_CANON = 30;

/** Enquadramentos. Sem um escolhido para a ação, o modelo de imagem volta sempre ao retrato de frente. */
const SHOTS = {
  wide: 'Wide shot, small full-body figures inside the place',
  full_body: 'Full-body shot from the side, the whole movement visible',
  from_behind: 'Shot from behind the character, showing what is in front',
  low_angle: 'Low angle full-body shot',
  high_angle: 'High angle shot looking down at the whole action',
  over_shoulder: 'Over-the-shoulder shot of two people facing each other',
  close_detail: 'Close shot of the hands and the object, no face',
} as const;
type Shot = keyof typeof SHOTS;

interface SceneReading {
  scene: string;
  shot: Shot;
  characters: string[];
  characterLooks: Record<string, string>;
  hands: Record<string, string>;
  placeLook: string;
  people: string[];
  others: Record<string, string>;
}

export interface ScenePrompt {
  prompt: string;
  /** Retratos dos heróis na cena, para os modelos que aceitam imagem de referência. */
  references?: SceneReference[];
}

/** O que define a aparência. Se mudar na ficha, ou se as regras da descrição mudarem, a guardada é refeita. */
function lookSource(c: Character): string {
  return ['completa', c.race, c.archetype, c.appearance].join('|');
}

export function visibleCondition(c: Character): string {
  if (c.conditions.some((x) => normalizeText(x).startsWith('mort'))) return 'dead, lying on the ground';
  if (c.hpCurrent <= 0) return 'unconscious, lying on the ground';
  return c.hpCurrent <= c.hpMax / 3 ? 'badly wounded' : '';
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function textMap(value: unknown, max: number): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .map(([k, v]) => [k.trim(), text(v, max)])
      .filter(([k, v]) => k && v)
  );
}

function parseReading(raw: string): SceneReading | undefined {
  try {
    const data = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? '') as Record<string, unknown>;
    const scene = text(data.scene, 450);
    if (scene.length < 15) return undefined;
    return {
      scene,
      shot: typeof data.shot === 'string' && data.shot in SHOTS ? (data.shot as Shot) : 'wide',
      characters: Array.isArray(data.characters) ? data.characters.map(String) : [],
      characterLooks: textMap(data.characterLooks, 320),
      hands: textMap(data.hands, 80),
      placeLook: text(data.placeLook, 220),
      people: Array.isArray(data.people) ? data.people.map(String) : [],
      others: textMap(data.others, 180),
    };
  } catch {
    return undefined;
  }
}

/** Mantém a primeira descrição de cada nome, para a mesma pessoa ou lugar não mudar de cara. */
function remember(known: Record<string, string>, fresh: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries({ ...fresh, ...known }).slice(-MAX_CANON));
}

const SYSTEM = `You are the art director of an RPG. Read what happens in the scene and choose ONE instant to illustrate: the strongest physical action or the thing that changes, not someone standing still.
Return ONLY JSON:
{"scene":"20-35 English words: who does what with the body, to what, and the visible effect","shot":"${Object.keys(SHOTS).join('|')}","characters":["exact names of player characters visible"],"hands":{"Name":"what the character holds at that instant, in English"},"characterLooks":{"Name":"English look, max 45 words"},"people":["exact names of other people or creatures visible"],"others":{"Name":"English look, max 15 words"},"placeLook":"English look of the place, max 12 words"}
Players wait for this answer: compact JSON, no extra text, and leave out every field that would be empty.
RULES:
- Draw only what is told. Never add people, creatures or buildings that are not there.
- "scene": body position and movement, where the eyes look, the effect of a spell or a blow. Call everyone by the exact name. Do not describe faces, hair or clothes here.
- "shot": the one that shows this action best. It must differ from the last one when the action allows.
- "characters": only player characters who are really in the instant. If the text addresses the whole group, list all of them.
- "people": everyone else who is present and could be seen in that instant, also when only watching. Someone who is elsewhere is not visible.
- "hands": use the equipped weapon or tool when the text mentions it. What hangs from a belt or sits in a bag is not in the hands.
- "characterLooks": only for player characters marked NEEDS LOOK. ${LOOK_RULES}
- "others": only for people marked NEEDS LOOK and for new ones. Begin with age and gender or kind of creature.
- "placeLook": only when the place is marked NEEDS LOOK.
- No text, letters or interface in the image.`;

/** A IA às vezes encurta um nome. Volta ao nome completo quando só uma pessoa pode ser. */
function fullNames(reading: SceneReading, names: string[]): SceneReading {
  const words = (n: string) => normalizeText(n).split(' ');
  const full = (n: string) => {
    const exact = names.find((k) => normalizeText(k) === normalizeText(n));
    const close = names.filter((k) => words(n).every((w) => words(k).includes(w)));
    return exact ?? (close.length === 1 ? close[0] : n);
  };
  const keys = (map: Record<string, string>) => Object.fromEntries(Object.entries(map).map(([k, v]) => [full(k), v]));
  return { ...reading, characters: reading.characters.map(full), people: reading.people.map(full), hands: keys(reading.hands), characterLooks: keys(reading.characterLooks), others: keys(reading.others) };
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
  const isHero = (n: string) => party.some((c) => same(c.name, n));
  const isAway = (n: string) => Object.keys(where.away).some((x) => same(x, n));

  /** O retrato só vale como fonte se foi desenhado para a aparência que está na ficha. */
  const portrait = (c: Character) => {
    const origin = c.portraitUrl ? drawn?.portraitOrigin?.(c.portraitUrl) : undefined;
    return origin && same(origin.appearance, c.appearance) ? origin : undefined;
  };
  const knownLook = (c: Character) =>
    portrait(c)?.look ?? (canon.characters[c.id]?.source === lookSource(c) ? canon.characters[c.id].look : undefined);

  const around = where.here.filter((n) => !isHero(n) && !isAway(n));
  const npcs = db.listNPCs(campaignId);
  const placeKnown = findKnown(canon.places, where.place);

  let reading: SceneReading | undefined;
  if (llm) {
    const roster = party.filter((c) => !isAway(c.name)).map((c) => {
      const gear = c.inventory.filter((i) => i.equipped).map((i) => i.name).join(', ');
      return [
        `- ${c.name}: ${knownLook(c) ?? `NEEDS LOOK (${c.race}, ${c.archetype}. ${text(c.appearance, 300)})`}`,
        gear && `equipped: ${gear}`,
        visibleCondition(c),
      ]
        .filter(Boolean)
        .join('; ');
    });
    const folk = around.map((n) => {
      const npc = npcs.find((x) => same(x.name, n));
      return `- ${n}: ${findKnown(canon.others, n) ?? `NEEDS LOOK (${text([npc?.role, npc?.publicSummary].filter(Boolean).join('. '), 200)})`}`;
    });
    const elsewhere = Object.entries(canon.others).filter(([n]) => !isAway(n) && !around.some((x) => same(x, n)));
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
              `Current place: ${where.place}: ${placeKnown ?? 'NEEDS LOOK'}`,
              `Atmosphere: ${camp?.atmosphere ?? ''}`,
              ...(camp?.contentLimits ? [`NEVER depict: ${camp.contentLimits}`] : []),
              `Player characters:\n${roster.join('\n') || '(none)'}`,
              `People with them:\n${folk.join('\n') || '(nobody)'}`,
              ...(Object.keys(where.away).length ? [`Elsewhere, not visible: ${Object.keys(where.away).join(', ')}`] : []),
              ...(elsewhere.length ? [`Looks already defined: ${JSON.stringify(Object.fromEntries(elsewhere))}`] : []),
              ...(canon.lastShot ? [`Last shot: ${canon.lastShot}`] : []),
              `What happens:\n${narration.slice(-2500)}`,
              'Answer with the JSON only. The text is in Portuguese, but the image model reads only ENGLISH: translate every value of scene, hands, characterLooks, placeLook and others to English. Keep only the names as they are.',
            ].join('\n'),
          },
        ],
      });
      const read = parseReading(res.text || '');
      reading = read && fullNames(read, [...new Set([...party.map((c) => c.name), ...around, ...Object.keys(canon.others), ...Object.keys(where.away)])]);
    } catch {
      // Sem a leitura da IA, a própria narração descreve a cena.
    }
  }

  const mentioned = ` ${normalizeText(narration)} `;
  const visible = party
    .filter((c) => !isAway(c.name))
    .filter((c) =>
      reading ? reading.characters.some((n) => same(n, c.name)) : mentioned.includes(` ${normalizeText(c.name)} `)
    )
    .slice(0, MAX_CHARACTERS);

  const characters: VisualCanon['characters'] = {};
  const tags: Array<{ name: string; tag: string }> = [];
  const nameAs = (name: string, look: string) => {
    const tag = tagOf(look, tags.map((t) => t.tag));
    tags.push({ name, tag });
    return tag;
  };
  const references: SceneReference[] = [];
  const looks = visible.map((c) => {
    const fresh = findKnown(reading?.characterLooks ?? {}, c.name);
    const look = knownLook(c) ?? fresh;
    if (look) characters[c.id] = { source: lookSource(c), look };
    const shown = look ?? fallbackTranslatePortraitPrompt(c, false);
    const tag = nameAs(c.name, shown);
    if (portrait(c)) references.push({ url: c.portraitUrl!, who: tag });
    const held = findKnown(reading?.hands ?? {}, c.name);
    return [`${tag}: ${shown}`, held && !/^(?:nothing|none|empty)/i.test(held) ? `holding ${held}` : '', visibleCondition(c)].filter(Boolean).join(', ');
  });

  const sceneText = reading?.scene ?? text(narration.slice(-350), 350);
  const inScene = ` ${normalizeText(sceneText)} `;
  const others = [...new Set([...(reading?.people ?? []), ...Object.keys(reading?.others ?? {}), ...Object.keys(canon.others).filter((n) => inScene.includes(` ${normalizeText(n)} `))])]
    .filter((n, i, all) => !isHero(n) && !isAway(n) && all.findIndex((x) => same(x, n)) === i)
    .map((n) => ({ name: n, look: findKnown(canon.others, n) ?? findKnown(reading?.others ?? {}, n) }))
    .filter((o): o is { name: string; look: string } => Boolean(o.look))
    .slice(0, 3)
    .map((o) => `${nameAs(o.name, o.look)}: ${o.look}`);
  const placeLook = placeKnown ?? reading?.placeLook ?? '';

  if (reading) {
    // Relido agora: outra cena pode ter registrado algo enquanto a IA respondia.
    const latest = db.getVisualCanon(campaignId);
    const unknown = Object.entries(reading.others).filter(([n]) => !findKnown(latest.others, n) && !isHero(n));
    db.saveVisualCanon(campaignId, {
      characters: { ...latest.characters, ...characters },
      places: where.place && placeLook && !findKnown(latest.places, where.place) ? remember(latest.places, { [where.place]: placeLook }) : latest.places,
      others: remember(latest.others, Object.fromEntries(unknown)),
      lastShot: reading.shot,
    });
  }

  const prompt = [
    SHOTS[reading?.shot ?? 'wide'],
    withoutNames(sceneText, tags).replace(/[.\s]+$/, ''),
    ...looks,
    ...others,
    placeLook ? `Setting: ${placeLook}` : '',
  ]
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join('. ');
  return { prompt: prompt.slice(0, 1800), references };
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
  const { prompt, references } = await build();
  const camp = db.getCampaignById(campaignId);
  const url = await imageGen.generateSceneImage(prompt, cfg, {
    style: resolveVisualStyle(camp?.visualStyle, camp?.theme),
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
