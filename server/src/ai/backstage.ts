import type { Whereabouts } from '../world/whereabouts.js';
import { GM_TOOLS } from './tools.js';
import { LEDGER_NOTES_SCHEMA } from './stateLedger.js';
import type { AIGenerateResult, AIMessage, AIToolDefinition } from './types.js';
import type { WorldFact } from '@rpg/shared';

/** Só organizam os bastidores: a cena não depende da resposta, então não esperam por elas. */
const PARTS: Record<string, string> = {
  npcs: 'upsert_npc',
  plan: 'update_narrative_plan',
  map: 'update_world_map',
  scene: 'update_scene',
  journal: 'log_journal',
};
export const BACKSTAGE_TOOLS = new Set(Object.values(PARTS));
/** Aparecem para a mesa inteira: uma cena secreta não mexe nelas. */
const PUBLIC_PARTS = new Set(['map', 'scene', 'journal']);

export const BACKSTAGE_TOOL_NAME = 'update_backstage';

const schemaOf = (tool: string) => GM_TOOLS.find((t) => t.name === tool)!.parameters;

/** A base do mundo não se reescreve a cada cena, e uma pista só é dos jogadores quando a cena a revelou. */
const FIXED = ['worldBible', 'discoveredClues'];
const without = (schema: Record<string, unknown>, fields: string[]) => ({
  ...schema,
  properties: Object.fromEntries(Object.entries(schema.properties as object).filter(([k]) => !fields.includes(k))),
});

const parts: Record<string, Record<string, unknown>> = {
  scene: { ...without(schemaOf(PARTS.scene), ['suggestedActions']), required: ['currentScene', 'atmosphere'], description: 'Onde o grupo está agora e o clima.' },
  npcs: { type: 'array', items: schemaOf(PARTS.npcs), description: 'Cada NPC que apareceu pela primeira vez ou mudou nesta cena: o que sabe, quer e sente pelo grupo. Vazio se ninguém mudou.' },
  plan: { ...without(schemaOf(PARTS.plan), FIXED), description: 'Plano secreto. Sem um plano, ou em lugar novo, crie ameaças, mentiras e um perigo em aproximação. Senão, só o que a cena mudou, ou vazio.' },
  map: { ...schemaOf(PARTS.map), description: 'Só se descobriram ou mudaram de lugar.' },
  ...LEDGER_NOTES_SCHEMA,
  journal: {
    type: 'object',
    description: 'Diário que os jogadores leem.',
    properties: { entry: { type: 'string', description: 'O que aconteceu, em uma frase.' }, isMilestone: { type: 'boolean', description: 'true só quando a cena foi um grande marco da campanha.' } },
    required: ['entry', 'isMilestone'],
  },
};

/** Tudo que o Mestre arruma depois que a cena já está na tela, em uma única ida à IA. */
export const backstageTool = (isPrivate: boolean, promises: number[] = [], path: Record<string, unknown> = {}, spoken = 0): AIToolDefinition => ({
  name: BACKSTAGE_TOOL_NAME,
  description: 'Atualiza os bastidores depois de uma cena já publicada.',
  parameters: {
    type: 'object',
    properties: {
      // Uma pergunta por promessa: no meio dos fatos, a resposta quase nunca vinha.
      ...(promises.length ? { a_promises: { type: 'array', description: `Uma entrada para cada promessa aberta em FATOS CONHECIDOS: ${promises.join(', ')}.`, items: { type: 'object', properties: { number: { type: 'number' }, status: { type: 'string', enum: ['ainda_nao', 'ja_cumprida', 'impossivel_agora'], description: 'ja_cumprida: quem prometeu já fez, nesta cena ou antes dela.' }, evidence: { type: 'string', description: 'A frase da história em que quem prometeu faz isso. Vazio se ainda não fez.' } }, required: ['number', 'status', 'evidence'] } } } : {}),
      ...(spoken > 0 ? { a_spoken: { type: 'array', description: 'Uma entrada para cada item de DITO AGORA PELOS JOGADORES.', items: { type: 'object', properties: { number: { type: 'number' }, status: { type: 'string', enum: ['a_historia_aceitou', 'a_historia_negou'], description: 'a_historia_negou: esta cena ou uma anterior mostra que aquilo não existe, não aconteceu ou que a pessoa não tem o que diz ter.' } }, required: ['number', 'status'] } } } : {}),
      ...path,
      ...Object.fromEntries(Object.entries(parts).filter(([k]) => !isPrivate || !PUBLIC_PARTS.has(k))),
    },
    required: [...(promises.length ? ['a_promises'] : []), ...(spoken > 0 ? ['a_spoken'] : []), ...Object.keys(path), ...(isPrivate ? ['npcs', 'plan', 'facts'] : ['scene', 'npcs', 'plan', 'facts'])],
  },
});

