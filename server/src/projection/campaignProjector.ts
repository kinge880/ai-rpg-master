import type { StoryRoles } from '@rpg/shared';
import type {
  CampaignSummaryInfo,
  Character,
  CombatInitiativeEntry,
  CombatState,
  DiceRollRequest,
  DieType,
  EnemyHealthStatus,
  GameEvent,
  MapNode,
  MapRoute,
  NPCEntity,
  Player,
  PublicNPC,
  TacticalMapState,
  Scenery,
  TacticalTileType,
  TacticalTokenView,
  WorldMapState,
} from '@rpg/shared';
import { attitudeFromRelationship } from '../engine/rules.js';
import {
  assertTrustedAccessContext,
  type AuthenticatedAccessContext,
  CAMPAIGN_CAPABILITIES,
  hasCampaignCapability,
} from '../auth/accessContext.js';
import type { EvaluationResult } from '../ai/responseEvaluator.js';

export interface PublicPlayerDTO {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
  readonly ready: boolean;
}

export interface PublicCharacterDTO {
  readonly id: string;
  readonly playerId: string;
  readonly name: string;
  readonly className: string;
  /** Mesmo valor de className, com o nome que a tela usa. */
  readonly archetype: string;
  readonly avatarColor?: string;
  readonly level: number;
  readonly hpCurrent: number;
  readonly hpMax: number;
  readonly conditions: readonly string[];
  readonly portraitUrl?: string;
}

export interface OwnCharacterAttributesDTO {
  readonly forca: number;
  readonly destreza: number;
  readonly constituicao: number;
  readonly inteligencia: number;
  readonly sabedoria: number;
  readonly carisma: number;
}

export interface InventoryItemDTO {
  readonly id: string;
  readonly name: string;
  readonly quantity: number;
}

export interface OwnCharacterDTO extends PublicCharacterDTO {
  readonly attributes: OwnCharacterAttributesDTO;
  readonly peCurrent: number;
  readonly peMax: number;
  readonly xp: number;
  readonly gold: number;
  readonly inventory: readonly InventoryItemDTO[];
  readonly abilities: readonly string[];
}

export interface AdminCharacterDTO extends PublicCharacterDTO {
  readonly internalNotes?: string;
  readonly attributes?: OwnCharacterAttributesDTO;
  readonly peCurrent?: number;
  readonly peMax?: number;
  readonly xp?: number;
  readonly gold?: number;
  readonly inventory?: readonly InventoryItemDTO[];
  readonly abilities?: readonly string[];
}

export interface PublicEventMetadataDTO {
  readonly total?: number;
  readonly natural?: number;
  readonly dc?: number;
  readonly die?: string;
  readonly degree?: string;
  readonly reason?: string;
  readonly audioUrl?: string;
  readonly card?: string;
  readonly detail?: string;
  readonly reward?: string;
  /** Modo história: no que deu cada tentativa da cena. */
  readonly outcomes?: ReadonlyArray<{ readonly who: string; readonly result: string; readonly price?: string }>;
}

export interface PublicEventDTO {
  readonly id: string;
  readonly type: string;
  readonly actorName?: string;
  readonly content: string;
  readonly createdAt: string;
  readonly metadata?: PublicEventMetadataDTO;
}

export interface PlayerEventDTO extends PublicEventDTO {
  readonly visibility: 'public' | 'party' | 'private';
  readonly targetPlayerId?: string;
}

export interface AdminEventMetadataDTO extends PublicEventMetadataDTO {
  readonly rollTotal?: number;
  readonly dc?: number;
  readonly attribute?: string;
  readonly operationSource?: string;
  readonly generation?: number;
}

export interface AdminEventDTO extends PublicEventDTO {
  readonly visibility: 'public' | 'party' | 'private' | 'gm_only';
  readonly targetPlayerId?: string;
  readonly metadata?: AdminEventMetadataDTO;
}

export interface PublicDiceRequestDTO {
  readonly id: string;
  readonly targetCharacterName: string;
  readonly attribute: string;
  readonly reason: string;
  readonly resolved: boolean;
}

