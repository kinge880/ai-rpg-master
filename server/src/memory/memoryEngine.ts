import type { Meant } from './meaning.js';
import type { GameEvent, NPCEntity } from '@rpg/shared';
import { relatedTerms as relatedWords } from '../ai/lexicon.js';
import type { CampaignMemoryRecord, FtsVisibilityFilter, GameDatabase } from '../db/database.js';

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
  /** Os que respondem ao que os jogadores disseram, do mais próximo ao mais distante. */
  askedEvents: GameEvent[];
  /** Os que se destacam pelo sentido, mesmo sem palavra em comum com a fala. */
  meantEvents: GameEvent[];
  expandedNpcs: NPCEntity[];
}

function isMemoryAllowedForAudience(m: CampaignMemoryRecord, audience?: MemoryAudience): boolean {
  if (!audience || audience.mode === 'gm_only') return true;
  if (m.visibility === 'public' || m.visibility === 'party') return true;
  if (audience.mode === 'public') return false;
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
  const vis = ev.visibility as string;
  if (vis === 'public' || vis === 'party') return true;
  if (audience.mode === 'public') return false;
  return vis === 'private' && Boolean(audience.targetPlayerId && ev.targetPlayerId === audience.targetPlayerId);
}

function buildFtsVisibilityFilter(audience?: MemoryAudience): FtsVisibilityFilter | undefined {
  if (!audience || audience.mode === 'gm_only') return undefined;
  if (audience.mode === 'public') {
    return { allowedVisibilities: ['public', 'party'] };
  }
  return {
    allowedVisibilities: ['public', 'party', 'private'],
    targetPlayerId: audience.targetPlayerId,
    knownByToken: audience.targetCharacterName,
  };
}

/** Junta listas ordenadas: o que aparece bem colocado em mais de uma sobe. */
function fuse<T extends { id: string }>(lists: T[][]): T[] {
  const seen = new Map<string, { item: T; score: number }>();
  for (const list of lists) {
    list.forEach((item, rank) => {
      const was = seen.get(item.id);
      seen.set(item.id, { item, score: (was?.score ?? 0) + 1 / (10 + rank) });
    });
  }
  return [...seen.values()].sort((a, b) => b.score - a.score).map((x) => x.item);
}

/**
 * Recupera memórias estruturadas e eventos históricos por FTS5 (com filtro de visibilidade
 * aplicado no SQL antes do LIMIT) + expansão relacional 1-hop generalizada (NPCs, itens,
 * locais, facções, missões e personagens).
 */
