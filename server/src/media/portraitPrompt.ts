import type { AIOrchestrator } from '../ai/orchestrator.js';
import type { AIMessage, AIProvider } from '../ai/types.js';
import type { InternalAIConfig } from '../db/database.js';

export interface PortraitPromptInput {
  name?: string;
  race?: string;
  archetype?: string;
  appearance?: string;
  theme?: string;
  /** Onde a pessoa aparece na história, quando não há ficha. */
  context?: string;
}

const TERM_REPLACEMENTS: Array<[RegExp, string]> = [
  // Gênero & idade
  [/\bhomem\b/gi, 'man'],
  [/\bmulher\b/gi, 'woman'],
  [/\bjovem\b/gi, 'young adult'],
  [/\bidos[oa]\b|\bvelh[oa]\b/gi, 'elderly'],
  // Altura & biotipo (ordem importa)
  [/\bmuito\s+baix[oa]\b/gi, 'very short stature'],
  [/\bbaixinh[oa]\b|\bbaix[oa]\b/gi, 'short stature'],
  [/\bmuito\s+alt[oa]\b/gi, 'very tall stature'],
  [/\balt[oa]\b/gi, 'tall stature'],
  [/\bmuito\s+magr[oa]\b/gi, 'very skinny gaunt slender build, narrow shoulders'],
  [/\bmagr[oa]\b|\besgui[oa]\b|\bfin[oa]\b/gi, 'very skinny thin slender build, narrow shoulders'],
  [/\bforte\b|\bmusculos[oa]\b|\bbombad[oa]\b/gi, 'muscular athletic broad-shouldered build'],
  [/\bgord[oa]\b|\brobust[oa]\b|\bcheinh[oa]\b/gi, 'heavy stout chubby build'],
  // Cabelos (incluindo typos comuns em PT)
  [/\b(?:de\s+)?cabelos?\s+(?:e?v?e?rmelhos?|ruivos?|carmesim|cor\s+de\s+fogo)\b/gi, 'with vibrant bright red ginger hair'],
  [/\b(?:de\s+)?cabelos?\s+(?:pretos?|negros?|escuros?)\b/gi, 'with jet black hair'],
  [/\b(?:de\s+)?cabelos?\s+(?:loiros?|dourados?)\b/gi, 'with bright blonde hair'],
  [/\b(?:de\s+)?cabelos?\s+(?:brancos?|grisalhos?|prateados?)\b/gi, 'with silver white hair'],
  [/\b(?:de\s+)?cabelos?\s+(?:castanhos?|marrons?)\b/gi, 'with brown hair'],
  [/\b(?:de\s+)?cabelos?\s+azuis?\b/gi, 'with blue hair'],
  [/\b(?:de\s+)?cabelos?\s+verdes?\b/gi, 'with green hair'],
  [/\b(?:de\s+)?cabelos?\s+(?:curtos?)\b/gi, 'short hair'],
  [/\b(?:de\s+)?cabelos?\s+(?:longos?|compridos?)\b/gi, 'long hair'],
  [/\bcareca\b|\bcalv[oa]\b/gi, 'completely bald head'],
  [/\bruiv[oa]\b/gi, 'vibrant bright red ginger hair'],
  [/\bloir[oa]\b/gi, 'blonde hair'],
  // Rosto & detalhes
  [/\bsem\s+barba\b/gi, 'clean-shaven face'],
  [/\bbarba\b|\bbarbudo\b/gi, 'bearded'],
  [/\bcicatriz\b/gi, 'facial scar'],
  [/\bolhos\s+azuis\b/gi, 'blue eyes'],
  [/\bolhos\s+verdes\b/gi, 'green eyes'],
  [/\bolhos\s+vermelhos\b/gi, 'red eyes'],
  [/\bolhos\s+castanhos\b/gi, 'brown eyes'],
  // Raças
  [/\bhuman[oa]\b/gi, 'human'],
  [/\belf[oa]\b/gi, 'elf'],
  [/\banã[oa]?\b/gi, 'dwarf'],
  [/\bmeio-orc\b|\borc\b/gi, 'orc'],
  [/\btiefling\b/gi, 'tiefling with small horns'],
  [/\bhalfling\b|\bpequenino\b/gi, 'halfling'],
  // Classes
  [/\bguerreir[oa]\b/gi, 'fighter'],
  [/\bmago\b|\bmaga\b|\bfeitic[ei]r[oa]\b/gi, 'mage'],
  [/\bladin[oa]\b|\bassassin[oa]\b/gi, 'rogue'],
  [/\bcl[eé]rig[oa]\b|\bcurandeir[oa]\b/gi, 'cleric'],
  [/\barqueir[oa]\b|\bpatrulheir[oa]\b|\bca[cç]ador(?:a)?\b/gi, 'ranger'],
  [/\bbard[oa]\b/gi, 'bard'],
  [/\bpaladin[oa]\b/gi, 'paladin'],
];

