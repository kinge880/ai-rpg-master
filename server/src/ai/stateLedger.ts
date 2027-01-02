import type { Character, Effect, GameEvent, NPCEntity, WorldFact, WorldFactKind } from '@rpg/shared';
import { CONDITION_RULES, WORLD_FACT_LABELS } from '@rpg/shared';
import type { GameDatabase } from '../db/database.js';
import type { WorldManager } from '../world/worldManager.js';
import { rollDiceExpression } from '../engine/dice.js';
import { findByName, isMoney, normalizeText, readCondition } from '../engine/transactions.js';
import { contentStems, contentWords } from './lexicon.js';
import { sentences } from './secrets.js';
import { SCENE_FACTS_SCHEMA, isGrounded, readSceneFacts, type SceneFacts } from './sceneFacts.js';
import type { WorldNews } from '../world/worldFacts.js';
import { isMisfiled } from '../engine/consequences.js';
import { NATURE_SCHEMA, executeGMTool, type ToolExecutionRecord } from './tools.js';
import type { AIGenerateResult, AIMessage, AIToolDefinition } from './types.js';

/** O que vale guardar para o futuro. Não segura a cena: é lido depois que ela sai. */
export const LEDGER_NOTES_SCHEMA = {
  facts: {
    type: 'array',
    description: 'Até 3 fatos novos, ou que mudaram, que ainda vão importar daqui a várias cenas. Vazio se nenhum.',
    items: {
      type: 'object',
      properties: {
        a_replaces: { type: 'array', items: { type: 'number' }, description: 'Números de todos os fatos em FATOS CONHECIDOS que deixam de valer com este, ou que ele repete. Vazio se é outro assunto.' },
        kind: { type: 'string', enum: Object.keys(WORLD_FACT_LABELS) },
        text: { type: 'string', description: 'Uma frase completa: quem fez, com o nome, e a palavra, o número ou o lugar exato.' },
        people: { type: 'array', items: { type: 'string' }, description: 'Envolvidos.' },
        witnesses: { type: 'array', items: { type: 'string' }, description: 'NPCs que viram ou ouviram na cena.' },
        evidence: { type: 'string', description: 'Trecho copiado literalmente da narração ou da ação.' },
      },
      required: ['a_replaces', 'kind', 'text', 'evidence'],
    },
  },
  settled: {
    type: 'array',
    description: 'FATOS CONHECIDOS que terminaram nesta cena. Quase sempre vazio.',
    items: {
      type: 'object',
      properties: {
        number: { type: 'number' },
        evidence: { type: 'string', description: 'Trecho copiado da narração em que isso acontece.' },
        outcome: { type: 'string', enum: ['cumprido', 'desfeito', 'so_citado'], description: 'cumprido ou desfeito: aconteceu agora, por inteiro. so_citado: falaram disso, prepararam ou tentaram, e continua valendo.' },
      },
      required: ['number', 'evidence', 'outcome'],
    },
  },
  search: {
    type: 'array',
    items: { type: 'string' },
    description:
      'De 4 a 10 palavras que NÃO estão na narração e com que alguém perguntaria por esta cena daqui a meses: sinônimos, a categoria das coisas e o nome comum do que houve (navio afundou: naufrágio, barco, desastre). Vazio se nada importante aconteceu.',
  },
};

/**
 * Conferência entre o que o Mestre narrou e o que está na ficha.
 * A IA só aponta os fatos narrados; quem calcula, valida e grava é o servidor.
 */
export const LEDGER_TOOL: AIToolDefinition = {
  name: 'report_narrated_changes',
  description: 'Lista as mudanças de vida, dinheiro, itens e condições que a narração afirma terem acontecido.',
  parameters: {
    type: 'object',
    properties: {
      changes: {
        type: 'array',
        description: 'Vazio quando a narração não afirma nenhuma mudança.',
        items: {
          type: 'object',
          properties: {
            a_status: {
              type: 'string',
              enum: ['concluido', 'nao_concluido'],
              description: 'concluido: no fim da cena já mudou de mãos, feriu ou mudou alguém. nao_concluido: foi negado, devolvido, só combinado, tentado ou lembrado.',
            },
            b_nature: NATURE_SCHEMA,
            c_wound: { type: 'string', enum: ['ferimento_novo', 'dor_ou_ferida_antiga', 'nenhum_ferimento'], description: 'ferimento_novo: o trecho mostra o corpo sendo atingido, cortado, queimado ou envenenado agora. dor_ou_ferida_antiga: o que já doía continua doendo. nenhum_ferimento: ouviu, viu, achou, temeu, ou o perigo só se aproximou.' },
            d_hit_by: { type: 'string', description: 'Em ferimento ou condição: quem ou o que causou. "ambiente" em queda, fogo, veneno, armadilha. "ninguém" se a própria pessoa fez ou só está assim.' },
            kind: {
              type: 'string',
              enum: [
                'damage', 'heal', 'death', 'purchase', 'sale', 'give',
                'gold_gain', 'gold_spend', 'item_gain', 'item_loss',
                'condition_add', 'condition_remove', 'nenhuma',
              ],
              description: 'nenhuma: o trecho não muda ficha alguma.',
            },
            character: { type: 'string', description: 'Quem sofre a mudança, compra, vende ou entrega. Em ferimento, o dono do corpo ferido, nunca quem bateu.' },
            evidence: { type: 'string', description: 'O menor trecho que prova a mudança, copiado literalmente da narração. Até 10 palavras.' },
            severity: { type: 'string', enum: ['minor', 'moderate', 'severe'] },
            amount: { type: 'number', description: 'PV ou PO. Só preencha se o número foi dito.' },
            item: { type: 'string' },
            itemType: { type: 'string', enum: ['weapon', 'armor', 'consumable', 'quest', 'misc'] },
            quantity: { type: 'number' },
            condition: { type: 'string' },
            recipient: { type: 'string' },
          },
          required: ['a_status', 'b_nature', 'c_wound', 'kind', 'character', 'evidence'],
        },
      },
      leaks: {
        type: 'array',
        description: 'NPC que demonstra saber um FATO CONHECIDO sem estar entre quem sabe. Quase sempre vazio.',
        items: {
          type: 'object',
          properties: { npc: { type: 'string' }, fact: { type: 'number' }, evidence: { type: 'string' } },
          required: ['npc', 'fact', 'evidence'],
        },
      },
      agency: {
        type: 'array',
        description: 'Personagem de jogador que fala, decide, sente ou age por vontade própria na narração sem o jogador ter declarado. Quase sempre vazio.',
        items: {
          type: 'object',
          properties: { character: { type: 'string' }, evidence: { type: 'string', description: 'Trecho copiado literalmente da narração.' } },
          required: ['character', 'evidence'],
        },
      },
      ...SCENE_FACTS_SCHEMA,
      undone: {
        type: 'array',
        description: 'Pagamento ou entrega das MUDANÇAS JÁ REGISTRADAS que a narração mostra recusado ou devolvido. Quase sempre vazio.',
        items: { type: 'object', properties: { number: { type: 'number' }, evidence: { type: 'string', description: 'Trecho copiado que mostra a recusa.' } }, required: ['number', 'evidence'] },
      },
      untold: { type: 'array', items: { type: 'number' }, description: 'Números das MUDANÇAS JÁ REGISTRADAS que a narração nem sugere: quem lesse a cena estranharia a ficha. Quase sempre vazio.' },
      unanswered: { type: 'array', items: { type: 'string' }, description: 'Personagens que agiram e cuja ação não teve nenhum resultado na narração. Quase sempre vazio.' },
    },
    required: ['changes', 'actors', 'rolls', 'early', 'undone', 'untold'],
  },
};