export interface PlayerDiceRequestDTO extends PublicDiceRequestDTO {
  readonly targetPlayerId: string;
  readonly dc?: number;
  readonly die: DieType;
  readonly skill?: string;
  readonly advantage: boolean;
  readonly disadvantage: boolean;
  readonly isPrivate: boolean;
  readonly attack?: { readonly targetName: string; readonly bonus: number };
}

export interface PublicCombatDTO {
  readonly active: boolean;
  readonly round: number;
  readonly currentTurnName?: string;
  readonly currentTurnIndex: number;
  readonly initiativeOrder: readonly CombatInitiativeEntry[];
  readonly playerParticipants: readonly { id: string; name: string; hpCurrent: number; hpMax: number }[];
  readonly enemyParticipants: readonly { id: string; name: string; status: EnemyHealthStatus }[];
  readonly moved: Readonly<Record<string, number>>;
}

export interface AdminCombatDTO extends PublicCombatDTO {
  readonly enemyNumericStats: readonly { id: string; name: string; hpCurrent: number; hpMax: number }[];
}

export interface PublicTacticalMapDTO {
  readonly name: string;
  readonly gridWidth: number;
  readonly gridHeight: number;
  readonly visibleTokens: readonly {
    id: string;
    label: string;
    x: number;
    y: number;
    kind: 'player' | 'enemy' | 'object';
  }[];
  readonly title: string;
  readonly scenery?: Scenery;
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly (readonly TacticalTileType[])[];
  readonly tokens: readonly TacticalTokenView[];
}

export interface CampaignSummaryDTO {
  readonly id: string;
  readonly roomCode: string;
  readonly title: string;
  readonly theme: string;
  readonly phase: string;
  readonly currentScene: string;
  readonly atmosphere: string;
  readonly tensionLevel: number;
  readonly publicBriefing?: string;
  readonly contentLimits?: string;
  readonly playMode: 'rpg' | 'story';
  readonly visualStyle?: string;
  readonly roles?: StoryRoles;
  readonly objectives: readonly string[];
  readonly suggestedActions: readonly string[];
  readonly sceneImageUrl?: string;
  readonly createdAt: string;
}

export interface AdminNarrativePlanDTO {
  readonly currentArc: string;
  readonly activeThreats: readonly string[];
  readonly pendingConsequences: readonly string[];
}

export interface AdminConsistencyReportDTO {
  readonly passed: boolean;
  readonly score: number;
  readonly flags: readonly string[];
}

export interface ProjectedWorldMapDTO {
  readonly title: string;
  readonly partyNodeId: string;
  readonly currentLocation: string;
  readonly discoveredLocations: readonly string[];
  readonly nodes: readonly MapNode[];
  readonly routes: readonly MapRoute[];
}

export interface PublicCampaignView {
  readonly viewKind: 'public';
  readonly campaign: CampaignSummaryDTO;
  readonly players: PublicPlayerDTO[];
  readonly characters: PublicCharacterDTO[];
  readonly publicNpcs: PublicNPC[];
  readonly worldMap: ProjectedWorldMapDTO;
  readonly tacticalMap?: PublicTacticalMapDTO;
  readonly combat?: PublicCombatDTO;
  readonly pendingDiceRequests: PublicDiceRequestDTO[];
  readonly events: PublicEventDTO[];
  readonly journal: PublicEventDTO[];
}

export interface PlayerCampaignView
  extends Omit<PublicCampaignView, 'viewKind' | 'pendingDiceRequests' | 'events' | 'journal'> {
  readonly viewKind: 'player';
  readonly viewerPlayerId: string;
  readonly controlledCharacterIds: readonly string[];
  readonly ownCharacters: OwnCharacterDTO[];
  readonly pendingDiceRequests: Array<PublicDiceRequestDTO | PlayerDiceRequestDTO>;
  readonly events: PlayerEventDTO[];
  readonly journal: PlayerEventDTO[];
}

