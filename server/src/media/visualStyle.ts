import { VISUAL_STYLES } from '@rpg/shared';
import { normalizeText } from '../engine/transactions.js';

const BY_THEME: Array<[RegExp, string]> = [
  [/cyber|neon|hacker/, 'cyberpunk'],
  [/espac|ficcao|sci ?fi|futur|galax|nave|robo|alien|space/, 'scifi'],
  [/sombri|dark|terror|horror|gotic|vampir|lovecraft|cthulhu/, 'dark-fantasy'],
  [/faroeste|western|velho oeste|moderno|contempor|urban|policial|noir|investig|apocal|zumbi|histor|guerra/, 'realista'],
  [/anime|manga|shonen|isekai/, 'anime'],
  [/heroi|quadrinh/, 'quadrinhos'],
  [/infantil|conto de fada|fabula/, 'aquarela'],
];

/** Id de um estilo pronto, descrição livre ou, se vazio, o estilo deduzido do tema. */
export function resolveVisualStyle(style?: string, theme?: string): string {
  const chosen = style?.trim();
  if (chosen) return VISUAL_STYLES.find((s) => s.id === chosen)?.prompt ?? chosen.slice(0, 200);
  const t = normalizeText(theme ?? '');
  const id = BY_THEME.find(([re]) => re.test(t))?.[1] ?? 'fantasia';
  return VISUAL_STYLES.find((s) => s.id === id)!.prompt;
}
