import type { StoryRoles } from '@rpg/shared';
import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  AIConfigPublic,
  AIKeyPoolItemPublic,
  AIProviderName,
  AIUsageLog,
  CampaignPhase,
  CampaignSummaryInfo,
  Character,
  CombatState,
  DiceRollRequest,
  GameEvent,
  ImageProviderName,
  NPCEntity,
  NarrativePlan,
  Player,
  TacticalMapState,
  VoiceProviderName,
  WorldMapState,
  PlayMode,
  GmNote,
  WorldFact,
  Quest,
  StoryEnding,
  AbsenceState,
} from '@rpg/shared';
import { AUTO_NARRATOR, AUTO_VOICE, LOCAL_NARRATOR, currentClaudeModel, currentOpenAIModel, isCompanion, newCompanionId } from '@rpg/shared';
import type { MemoryRetrievalTelemetry } from '../memory/telemetry.js';
import {
  assertCampaignId,
  assertTrustedAccessContext,
  assertTrustedGlobalAdminAccessContext,
  type AuthenticatedAccessContext,
  CAMPAIGN_CAPABILITIES,
  canReadPrivateMemory,
  GLOBAL_CAPABILITIES,
  type GlobalAdminAccessContext,
  hasCampaignCapability,
  hasGlobalCapability,
  type MemoryRecipientPrincipalType,
} from '../auth/accessContext.js';
import { ExclusiveFileLock, getWriterLockPath } from './locks.js';
import { applyPhaseBMigrationInConnection, verifyOrRecoverMigrationStateOnStartup } from './migrations.js';
import { CampaignLifecycleGuard } from './lifecycleGuard.js';
import type { TurnTrace } from '@rpg/shared';

export type CampaignMemoryType = 'working' | 'episodic' | 'semantic' | 'relational' | 'procedural';
export type CampaignMemoryStatus = 'confirmed' | 'reported' | 'rumor' | 'belief' | 'hypothesis' | 'contested';
export type CampaignMemoryVisibility = 'public' | 'party' | 'private' | 'gm_only';

export interface FtsVisibilityFilter {
  allowedVisibilities: Array<'public' | 'party' | 'private' | 'gm_only'>;
  targetPlayerId?: string;
  knownByToken?: string;
}

/** O filtro entra na consulta, antes do limite: o que esta audiência não pode ver nunca ocupa a vaga do que ela pode. */
function memoryAudienceClause(filter: FtsVisibilityFilter | undefined, prefix = ''): { sql: string; params: string[] } | undefined {
  if (!filter || filter.allowedVisibilities.length === 0) return undefined;
  const open = filter.allowedVisibilities.filter((v) => v !== 'private');
  const parts: string[] = [];
  const params: string[] = [];
  if (open.length > 0) {
    parts.push(`${prefix}visibility IN (${open.map(() => '?').join(',')})`);
    params.push(...open);
  }
  if (filter.allowedVisibilities.includes('private')) {
    const mine: string[] = [];
    if (filter.targetPlayerId) {
      mine.push(`(${prefix}recipient_principal_type = 'player' AND ${prefix}recipient_principal_id = ?)`);
      params.push(filter.targetPlayerId);
    }
    // Entre aspas, como no JSON: "Ana" não pode casar com "Mariana".
    for (const known of [filter.targetPlayerId, filter.knownByToken]) {
      if (!known) continue;
      mine.push(`${prefix}known_by_json LIKE ?`);
      params.push(`%${JSON.stringify(known)}%`);
    }
    parts.push(mine.length > 0 ? `(${prefix}visibility = 'private' AND (${mine.join(' OR ')}))` : `${prefix}visibility = 'private'`);
  }
  return { sql: `(${parts.join(' OR ')})`, params };
}

export interface CampaignMemoryRecord {
  id: string;
  campaignId: string;
  memoryType: CampaignMemoryType;
  subject: string;
  predicate: string;
  object: string;
  aliases: string;
  content: string;
  status: CampaignMemoryStatus;
  sourceEventIds: string[];
  visibility: CampaignMemoryVisibility;
  knownBy: string[];
  recipientPrincipalType?: MemoryRecipientPrincipalType;
  recipientPrincipalId?: string;
  importance: number;
  confidence: number;
  validFrom: string;
  validTo?: string;
  supersedesId?: string;
  createdAt: string;
}

export interface InternalAIConfig {
  defaultProvider: AIProviderName;
  masterModel: string;
  fastModel: string;
  openaiBaseUrl: string;
  nvidiaBaseUrl: string;
  openaiKey: string;
  geminiKey: string;
  anthropicKey: string;
  imageProvider: ImageProviderName;
  comfyuiUrl: string;
  comfyuiCheckpoint: string;
  voiceProvider: VoiceProviderName;
  voiceName: string;
  voiceRate: string;
  voiceStyle: string;
  showSuggestedActions: boolean;
  liveText: boolean;
}

const VISUAL_CANON_VERSION = 4;

export interface VisualCanon {
  characters: Record<string, { source: string; look: string }>;
  places: Record<string, string>;
  others: Record<string, string>;
  /** Muda quando as regras das descrições mudam: as guardadas antes são refeitas. */
  version?: number;
  /** Enquadramento da última imagem, para a próxima não repetir. */
  lastShot?: string;
}

import type { Whereabouts } from '../world/whereabouts.js';

interface CampaignSettings {
  playMode?: PlayMode;
  visualStyle?: string;
  roles?: StoryRoles;
  visualCanon?: VisualCanon;
  quests?: Quest[];
  gmNotes?: GmNote[];
  worldFacts?: WorldFact[];
  comfortPause?: boolean;
  whereabouts?: Whereabouts;
  ending?: StoryEnding;
  absence?: AbsenceState;
  bookMarks?: BookMark[];
  /** Quando a mesa trocou de história: o que veio antes fica no livro, mas não chega mais ao Mestre. */
  storySince?: string;
}

/** Ponto do livro da campanha: capítulo novo depois de um evento, ou a imagem de uma narração. */
export interface BookMark {
  eventId: string;
  title?: string;
  image?: string;
}
const MAX_BOOK_MARKS = 400;

export interface PlayerRecord extends Player {
  sessionToken: string;
}

function toPlain<T>(row: unknown): T {
  if (!row || typeof row !== 'object') return row as T;
  return { ...(row as Record<string, unknown>) } as T;
}

function maskKey(key: string): string | undefined {
  if (!key || key.length < 8) return key ? '***' : undefined;
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}

function toGameEvent(row: unknown): GameEvent {
  const r = toPlain<{
    id: string;
    campaign_id: string;
    type: GameEvent['type'];
    visibility: GameEvent['visibility'];
    target_player_id: string | null;
    actor_name: string | null;
    content: string;
    metadata_json: string | null;
    created_at: string;
  }>(row);
  return {
    id: r.id,
    campaignId: r.campaign_id,
    type: r.type,
    visibility: r.visibility,
    targetPlayerId: r.target_player_id ?? undefined,
    actorName: r.actor_name ?? undefined,
    content: r.content,
    metadata: r.metadata_json ? JSON.parse(r.metadata_json) : undefined,
    createdAt: r.created_at,
  };
}

export class GameDatabase {
  public db!: DatabaseSyncType;
  public readonly dbPath: string;
  public readonly lifecycleGuard: CampaignLifecycleGuard;
  private writerLock?: ExclusiveFileLock;