export interface AdminCampaignView
  extends Omit<PublicCampaignView, 'viewKind' | 'characters' | 'combat' | 'pendingDiceRequests' | 'events' | 'journal'> {
  readonly viewKind: 'admin';
  readonly characters: AdminCharacterDTO[];
  readonly combat?: PublicCombatDTO | AdminCombatDTO;
  readonly pendingDiceRequests: Array<PublicDiceRequestDTO | PlayerDiceRequestDTO>;
  readonly secrets?: { readonly worldBible: string; readonly narrativePlan: AdminNarrativePlanDTO };
  readonly events: AdminEventDTO[];
  readonly journal: AdminEventDTO[];
  readonly consistencyReport?: AdminConsistencyReportDTO;
}

export interface ProjectorDataSource {
  getCampaignById(campaignId: string): CampaignSummaryInfo | undefined;
  listPlayers(campaignId: string): Player[];
  listCharacters(campaignId: string): Character[];
  listNPCs?(campaignId: string): NPCEntity[];
  getWorldMap(campaignId: string): WorldMapState;
  getTacticalMap(campaignId: string): TacticalMapState | undefined;
  getCombat(campaignId: string): CombatState | undefined;
  listPendingDiceRequests(campaignId: string): DiceRollRequest[];
  listEvents(campaignId: string, limit?: number): GameEvent[];
  getCampaignSecrets(campaignId: string): { worldBible: string; narrativePlan: unknown };
  getLastConsistencyReport?(campaignId: string): EvaluationResult | undefined;
}

function classifyEnemyHealth(hpCurrent: number, hpMax: number): EnemyHealthStatus {
  if (hpCurrent <= 0) return 'down';
  const ratio = hpMax > 0 ? hpCurrent / hpMax : 0;
  if (ratio > 0.65) return 'healthy';
  if (ratio > 0.25) return 'wounded';
  return 'critical';
}

function toRolesDTO(roles: StoryRoles): StoryRoles {
  return Object.fromEntries(
    Object.entries(roles).map(([id, r]) => [id, { name: String(r.name), tagline: String(r.tagline), abilities: r.abilities.map(String), items: r.items.map(String) }])
  );
}

function toCampaignSummaryDTO(c: CampaignSummaryInfo): CampaignSummaryDTO {
  return {
    id: String(c.id),
    roomCode: String(c.roomCode),
    title: String(c.title),
    theme: String(c.theme),
    phase: String(c.phase),
    currentScene: String(c.currentScene),
    atmosphere: String(c.atmosphere),
    tensionLevel: Number(c.tensionLevel ?? 1),
    ...(c.publicBriefing !== undefined ? { publicBriefing: String(c.publicBriefing) } : {}),
    ...(c.contentLimits !== undefined ? { contentLimits: String(c.contentLimits) } : {}),
    playMode: c.playMode ?? 'rpg',
    ...(c.visualStyle ? { visualStyle: String(c.visualStyle) } : {}),
    ...(c.roles ? { roles: toRolesDTO(c.roles) } : {}),
    objectives: Array.isArray(c.objectives) ? c.objectives.map(String) : [],
    suggestedActions: Array.isArray(c.suggestedActions) ? c.suggestedActions.map(String) : [],
    ...(c.sceneImageUrl ? { sceneImageUrl: String(c.sceneImageUrl) } : {}),
    createdAt: String(c.createdAt),
  };
}

function toPublicPlayerDTO(p: Player): PublicPlayerDTO {
  return {
    id: String(p.id),
    name: String(p.name),
    online: Boolean(p.online),
    ready: Boolean(p.ready),
  };
}

function toPublicCharacterDTO(ch: Character): PublicCharacterDTO {
  return {
    id: String(ch.id),
    playerId: String(ch.playerId),
    name: String(ch.name),
    className: String(ch.archetype ?? ''),
    archetype: String(ch.archetype ?? ''),
    ...(ch.avatarColor ? { avatarColor: String(ch.avatarColor) } : {}),
    level: Number(ch.level ?? 1),
    hpCurrent: Number(ch.hpCurrent ?? 0),
    hpMax: Number(ch.hpMax ?? 0),
    conditions: Array.isArray(ch.conditions) ? ch.conditions.map(String) : [],
    ...(ch.portraitUrl ? { portraitUrl: String(ch.portraitUrl) } : {}),
  };
}

