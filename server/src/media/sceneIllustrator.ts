import type { Character } from '@rpg/shared';
import type { AIProvider } from '../ai/types.js';
import type { GameDatabase, VisualCanon } from '../db/database.js';
import { normalizeText } from '../engine/transactions.js';
import { readWhereabouts } from '../world/whereabouts.js';
import type { ImageGenerator, ScenePair, SceneReference } from './imageGenerator.js';
import { askPatiently, briefLook, describeLook, describePlace, fallbackTranslatePortraitPrompt, type PortraitPromptInput } from './portraitPrompt.js';
import { resolveVisualStyle } from './visualStyle.js';

/** Com mais gente que isto, o modelo mistura um com o outro. */
const MAX_VISIBLE = 4;
const MAX_CANON = 30;

/**
 * Enquadramentos. Sem um escolhido para a ação, o modelo de imagem volta sempre ao retrato de frente.
 * Cada um diz quanta gente cabe nele: pedir "duas pessoas" com uma só na cena desenha a mesma pessoa duas vezes.
 */
const SHOTS: Record<string, { says: string; min?: number; max?: number; face?: boolean }> = {
  side_full_body: { says: 'Full-body shot from the side, the whole movement visible', face: true },
  low_angle: { says: 'Low angle full-body shot', face: true },
  high_angle: { says: 'High angle shot looking down at the whole action' },
  from_behind: { says: 'Shot from behind, showing what is in front' },
  wide: { says: 'Wide shot, full-body figures inside the place' },
  over_shoulder: { says: 'Over-the-shoulder shot of two people facing each other', min: 2, max: 2, face: true },
  close_detail: { says: 'Close shot of the hands and the object', max: 1 },
};
const isShot = (v: unknown): v is string => typeof v === 'string' && Object.hasOwn(SHOTS, v);

/** O melhor enquadramento pedido pela IA que comporta quem está na cena e não repete o anterior. */
function pickShot(wanted: string[], people: number, last?: string): string {
  const fits = [...wanted, ...Object.keys(SHOTS)].filter((s) => people >= (SHOTS[s].min ?? 0) && people <= (SHOTS[s].max ?? MAX_VISIBLE));
  return fits.find((s) => s !== last) ?? fits[0];
}

interface Seen {
  name: string;
  /** O que o corpo faz, começando pelo verbo. */
  does: string;
}

interface SceneReading {
  shots: string[];
  seen: Seen[];
  event: string;
  light: string;
  /** Onde o texto os mostra, quando não é o lugar registrado: a cena pode andar antes do registro. */
  spot: string;
}

export interface ScenePrompt {
  prompt: string;
  /** O mesmo momento em poucas palavras, para os modelos que perdem a ação em pedidos longos. */
  brief?: string;
  pair?: ScenePair;
  /** Retratos dos heróis na cena, para os modelos que aceitam imagem de referência. */
  references?: SceneReference[];
}

/** O que define a aparência. Se mudar na ficha, a descrição guardada é refeita. */
export function lookSource(c: Character): string {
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
      .map((p) => ({ name: text(p?.name, 80), does: text(p?.does, 220).replace(/[.\s]+$/, '') }))
      .filter((p) => p.name);
    const event = text(data.event, 160).replace(/[.\s]+$/, '');
    if (!event && !seen.some((p) => p.does)) return undefined;
    return { shots: (Array.isArray(data.shots) ? data.shots : [data.shots]).filter(isShot), seen, event, spot: text(data.spot, 120).replace(/[.\s]+$/, ''), light: text(data.light, 80).replace(/[.\s]+$/, '') };
  } catch {
    return undefined;
  }
}

/** Mantém a primeira descrição de cada nome, para a mesma pessoa ou lugar não mudar de cara. */
function remember(known: Record<string, string>, fresh: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries({ ...fresh, ...known }).slice(-MAX_CANON));
}

