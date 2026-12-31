import type { GameEvent, NPCEntity } from '@rpg/shared';
import type { CampaignMemoryRecord, GameDatabase } from '../db/database.js';

const PT_STOPWORDS = new Set([
  'que', 'para', 'com', 'uma', 'uns', 'umas', 'por', 'dos', 'das', 'nos', 'nas',
  'como', 'mais', 'mas', 'foi', 'sao', 'ser', 'tem', 'ter', 'nao', 'sim', 'seu',
  'sua', 'seus', 'suas', 'meu', 'minha', 'este', 'esta', 'isso', 'isto', 'aqui',
  'ali', 'onde', 'quando', 'quem', 'qual', 'quais', 'muito', 'muita', 'sobre',
  'entre', 'ate', 'apos', 'antes', 'depois', 'entao', 'agora', 'hoje', 'ontem',
  'mestre', 'lembra', 'exatamente', 'algo', 'algum', 'alguma', 'fazer', 'estou',
  'esta', 'estao', 'voce', 'voces', 'eles', 'elas', 'dela', 'dele',
]);

/**
 * Constrói query FTS5 segura a partir de texto livre, preservando códigos com hífen
 * (ex: "VII-IX-II") e removendo stopwords comuns.
 */
export function buildFtsQuery(rawText: string): string {
  const clean = (rawText || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const tokens = new Set<string>();

  // Códigos com hífen (ex: vii-ix-ii)
  for (const m of clean.matchAll(/\b[a-z0-9]+(?:-[a-z0-9]+)+\b/g)) {
    tokens.add(`"${m[0].replace(/"/g, '')}"`);
    for (const part of m[0].split('-')) {
      if (part.length >= 2) tokens.add(part);
    }
  }

  for (const word of clean.split(/[^a-z0-9]+/)) {
    if (word.length < 3) continue;
    if (PT_STOPWORDS.has(word)) continue;
    tokens.add(word);
  }

  return Array.from(tokens).slice(0, 12).join(' OR ');
}

export interface MemoryAudience {
  mode: 'public' | 'private' | 'gm_only';
  targetPlayerId?: string;
  targetCharacterName?: string;
}

export interface RetrievedCampaignMemory {
  ftsQuery: string;
  memories: CampaignMemoryRecord[];
  historicalEvents: GameEvent[];
  expandedNpcs: NPCEntity[];
}

function isMemoryAllowedForAudience(m: CampaignMemoryRecord, audience?: MemoryAudience): boolean {
  if (!audience || audience.mode === 'gm_only') return true;
  if (audience.mode === 'public') return m.visibility === 'public';
  if (m.visibility === 'public') return true;
  if (m.visibility !== 'private') return false;
  const known = m.knownBy || [];
  return Boolean(
    (audience.targetPlayerId && known.includes(audience.targetPlayerId)) ||
      (audience.targetCharacterName &&
        known.some((k) => k.toLowerCase() === audience.targetCharacterName!.toLowerCase()))
  );
}

function isEventAllowedForAudience(ev: GameEvent, audience?: MemoryAudience): boolean {
  if (!audience || audience.mode === 'gm_only') return true;
  if (audience.mode === 'public') return ev.visibility === 'public';
  if (ev.visibility === 'public') return true;
  return ev.visibility === 'private' && Boolean(audience.targetPlayerId && ev.targetPlayerId === audience.targetPlayerId);
}

/**
 * Recupera memórias estruturadas e eventos históricos por FTS5 + expansão de 1 salto (1-hop)
 * para NPCs/entidades mencionadas nos resultados encontrados, respeitando a audiência autorizada.
 */
export function retrieveCampaignMemory(
  db: GameDatabase,
  campaignId: string,
  queryText: string,
  recentEventIds: Set<string>,
  maxItems = 8,
  audience?: MemoryAudience
): RetrievedCampaignMemory {
  const ftsQuery = buildFtsQuery(queryText);
  const allNpcs = db.listNPCs(campaignId);

  const ftsMemories = ftsQuery
    ? db
        .searchCampaignMemoriesFts(campaignId, ftsQuery, maxItems * 2)
        .filter((m) => isMemoryAllowedForAudience(m, audience))
        .slice(0, maxItems)
    : [];
  const ftsEvents = ftsQuery
    ? db
        .searchEventsFts(campaignId, ftsQuery, maxItems * 2)
        .filter((e) => !recentEventIds.has(e.id) && isEventAllowedForAudience(e, audience))
        .slice(0, maxItems)
    : [];

  // 1-hop expansion: se um evento/memória recuperado cita um NPC pelo nome,
  // traz esse NPC e suas memórias ativas mesmo que o jogador não tenha citado o nome dele.
  const retrievedHaystack = [
    queryText,
    ...ftsMemories.map((m) => `${m.subject} ${m.content}`),
    ...ftsEvents.map((e) => `${e.actorName ?? ''} ${e.content}`),
  ]
    .join(' ')
    .toLowerCase();

  const expandedNpcs: NPCEntity[] = [];
  const memoryById = new Map<string, CampaignMemoryRecord>();
  for (const m of ftsMemories) {
    memoryById.set(m.id, m);
  }

  for (const npc of allNpcs) {
    const firstName = npc.name.split(' ')[0].toLowerCase();
    const lastWord = npc.name.split(' ').slice(-1)[0].toLowerCase();
    const matchesNpc =
      retrievedHaystack.includes(npc.name.toLowerCase()) ||
      (lastWord.length >= 4 && retrievedHaystack.includes(lastWord)) ||
      (firstName.length >= 4 && retrievedHaystack.includes(firstName));

    if (matchesNpc) {
      expandedNpcs.push(npc);
      for (const m of db.listCampaignMemories(campaignId, { subject: npc.name, limit: 4 })) {
        if (!memoryById.has(m.id) && isMemoryAllowedForAudience(m, audience)) {
          memoryById.set(m.id, m);
        }
      }
    }
  }

  return {
    ftsQuery,
    memories: Array.from(memoryById.values()).slice(0, maxItems),
    historicalEvents: ftsEvents,
    expandedNpcs,
  };
}