  constructor(dbPath: string = path.join(process.cwd(), 'data', 'rpg.db')) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      this.writerLock = new ExclusiveFileLock(getWriterLockPath(dbPath), 'server');
      this.writerLock.acquire();
      try {
        verifyOrRecoverMigrationStateOnStartup(dbPath);
      } catch (err) {
        this.writerLock.release();
        throw err;
      }
    }
    try {
      this.db = new DatabaseSync(dbPath);
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA foreign_keys = ON;');
      this.initSchema();
      this.lifecycleGuard = new CampaignLifecycleGuard(this.db);
      this.lifecycleGuard.recoverInterruptedTransitions();
    } catch (err) {
      try {
        this.db?.close();
      } catch {
        // ignore
      }
      this.writerLock?.release();
      throw err;
    }
  }

  public close(): void {
    try {
      this.db.close();
    } finally {
      this.writerLock?.release();
    }
  }

  private initSchema(): void {
    applyPhaseBMigrationInConnection(this.db);
    // Aditivo e fora da migração com checksum: bancos existentes ganham a tabela sem migrar nada.
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS campaign_settings (campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE, data_json TEXT NOT NULL)'
    );
    this.db.exec(`CREATE TABLE IF NOT EXISTS turn_traces (
      id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL, outcome TEXT NOT NULL, data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_turn_traces_campaign ON turn_traces(campaign_id, created_at);`);
    // Outras palavras para procurar uma cena. Índice próprio: o dos eventos é refeito a cada mudança da linha.
    this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS event_terms_fts USING fts5(terms, campaign_id UNINDEXED, event_id UNINDEXED);
    CREATE TRIGGER IF NOT EXISTS trg_event_terms_insert AFTER INSERT ON events WHEN json_extract(NEW.metadata_json, '$.searchTerms') IS NOT NULL BEGIN
      INSERT INTO event_terms_fts (terms, campaign_id, event_id) VALUES (json_extract(NEW.metadata_json, '$.searchTerms'), NEW.campaign_id, NEW.id);
    END;
    CREATE TRIGGER IF NOT EXISTS trg_event_terms_delete AFTER DELETE ON events BEGIN
      DELETE FROM event_terms_fts WHERE campaign_id = OLD.campaign_id AND event_id = OLD.id;
    END;`);
    // Estas palavras chegam depois que a cena já foi publicada.
    this.db.exec(`CREATE TRIGGER IF NOT EXISTS trg_event_terms_update AFTER UPDATE OF metadata_json ON events
    WHEN json_extract(NEW.metadata_json, '$.searchTerms') IS NOT json_extract(OLD.metadata_json, '$.searchTerms') BEGIN
      DELETE FROM event_terms_fts WHERE campaign_id = OLD.campaign_id AND event_id = OLD.id;
      INSERT INTO event_terms_fts (terms, campaign_id, event_id) SELECT json_extract(NEW.metadata_json, '$.searchTerms'), NEW.campaign_id, NEW.id WHERE json_extract(NEW.metadata_json, '$.searchTerms') IS NOT NULL;
    END;`);
    // Ninguém está conectado a um servidor que acabou de ligar; depois de uma queda, o banco ainda diria que sim.
    this.db.exec('UPDATE players SET online = 0');
  }

  // --- App Config ---
  public getInternalAIConfig(): InternalAIConfig {
    const rows = this.db.prepare('SELECT key, value FROM app_config').all();
    const map: Record<string, string> = {};
    for (const r of rows) {
      const p = toPlain<{ key: string; value: string }>(r);
      map[p.key] = p.value;
    }
    const openaiBaseUrl = map.openaiBaseUrl || 'https://api.openai.com/v1';
    const current = (model?: string) => currentOpenAIModel(currentClaudeModel(model), openaiBaseUrl);
    return {
      defaultProvider: (map.defaultProvider as AIProviderName) || 'mock',
      masterModel: current(map.masterModel) || 'gemini-3.5-flash-lite',
      fastModel: current(map.fastModel) || 'gemini-3.5-flash-lite',
      openaiBaseUrl,
      nvidiaBaseUrl: map.nvidiaBaseUrl || 'https://integrate.api.nvidia.com/v1',
      openaiKey: map.openaiKey || '',
      geminiKey: map.geminiKey || '',
      anthropicKey: map.anthropicKey || '',
      imageProvider: (map.imageProvider as ImageProviderName) || 'pollinations',
      comfyuiUrl: map.comfyuiUrl || 'http://127.0.0.1:8188',
      comfyuiCheckpoint: map.comfyuiCheckpoint || '',
      voiceProvider:
        (map.voiceProvider as VoiceProviderName) || (map.geminiKey ? 'gemini' : 'edge'),
      voiceName: map.voiceName || AUTO_VOICE,
      voiceRate: map.voiceRate || '+0%',
      voiceStyle: map.voiceStyle || AUTO_NARRATOR,
      // Desligadas até o anfitrião ligar no painel.
      showSuggestedActions: map.showSuggestedActions === 'true',
      liveText: map.liveText !== 'false',
    };
  }

  public getPublicAIConfig(): AIConfigPublic {
    const cfg = this.getInternalAIConfig();
    const nvidiaKeyCount = this.listKeyPool('nvidia').filter((k) => k.active).length;
    return {
      defaultProvider: cfg.defaultProvider,
      masterModel: cfg.masterModel,
      fastModel: cfg.fastModel,
      openaiBaseUrl: cfg.openaiBaseUrl,
      nvidiaBaseUrl: cfg.nvidiaBaseUrl,
      hasOpenAIKey: Boolean(cfg.openaiKey),
      openAIKeyMask: maskKey(cfg.openaiKey),
      hasGeminiKey: Boolean(cfg.geminiKey),
      geminiKeyMask: maskKey(cfg.geminiKey),
      hasAnthropicKey: Boolean(cfg.anthropicKey),
      anthropicKeyMask: maskKey(cfg.anthropicKey),
      nvidiaKeyCount,
      imageProvider: cfg.imageProvider,
      comfyuiUrl: cfg.comfyuiUrl,
      comfyuiCheckpoint: cfg.comfyuiCheckpoint,
      voiceProvider: cfg.voiceProvider,
      voiceName: cfg.voiceName,
      voiceRate: cfg.voiceRate,
      voiceStyle: cfg.voiceStyle,
      showSuggestedActions: cfg.showSuggestedActions,
      liveText: cfg.liveText,
    };
  }

  // --- AI Key Pool (Multi-Key Rotation) ---
  public listKeyPool(provider?: AIProviderName): Array<AIKeyPoolItemPublic & { apiKey: string }> {
    const rows = provider
      ? this.db.prepare('SELECT * FROM ai_key_pool WHERE provider = ? ORDER BY created_at ASC').all(provider)
      : this.db.prepare('SELECT * FROM ai_key_pool ORDER BY created_at ASC').all();

    return rows.map((row) => {
      const r = toPlain<{
        id: string;
        provider: AIProviderName;
        label: string;
        api_key: string;
        active: number;
        cooldown_until: string | null;
        total_requests: number;
        total_errors: number;
        last_error: string | null;
        last_used_at: string | null;
      }>(row);
      return {
        id: r.id,
        provider: r.provider,
        label: r.label,
        apiKey: r.api_key,
        keyMask: maskKey(r.api_key) || '***',
        active: Boolean(r.active),
        cooldownUntil: r.cooldown_until ?? undefined,
        totalRequests: r.total_requests,
        totalErrors: r.total_errors,
        lastError: r.last_error ?? undefined,
        lastUsedAt: r.last_used_at ?? undefined,
      };
    });
  }

  public listPublicKeyPool(provider?: AIProviderName): AIKeyPoolItemPublic[] {
    return this.listKeyPool(provider).map(({ apiKey: _secret, ...pub }) => pub);
  }

  public addKeyToPool(provider: AIProviderName, label: string, apiKey: string): AIKeyPoolItemPublic | null {
    const clean = apiKey.trim();
    if (!clean) return null;
    const existing = this.db
      .prepare('SELECT id FROM ai_key_pool WHERE provider = ? AND api_key = ?')
      .get(provider, clean);
    if (existing) {
      return this.listPublicKeyPool(provider).find((k) => k.id === toPlain<{ id: string }>(existing).id) ?? null;
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO ai_key_pool (id, provider, label, api_key, active, total_requests, total_errors, created_at)
         VALUES (?, ?, ?, ?, 1, 0, 0, ?)`
      )
      .run(id, provider, label.trim() || `${provider.toUpperCase()} Key`, clean, now);
    return this.listPublicKeyPool(provider).find((k) => k.id === id) ?? null;
  }

  public removeKeyFromPool(id: string): void {
    this.db.prepare('DELETE FROM ai_key_pool WHERE id = ?').run(id);
  }

  public toggleKeyInPool(id: string, active: boolean): void {
    this.db
      .prepare('UPDATE ai_key_pool SET active = ?, cooldown_until = NULL WHERE id = ?')
      .run(active ? 1 : 0, id);
  }

  public recordKeySuccess(id: string): void {
    this.db
      .prepare(
        'UPDATE ai_key_pool SET total_requests = total_requests + 1, last_used_at = ?, last_error = NULL, cooldown_until = NULL WHERE id = ?'
      )
      .run(new Date().toISOString(), id);
  }

  public recordKeyFailure(
    id: string,
    params: { error: string; cooldownSeconds?: number; deactivate?: boolean }
  ): void {
    const cooldownUntil =
      params.cooldownSeconds && params.cooldownSeconds > 0
        ? new Date(Date.now() + params.cooldownSeconds * 1000).toISOString()
        : null;
    if (params.deactivate) {
      this.db
        .prepare(
          'UPDATE ai_key_pool SET total_errors = total_errors + 1, last_error = ?, active = 0, cooldown_until = NULL WHERE id = ?'
        )
        .run(params.error.slice(0, 300), id);
    } else {
      this.db
        .prepare(
          'UPDATE ai_key_pool SET total_errors = total_errors + 1, last_error = ?, cooldown_until = ? WHERE id = ?'
        )
        .run(params.error.slice(0, 300), cooldownUntil, id);
    }
  }

  public updateAIConfig(partial: Partial<InternalAIConfig>): void {
    const upsert = this.db.prepare(
      'INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    const entries = Object.entries(partial).filter(([, v]) => v !== undefined);
    for (const [k, v] of entries) {
      upsert.run(k, String(v));
    }
  }

  /** Na primeira vez com a voz local instalada, ela vira a voz do jogo. Depois vale o que o anfitrião escolher. */
  public adoptLocalVoice(): boolean {
    const added = this.db
      .prepare('INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING')
      .run('localVoiceAdopted', 'true');
    if (Number(added.changes) === 0) return false;
    this.updateAIConfig({ voiceProvider: 'local', voiceName: AUTO_VOICE, voiceStyle: LOCAL_NARRATOR });
    return true;
  }

  // --- Campaigns ---
  public createCampaign(params: {
    title: string;
    theme?: string;
    roomCode?: string;
    publicBriefing?: string;
    contentLimits?: string;
  }): CampaignSummaryInfo {
    const id = crypto.randomUUID();
    const roomCode = (params.roomCode || this.generateRoomCode()).toUpperCase();
    const now = new Date().toISOString();
    const theme = params.theme || 'Fantasia Medieval';
    const initialObjectives = ['Conversar com o Mestre e definir os próximos passos'];

    this.db
      .prepare(
        `INSERT INTO campaigns (id, room_code, title, theme, phase, current_scene, atmosphere, objectives_json, tension_level, public_briefing, content_limits, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        roomCode,
        params.title,
        theme,
        'session_zero',
        'Preparação da Campanha (Sessão Zero)',
        'Expectativa e descoberta',
        JSON.stringify(initialObjectives),
        1,
        params.publicBriefing || '',
        params.contentLimits || '',
        now
      );

    const emptyPlan: NarrativePlan = {
      sceneLocation: 'Preparação',
      hiddenThreats: [],
      npcLies: [],
      pendingConsequences: [],
      openMysteries: [],
      discoveredClues: [],
    };
    this.db
      .prepare('INSERT INTO campaign_secrets (campaign_id, world_bible, narrative_plan_json) VALUES (?, ?, ?)')
      .run(id, '', JSON.stringify(emptyPlan));

    const initialMap: WorldMapState = {
      title: `Mapa de ${params.title}`,
      theme,
      nodes: [
        {
          id: 'node-start',
          name: 'Ponto de Partida',
          type: 'village',
          x: 500,
          y: 350,
          discovered: true,
          description: 'Onde a jornada do grupo está prestes a começar.',
        },
      ],
      routes: [],
      partyNodeId: 'node-start',
    };
    this.db
      .prepare('INSERT INTO world_maps (campaign_id, data_json) VALUES (?, ?)')
      .run(id, JSON.stringify(initialMap));

    return this.getCampaignById(id)!;
  }

  public generateRoomCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += chars[crypto.randomInt(0, chars.length)];
    }
    const exists = this.db.prepare('SELECT id FROM campaigns WHERE room_code = ?').get(code);
    return exists ? this.generateRoomCode() : code;
  }

  private mapCampaignRow(raw: unknown): CampaignSummaryInfo | undefined {
    if (!raw) return undefined;
    const r = toPlain<{
      id: string;
      room_code: string;
      title: string;
      theme: string;
      phase: CampaignPhase;
      current_scene: string;
      atmosphere: string;
      objectives_json: string;
      tension_level: number;
      public_briefing: string | null;
      content_limits: string | null;
      scene_image_url: string | null;
      scene_image_prompt: string | null;
      suggested_actions_json: string;
      created_at: string;
    }>(raw);
    return {
      id: r.id,
      roomCode: r.room_code,
      title: r.title,
      theme: r.theme,
      phase: r.phase,
      currentScene: r.current_scene,
      atmosphere: r.atmosphere,
      objectives: JSON.parse(r.objectives_json || '[]'),
      tensionLevel: r.tension_level,
      publicBriefing: r.public_briefing ?? undefined,
      contentLimits: r.content_limits ?? undefined,
      playMode: this.getCampaignSettings(r.id).playMode ?? 'rpg',
      visualStyle: this.getCampaignSettings(r.id).visualStyle || undefined,
      roles: this.getCampaignSettings(r.id).roles,
      sceneImageUrl: r.scene_image_url ?? undefined,
      sceneImagePrompt: r.scene_image_prompt ?? undefined,
      suggestedActions: JSON.parse(r.suggested_actions_json || '[]'),
      createdAt: r.created_at,
    };
  }

  public listCampaigns(): CampaignSummaryInfo[] {
    const rows = this.db.prepare('SELECT * FROM campaigns ORDER BY created_at DESC').all();
    return rows.map((r) => this.mapCampaignRow(r)!);
  }

  public getCampaignById(id: string): CampaignSummaryInfo | undefined {
    const row = this.db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id);
    return this.mapCampaignRow(row);
  }

  public getCampaignByRoomCode(roomCode: string): CampaignSummaryInfo | undefined {
    const row = this.db.prepare('SELECT * FROM campaigns WHERE room_code = ?').get(roomCode.toUpperCase());
    return this.mapCampaignRow(row);
  }

  public deleteCampaign(campaignId: string): boolean {
    const cid = assertCampaignId(campaignId);
    const exists = this.getCampaignById(cid);
    if (!exists) return false;
    const token = this.lifecycleGuard.beginDelete(cid);
    this.lifecycleGuard.completeDelete(token);
    return true;
  }

  public updateCampaignMeta(
    campaignId: string,
    updates: Partial<{
      title: string;
      theme: string;
      phase: CampaignPhase;
      currentScene: string;
      atmosphere: string;
      objectives: string[];
      tensionLevel: number;
      publicBriefing: string;
      contentLimits: string;
      playMode: PlayMode;
      visualStyle: string;
      sceneImageUrl: string;
      sceneImagePrompt: string;
      suggestedActions: string[];
    }>
  ): void {
    const cid = assertCampaignId(campaignId);
    const current = this.getCampaignById(cid);
    if (!current) return;
    this.db
      .prepare(
        `UPDATE campaigns SET title = ?, theme = ?, phase = ?, current_scene = ?, atmosphere = ?, objectives_json = ?, tension_level = ?, public_briefing = ?, content_limits = ?, scene_image_url = ?, scene_image_prompt = ?, suggested_actions_json = ? WHERE id = ?`
      )
      .run(
        updates.title ?? current.title,
        updates.theme ?? current.theme,
        updates.phase ?? current.phase,
        updates.currentScene ?? current.currentScene,
        updates.atmosphere ?? current.atmosphere,
        JSON.stringify(updates.objectives ?? current.objectives),
        updates.tensionLevel ?? current.tensionLevel,
        updates.publicBriefing ?? current.publicBriefing ?? '',
        updates.contentLimits ?? current.contentLimits ?? '',
        updates.sceneImageUrl ?? current.sceneImageUrl ?? null,
        updates.sceneImagePrompt ?? current.sceneImagePrompt ?? null,
        JSON.stringify(updates.suggestedActions ?? current.suggestedActions ?? []),
        campaignId
      );
    const last = updates.sceneImageUrl ? this.getLatestPublicNarrationId(cid) : undefined;
    if (updates.sceneImageUrl && last) this.addBookMark(cid, { eventId: last, image: updates.sceneImageUrl });
    if (updates.currentScene && updates.currentScene !== current.currentScene) {
      this.addBookMark(cid, { eventId: this.listEvents(cid, 1)[0]?.id ?? '', title: updates.currentScene });
    }
    if (updates.playMode) this.saveCampaignSettings(cid, { playMode: updates.playMode });
    if (updates.visualStyle !== undefined) this.saveCampaignSettings(cid, { visualStyle: updates.visualStyle });
  }

  /** Aparência já definida de personagens, lugares e NPCs, para as ilustrações se manterem iguais. */
  public getVisualCanon(campaignId: string): VisualCanon {
    const saved = this.getCampaignSettings(assertCampaignId(campaignId)).visualCanon;
    return saved?.version === VISUAL_CANON_VERSION ? saved : { characters: {}, places: {}, others: {} };
  }

  public saveVisualCanon(campaignId: string, visualCanon: VisualCanon): void {
    this.saveCampaignSettings(assertCampaignId(campaignId), { visualCanon: { ...visualCanon, version: VISUAL_CANON_VERSION } });
  }

  /** Nomes das classes nesta mesa; vazio volta aos do livro de regras. */
  public saveRoles(campaignId: string, roles?: StoryRoles): void {
    this.saveCampaignSettings(assertCampaignId(campaignId), { roles });
  }

  public getQuests(campaignId: string): Quest[] {
    return this.getCampaignSettings(assertCampaignId(campaignId)).quests ?? [];
  }

  public saveQuests(campaignId: string, quests: Quest[]): void {
    this.saveCampaignSettings(assertCampaignId(campaignId), { quests });
  }

  public getGmNotes(campaignId: string): GmNote[] {
    return this.getCampaignSettings(assertCampaignId(campaignId)).gmNotes ?? [];
  }

  public saveGmNotes(campaignId: string, gmNotes: GmNote[]): void {
    this.saveCampaignSettings(assertCampaignId(campaignId), { gmNotes });
  }

  public getWorldFacts(campaignId: string): WorldFact[] {
    return this.getCampaignSettings(assertCampaignId(campaignId)).worldFacts ?? [];
  }

  public saveWorldFacts(campaignId: string, worldFacts: WorldFact[]): void {
    const now = new Date().toISOString();
    this.saveCampaignSettings(assertCampaignId(campaignId), {
      worldFacts: worldFacts.map(({ closedAt, ...f }) => (f.status === 'closed' ? { ...f, closedAt: closedAt ?? now } : f)),
    });
  }

  public getWhereabouts(campaignId: string): Whereabouts | undefined {
    return this.getCampaignSettings(assertCampaignId(campaignId)).whereabouts;
  }

  public saveWhereabouts(campaignId: string, whereabouts: Whereabouts): void {
    this.saveCampaignSettings(assertCampaignId(campaignId), { whereabouts });
  }

  public isComfortPaused(campaignId: string): boolean {
    return Boolean(this.getCampaignSettings(assertCampaignId(campaignId)).comfortPause);
  }

  public setComfortPause(campaignId: string, comfortPause: boolean): void {
    this.saveCampaignSettings(assertCampaignId(campaignId), { comfortPause });
  }

  public getEnding(campaignId: string): StoryEnding | undefined {
    return this.getCampaignSettings(assertCampaignId(campaignId)).ending;
  }

  public saveEnding(campaignId: string, ending: StoryEnding | undefined): void {
    this.saveCampaignSettings(assertCampaignId(campaignId), { ending });
  }

  public getAbsence(campaignId: string): AbsenceState {
    return this.getCampaignSettings(assertCampaignId(campaignId)).absence ?? { allowed: [], active: [] };
  }

  public saveAbsence(campaignId: string, absence: AbsenceState): void {
    this.saveCampaignSettings(assertCampaignId(campaignId), { absence });
  }

  public listBookMarks(campaignId: string): BookMark[] {
    return this.getCampaignSettings(assertCampaignId(campaignId)).bookMarks ?? [];
  }

  private addBookMark(campaignId: string, mark: BookMark): void {
    const others = this.listBookMarks(campaignId).filter((m) => !(mark.image && m.image && m.eventId === mark.eventId));
    this.saveCampaignSettings(assertCampaignId(campaignId), { bookMarks: [...others, mark].slice(-MAX_BOOK_MARKS) });
  }

  public getLatestPublicNarrationId(campaignId: string): string | undefined {
    const row = this.db
      .prepare(
        "SELECT id FROM events WHERE campaign_id = ? AND type = 'narration' AND visibility = 'public' ORDER BY created_at DESC, rowid DESC LIMIT 1"
      )
      .get(campaignId);
    return row ? toPlain<{ id: string }>(row).id : undefined;
  }

  private saveCampaignSettings(campaignId: string, patch: CampaignSettings): void {
    this.db
      .prepare(
        'INSERT INTO campaign_settings (campaign_id, data_json) VALUES (?, ?) ON CONFLICT(campaign_id) DO UPDATE SET data_json = excluded.data_json'
      )
      .run(campaignId, JSON.stringify({ ...this.getCampaignSettings(campaignId), ...patch }));
  }

  private getCampaignSettings(campaignId: string): CampaignSettings {
    const row = this.db.prepare('SELECT data_json FROM campaign_settings WHERE campaign_id = ?').get(campaignId);
    return row ? JSON.parse(toPlain<{ data_json: string }>(row).data_json) : {};
  }

  // --- Secrets & Narrative Plan ---
  public getCampaignSecrets(campaignId: string): { worldBible: string; narrativePlan: NarrativePlan } {
    const row = this.db
      .prepare('SELECT world_bible, narrative_plan_json FROM campaign_secrets WHERE campaign_id = ?')
      .get(campaignId);
    if (!row) {
      return {
        worldBible: '',
        narrativePlan: {
          sceneLocation: '',
          hiddenThreats: [],
          npcLies: [],
          pendingConsequences: [],
          openMysteries: [],
          discoveredClues: [],
        },
      };
    }
    const r = toPlain<{ world_bible: string; narrative_plan_json: string }>(row);
    const parsedPlan = JSON.parse(r.narrative_plan_json || '{}');
    return {
      worldBible: r.world_bible || '',
      narrativePlan: {
        sceneLocation: parsedPlan.sceneLocation || '',
        hiddenThreats: parsedPlan.hiddenThreats || [],
        npcLies: parsedPlan.npcLies || [],
        approachingDanger: parsedPlan.approachingDanger,
        ...(parsedPlan.distantThreats?.length ? { distantThreats: parsedPlan.distantThreats } : {}),
        pendingConsequences: parsedPlan.pendingConsequences || [],
        openMysteries: parsedPlan.openMysteries || [],
        discoveredClues: parsedPlan.discoveredClues || [],
        ...(parsedPlan.path ? { path: parsedPlan.path } : {}),
      },
    };
  }

  public updateCampaignSecrets(
    campaignId: string,
    updates: { worldBible?: string; narrativePlan?: NarrativePlan }
  ): void {
    const current = this.getCampaignSecrets(campaignId);
    this.db
      .prepare(
        'INSERT INTO campaign_secrets (campaign_id, world_bible, narrative_plan_json) VALUES (?, ?, ?) ON CONFLICT(campaign_id) DO UPDATE SET world_bible = excluded.world_bible, narrative_plan_json = excluded.narrative_plan_json'
      )
      .run(
        campaignId,
        updates.worldBible ?? current.worldBible,
        JSON.stringify(updates.narrativePlan ?? current.narrativePlan)
      );
  }

  // --- Players ---
  public joinPlayer(campaignId: string, name: string, existingToken?: string): PlayerRecord {
    if (existingToken) {
      const found = this.getPlayerByToken(campaignId, existingToken);
      if (found) return found;
    }
    const id = crypto.randomUUID();
    const sessionToken = crypto.randomBytes(24).toString('hex');
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO players (id, campaign_id, name, session_token, online, created_at) VALUES (?, ?, ?, ?, 1, ?)')
      .run(id, campaignId, name.trim(), sessionToken, now);
    return { id, campaignId, name: name.trim(), sessionToken, online: true };
  }

  /** O aliado da IA precisa de uma linha em players por causa da ficha, mas não conta como jogador da mesa. */
  public addCompanionSeat(campaignId: string, name: string): string {
    const id = newCompanionId(crypto.randomUUID());
    this.db
      .prepare('INSERT INTO players (id, campaign_id, name, session_token, online, created_at) VALUES (?, ?, ?, ?, 0, ?)')
      .run(id, assertCampaignId(campaignId), name, crypto.randomBytes(24).toString('hex'), new Date().toISOString());
    return id;
  }

  public getPlayerByToken(campaignId: string, token: string): PlayerRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM players WHERE campaign_id = ? AND session_token = ?')
      .get(campaignId, token);
    if (!row) return undefined;
    const r = toPlain<{ id: string; campaign_id: string; name: string; session_token: string; online: number; ready: number }>(row);
    const char = this.getCharacterByPlayerId(campaignId, r.id);
    return {
      id: r.id,
      campaignId: r.campaign_id,
      name: r.name,
      sessionToken: r.session_token,
      online: Boolean(r.online),
      ready: Boolean(r.ready),
      characterId: char?.id,
    };
  }

  public listPlayers(campaignId: string): Player[] {
    const rows = this.db.prepare('SELECT * FROM players WHERE campaign_id = ? ORDER BY created_at ASC').all(campaignId).filter((row) => !isCompanion(String((row as { id: string }).id)));
    const chars = this.listCharacters(campaignId);
    return rows.map((row) => {
      const r = toPlain<{ id: string; campaign_id: string; name: string; online: number; ready: number }>(row);
      const char = chars.find((c) => c.playerId === r.id);
      return {
        id: r.id,
        campaignId: r.campaign_id,
        name: r.name,
        online: Boolean(r.online),
        ready: Boolean(r.ready),
        characterId: char?.id,
      };
    });
  }

  public setPlayerOnline(campaignId: string, playerId: string, online: boolean): void {
    const cid = assertCampaignId(campaignId);
    this.db
      .prepare('UPDATE players SET online = ? WHERE campaign_id = ? AND id = ?')
      .run(online ? 1 : 0, cid, playerId);
  }

  public setPlayerReady(campaignId: string, playerId: string, ready: boolean): void {
    const cid = assertCampaignId(campaignId);
    this.db
      .prepare('UPDATE players SET ready = ? WHERE campaign_id = ? AND id = ?')
      .run(ready ? 1 : 0, cid, playerId);
  }

  public deletePlayer(campaignId: string, playerId: string, injectFailureBeforeDelete = false): boolean {
    const cid = assertCampaignId(campaignId);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare('UPDATE events SET target_player_id = NULL WHERE campaign_id = ? AND target_player_id = ?')
        .run(cid, playerId);
      if (injectFailureBeforeDelete) {
        throw new Error('INJECTED_PLAYER_DELETE_FAILURE');
      }
      const res = this.db.prepare('DELETE FROM players WHERE campaign_id = ? AND id = ?').run(cid, playerId);
      this.db.exec('COMMIT');
      return Number(res.changes || 0) > 0;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  private writing = false;

  /** Executa gravações relacionadas como uma só: se algo falhar, nada fica salvo. */
  public runInTransaction<T>(campaignId: string, job: () => T): T {
    assertCampaignId(campaignId);
    // Dentro de outra gravação, faz parte dela: ou tudo fica salvo, ou nada.
    if (this.writing) return job();
    this.db.exec('BEGIN IMMEDIATE');
    this.writing = true;
    try {
      const result = job();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // already rolled back
      }
      throw err;
    } finally {
      this.writing = false;
    }
  }

  // --- Characters ---
  public saveCharacter(character: Character): void {
    const cid = assertCampaignId(character.campaignId);
    this.db
      .prepare(
        'INSERT INTO characters (id, campaign_id, player_id, data_json) VALUES (?, ?, ?, ?) ON CONFLICT(campaign_id, id) DO UPDATE SET data_json = excluded.data_json'
      )
      .run(character.id, cid, character.playerId, JSON.stringify(character));
  }

  public deleteCharacter(campaignId: string, id: string): void {
    this.db.prepare('DELETE FROM characters WHERE campaign_id = ? AND id = ?').run(assertCampaignId(campaignId), id);
  }

  public getCharacterByPlayerId(campaignId: string, playerId: string): Character | undefined {
    const cid = assertCampaignId(campaignId);
    const row = this.db
      .prepare('SELECT data_json FROM characters WHERE campaign_id = ? AND player_id = ?')
      .get(cid, playerId);
    if (!row) return undefined;
    const r = toPlain<{ data_json: string }>(row);
    return JSON.parse(r.data_json) as Character;
  }

  public getCharacterById(campaignId: string, id: string): Character | undefined {
    const cid = assertCampaignId(campaignId);
    const row = this.db.prepare('SELECT data_json FROM characters WHERE campaign_id = ? AND id = ?').get(cid, id);
    if (!row) return undefined;
    const r = toPlain<{ data_json: string }>(row);
    return JSON.parse(r.data_json) as Character;
  }

  public listCharacters(campaignId: string): Character[] {
    const cid = assertCampaignId(campaignId);
    const rows = this.db.prepare('SELECT data_json FROM characters WHERE campaign_id = ? ORDER BY rowid').all(cid);
    return rows.map((row) => JSON.parse(toPlain<{ data_json: string }>(row).data_json) as Character);
  }

  // --- NPCs / Entities ---
  public saveNPC(npc: NPCEntity): void {
    const cid = assertCampaignId(npc.campaignId);
    this.db
      .prepare(
        'INSERT INTO entities (id, campaign_id, data_json) VALUES (?, ?, ?) ON CONFLICT(campaign_id, id) DO UPDATE SET data_json = excluded.data_json'
      )
      .run(npc.id, cid, JSON.stringify(npc));
  }

  public listNPCs(campaignId: string): NPCEntity[] {
    const cid = assertCampaignId(campaignId);
    const rows = this.db.prepare('SELECT data_json FROM entities WHERE campaign_id = ?').all(cid);
    return rows.map((row) => JSON.parse(toPlain<{ data_json: string }>(row).data_json) as NPCEntity);
  }

  // --- Maps & Combat ---
  public getWorldMap(campaignId: string): WorldMapState {
    const cid = assertCampaignId(campaignId);
    const row = this.db.prepare('SELECT data_json FROM world_maps WHERE campaign_id = ?').get(cid);
    if (!row) {
      return { title: 'Mapa da Campanha', theme: '', nodes: [], routes: [] };
    }
    return JSON.parse(toPlain<{ data_json: string }>(row).data_json) as WorldMapState;
  }

  public saveWorldMap(campaignId: string, map: WorldMapState): void {
    const cid = assertCampaignId(campaignId);
    this.db
      .prepare(
        'INSERT INTO world_maps (campaign_id, data_json) VALUES (?, ?) ON CONFLICT(campaign_id) DO UPDATE SET data_json = excluded.data_json'
      )
      .run(cid, JSON.stringify(map));
  }

  public getTacticalMap(campaignId: string): TacticalMapState | undefined {
    const cid = assertCampaignId(campaignId);
    const row = this.db.prepare('SELECT data_json FROM tactical_maps WHERE campaign_id = ?').get(cid);
    if (!row) return undefined;
    return JSON.parse(toPlain<{ data_json: string }>(row).data_json) as TacticalMapState;
  }

  public saveTacticalMap(campaignId: string, map: TacticalMapState): void {
    const cid = assertCampaignId(campaignId);
    this.db
      .prepare(
        'INSERT INTO tactical_maps (campaign_id, data_json) VALUES (?, ?) ON CONFLICT(campaign_id) DO UPDATE SET data_json = excluded.data_json'
      )
      .run(cid, JSON.stringify(map));
  }

  public getCombat(campaignId: string): CombatState | undefined {
    const cid = assertCampaignId(campaignId);
    const row = this.db.prepare('SELECT data_json FROM combats WHERE campaign_id = ?').get(cid);
    if (!row) return undefined;
    return JSON.parse(toPlain<{ data_json: string }>(row).data_json) as CombatState;
  }

  public saveCombat(campaignId: string, combat: CombatState): void {
    const cid = assertCampaignId(campaignId);
    this.db
      .prepare(
        'INSERT INTO combats (campaign_id, data_json) VALUES (?, ?) ON CONFLICT(campaign_id) DO UPDATE SET data_json = excluded.data_json'
      )
      .run(cid, JSON.stringify(combat));
  }

  // --- Dice Requests ---
  public saveDiceRequest(req: DiceRollRequest): void {
    const cid = assertCampaignId(req.campaignId);
    this.db
      .prepare(
        'INSERT INTO dice_requests (id, campaign_id, data_json, resolved) VALUES (?, ?, ?, ?) ON CONFLICT(campaign_id, id) DO UPDATE SET data_json = excluded.data_json, resolved = excluded.resolved'
      )
      .run(req.id, cid, JSON.stringify(req), req.resolved ? 1 : 0);
  }

  public getDiceRequest(campaignId: string, id: string): DiceRollRequest | undefined {
    const cid = assertCampaignId(campaignId);
    const row = this.db.prepare('SELECT data_json FROM dice_requests WHERE campaign_id = ? AND id = ?').get(cid, id);
    if (!row) return undefined;
    return JSON.parse(toPlain<{ data_json: string }>(row).data_json) as DiceRollRequest;
  }

  public listPendingDiceRequests(campaignId: string): DiceRollRequest[] {
    const cid = assertCampaignId(campaignId);
    const rows = this.db
      .prepare('SELECT data_json FROM dice_requests WHERE campaign_id = ? AND resolved = 0')
      .all(cid);
    return rows.map((row) => JSON.parse(toPlain<{ data_json: string }>(row).data_json) as DiceRollRequest);
  }

  // --- Events & Memory Summaries ---
  public addEvent(event: Omit<GameEvent, 'id' | 'createdAt'> & { id?: string; createdAt?: string }): GameEvent {
    const cid = assertCampaignId(event.campaignId);
    const full: GameEvent = {
      id: event.id || crypto.randomUUID(),
      campaignId: cid,
      type: event.type,
      visibility: event.visibility,
      targetPlayerId: event.targetPlayerId,
      actorName: event.actorName,
      content: event.content,
      metadata: event.metadata,
      createdAt: event.createdAt || new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO events (id, campaign_id, type, visibility, target_player_id, actor_name, content, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        full.id,
        full.campaignId,
        full.type,
        full.visibility,
        full.targetPlayerId ?? null,
        full.actorName ?? null,
        full.content,
        full.metadata ? JSON.stringify(full.metadata) : null,
        full.createdAt
      );
    return full;
  }

  public deleteEvent(campaignId: string, eventId: string): void {
    this.db.prepare('DELETE FROM events WHERE campaign_id = ? AND id = ?').run(assertCampaignId(campaignId), eventId);
  }

  public updateEventMetadata(campaignId: string, eventId: string, metadata: Record<string, unknown>): void {
    this.db
      .prepare('UPDATE events SET metadata_json = ? WHERE campaign_id = ? AND id = ?')
      .run(JSON.stringify(metadata), assertCampaignId(campaignId), eventId);
  }

  public listEvents(campaignId: string, limit = 100): GameEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM events WHERE campaign_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(campaignId, limit);
    return rows.map(toGameEvent).reverse();
  }

  /** Eventos da história atual: depois de uma troca, a anterior não conta. */
  public listStoryEvents(campaignId: string, limit = 100): GameEvent[] {
    const since = this.getCampaignSettings(assertCampaignId(campaignId)).storySince;
    const events = this.listEvents(campaignId, limit);
    return since ? events.filter((e) => e.createdAt >= since) : events;
  }

  /** As cenas da história atual que a busca por sentido lê. A fala do jogador fica de fora: uma pergunta antiga seria sempre a mais parecida com a nova. */
  public listScenesToRemember(campaignId: string): Array<{ id: string; content: string }> {
    const cid = assertCampaignId(campaignId);
    const rows = this.db
      .prepare("SELECT id, content FROM events WHERE campaign_id = ? AND type IN ('narration', 'npc_dialogue', 'whisper') AND visibility <> 'gm_only' AND created_at >= ? AND trim(content) <> '' ORDER BY created_at")
      .all(cid, this.getCampaignSettings(cid).storySince ?? '');
    return rows.map((r) => toPlain<{ id: string; content: string }>(r));
  }

  /** Os eventos pedidos, na ordem em que foram pedidos. */
  public getEventsByIds(campaignId: string, ids: string[]): GameEvent[] {
    if (ids.length === 0) return [];
    const rows = this.db.prepare('SELECT * FROM events WHERE campaign_id = ? AND id IN (SELECT value FROM json_each(?))').all(assertCampaignId(campaignId), JSON.stringify(ids));
    const byId = new Map(rows.map(toGameEvent).map((e) => [e.id, e]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  /** Apaga o que pertence só à história atual. Personagens, notas, crônica e livro ficam. */
  public clearStory(campaignId: string, since: string): void {
    const cid = assertCampaignId(campaignId);
    this.runInTransaction(cid, () => {
      this.db.prepare('UPDATE campaign_memories SET supersedes_id = NULL WHERE campaign_id = ?').run(cid);
      this.db.prepare('DELETE FROM campaign_memories WHERE campaign_id = ?').run(cid);
      this.db.prepare('DELETE FROM memory_summaries WHERE campaign_id = ?').run(cid);
      this.db.prepare('DELETE FROM entities WHERE campaign_id = ?').run(cid);
      this.db.prepare('DELETE FROM combats WHERE campaign_id = ?').run(cid);
      this.db.prepare('DELETE FROM tactical_maps WHERE campaign_id = ?').run(cid);
      this.db.prepare('DELETE FROM dice_requests WHERE campaign_id = ?').run(cid);
      this.db.prepare('DELETE FROM campaign_secrets WHERE campaign_id = ?').run(cid);
      const { characters } = this.getVisualCanon(cid);
      this.saveCampaignSettings(cid, { quests: [], worldFacts: [], ending: undefined, visualCanon: { characters, places: {}, others: {}, version: VISUAL_CANON_VERSION }, storySince: since });
    });
  }

  public countEvents(campaignId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) as cnt FROM events WHERE campaign_id = ?')
      .get(campaignId);
    return toPlain<{ cnt: number }>(row).cnt;
  }

  public countPublicEvents(campaignId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) as cnt FROM events WHERE campaign_id = ? AND visibility = 'public'")
      .get(campaignId);
    return toPlain<{ cnt: number }>(row).cnt;
  }

  public addMemorySummary(campaignId: string, summary: string, upToEventId?: string): void {
    this.db
      .prepare('INSERT INTO memory_summaries (id, campaign_id, summary, up_to_event_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), campaignId, summary, upToEventId ?? null, new Date().toISOString());
  }

  /** Eventos públicos ainda não cobertos pelo último resumo. */
  public countPublicEventsSinceSummary(campaignId: string): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS total FROM events WHERE campaign_id = ? AND visibility = 'public' AND created_at > MAX(?, COALESCE((SELECT MAX(created_at) FROM memory_summaries WHERE campaign_id = ?), ''))"
      )
      .get(campaignId, this.getCampaignSettings(campaignId).storySince ?? '', campaignId);
    return toPlain<{ total: number }>(row).total;
  }

  public listMemorySummaries(campaignId: string, limit = 5): { id: string; summary: string; createdAt: string; upToEventId?: string }[] {
    const rows = this.db
      .prepare('SELECT id, summary, created_at, up_to_event_id FROM memory_summaries WHERE campaign_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(campaignId, limit);
    return rows
      .map((row) => {
        const r = toPlain<{ id: string; summary: string; created_at: string; up_to_event_id: string | null }>(row);
        return { id: r.id, summary: r.summary, createdAt: r.created_at, ...(r.up_to_event_id ? { upToEventId: r.up_to_event_id } : {}) };
      })
      .reverse();
  }

  // --- Campaign Memory Engine (Structured + FTS5 + Telemetry) ---
  private mapMemoryRow(row: unknown): CampaignMemoryRecord {
    const r = toPlain<{
      id: string;
      campaign_id: string;
      memory_type: CampaignMemoryType;
      subject: string;
      predicate: string;
      object: string;
      aliases: string;
      content: string;
      status: CampaignMemoryStatus;
      source_event_ids_json: string;
      visibility: CampaignMemoryVisibility;
      known_by_json: string;
      recipient_principal_type: MemoryRecipientPrincipalType | null;
      recipient_principal_id: string | null;
      importance: number;
      confidence: number;
      valid_from: string;
      valid_to: string | null;
      supersedes_id: string | null;
      created_at: string;
    }>(row);
    return {
      id: r.id,
      campaignId: r.campaign_id,
      memoryType: r.memory_type,
      subject: r.subject,
      predicate: r.predicate,
      object: r.object,
      aliases: r.aliases,
      content: r.content,
      status: r.status,
      sourceEventIds: JSON.parse(r.source_event_ids_json || '[]'),
      visibility: r.visibility,
      knownBy: JSON.parse(r.known_by_json || '[]'),
      recipientPrincipalType: r.recipient_principal_type ?? undefined,
      recipientPrincipalId: r.recipient_principal_id ?? undefined,
      importance: r.importance,
      confidence: r.confidence,
      validFrom: r.valid_from,
      validTo: r.valid_to ?? undefined,
      supersedesId: r.supersedes_id ?? undefined,
      createdAt: r.created_at,
    };
  }

  public addCampaignMemory(
    input: Omit<CampaignMemoryRecord, 'id' | 'createdAt' | 'validFrom'> & {
      id?: string;
      validFrom?: string;
      createdAt?: string;
    }
  ): CampaignMemoryRecord {
    const cid = assertCampaignId(input.campaignId);
    let recipientType = input.recipientPrincipalType;
    let recipientId = input.recipientPrincipalId?.trim() || undefined;
    if (input.visibility === 'private') {
      if (!recipientId && input.knownBy?.length > 0) {
        // Compatibilidade controlada: se caller forneceu knownBy explícito mas omitiu campos novos, exigir tipo explícito
        throw new Error('PRIVATE_MEMORY_RECIPIENT_REQUIRED: memória private exige recipientPrincipalType e recipientPrincipalId.');
      }
      if (!recipientType || !recipientId) {
        throw new Error('PRIVATE_MEMORY_RECIPIENT_REQUIRED: memória private exige recipientPrincipalType e recipientPrincipalId.');
      }
    }
    const now = new Date().toISOString();
    const rec: CampaignMemoryRecord = {
      ...input,
      campaignId: cid,
      recipientPrincipalType: recipientType,
      recipientPrincipalId: recipientId,
      id: input.id || crypto.randomUUID(),
      validFrom: input.validFrom || now,
      createdAt: input.createdAt || now,
    };
    this.db
      .prepare(
        `INSERT INTO campaign_memories (
          id, campaign_id, memory_type, subject, predicate, object, aliases, content,
          status, source_event_ids_json, visibility, known_by_json,
          recipient_principal_type, recipient_principal_id,
          importance, confidence, valid_from, valid_to, supersedes_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        rec.id,
        rec.campaignId,
        rec.memoryType,
        rec.subject,
        rec.predicate,
        rec.object,
        rec.aliases || '',
        rec.content,
        rec.status,
        JSON.stringify(rec.sourceEventIds ?? []),
        rec.visibility,
        JSON.stringify(rec.knownBy ?? []),
        rec.recipientPrincipalType ?? null,
        rec.recipientPrincipalId ?? null,
        rec.importance ?? 0.5,
        rec.confidence ?? 1.0,
        rec.validFrom,
        rec.validTo ?? null,
        rec.supersedesId ?? null,
        rec.createdAt
      );
    return rec;
  }

  public supersedeCampaignMemory(
    campaignId: string,
    oldMemoryId: string,
    nextInput: Omit<CampaignMemoryRecord, 'id' | 'createdAt' | 'validFrom' | 'supersedesId' | 'campaignId'>
  ): CampaignMemoryRecord {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE campaign_memories SET valid_to = ? WHERE id = ? AND campaign_id = ?')
      .run(now, oldMemoryId, campaignId);
    return this.addCampaignMemory({
      ...nextInput,
      campaignId,
      validFrom: now,
      createdAt: now,
      supersedesId: oldMemoryId,
    });
  }

  public listCampaignMemories(
    campaignId: string,
    opts?: { activeOnly?: boolean; subject?: string; limit?: number; filter?: FtsVisibilityFilter }
  ): CampaignMemoryRecord[] {
    const clauses = ['campaign_id = ?'];
    const params: Array<string | number> = [campaignId];
    const audience = memoryAudienceClause(opts?.filter);
    if (audience) {
      clauses.push(audience.sql);
      params.push(...audience.params);
    }
    if (opts?.activeOnly) {
      clauses.push('valid_to IS NULL');
    }
    if (opts?.subject) {
      clauses.push('LOWER(subject) = LOWER(?)');
      params.push(opts.subject);
    }
    const limit = opts?.limit ?? 100;
    params.push(limit);
    const rows = this.db
      .prepare(
        `SELECT * FROM campaign_memories WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC, rowid DESC LIMIT ?`
      )
      .all(...params);
    return rows.map((r) => this.mapMemoryRow(r));
  }

  public listCampaignMemoriesBySubjects(
    campaignId: string,
    terms: string[],
    limit = 10,
    includeSuperseded = true,
    filter?: FtsVisibilityFilter
  ): CampaignMemoryRecord[] {
    // O LIKE já ignora maiúsculas sem acento; baixar "Íris" aqui faria o nome deixar de bater com o banco.
    const cleanTerms = Array.from(new Set(terms.map((t) => t.trim()).filter((t) => t.length >= 3))).slice(0, 12);
    if (cleanTerms.length === 0) return [];
    const orClauses = cleanTerms
      .map(() => '(subject LIKE ? OR object LIKE ?)')
      .join(' OR ');
    const params: Array<string | number> = [campaignId];
    for (const term of cleanTerms) {
      params.push(`%${term}%`, `%${term}%`);
    }
    const supClause = includeSuperseded ? '' : ' AND valid_to IS NULL';
    const audience = memoryAudienceClause(filter);
    if (audience) params.push(...audience.params);
    params.push(limit);
    const rows = this.db
      .prepare(
        `SELECT * FROM campaign_memories
         WHERE campaign_id = ?${supClause} AND (${orClauses})${audience ? ` AND ${audience.sql}` : ''}
         ORDER BY importance DESC, created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(...params);
    return rows.map((r) => this.mapMemoryRow(r));
  }

  public searchCampaignMemoriesFts(
    campaignId: string,
    ftsQuery: string,
    limit = 8,
    filter?: FtsVisibilityFilter,
    accessContext?: AuthenticatedAccessContext
  ): Array<CampaignMemoryRecord & { score: number }> {
    const cid = assertCampaignId(campaignId);
    if (accessContext) {
      assertTrustedAccessContext(accessContext);
      if (accessContext.campaignId !== cid) {
        throw new Error('ACCESS_CONTEXT_CAMPAIGN_MISMATCH');
      }
    }
    if (!ftsQuery.trim()) return [];
    try {
      const clauses = ['campaign_memories_fts MATCH ?', 'f.campaign_id = ?', 'm.campaign_id = ?'];
      const params: Array<string | number> = [ftsQuery, cid, cid];
      if (accessContext) {
        if (accessContext.principal.type === 'anonymous') {
          clauses.push("m.visibility = 'public'");
        } else if (accessContext.principal.type === 'player') {
          const nonPrivate = accessContext.allowedAudiences.filter((v) => v !== 'private' && v !== 'gm_only');
          const visParts: string[] = [];
          if (nonPrivate.length > 0) {
            visParts.push(`m.visibility IN (${nonPrivate.map(() => '?').join(',')})`);
            params.push(...nonPrivate);
          }
          const charIds = accessContext.principal.controlledCharacterIds;
          const charPlaceholders = charIds.map(() => '?').join(',');
          if (charIds.length > 0) {
            visParts.push(
              `(m.visibility = 'private' AND ((m.recipient_principal_type = 'player' AND m.recipient_principal_id = ?) OR (m.recipient_principal_type = 'character' AND m.recipient_principal_id IN (${charPlaceholders}))))`
            );
            params.push(accessContext.principal.playerId, ...charIds);
          } else {
            visParts.push(
              "(m.visibility = 'private' AND m.recipient_principal_type = 'player' AND m.recipient_principal_id = ?)"
            );
            params.push(accessContext.principal.playerId);
          }
          clauses.push(`(${visParts.join(' OR ')})`);
        } else if (!hasCampaignCapability(accessContext, CAMPAIGN_CAPABILITIES.READ_SECRETS)) {
          clauses.push("m.visibility = 'public'");
        }
      } else {
        const audience = memoryAudienceClause(filter, 'm.');
        if (audience) {
          clauses.push(audience.sql);
          params.push(...audience.params);
        }
      }

      params.push(limit);
      const rows = this.db
        .prepare(
          `SELECT m.*, bm25(campaign_memories_fts) as score
           FROM campaign_memories_fts f
           JOIN campaign_memories m ON m.campaign_id = f.campaign_id AND m.id = f.memory_id
           WHERE ${clauses.join(' AND ')}
           ORDER BY score ASC, m.importance DESC
           LIMIT ?`
        )
        .all(...params);
      const mapped = rows.map((row) => {
        const plain = toPlain<{ score: number }>(row);
        return { ...this.mapMemoryRow(row), score: plain.score };
      });
      return accessContext ? mapped.filter((m) => canReadPrivateMemory(accessContext, m)) : mapped;
    } catch {
      return [];
    }
  }

  public searchEventsFts(
    campaignId: string,
    ftsQuery: string,
    limit = 8,
    filter?: FtsVisibilityFilter,
    /** Eventos que já estão no contexto: fora da busca, para não tomarem as vagas dos antigos. */
    excludeIds: string[] = [],
    /** terms: as outras palavras que a conferência anotou para cada cena. */
    index: 'events_fts' | 'event_terms_fts' = 'events_fts'
  ): Array<GameEvent & { score: number }> {
    const cid = assertCampaignId(campaignId);
    if (!ftsQuery.trim()) return [];
    try {
      const clauses = [`${index} MATCH ?`, 'f.campaign_id = ?', 'e.campaign_id = ?'];
      const params: Array<string | number> = [ftsQuery, cid, cid];
      const since = this.getCampaignSettings(cid).storySince;
      if (since) {
        clauses.push('e.created_at >= ?');
        params.push(since);
      }
      if (excludeIds.length > 0) {
        clauses.push('e.id NOT IN (SELECT value FROM json_each(?))');
        params.push(JSON.stringify(excludeIds));
      }

      if (filter && filter.allowedVisibilities.length > 0) {
        const nonPrivate = filter.allowedVisibilities.filter((v) => v !== 'private');
        const visParts: string[] = [];
        if (nonPrivate.length > 0) {
          visParts.push(`e.visibility IN (${nonPrivate.map(() => '?').join(',')})`);
          params.push(...nonPrivate);
        }
        if (filter.allowedVisibilities.includes('private')) {
          if (filter.targetPlayerId) {
            visParts.push("(e.visibility = 'private' AND e.target_player_id = ?)");
            params.push(filter.targetPlayerId);
          } else {
            visParts.push("e.visibility = 'private'");
          }
        }
        if (visParts.length > 0) {
          clauses.push(`(${visParts.join(' OR ')})`);
        }
      }

      params.push(limit);
      const rows = this.db
        .prepare(
          `SELECT e.*, bm25(${index}) as score
           FROM ${index} f
           JOIN events e ON e.campaign_id = f.campaign_id AND e.id = f.event_id
           WHERE ${clauses.join(' AND ')}
           ORDER BY score ASC, e.created_at DESC
           LIMIT ?`
        )
        .all(...params);
      return rows.map((row) => {
        const r = toPlain<{
          id: string;
          campaign_id: string;
          type: GameEvent['type'];
          visibility: GameEvent['visibility'];
          target_player_id: string | null;
          actor_name: string | null;
          content: string;
          metadata_json: string | null;
          created_at: string;
          score: number;
        }>(row);
        return {
          id: r.id,
          campaignId: r.campaign_id,
          type: r.type,
          visibility: r.visibility,
          targetPlayerId: r.target_player_id ?? undefined,
          actorName: r.actor_name ?? undefined,
          content: r.content,
          metadata: r.metadata_json ? JSON.parse(r.metadata_json) : undefined,
          createdAt: r.created_at,
          score: r.score,
        };
      });
    } catch {
      return [];
    }
  }

  /**
   * Reconstrução FTS5:
   * - Sem argumento: reconstrução integral de ambos os índices a partir das tabelas relacionais.
   * - Com campaignId: reconstrução seletiva (DELETE WHERE campaign_id = ? + INSERT na mesma transação; nunca usa comando 'rebuild' do FTS5).
   */
  public rebuildFtsIndexes(campaignId?: string): { eventsIndexed: number; memoriesIndexed: number } {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      let eventsIndexed = 0;
      let memoriesIndexed = 0;
      if (campaignId !== undefined) {
        const cid = assertCampaignId(campaignId);
        this.db.prepare('DELETE FROM events_fts WHERE campaign_id = ?').run(cid);
        this.db.prepare('DELETE FROM campaign_memories_fts WHERE campaign_id = ?').run(cid);
        const evRes = this.db
          .prepare(
            "INSERT INTO events_fts (content, actor_name, campaign_id, event_id) SELECT content, COALESCE(actor_name, ''), campaign_id, id FROM events WHERE campaign_id = ?"
          )
          .run(cid);
        const memRes = this.db
          .prepare(
            'INSERT INTO campaign_memories_fts (content, subject, aliases, campaign_id, memory_id) SELECT content, subject, aliases, campaign_id, id FROM campaign_memories WHERE campaign_id = ?'
          )
          .run(cid);
        eventsIndexed = Number(evRes.changes || 0);
        memoriesIndexed = Number(memRes.changes || 0);
      } else {
        this.db.exec('DELETE FROM events_fts');
        this.db.exec('DELETE FROM campaign_memories_fts');
        const evRes = this.db
          .prepare(
            "INSERT INTO events_fts (content, actor_name, campaign_id, event_id) SELECT content, COALESCE(actor_name, ''), campaign_id, id FROM events"
          )
          .run();
        const memRes = this.db
          .prepare(
            'INSERT INTO campaign_memories_fts (content, subject, aliases, campaign_id, memory_id) SELECT content, subject, aliases, campaign_id, id FROM campaign_memories'
          )
          .run();
        eventsIndexed = Number(evRes.changes || 0);
        memoriesIndexed = Number(memRes.changes || 0);
      }
      this.db.exec('COMMIT');
      return { eventsIndexed, memoriesIndexed };
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  public saveMemoryTelemetry(entry: MemoryRetrievalTelemetry): void {
    this.db
      .prepare('INSERT INTO memory_telemetry (id, campaign_id, payload_json, created_at) VALUES (?, ?, ?, ?)')
      .run(crypto.randomUUID(), entry.campaignId, JSON.stringify(entry), entry.timestamp);
  }

  public listMemoryTelemetry(campaignId: string, limit = 10): MemoryRetrievalTelemetry[] {
    const rows = this.db
      .prepare(
        'SELECT payload_json FROM memory_telemetry WHERE campaign_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?'
      )
      .all(campaignId, limit);
    return rows.map((row) => JSON.parse(toPlain<{ payload_json: string }>(row).payload_json) as MemoryRetrievalTelemetry);
  }

  // --- Registro de cada turno do Mestre ---
  /** Guarda os últimos turnos de cada mesa; os mais antigos saem sozinhos. */
  public saveTurnTrace(campaignId: string, trace: TurnTrace): void {
    const cid = assertCampaignId(campaignId);
    this.db
      .prepare('INSERT INTO turn_traces (id, campaign_id, created_at, outcome, data_json) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET outcome = excluded.outcome, data_json = excluded.data_json')
      .run(trace.turnId, cid, trace.startedAt, trace.outcome, JSON.stringify(trace));
    this.db
      .prepare(
        'DELETE FROM turn_traces WHERE campaign_id = ? AND id NOT IN (SELECT id FROM turn_traces WHERE campaign_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100)'
      )
      .run(cid, cid);
  }

  public listTurnTraces(campaignId: string, limit = 20): TurnTrace[] {
    return this.db
      .prepare('SELECT data_json FROM turn_traces WHERE campaign_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(campaignId, limit)
      .map((row) => JSON.parse(toPlain<{ data_json: string }>(row).data_json) as TurnTrace);
  }

  // --- AI Usage Logs ---
  public logAIUsage(log: Omit<AIUsageLog, 'id' | 'createdAt'>): void {
    const normalizedCampaignId = !log.campaignId || log.campaignId === 'global' ? null : log.campaignId;
    this.db
      .prepare(
        `INSERT INTO ai_usage_logs (id, campaign_id, provider, model, role, input_tokens, output_tokens, latency_ms, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        crypto.randomUUID(),
        normalizedCampaignId,
        log.provider,
        log.model,
        log.role,
        log.inputTokens,
        log.outputTokens,
        log.latencyMs,
        log.error ?? null,
        new Date().toISOString()
      );
  }

  public listAIUsageLogs(
    accessContext: AuthenticatedAccessContext | GlobalAdminAccessContext,
    limit = 50
  ): AIUsageLog[] {
    let rows: unknown[];
    if (accessContext.principal.type === 'global_admin') {
      assertTrustedGlobalAdminAccessContext(accessContext as GlobalAdminAccessContext);
      if (!hasGlobalCapability(accessContext as GlobalAdminAccessContext, GLOBAL_CAPABILITIES.READ_GLOBAL_USAGE_LOGS)) {
        throw new Error('FORBIDDEN_GLOBAL_USAGE_LOGS: capacidade system:read_global_usage_logs exigida.');
      }
      rows = this.db.prepare('SELECT * FROM ai_usage_logs ORDER BY created_at DESC LIMIT ?').all(limit);
    } else {
      const ctx = assertTrustedAccessContext(accessContext as AuthenticatedAccessContext);
      if (!hasCampaignCapability(ctx, CAMPAIGN_CAPABILITIES.READ_USAGE_LOGS)) {
        throw new Error('FORBIDDEN_CAMPAIGN_USAGE_LOGS: capacidade campaign:read_usage_logs exigida.');
      }
      rows = this.db
        .prepare('SELECT * FROM ai_usage_logs WHERE campaign_id = ? ORDER BY created_at DESC LIMIT ?')
        .all(ctx.campaignId, limit);
    }
    return rows.map((row) => {
      const r = toPlain<{
        id: string;
        campaign_id: string | null;
        provider: string;
        model: string;
        role: 'master' | 'fast';
        input_tokens: number;
        output_tokens: number;
        latency_ms: number;
        error: string | null;
        created_at: string;
      }>(row);
      return {
        id: r.id,
        campaignId: r.campaign_id ?? 'global',
        provider: r.provider,
        model: r.model,
        role: r.role,
        inputTokens: r.input_tokens,
        outputTokens: r.output_tokens,
        latencyMs: r.latency_ms,
        error: r.error ?? undefined,
        createdAt: r.created_at,
      };
    });
  }
}