export function backstageMessages(context: AIMessage[], scene: { narration: string; results: string[]; facts: WorldFact[]; /** O que os jogadores acabaram de contar, palavra por palavra. */ spoken?: string[]; where?: Whereabouts; path?: string[] }): AIMessage[] {
  return [
    ...context,
    { role: 'assistant', content: scene.narration },
    {
      role: 'user',
      content: [
        '[BASTIDORES] A cena acima já foi publicada. Não escreva outra cena e não resolva ações novas.',
        ...(scene.where?.place ? [`ONDE CADA UM ESTÁ AGORA, depois da cena: os heróis em ${scene.where.place}${Object.entries(scene.where.away).map(([who, at]) => `; ${who} em ${at}`).join('')}. O mapa, o clima e o lugar de cada pessoa seguem isto, e não o começo da conversa.`] : []),
        ...(scene.results.length ? [`Resultados oficiais:\n${scene.results.map((r) => `- ${r}`).join('\n')}`] : []),
        ...(scene.facts.length ? [`FATOS CONHECIDOS:\n${scene.facts.map((f, i) => `${i + 1}. ${f.text}`).join('\n')}`] : []),
        ...(scene.spoken?.length ? [`DITO AGORA PELOS JOGADORES, para anotar em facts com a_replaces do que isto muda:\n${scene.spoken.map((s, i) => `${i + 1}. ${s}`).join('\n')}`] : []),
        ...(scene.path ?? []),
        'Em facts, anote promessa feita (promise), dívida contraída (debt), morte de alguém com nome (death), aliança (alliance), inimizade (enemy), segredo revelado (secret), boato contado (rumor) e, em note, qualquer outra coisa exata que os jogadores podem perguntar ou usar muitas cenas depois: o que foi combinado, guardado, marcado, confiado ou confessado. Não anote intenção, pergunta, lembrança sem registro, nem o que já está em FATOS CONHECIDOS.',
        'scene e journal aparecem para os jogadores: não conte segredos neles.',
        `Chame ${BACKSTAGE_TOOL_NAME}.`,
      ].join('\n\n'),
    },
  ];
}

/** O que os jogadores disseram e a história desmentiu, pela ordem em que foi dito. */
export function deniedIn(res: AIGenerateResult): Set<number> {
  const given = res.toolCalls.find((t) => t.name === BACKSTAGE_TOOL_NAME)?.arguments?.a_spoken;
  return new Set((Array.isArray(given) ? given : []).flatMap((x: Record<string, unknown>) => (x?.status === 'a_historia_negou' ? [Number(x.number) - 1] : [])));
}

/** O pedido vira chamadas das ferramentas de sempre, que já validam tudo. O plano vem antes do que os jogadores leem. */
export function backstageCalls(res: AIGenerateResult, isPrivate: boolean): Array<[string, Record<string, unknown>]> {
  const args = res.toolCalls.find((t) => t.name === BACKSTAGE_TOOL_NAME)?.arguments ?? {};
  return Object.entries(PARTS).flatMap(([part, tool]) => {
    if (isPrivate && PUBLIC_PARTS.has(part)) return [];
    const value = args[part];
    return (Array.isArray(value) ? value : [value])
      .filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v))
      .filter((v) => part !== 'journal' || v.isMilestone === true)
      // Lista vazia quer dizer que nada mudou, não que o que existia acabou.
      .map((v) => Object.fromEntries(Object.entries(v).filter(([k, x]) => k !== 'isMilestone' && !(part === 'plan' && FIXED.includes(k)) && !(Array.isArray(x) && x.length === 0))))
      .filter((v) => Object.keys(v).length > 0)
      .map((v): [string, Record<string, unknown>] => [tool, v]);
  });
}
