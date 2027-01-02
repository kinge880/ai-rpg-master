import type { NarrativePlan, NPCEntity } from '@rpg/shared';
import { contentStems } from './lexicon.js';

/** Algo que só o Mestre sabe. */
export interface Secret {
  from: 'mundo' | 'ameaça' | 'mentira' | 'agenda';
  text: string;
  npc?: string;
}

export const sentences = (text: string): string[] =>
  (text.match(/[^.!?…\n]+(?:[.!?…]+["”»)*]*|\n|$)/g) ?? [])
    .map((s) => s.trim())
    .filter(Boolean)
    // "Parem!", grita ele: a fala e quem falou são uma frase só.
    .reduce<string[]>((all, s) => {
      const last = all.at(-1);
      if (last && /["”»]$/.test(last) && /^(?:[,;:—–-]|\p{Ll})/u.test(s)) all[all.length - 1] = `${last}${/^[,;:]/.test(s) ? '' : ' '}${s}`;
      else all.push(s);
      return all;
    }, []);

/** Uma fala que perdeu uma frase no meio continua com as aspas abertas e fechadas no lugar. */
function joinQuoted(parts: string[], keep: (s: string) => boolean): string {
  const opens = (open: boolean, s: string) => [...s].reduce((o, c) => (c === '"' ? !o : c === '“' || c === '«' ? true : c === '”' || c === '»' ? false : o), open);
  const [start, end] = parts.join(' ').includes('“') ? ['“', '”'] : parts.join(' ').includes('«') ? ['«', '»'] : ['"', '"'];
  const out: string[] = [];
  let was = false;
  let now = false;
  const close = () => {
    if (now && out.length > 0) out[out.length - 1] += end;
    now = false;
  };
  for (const s of parts) {
    if (keep(s)) {
      if (now && !was) close();
      const piece = was && !now ? start + s : s;
      out.push(piece);
      now = opens(was, s);
    }
    was = opens(was, s);
  }
  if (!was) close();
  return out.join(' ');
}

/** "Aldric diz que viajaram, mas estão nas catacumbas": a mentira é para ser dita em cena, a verdade é que é segredo. */
function hiddenTruth(lie: string): string {
  const truth = lie.split(/\b(?:mas|por[ée]m|embora|na verdade|quando na verdade|s[óo] que)\b/i).slice(1).join(' ').trim();
  if (truth) return truth;
  return /\b(?:diz|dizem|afirma|jura|alega|conta|finge|garante)\b/i.test(lie) ? '' : lie;
}

/** Tudo o que o plano, a bíblia do mundo e os NPCs guardam e a mesa ainda não descobriu. */
export function collectSecrets(source: { worldBible?: string; narrativePlan?: Partial<NarrativePlan>; npcs?: NPCEntity[] }): Secret[] {
  const plan = source.narrativePlan ?? {};
  const dangers = [plan.approachingDanger, ...(plan.distantThreats ?? [])].flatMap((d) => (d && !d.triggered ? [d.description ?? ''] : []));
  const all: Secret[] = [
    ...sentences(source.worldBible ?? '').map((text) => ({ from: 'mundo' as const, text })),
    ...[...(plan.hiddenThreats ?? []), ...dangers].map((text) => ({ from: 'ameaça' as const, text })),
    ...(plan.npcLies ?? []).map((text) => ({ from: 'mentira' as const, text: hiddenTruth(text) })),
    ...(source.npcs ?? []).flatMap((n) => sentences(n.hiddenAgenda ?? '').map((text) => ({ from: 'agenda' as const, npc: n.name, text: `${n.name}: ${text}` }))),
  ];
  return all.filter((s) => s.text.trim().length >= 12);
}

/** Um texto conta um segredo quando traz quase todas as ideias dele, mesmo com outras palavras ao redor. */
function tells(said: Set<string>, secret: Set<string>): boolean {
  if (secret.size < 2) return false;
  const hits = [...secret].filter((w) => said.has(w)).length;
  return hits >= Math.max(Math.min(3, secret.size), Math.ceil(secret.size * 0.6));
}

export interface Leak {
  secret: Secret;
  sentence: string;
}

/**
 * Trechos que contam um segredo ainda não liberado. `hot`: segredos já contados em outra parte do mesmo texto. `known` é o que já é público ou o que o Mestre decidiu revelar agora.
 */
export function findLeaks(text: string, secrets: Secret[], known: string[] = [], hot: Secret[] = []): Leak[] {
  const parts = sentences(text);
  const stems = parts.map(contentStems);
  const public_ = known.flatMap(sentences).map(contentStems);
  const leaks: Leak[] = [];
  for (const secret of secrets) {
    const idea = contentStems(secret.text);
    if (public_.some((k) => tells(k, idea))) continue;
    const told = stems.map((said) => tells(said, idea));
    if (!told.includes(true) && !hot.includes(secret)) continue;
    // Quem já contou o segredo costuma voltar a ele em pedaços: aí bastam duas ideias que a mesa nunca ouviu.
    const fresh = [...idea].filter((w) => !public_.some((k) => k.has(w)));
    parts.forEach((sentence, i) => {
      if (told[i] || fresh.filter((w) => stems[i].has(w)).length >= 2) leaks.push({ secret, sentence });
    });
  }
  return leaks;
}

/** Tira do texto as frases dadas, sem mexer no resto. */
export function dropSentences(text: string, bad: string[]): string {
  const gone = new Set(bad.map((s) => s.trim()));
  return text
    .split(/\n/)
    .map((line) => {
      const parts = sentences(line);
      if (!parts.some((s) => gone.has(s))) return line;
      // "Ele se abaixa" logo depois da frase cortada fala da mesma pessoa e ficaria solto.
      let after = false;
      return joinQuoted(parts, (s) => (after = gone.has(s) || (after && /^(?:el[ea]s?|seus?|suas?)\s/i.test(s)), !after));
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
