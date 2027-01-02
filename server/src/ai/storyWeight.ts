import { TELLING, type GameEvent, type WorldFact } from '@rpg/shared';
import { isGrounded } from './sceneFacts.js';
import { closeness, contentStems } from './lexicon.js';
import { normalizeText } from '../engine/transactions.js';

/**
 * O que o dado faz pelo RPG, no modo história: nem tudo dá certo, e o que dá certo pode custar.
 * O Mestre escolhe o resultado de cada tentativa e o servidor só impede que a mesma sorte se repita sem fim.
 */
export const RESULTS = ['consegue', 'consegue_com_preco', 'nao_consegue', 'nada_em_jogo'] as const;
export type TryResult = (typeof RESULTS)[number];
export interface StoryOutcome {
  who: string;
  result: Exclude<TryResult, 'nada_em_jogo'>;
  /** O que custou ou o que veio no lugar. Só existe se a cena conta. */
  price?: string;
}
export interface StoryTry {
  key: string;
  who: string;
  options: TryResult[];
}

/** Quem só espera, olha ou conversa não arrisca nada. */
const AIMS = ['tenta_mudar_descobrir_ou_convencer', 'so_espera_olha_ou_conversa'] as const;
/** Ganho, problema dos outros e problema que já havia não são o custo desta tentativa. */
const PRICES = ['problema_novo_dele', 'problema_que_ja_havia', 'problema_de_outra_pessoa', 'ganho_ou_alivio'] as const;

/** Depois de tantas tentativas iguais seguidas, a próxima precisa ser outra coisa. */
const SAME_LUCK = 2;

/** No modo história o jogador também pode escrever um trecho: vale como acontecido, não como tentativa. */
export const isTold = (content: string): boolean => TELLING.test(content);

export const toldLines = (actions: Array<Pick<GameEvent, 'actorName' | 'content'>>): string =>
  [
    '[CONTADO PELO JOGADOR · já aconteceu]:',
    ...actions.map((a) => `- ${a.actorName || 'Jogador'}: ${a.content.replace(TELLING, '')}`),
    'A cena começa com isso feito e mostra o que provoca: está em beats e, se mexe em ficha, em a_rules. Só não vale a parte que decide por outro herói ou que desmente um fato já contado: essa não acontece.',
  ].join('\n');

const outcomesOf = (e: GameEvent): StoryOutcome[] => (Array.isArray(e.metadata?.outcomes) ? (e.metadata.outcomes as StoryOutcome[]) : []);

/** Quem foi decidido por outra pessoa. A IA diz quem; recusar é com o servidor. */
export interface ToldCheck {
  key: string;
  event: GameEvent;
  others: string[];
}
const NOBODY = 'nenhum';

export const toldChecks = (told: GameEvent[], othersOf: (e: GameEvent) => string[]): ToldCheck[] =>
  told.map((event) => ({ event, others: othersOf(event) })).filter((t) => t.others.length > 0).map((t, i) => ({ key: `a_0_told_${i + 1}`, ...t }));

export const toldFields = (checks: ToldCheck[]): Record<string, unknown> =>
  Object.fromEntries(
    checks.map((c) => [
      c.key,
      {
        type: 'string',
        enum: [NOBODY, ...c.others],
        description: `${c.event.actorName} contou: "${c.event.content.replace(TELLING, '').slice(0, 400)}". Qual destes, que são de outros jogadores, faz, escolhe, diz ou sente algo aí, por si ou porque o trecho o leva a isso? ${NOBODY} se só é citado, visto, tocado ou atingido.`,
      },
    ])
  );

export const readTold = (args: Record<string, unknown> | undefined, checks: ToldCheck[]): Array<{ event: GameEvent; hero: string }> =>
  checks.flatMap((c) => {
    const hero = c.others.find((o) => normalizeText(o) === normalizeText(String(args?.[c.key] ?? '')));
    return hero ? [{ event: c.event, hero }] : [];
  });

