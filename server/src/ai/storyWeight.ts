import { TELLING, type GameEvent, type WorldFact } from '@rpg/shared';
import { closeness } from './lexicon.js';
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
          result: { type: 'string', enum: t.options, description: 'nada_em_jogo quando o herói não tenta mudar nada, ou quando nem falhar nem conseguir mudaria algo.' },
          price: { type: 'string', description: 'Com consegue_com_preco ou nao_consegue: o fato novo, visível, diferente dos preços que já valem, que atrapalha o que o herói quer daqui em diante. Em até 12 palavras.' },
        },
        required: ['result'],
      },
    ])
  );

export function readTries(args: Record<string, unknown> | undefined, tries: StoryTry[]): StoryOutcome[] {
  return tries.flatMap((t): StoryOutcome[] => {
    const said = args?.[t.key];
    if (!said || typeof said !== 'object') return [];
    const { result, price } = said as Record<string, unknown>;
    if (result !== 'consegue' && result !== 'consegue_com_preco' && result !== 'nao_consegue') return [];
    const cost = result !== 'consegue' && typeof price === 'string' ? price.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
    return [{ who: t.who, result, ...(cost ? { price: cost } : {}) }];
  });
}

/** Preços perguntados por cena: poucos, para a cena não virar uma lista de queixas. */
const MAX_OWED = 2;
const WEIGHTS = ['atrapalha', 'nao_cabe_aqui', 'acabou'] as const;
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

/** Os preços em aberto de quem age agora: primeiro o que tem a ver com a ação, depois o que não aparece há mais tempo. */
export function owedPrices(facts: WorldFact[], acting: string[], said: string, seen: Record<string, number>): OwedPrice[] {
  const names = new Set(acting.map(normalizeText));
  return facts
    .filter((f) => f.price && f.status === 'open' && f.people.some((p) => names.has(normalizeText(p))))
    .map((fact) => ({ fact, near: closeness(said, fact.text), last: seen[fact.text] ?? Infinity }))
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
          shows: { type: 'string', description: 'Com atrapalha ou acabou: como isso aparece na cena, com o nome da coisa. Em até 12 palavras.' },
        },
        required: ['weighs'],
      },
    ])
  );

export const readOwed = (args: Record<string, unknown> | undefined, owed: OwedPrice[]): PriceShown[] =>
  owed.flatMap((o) => {
    const said = args?.[o.key];
    if (!said || typeof said !== 'object') return [];
    const { weighs, shows } = said as Record<string, unknown>;
    const text = typeof shows === 'string' ? shows.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
    // Sem dizer como aparece, o preço continua como estava.
    return text && (weighs === 'atrapalha' || weighs === 'acabou') ? [{ who: o.fact.people[0], factId: o.fact.id, shows: text, over: weighs === 'acabou' }] : [];
  });

export const STORY_DIRECTION = `Não há dados: você decide agora o resultado de cada tentativa, pelo que o herói sabe fazer, pelo que já aconteceu e por quem se opõe. beats mostra esse mesmo resultado. O preço nasce da situação, pesa de verdade e continua valendo nas próximas cenas; em a_rules, só o que ele muda na ficha. Por dinheiro ninguém arrisca a vida, trai os seus nem entrega o que ama: a pessoa recusa do jeito dela.`;