/**
 * Fallback determinístico PT -> EN que coloca os traços físicos do jogador
 * no início do prompt para o modelo de imagem não usar estereótipos genéricos.
 */
export function fallbackTranslatePortraitPrompt(input: PortraitPromptInput, withFraming = true): string {
  const rawAppearance = (input.appearance || '').trim();
  let translatedAppearance = rawAppearance;

  for (const [pattern, replacement] of TERM_REPLACEMENTS) {
    translatedAppearance = translatedAppearance.replace(pattern, replacement);
  }

  let translatedRace = (input.race || 'human').trim();
  let translatedArch = (input.archetype || 'adventurer').trim();
  for (const [pattern, replacement] of TERM_REPLACEMENTS) {
    translatedRace = translatedRace.replace(pattern, replacement);
    translatedArch = translatedArch.replace(pattern, replacement);
  }

  const hasBodyTraits = /\b(short|tall|skinny|thin|slender|muscular|stout|chubby|heavy|baix|alt|magr|fort|gord)\b/i.test(
    rawAppearance + ' ' + translatedAppearance
  );
  const framing = hasBodyTraits
    ? 'three-quarter body RPG character portrait'
    : 'upper-body RPG character portrait';

  const parts = [
    withFraming ? framing : '',
    translatedAppearance || 'distinctive traveler',
    `${translatedRace} ${translatedArch}`,
  ].filter(Boolean);

  return parts.join(', ').replace(/\s+/g, ' ').trim();
}

/**
 * O que acompanha a pessoa em toda cena. Um traço por campo, para cada um chegar ao desenho com o próprio nome:
 * num campo só, a IA respondia "prateado, longo, solto", e ninguém sabia que era o cabelo.
 */
const LOOK_FIELDS = {
  kind: 'person, creature or thing',
  age: 'child, young, adult, middle-aged or elderly',
  gender: 'female, male or none; a title, a name or a word ending in the text tells it',
  race: 'race or species, 1 to 3 words',
  marks: 'visible marks of a non-human race, with their shape, such as the ears or horns; empty for a human',
  build: 'height and build, only if given',
  hairColor: 'one color, always',
  hairStyle: 'length and style, always, without the color; bald only if the text says so',
  skin: 'tone, always',
  face: 'beard, scars, glasses, eyes; only if given',
  clothes: 'main garment: color, material and state, such as patched, torn or clean',
  worn: 'things attached to the body or belt, how many and where, only if given',
} as const;
type LookField = keyof typeof LOOK_FIELDS;
type LookData = Record<LookField, string>;

const LOOK_SYSTEM = `You describe someone for an image model. The text is usually in Portuguese, with typos. Answer in ENGLISH, ONLY with JSON:
${JSON.stringify(LOOK_FIELDS)}
RULES:
- Every trait that was given must be there, translated and unchanged. Never contradict one.
- Not given: decide only age, hair, skin and the color of the main garment, fitting race, class and theme. Leave every other field empty. Invent no jewelry, no footwear, no objects.
- Permanent appearance only: no place, no ground, no light, no weather, no pose, no action, nothing held in the hands.
- No names in the values. Each value is a short noun phrase.`;

type LookModel = { provider: AIProvider; model: string };

/** Espera por vaga quando o provedor recusa por excesso de pedidos: a imagem chega depois do texto, mas chega certa. */
const ROOM_WAITS = [2000, 5000, 10_000];
export async function askPatiently(llm: LookModel, messages: AIMessage[]): Promise<string> {
  for (let i = 0; ; i++) {
    try {
      return (await llm.provider.generate({ model: llm.model, temperature: 0.2, signal: AbortSignal.timeout(20_000), messages })).text || '';
    } catch (err) {
      if (i >= ROOM_WAITS.length || !/\(429\)/.test(err instanceof Error ? err.message : String(err))) throw err;
      await new Promise((r) => setTimeout(r, ROOM_WAITS[i]).unref());
    }
  }
}

