import crypto from 'node:crypto';
import type { WorldFact, WorldFactKind } from '@rpg/shared';
import { factLabel } from '@rpg/shared';
import type { GameDatabase } from '../db/database.js';
import { closeness, contentStems } from '../ai/lexicon.js';
import { isGrounded } from '../ai/sceneFacts.js';
import { normalizeText } from '../engine/transactions.js';

const MAX_FACTS = 120;
const MAX_TEXT = 240;
/** O Mestre lê a lista quase inteira: é ele quem liga "a palavra do portão" à senha anotada com outras palavras. */
export const MASTER_FACT_CHARS = 4000;
const CONTEXT_CHARS = 1100;

/** O preço de uma tentativa entra na mesma lista, e só sai quando alguém resolve. */
export function recordPrice(db: GameDatabase, campaignId: string, who: string, price: string): WorldFact | undefined {
  const text = contentStems(price).size > 0 && normalizeText(price).includes(normalizeText(who).split(' ')[0]) ? price : `${who}: ${price}`;
  const known = db.getWorldFacts(campaignId).some((f) => f.price && f.status === 'open' && alike(f.text, text));
  return known ? undefined : addWorldFact(db, campaignId, { kind: 'note', text, people: [who], price: true });
}

export function closeFacts(db: GameDatabase, campaignId: string, ids: string[]): void {
  if (ids.length > 0) db.saveWorldFacts(campaignId, db.getWorldFacts(campaignId).map((f) => (ids.includes(f.id) ? { ...f, status: 'closed' as const } : f)));
}

