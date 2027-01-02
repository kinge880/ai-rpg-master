import type { AIGenerateResult, AIToolDefinition } from './types.js';
import { normalizeText } from '../engine/transactions.js';
import { dropSentences, findLeaks, type Secret } from './secrets.js';

/** Liga cada acontecimento a quem o provocou: se essa pessoa ainda vai rolar um dado, ele não aconteceu. */
const CAUSE = { type: 'string', description: 'O nome do personagem de jogador cuja ação causa isto, ou "mundo" se aconteceria de qualquer jeito.' };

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
      beats: {
        type: 'array',
        description:
          'De 1 a 4 acontecimentos em ordem, só o que se vê, ouve ou sente: primeiro o resultado do que CADA personagem fez, pelo nome, depois a reação do mundo. Nunca explique o motivo escondido.',
        items: {
          type: 'object',
          properties: {
            cause: CAUSE,
            text: { type: 'string', description: 'O que acontece, em até 20 palavras.' },
          },
          required: ['cause', 'text'],
        },
      },
      npcs: {
        type: 'array',
        description: 'Só NPCs que agem na cena, cada um com jeito próprio, em frases curtas. Quem já está em beats não se repete aqui.',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            cause: CAUSE,
            reaction: { type: 'string', description: 'O que faz e o tom, conforme o temperamento, o que quer e o que já viveu com o grupo.' },
            says: { type: 'string', description: 'O que afirma em voz alta. Pode ser mentira: não avise que é.' },
            tell: { type: 'string', description: 'Sinal visível que um jogador atento pode notar, sem explicar.' },
          },
          required: ['name', 'cause', 'reaction'],
        },
      },
      reveals: {
        type: 'array',
        description: 'Segredos que um personagem descobre DE VERDADE nesta cena, por mérito do que fez. Quase sempre vazio.',
        items: {
          type: 'object',
          properties: {
            earnedBy: { type: 'string', description: 'O personagem de jogador que descobriu, ou "ninguém" se só aconteceu na frente deles.' },
            how: { type: 'string', description: 'O que ele fez nesta rodada que levou ao segredo.' },
            secret: { type: 'string' },
          },
          required: ['earnedBy', 'how', 'secret'],
        },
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
  /** Quem provocou cada acontecimento, na mesma ordem de beats. */
  causes?: string[];
  npcs: Array<{ name: string; cause?: string; reaction: string; says?: string; tell?: string }>;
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
  const beats = list(args.beats)
    .map((b) => (b && typeof b === 'object' ? { cause: text((b as Record<string, unknown>).cause), text: text((b as Record<string, unknown>).text) } : { cause: '', text: text(b) }))
    .filter((b) => b.text)
    .slice(0, 8);
  const brief: SceneBrief = {
    intents: objects(args.intents).map((i) => ({ actor: text(i.actor), action: text(i.action), modality: text(i.modality) })),
    beats: beats.map((b) => b.text),
    causes: beats.map((b) => b.cause),
    npcs: objects(args.npcs)
      .map((n) => ({ name: text(n.name), cause: text(n.cause), reaction: text(n.reaction), says: text(n.says) || undefined, tell: text(n.tell) || undefined }))
      .filter((n) => n.name)
      .slice(0, 6),
    reveals: list(args.reveals)
      // Segredo que ninguém procurou continua segredo.
      .map((r) => (r && typeof r === 'object' ? (/^(?:|ningu[eé]m|mundo|none)$/i.test(text((r as Record<string, unknown>).earnedBy)) ? '' : text((r as Record<string, unknown>).secret)) : text(r)))
      .filter(Boolean)
      .slice(0, 3),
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
  const kept = brief.beats.map((b, i) => ({ text: clean(b), cause: brief.causes?.[i] ?? '' })).filter((b) => b.text);
  const npcs = brief.npcs.map((n) => ({ ...n, reaction: clean(n.reaction), says: n.says && (clean(n.says) || undefined), tell: n.tell && (clean(n.tell) || undefined) }));
  return { brief: { ...brief, beats: kept.map((b) => b.text), causes: kept.map((b) => b.cause), npcs, hook: clean(brief.hook) }, removed: [...new Set(removed)] };
}

/**
 * Tira do roteiro o que ainda não aconteceu: tudo o que nasce da ação de quem vai rolar um dado ou teve o pedido recusado.
 * Quem escreve a cena não recebe o desfecho, então não tem como adiantá-lo.
 */
export function withholdOutcomes(brief: SceneBrief, unsettled: string[]): SceneBrief {
  if (unsettled.length === 0) return brief;
  const first = (s: string) => normalizeText(s).split(' ')[0];
  const names = unsettled.map(first);
  // Sem a causa escrita, vale quem é citado.
  const depends = (cause: string | undefined, said: string) => {
    const words = normalizeText(cause || said).split(' ');
    return names.some((n) => words.includes(n));
  };
  const kept = brief.beats.map((text, i) => ({ text, cause: brief.causes?.[i] ?? '' })).filter((b) => !depends(b.cause, b.text));
  return {
    ...brief,
    beats: kept.map((b) => b.text),
    causes: kept.map((b) => b.cause),
    npcs: brief.npcs.filter((n) => !depends(n.cause, `${n.name} ${n.reaction}`)),
    reveals: [],
    place: undefined,
    hook: '',
  };
}

/** O roteiro em linguagem de narrador. `waiting`: quem ainda vai rolar e o que tentou. */
export function briefLines(brief: SceneBrief, results: string[], refused: string[], silent: string[] = [], waiting: string[] = []): string {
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
    ...(waiting.length
      ? [`DADO PENDENTE:\n${waiting.map((w) => `- ${w}`).join('\n')}\nMostre só a tentativa começando e pare no instante antes do resultado. Ninguém consegue, falha, descobre, recebe, aceita nem recusa nada por causa dela ainda. Termine nesse suspense, sem contar o que virá.`]
      : []),
    waiting.length ? 'Cena curta: de 40 a 70 palavras.' : pace,
    ...(silent.length ? [`${silent.join(' e ')} não agiu: não escreva o que faz, olha, pensa ou sente.`] : []),
    'Escreva agora a narração, e só ela.',
  ].join('\n');
}

/** Ficha, dado e roteiro saem da mesma resposta: pedidos separados decidiam finais diferentes para a mesma ação. */
export const DIRECT_NOW = `[DIREÇÃO] Decida uma vez só e responda em uma única resposta, com todas as chamadas juntas: primeiro as ferramentas que a situação exige (ficha, dado, combate, missão, recado secreto), depois ${BRIEF_TOOL.name}, sempre. O roteiro conta exatamente o que as ferramentas registram: nada ganho, perdido, pago ou ferido em um só dos dois. Se a ação de alguém pede um dado, o roteiro não conta o resultado dela. Seja breve.`;
export const SCRIPT_MISSING = `[ROTEIRO] Falta entregar a cena. Chame ${BRIEF_TOOL.name} agora, de acordo com os resultados acima.`;
