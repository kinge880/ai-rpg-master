import crypto from 'node:crypto';
import type { WorldFact, WorldFactKind } from '@rpg/shared';
import { WORLD_FACT_LABELS } from '@rpg/shared';
import type { GameDatabase } from '../db/database.js';
import { closeness } from '../ai/lexicon.js';
import { normalizeText } from '../engine/transactions.js';

const MAX_FACTS = 120;
const MAX_TEXT = 240;
/** O Mestre lê a lista quase inteira: é ele quem liga "a palavra do portão" à senha anotada com outras palavras. */
export const MASTER_FACT_CHARS = 4000;
const CONTEXT_CHARS = 1100;

/** O que a conferência da narração encontrou de novo sobre o mundo. */
export interface WorldNews {
  facts: Array<{ kind: WorldFactKind; text: string; people: string[]; witnesses: string[]; evidence: string; /** Id do fato conhecido que este atualiza ou repete. */ replaces?: string }>;
  /** Ids dos fatos que a cena mostrou cumpridos ou desfeitos. */
  settled: string[];
}

const words = (text: string) => new Set(normalizeText(text).split(' ').filter((w) => w.length > 3));

/** Duas frases falam do mesmo fato quando quase todas as palavras da menor estão na outra. */
export function alike(a: string, b: string, share = 0.7): boolean {
  const [small, big] = [words(a), words(b)].sort((x, y) => x.size - y.size);
  if (small.size === 0) return normalizeText(a) === normalizeText(b);
  return [...small].filter((w) => big.has(w)).length / small.size >= share;
}

/** O mesmo texto, mesmo com as palavras em outra ordem. Semelhança não basta: "é aliado" e "não é mais aliado" diferem em duas palavras, e dizem o contrário. */
export function sameText(a: string, b: string): boolean {
  const key = (s: string) => [...new Set(normalizeText(s).split(' ').filter(Boolean))].sort().join(' ');
  return key(a) === key(b);
}

/** O que esta pessoa pode ver. Sem jogador, só o que é de todos. */
export const factsFor = (facts: WorldFact[], playerId?: string): WorldFact[] =>
  facts.filter((f) => !f.playerId || f.playerId === playerId);

/** Abre espaço tirando primeiro o que já se encerrou; o que o grupo fixou nunca sai sozinho. */
function trim(facts: WorldFact[]): WorldFact[] {
  const kept = [...facts];
  while (kept.length > MAX_FACTS) {
    const closed = kept.findIndex((f) => f.status === 'closed' && !f.pinned);
    const loose = closed >= 0 ? closed : kept.findIndex((f) => !f.pinned);
    kept.splice(Math.max(0, loose), 1);
  }
  return kept;
}

export function addWorldFact(
  db: GameDatabase,
  campaignId: string,
  fact: Pick<WorldFact, 'kind' | 'text' | 'people'> & Partial<Pick<WorldFact, 'knownBy' | 'playerId' | 'status'>> & { replaces?: string }
): WorldFact | undefined {
  const text = fact.text.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  if (!text) return undefined;
  let facts = db.getWorldFacts(campaignId);
  const samePeople = (f: WorldFact) => f.people.some((p) => fact.people.some((q) => normalizeText(p) === normalizeText(q)));
  const known = facts.find(
    (f) => f.playerId === fact.playerId && (f.kind === fact.kind || f.kind === 'note' || fact.kind === 'note') && (sameText(f.text, text) || (f.kind === 'death' && samePeople(f)))
  );
  if (known) return undefined;
  // O fato novo toma o lugar do antigo, que fica guardado como encerrado. O que o grupo fixou ou corrigiu só o grupo muda,
  // uma promessa só termina quando alguém a cumpre, e morte tem caminho próprio.
  const old = facts.find((f) => f.id === fact.replaces && f.playerId === fact.playerId && f.status === 'open' && !f.pinned && !f.edited);
  const aboutSame = old && (old.people.length === 0 || fact.people.length === 0 || samePeople(old)) && [...words(old.text)].some((x) => words(text).has(x));
  if (old && aboutSame && old.kind !== 'death' && (old.kind !== 'promise' || fact.kind === 'promise')) facts = facts.map((f) => (f === old ? { ...f, status: 'closed' as const } : f));
  const made: WorldFact = {
    id: crypto.randomUUID(),
    kind: fact.kind,
    text,
    people: fact.people.slice(0, 6),
    status: fact.status ?? 'open',
    createdAt: new Date().toISOString(),
    ...(fact.knownBy ? { knownBy: fact.knownBy } : {}),
    ...(fact.playerId ? { playerId: fact.playerId } : {}),
  };
  db.saveWorldFacts(campaignId, trim([...facts, made]));
  return made;
}

