import type { AIOrchestrator } from '../ai/orchestrator.js';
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

/**
 * Converte a descrição do personagem (mesmo em português com erros de digitação)
 * em um prompt visual curto e fiel em inglês, priorizando altura, biotipo e cor de cabelo.
 */
export async function buildFaithfulPortraitPrompt(
  input: PortraitPromptInput,
  ai?: AIOrchestrator,
  cfg?: InternalAIConfig
): Promise<string> {
  const fallback = fallbackTranslatePortraitPrompt(input);
  if (!ai || !cfg || cfg.defaultProvider === 'mock') {
    return fallback;
  }

  try {
    const { provider, providerName } = ai.resolveProvider();
    if (providerName === 'mock') return fallback;

    const res = await provider.generate({
      model: cfg.fastModel || cfg.masterModel,
      temperature: 0.2,
      signal: AbortSignal.timeout(20_000),
      messages: [
        {
          role: 'system',
          content:
            'You convert RPG character descriptions (often in Portuguese with typos) into a single concise English image-generation prompt (30-55 words).\n' +
            'STRICT RULES:\n' +
            '1. Put the exact physical traits FIRST: gender, exact height/stature (e.g. "short stature"), exact body build (e.g. "very skinny slender frail build, narrow shoulders" vs "muscular"), exact hair color and style (e.g. "vibrant bright red ginger hair" — NEVER default to black hair if another color is given), face, age.\n' +
            '2. NEVER add traits that contradict the user (if user asked for short/skinny, NEVER use tall, muscular, bulky, heroic build).\n' +
            '3. Start with "three-quarter body RPG character portrait" whenever height or body build is mentioned so the body shape is clearly visible.\n' +
            '4. Add subtle outfit/gear matching the campaign theme, race and archetype without overriding body or hair.\n' +
            '5. Return ONLY the English prompt on one line, no quotes, no explanation.',
        },
        {
          role: 'user',
          content: `Appearance description: "${input.appearance || 'viajante comum'}"\nRace: "${input.race || 'Humano'}"\nClass/Archetype: "${input.archetype || 'Aventureiro'}"\nCampaign theme: "${input.theme || 'Fantasia'}"`,
        },
      ],
    });

    const cleaned = (res.text || '')
      .replace(/^["'`]+|["'`]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (cleaned.length >= 15) {
      return cleaned.slice(0, 380);
    }
  } catch (err) {
    console.warn('[PortraitPrompt] Falha na tradução via IA, usando fallback determinístico:', err);
  }

  return fallback;
}