/** A mesma leitura também diz o que dá para fazer agora: um pedido a menos ao provedor por cena. */
export const LEDGER_TOOL_WITH_OPTIONS: AIToolDefinition = {
  ...LEDGER_TOOL,
  parameters: {
    ...LEDGER_TOOL.parameters,
    properties: {
      ...(LEDGER_TOOL.parameters.properties as object),
      z_options: { type: 'array', items: { type: 'string' }, description: 'Exatamente 3 coisas diferentes que os jogadores podem fazer agora, só com o que a NARRAÇÃO mostra. Cada uma com até 65 caracteres.' },
    },
    required: [...(LEDGER_TOOL.parameters.required as string[]), 'z_options'],
  },
};
/** undefined quando a leitura não trouxe opções que sirvam. */
export function parseOptions(res: AIGenerateResult): string[] | undefined {
  const raw = readPayload(res)?.z_options;
  const options = [...new Set((Array.isArray(raw) ? raw : []).filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter((x) => x.length > 2 && x.length <= 90))];
  return options.length >= 2 ? options.slice(0, 3) : undefined;
}

const LEDGER_SYSTEM_PROMPT = `Você confere a narração de um RPG contra a ficha. Liste SOMENTE mudanças que a narração afirma terem ACONTECIDO agora.
- Inclua ferimentos descritos sem número (um corte leve é minor, um golpe forte é moderate, um golpe quase fatal é severe), curas, mortes, pagamentos, compras, itens recebidos, perdidos ou consumidos e condições.
- NÃO inclua: ameaças, tentativas, ofertas, preços apenas anunciados, falas hipotéticas, lembranças de cenas anteriores, ações que ainda dependem de um dado.
- NÃO repita o que já está em MUDANÇAS JÁ REGISTRADAS. Exceção: se a narração mostra um desses pagamentos ou entregas recusado ou devolvido, liste com a_status nao_concluido.
- Uma compra é um único "purchase" com item e amount (preço total). Use o preço dito pelo jogador ou pelo vendedor. Não liste também gold_spend e item_gain.
- evidence deve ser copiado literalmente da narração.
Em agency, aponte só vontade inventada: fala, escolha, sentimento ou ato que não está em AÇÕES DOS JOGADORES. Não aponte o resultado da ação declarada, o que o personagem percebe, nem reflexo do corpo (cair, tremer, recuar com o golpe).
Responda apenas chamando ${LEDGER_TOOL.name}.`;

export interface NarratedChange {
  kind: string;
  character: string;
  evidence: string;
  severity?: 'minor' | 'moderate' | 'severe';
  amount?: number;
  item?: string;
  itemType?: string;
  quantity?: number;
  condition?: string;
  recipient?: string;
  hitBy?: string;
}

export interface LedgerReport {
  /** unavailable: a IA não respondeu à conferência, então a narração saiu sem ela. */
  status: 'ok' | 'unavailable';
  applied: string[];
  mismatches: string[];
}

export function buildLedgerMessages(params: {
  narration: string;
  playerActions: string[];
  characters: Character[];
  executions: ToolExecutionRecord[];
  facts?: WorldFact[];
  /** Dados que os jogadores rolaram desde a última cena. */
  rolls?: string[];
  /** Mortos, incapazes e quem não declarou nada: a cena não pode fazê-los agir. */
  still?: string[];
  /** Testes abertos, que os jogadores ainda vão rolar. */
  waiting?: string[];
}): AIMessage[] {
  const registered = params.executions.filter((t) => t.committed)
    .map((t, i) => `${i + 1}. ${t.output}`);
  return [
    { role: 'system', content: LEDGER_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        `PERSONAGENS:\n${params.characters
          .map((c) => `- ${c.name}: ${c.gold} PO; itens: ${c.inventory.map((i) => i.name).join(', ') || 'nenhum'}; habilidades: ${c.abilities.map((a) => a.name).join(', ') || 'nenhuma'}`)
          .join('\n')}`,
        `AÇÕES DOS JOGADORES:\n${params.playerActions.map((a) => `- ${a}`).join('\n') || '- nenhuma'}`,
        `MUDANÇAS JÁ REGISTRADAS:\n${registered.join('\n') || '- nenhuma'}`,
        ...(params.rolls?.length ? [`DADOS JÁ ROLADOS:\n${params.rolls.map((r) => `- ${r}`).join('\n')}`] : []),
        ...(params.facts?.length
          ? [`FATOS CONHECIDOS:\n${params.facts.map((f, i) => `${i + 1}. ${f.text}${f.knownBy ? ` (sabem: ${f.knownBy.join(', ') || 'nenhum NPC'})` : ''}`).join('\n')}`]
          : []),
        `DADOS AINDA NÃO ROLADOS: ${params.waiting?.join('; ') || 'nenhum, deixe early vazio'}`,
        `NÃO PODEM AGIR NESTA CENA: ${params.still?.join(', ') || 'ninguém nesta lista, deixe actors vazio'}`,
        `NARRAÇÃO:\n${params.narration}`,
      ].join('\n\n'),
    },
  ];
}

