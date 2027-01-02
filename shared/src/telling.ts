import { isCompanion } from './types.js';

/** Palavras que ligam orações: o que vem depois delas pode começar com quem age. */
const OPENS = new Set('e mas ou que se enquanto quando porque pois então aí depois logo assim onde como'.split(' '));
/** Depois de um nome, estas não são o que a pessoa faz: "a chave de Ana no bolso". */
const NOT_A_DEED = new Set('a o as os um uma à ao às aos de do da dos das em no na nos nas com para pra pro por pelo pela sem sob sobre até e ou que'.split(' '));
const ARTICLES = new Set(['o', 'a']);

/**
 * O herói de outra pessoa que um trecho contado põe para agir, falar ou decidir; vazio se nenhum.
 * Olha o lugar do nome na frase, e não o verbo: quem abre uma oração é quem faz. Como alvo ("abraço Ana"), o nome é livre.
 */
export function heroDecidedFor(told: string, heroes: Array<{ name: string; playerId?: string }>, tellerId: string): string | undefined {
  const firstOf = (name: string) => name.trim().split(/\s+/)[0].toLowerCase();
  const nameOf = new Map(heroes.map((h) => [firstOf(h.name), h]));
  const surnames = new Map(heroes.map((h) => [firstOf(h.name), h.name.trim().toLowerCase().split(/\s+/).slice(1)]));
  const tokens = told.match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*|["“”«»]|[^\s\p{L}\p{N}]/gu) ?? [];
  const isWord = (t?: string) => Boolean(t && /^[\p{L}\p{N}]/u.test(t));
  const isQuote = (t?: string) => Boolean(t && /^["“”«»]$/.test(t));
  const isStop = (t?: string) => t === undefined || /^[.!?;\n]$/.test(t);
  /** Onde termina o nome que começa em `i`, ou -1 se ali não há um herói. */
  const nameEnd = (i: number): number => {
    const t = tokens[i]?.toLowerCase();
    if (!t || !nameOf.has(t)) return -1;
    let end = i + 1;
    for (const s of surnames.get(t)!) if (tokens[end]?.toLowerCase() === s) end += 1;
    return end;
  };
  const other = (i: number) => {
    const h = nameOf.get(tokens[i].toLowerCase())!;
    return h.playerId !== tellerId && !isCompanion(h.playerId) ? h.name : undefined;
  };
  let quotes = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (isQuote(tokens[i])) quotes += 1;
    const end = nameEnd(i);
    if (end < 0 || quotes % 2 === 1) continue;
    const article = ARTICLES.has(tokens[i - 1]?.toLowerCase() ?? '');
    // "a luz apaga" não é a heroína Luz: depois de artigo, só com maiúscula.
    if (article && !/^\p{Lu}/u.test(tokens[i])) continue;
    const before = tokens[i - (article ? 2 : 1)];
    // “Vou embora”, diz Ana.
    const spoke = [2, 3].some((n) => isWord(tokens[i - (article ? 2 : 1)]) && isQuote(tokens[i - (article ? 1 : 0) - n]));
    if (spoke && other(i)) return other(i);
    const first = isStop(before) || before === ':' || isQuote(before);
    if (!first && isWord(before) && !OPENS.has(before!.toLowerCase())) continue;
    // "Ana, Beto e Caio fogem": quem age é a lista inteira.
    const group = [i];
    let at = end;
    for (;;) {
      if (!/^(?:,|e)$/i.test(tokens[at] ?? '')) break;
      const next = at + (ARTICLES.has(tokens[at + 1]?.toLowerCase() ?? '') ? 2 : 1);
      const stop = nameEnd(next);
      if (stop < 0) break;
      group.push(next);
      at = stop;
    }
    const after = tokens[at];
    // Quem abre a frase é quem age, mesmo com algo no meio: "Ana, com medo, foge".
    const rest = tokens.slice(at);
    const stop = rest.findIndex((x) => isStop(x));
    const acts = first ? rest.slice(0, stop < 0 ? undefined : stop).some(isWord) : isWord(after) && !NOT_A_DEED.has(after!.toLowerCase());
    if (!acts) continue;
    const who = group.map(other).find(Boolean);
    if (who) return who;
  }
  return undefined;
}

export const TELLING = /^Conto:\s*/;
export const notYours = (name: string) => `O que ${name} faz é de quem joga com ${name}. Conte o que o seu personagem fez ou o que aconteceu em volta.`;