const AGES = ['child', 'young', 'middle-aged', 'elderly'];

function parseLook(raw: string): LookData | undefined {
  try {
    const data = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? '') as Record<string, unknown>;
    const clean = (k: LookField) => {
      const v = typeof data[k] === 'string' ? (data[k] as string).replace(/;/g, ',').replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim() : '';
      return /^(?:none|empty|not given|unknown|n\/a)$/i.test(v) ? '' : v.slice(0, 120);
    };
    const look = Object.fromEntries((Object.keys(LOOK_FIELDS) as LookField[]).map((k) => [k, clean(k)])) as LookData;
    return look.race || look.gender || look.kind ? look : undefined;
  } catch {
    return undefined;
  }
}

/** A IA às vezes devolve a ficha em português, que o modelo de imagem ignora. Uma palavra copiada do texto original denuncia isso. */
function notEnglish(look: LookData, source: string): boolean {
  const words = (s: string) => s.toLowerCase().match(/\p{L}{4,}/gu) ?? [];
  const given = new Set(words(source));
  return Object.values(look).some((v) => /[ãõçáéíóúâêô]/i.test(v) || /\b(?:de|da|das|dos|com|em|uma|sem)\b/i.test(v) || words(v).some((w) => given.has(w)));
}

/** Monta a frase. O gênero, a idade e a palavra "cabelo" vêm daqui, e não dependem de a IA lembrar deles. */
function lookSentence(d: LookData): string {
  const age = AGES.find((a) => d.age.toLowerCase().includes(a)) ?? '';
  const female = /\b(?:female|woman|girl)\b/i.test(d.gender);
  const male = !female && /\b(?:male|man|boy)\b/i.test(d.gender);
  const race = d.race.replace(/,/g, '').replace(/\b(?:human|person|female|male|woman|man)\b/gi, '').replace(/\s+/g, ' ').trim();
  const child = age === 'child';
  const noun = female ? (child ? 'girl' : 'woman') : male ? (child ? 'boy' : 'man') : race ? '' : d.kind.toLowerCase() === 'creature' ? 'creature' : 'person';
  const who = [child && (female || male) ? 'young' : age, race, noun].filter(Boolean).join(' ');
  const named = (v: string, word: string) => (!v || new RegExp(`\\b${word}\\b`, 'i').test(v) ? v : `${v} ${word}`);
  const bald = /\bbald\b/i.test(d.hairStyle) && !d.hairColor;
  const hair = bald ? 'bald head' : named([d.hairStyle.replace(/,/g, '').replace(/\b(?:hair|bald)\b/gi, '').trim(), d.hairColor.replace(/\bhair\b/gi, '').trim()].filter(Boolean).join(' '), 'hair');
  const marks = race && /^\S+$/.test(d.marks) ? `${race} ${d.marks}` : d.marks;
  const body = [who, marks, d.build, hair, named(d.skin, 'skin'), d.face, d.clothes].filter(Boolean).join(', ');
  return [body, d.worn].filter(Boolean).join('; ');
}

/**
 * A aparência por inteiro, em inglês, decidida uma vez. O que a ficha não diz ficaria em aberto, e o modelo de imagem
 * inventaria outro cabelo e outra roupa a cada cena. O ponto e vírgula separa o que vai preso ao corpo, que só os
 * modelos que leem frases longas sabem colocar no lugar certo. Devolve vazio para o que não é gente nem bicho.
 */
