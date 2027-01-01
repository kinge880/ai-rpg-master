import { changeQuest, rewardFromArgs } from '../play/quests.js';
import type {
  AttributeKey,
  CampaignPhase,
  DieType,
  MapNode,
  MapRoute,
  NPCEntity,
  NarrativePlan,
} from '@rpg/shared';
import { ATTRIBUTE_KEYS, ATTRIBUTE_LABELS } from '@rpg/shared';
import { normalizeText } from '../engine/transactions.js';
import type { AIToolDefinition } from './types.js';
import { GameDatabase } from '../db/database.js';
import { WorldManager } from '../world/worldManager.js';
import { resolveHazardDamage } from '../engine/rules.js';
import type { EnemySetup } from '../engine/combat.js';

export const GM_TOOLS: AIToolDefinition[] = [
  {
    name: 'request_roll',
    description:
      'Solicita uma rolagem de dado (d20 ou outro) para um jogador quando uma ação tem risco ou incerteza. Nunca invente resultados de dados.',
    parameters: {
      type: 'object',
      properties: {
        targetCharacterName: { type: 'string', description: 'Nome exato do personagem que deve rolar.' },
        reason: { type: 'string', description: 'Motivo do teste (ex: Perceber armadilha, Persuadir guarda).' },
        attribute: { type: 'string', enum: ['FOR', 'DES', 'CON', 'INT', 'SAB', 'CAR'] },
        skill: { type: 'string', description: 'ID da perícia se aplicável (ex: percepcao, furtividade).' },
        dc: { type: 'number', description: 'Classe de Dificuldade: 10 Fácil, 13 Normal, 16 Difícil, 19 Heroico.' },
        die: { type: 'string', enum: ['d4', 'd6', 'd8', 'd10', 'd12', 'd20'] },
        advantage: { type: 'boolean' },
        disadvantage: { type: 'boolean' },
      },
      required: ['targetCharacterName', 'reason', 'dc'],
    },
  },
  {
    name: 'update_character',
    description:
      'Atualiza HP, PE, XP, ouro, inventário ou condições de um personagem de forma validada pelo servidor.',
    parameters: {
      type: 'object',
      properties: {
        characterName: { type: 'string' },
        hpDelta: { type: 'number', description: 'Negativo para dano, positivo para cura.' },
        peDelta: { type: 'number', description: 'Negativo para gasto de energia, positivo para recuperação.' },
        xpDelta: { type: 'number' },
        goldDelta: { type: 'number' },
        addItem: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            type: { type: 'string', enum: ['weapon', 'armor', 'consumable', 'quest', 'misc'] },
            description: { type: 'string' },
            quantity: { type: 'number' },
          },
          required: ['name'],
        },
        removeItemName: { type: 'string' },
        equipItemName: { type: 'string', description: 'Arma ou armadura do inventário que passa a ser usada.' },
        addCondition: {
          type: 'string',
          description: 'Ex: Abalado, Amedrontado, Caído, Atordoado, Pânico, Paralisado, Sangrando',
        },
        removeCondition: { type: 'string' },
        firstAidRoll: { type: 'number', description: 'Total do teste de Tratar Ferimentos (CD 15 estanca sangramento).' },
      },
      required: ['characterName'],
    },
  },
  {
    name: 'resolve_hazard',
    description:
      'Calcula e aplica dano determinístico de queda (1d6 a cada 3m), armadilha, fogo ou veneno usando o motor D20 Lite, atualizando HP e aplicando Caído/Sangrando automaticamente.',
    parameters: {
      type: 'object',
      properties: {
        characterName: { type: 'string', description: 'Nome exato do personagem afetado.' },
        hazardType: { type: 'string', enum: ['fall', 'trap', 'fire', 'poison', 'other'] },
        heightMeters: { type: 'number', description: 'Altura em metros (para quedas, ex: 10 para 10m).' },
        severity: { type: 'string', enum: ['minor', 'moderate', 'severe'] },
        savingThrowPassed: { type: 'boolean', description: 'Se true, o jogador passou no teste de reação e sofre metade do dano.' },
        damageReduction: { type: 'number', description: 'Redução de dano por armadura, habilidade ou característica racial.' },
        avoidProne: { type: 'boolean', description: 'Se true, evita ficar Caído após a queda.' },
        reason: { type: 'string', description: 'Motivo (ex: Queda de 10m no Poço das Três Luas).' },
      },
      required: ['characterName', 'hazardType', 'reason'],
    },
  },
  {
    name: 'rest',
    description:
      'O grupo descansa porque decidiu parar. short: recupera metade da energia e um quarto da vida. long: uma noite inteira, recupera tudo. Recusado em combate.',
    parameters: {
      type: 'object',
      properties: { kind: { type: 'string', enum: ['short', 'long'] } },
      required: ['kind'],
    },
  },
  {
    name: 'trade',
    description:
      'Compra, venda ou entrega entre personagens. Dinheiro e item mudam juntos ou nada muda. Use SEMPRE que alguém pagar por algo.',
    parameters: {
      type: 'object',
      properties: {
        characterName: { type: 'string', description: 'Quem compra, vende ou entrega.' },
        action: { type: 'string', enum: ['buy', 'sell', 'give'] },
        itemName: { type: 'string', description: 'Opcional apenas ao entregar somente dinheiro.' },
        itemType: { type: 'string', enum: ['weapon', 'armor', 'consumable', 'quest', 'misc'] },
        description: { type: 'string' },
        quantity: { type: 'number' },
        gold: { type: 'number', description: 'Valor TOTAL em PO, sempre positivo.' },
        recipientName: { type: 'string', description: 'Personagem que recebe (apenas em give).' },
      },
      required: ['characterName', 'action'],
    },
  },
  {
    name: 'consume_item',
    description:
      'Consome atomicamente 1 ou mais unidades de um item do inventário do personagem. Falha se o personagem não possuir o item.',
    parameters: {
      type: 'object',
      properties: {
        characterName: { type: 'string' },
        itemName: { type: 'string' },
        quantity: { type: 'number' },
      },
      required: ['characterName', 'itemName'],
    },
  },
  {
    name: 'use_ability',
    description:
      'Ativa uma habilidade da ficha: debita o PE e o servidor já aplica cura, proteção ou medo. Não repita o efeito em outra ferramenta. Para habilidade que causa dano a um inimigo, use resolve_attack com abilityName.',
    parameters: {
      type: 'object',
      properties: {
        characterName: { type: 'string' },
        abilityName: { type: 'string' },
        targetName: { type: 'string', description: 'Quem recebe a cura, a proteção ou o efeito. Sem isto, o próprio personagem.' },
      },
      required: ['characterName', 'abilityName'],
    },
  },
  {
    name: 'resolve_attack',
    description:
      'Resolve um ataque no motor D20. Se o atacante é personagem de um jogador, ele recebe o pedido para rolar o próprio dado. Sem combate ativo, inicia um. O servidor anda com quem ataca até alcançar o alvo; se não alcançar, narre só o avanço.',
    parameters: {
      type: 'object',
      properties: {
        attackerName: { type: 'string' },
        targetName: { type: 'string' },
        enemyMaxHp: { type: 'number' },
        enemyDefense: { type: 'number' },
        abilityName: { type: 'string', description: 'Habilidade de dano da ficha usada no golpe. Já debita o PE: não chame use_ability junto.' },
      },
      required: ['attackerName', 'targetName'],
    },
  },
  {
    name: 'start_combat',
    description: 'Inicia um combate tático criando um grid de batalha com inimigos e rolando iniciativa.',
    parameters: {
      type: 'object',
      properties: {
        mapTitle: { type: 'string' },
        scenery: { type: 'string', enum: ['masmorra', 'floresta', 'taverna', 'caverna', 'rua', 'navio', 'instalacao'] },
        enemies: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              hp: { type: 'number' },
              defense: { type: 'number' },
              attackBonus: { type: 'number' },
              damageDice: { type: 'string' },
              ranged: { type: 'boolean', description: 'Ataca de longe.' },
            },
            required: ['name', 'hp', 'defense'],
          },
        },
      },
      required: ['mapTitle', 'enemies'],
    },
  },
  {
    name: 'update_tactical_map',
    description: 'Move um token ou altera HP de um inimigo no mapa tático, ou avança o turno de combate.',
    parameters: {
      type: 'object',
      properties: {
        tokenName: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        hpDelta: { type: 'number' },
        advanceTurn: { type: 'boolean' },
      },
    },
  },
  {
    name: 'end_combat',
    description: 'Encerra o combate tático atual quando todos os inimigos forem derrotados ou fugirem.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string' },
      },
    },
  },
  {
    name: 'upsert_npc',
    description:
      'Registra ou atualiza um NPC na memória estruturada (o que ele sabe, o que deseja, agenda oculta e resumo público).',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        role: { type: 'string' },
        publicSummary: { type: 'string' },
        knows: { type: 'array', items: { type: 'string' } },
        wants: { type: 'array', items: { type: 'string' } },
        hiddenAgenda: { type: 'string' },
        relationshipDelta: { type: 'number' },
        location: { type: 'string' },
        status: { type: 'string', enum: ['alive', 'dead', 'missing', 'unknown'] },
      },
      required: ['name', 'role', 'publicSummary'],
    },
  },
  {
    name: 'update_world_map',
    description:
      'Adiciona ou revela locais no mapa da campanha, cria rotas e atualiza a localização atual do grupo.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        addOrUpdateNodes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              type: {
                type: 'string',
                enum: ['city', 'village', 'dungeon', 'forest', 'mountain', 'ruins', 'camp', 'landmark'],
              },
              x: { type: 'number', description: 'Coordenada horizontal entre 80 e 920' },
              y: { type: 'number', description: 'Coordenada vertical entre 80 e 620' },
              discovered: { type: 'boolean' },
              description: { type: 'string' },
            },
            required: ['id', 'name', 'type', 'x', 'y', 'discovered', 'description'],
          },
        },
        addRoutes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              from: { type: 'string' },
              to: { type: 'string' },
              dangerLevel: { type: 'string', enum: ['safe', 'moderate', 'deadly'] },
            },
            required: ['from', 'to'],
          },
        },
        partyNodeId: { type: 'string' },
      },
    },
  },
  {
    name: 'update_narrative_plan',
    description:
      'INICIATIVA NARRATIVA SECRETA: Planeja e atualiza ameaças ocultas, mentiras de NPCs, relógios de perigo, mistérios e consequências. Nunca visível aos jogadores.',
    parameters: {
      type: 'object',
      properties: {
        worldBible: { type: 'string' },
        sceneLocation: { type: 'string' },
        hiddenThreats: { type: 'array', items: { type: 'string' } },
        npcLies: { type: 'array', items: { type: 'string' } },
        approachingDanger: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            description: { type: 'string' },
            progress: { type: 'number' },
            maxProgress: { type: 'number' },
            preventionClues: { type: 'array', items: { type: 'string' } },
          },
        },
        resolvedThreats: {
          type: 'array',
          items: { type: 'string' },
          description: 'Títulos dos perigos que o grupo resolveu de vez. Um perigo trocado sem ser resolvido segue avançando longe do grupo.',
        },
        pendingConsequences: { type: 'array', items: { type: 'string' } },
        openMysteries: { type: 'array', items: { type: 'string' } },
        discoveredClues: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'send_whisper',
    description:
      'Envia uma mensagem secreta (sussurro) apenas para um jogador específico (segredos, visões, percepções únicas).',
    parameters: {
      type: 'object',
      properties: {
        targetCharacterName: { type: 'string' },
        message: { type: 'string' },
      },
      required: ['targetCharacterName', 'message'],
    },
  },
  {
    name: 'update_scene',
    description:
      'Atualiza a cena atual, atmosfera, tensão (1 a 5) e até 3 sugestões curtas de ação.',
    parameters: {
      type: 'object',
      properties: {
        currentScene: { type: 'string' },
        atmosphere: { type: 'string' },
        tensionLevel: { type: 'number' },
        suggestedActions: {
          type: 'array',
          items: { type: 'string' },
          description: 'Até 3 sugestões curtas de ação para os jogadores.',
        },
      },
    },
  },
  {
    name: 'update_quest',
    description:
      'Abre, conclui ou encerra uma missão do grupo. Ao concluir, o servidor entrega XP, ouro e item a cada personagem: nunca repita essa recompensa com update_character.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'complete', 'fail'] },
        title: { type: 'string', description: 'Título curto. Para concluir ou encerrar, use o título exato da missão aberta.' },
        description: { type: 'string', description: 'Uma frase com o que fazer. Só ao abrir.' },
        rewardXp: { type: 'number', description: 'De 25 a 150 por personagem.' },
        rewardGold: { type: 'number', description: 'PO por personagem, até 200.' },
        rewardItem: { type: 'string', description: 'Um item que faça sentido na história.' },
      },
      required: ['action', 'title'],
    },
  },
  {
    name: 'log_journal',
    description: 'Registra um marco importante no Diário da Campanha visível a todos os jogadores.',
    parameters: {
      type: 'object',
      properties: {
        entry: { type: 'string' },
      },
      required: ['entry'],
    },
  },
  {
    name: 'advance_campaign_phase',
    description: 'Avança a fase da campanha: session_zero -> char_creation -> active.',
    parameters: {
      type: 'object',
      properties: {
        phase: { type: 'string', enum: ['char_creation', 'active'] },
      },
      required: ['phase'],
    },
  },
];

