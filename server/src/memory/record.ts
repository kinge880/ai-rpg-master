import { WORLD_FACT_LABELS, type Character, type GameEvent, type WorldFact } from '@rpg/shared';
import { closeness, contentStems, contentWords, excerpt, stem } from '../ai/lexicon.js';
import type { GameDatabase } from '../db/database.js';
import { normalizeText } from '../engine/transactions.js';

/** Diz se a história já trouxe uma palavra. O que o jogador mesmo contou não vale: bastaria repetir uma lembrança inventada para ela virar verdade. */
function hearing(db: GameDatabase, campaignId: string, world: unknown[]): (query: string, test: (words: string[]) => boolean) => boolean {
  const words = (s: string) => normalizeText(s).split(' ');
  // A cena em que alguém disse "não sei de anel nenhum" cita o anel, e não o torna verdadeiro.
  const shows = (e: GameEvent, test: (words: string[]) => boolean) =>
    e.type !== 'player_action' && e.type !== 'table_talk' && test(words(e.content)) && !test(((e.metadata?.imagined as string[] | undefined) ?? []).flatMap(words));
  // Cada coisa do mundo à parte: um anel aqui e uma moeda de prata ali não fazem um anel de prata.
  const units = (v: unknown): string[] => {
    if (typeof v === 'string') return [v];
    if (Array.isArray(v)) return v.flatMap(units);
    if (!v || typeof v !== 'object') return [];
    const parts = Object.values(v);
    return [parts.filter((p) => typeof p === 'string').join(' '), ...parts.filter((p) => typeof p === 'object').flatMap(units)];
  };
  const known = units(world).map(words);
  const latest = db.listStoryEvents(campaignId, 40);
  return (query, test) => known.some(test) || latest.some((e) => shows(e, test)) || db.searchEventsFts(campaignId, query, 20).some((e) => shows(e, test));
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
export function neverSeen(db: GameDatabase, campaignId: string, thing: string, /** As palavras contam juntas: moedas de prata não provam um anel de prata. */ whole = false): boolean {
  const roots = [...contentStems(thing)];
  if (roots.length === 0) return false;
  const world = [db.listCharacters(campaignId), db.listNPCs(campaignId), db.getWorldFacts(campaignId), db.getQuests(campaignId), db.getCampaignSecrets(campaignId)];
  const heard = hearing(db, campaignId, world);
  if (whole) return !heard(roots.map((root) => `${root}*`).join(' '), (words) => roots.every((root) => words.some((w) => stem(w) === root)));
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
    'Pergunta sobre o passado se responde com este registro, na própria cena: o nome, a palavra ou o número exato, dito por quem sabe ou lembrado pelo personagem, e vai também em a_answers. Lembrança que não está aqui, nos fatos nem nas últimas cenas não aconteceu: ninguém a confirma, e quem ouve estranha ou diz que não foi assim. Mostrar, lembrar ou dizer que tem algo não põe nada na mochila.',
  ];
}

/** O que a mesa perguntou ao passado. Pedido junto com a cena: a resposta estava no contexto, e o texto só repetia a pergunta. */
export const ANSWER_FIELD = {
  a_answers: {
    type: 'array',
    maxItems: 3,
    description: 'Uma entrada para cada fala que pergunta sobre algo de antes, tenta lembrar ou conta algo como já acontecido. Vazio se nenhuma.',
    items: {
      type: 'object',
      properties: {
        a_who: { type: 'string', description: 'O personagem de jogador que falou.' },
        b_about: { type: 'string', description: 'Só o nome da coisa ou pessoa de que a fala trata.' },
        c_basis: { type: 'string', enum: ['esta_registrado', 'nao_esta_registrado', 'nao_e_sobre_o_passado'], description: 'O registro, os fatos, a ficha ou as cenas dizem isso?' },
        d_answer: { type: 'string', description: 'A própria informação pedida, em uma frase: o nome, a palavra, o número ou o lugar exato. Vazio se não está registrado.' },
      },
      required: ['a_who', 'b_about', 'c_basis', 'd_answer'],
    },
  },
};
export interface PastAnswer {
  who: string;
  about: string;
  basis: string;
  text: string;
}
const bare = (s: string) => s.replace(/[.\s]+$/, '');
/** O nome da gaveta em que o fato está guardado é do registro, não da história. */
const unlabeled = (s: string) => {
  const [head, ...rest] = s.split(':');
  return rest.length > 0 && Object.values(WORLD_FACT_LABELS).some((l) => normalizeText(l) === normalizeText(head)) ? rest.join(':').trim() : s;
};
/** "Brida: Tenho medo de sinos" é a fala guardada palavra por palavra. */
const asTold = (fact: string) => fact.replace(/^([^:]{2,40}): (.+)$/, '$1 disse: "$2"');
/** A lembrança contada pelo narrador, sem repetir o nome de quem lembra. */
const remembers = (who: string, fact: string) => {
  const told = bare(fact.startsWith(`${who} `) ? fact.slice(who.length + 1) : fact);
  return `${who} busca na memória e se lembra: ${told}.`;
};

