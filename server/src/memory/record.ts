import type { GameEvent, WorldFact } from '@rpg/shared';
import { excerpt } from '../ai/lexicon.js';
import type { GameDatabase } from '../db/database.js';
import { normalizeText } from '../engine/transactions.js';

/**
 * Nomes próprios que o jogador disse e que a história nunca trouxe. O que ele mesmo contou antes não conta como registro:
 * senão bastaria repetir uma lembrança inventada para ela virar verdade.
 */
export function unheardNames(db: GameDatabase, campaignId: string, spoken: string[], world: unknown[]): string[] {
  const known = ` ${normalizeText(JSON.stringify(world))} `;
  const names = spoken.flatMap((s) => [...s.matchAll(/(?<=[\p{L}\d,;][ ]["“']?)\p{Lu}[\p{L}'’-]{2,}/gu)].map((m) => m[0]));
  const told = db.listStoryEvents(campaignId, 40).filter((e) => e.type !== 'player_action' && e.type !== 'table_talk').map((e) => normalizeText(e.content)).join(' ');
  return [...new Set(names)].filter((name) => {
    const plain = normalizeText(name);
    if (!plain || known.includes(` ${plain} `) || ` ${told} `.includes(` ${plain} `)) return false;
    return !db.searchEventsFts(campaignId, `"${plain}"`, 20).some((e) => e.type !== 'player_action' && e.type !== 'table_talk');
  });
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