/** Uma pergunta por herói que tenta algo. `past`: a história até aqui; sai dela, e não de um contador, para o desfazer valer. */
export function storyTries(heroes: string[], past: GameEvent[]): StoryTry[] {
  return [...new Set(heroes)].map((who, i) => {
    const last = past.flatMap(outcomesOf).filter((o) => normalizeText(o.who) === normalizeText(who)).slice(-SAME_LUCK);
    const worn = last.length === SAME_LUCK && last.every((o) => o.result === last[0].result) ? last[0].result : undefined;
    return { key: `a_try_${i + 1}`, who, options: RESULTS.filter((r) => r !== worn) };
  });
}

export const tryFields = (tries: StoryTry[]): Record<string, unknown> =>
  Object.fromEntries(
    tries.map((t) => [
      t.key,
      {
        type: 'object',
        description: `No que deu a tentativa de ${t.who} nesta cena.`,
        properties: {
          aims: { type: 'string', enum: [...AIMS], description: `O que a fala de ${t.who} faz, e não o que acontece em volta.` },
          result: { type: 'string', enum: t.options, description: 'nada_em_jogo quando o herói não tenta mudar nada, ou quando nem falhar nem conseguir mudaria algo.' },
          price: { type: 'string', description: 'Com consegue_com_preco ou nao_consegue: o fato novo, visível, diferente dos preços que já valem, que atrapalha o que o herói quer daqui em diante. Em até 12 palavras.' },
          price_is: { type: 'string', enum: [...PRICES], description: `O que esse fato é para ${t.who}.` },
        },
        required: ['aims', 'result'],
      },
    ])
  );

/** `idle`: quem o árbitro disse que fez só o que qualquer pessoa consegue. `worth`: o preço é mesmo novo. */
export function readTries(args: Record<string, unknown> | undefined, tries: StoryTry[], idle: string[] = [], worth: (who: string, price: string) => boolean = () => true): StoryOutcome[] {
  let priced = false;
  return tries.flatMap((t): StoryOutcome[] => {
    const said = args?.[t.key];
    if (!said || typeof said !== 'object') return [];
    const { aims, result, price, price_is } = said as Record<string, unknown>;
    if (aims === AIMS[1] || idle.includes(t.who)) return [];
    if (result !== 'consegue' && result !== 'consegue_com_preco' && result !== 'nao_consegue') return [];
    const given = result !== 'consegue' && (price_is === undefined || price_is === PRICES[0]) && typeof price === 'string' ? price.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
    // Um preço novo por cena: vários de uma vez viram uma lista de queixas.
    const cost = given && !priced && worth(t.who, given) ? given : '';
    priced ||= Boolean(cost);
    return [{ who: t.who, result, ...(cost ? { price: cost } : {}) }];
  });
}

/** Preços perguntados por cena: poucos, para a cena não virar uma lista de queixas. */
const MAX_OWED = 2;
const WEIGHTS = ['atrapalha', 'nao_cabe_aqui', 'acabou'] as const;
/** Cenas que um preço descansa depois de aparecer, se ninguém falar dele. */
export const PRICE_RESTS = 2;
/** Cenas em que o preço resolvido não volta como se fosse novo. */
const SETTLED_FOR = 8;

/** O assunto de um texto, sem o nome das pessoas: o ombro de Brida, e não Brida. */
const topic = (text: string, names: string) => {
  const folk = contentStems(names);
  return new Set([...contentStems(text)].filter((w) => !folk.has(w)));
};
export const sameTopic = (a: string, b: string, names: string): boolean => {
  const of = topic(b, names);
  return [...topic(a, names)].some((w) => of.has(w));
};

/** O preço que a pessoa já paga, ou de que acabou de se livrar, não nasce outra vez. */
export function isOldPrice(facts: WorldFact[], who: string, price: string, names: string, scenes: string[], closing: string[] = []): 'aberto' | 'resolvido' | undefined {
  const since = scenes.slice(-SETTLED_FOR)[0] ?? '';
  const mine = facts.filter((f) => f.price && f.people.some((p) => normalizeText(p) === normalizeText(who)) && sameTopic(price, f.text, names));
  if (mine.some((f) => closing.includes(f.id) || (f.status === 'closed' && (f.closedAt ?? '') >= since))) return 'resolvido';
  return mine.some((f) => f.status === 'open') ? 'aberto' : undefined;
}

