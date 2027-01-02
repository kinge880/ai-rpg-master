import type { GameEvent, WorldFact } from '@rpg/shared';
import { closeness, contentStems, excerpt, stem } from '../ai/lexicon.js';
import type { GameDatabase } from '../db/database.js';
import { normalizeText } from '../engine/transactions.js';

/** Diz se a história já trouxe uma palavra. O que o jogador mesmo contou não vale: bastaria repetir uma lembrança inventada para ela virar verdade. */
function hearing(db: GameDatabase, campaignId: string, world: unknown[]): (query: string, test: (words: string[]) => boolean) => boolean {
  const words = (s: string) => normalizeText(s).split(' ');
  // A cena em que alguém disse "não sei de anel nenhum" cita o anel, e não o torna verdadeiro.
  const shows = (e: GameEvent, test: (words: string[]) => boolean) =>
    e.type !== 'player_action' && e.type !== 'table_talk' && test(words(e.content)) && !test(((e.metadata?.imagined as string[] | undefined) ?? []).flatMap(words));
  const known = words(JSON.stringify(world));
  const latest = db.listStoryEvents(campaignId, 40);
  return (query, test) => test(known) || latest.some((e) => shows(e, test)) || db.searchEventsFts(campaignId, query, 20).some((e) => shows(e, test));
}

/** Nomes próprios que o jogador disse e que a história nunca trouxe. */
export function unheardNames(db: GameDatabase, campaignId: string, spoken: string[], world: unknown[]): string[] {
  const names = spoken.flatMap((s) => [...s.matchAll(/(?<=[\p{L}\d,;][ ]["“']?)\p{Lu}[\p{L}'’-]{2,}/gu)].map((m) => m[0]));
  if (names.length === 0) return [];
  const heard = hearing(db, campaignId, world);
  return [...new Set(names)].filter((name) => {
    const plain = normalizeText(name);
    return plain && !heard(`"${plain}"`, (words) => words.includes(plain));
  });
}

/** O objeto de que o jogador fala como seu não está com ninguém do grupo, e a história nunca o mostrou. */
export function neverSeen(db: GameDatabase, campaignId: string, thing: string): boolean {
  const roots = [...contentStems(thing)];
  if (roots.length === 0) return false;
  const world = [db.listCharacters(campaignId), db.listNPCs(campaignId), db.getWorldFacts(campaignId), db.getQuests(campaignId), db.getCampaignSecrets(campaignId)];
  const heard = hearing(db, campaignId, world);
  return !roots.some((root) => heard(`${root}*`, (words) => words.some((w) => stem(w) === root)));
}

/** O registro mais próximo do que os jogadores disseram, e o que fazer quando ele não diz nada. */
export function recordLines(source: { facts: WorldFact[]; events: GameEvent[]; asked: string; unheard: string[] }): string[] {
  const lines = [
    ...source.facts.map((f) => `- ${f.text}${f.status === 'closed' ? ' (já encerrado)' : ''}`),
    // O que só o jogador disse é fala dele; o que a cena contou aconteceu.
    ...source.events.map((e) => `- ${e.type === 'player_action' ? `${e.actorName ?? 'Jogador'} disse ou tentou` : 'Aconteceu'}: ${excerpt(e.content, source.asked, 300)}`),
  ];
  return [
    '[REGISTRO DA CAMPANHA · o que há de mais próximo do que os jogadores acabaram de dizer]',
    ...(lines.length ? lines : ['- Nada parecido foi registrado.']),
    ...(source.unheard.length ? [`Nomes que só existem na fala do jogador, sem registro na história: ${source.unheard.join(', ')}.`] : []),
    'Pergunta sobre o passado se responde com este registro, na própria cena: o nome, a palavra ou o número exato, dito por quem sabe ou lembrado pelo personagem. Lembrança que não está aqui, nos fatos nem nas últimas cenas não aconteceu: ninguém a confirma, e quem ouve estranha ou diz que não foi assim. Mostrar, lembrar ou dizer que tem algo não põe nada na mochila.',
  ];
}

/** Só o que trata do mesmo assunto: uma fala qualquer que divide uma palavra com a pergunta só ocuparia espaço. */
export function onSubject(events: GameEvent[], asked: string, limit = 4): GameEvent[] {
  const near = events.map((e) => ({ e, score: closeness(asked, `${e.content} ${String(e.metadata?.searchTerms ?? '')}`) }));
  const best = Math.max(0, ...near.map((n) => n.score));
  return near.filter((n) => n.score > 0 && n.score * 2 > best).slice(0, limit).map((n) => n.e);
}
