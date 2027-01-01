/** Quem conta a história em voz alta. Cada narrador tem voz, ritmo e atuação próprios em cada motor de fala. */
export interface NarratorPersona {
  id: string;
  label: string;
  description: string;
  gemini: { voice: string; style: string };
  edge: { voice: string; rate: number; pitch: number };
}

/**
 * Chave geral da voz do narrador. Desligada, o jogo não gera voz, não espera por ela e não a oferece em nenhuma tela.
 * Para religar, troque para true e compile. O som ambiente não depende dela.
 */
export const voiceNarration = { enabled: false };

export const AUTO_NARRATOR = 'auto';
/** O único narrador com voz própria no computador do anfitrião. */
export const LOCAL_NARRATOR = 'mystery';
/** Usa a voz que combina com o narrador escolhido. */
export const AUTO_VOICE = 'auto';

// No Edge, só vozes brasileiras: em teste real (jan/2027), as multilíngues em inglês falharam ou demoraram na maioria dos pedidos.
export const NARRATORS: readonly NarratorPersona[] = [
  {
    id: 'tavern',
    label: 'Mestre da Taverna',
    description: 'Brincalhão e caloroso, como quem divide um segredo',
    gemini: { voice: 'Sadachbia', style: 'lively tavern storyteller, playful and warm' },
    edge: { voice: 'pt-BR-AntonioNeural', rate: 7, pitch: 10 },
  },
  {
    id: 'audiobook',
    label: 'Velho Contador',
    description: 'Sereno e afetuoso, como quem conta ao pé da lareira',
    gemini: { voice: 'Gacrux', style: 'warm fireside storyteller, tender and expressive, unhurried' },
    edge: { voice: 'pt-BR-AntonioNeural', rate: -5, pitch: -4 },
  },
  {
    id: 'epic',
    label: 'Bardo Épico',
    description: 'Intenso e grandioso, cresce nas batalhas',
    gemini: { voice: 'Fenrir', style: 'epic bard, bold and passionate, rising intensity' },
    edge: { voice: 'pt-BR-AntonioNeural', rate: 3, pitch: 2 },
  },
  {
    id: 'mystery',
    label: 'Cronista das Sombras',
    description: 'Grave e enigmático, segura o suspense nas pausas',
    gemini: { voice: 'Algenib', style: 'dark mystery narrator, low and intriguing, suspenseful pauses' },
    edge: { voice: 'pt-BR-AntonioNeural', rate: -8, pitch: -12 },
  },
  {
    id: 'dark_whisper',
    label: 'Sussurro do Abismo',
    description: 'Baixo e inquietante, para histórias de terror',
    gemini: { voice: 'Enceladus', style: 'hushed horror narrator, close and unsettling, slow' },
    edge: { voice: 'pt-BR-AntonioNeural', rate: -14, pitch: -18 },
  },
];

const BY_THEME: ReadonlyArray<[RegExp, string]> = [
  [/terror|horror|assombr|pesadelo|zumbi|lovecraft|cthulhu/i, 'dark_whisper'],
  [/mist[eé]rio|investiga|detetive|noir|sombri|g[oó]tic|vampir|suspense/i, 'mystery'],
  [/com[eé]dia|humor|engra[cç]ad|taverna|divertid|infantil|piada/i, 'tavern'],
  [/[eé]pic|guerra|batalha|drag|espacia|gal[aá]xia|her[oó]i|pirata|viking/i, 'epic'],
];

/** Narrador escolhido no painel ou, no automático, o que combina com o tema da campanha. */
export function resolveNarrator(style?: string, theme = ''): NarratorPersona {
  const id = NARRATORS.some((n) => n.id === style) ? style : BY_THEME.find(([re]) => re.test(theme))?.[1];
  return NARRATORS.find((n) => n.id === (id ?? 'audiobook'))!;
}