const SYSTEM = `You are the art director of an RPG. The text is in Portuguese. Choose ONE instant a camera could capture and describe it in ENGLISH.
Return ONLY JSON:
{"event":"the strongest physical event of the text and where it happens, max 16 words","seen":[{"name":"exact name","does":"10 to 20 words, starting with an action verb: what the body does in that event, which hand or foot, what is held, toward what"}],"shots":["best shot","second best"],"spot":"only when the text shows them somewhere other than Place, or at one exact point of it: indoors or outdoors, kind of place, materials; max 12 words","light":"where the light comes from and how dark it is, as the text tells; max 8 words"}
Shots: ${Object.keys(SHOTS).join(', ')}.
Players wait for this answer: compact JSON, no extra text.
RULES:
- "event": an attack, a spell, a fall, a thing that breaks or moves. Without one, the body language: leaning, recoiling, reaching out, looking over the shoulder.
- Show what the text says and nothing it does not say. What the text says did not happen stays undone in the image: a thing that held is drawn intact.
- Magic and energy are what the eye sees: color, shape, and the path from where it starts to where it hits. Say what a thing is made of when it is not solid matter: a shield of light is a dome of light, never a shield.
- "light" follows the text and the place: underground or at night it is dark, except around a flame or a glow.
- "does" never mentions hair or clothes: those are described elsewhere.
- Only what can be seen. Leave out sounds, smells, cold, thoughts, and words such as "waits", "feels", "refuses", "answers".
- "seen": everyone in the event, the one who acts first, then the others, each with an own movement and place in the scene. Only people and creatures of the text, never objects or spells. Every name in NAMED has an entry; when the text only talks about someone who is not there, or the name is not a person or creature, "does" is "absent".
- An object is called by what it is, in English, never by its Portuguese name. Equipment marked as equipped is in the hands when the action uses it; what hangs from a belt stays there.
- A dead, unconscious or wounded character must be shown that way.`;

/** A IA às vezes encurta um nome. Volta ao nome completo quando só uma pessoa pode ser. */
function fullName(name: string, names: string[]): string {
  const words = (n: string) => normalizeText(n).split(' ');
  const exact = names.find((k) => normalizeText(k) === normalizeText(name));
  const close = names.filter((k) => words(name).every((w) => words(k).includes(w)));
  return exact ?? (close.length === 1 ? close[0] : name);
}