function readPayload(res: AIGenerateResult): Record<string, unknown> | undefined {
  let payload: unknown = res.toolCalls.find((t) => t.name === LEDGER_TOOL.name || t.name === 'update_backstage')?.arguments;
  if (!payload) {
    const json = res.text.match(/\{[\s\S]*\}/)?.[0];
    try {
      const parsed = json ? JSON.parse(json) : undefined;
      payload = parsed?.arguments ?? parsed?.parameters ?? parsed;
    } catch {
      return undefined;
    }
  }
  return payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : undefined;
}

/** Fatos novos, fatos encerrados e quem falou do que não sabia. Tudo precisa estar escrito na cena. */
export function parseLedgerNews(
  res: AIGenerateResult,
  scene: { narration: string; playerActions: string[]; facts: WorldFact[]; npcs: NPCEntity[]; heroes?: string[]; /** O que se narrou depois de um fato, além desta cena. */ since?: (fact: WorldFact) => string }
): { news: WorldNews; leaks: string[] } {
  const payload = readPayload(res) ?? {};
  const list = (given: unknown) => {
    // Às vezes a lista vem escrita como texto.
    let v = given;
    if (typeof v === 'string') {
      try {
        v = JSON.parse(v);
      } catch {
        return [];
      }
    }
    return (Array.isArray(v) ? v : []).filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object');
  };
  const names = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
  const told = [scene.narration, ...scene.playerActions].join(' ');
  const facts = list(payload.facts)
    .map((f) => ({
      kind: String(f.kind) as WorldFactKind,
      text: String(f.text ?? '').trim(),
      people: names(f.people),
      witnesses: names(f.witnesses),
      evidence: String(f.evidence ?? ''),
      replaces: (Array.isArray(f.a_replaces) ? f.a_replaces : String(f.a_replaces ?? '').split(/\D+/)).flatMap((n) => scene.facts[Number(n) - 1]?.id ?? []),
    }))
    .filter((f) => f.kind in WORLD_FACT_LABELS && f.text && isGrounded(f.evidence, told))
    .slice(0, 3);
  // Um fato só se encerra com a cena que o encerra: o trecho existe e fala da mesma coisa, além do nome das pessoas.
  const promised = list(payload.a_promises)
    .filter((p) => p.status === 'ja_cumprida' || p.status === 'impossivel_agora')
    .map((p): Record<string, unknown> => ({ number: p.number, evidence: p.evidence || p.description, outcome: p.status === 'ja_cumprida' ? 'cumprido' : 'desfeito', asked: true }));
  const settled = [...promised, ...list(payload.settled)].flatMap((s) => {
    const fact = scene.facts[Number(s.number) - 1];
    // O preço de uma tentativa tem pergunta própria no roteiro da cena.
    if (!fact || fact.price || (s.outcome !== 'cumprido' && s.outcome !== 'desfeito')) return [];
    if (s.asked && fact.kind !== 'promise') return [];
    // Uma promessa pode ter sido cumprida em uma cena anterior a esta.
    const story = s.asked ? [scene.since?.(fact) ?? '', scene.narration].join('\n') : scene.narration;
    const who = contentStems([...fact.people, ...scene.npcs.map((n) => n.name)].join(' '));
    const about = [...contentStems(fact.text)].filter((w) => !who.has(w));
    // No lugar do trecho, a IA às vezes copia a própria promessa. Vale a frase da cena que mostra quase tudo que foi prometido.
    const covers = (text: string) => about.filter((w) => contentStems(text).has(w)).length / about.length >= (s.asked ? 0.5 : 0.6);
    const quoted = String(s.evidence ?? '');
    const evidence = isGrounded(quoted, story) ? quoted : s.outcome === 'cumprido' && (s.asked || about.length >= 3) ? sentences(story).find(covers) ?? '' : '';
    if (!about.some((w) => contentStems(evidence).has(w))) return [];
    // Quem prometeu é quem cumpre: uma vela que se acende sozinha, ou pela mão de outro, não paga a promessa de ninguém.
    const first = (n: string) => normalizeText(n).split(' ')[0];
    const words = normalizeText(fact.text).split(' ');
    const subject = fact.people.map(first).filter((n) => words.includes(n)).sort((a, b) => words.indexOf(a) - words.indexOf(b))[0];
    // O nome tem de estar na cena, não no trecho citado, que a IA às vezes reescreve. Sem nome na frase, vale o da frase anterior.
    const lines = sentences(story).map((s) => normalizeText(s).split(' '));
    const named = (line: string[] | undefined) => [...fact.people, ...(scene.heroes ?? []), ...scene.npcs.map((n) => n.name)].map(first).filter((n) => line?.includes(n));
    const shown = sentences(story).flatMap((s, i) => (isGrounded(evidence, s) || isGrounded(s, evidence) ? (named(lines[i]).length > 0 ? named(lines[i]) : named(lines[i - 1])) : []));
    return !subject || shown.includes(subject) ? [fact.id] : [];
  });
  const leaks = list(payload.leaks).flatMap((l) => {
    const fact = scene.facts[Number(l.fact) - 1];
    const npc = scene.npcs.find((n) => normalizeText(n.name) === normalizeText(String(l.npc ?? '')));
    if (!fact?.knownBy || !npc || !isGrounded(String(l.evidence ?? ''), scene.narration)) return [];
    if ([...fact.knownBy, ...fact.people].some((n) => normalizeText(n) === normalizeText(npc.name))) return [];
    return [`${npc.name} não presenciou e não sabe disto: "${fact.text}". Tire essa parte da boca e da reação de ${npc.name}.`];
  });
  return { news: { facts, settled }, leaks };
}