function toOwnAttributesDTO(attrs: Character['attributes']): OwnCharacterAttributesDTO {
  return {
    forca: Number(attrs?.FOR ?? 0),
    destreza: Number(attrs?.DES ?? 0),
    constituicao: Number(attrs?.CON ?? 0),
    inteligencia: Number(attrs?.INT ?? 0),
    sabedoria: Number(attrs?.SAB ?? 0),
    carisma: Number(attrs?.CAR ?? 0),
  };
}

function toOwnCharacterDTO(ch: Character): OwnCharacterDTO {
  return {
    ...toPublicCharacterDTO(ch),
    attributes: toOwnAttributesDTO(ch.attributes),
    peCurrent: Number(ch.peCurrent ?? 0),
    peMax: Number(ch.peMax ?? 0),
    xp: Number(ch.xp ?? 0),
    gold: Number(ch.gold ?? 0),
    inventory: Array.isArray(ch.inventory)
      ? ch.inventory.map((item) => ({
          id: String(item.id),
          name: String(item.name),
          quantity: Number(item.quantity ?? 1),
        }))
      : [],
    abilities: Array.isArray(ch.abilities) ? ch.abilities.map((a) => String(a.name)) : [],
  };
}

function toAdminCharacterDTO(
  ch: Character,
  canReadSheets: boolean,
  canReadInternalNotes: boolean
): AdminCharacterDTO {
  const base = toPublicCharacterDTO(ch);
  const internalNotes =
    canReadInternalNotes && typeof (ch as unknown as { internalNotes?: unknown }).internalNotes === 'string'
      ? String((ch as unknown as { internalNotes: string }).internalNotes)
      : undefined;

  if (!canReadSheets) {
    return {
      ...base,
      ...(internalNotes !== undefined ? { internalNotes } : {}),
    };
  }
  const own = toOwnCharacterDTO(ch);
  return {
    ...own,
    ...(internalNotes !== undefined ? { internalNotes } : {}),
  };
}

/** Lista fechada do que a tela precisa de cada evento: o resultado de um teste e a voz da narração. */
function toPublicEventMetadataDTO(e: GameEvent): PublicEventMetadataDTO | undefined {
  const raw = e.metadata;
  if (!raw) return undefined;
  const out: Record<string, unknown> = {};
  if (Array.isArray(raw.outcomes)) {
    out.outcomes = (raw.outcomes as Array<Record<string, unknown>>).map((o) => ({ who: String(o.who), result: String(o.result), ...(o.price ? { price: String(o.price) } : {}) }));
  }
  if (e.type === 'roll_result') {
    for (const key of ['total', 'natural', 'dc'] as const) if (typeof raw[key] === 'number') out[key] = raw[key];
    for (const key of ['die', 'degree', 'reason'] as const) if (typeof raw[key] === 'string') out[key] = raw[key];
  }
  for (const key of ['audioUrl', 'card', 'detail', 'reward'] as const) if (typeof raw[key] === 'string') out[key] = raw[key];
  return Object.keys(out).length > 0 ? out : undefined;
}

function toPublicEventDTO(e: GameEvent): PublicEventDTO {
  const publicMetadata = toPublicEventMetadataDTO(e);
  return {
    id: String(e.id),
    type: String(e.type),
    ...(e.actorName ? { actorName: String(e.actorName) } : {}),
    content: String(e.content),
    createdAt: String(e.createdAt),
    ...(publicMetadata ? { metadata: publicMetadata } : {}),
  };
}

function toAdminEventMetadataDTO(raw: Record<string, unknown> | undefined): AdminEventMetadataDTO | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: {
    rollTotal?: number;
    dc?: number;
    attribute?: string;
    operationSource?: string;
    generation?: number;
  } = {};
  if (typeof raw.rollTotal === 'number') out.rollTotal = raw.rollTotal;
  if (typeof raw.dc === 'number') out.dc = raw.dc;
  if (typeof raw.attribute === 'string') out.attribute = raw.attribute;
  if (typeof raw.operationSource === 'string') out.operationSource = raw.operationSource;
  if (typeof raw.generation === 'number') out.generation = raw.generation;
  return Object.keys(out).length > 0 ? out : undefined;
}