export interface ToolExecutionRecord {
  toolName: string;
  args: Record<string, unknown>;
  authorized: boolean;
  executed: boolean;
  committed: boolean;
  output: string;
}

function unknownCharacter(db: GameDatabase, campaignId: string, name: unknown): string {
  const names = db.listCharacters(campaignId).map((c) => c.name).join(', ');
  return `Operação rejeitada: personagem "${String(name || '')}" não encontrado ou ambíguo. Personagens da mesa: ${names || 'nenhum'}.`;
}

/** Ferramentas que mudam a ficha: campo desconhecido é erro, nunca silêncio. */
const STRICT_TOOLS = new Set(['update_character', 'resolve_hazard', 'trade', 'consume_item', 'use_ability']);
/** Aceito de chamadas internas, mas fora do esquema porque o sangramento é aplicado pelo servidor. */
const INTERNAL_FIELDS = new Set(['tickBleeding']);

const DICE: DieType[] = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20'];
const NPC_STATUS: NPCEntity['status'][] = ['alive', 'dead', 'missing', 'unknown'];

const attributeKey = (value: unknown): AttributeKey | undefined => {
  const asked = normalizeText(String(value ?? ''));
  return ATTRIBUTE_KEYS.find((k) => asked === k.toLowerCase() || asked === normalizeText(ATTRIBUTE_LABELS[k].name));
};