/** O texto cita a pessoa pelo nome inteiro ou por uma parte que é só dele. */
function cites(told: string, name: string): boolean {
  const said = new Set(told.match(/[\p{L}\p{N}]+/gu) ?? []);
  return ` ${normalizeText(told)} `.includes(` ${normalizeText(name)} `) || name.split(/\s+/).some((w) => w.length > 3 && /^\p{Lu}\p{L}+$/u.test(w) && said.has(w));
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
  /** Quem está ali e o texto cita não pode faltar na imagem, mesmo que a IA esqueça. */
  const cited = [...heroes.map((c) => c.name), ...around].filter((n) => cites(narration, n));

  const told = db.listStoryEvents(campaignId, 40).filter((e) => e.type === 'narration' && e.visibility === 'public' && !narration.includes(e.content)).map((e) => e.content);
  const before = told.slice(-4).join(' ');
  /** Nomes próprios no meio das frases que nenhum registro conhece ainda: a IA decide se é gente e se está ali. */
  const unknown = [...new Set([...narration.matchAll(/(?<=[\p{Ll},;] )\p{Lu}\p{Ll}{2,}(?:[ -]\p{Lu}\p{Ll}{2,})*/gu)].map((m) => m[0]))]
    .filter((n) => ![...party.map((c) => c.name), ...around, ...Object.keys(where.away), where.place].some((k) => ` ${normalizeText(k)} `.includes(` ${normalizeText(n)} `)))
    .slice(0, MAX_VISIBLE);
  const listed = [...cited, ...unknown];

  const read = async (): Promise<SceneReading | undefined> => {
    if (!llm) return undefined;
    const roster = heroes.map((c) => {
      const gear = c.inventory.filter((i) => i.equipped).map((i) => i.name).join(', ');
      return [`- ${c.name}: ${c.race}, ${c.archetype}`, gear && `equipped: ${gear}`, visibleCondition(c)].filter(Boolean).join('; ');
    });
    const folk = around.map((n) => {
      const npc = npcs.find((x) => same(x.name, n));
      return `- ${n}: ${findKnown(canon.others, n) ?? text([npc?.role, npc?.publicSummary].filter(Boolean).join('. '), 120)}`;
    });
    try {
      const answer = await askPatiently(llm, [
          { role: 'system', content: SYSTEM },
          {
            role: 'user',
            content: [
              `Theme: ${camp?.theme ?? ''}`,
              `Place: ${where.place}: ${placeKnown ?? ''}`,
              ...(before ? [`Before this scene, only for context:\n${before.slice(-500)}`] : []),
              ...(camp?.contentLimits ? [`NEVER depict: ${camp.contentLimits}`] : []),
              `Player characters:\n${roster.join('\n') || '(none)'}`,
              ...(folk.length ? [`People near them:\n${folk.join('\n')}`] : []),
              ...(Object.keys(where.away).length ? [`In another place, not visible: ${Object.keys(where.away).join(', ')}`] : []),
              `What happens:\n${narration.slice(-2500)}`,
              ...(listed.length ? [`NAMED: ${listed.join(', ')}`] : []),
              'JSON only, every value in ENGLISH, names as they are.',
            ].join('\n'),
          },
      ]);
      const reading = parseReading(answer);
      const names = [...new Set([...party.map((c) => c.name), ...around, ...Object.keys(canon.others), ...Object.keys(where.away)])];
      return reading && { ...reading, seen: reading.seen.map((p) => ({ ...p, name: fullName(p.name, names) })) };
    } catch {
      // Sem a leitura da IA, a própria narração descreve a cena.
      return undefined;
    }
  };
  /** Pergunta à parte e só uma vez por aparência: junto com a cena, a IA misturava a pessoa com o momento. */
  const ask = async (who: PortraitPromptInput) => (llm ? await describeLook({ ...who, theme: camp?.theme }, llm).catch(() => undefined) : undefined);
  const describe = async (c: Character): Promise<[string, string]> => [c.id, knownLook(c) ?? (await ask(c)) ?? ''];
  /** Sem ficha, a aparência sai do que a história já disse da pessoa. Vazio é o que não é gente nem bicho. */
  const meet = async (name: string): Promise<[string, string | undefined]> => {
    const known = findKnown(canon.others, name);
    if (known !== undefined) return [name, known];
    const npc = npcs.find((x) => same(x.name, name));
    const look = await ask({ name, archetype: npc?.role, context: text([npc?.publicSummary, narration.slice(-900)].filter(Boolean).join(' '), 1200) });
    return [name, look || (npc ? undefined : look)];
  };
  /** Uma descrição por vez, ao lado da leitura: a primeira cena pedia tudo junto, e o provedor recusava. */
  const describeAll = async () => {
    const looks = new Map<string, string>();
    for (const c of heroes) looks.set(...(await describe(c)));
    const near: Array<[string, string | undefined]> = [];
    for (const n of around) near.push(await meet(n));
    const look = placeKnown ?? (llm && where.place ? await describePlace(where.place, `${before} ${narration}`.slice(-2000), camp?.theme ?? '', llm).catch(() => undefined) : undefined);
    return { looks, near, look };
  };
  const [reading, { looks: described, near, look: placeLook }] = await Promise.all([read(), describeAll()]);

  const named: Seen[] = [...(reading?.seen ?? []), ...cited.map((name) => ({ name, does: '' }))].filter(
    (p, i, all) => !isAway(p.name) && !/^absent\b/i.test(p.does) && all.findIndex((x) => same(x.name, p.name)) === i
  );
  const strangers = named.filter((p) => !hero(p.name) && !near.some(([n]) => same(n, p.name))).slice(0, MAX_VISIBLE);
  const others = Object.fromEntries([...near, ...(await Promise.all(strangers.map((p) => meet(p.name))))].filter((x): x is [string, string] => x[1] !== undefined));
  const seen = named.filter((p) => hero(p.name) || findKnown(others, p.name) !== '').slice(0, MAX_VISIBLE);
  const shot = reading ? pickShot(reading.shots, seen.length, canon.lastShot) : 'wide';

  const references: SceneReference[] = [];
  const tags: Array<{ name: string; tag: string }> = [];
  const shown = seen.map((p) => {
    const c = hero(p.name);
    const look = c ? described.get(c.id) || fallbackTranslatePortraitPrompt(c, false) : findKnown(others, p.name) ?? '';
    const tag = look ? tagOf(look, tags.map((t) => t.tag)) : 'another person';
    tags.push({ name: p.name, tag });
    // O retrato custa tempo de desenho: só vai quando o rosto aparece.
    if (c && portrait(c) && SHOTS[shot].face) references.push({ url: c.portraitUrl!, who: tag });
    return { ...p, look, tag, state: c ? visibleCondition(c) : '' };
  });
  const plain = (s: string) => withoutNames(s, tags).replace(/[.\s]+$/, '');

  if (reading) {
    // Relido agora: outra cena pode ter registrado algo enquanto a IA respondia.
    const latest = db.getVisualCanon(campaignId);
    const looks = heroes.filter((c) => described.get(c.id)).map((c) => [c.id, { source: lookSource(c), look: described.get(c.id)! }]);
    db.saveVisualCanon(campaignId, {
      characters: { ...latest.characters, ...Object.fromEntries(looks) },
      places: where.place && placeLook && !findKnown(latest.places, where.place) ? remember(latest.places, { [where.place]: placeLook }) : latest.places,
      others: remember(latest.others, others),
      lastShot: shot,
    });
  }

  const fallback = reading ? '' : plain(text(narration.slice(-350), 350));
  /** "her shield breaks" vira "the young elf woman's shield breaks". */
  const acts = (subject: string, does: string) => {
    const said = plain(does.replace(/^(?:he|she|they|it)\s+/i, ''));
    const act = said.toLowerCase().startsWith(`${subject} `) ? said.slice(subject.length + 1) : said;
    return !act ? '' : /^(?:his|her|their|its)\s/i.test(act) ? act.replace(/^\S+/, `${subject}'s`) : `${subject} ${act}`;
  };
  const happens = plain(reading?.event ?? '');
  /** A mesma pessoa chamada duas vezes pela descrição vira duas pessoas no desenho. */
  const again = shown.find((p) => p.does && happens.toLowerCase().startsWith(p.tag));
  const event = again ? `${/\b(?:woman|girl)\b/.test(again.tag) ? 'she' : /\b(?:man|boy)\b/.test(again.tag) ? 'he' : 'it'}${happens.slice(again.tag.length)}`.replace(/^she's/, 'her').replace(/^he's/, 'his').replace(/^it's/, 'its') : happens;
  const place = [reading?.spot || placeLook, reading?.light].filter(Boolean).join(', ');
  const setting = place ? `Setting: ${place}` : '';
  const join = (parts: string[]) => parts.filter(Boolean).map(capital).join('. ');
  const persons = shown.slice(0, 2).map((p) => [p.look ? briefLook(p.look) : p.tag, p.state, plain(p.does.replace(/^(?:he|she|they|it)\s+/i, ''))].filter(Boolean).join(', '));
  const pair: ScenePair | undefined =
    persons.length === 2
      ? { whole: join(['Wide shot inside the place', place || fallback]).slice(0, 400), people: persons.map((p, i) => join([`${p}, full body`, i === 0 ? event : '', place]).slice(0, 500)) as ScenePair['people'] }
      : undefined;
  return {
    pair,
    prompt: join([
      SHOTS[shot].says,
      fallback,
      ...shown.map((p) => acts(p.tag, p.does)),
      event,
      ...shown.filter((p) => p.look).map((p) => [`${p.tag}: ${p.look.replace(';', ',')}`, p.state].filter(Boolean).join(', ')),
      setting,
    ]).slice(0, 1800),
    brief: join([
      SHOTS[shot].says,
      fallback,
      ...persons,
      event,
      place,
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
  const { prompt, brief, pair, references } = await build();
  const camp = db.getCampaignById(campaignId);
  const url = await imageGen.generateSceneImage(prompt, cfg, {
    style: resolveVisualStyle(camp?.visualStyle, camp?.theme),
    brief,
    pair,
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