/** Guarda o que a cena publicada revelou. Testemunha é só quem existe como pessoa do mundo. */
export function recordWorldNews(db: GameDatabase, campaignId: string, news: WorldNews, playerId?: string): void {
  const npcs = new Map(db.listNPCs(campaignId).map((n) => [normalizeText(n.name), n.name]));
  const visible = new Set(factsFor(db.getWorldFacts(campaignId), playerId).map((f) => f.id));
  const settled = new Set(news.settled.filter((id) => visible.has(id)));
  if (settled.size > 0) {
    db.saveWorldFacts(campaignId, db.getWorldFacts(campaignId).map((f) => (settled.has(f.id) ? { ...f, status: 'closed' as const } : f)));
  }
  for (const f of news.facts.slice(0, 3)) {
    const knownBy = [...new Set([...f.witnesses, ...f.people].map((n) => npcs.get(normalizeText(n))).filter((n): n is string => Boolean(n)))];
    // Boato corre solto: não tem lista de quem sabe.
    addWorldFact(db, campaignId, { ...f, ...(f.kind === 'rumor' ? {} : { knownBy }), playerId });
  }
}

/** Alguém voltou da morte: o registro não pode continuar dizendo o contrário. */
export function closeDeath(db: GameDatabase, campaignId: string, name: string): void {
  const facts = db.getWorldFacts(campaignId);
  const isIt = (f: WorldFact) => f.kind === 'death' && f.status === 'open' && f.people.some((p) => normalizeText(p) === normalizeText(name));
  if (facts.some(isIt)) db.saveWorldFacts(campaignId, facts.map((f) => (isIt(f) ? { ...f, status: 'closed' as const } : f)));
}

/** Fatos que tratam do que foi dito agora, do mais próximo ao mais distante. Um fato encerrado também é lembrança. */
export const factsAbout = (facts: WorldFact[], asked: string): WorldFact[] =>
  facts.map((f) => ({ f, near: closeness(asked, `${WORLD_FACT_LABELS[f.kind]} ${f.text}`) })).filter((x) => x.near > 0).sort((a, b) => b.near - a.near).map((x) => x.f);

/** Linhas para a IA: o que o grupo fixou ou corrigiu, o que responde ao que foi dito agora e o que está em aberto, do mais novo ao mais antigo. */
export function worldFactLines(facts: WorldFact[], asked = '', limit = CONTEXT_CHARS): string[] {
  const about = new Set(factsAbout(facts, asked).slice(0, 5));
  const rank = (f: WorldFact) => (f.pinned ? 0 : f.edited ? 1 : about.has(f) ? 2 : 3);
  const order = facts.filter((f) => f.status === 'open' || f.pinned || about.has(f)).reverse().sort((a, b) => rank(a) - rank(b));
  const lines: string[] = [];
  let used = 0;
  for (const f of order) {
    const known = f.knownBy ? (f.knownBy.length ? ` (sabem: ${f.knownBy.join(', ')})` : ' (nenhum NPC sabe)') : '';
    const line = `- ${WORLD_FACT_LABELS[f.kind]}${f.status === 'closed' ? ' encerrada' : ''}${f.playerId ? ' SECRETA' : ''}: ${f.text}${known}`;
    if (used + line.length > limit) break;
    used += line.length;
    lines.push(line);
  }
  if (lines.length === 0) return [];
  return ['O QUE O MUNDO SABE (vale mais que a memória; um NPC só comenta o que está em Sabe ou um fato que traz o nome dele):', ...lines];
}