/** O que a cena precisa responder sobre o passado. Só vale o que o registro sustenta e o que não está já na própria pergunta. */
export function settleAnswers(source: {
  answers: PastAnswer[];
  /** Quem perguntou ou tentou lembrar, pela leitura das falas. */
  asks: Set<string>;
  /** A leitura das falas não chegou: só uma pergunta escrita como pergunta mostra que alguém quer saber. */
  unread?: boolean;
  speeches: Array<{ who: string; text: string }>;
  facts: WorldFact[];
  /** Tudo que os jogadores já podem saber. */
  known: string[];
  characters: Character[];
  people: string[];
}): { told: Array<{ who: string; line: string; adds: string[] }>; blank: PastAnswer[] } {
  const names = contentStems(source.people.join(' '));
  const ground = contentStems([...source.known, ...source.facts.map((f) => f.text), JSON.stringify(source.characters)].join(' '));
  const told: Array<{ who: string; line: string; adds: string[] }> = [];
  const blank: PastAnswer[] = [];
  for (const { who, text } of source.speeches) {
    const said = contentStems(text);
    const own = contentStems(who);
    const adds = (s: string) => [...contentStems(s)].filter((w) => !said.has(w) && !own.has(w));
    const given = source.answers.find((a) => normalizeText(a.who) === normalizeText(who) && a.basis !== 'nao_e_sobre_o_passado');
    // Contar com o que já houve, ao agir, não é perguntar: a cena segue sem recitar o passado.
    const wants = source.asks.has(who) || (Boolean(source.unread) && /\?/.test(text));
    const fresh = wants && given?.basis === 'esta_registrado' ? adds(given.text) : [];
    const answered = fresh.length > 0 && fresh.filter((w) => ground.has(w)).length * 2 >= fresh.length;
    if (answered) told.push({ who, line: remembers(who, asTold(unlabeled(given!.text))), adds: fresh });
    // O Mestre não respondeu, ou deu voltas sem tocar no que está anotado: vale o fato que trata do mesmo assunto, além do nome das pessoas.
    const subject = contentWords(text).filter((w) => !names.has(stem(w))).join(' ');
    const fact = source.facts.filter((f) => f.status === 'open').map((f) => ({ f, near: closeness(subject, f.text) })).filter((x) => x.near >= 2 && adds(x.f.text).some((w) => !names.has(w))).sort((a, b) => b.near - a.near)[0]?.f;
    if (source.asks.has(who) && fact && !(answered && adds(fact.text).some((w) => !names.has(w) && fresh.includes(w)))) told.push({ who, line: remembers(who, asTold(fact.text)), adds: adds(fact.text) });
    else if (!answered && given?.basis === 'nao_esta_registrado' && !fact) blank.push(given);
  }
  return { told, blank };
}

/** O texto já traz a resposta, com as palavras que ela acrescenta à pergunta. */
export const answers = (text: string, adds: string[]): boolean => {
  const has = contentStems(text);
  return adds.filter((w) => has.has(w)).length * 2 > adds.length;
};

/** Só o que trata do mesmo assunto: uma fala qualquer que divide uma palavra com a pergunta só ocuparia espaço. */
export function onSubject(events: GameEvent[], asked: string, limit = 4): GameEvent[] {
  const near = events.map((e) => ({ e, score: closeness(asked, `${e.content} ${String(e.metadata?.searchTerms ?? '')}`) }));
  const best = Math.max(0, ...near.map((n) => n.score));
  return near.filter((n) => n.score > 0 && n.score * 2 > best).slice(0, limit).map((n) => n.e);
}