/** Um dado que não existe deixaria o jogador com um teste impossível de rolar. */
const dieType = (value: unknown): DieType => DICE.find((d) => d === String(value ?? '').trim().toLowerCase().replace(/^1(?=d)/, '')) ?? 'd20';

/** O plano é lido em toda rodada: um campo no formato errado quebraria todas as seguintes. */
function readPlan(args: Record<string, unknown>): Partial<NarrativePlan> & { worldBible?: string } {
  const plan: Record<string, unknown> = {};
  const lines = (v: unknown): string[] | undefined =>
    Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map(String) : typeof v === 'string' && v.trim() ? [v.trim()] : undefined;
  for (const key of ['worldBible', 'sceneLocation'] as const) if (typeof args[key] === 'string') plan[key] = args[key];
  for (const key of ['hiddenThreats', 'npcLies', 'pendingConsequences', 'openMysteries', 'discoveredClues'] as const) {
    const value = lines(args[key]);
    if (value) plan[key] = value;
  }
  const danger = args.approachingDanger as Record<string, unknown> | string | undefined;
  if (typeof danger === 'string' && danger.trim()) plan.approachingDanger = { title: danger.trim() };
  else if (danger && typeof danger === 'object' && !Array.isArray(danger)) {
    const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
    const fields = { title: text(danger.title), description: text(danger.description), progress: danger.progress, maxProgress: danger.maxProgress, preventionClues: lines(danger.preventionClues) };
    plan.approachingDanger = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
  }
  return plan as Partial<NarrativePlan> & { worldBible?: string };
}