export function retrieveCampaignMemory(
  db: GameDatabase,
  campaignId: string,
  queryText: string,
  recentEventIds: Set<string>,
  maxItems = 8,
  audience?: MemoryAudience,
  /** O que cada jogador acabou de dizer. Vem antes da cena: misturadas, as palavras da pergunta se perdem entre as dela. */
  spoken: string[] = [],
  /** O que a busca por sentido achou para cada fala, quando está instalada. */
  meant: Map<string, Meant[]> = new Map()
): RetrievedCampaignMemory {
  const ftsQuery = buildFtsQuery(queryText);
  const allNpcs = db.listNPCs(campaignId);
  const visFilter = buildFtsVisibilityFilter(audience);

  // Duas buscas: as palavras exatas e, para quem perguntou com outras palavras, as raízes e os termos parecidos.
  // A audiência e o que já está no contexto são filtrados na consulta, antes do limite.
  const wideQuery = relatedWords(queryText).join(' OR ');
  const recent = [...recentEventIds];
  const memoriesAbout = (exact: string, wide: string) => fuse([exact, wide].filter(Boolean).map((q) => db.searchCampaignMemoriesFts(campaignId, q, maxItems * 2, visFilter)));
  const eventsAbout = (exact: string, wide: string) =>
    fuse([
      ...[exact, wide].filter(Boolean).map((q) => db.searchEventsFts(campaignId, q, maxItems * 2, visFilter, recent)),
      ...(wide ? [db.searchEventsFts(campaignId, wide, maxItems * 2, visFilter, recent, 'event_terms_fts')] : []),
    ]);
  // Quem não pode saber sai antes do limite, como na busca por palavras.
  const byMeaning = new Map([...meant].map(([s, list]) => [s, db.getEventsByIds(campaignId, list.slice(0, 200).map((m) => m.id)).filter((e) => !recentEventIds.has(e.id) && isEventAllowedForAudience(e, audience)).slice(0, maxItems * 2)]));
  const sure = new Set([...meant.values()].flat().filter((m) => m.sure).map((m) => m.id));
  const asked = spoken.map((s) => [buildFtsQuery(s), relatedWords(s).join(' OR '), byMeaning.get(s) ?? []] as const).filter(([q, w, m]) => q || w || m.length);
  /** Três de cada quatro vagas são do que os jogadores disseram, divididas entre eles; o resto é da cena. */
  const share = <T extends { id: string }>(about: (exact: string, wide: string, near?: GameEvent[]) => T[]): { all: T[]; mine: T[] } => {
    const lists = asked.map(([q, w, near]) => about(q, w, [...near]));
    const turns = Array.from({ length: maxItems * 2 }, (_, i) => lists.flatMap((l) => l[i] ?? [])).flat();
    const unique = (list: T[]) => [...new Map(list.map((x) => [x.id, x])).values()];
    const mine = unique(turns).slice(0, Math.ceil(maxItems * 0.75));
    return { mine, all: unique([...mine, ...about(ftsQuery, wideQuery)]).slice(0, maxItems) };
  };
  const ftsMemories = share(memoriesAbout).all.filter((m) => isMemoryAllowedForAudience(m, audience));
  const found = share((q, w, near = []) => (near.length ? fuse([eventsAbout(q, w), near as Array<GameEvent & { score: number }>]) : eventsAbout(q, w)));
  const ftsEvents = found.all.filter((e) => isEventAllowedForAudience(e, audience));

  // 1-hop expansion: NPCs e entidades relacionadas (sujeito/objeto de memórias, locais, itens, facções)
  const retrievedHaystack = [
    queryText,
    ...ftsMemories.map((m) => `${m.subject} ${m.object} ${m.content}`),
    ...ftsEvents.map((e) => `${e.actorName ?? ''} ${e.content}`),
  ]
    .join(' ')
    .toLowerCase();

  const expandedNpcs: NPCEntity[] = [];
  const memoryById = new Map<string, CampaignMemoryRecord>();
  for (const m of ftsMemories) {
    memoryById.set(m.id, m);
  }

  const GENERIC_STATE_OBJECTS = new Set(['alive', 'dead', 'missing', 'unknown', 'true', 'false']);
  const relatedTerms = new Set<string>();
  for (const m of ftsMemories) {
    if (m.subject.length >= 3) relatedTerms.add(m.subject);
    if (m.predicate !== 'status' && m.object.length >= 3 && !GENERIC_STATE_OBJECTS.has(m.object.toLowerCase())) {
      relatedTerms.add(m.object);
    }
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
      relatedTerms.add(npc.name);
      for (const m of db.listCampaignMemories(campaignId, { subject: npc.name, limit: 4, filter: visFilter })) {
        if (!memoryById.has(m.id) && isMemoryAllowedForAudience(m, audience)) {
          memoryById.set(m.id, m);
          if (m.predicate !== 'status' && m.object.length >= 3 && !GENERIC_STATE_OBJECTS.has(m.object.toLowerCase())) {
            relatedTerms.add(m.object);
          }
        }
      }
    }
  }

  // Expansão relacional generalizada (item -> localização -> facção -> missão, preservando valid_to)
  if (relatedTerms.size > 0) {
    const relatedMemories = db.listCampaignMemoriesBySubjects(
      campaignId,
      Array.from(relatedTerms),
      maxItems * 2,
      true,
      visFilter
    );
    for (const m of relatedMemories) {
      if (!memoryById.has(m.id) && isMemoryAllowedForAudience(m, audience)) {
        memoryById.set(m.id, m);
      }
    }
  }

  return {
    ftsQuery,
    memories: Array.from(memoryById.values()).slice(0, maxItems + 4),
    historicalEvents: ftsEvents,
    askedEvents: found.mine.filter((e) => isEventAllowedForAudience(e, audience)),
    meantEvents: [...new Map([...byMeaning.values()].flat().filter((e) => sure.has(e.id)).map((e) => [e.id, e])).values()],
    expandedNpcs,
  };
}
