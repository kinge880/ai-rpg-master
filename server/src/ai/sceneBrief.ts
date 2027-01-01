import type { AIGenerateResult, AIToolDefinition } from './types.js';
import { dropSentences, findLeaks, type Secret } from './secrets.js';

/**
 * O que o Mestre, que conhece os segredos, entrega ao narrador, que não conhece.
 * Só passa daqui o que os personagens podem perceber.
 */
export const BRIEF_TOOL: AIToolDefinition = {
  name: 'direct_scene',
  description:
    'OBRIGATÓRIA para encerrar a resposta: entrega a cena ao narrador. Ele NÃO conhece seus segredos e escreve só com o que estiver aqui. Chame junto com as outras ferramentas e não escreva a narração no texto.',
  parameters: {
    type: 'object',
    properties: {
      intents: {
        type: 'array',
        description: 'Como você leu cada ação dos jogadores.',
        items: {
          type: 'object',
          properties: {
            actor: { type: 'string' },
            action: { type: 'string', enum: ['attack', 'leap', 'steal', 'social', 'examine', 'move', 'item', 'magic', 'rest', 'other'] },
            modality: {
              type: 'string',
              enum: ['done', 'negated', 'aborted', 'conditional', 'hypothetical', 'question', 'bluff'],
              description: 'done: fez. Os outros não aconteceram de verdade.',
            },
          },
          required: ['actor', 'action', 'modality'],
        },
      },
      beats: {
        type: 'array',
        items: { type: 'string' },
        description:
          'De 2 a 5 acontecimentos em ordem, só o que se vê, ouve ou sente: primeiro o resultado do que CADA personagem fez, pelo nome, depois a reação do mundo. Se pediu um teste, pare antes do resultado. Nunca explique o motivo escondido.',
      },
      npcs: {
        type: 'array',
        description: 'NPCs que agem na cena, cada um com jeito próprio.',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            reaction: { type: 'string', description: 'O que faz e o tom, conforme o temperamento, o que quer e o que já viveu com o grupo.' },
            says: { type: 'string', description: 'O que afirma em voz alta. Pode ser mentira: não avise que é.' },
            tell: { type: 'string', description: 'Sinal visível que um jogador atento pode notar, sem explicar.' },
          },
          required: ['name', 'reaction'],
        },
      },
      reveals: {
        type: 'array',
        items: { type: 'string' },
        description: 'Segredos que os personagens descobrem DE VERDADE nesta cena, por mérito do que fizeram. Quase sempre vazio.',
      },
      hook: { type: 'string', description: 'A situação em aberto que pede uma decisão dos jogadores.' },
      pace: { type: 'string', enum: ['rapido', 'normal', 'lento'], description: 'rapido em luta e fuga, lento em mistério e conversa.' },
    },
    required: ['beats', 'hook'],
  },
};

export interface SceneBrief {
  intents: Array<{ actor?: string; action?: string; modality?: string }>;
  beats: string[];
  npcs: Array<{ name: string; reaction: string; says?: string; tell?: string }>;
  reveals: string[];
  hook: string;
  pace: 'rapido' | 'normal' | 'lento';
}

const text = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : []);
const objects = (v: unknown) => list(v).filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object');

export function readBrief(args: Record<string, unknown> | undefined): SceneBrief | undefined {
  if (!args) return undefined;
  const brief: SceneBrief = {
    intents: objects(args.intents).map((i) => ({ actor: text(i.actor), action: text(i.action), modality: text(i.modality) })),
    beats: list(args.beats).map(text).filter(Boolean).slice(0, 8),
    npcs: objects(args.npcs)
      .map((n) => ({ name: text(n.name), reaction: text(n.reaction), says: text(n.says) || undefined, tell: text(n.tell) || undefined }))
      .filter((n) => n.name)
      .slice(0, 6),
    reveals: list(args.reveals).map(text).filter(Boolean).slice(0, 3),
    hook: text(args.hook),
    pace: args.pace === 'rapido' || args.pace === 'lento' ? args.pace : 'normal',
  };
  return brief.beats.length > 0 || brief.npcs.length > 0 ? brief : undefined;
}

/** O Mestre respondeu com a cena pronta em vez do roteiro: o texto dele vira o roteiro. */
export const briefFromDraft = (draft: string): SceneBrief => ({ intents: [], beats: [draft.trim()], npcs: [], reveals: [], hook: '', pace: 'normal' });

export const briefFrom = (res: AIGenerateResult): SceneBrief | undefined =>
  readBrief(res.toolCalls.find((t) => t.name === BRIEF_TOOL.name)?.arguments);

/** Última porta antes do narrador: uma frase do roteiro que conta um segredo não liberado não passa. */
export function sanitizeBrief(brief: SceneBrief, secrets: Secret[], known: string[]): { brief: SceneBrief; removed: string[] } {
  const removed: string[] = [];
  const open = [...known, ...brief.reveals];
  const clean = (s: string) => {
    const bad = findLeaks(s, secrets, open).map((l) => l.sentence);
    removed.push(...bad);
    return bad.length ? dropSentences(s, bad) : s;
  };
  const beats = brief.beats.map(clean).filter(Boolean);
  const npcs = brief.npcs.map((n) => ({ ...n, reaction: clean(n.reaction), says: n.says && (clean(n.says) || undefined), tell: n.tell && (clean(n.tell) || undefined) }));
  return { brief: { ...brief, beats, npcs, hook: clean(brief.hook) }, removed: [...new Set(removed)] };
}

/** O roteiro em linguagem de narrador. */
export function briefLines(brief: SceneBrief, results: string[], refused: string[]): string {
  const pace = { rapido: 'Ritmo rápido: frases curtas, um ou dois parágrafos.', normal: 'Ritmo normal.', lento: 'Ritmo lento: deixe o detalhe e o silêncio trabalharem.' }[brief.pace];
  return [
    '[ROTEIRO DA CENA]',
    ...(brief.beats.length ? [`O que acontece, em ordem:\n${brief.beats.map((b) => `- ${b}`).join('\n')}`] : []),
    ...(brief.npcs.length
      ? [
          `NPCs em cena:\n${brief.npcs
            .map((n) => `- ${n.name}: ${n.reaction}${n.says ? ` Afirma: ${n.says}` : ''}${n.tell ? ` Sinal visível, sem explicar: ${n.tell}` : ''}`)
            .join('\n')}`,
        ]
      : []),
    ...(brief.reveals.length ? [`Os personagens descobrem agora:\n${brief.reveals.map((r) => `- ${r}`).join('\n')}`] : []),
    ...(results.length ? [`RESULTADO OFICIAL (vale mais que o roteiro):\n${results.map((r) => `- ${r}`).join('\n')}`] : []),
    ...(refused.length ? [`NÃO ACONTECEU (o servidor recusou):\n${refused.map((r) => `- ${r}`).join('\n')}`] : []),
    ...(brief.hook ? [`Termine em: ${brief.hook}`] : []),
    pace,
    'Escreva agora a narração, e só ela.',
  ].join('\n');
}