function toPublicDiceRequestDTO(d: DiceRollRequest): PublicDiceRequestDTO {
  return {
    id: String(d.id),
    targetCharacterName: String(d.targetCharacterName),
    attribute: String(d.attribute ?? d.skill ?? ''),
    reason: String(d.reason),
    resolved: Boolean(d.resolved),
  };
}

function toPlayerDiceRequestDTO(d: DiceRollRequest): PlayerDiceRequestDTO {
  return {
    ...toPublicDiceRequestDTO(d),
    targetPlayerId: String(d.targetPlayerId),
    ...(typeof d.dc === 'number' && !d.attack ? { dc: d.dc } : {}),
    ...(d.attack ? { attack: { targetName: String(d.attack.targetName), bonus: Number(d.attack.bonus) } } : {}),
    die: d.die,
    ...(d.skill ? { skill: String(d.skill) } : {}),
    advantage: Boolean(d.advantage),
    disadvantage: Boolean(d.disadvantage),
    isPrivate: Boolean(d.isPrivate),
  };
}

function toPublicCombatDTO(
  combat: CombatState | undefined,
  characters: Character[],
  tacticalMap: TacticalMapState | undefined
): PublicCombatDTO | undefined {
  if (!combat) return undefined;
  const charById = new Map(characters.map((c) => [c.id, c]));
  const tokenById = new Map((tacticalMap?.tokens ?? []).map((t) => [t.id, t]));
  const current = combat.initiativeOrder[combat.currentTurnIndex];

  const playerParticipants: Array<{ id: string; name: string; hpCurrent: number; hpMax: number }> = [];
  const enemyParticipants: Array<{ id: string; name: string; status: EnemyHealthStatus }> = [];

  for (const entry of combat.initiativeOrder) {
    if (entry.kind === 'player') {
      const ch = entry.characterId ? charById.get(entry.characterId) : undefined;
      playerParticipants.push({
        id: String(entry.tokenId),
        name: String(entry.name),
        hpCurrent: Number(ch?.hpCurrent ?? 0),
        hpMax: Number(ch?.hpMax ?? 0),
      });
    } else if (entry.kind === 'enemy') {
      const tok = tokenById.get(entry.tokenId);
      enemyParticipants.push({
        id: String(entry.tokenId),
        name: String(entry.name),
        status: classifyEnemyHealth(Number(tok?.hpCurrent ?? 1), Number(tok?.hpMax ?? 1)),
      });
    }
  }

  return {
    active: Boolean(combat.active),
    round: Number(combat.round ?? 1),
    ...(current?.name ? { currentTurnName: String(current.name) } : {}),
    currentTurnIndex: Number(combat.currentTurnIndex ?? 0),
    initiativeOrder: combat.initiativeOrder.map((e) => ({
      tokenId: String(e.tokenId),
      name: String(e.name),
      kind: e.kind,
      initiative: Number(e.initiative),
      ...(e.playerId ? { playerId: String(e.playerId) } : {}),
    })),
    playerParticipants,
    enemyParticipants,
    moved: Object.fromEntries(Object.entries(combat.moved ?? {}).map(([id, n]) => [id, Number(n)])),
  };
}

function toAdminCombatDTO(
  combat: CombatState | undefined,
  characters: Character[],
  tacticalMap: TacticalMapState | undefined
): AdminCombatDTO | undefined {
  const base = toPublicCombatDTO(combat, characters, tacticalMap);
  if (!base || !combat) return undefined;
  const tokenById = new Map((tacticalMap?.tokens ?? []).map((t) => [t.id, t]));
  const enemyNumericStats = combat.initiativeOrder
    .filter((entry) => entry.kind === 'enemy')
    .map((entry) => {
      const tok = tokenById.get(entry.tokenId);
      return {
        id: String(entry.tokenId),
        name: String(entry.name),
        hpCurrent: Number(tok?.hpCurrent ?? 0),
        hpMax: Number(tok?.hpMax ?? 0),
      };
    });
  return {
    ...base,
    enemyNumericStats,
  };
}