/** Outras palavras para achar esta cena no futuro. As que já estão no texto não ajudam. */
export function parseSearchTerms(res: AIGenerateResult, narration: string): string | undefined {
  const raw = readPayload(res)?.search;
  const words = contentWords((Array.isArray(raw) ? raw : []).map(String).join(' '));
  const said = new Set(contentWords(narration));
  return [...new Set(words)].filter((w) => !said.has(w)).slice(0, 16).join(' ') || undefined;
}

/** Quem agiu, o que usou e o que foi decidido sem dado, segundo a leitura da cena. */
export const parseSceneFacts = (res: AIGenerateResult, narration: string): SceneFacts | undefined => readSceneFacts(readPayload(res), narration);

/** O que o segundo leitor viu sobre a vontade dos jogadores. */
export interface SceneAudit {
  narration: string;
  agency: Array<{ character: string; sentence: string }>;
  unanswered: string[];
}

/** A IA aponta; o servidor só aceita o que está escrito na cena e não foi declarado por ninguém. */
export function parseSceneAudit(
  res: AIGenerateResult,
  scene: { narration: string; actions: Array<{ actor: string; text: string }>; characters: string[]; declared: string[] }
): SceneAudit {
  const payload = readPayload(res) ?? {};
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const same = (a: string, b: string) => normalizeText(a) === normalizeText(b) || normalizeText(a).split(' ')[0] === normalizeText(b).split(' ')[0];
  const declared = contentStems([...scene.declared, ...scene.actions.map((a) => a.text)].join(' '));
  const agency = list(payload.agency).flatMap((a) => {
    if (!a || typeof a !== 'object') return [];
    const { character, evidence } = a as Record<string, unknown>;
    const who = scene.characters.find((c) => same(c, String(character ?? '')));
    const quote = String(evidence ?? '').trim();
    if (!who || !quote || !isGrounded(quote, scene.narration)) return [];
    const own = contentStems(who);
    const ideas = [...contentStems(quote)].filter((w) => !own.has(w));
    // Metade das ideias já estava na fala do jogador: é o resultado do que ele declarou.
    if (ideas.length === 0 || ideas.filter((w) => declared.has(w)).length / ideas.length >= 0.5) return [];
    const sentence = sentences(scene.narration).find((s) => normalizeText(s).includes(normalizeText(quote)) || isGrounded(quote, s));
    return sentence && !sentence.endsWith('?') ? [{ character: who, sentence }] : [];
  });
  const told = ` ${normalizeText(scene.narration)} `;
  const unanswered = list(payload.unanswered).flatMap((n) => {
    const action = scene.actions.find((a) => same(a.actor, String(n)));
    // Se a cena traz o nome e as ideias da ação, houve resposta.
    if (!action) return [];
    const ideas = [...contentStems(action.text)];
    const met = told.includes(` ${normalizeText(action.actor).split(' ')[0]} `) && ideas.some((w) => contentStems(scene.narration).has(w));
    return met ? [] : [action.actor];
  });
  return { narration: scene.narration, agency: agency.slice(0, 4), unanswered: [...new Set(unanswered)] };
}

/** Mudanças gravadas que a cena não conta: o jogador veria a ficha mudar sem saber por quê. */
export const parseUntold = (res: AIGenerateResult, executions: ToolExecutionRecord[]): ToolExecutionRecord[] => {
  const raw = readPayload(res)?.untold;
  const committed = executions.filter((t) => t.committed);
  return [...new Set((Array.isArray(raw) ? raw : []).map(Number))].map((n) => committed[n - 1]).filter(Boolean);
};

/** Pagamentos e entregas que a cena mostra recusados: voltam para quem pagou. */
export function parseUndone(res: AIGenerateResult, executions: ToolExecutionRecord[], narration: string): ToolExecutionRecord[] {
  const raw = readPayload(res)?.undone;
  const committed = executions.filter((t) => t.committed);
  const numbered = (Array.isArray(raw) ? raw : []).flatMap((u) => {
    const done = committed[Number(u?.number) - 1];
    return done && isGrounded(String(u?.evidence ?? ''), narration) ? [done] : [];
  });
  // Muitas vezes a recusa vem só como um pagamento "não concluído" na lista de mudanças.
  const changes = readPayload(res)?.changes;
  const undone = (Array.isArray(changes) ? changes : []).flatMap((c) => {
    if (c?.a_status !== 'nao_concluido' || !/^(?:gold_spend|give|purchase|item_loss)$/.test(String(c.kind)) || !isGrounded(String(c.evidence ?? ''), narration)) return [];
    const what = c.item && !isMoney(String(c.item)) && c.kind !== 'purchase' ? 'item' : 'gold';
    const paid = [...committed].reverse().find((t) => ((Array.isArray(t.args.effects) ? t.args.effects : []) as Effect[]).some((e) => e.change === 'lose' && e.what === what && normalizeText(e.who).split(' ')[0] === normalizeText(String(c.character ?? '')).split(' ')[0]));
    return paid ? [paid] : [];
  });
  return [...new Set([...numbered, ...undone])];
}

/** O que pede outra redação. Vontade inventada não entra: a frase é cortada no fim, sem nova ida à IA. */
export const auditViolations = (audit: SceneAudit | undefined): string[] => [
  ...(audit?.unanswered.length ? [`Ficou sem resposta a ação de ${audit.unanswered.join(', ')}. Mostre o resultado do que fez.`] : []),
];

