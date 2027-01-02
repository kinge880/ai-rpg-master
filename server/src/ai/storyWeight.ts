import type { GameEvent } from '@rpg/shared';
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
const TOLD = /^Conto:\s*/;

/** No modo história o jogador também pode escrever um trecho: vale como acontecido, não como tentativa. */
export const isTold = (content: string): boolean => TOLD.test(content);

export const toldLines = (actions: Array<Pick<GameEvent, 'actorName' | 'content'>>): string =>
  [
    '[CONTADO PELO JOGADOR · já aconteceu]:',
    ...actions.map((a) => `- ${a.actorName || 'Jogador'}: ${a.content.replace(TOLD, '')}`),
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
          result: { type: 'string', enum: t.options, description: 'nada_em_jogo só quando nem falhar nem conseguir mudaria algo.' },
          price: { type: 'string', description: 'Com consegue_com_preco ou nao_consegue: o fato novo, visível, que atrapalha o que o herói quer daqui em diante. Em até 12 palavras.' },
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

export const STORY_DIRECTION = `Não há dados: você decide agora o resultado de cada tentativa, pelo que o herói sabe fazer, pelo que já aconteceu e por quem se opõe. beats mostra esse mesmo resultado. O preço nasce da situação, pesa de verdade e continua valendo nas próximas cenas; em a_rules, só o que ele muda na ficha. Por dinheiro ninguém arrisca a vida, trai os seus nem entrega o que ama: a pessoa recusa do jeito dela.`;