function toPublicNpcDTO(n: NPCEntity): PublicNPC {
  return {
    id: String(n.id),
    name: String(n.name),
    role: String(n.role),
    publicSummary: String(n.publicSummary),
    relationship: Number(n.relationship ?? 0),
    attitude: n.attitude ?? attitudeFromRelationship(Number(n.relationship ?? 0)),
    ...(n.location ? { location: String(n.location) } : {}),
    status: n.status,
    ...(n.portraitUrl ? { portraitUrl: String(n.portraitUrl) } : {}),
  };
}

function toProjectedWorldMapDTO(worldMap: WorldMapState, fallbackScene: string): ProjectedWorldMapDTO {
  const rawNodes = Array.isArray(worldMap.nodes) ? worldMap.nodes : [];
  const rawRoutes = Array.isArray(worldMap.routes) ? worldMap.routes : [];
  const discoveredIds = new Set(rawNodes.filter((n) => n.discovered).map((n) => n.id));
  const discoveredLocations = rawNodes.filter((n) => n.discovered).map((n) => String(n.name));
  const currentLocationNode = rawNodes.find((n) => n.id === worldMap.partyNodeId);
  const currentLocation = String(currentLocationNode?.name ?? worldMap.title ?? fallbackScene);

  const nodes: MapNode[] = rawNodes.map((n) =>
    n.discovered
      ? {
          id: String(n.id),
          name: String(n.name),
          type: n.type,
          x: Number(n.x),
          y: Number(n.y),
          discovered: true,
          description: String(n.description),
        }
      : {
          id: String(n.id),
          name: 'Território Desconhecido',
          type: 'landmark',
          x: Number(n.x),
          y: Number(n.y),
          discovered: false,
          description: 'Área ainda não explorada pelo grupo.',
        }
  );

  const routes: MapRoute[] = rawRoutes
    .filter((r) => discoveredIds.has(r.from) || discoveredIds.has(r.to))
    .map((r) => ({
      from: String(r.from),
      to: String(r.to),
      ...(r.dangerLevel ? { dangerLevel: r.dangerLevel } : {}),
    }));

  return {
    title: String(worldMap.title ?? ''),
    partyNodeId: String(worldMap.partyNodeId ?? ''),
    currentLocation,
    discoveredLocations,
    nodes,
    routes,
  };
}

function toPublicTacticalMapDTO(map: TacticalMapState | undefined, includeHiddenEnemies: boolean): PublicTacticalMapDTO | undefined {
  if (!map) return undefined;
  const shown = (map.tokens ?? []).filter((t) => {
    if (includeHiddenEnemies) return true;
    return !(t as unknown as { hidden?: boolean }).hidden;
  });
  const visibleTokens = shown.map((t) => ({
      id: String(t.id),
      label: String(t.name),
      x: Number(t.x),
      y: Number(t.y),
      kind: (t.kind === 'npc' ? 'object' : t.kind) as 'player' | 'enemy' | 'object',
    }));
  // A vida exata e a defesa dos inimigos ficam com o anfitrião; o jogador recebe só o estado aparente.
  const tokens = shown.map((t): TacticalTokenView => ({
    id: String(t.id),
    name: String(t.name),
    kind: t.kind,
    x: Number(t.x),
    y: Number(t.y),
    color: String(t.color),
    avatarInitials: String(t.avatarInitials),
    status: classifyEnemyHealth(Number(t.hpCurrent), Number(t.hpMax)),
    ...(t.effects?.length ? { affected: t.effects.map((e) => String(e.name)) } : {}),
    ...(t.kind === 'player' || includeHiddenEnemies
      ? { hpCurrent: Number(t.hpCurrent), hpMax: Number(t.hpMax), defense: Number(t.defense) }
      : {}),
  }));

  return {
    name: String(map.title),
    gridWidth: Number(map.width),
    gridHeight: Number(map.height),
    visibleTokens,
    title: String(map.title),
    ...(map.scenery ? { scenery: map.scenery } : {}),
    width: Number(map.width),
    height: Number(map.height),
    tiles: map.tiles,
    tokens,
  };
}

export class CampaignReadModelProjector {
  constructor(private readonly dataSource: ProjectorDataSource) {}