export async function describeLook(input: PortraitPromptInput, llm: LookModel): Promise<string | undefined> {
  const source = [
    `Appearance: "${input.appearance?.trim() || 'not given'}"`,
    `Race: "${input.race?.trim() || 'not given'}"`,
    `Class or role: "${input.archetype?.trim() || 'not given'}"`,
    ...(input.name ? [`Name, only to tell the gender: "${input.name.trim()}"`] : []),
    ...(input.context ? [`Text where it appears: "${input.context.trim()}"`] : []),
  ].join('\n');
  const ask = async (extra: string) => {
    return parseLook(
      await askPatiently(llm, [
        { role: 'system', content: LOOK_SYSTEM },
        { role: 'user', content: `${source}\nTheme: "${input.theme || 'fantasy'}"\n${extra}` },
      ])
    );
  };
  let look = await ask('JSON only, every value in ENGLISH.');
  const given = [input.appearance, input.race, input.archetype, input.context].join(' ');
  /** O que toda pessoa tem e a ficha costuma calar. Vazio, o modelo de imagem inventaria outro cabelo a cada cena. */
  const missing = look && look.kind.toLowerCase() === 'person' ? (['hairColor', 'hairStyle', 'skin', 'clothes'] as const).filter((k) => !look![k] && !(k === 'hairColor' && /\bbald\b/i.test(look!.hairStyle))) : [];
  const portuguese = look && notEnglish(look, given);
  if (look && (portuguese || missing.length)) {
    const fixed = await ask(
      `Previous answer: ${JSON.stringify(look)}\nWrite the same JSON again, every value in ENGLISH${missing.length ? `, and decide these, left empty: ${missing.join(', ')}` : ''}. Keep the rest unchanged.`
    ).catch(() => undefined);
    // O que a primeira resposta já trazia certo não se perde na segunda.
    if (fixed) look = portuguese ? fixed : (Object.fromEntries(Object.entries(look).map(([k, v]) => [k, v || fixed[k as LookField]])) as LookData);
  }
  if (!look) return undefined;
  return look.kind.toLowerCase() === 'thing' && !look.gender ? '' : lookSentence(look);
}

/** O lugar sem a luz, que muda de cena para cena. O nome sozinho engana: uma escada pode estar na adega ou na rua. */
export async function describePlace(place: string, context: string, theme: string, llm: LookModel): Promise<string | undefined> {
  const answer = await askPatiently(llm, [
      {
        role: 'system',
        content:
          'You describe the place of a story for an image model. The text is in Portuguese. Read in the text whether the place is inside, underground or in the open. Answer in ENGLISH, ONLY with JSON: {"where":"indoors, underground or outdoors","look":"kind of place, shape and materials, max 12 words, no light, no weather, no people, no names"}',
      },
      { role: 'user', content: `Place: ${place}\nTheme: ${theme}\nText: ${context}\nJSON only, in ENGLISH.` },
  ]);
  try {
    const data = JSON.parse(answer.match(/\{[\s\S]*\}/)?.[0] ?? '') as Record<string, unknown>;
    const part = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim().slice(0, 140) : '');
    return part(data.look) ? [part(data.where), part(data.look)].filter(Boolean).join(', ') : undefined;
  } catch {
    return undefined;
  }
}

/** A mesma pessoa sem o que vai preso ao corpo: nos modelos de pedido curto, a vela do cinto acaba na mão. */
export const briefLook = (look: string): string => look.split(';')[0];

/** A descrição que vale para as cenas: o pedido do retrato sem o enquadramento. */
export const lookIn = (portraitPrompt: string): string => portraitPrompt.replace(/^[^,]*\bportrait,\s*/i, '');

/** A descrição feita pela IA para este retrato. Vazio quando o pedido saiu só da troca de palavras, que não serve para as cenas. */
export const describedLook = (prompt: string, input: PortraitPromptInput): string | undefined =>
  prompt === fallbackTranslatePortraitPrompt(input) ? undefined : lookIn(prompt);

/** O pedido do retrato: enquadramento e a mesma descrição usada nas cenas. */
export async function buildFaithfulPortraitPrompt(input: PortraitPromptInput, ai?: AIOrchestrator, cfg?: InternalAIConfig): Promise<string> {
  if (ai && cfg && cfg.defaultProvider !== 'mock') {
    try {
      const { provider, providerName } = ai.resolveProvider();
      const look = providerName === 'mock' ? undefined : await describeLook(input, { provider, model: cfg.fastModel || cfg.masterModel });
      if (look) return `three-quarter body RPG character portrait, ${look}`;
    } catch (err) {
      console.warn('[PortraitPrompt] Falha na tradução via IA, usando fallback determinístico:', err);
    }
  }
  return fallbackTranslatePortraitPrompt(input);
}