/** Lê a resposta da conferência; undefined quando a IA não devolveu a estrutura pedida. */
export function parseLedgerResponse(res: AIGenerateResult): NarratedChange[] | undefined {
  const payload = readPayload(res);
  let changes = payload?.changes;
  if (typeof changes === 'string') {
    try {
      changes = JSON.parse(changes);
    } catch {
      return undefined;
    }
  }
  if (!Array.isArray(changes)) return undefined;
  const num = (v: unknown) => {
    const n = typeof v === 'string' && v.trim() ? Number(v.replace(',', '.')) : v;
    return typeof n === 'number' && Number.isFinite(n) ? Math.abs(n) : undefined;
  };
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  return changes
    .filter((c): c is Record<string, unknown> => Boolean(c) && typeof c === 'object')
    .filter((c) => c.a_status !== 'nao_concluido')
    // Saber algo não é carregar algo: conhecimento fica na história, não na mochila.
    .filter((c) => c.itemIsObject !== false || !/^(?:item_gain|purchase|give)$/.test(String(c.kind)))
    .filter((c) => !isMisfiled(({ item_gain: 'item', condition_add: 'condition' } as const)[String(c.kind) as 'item_gain'] ?? 'hp', c.b_nature))
    // Dano só existe se alguém se machucou, seja qual for a cena.
    .filter((c) => !(typeof c.c_wound === 'string' && c.c_wound !== 'ferimento_novo' && /^(?:damage|death)$/.test(String(c.kind))))
    .map((c) => ({
      kind: String(c.kind || ''),
      character: String(c.character || ''),
      evidence: String(c.evidence || ''),
      severity: c.severity === 'severe' || c.severity === 'moderate' ? c.severity : 'minor',
      amount: num(c.amount),
      item: str(c.item),
      itemType: str(c.itemType),
      quantity: num(c.quantity),
      condition: str(c.condition),
      recipient: str(c.recipient),
      hitBy: str(c.d_hit_by),
    }));
}


/**
 * O que já entrou na ficha desde a última cena, fora das ferramentas deste turno: o golpe que o jogador rolou,
 * a poção que ele bebeu, a vez do aliado. A narração vai contar tudo isso, e nada pode valer duas vezes.
 */
export function registeredSinceLastScene(db: GameDatabase, campaignId: string, playerId?: string): ToolExecutionRecord[] {
  const events = db.listStoryEvents(campaignId, 200);
  return registeredIn(sinceScene(events, scenesIn(events, playerId).at(-1)!), playerId);
}

/** Tudo o que a campanha já registrou nas fichas. */
export const registeredEver = (db: GameDatabase, campaignId: string, playerId?: string): ToolExecutionRecord[] => registeredIn(db.listStoryEvents(campaignId, 5000), playerId);

/** O que as últimas três cenas registraram, com o acerto que veio logo depois de cada uma. */
export function lossesInLastScene(db: GameDatabase, campaignId: string, playerId?: string): ToolExecutionRecord[] {
  const events = db.listStoryEvents(campaignId, 200);
  return registeredIn(events.slice((scenesIn(events, playerId).at(-4) ?? -1) + 1), playerId);
}

/**
 * O que veio depois de uma cena, e também o que caiu na mesa enquanto ela era escrita: o jogador pode rolar antes de o
 * texto sair, e esse resultado ainda precisa ser contado.
 */
export const sinceScene = (events: GameEvent[], at: number): GameEvent[] => {
  const untold = (events[at]?.metadata?.untold as string[] | undefined) ?? [];
  return [...events.slice(0, Math.max(0, at)).filter((e) => untold.includes(e.id)), ...events.slice(at + 1)];
};

const scenesIn = (events: GameEvent[], playerId?: string): number[] => [
  -1,
  ...events.flatMap((e, i) => (e.type === 'narration' || (Boolean(playerId) && e.targetPlayerId === playerId && e.metadata?.deliveryChannel === 'player_private') ? [i] : [])),
];

function registeredIn(events: GameEvent[], playerId?: string): ToolExecutionRecord[] {
  return events.flatMap((e) => {
    const done = e.metadata?.registered as { toolName: string; args: Record<string, unknown>; missed?: boolean } | undefined;
    if (!done || (e.visibility !== 'public' && e.targetPlayerId !== playerId)) return [];
    return [{ toolName: done.toolName, args: done.args, authorized: true, executed: true, committed: true, output: `${e.content}${done.missed ? ' ERROU.' : ''}` }];
  });
}

type Mark = 'done' | 'refused';
const key = (name: string, what: string) => `${normalizeText(name)}|${what}`;

/** O que o servidor já decidiu neste turno, por alvo e tipo: nada disso pode ser cobrado de novo. */
function indexExecutions(world: WorldManager, campaignId: string, executions: ToolExecutionRecord[]): Map<string, Mark> {
  const marks = new Map<string, Mark>();
  for (const ex of executions) {
    const refused = !ex.committed && /insuficiente|não possui|possui apenas|excede|está morto/i.test(ex.output);
    if (!ex.committed && !refused) continue;
    const mark: Mark = ex.committed ? 'done' : 'refused';
    const a = ex.args;
    const nameOf = (v: unknown) => world.findCharacter(campaignId, String(v ?? ''))?.name ?? String(v ?? '');
    const set = (name: string, what: string, m = mark) => {
      if (marks.get(key(name, what)) !== 'done') marks.set(key(name, what), m);
    };
    const itemKey = (v: unknown) => normalizeText(String(v ?? ''));
    const who = nameOf(a.characterName ?? a.tokenName);
    const hp = Number(a.hpDelta ?? 0);
    if (hp) set(who, hp < 0 ? 'damage' : 'heal');
    if (a.firstAidRoll !== undefined) set(who, 'heal');
    if (Number(a.goldDelta ?? 0)) set(who, 'gold');
    const added = a.addItem as { name?: string } | string | undefined;
    if (added) set(who, `gain:${itemKey(typeof added === 'string' ? added : added.name)}`);
    if (a.removeItemName) set(who, `loss:${itemKey(a.removeItemName)}`);
    if (a.addCondition) set(who, `cond:${itemKey(a.addCondition)}`);
    if (a.removeCondition) set(who, `uncond:${itemKey(a.removeCondition)}`);
    // Tudo o que passa pelo motor se descreve do mesmo jeito, qualquer que seja a causa.
    for (const e of (Array.isArray(a.effects) ? a.effects : []) as Effect[]) {
      const on = nameOf(e.who);
      const gain = e.change === 'gain';
      if (e.what === 'hp') set(on, gain ? 'heal' : 'damage');
      if (e.what === 'gold') for (const side of [on, e.to]) if (side) set(nameOf(side), 'gold');
      if (e.what === 'item') {
        set(on, `${gain ? 'gain' : 'loss'}:${itemKey(e.name)}`);
        if (e.to) set(nameOf(e.to), `gain:${itemKey(e.name)}`);
      }
      if (e.what === 'condition') set(on, `${gain ? 'cond' : 'uncond'}:${itemKey(e.name)}`);
      if (e.what === 'hp' && !gain && e.fallMeters) set(on, 'cond:caido');
    }
    if (ex.toolName === 'update_quest' && a.action === 'complete' && ex.committed) {
      // A recompensa já foi entregue a todos, com os valores que a própria missão guardava.
      const reward = world.questReward(campaignId, String(a.title ?? ''));
      for (const name of world.characterNames(campaignId)) {
        if (reward?.gold) set(name, 'gold');
        if (reward?.item) set(name, `gain:${itemKey(reward.item)}`);
      }
    }
    if (ex.toolName === 'rest' && ex.committed) for (const name of world.characterNames(campaignId)) set(name, 'heal');
    if (ex.toolName === 'resolve_hazard') set(who, 'damage');
    if (ex.toolName === 'consume_item' && a.itemName) set(who, `loss:${itemKey(a.itemName)}`);
    if (ex.toolName === 'resolve_attack') {
      set(nameOf(a.targetName), 'damage', ex.committed && /ERROU/.test(ex.output) ? 'refused' : mark);
    }
    if (ex.toolName === 'trade') {
      const item = itemKey(a.itemName);
      if (Number(a.gold ?? 0)) set(who, 'gold');
      if (item) set(who, `${a.action === 'buy' ? 'gain' : 'loss'}:${item}`);
      if (a.action === 'give') {
        const to = nameOf(a.recipientName);
        if (Number(a.gold ?? 0)) set(to, 'gold');
        if (item) set(to, `gain:${item}`);
      }
    }
  }
  return marks;
}