/** O que a conferência da narração encontrou de novo sobre o mundo. */
export interface WorldNews {
  facts: Array<{ kind: WorldFactKind; text: string; people: string[]; witnesses: string[]; evidence: string; /** Ids dos fatos conhecidos que este atualiza ou repete. */ replaces?: string | string[] }>;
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
  fact: Pick<WorldFact, 'kind' | 'text' | 'people'> & Partial<Pick<WorldFact, 'knownBy' | 'playerId' | 'status' | 'price'>> & { replaces?: string | string[] }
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
  const ids = [fact.replaces ?? []].flat();
  const now = contentStems(text);
  const names = contentStems([...fact.people, ...db.listCharacters(campaignId).map((c) => c.name), ...db.listNPCs(campaignId).map((n) => n.name)].join(' '));
  /** O número que a IA deu pode estar errado. Dividir só o nome de alguém não faz o mesmo assunto, a não ser que seja o laço entre as mesmas duas pessoas. */
  const aboutSame = (f: WorldFact) =>
    (f.people.length === 0 || fact.people.length === 0 || samePeople(f)) &&
    ([...contentStems(f.text)].some((x) => now.has(x) && !names.has(x)) || f.people.filter((p) => fact.people.some((q) => normalizeText(p) === normalizeText(q))).length >= 2);
  const over = (f: WorldFact) =>
    ids.includes(f.id) && f.playerId === fact.playerId && f.status === 'open' && !f.price && !f.pinned && !f.edited && f.kind !== 'death' && (f.kind !== 'promise' || fact.kind === 'promise') && aboutSame(f);
  facts = facts.map((f) => (over(f) ? { ...f, status: 'closed' as const } : f));
  const made: WorldFact = {
    id: crypto.randomUUID(),
    kind: fact.kind,
    text,
    people: fact.people.slice(0, 6),
    status: fact.status ?? 'open',
    createdAt: new Date().toISOString(),
    ...(fact.knownBy ? { knownBy: fact.knownBy } : {}),
    ...(fact.price ? { price: true } : {}),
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

/** A fala guardada palavra por palavra e o mesmo fato reescrito nesta cena: fica o reescrito, desde que diga quase tudo da fala, ou do trecho dela de que saiu. */
export function dropRetold(db: GameDatabase, campaignId: string, spoken: string[], written: Array<{ text: string; evidence: string }>): void {
  const facts = db.getWorldFacts(campaignId);
  const names = contentStems([...db.listCharacters(campaignId).map((c) => c.name), ...db.listNPCs(campaignId).map((n) => n.name)].join(' '));
  const covers = (text: string, part: string) => {
    const said = [...contentStems(part)].filter((w) => !names.has(w));
    return said.length > 0 && said.filter((w) => contentStems(text).has(w)).length / said.length >= 0.6;
  };
  const retold = (f: WorldFact) => written.some((n) => covers(n.text, f.text) || (isGrounded(n.evidence, f.text) && covers(n.text, n.evidence)));
  const kept = facts.filter((f) => !spoken.includes(f.id) || f.pinned || f.edited || !retold(f));
  if (kept.length < facts.length) db.saveWorldFacts(campaignId, kept);
}

/** Os fatos que a cena pode mudar: os que tratam do que se passou nela e os mais novos, na ordem em que foram anotados. Só os últimos deixava de fora justamente o antigo que acabou de mudar. */
export function factsAtStake(facts: WorldFact[], scene: string, limit = 20): WorldFact[] {
  const open = facts.filter((f) => f.status === 'open');
  const near = open.map((f) => ({ f, near: closeness(f.text, scene) })).filter((x) => x.near > 1).sort((a, b) => b.near - a.near).slice(0, limit / 2).map((x) => x.f);
  const chosen = new Set([...near, ...[...open].reverse()].slice(0, limit + near.length).filter((f, i, all) => all.indexOf(f) === i).slice(0, limit));
  return open.filter((f) => chosen.has(f));
}

/** Alguém voltou da morte: o registro não pode continuar dizendo o contrário. */
export function closeDeath(db: GameDatabase, campaignId: string, name: string): void {
  const facts = db.getWorldFacts(campaignId);
  const isIt = (f: WorldFact) => f.kind === 'death' && f.status === 'open' && f.people.some((p) => normalizeText(p) === normalizeText(name));
  if (facts.some(isIt)) db.saveWorldFacts(campaignId, facts.map((f) => (isIt(f) ? { ...f, status: 'closed' as const } : f)));
}

/** Fatos que tratam do que foi dito agora, do mais próximo ao mais distante. Um fato encerrado também é lembrança. */
export const factsAbout = (facts: WorldFact[], asked: string): WorldFact[] =>
  facts.map((f) => ({ f, near: closeness(asked, `${factLabel(f)} ${f.text}`) })).filter((x) => x.near > 0).sort((a, b) => b.near - a.near).map((x) => x.f);

/** Linhas para a IA: o que o grupo fixou ou corrigiu, o que responde ao que foi dito agora e o que está em aberto, do mais novo ao mais antigo. */
export function worldFactLines(facts: WorldFact[], asked = '', limit = CONTEXT_CHARS): string[] {
  const about = new Set(factsAbout(facts, asked).slice(0, 5));
  const rank = (f: WorldFact) => (f.pinned ? 0 : f.edited ? 1 : about.has(f) ? 2 : 3);
  const order = facts.filter((f) => f.status === 'open' || f.pinned || about.has(f)).reverse().sort((a, b) => rank(a) - rank(b));
  const lines: string[] = [];
  let used = 0;
  for (const f of order) {
    const known = f.knownBy ? (f.knownBy.length ? ` (sabem: ${f.knownBy.join(', ')})` : ' (nenhum NPC sabe)') : '';
    const line = `- ${factLabel(f)}${f.status === 'closed' ? ' encerrada' : ''}${f.playerId ? ' SECRETA' : ''}: ${f.text}${known}`;
    if (used + line.length > limit) break;
    used += line.length;
    lines.push(line);
  }
  if (lines.length === 0) return [];
  return ['O QUE O MUNDO SABE (vale mais que a memória; um NPC só comenta o que está em Sabe ou um fato que traz o nome dele):', ...lines];
}