export interface OwedPrice {
  key: string;
  fact: WorldFact;
}
export interface PriceShown {
  who: string;
  factId: string;
  shows: string;
  over: boolean;
}

/** Os preços em aberto que alguém citou agora e, de quem age, o que não aparece há mais tempo. Quem acabou de aparecer descansa. */
export function owedPrices(facts: WorldFact[], acting: string[], said: string, seen: Record<string, number>, names: string, rested: string[] = []): OwedPrice[] {
  const heroes = new Set(acting.map(normalizeText));
  return facts
    .filter((f) => f.price && f.status === 'open')
    .map((fact) => ({ fact, near: sameTopic(said, fact.text, names) ? closeness(said, fact.text) : 0, last: seen[fact.text] ?? Infinity }))
    .filter(({ fact, near }) => near > 0 || (!rested.includes(fact.id) && fact.people.some((p) => heroes.has(normalizeText(p)))))
    .sort((a, b) => b.near - a.near || (a.last === b.last ? 0 : a.last - b.last))
    .slice(0, MAX_OWED)
    .map(({ fact }, i) => ({ key: `a_price_${i + 1}`, fact }));
}

export const owedFields = (owed: OwedPrice[]): Record<string, unknown> =>
  Object.fromEntries(
    owed.map((o) => [
      o.key,
      {
        type: 'object',
        description: `Preço que ${o.fact.people[0]} ainda paga: "${o.fact.text}". O que ele faz nesta cena.`,
        properties: {
          weighs: { type: 'string', enum: [...WEIGHTS], description: 'acabou só se alguém fez algo, agora ou antes, que desfaz isso.' },
          because: { type: 'string', description: 'Só com acabou: as palavras que desfazem isso, copiadas da fala de um jogador ou da história.' },
          shows: { type: 'string', description: 'Com atrapalha ou acabou: como isso aparece na cena, com o nome da coisa. Em até 12 palavras.' },
        },
        required: ['weighs'],
      },
    ])
  );

/** `story`: as falas de agora e as cenas desde que o preço nasceu. */
export const readOwed = (args: Record<string, unknown> | undefined, owed: OwedPrice[], names: string, story: (fact: WorldFact) => string): PriceShown[] => {
  const shown = owed.flatMap((o): PriceShown[] => {
    const said = args?.[o.key];
    if (!said || typeof said !== 'object') return [];
    const { weighs, shows, because } = said as Record<string, unknown>;
    const text = typeof shows === 'string' ? shows.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
    // Sem dizer como aparece, o preço continua como estava.
    if (!text || (weighs !== 'atrapalha' && weighs !== 'acabou')) return [];
    // Ninguém se livra de um preço porque o Mestre disse: alguém fez algo, e isso fala da mesma coisa.
    const proof = typeof because === 'string' ? because : '';
    if (weighs === 'acabou' && !(sameTopic(proof, o.fact.text, names) && isGrounded(proof, story(o.fact)))) return [];
    return [{ who: o.fact.people[0], factId: o.fact.id, shows: text, over: weighs === 'acabou' }];
  });
  // Um só pesa por cena.
  return shown.filter((p) => p.over || p === shown.find((x) => !x.over));
};

export const STORY_DIRECTION = `Não há dados: você decide agora o resultado de cada tentativa, pelo que o herói sabe fazer, pelo que já aconteceu e por quem se opõe. beats mostra esse mesmo resultado. O preço nasce da situação, pesa de verdade e continua valendo nas próximas cenas; quem só espera, olha ou conversa não paga nada; em a_rules, só o que ele muda na ficha. Por dinheiro ninguém arrisca a vida, trai os seus nem entrega o que ama: a pessoa recusa do jeito dela.`;