function lookup(marks: Map<string, Mark>, name: string, what: string): Mark | undefined {
  const exact = marks.get(key(name, what));
  if (exact || !what.includes(':')) return exact;
  // Nomes de item variam entre a ferramenta e o texto ("Poção" e "Poção de Cura").
  const [kind, item] = what.split(':');
  const prefix = key(name, `${kind}:`);
  for (const [k, mark] of marks) {
    if (!k.startsWith(prefix)) continue;
    const other = k.slice(prefix.length);
    if (item && other && (` ${other} `.includes(` ${item} `) || ` ${item} `.includes(` ${other} `))) return mark;
  }
  return undefined;
}

const HEAL_DICE = { minor: '1d8+2', moderate: '2d8+2', severe: '3d8+3' } as const;
const MAX_NARRATED_HP = 60;

/** Registra o que faltava e devolve as afirmações que o servidor não pode confirmar. */
export async function applyNarratedChanges(params: {
  db: GameDatabase;
  world: WorldManager;
  campaignId: string;
  narration: string;
  changes: NarratedChange[];
  executions: ToolExecutionRecord[];
  /** Pagamento igual ao da cena anterior, que ninguém declarou de novo. */
  paidBefore?: (hero: string, amount: number | undefined) => boolean;
  /** A cena contou uma luta, mesmo já encerrada: quem tira vida nela é o combate, nunca o texto. */
  fight?: boolean;
  /** A cena já foi lida: só se acerta o que mudou de mãos ou feriu. */
  late?: boolean;
  /** O dado desta pessoa já cobrou o preço, ou ainda vai cobrar: o texto não fere por cima. */
  spared?: (hero: string) => boolean;
  /** A ação não era perigosa: o texto sozinho não fere. */
  mild?: (hero: string) => boolean;
  /** O jogador só falou dessa coisa como algo que já tinha, ou acabou de comprá-la em uma cena anterior. */
  notNew?: (hero: string, item: string) => boolean;
  /** O jogador falou desse objeto sem se desfazer dele. */
  inUse?: (hero: string, item: string) => boolean;
  /** Quantas moedas o jogador disse que pagava. */
  offered?: (hero: string) => number | undefined;
}): Promise<{ applied: ToolExecutionRecord[]; mismatches: string[]; denied: string[] }> {
  const { db, world, campaignId, narration } = params;
  const applied: ToolExecutionRecord[] = [];
  const mismatches: string[] = [];
  /** Trechos da narração que o servidor desmentiu. */
  const denied: string[] = [];

  const run = async (toolName: string, args: Record<string, unknown>) => {
    const res = await executeGMTool(db, world, campaignId, toolName, args);
    const record: ToolExecutionRecord = {
      toolName,
      args,
      authorized: !res.failed,
      executed: true,
      committed: !res.failed,
      output: res.output,
    };
    applied.push(record);
    if (res.failed) mismatches.push(res.output);
    return !res.failed;
  };

  // Negociações primeiro: elas já cobrem o dinheiro e o item citados em separado.
  const order = (c: NarratedChange) => (['purchase', 'sale', 'give'].includes(c.kind) ? 0 : c.kind === 'death' ? 2 : 1);
  const changes = [...params.changes].sort((a, b) => order(a) - order(b));

  const fight = params.fight || Boolean(db.getCombat(campaignId)?.active);
  for (const change of changes) {
    if (!isGrounded(change.evidence, narration)) continue;
    // Dinheiro é número da ficha, nunca objeto comprado, vendido ou guardado.
    if (change.item && isMoney(change.item)) {
      if (change.kind === 'purchase' || change.kind === 'sale') continue;
      const as = ({ item_gain: 'gold_gain', item_loss: 'gold_spend' } as Record<string, string>)[change.kind];
      Object.assign(change, { kind: as ?? change.kind, amount: change.amount ?? change.quantity, item: undefined });
    }
    const wrong = mismatches.length;
    await settle(change);
    if (mismatches.length > wrong) denied.push(change.evidence);
  }
  return { applied, mismatches: [...new Set(mismatches)], denied };

  async function settle(change: NarratedChange): Promise<void> {
    const marks = indexExecutions(world, campaignId, [...params.executions, ...applied]);
    const char = world.findCharacter(campaignId, change.character);

    if (!char) {
      if (change.kind !== 'damage' && change.kind !== 'death') return;
      const tokens = fight ? db.getTacticalMap(campaignId)?.tokens ?? [] : [];
      const found = findByName(tokens, change.character);
      if (found.status !== 'found') return settleNpcDeath(change);
      if (found.entry.hpCurrent <= 0) return;
      const token = found.entry;
      const mark = lookup(marks, token.name, 'damage');
      if (mark === 'refused') {
        mismatches.push(`O ataque contra ${token.name} errou: não houve ferimento.`);
      }
      // Inimigo só perde vida por golpe: ler no texto qual deles foi ferido é incerto demais.
      if (change.kind === 'death') {
        const now = db.getTacticalMap(campaignId)?.tokens.find((t) => t.id === token.id);
        if (now && now.hpCurrent > 0) {
          mismatches.push(`${token.name} continua de pé com ${now.hpCurrent}/${now.hpMax} PV: não morreu.`);
        }
      }
      return;
    }

    /** true quando o servidor ainda não decidiu este fato e ele pode ser registrado. */
    const pending = (what: string, refusedText: string) => {
      const mark = lookup(marks, char.name, what);
      if (mark === 'refused') mismatches.push(refusedText);
      return !mark;
    };
    if (change.amount === undefined && ['gold_spend', 'give', 'purchase'].includes(change.kind) && (change.kind !== 'give' || !change.item)) change.amount = params.offered?.(char.name) || undefined;
    const quantity = change.quantity ? Math.max(1, Math.round(change.quantity)) : 1;
    const item = change.item;
    const itemKey = normalizeText(item ?? '');

    switch (change.kind) {
      case 'damage':
      case 'death': {
        if (char.conditions.includes('Morto')) break;
        // Ninguém se fere com o próprio golpe: quem bateu foi anotado no lugar de quem apanhou.
        const hitter = change.hitBy ? world.findCharacter(campaignId, change.hitBy) : undefined;
        if (hitter?.id === char.id) break;
        if (change.kind === 'damage' && params.spared?.(char.name)) break;
        // O árbitro leu a ação como segura e o Mestre não feriu ninguém: uma frase da cena não decide o contrário.
        if (change.kind === 'damage' && params.mild?.(char.name)) break;
        if (fight && change.kind === 'damage' && !lookup(marks, char.name, 'damage')) {
          // Em cena de luta, ler quem bateu em quem é incerto demais para mexer na ficha: o combate e o Mestre já registraram.
          const foe = change.hitBy ? findByName(db.getTacticalMap(campaignId)?.tokens ?? [], change.hitBy) : undefined;
          // Se foi ele quem levou um golpe agora, a conferência só trocou os dois.
          if (foe?.status === 'found' && !lookup(marks, foe.entry.name, 'damage')) mismatches.push(`${foe.entry.name} não feriu ${char.name} nesta cena.`);
          break;
        }
        if (pending('damage', `O golpe contra ${char.name} não causou dano.`) && !fight) {
          // Número que o texto não diz é invenção da conferência: aí o servidor sorteia pela gravidade.
          if (change.kind === 'damage' && change.amount && new RegExp(`(?<!\\d)${change.amount}(?!\\d)`).test(narration)) {
            await run('update_character', {
              characterName: char.name,
              hpDelta: -Math.round(Math.min(MAX_NARRATED_HP, change.amount)),
            });
          } else {
            await run('resolve_hazard', {
              characterName: char.name,
              hazardType: 'other',
              severity: change.kind === 'death' ? 'severe' : change.severity,
              reason: change.evidence.slice(0, 120),
            });
          }
        }
        if (change.kind === 'death') {
          const now = world.findCharacter(campaignId, char.name);
          if (now && !now.conditions.includes('Morto')) {
            mismatches.push(
              `${now.name} NÃO morreu: está com ${now.hpCurrent}/${now.hpMax} PV${
                now.conditions.length ? ` (${now.conditions.join(', ')})` : ''
              }.`
            );
          }
        }
        break;
      }
      case 'heal':
        // Na luta, curar é habilidade, poção ou socorro, e cada um já registrou a sua. Uma frase da cena não devolve vida.
        if (fight) break;
        if (char.hpCurrent < char.hpMax && pending('heal', `${char.name} não recuperou PV.`)) {
          await run('update_character', {
            characterName: char.name,
            hpDelta: Math.max(
              1,
              Math.round(
                Math.min(MAX_NARRATED_HP, change.amount || rollDiceExpression(HEAL_DICE[change.severity ?? 'minor']).total)
              )
            ),
          });
        }
        break;
      case 'purchase':
        if (item && params.notNew?.(char.name, item)) break;
        if (!item || !pending(`gain:${itemKey}`, `${char.name} não comprou ${item}.`)) break;
        if (!pending('gold', `${char.name} não tem dinheiro para comprar ${item}.`)) {
          // O pagamento já saiu por outra ferramenta; falta só entregar o item.
          if (lookup(marks, char.name, 'gold') === 'done') {
            await run('update_character', { characterName: char.name, addItem: { name: item, type: change.itemType, quantity } });
          }
          break;
        }
        if (change.amount === undefined) {
          mismatches.push(`A compra de ${item} por ${char.name} não foi concluída: falta combinar o preço.`);
          break;
        }
        await run('trade', {
          characterName: char.name,
          action: 'buy',
          itemName: item,
          itemType: change.itemType,
          quantity,
          gold: change.amount,
        });
        break;
      case 'sale':
        if (!item || !pending(`loss:${itemKey}`, `${char.name} não vendeu ${item}.`)) break;
        if (change.amount === undefined) {
          mismatches.push(`A venda de ${item} por ${char.name} não foi concluída: falta combinar o preço.`);
          break;
        }
        await run('trade', { characterName: char.name, action: 'sell', itemName: item, quantity, gold: change.amount });
        break;
      case 'give': {
        const spoken = ` ${normalizeText(sentences(narration).find((s) => isGrounded(change.evidence, s)) ?? change.evidence)} `;
        const named = change.recipient ? [] : world.characterNames(campaignId).filter((n) => n !== char.name && spoken.includes(` ${normalizeText(n).split(' ')[0]} `));
        // Sem destinatário anotado, vale o único colega citado na frase: o item não pode sumir no caminho.
        const to = world.findCharacter(campaignId, change.recipient ?? (named.length === 1 ? named[0] : ''));
        if (!item && params.paidBefore?.(char.name, change.amount)) break;
        if (!pending(item ? `loss:${itemKey}` : 'gold', `${char.name} não entregou nada.`)) break;
        if (to) {
          await run('trade', {
            characterName: char.name,
            action: 'give',
            itemName: item,
            quantity,
            gold: change.amount,
            recipientName: to.name,
          });
        } else if (item) {
          await run('consume_item', { characterName: char.name, itemName: item, quantity });
        } else if (change.amount) {
          await run('update_character', { characterName: char.name, goldDelta: -change.amount });
        }
        break;
      }
      case 'gold_gain':
      case 'gold_spend': {
        const spending = change.kind === 'gold_spend';
        if (spending && params.paidBefore?.(char.name, change.amount)) break;
        if (!pending('gold', `${char.name} não ${spending ? 'gastou' : 'recebeu'} dinheiro.`)) break;
        // As moedas que um colega acabou de entregar a alguém do mundo não aparecem no bolso de outro.
        const first = (n: string) => normalizeText(n).split(' ')[0];
        // O prêmio que o servidor acabou de dar, como 50 de experiência, não vira 50 moedas.
        const otherPrize = !spending && params.executions.some((t) => t.committed && ((Array.isArray(t.args.effects) ? t.args.effects : []) as Effect[]).some((e) => e.what !== 'gold' && e.change === 'gain' && first(e.who) === first(char.name) && Number(e.amount) === change.amount));
        // O mesmo vale para a missão que acabou de terminar: o servidor já entregou o prêmio inteiro, ouro incluído.
        const questPrize = !spending && db.listStoryEvents(campaignId, 12).some((e) => e.metadata?.card === 'quest_done' && String(e.metadata.reward ?? '').split(/\D+/).includes(String(change.amount)));
        if (otherPrize || questPrize) break;
        const fromMate = !spending && params.executions.some((t) => t.committed && ((Array.isArray(t.args.effects) ? t.args.effects : []) as Effect[]).some((e) => e.what === 'gold' && e.change === 'lose' && first(e.who) !== first(char.name) && Number(e.amount) === change.amount));
        if (fromMate && !normalizeText(change.evidence).split(' ').includes(first(char.name))) break;
        if (!change.amount) {
          mismatches.push(`Diga quantas PO ${char.name} ${spending ? 'gastou' : 'recebeu'}: nada foi registrado.`);
          break;
        }
        await run('update_character', { characterName: char.name, goldDelta: spending ? -change.amount : change.amount });
        break;
      }
      case 'item_gain':
        if (item && params.notNew?.(char.name, item)) break;
        if (!item || !pending(`gain:${itemKey}`, `${char.name} não recebeu ${item}.`)) break;
        // No meio da luta, apanhar a própria arma não faz aparecer outra.
        if (fight && char.inventory.some((i) => (i.type === 'weapon' || i.type === 'armor') && findByName([i], item).status === 'found')) break;
        // A mesma coisa já foi para a mochila de outra pessoa nesta cena: só entra em duas se o texto disser quem mais a recebeu.
        if (world.characterNames(campaignId).some((n) => n !== char.name && lookup(marks, n, `gain:${itemKey}`) === 'done') && !normalizeText(change.evidence).split(' ').includes(normalizeText(char.name).split(' ')[0])) break;
        await run('update_character', {
          characterName: char.name,
          addItem: { name: item, type: change.itemType ?? 'misc', quantity },
        });
        break;
      case 'item_loss':
        if (!item || !pending(`loss:${itemKey}`, `${char.name} não tinha ${item}.`)) break;
        // Na luta, arma e armadura não se gastam. Largá-la de propósito já foi registrado pela ação do jogador.
        // Fora dela, riscar a parede ou afiar a lâmina também não a faz sumir.
        if (char.inventory.some((i) => (i.type === 'weapon' || i.type === 'armor') && findByName([i], item).status === 'found' && (params.fight || params.inUse?.(char.name, i.name)))) break;
        await run('consume_item', { characterName: char.name, itemName: item, quantity });
        break;
      case 'condition_add':
      case 'condition_remove': {
        const adding = change.kind === 'condition_add';
        if (!change.condition) break;
        const named = readCondition(change.condition);
        if (!named) break;
        // Na luta, o que o golpe causa é do combate: o texto costuma trocar quem bateu por quem apanhou.
        // Ficar parado, calado ou atento não é condição: ela precisa de causa de fora e de uma regra que a explique.
        const outside = change.hitBy && !/^(?:ningu|nenhum|nada|vazio)/i.test(change.hitBy) && world.findCharacter(campaignId, change.hitBy)?.id !== char.id;
        if (adding && (fight || params.late || !outside || !Object.keys(CONDITION_RULES).some((c) => normalizeText(c) === normalizeText(named)))) break;
        const cond = normalizeText(named);
        // Morte, desmaio e sangramento decorrem dos PV, nunca só do texto.
        if (['morto', 'inconsciente', 'sangrando'].includes(cond)) break;
        if (char.conditions.some((c) => normalizeText(c) === cond) === adding) break;
        if (!pending(`${adding ? 'cond' : 'uncond'}:${cond}`, `${char.name} não mudou de condição.`)) break;
        await run('update_character', {
          characterName: char.name,
          [adding ? 'addCondition' : 'removeCondition']: named,
        });
        break;
      }
    }
  }

  /** Um NPC sem luta aberta não tem PV, mas a morte dele é um fato do mundo. */
  async function settleNpcDeath(change: NarratedChange): Promise<void> {
    if (change.kind !== 'death') return;
    const npc = findByName(db.listNPCs(campaignId), change.character);
    if (npc.status !== 'found' || npc.entry.status === 'dead') return;
    await run('apply_consequences', { cause: 'Morte em cena', effects: [{ who: npc.entry.name, what: 'condition', change: 'gain', name: 'Morto' }] });
  }
}