  public async projectView(
    accessContext: AuthenticatedAccessContext
  ): Promise<PublicCampaignView | PlayerCampaignView | AdminCampaignView | undefined> {
    assertTrustedAccessContext(accessContext);
    const campaignId = accessContext.campaignId;
    const campaign = this.dataSource.getCampaignById(campaignId);
    if (!campaign) return undefined;

    const players = this.dataSource.listPlayers(campaignId);
    const characters = this.dataSource.listCharacters(campaignId);
    const npcs = this.dataSource.listNPCs ? this.dataSource.listNPCs(campaignId) : [];
    const worldMap = this.dataSource.getWorldMap(campaignId);
    const tacticalMap = this.dataSource.getTacticalMap(campaignId);
    const combat = this.dataSource.getCombat(campaignId);
    const diceRequests = this.dataSource.listPendingDiceRequests(campaignId);
    const allEvents = this.dataSource.listEvents(campaignId, 120);

    const publicBase = {
      campaign: toCampaignSummaryDTO(campaign),
      players: players.map(toPublicPlayerDTO),
      characters: characters.map(toPublicCharacterDTO),
      publicNpcs: npcs.map(toPublicNpcDTO),
      worldMap: toProjectedWorldMapDTO(worldMap, campaign.currentScene),
      tacticalMap: toPublicTacticalMapDTO(
        tacticalMap,
        hasCampaignCapability(accessContext, CAMPAIGN_CAPABILITIES.READ_COMBAT_INTERNALS)
      ),
    };

    // 1. Principal anônimo (ou host sem capacidade admin): apenas PublicCampaignView estrita
    if (accessContext.principal.type === 'anonymous') {
      const publicEvents = allEvents.filter((e) => e.visibility === 'public').map(toPublicEventDTO);
      // Rolagens privadas (não públicas) nunca entram na PublicCampaignView
      const publicDice = diceRequests
        .filter((d) => !d.isPrivate)
        .filter((d) => !(d as unknown as { privateToPlayer?: boolean }).privateToPlayer && !d.targetPlayerId)
        .map(toPublicDiceRequestDTO);
      return {
        viewKind: 'public',
        ...publicBase,
        combat: toPublicCombatDTO(combat, characters, tacticalMap),
        pendingDiceRequests: publicDice,
        events: publicEvents,
        journal: publicEvents.filter((e) => e.type === 'journal'),
      };
    }

    // 2. Principal jogador autenticado
    if (accessContext.principal.type === 'player') {
      const viewerPlayerId = accessContext.principal.playerId;
      const controlledIds = accessContext.principal.controlledCharacterIds;
      const ownCharacters = characters
        .filter((c) => c.playerId === viewerPlayerId && controlledIds.includes(c.id))
        .map(toOwnCharacterDTO);

      const playerEvents: PlayerEventDTO[] = allEvents
        .filter((e) => {
          const vis = e.visibility as string;
          if (vis === 'public') return true;
          if (vis === 'party') return accessContext.allowedAudiences.includes('party');
          if (vis === 'private') return e.targetPlayerId === viewerPlayerId;
          return false;
        })
        .map((e) => ({
          ...toPublicEventDTO(e),
          visibility: e.visibility as 'public' | 'party' | 'private',
          ...(e.visibility === 'private' && e.targetPlayerId ? { targetPlayerId: String(e.targetPlayerId) } : {}),
        }));

      const playerDice: Array<PublicDiceRequestDTO | PlayerDiceRequestDTO> = diceRequests
        .filter((d) => !d.isPrivate || d.targetPlayerId === viewerPlayerId)
        .map((d) => (d.targetPlayerId === viewerPlayerId ? toPlayerDiceRequestDTO(d) : toPublicDiceRequestDTO(d)));

      return {
        viewKind: 'player',
        ...publicBase,
        combat: toPublicCombatDTO(combat, characters, tacticalMap),
        viewerPlayerId,
        controlledCharacterIds: [...controlledIds],
        ownCharacters,
        pendingDiceRequests: playerDice,
        events: playerEvents,
        journal: playerEvents.filter((e) => e.type === 'journal'),
      };
    }

    // 3. Host / System
    const canAdminView = hasCampaignCapability(accessContext, CAMPAIGN_CAPABILITIES.READ_ADMIN_VIEW);
    if (!canAdminView) {
      const publicEvents = allEvents.filter((e) => e.visibility === 'public').map(toPublicEventDTO);
      return {
        viewKind: 'public',
        ...publicBase,
        combat: toPublicCombatDTO(combat, characters, tacticalMap),
        pendingDiceRequests: [],
        events: publicEvents,
        journal: publicEvents.filter((e) => e.type === 'journal'),
      };
    }

    const canReadSheets = hasCampaignCapability(accessContext, CAMPAIGN_CAPABILITIES.READ_CHARACTER_SHEETS);
    const canReadInternalNotes = hasCampaignCapability(accessContext, CAMPAIGN_CAPABILITIES.READ_INTERNAL_NOTES);
    const canReadCombatInternals = hasCampaignCapability(accessContext, CAMPAIGN_CAPABILITIES.READ_COMBAT_INTERNALS);
    const canReadEventMetadata = hasCampaignCapability(accessContext, CAMPAIGN_CAPABILITIES.READ_EVENT_METADATA);
    const canReadDiceDetails = hasCampaignCapability(accessContext, CAMPAIGN_CAPABILITIES.READ_DICE_REQUEST_DETAILS);
    const canReadConsistency = hasCampaignCapability(accessContext, CAMPAIGN_CAPABILITIES.READ_CONSISTENCY_REPORT);
    const canReadSecrets = hasCampaignCapability(accessContext, CAMPAIGN_CAPABILITIES.READ_SECRETS);

    const adminEvents: AdminEventDTO[] = allEvents
      .filter((e) => {
        if (e.visibility === 'public') return true;
        return canReadSecrets;
      })
      .map((e) => {
        const meta = canReadEventMetadata ? toAdminEventMetadataDTO(e.metadata) : undefined;
        return {
          ...toPublicEventDTO(e),
          visibility: e.visibility as 'public' | 'party' | 'private' | 'gm_only',
          ...(e.targetPlayerId ? { targetPlayerId: String(e.targetPlayerId) } : {}),
          ...(meta ? { metadata: { ...toPublicEventMetadataDTO(e), ...meta } } : {}),
        };
      });

    let secrets: { readonly worldBible: string; readonly narrativePlan: AdminNarrativePlanDTO } | undefined;
    if (canReadSecrets) {
      const rawSecrets = this.dataSource.getCampaignSecrets(campaignId);
      const np = (rawSecrets.narrativePlan ?? {}) as Partial<{
        sceneLocation: string;
        hiddenThreats: string[];
        pendingConsequences: string[];
      }>;
      secrets = {
        worldBible: String(rawSecrets.worldBible ?? ''),
        narrativePlan: {
          currentArc: String(np.sceneLocation ?? ''),
          activeThreats: Array.isArray(np.hiddenThreats) ? np.hiddenThreats.map(String) : [],
          pendingConsequences: Array.isArray(np.pendingConsequences) ? np.pendingConsequences.map(String) : [],
        },
      };
    }

    let consistencyReport: AdminConsistencyReportDTO | undefined;
    if (canReadConsistency && this.dataSource.getLastConsistencyReport) {
      const rawReport = this.dataSource.getLastConsistencyReport(campaignId);
      if (rawReport) {
        const flags = Array.isArray(rawReport.violations) ? rawReport.violations.map(String) : [];
        consistencyReport = {
          passed: Boolean(rawReport.passed),
          score: rawReport.passed ? 100 : Math.max(0, 100 - flags.length * 15),
          flags,
        };
      }
    }

    return {
      viewKind: 'admin',
      ...publicBase,
      characters: characters.map((c) => toAdminCharacterDTO(c, canReadSheets, canReadInternalNotes)),
      combat: canReadCombatInternals
        ? toAdminCombatDTO(combat, characters, tacticalMap)
        : toPublicCombatDTO(combat, characters, tacticalMap),
      pendingDiceRequests: diceRequests.map((d) =>
        canReadDiceDetails ? toPlayerDiceRequestDTO(d) : toPublicDiceRequestDTO(d)
      ),
      ...(secrets ? { secrets } : {}),
      events: adminEvents,
      journal: adminEvents.filter((e) => e.type === 'journal'),
      ...(consistencyReport ? { consistencyReport } : {}),
    };
  }
}
