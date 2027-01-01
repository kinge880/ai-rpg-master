import type { AIGenerateResult, AIToolDefinition } from './types.js';
import { dropSentences, findLeaks, type Secret } from './secrets.js';

/**
 * O que o Mestre, que conhece os segredos, entrega ao narrador, que não conhece.
 * Só passa daqui o que os personagens podem perceber.
 */
export const BRIEF_TOOL: AIToolDefinition = {
  name: 'direct_scene',
  description:
    'Entrega a cena ao narrador. Ele NÃO conhece seus segredos e escreve só com o que estiver aqui.',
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
          'De 2 a 4 acontecimentos em ordem, até 20 palavras cada, só o que se vê, ouve ou sente: primeiro o resultado do que CADA personagem fez, pelo nome, depois a reação do mundo. O que depende de um teste de dado não vem aqui. Nunca explique o motivo escondido.',
      },
      afterRoll: {
        type: 'array',
        items: { type: 'string' },
        description: 'Até 2 acontecimentos que só valem se um teste de dado der certo. Vazio se nada depende de dado.',
      },
      npcs: {
        type: 'array',
        description: 'Só NPCs que agem na cena, cada um com jeito próprio, em frases curtas. Quem já está em beats não se repete aqui.',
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
      place: { type: 'string', description: 'Só se o grupo mudou de lugar: o nome do lugar novo.' },
      hook: { type: 'string', description: 'A situação em aberto que pede uma decisão dos jogadores.' },
      pace: { type: 'string', enum: ['rapido', 'normal', 'lento'], description: 'rapido em luta e fuga, lento em mistério e conversa.' },
    },
    required: ['beats', 'hook'],
  },
};

export interface SceneBrief {
  intents: Array<{ actor?: string; action?: string; modality?: string }>;
  beats: string[];
  /** Só acontece se nenhum dado ficou pendente. */
  afterRoll?: string[];
  npcs: Array<{ name: string; reaction: string; says?: string; tell?: string }>;
  reveals: string[];
  hook: string;
  place?: string;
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
    afterRoll: list(args.afterRoll).map(text).filter(Boolean).slice(0, 2),
    npcs: objects(args.npcs)
      .map((n) => ({ name: text(n.name), reaction: text(n.reaction), says: text(n.says) || undefined, tell: text(n.tell) || undefined }))
      .filter((n) => n.name)
      .slice(0, 6),
    reveals: list(args.reveals).map(text).filter(Boolean).slice(0, 3),
    hook: text(args.hook),
    place: text(args.place) || undefined,
    pace: args.pace === 'rapido' || args.pace === 'lento' ? args.pace : 'normal',
  };
  return brief.beats.length > 0 || brief.npcs.length > 0 ? brief : undefined;
}

/** Trechos { ... } completos de um texto, mesmo com chaves dentro de aspas. Um bloco cortado no meio vai até o fim. */
function jsonBlocks(draft: string): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  let depth = 0, from = 0, quoted = false;
  for (let i = 0; i < draft.length; i++) {
    const c = draft[i];
    if (depth > 0 && c === '\\') i++;
    else if (depth > 0 && c === '"') quoted = !quoted;
    else if (!quoted && c === '{' && depth++ === 0) from = i;
    else if (!quoted && c === '}' && depth > 0 && --depth === 0) out.push({ from, to: i + 1 });
  }
  return depth > 0 ? [...out, { from, to: draft.length }] : out;
}

/** Procura o roteiro em qualquer nível do que o modelo escreveu. */
function findBrief(value: unknown, depth = 0): SceneBrief | undefined {
  if (!value || typeof value !== 'object' || depth > 5) return undefined;
  const own = !Array.isArray(value) && 'beats' in value ? readBrief(value as Record<string, unknown>) : undefined;
  if (own) return own;
  for (const inner of Object.values(value)) {
    const found = findBrief(inner, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/**
 * O Mestre respondeu sem chamar o roteiro: ou escreveu a cena pronta, ou escreveu as ferramentas como texto.
 * No segundo caso só o roteiro é aproveitado; o resto é plano secreto e nunca chega ao narrador.
 */
export function briefFromDraft(draft: string, actions: string[] = []): SceneBrief {
  const blocks = jsonBlocks(draft);
  let prose = '';
  let at = 0;
  for (const b of blocks) {
    prose += draft.slice(at, b.from);
    at = b.to;
    try {
      const found = findBrief(JSON.parse(draft.slice(b.from, b.to)));
      if (found) return found;
    } catch {
      // JSON quebrado: fica de fora
    }
  }
  prose = (prose + draft.slice(at)).replace(/```\w*/g, '').trim();
  // Sobra como "update_scene: , direct_scene:" não é cena.
  const beats = blocks.length > 0 && prose.length < 120 ? actions : prose ? [prose] : actions;
  return { intents: [], beats, npcs: [], reveals: [], hook: '', pace: 'normal' };
}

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
export function briefLines(brief: SceneBrief, results: string[], refused: string[], silent: string[] = []): string {
  const pace = { rapido: 'Ritmo rápido: frases curtas, de 50 a 80 palavras.', normal: 'Ritmo normal: de 70 a 120 palavras.', lento: 'Ritmo lento, de 90 a 150 palavras: deixe o detalhe e o silêncio trabalharem.' }[brief.pace];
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
    ...(silent.length ? [`${silent.join(' e ')} não agiu: não escreva o que faz, olha, pensa ou sente.`] : []),
    'Escreva agora a narração, e só ela.',
  ].join('\n');
}

/** O Mestre responde dois pedidos ao mesmo tempo: um mexe nas fichas, o outro entrega a cena. */
export const RULES_ONLY = `[REGISTRO] Neste pedido, só aplique as regras: chame, em uma única resposta, as ferramentas que a situação exige (ficha, dado, combate, missão, recado secreto). O roteiro da cena sai em outro pedido, ao mesmo tempo: escolha o desfecho mais natural para os dois combinarem. Se nada muda na ficha nem precisa de dado, responda só: nada.`;
export const SCRIPT_ONLY = `[ROTEIRO] Neste pedido, só entregue a cena por ${BRIEF_TOOL.name}. Fichas e testes de dado são registrados em outro pedido, ao mesmo tempo: escolha o desfecho mais natural para os dois combinarem. O que depende de um dado vai em afterRoll, e o resto em beats.`;