function coerceValue(value: unknown, type: unknown): unknown {
  if (typeof value !== 'string') return type === 'string' && typeof value === 'number' ? String(value) : value;
  const text = value.trim();
  if (type === 'number') {
    const normalized = text.replace(/^[−–]/, '-').replace(',', '.');
    return /^[+-]?\d+(?:\.\d+)?$/.test(normalized) ? Number(normalized) : value;
  }
  if (type === 'boolean' && /^(?:true|false)$/i.test(text)) return text.toLowerCase() === 'true';
  if ((type === 'object' || type === 'array') && /^[[{]/.test(text)) {
    try {
      return JSON.parse(text);
    } catch {
      return value;
    }
  }
  return value;
}

/** Corrige tipos trocados pelo modelo (ex.: "-5") e recusa o que não dá para interpretar com segurança. */
export function normalizeToolArgs(
  toolName: string,
  raw: Record<string, unknown>
): { args: Record<string, unknown>; error?: string } {
  const schema = GM_TOOLS.find((t) => t.name === toolName)?.parameters as
    | { properties?: Record<string, { type?: string; properties?: Record<string, { type?: string }> }> }
    | undefined;
  const props = schema?.properties;
  if (!props) return { args: raw ?? {} };
  const strict = STRICT_TOOLS.has(toolName);
  const args: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (value === null || value === undefined) continue;
    const def = props[key];
    if (!def) {
      if (strict && !INTERNAL_FIELDS.has(key)) {
        return {
          args,
          error: `Operação rejeitada: campo desconhecido "${key}" em ${toolName}. Campos válidos: ${Object.keys(props).join(', ')}.`,
        };
      }
      args[key] = value;
      continue;
    }
    let next = coerceValue(value, def.type);
    if (key === 'addItem' && typeof next === 'string' && next.trim()) next = { name: next.trim() };
    if (def.type === 'object' && def.properties && next && typeof next === 'object') {
      next = Object.fromEntries(
        Object.entries(next).map(([k, v]) => [k, coerceValue(v, def.properties![k]?.type)])
      );
    }
    if (strict && (def.type === 'number' || def.type === 'object') && typeof next !== def.type) {
      return { args, error: `Operação rejeitada: "${key}" precisa ser ${def.type === 'number' ? 'um número' : 'um objeto'}.` };
    }
    args[key] = next;
  }
  return { args };
}

/** Um pedido malformado do Mestre vira recusa: sem isto, a cena inteira se perderia no meio. */
export async function executeGMTool(...call: Parameters<typeof runGMTool>): ReturnType<typeof runGMTool> {
  try {
    return await runGMTool(...call);
  } catch (err) {
    console.error(`[Ferramenta ${call[3]}]`, err);
    return { output: `Operação rejeitada: ${call[3]} recebeu dados inválidos.`, stateChanged: false, failed: true };
  }
}

async function runGMTool(
  db: GameDatabase,
  world: WorldManager,
  campaignId: string,
  toolName: string,
  rawArgs: Record<string, unknown>
): Promise<{ output: string; stateChanged: boolean; failed?: boolean }> {
  const normalized = normalizeToolArgs(toolName, rawArgs);
  if (normalized.error) return { output: normalized.error, stateChanged: false, failed: true };
  const args = normalized.args;

  switch (toolName) {
    case 'request_roll': {
      const req = world.createRollRequest({
        campaignId,
        targetCharacterName: String(args.targetCharacterName || ''),
        reason: String(args.reason || 'Teste de habilidade'),
        attribute: attributeKey(args.attribute),
        skill: args.skill ? String(args.skill) : undefined,
        dc: Number.isFinite(Number(args.dc ?? 13)) ? Math.max(5, Math.min(30, Math.round(Number(args.dc ?? 13)))) : 13,
        die: dieType(args.die),
        advantage: Boolean(args.advantage),
        disadvantage: Boolean(args.disadvantage),
      });
      if (!req) {
        return { output: unknownCharacter(db, campaignId, args.targetCharacterName), stateChanged: false, failed: true };
      }
      return {
        output: `Solicitação de rolagem enviada para ${req.targetCharacterName} (${req.die}, CD ${req.dc}). Aguarde o jogador rolar: narre só até o instante antes do resultado.`,
        stateChanged: true,
      };
    }

    case 'update_character': {
      const xpDelta = typeof args.xpDelta === 'number' ? args.xpDelta : undefined;
      const goldDelta = typeof args.goldDelta === 'number' ? args.goldDelta : undefined;
      if (xpDelta !== undefined && xpDelta > 250) {
        return {
          output: `Operação rejeitada: concessão arbitrária de XP (${xpDelta}) excede o limite autorizado por turno (máx. 250).`,
          stateChanged: false,
          failed: true,
        };
      }
      if (goldDelta !== undefined && goldDelta > 500) {
        return {
          output: `Operação rejeitada: concessão arbitrária de ouro (${goldDelta} PO) excede o limite autorizado por turno (máx. 500 PO).`,
          stateChanged: false,
          failed: true,
        };
      }
      const healed = world.findCharacter(campaignId, String(args.characterName || ''));
      if (
        healed?.conditions.includes('Morto') &&
        Number(args.hpDelta ?? 0) > 0 &&
        !/^\s*morto\s*$/i.test(String(args.removeCondition ?? ''))
      ) {
        return {
          output: `Operação rejeitada: ${healed.name} está morto e não pode ser curado por meios comuns.`,
          stateChanged: false,
          failed: true,
        };
      }
      const res = world.updateCharacterState({
        campaignId,
        characterName: String(args.characterName || ''),
        hpDelta: typeof args.hpDelta === 'number' ? args.hpDelta : undefined,
        peDelta: typeof args.peDelta === 'number' ? args.peDelta : undefined,
        xpDelta,
        goldDelta,
        addItem: args.addItem as
          | { name: string; type?: 'weapon' | 'armor' | 'consumable' | 'quest' | 'misc'; description?: string; quantity?: number }
          | undefined,
        removeItemName: args.removeItemName ? String(args.removeItemName) : undefined,
        equipItemName: args.equipItemName ? String(args.equipItemName) : undefined,
        addCondition: args.addCondition ? String(args.addCondition) : undefined,
        removeCondition: args.removeCondition ? String(args.removeCondition) : undefined,
        tickBleeding: Boolean(args.tickBleeding),
        firstAidRoll: typeof args.firstAidRoll === 'number' ? args.firstAidRoll : undefined,
      });
      if (res.ok && !res.changed) {
        return {
          output: `Nada mudou na ficha de ${res.updated?.name}. Informe ao menos uma alteração (hpDelta, goldDelta, addItem...).`,
          stateChanged: false,
          failed: true,
        };
      }
      return { output: res.summary, stateChanged: Boolean(res.updated), failed: Boolean(res.failed) };
    }

    case 'rest': {
      const res = world.restParty(campaignId, args.kind === 'long' ? 'long' : 'short');
      return { output: res.summary, stateChanged: res.ok, failed: !res.ok };
    }

    case 'trade': {
      const action = String(args.action || '');
      if (action !== 'buy' && action !== 'sell' && action !== 'give') {
        return { output: 'Operação rejeitada: action deve ser buy, sell ou give.', stateChanged: false, failed: true };
      }
      const res = world.trade({
        campaignId,
        characterName: String(args.characterName || ''),
        action,
        itemName: args.itemName ? String(args.itemName) : undefined,
        itemType: args.itemType as 'weapon' | 'armor' | 'consumable' | 'quest' | 'misc' | undefined,
        description: args.description ? String(args.description) : undefined,
        quantity: args.quantity as number | undefined,
        gold: args.gold as number | undefined,
        recipientName: args.recipientName ? String(args.recipientName) : undefined,
      });
      return { output: res.summary, stateChanged: res.ok, failed: !res.ok };
    }

    case 'consume_item': {
      const res = world.consumeCharacterItem({
        campaignId,
        characterName: String(args.characterName || ''),
        itemName: String(args.itemName || ''),
        quantity: typeof args.quantity === 'number' ? args.quantity : 1,
      });
      return { output: res.summary, stateChanged: res.ok, failed: !res.ok };
    }

    case 'use_ability': {
      const res = world.useAbilityForCharacter({
        campaignId,
        characterName: String(args.characterName || ''),
        abilityName: String(args.abilityName || ''),
        targetName: typeof args.targetName === 'string' && args.targetName.trim() ? args.targetName : undefined,
      });
      return { output: res.summary, stateChanged: res.ok, failed: !res.ok };
    }

    case 'resolve_attack': {
      const res = world.resolveCombatAttack({
        campaignId,
        attackerName: String(args.attackerName || ''),
        targetName: String(args.targetName || ''),
        enemyMaxHp: typeof args.enemyMaxHp === 'number' ? args.enemyMaxHp : undefined,
        enemyDefense: typeof args.enemyDefense === 'number' ? args.enemyDefense : undefined,
        abilityName: typeof args.abilityName === 'string' && args.abilityName.trim() ? args.abilityName : undefined,
        askPlayer: true,
      });
      return { output: res.summary, stateChanged: res.ok, failed: !res.ok };
    }

    case 'resolve_hazard': {
      if (!world.findCharacter(campaignId, String(args.characterName || ''))) {
        return { output: unknownCharacter(db, campaignId, args.characterName), stateChanged: false, failed: true };
      }
      const hazardType = (args.hazardType as 'fall' | 'trap' | 'fire' | 'poison' | 'other') || 'other';
      const heightMeters = typeof args.heightMeters === 'number' ? args.heightMeters : undefined;
      const severity = (args.severity as 'minor' | 'moderate' | 'severe') || undefined;
      const savingThrowPassed = Boolean(args.savingThrowPassed);
      const damageReduction = typeof args.damageReduction === 'number' ? args.damageReduction : undefined;
      const avoidProne = Boolean(args.avoidProne);
      const reason = String(args.reason || 'Perigo ambiental');

      const calc = resolveHazardDamage({
        hazardType,
        heightMeters,
        severity,
        savingThrowPassed,
        damageReduction,
        avoidProne,
      });
      const res = world.updateCharacterState({
        campaignId,
        characterName: String(args.characterName || ''),
        hpDelta: calc.totalDamage > 0 ? -calc.totalDamage : 0,
        addCondition: calc.appliesProne ? 'Caído' : undefined,
      });

      const rollsText = calc.rolls.length ? `[${calc.rolls.join(' + ')}]` : '';
      const saveText = calc.savedHalved ? ' (metade por resistência)' : '';
      const rdText = calc.damageReduction > 0 ? ` (-${calc.damageReduction} RD)` : '';
      const detail = `${reason}: ${calc.diceExpression} ${rollsText}${saveText}${rdText} = ${calc.totalDamage} de dano.${calc.appliesProne ? ' Condição aplicada: Caído.' : ''} (${res.summary})`;
      db.addEvent({
        campaignId,
        type: 'state_change',
        ...world.eventAudience(campaignId),
        actorName: 'Sistema D20',
        content: detail,
      });
      return { output: detail, stateChanged: Boolean(res.updated) };
    }

    case 'start_combat': {
      if (db.getCombat(campaignId)?.active) {
        return {
          output: 'Já existe um combate ativo nesta campanha.',
          stateChanged: false,
          failed: true,
        };
      }
      if (world.partyDown(campaignId)) {
        return { output: 'Operação rejeitada: o grupo inteiro está caído. Conte o que vem depois, sem abrir outra luta.', stateChanged: false, failed: true };
      }
      const enemies = Array.isArray(args.enemies) && args.enemies.length > 0
        ? (args.enemies as EnemySetup[]).map(
            (e) => ({ ...e, name: String(e?.name || 'Inimigo') })
          )
        : [{ name: 'Inimigo', hp: 12, defense: 12 }];
      const res = world.startCombat({
        campaignId,
        mapTitle: String(args.mapTitle || 'Arena de Combate'),
        scenery: typeof args.scenery === 'string' ? args.scenery : undefined,
        enemies,
      });
      const orderText = res.combat.initiativeOrder.map((e) => `${e.name} (${e.initiative})`).join(', ');
      return { output: `Combate iniciado! Ordem de iniciativa: ${orderText}`, stateChanged: true };
    }

    case 'update_tactical_map': {
      if (args.tokenName) {
        const updated = world.updateTacticalMapToken(campaignId, String(args.tokenName), {
          x: typeof args.x === 'number' ? args.x : undefined,
          y: typeof args.y === 'number' ? args.y : undefined,
          hpDelta: typeof args.hpDelta === 'number' ? args.hpDelta : undefined,
        });
        if (!updated) {
          return { output: `Operação rejeitada: "${String(args.tokenName)}" não está no mapa tático.`, stateChanged: false, failed: true };
        }
      }
      if (args.advanceTurn) {
        const next = world.nextCombatTurn(campaignId);
        const current = next?.initiativeOrder[next.currentTurnIndex];
        return {
          output: next && !next.active ? 'Combate encerrado: nenhum inimigo de pé.' : current ? `Turno avançado para: ${current.name} (Rodada ${next?.round}).` : 'Turno atualizado.',
          stateChanged: true,
        };
      }
      return { output: 'Mapa tático atualizado.', stateChanged: true };
    }

    case 'end_combat': {
      world.endCombat(campaignId);
      return { output: `Combate encerrado. ${args.summary || ''}`, stateChanged: true };
    }

    case 'upsert_npc': {
      const name = String(args.name || '').trim();
      if (!name) return { output: 'Operação rejeitada: o NPC precisa de um nome.', stateChanged: false, failed: true };
      if (db.listCharacters(campaignId).some((c) => normalizeText(c.name) === normalizeText(name))) {
        return { output: `Operação rejeitada: ${name} é personagem de jogador. Use update_character.`, stateChanged: false, failed: true };
      }
      const npc = world.upsertNPC({
        campaignId,
        name,
        role: String(args.role || ''),
        publicSummary: String(args.publicSummary || ''),
        knows: Array.isArray(args.knows) ? args.knows.map(String) : undefined,
        wants: Array.isArray(args.wants) ? args.wants.map(String) : undefined,
        hiddenAgenda: args.hiddenAgenda ? String(args.hiddenAgenda) : undefined,
        relationshipDelta: typeof args.relationshipDelta === 'number' ? args.relationshipDelta : undefined,
        location: args.location ? String(args.location) : undefined,
        status: NPC_STATUS.find((s) => s === args.status),
      });
      return { output: `NPC ${npc.name} salvo na memória estruturada.`, stateChanged: true };
    }

    case 'update_world_map': {
      const map = world.updateWorldMap({
        campaignId,
        title: args.title ? String(args.title) : undefined,
        addOrUpdateNodes: Array.isArray(args.addOrUpdateNodes)
          ? (args.addOrUpdateNodes as MapNode[])
          : undefined,
        addRoutes: Array.isArray(args.addRoutes) ? (args.addRoutes as MapRoute[]) : undefined,
        partyNodeId: args.partyNodeId ? String(args.partyNodeId) : undefined,
      });
      return { output: `Mapa da campanha atualizado (${map.nodes.length} locais).`, stateChanged: true };
    }

    case 'update_narrative_plan': {
      const plan = world.updateNarrativePlan(campaignId, {
        ...readPlan(args),
        resolvedThreats: Array.isArray(args.resolvedThreats) ? args.resolvedThreats.map(String) : undefined,
      });
      return {
        output: `Plano secreto atualizado (local: ${plan.sceneLocation}, ameaças: ${plan.hiddenThreats.length}).`,
        stateChanged: true,
      };
    }

    case 'send_whisper': {
      const targetName = String(args.targetCharacterName || '');
      const target = world.findCharacter(campaignId, targetName);
      if (!target) {
        return { output: unknownCharacter(db, campaignId, targetName), stateChanged: false, failed: true };
      }
      db.addEvent({
        campaignId,
        type: 'whisper',
        visibility: 'private',
        targetPlayerId: target.playerId,
        actorName: 'Mestre (Sussurro)',
        content: String(args.message || ''),
      });
      return { output: `Sussurro privado enviado para ${target.name}.`, stateChanged: true };
    }

    case 'update_scene': {
      db.updateCampaignMeta(campaignId, {
        currentScene: args.currentScene ? String(args.currentScene) : undefined,
        atmosphere: args.atmosphere ? String(args.atmosphere) : undefined,
        // Com missões abertas, os objetivos visíveis são os títulos delas.
        objectives:
          Array.isArray(args.objectives) && db.getQuests(campaignId).length === 0 ? args.objectives.map(String) : undefined,
        tensionLevel: typeof args.tensionLevel === 'number' ? Math.max(1, Math.min(5, Math.round(args.tensionLevel))) : undefined,
        suggestedActions: Array.isArray(args.suggestedActions)
          ? args.suggestedActions.map(String).slice(0, 3)
          : undefined,
      });

      return { output: 'Cena atualizada.', stateChanged: true };
    }

    case 'update_quest': {
      const action = args.action === 'complete' || args.action === 'fail' ? args.action : 'start';
      const res = changeQuest(db, world, campaignId, {
        action,
        title: String(args.title || ''),
        description: args.description ? String(args.description) : undefined,
        reward: rewardFromArgs(args),
      });
      return { output: res.summary, stateChanged: res.ok, failed: !res.ok };
    }

    case 'log_journal': {
      db.addEvent({
        campaignId,
        type: 'journal',
        visibility: 'public',
        actorName: 'Diário da Campanha',
        content: String(args.entry || ''),
      });
      return { output: 'Marco registrado no Diário da Campanha.', stateChanged: true };
    }

    case 'advance_campaign_phase': {
      const phase = args.phase as CampaignPhase;
      // O Mestre só leva a mesa adiante até o jogo começar. Pausar e encerrar são decisões da mesa.
      const order: CampaignPhase[] = ['session_zero', 'char_creation', 'active'];
      const now = order.indexOf(db.getCampaignById(campaignId)!.phase);
      if (now < 0 || order.indexOf(phase) <= now) return { output: 'A campanha não muda para essa fase agora. Siga a cena.', stateChanged: false };
      world.advancePhase(campaignId, phase);
      return { output: `Fase da campanha alterada para: ${phase}.`, stateChanged: true };
    }

    default:
      return { output: `Ferramenta desconhecida: ${toolName}`, stateChanged: false };
  }
}
