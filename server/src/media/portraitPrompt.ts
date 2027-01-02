import type { AIOrchestrator } from '../ai/orchestrator.js';
import type { AIProvider } from '../ai/types.js';
import type { InternalAIConfig } from '../db/database.js';

export interface PortraitPromptInput {
  name?: string;
  race?: string;
  archetype?: string;
  appearance?: string;
  theme?: string;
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

/** O que acompanha a pessoa em toda cena. Só campos do corpo e da roupa: lugar, luz, pose e objeto na mão são de cada cena. */
const LOOK_FIELDS = {
  who: 'age, race and gender, 3 to 5 words',
  marks: 'visible marks of a non-human race, such as the ears or horns; empty for a human',
  body: 'height and build, only if given',
  hair: 'color, length and style',
  face: 'skin, beard, scars, glasses; eyes only if given',
  clothes: 'main garment with its color and wear',
  worn: 'things attached to the body or belt and where, only if given',
} as const;

const LOOK_SYSTEM = `You describe a character for an image model. The text may be in Portuguese, with typos. Answer in ENGLISH, ONLY with JSON:
${JSON.stringify(LOOK_FIELDS)}
RULES:
- Every trait that was given must be there, unchanged. Never contradict one.
- Not given: decide only hair, skin and the color of the main garment, fitting race, class and theme. Leave every other field empty. Invent no jewelry, no footwear, no objects.
- Permanent appearance only: no place, no ground, no light, no weather, no pose, no action, nothing held in the hands.
- No names. Each value is a short noun phrase.`;

type LookModel = { provider: AIProvider; model: string };

/**
 * A aparência por inteiro, em inglês, decidida uma vez. O que a ficha não diz ficaria em aberto, e o modelo de imagem
 * inventaria outro cabelo e outra roupa a cada cena. O ponto e vírgula separa o que vai preso ao corpo, que só os
 * modelos que leem frases longas sabem colocar no lugar certo.
 */
export async function describeLook(input: PortraitPromptInput, llm: LookModel): Promise<string | undefined> {
  const res = await llm.provider.generate({
    model: llm.model,
    temperature: 0.2,
    signal: AbortSignal.timeout(20_000),
    messages: [
      { role: 'system', content: LOOK_SYSTEM },
      {
        role: 'user',
        content: `Appearance: "${input.appearance?.trim() || 'not given'}"\nRace: "${input.race?.trim() || 'not given'}"\nClass or role: "${input.archetype?.trim() || 'not given'}"\nTheme: "${input.theme || 'fantasy'}"`,
      },
    ],
  });
  try {
    const data = JSON.parse((res.text || '').match(/\{[\s\S]*\}/)?.[0] ?? '') as Record<string, unknown>;
    const part = (k: keyof typeof LOOK_FIELDS) => {
      const v = typeof data[k] === 'string' ? (data[k] as string).replace(/;/g, ',').replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim() : '';
      return /^(?:none|empty|not given|n\/a)$/i.test(v) ? '' : v.slice(0, 120);
    };
    if (!part('who')) return undefined;
    const body = [part('who').replace(/,/g, ''), part('marks'), part('body'), part('hair'), part('face'), part('clothes')].filter(Boolean).join(', ');
    return [body, part('worn')].filter(Boolean).join('; ');
  } catch {
    return undefined;
  }
}

/** A mesma pessoa sem o que vai preso ao corpo: nos modelos de pedido curto, a vela do cinto acaba na mão. */
export const briefLook = (look: string): string => look.split(';')[0];

/** A descrição que vale para as cenas: o pedido do retrato sem o enquadramento. */
export const lookIn = (portraitPrompt: string): string => portraitPrompt.replace(/^[^,]*\bportrait,\s*/i, '');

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
