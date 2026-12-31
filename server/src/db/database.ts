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
} from '@rpg/shared';
import type { MemoryRetrievalTelemetry } from '../memory/telemetry.js';

export type CampaignMemoryType = 'working' | 'episodic' | 'semantic' | 'relational' | 'procedural';
export type CampaignMemoryStatus = 'confirmed' | 'reported' | 'rumor' | 'belief' | 'hypothesis' | 'contested';
export type CampaignMemoryVisibility = 'public' | 'party' | 'private' | 'gm_only';

export interface FtsVisibilityFilter {
  allowedVisibilities: Array<'public' | 'party' | 'private' | 'gm_only'>;
  targetPlayerId?: string;
  knownByToken?: string;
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
}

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

export class GameDatabase {
  public db: DatabaseSyncType;

  constructor(dbPath: string = path.join(process.cwd(), 'data', 'rpg.db')) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
  }

  public close(): void {
    this.db.close();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS campaigns (
        id TEXT PRIMARY KEY,
        room_code TEXT UNIQUE NOT NULL,
        title TEXT NOT NULL,
        theme TEXT NOT NULL DEFAULT 'Fantasia Sombria',
        phase TEXT NOT NULL DEFAULT 'session_zero',
        current_scene TEXT NOT NULL DEFAULT 'Prólogo — A Taverna do Crepúsculo',
        atmosphere TEXT NOT NULL DEFAULT 'Misteriosa e acolhedora',
        objectives_json TEXT NOT NULL DEFAULT '[]',
        tension_level INTEGER NOT NULL DEFAULT 1,
        scene_image_url TEXT,
        scene_image_prompt TEXT,
        suggested_actions_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS campaign_secrets (
        campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
        world_bible TEXT NOT NULL DEFAULT '',
        narrative_plan_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS players (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        session_token TEXT NOT NULL,
        online INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS characters (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        data_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS entities (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        data_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS world_maps (
        campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
        data_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tactical_maps (
        campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
        data_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS combats (
        campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
        data_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS dice_requests (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        data_json TEXT NOT NULL,
        resolved INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        visibility TEXT NOT NULL,
        target_player_id TEXT,
        actor_name TEXT,
        content TEXT NOT NULL,
        metadata_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memory_summaries (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        summary TEXT NOT NULL,
        up_to_event_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ai_usage_logs (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        role TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ai_key_pool (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        label TEXT NOT NULL,
        api_key TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        cooldown_until TEXT,
        total_requests INTEGER NOT NULL DEFAULT 0,
        total_errors INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        last_used_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS campaign_memories (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        memory_type TEXT NOT NULL,
        subject TEXT NOT NULL,
        predicate TEXT NOT NULL,
        object TEXT NOT NULL,
        aliases TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'confirmed',
        source_event_ids_json TEXT NOT NULL DEFAULT '[]',
        visibility TEXT NOT NULL DEFAULT 'public',
        known_by_json TEXT NOT NULL DEFAULT '[]',
        importance REAL NOT NULL DEFAULT 0.5,
        confidence REAL NOT NULL DEFAULT 1.0,
        valid_from TEXT NOT NULL,
        valid_to TEXT,
        supersedes_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_campaign_memories_camp ON campaign_memories(campaign_id, valid_to);
      CREATE INDEX IF NOT EXISTS idx_campaign_memories_subject ON campaign_memories(campaign_id, subject);

      CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(
        content,
        actor_name,
        campaign_id UNINDEXED,
        event_id UNINDEXED
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS campaign_memories_fts USING fts5(
        content,
        subject,
        aliases,
        campaign_id UNINDEXED,
        memory_id UNINDEXED
      );

      CREATE TABLE IF NOT EXISTS memory_telemetry (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_telemetry_camp ON memory_telemetry(campaign_id, created_at);
    `);

    // Backfill events_fts if migrating an existing DB with prior events
    try {
      const ftsCount = toPlain<{ cnt: number }>(this.db.prepare('SELECT COUNT(*) as cnt FROM events_fts').get()).cnt;
      if (ftsCount === 0) {
        const existingEvents = this.db.prepare('SELECT id, campaign_id, actor_name, content FROM events').all();
        const ins = this.db.prepare(
          'INSERT INTO events_fts (content, actor_name, campaign_id, event_id) VALUES (?, ?, ?, ?)'
        );
        for (const row of existingEvents) {
          const e = toPlain<{ id: string; campaign_id: string; actor_name: string | null; content: string }>(row);
          ins.run(e.content, e.actor_name ?? '', e.campaign_id, e.id);
        }
      }
    } catch {
      // Non-fatal
    }

    // Safe migrations for existing databases
    const migrations = [
      "ALTER TABLE campaigns ADD COLUMN public_briefing TEXT DEFAULT ''",
      "ALTER TABLE campaigns ADD COLUMN content_limits TEXT DEFAULT ''",
      'ALTER TABLE players ADD COLUMN ready INTEGER NOT NULL DEFAULT 0',
    ];
    for (const sql of migrations) {
      try {
        this.db.exec(sql);
      } catch {
        // Column already exists
      }
    }
  }

  // --- App Config ---
  public getInternalAIConfig(): InternalAIConfig {
    const rows = this.db.prepare('SELECT key, value FROM app_config').all();
    const map: Record<string, string> = {};
    for (const r of rows) {
      const p = toPlain<{ key: string; value: string }>(r);
      map[p.key] = p.value;
    }
    return {
      defaultProvider: (map.defaultProvider as AIProviderName) || 'mock',
      masterModel: map.masterModel || 'gemini-3.5-flash-lite',
      fastModel: map.fastModel || 'gemini-3.5-flash-lite',
      openaiBaseUrl: map.openaiBaseUrl || 'https://api.openai.com/v1',
      nvidiaBaseUrl: map.nvidiaBaseUrl || 'https://integrate.api.nvidia.com/v1',
      openaiKey: map.openaiKey || '',
      geminiKey: map.geminiKey || '',
      anthropicKey: map.anthropicKey || '',
      imageProvider: (map.imageProvider as ImageProviderName) || 'pollinations',
      comfyuiUrl: map.comfyuiUrl || 'http://127.0.0.1:8188',
      comfyuiCheckpoint: map.comfyuiCheckpoint || '',
      voiceProvider:
        (map.voiceProvider as VoiceProviderName) || (map.geminiKey ? 'gemini' : 'edge'),
      voiceName: map.voiceName || (map.geminiKey ? 'Charon' : 'en-US-AndrewMultilingualNeural'),
      voiceRate: map.voiceRate || '+0%',
      voiceStyle: map.voiceStyle || 'mystery',
      showSuggestedActions: map.showSuggestedActions !== 'false',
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

  private generateRoomCode(): string {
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
    this.db.prepare('DELETE FROM ai_usage_logs WHERE campaign_id = ?').run(campaignId);
    const res = this.db.prepare('DELETE FROM campaigns WHERE id = ?').run(campaignId);
    return Number(res.changes || 0) > 0;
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
      sceneImageUrl: string;
      sceneImagePrompt: string;
      suggestedActions: string[];
    }>
  ): void {
    const current = this.getCampaignById(campaignId);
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
        pendingConsequences: parsedPlan.pendingConsequences || [],
        openMysteries: parsedPlan.openMysteries || [],
        discoveredClues: parsedPlan.discoveredClues || [],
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
    const rows = this.db.prepare('SELECT * FROM players WHERE campaign_id = ? ORDER BY created_at ASC').all(campaignId);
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

  public setPlayerOnline(playerId: string, online: boolean): void {
    this.db.prepare('UPDATE players SET online = ? WHERE id = ?').run(online ? 1 : 0, playerId);
  }

  public setPlayerReady(playerId: string, ready: boolean): void {
    this.db.prepare('UPDATE players SET ready = ? WHERE id = ?').run(ready ? 1 : 0, playerId);
  }

  // --- Characters ---
  public saveCharacter(character: Character): void {
    this.db
      .prepare(
        'INSERT INTO characters (id, campaign_id, player_id, data_json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json'
      )
      .run(character.id, character.campaignId, character.playerId, JSON.stringify(character));
  }

  public getCharacterByPlayerId(campaignId: string, playerId: string): Character | undefined {
    const row = this.db
      .prepare('SELECT data_json FROM characters WHERE campaign_id = ? AND player_id = ?')
      .get(campaignId, playerId);
    if (!row) return undefined;
    const r = toPlain<{ data_json: string }>(row);
    return JSON.parse(r.data_json) as Character;
  }

  public getCharacterById(id: string): Character | undefined {
    const row = this.db.prepare('SELECT data_json FROM characters WHERE id = ?').get(id);
    if (!row) return undefined;
    const r = toPlain<{ data_json: string }>(row);
    return JSON.parse(r.data_json) as Character;
  }

  public listCharacters(campaignId: string): Character[] {
    const rows = this.db.prepare('SELECT data_json FROM characters WHERE campaign_id = ?').all(campaignId);
    return rows.map((row) => JSON.parse(toPlain<{ data_json: string }>(row).data_json) as Character);
  }

  // --- NPCs / Entities ---
  public saveNPC(npc: NPCEntity): void {
    this.db
      .prepare(
        'INSERT INTO entities (id, campaign_id, data_json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json'
      )
      .run(npc.id, npc.campaignId, JSON.stringify(npc));
  }

  public listNPCs(campaignId: string): NPCEntity[] {
    const rows = this.db.prepare('SELECT data_json FROM entities WHERE campaign_id = ?').all(campaignId);
    return rows.map((row) => JSON.parse(toPlain<{ data_json: string }>(row).data_json) as NPCEntity);
  }

  // --- Maps & Combat ---
  public getWorldMap(campaignId: string): WorldMapState {
    const row = this.db.prepare('SELECT data_json FROM world_maps WHERE campaign_id = ?').get(campaignId);
    if (!row) {
      return { title: 'Mapa da Campanha', theme: '', nodes: [], routes: [] };
    }
    return JSON.parse(toPlain<{ data_json: string }>(row).data_json) as WorldMapState;
  }

  public saveWorldMap(campaignId: string, map: WorldMapState): void {
    this.db
      .prepare(
        'INSERT INTO world_maps (campaign_id, data_json) VALUES (?, ?) ON CONFLICT(campaign_id) DO UPDATE SET data_json = excluded.data_json'
      )
      .run(campaignId, JSON.stringify(map));
  }

  public getTacticalMap(campaignId: string): TacticalMapState | undefined {
    const row = this.db.prepare('SELECT data_json FROM tactical_maps WHERE campaign_id = ?').get(campaignId);
    if (!row) return undefined;
    return JSON.parse(toPlain<{ data_json: string }>(row).data_json) as TacticalMapState;
  }

  public saveTacticalMap(campaignId: string, map: TacticalMapState): void {
    this.db
      .prepare(
        'INSERT INTO tactical_maps (campaign_id, data_json) VALUES (?, ?) ON CONFLICT(campaign_id) DO UPDATE SET data_json = excluded.data_json'
      )
      .run(campaignId, JSON.stringify(map));
  }

  public getCombat(campaignId: string): CombatState | undefined {
    const row = this.db.prepare('SELECT data_json FROM combats WHERE campaign_id = ?').get(campaignId);
    if (!row) return undefined;
    return JSON.parse(toPlain<{ data_json: string }>(row).data_json) as CombatState;
  }

  public saveCombat(campaignId: string, combat: CombatState): void {
    this.db
      .prepare(
        'INSERT INTO combats (campaign_id, data_json) VALUES (?, ?) ON CONFLICT(campaign_id) DO UPDATE SET data_json = excluded.data_json'
      )
      .run(campaignId, JSON.stringify(combat));
  }

  // --- Dice Requests ---
  public saveDiceRequest(req: DiceRollRequest): void {
    this.db
      .prepare(
        'INSERT INTO dice_requests (id, campaign_id, data_json, resolved) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json, resolved = excluded.resolved'
      )
      .run(req.id, req.campaignId, JSON.stringify(req), req.resolved ? 1 : 0);
  }

  public getDiceRequest(id: string): DiceRollRequest | undefined {
    const row = this.db.prepare('SELECT data_json FROM dice_requests WHERE id = ?').get(id);
    if (!row) return undefined;
    return JSON.parse(toPlain<{ data_json: string }>(row).data_json) as DiceRollRequest;
  }

  public listPendingDiceRequests(campaignId: string): DiceRollRequest[] {
    const rows = this.db
      .prepare('SELECT data_json FROM dice_requests WHERE campaign_id = ? AND resolved = 0')
      .all(campaignId);
    return rows.map((row) => JSON.parse(toPlain<{ data_json: string }>(row).data_json) as DiceRollRequest);
  }

  // --- Events & Memory Summaries ---
  public addEvent(event: Omit<GameEvent, 'id' | 'createdAt'> & { id?: string; createdAt?: string }): GameEvent {
    const full: GameEvent = {
      id: event.id || crypto.randomUUID(),
      campaignId: event.campaignId,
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
    try {
      this.db
        .prepare('INSERT INTO events_fts (content, actor_name, campaign_id, event_id) VALUES (?, ?, ?, ?)')
        .run(full.content, full.actorName ?? '', full.campaignId, full.id);
    } catch {
      // Non-fatal
    }
    return full;
  }

  public listEvents(campaignId: string, limit = 100): GameEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM events WHERE campaign_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(campaignId, limit);
    return rows
      .map((row) => {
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
      })
      .reverse();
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

  public listMemorySummaries(campaignId: string, limit = 5): { id: string; summary: string; createdAt: string }[] {
    const rows = this.db
      .prepare('SELECT id, summary, created_at FROM memory_summaries WHERE campaign_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(campaignId, limit);
    return rows
      .map((row) => {
        const r = toPlain<{ id: string; summary: string; created_at: string }>(row);
        return { id: r.id, summary: r.summary, createdAt: r.created_at };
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
    const now = new Date().toISOString();
    const rec: CampaignMemoryRecord = {
      ...input,
      id: input.id || crypto.randomUUID(),
      validFrom: input.validFrom || now,
      createdAt: input.createdAt || now,
    };
    this.db
      .prepare(
        `INSERT INTO campaign_memories (
          id, campaign_id, memory_type, subject, predicate, object, aliases, content,
          status, source_event_ids_json, visibility, known_by_json, importance, confidence,
          valid_from, valid_to, supersedes_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        rec.importance ?? 0.5,
        rec.confidence ?? 1.0,
        rec.validFrom,
        rec.validTo ?? null,
        rec.supersedesId ?? null,
        rec.createdAt
      );
    try {
      this.db
        .prepare(
          'INSERT INTO campaign_memories_fts (content, subject, aliases, campaign_id, memory_id) VALUES (?, ?, ?, ?, ?)'
        )
        .run(rec.content, rec.subject, rec.aliases || '', rec.campaignId, rec.id);
    } catch {
      // Non-fatal
    }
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
    opts?: { activeOnly?: boolean; subject?: string; limit?: number }
  ): CampaignMemoryRecord[] {
    const clauses = ['campaign_id = ?'];
    const params: Array<string | number> = [campaignId];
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
    includeSuperseded = true
  ): CampaignMemoryRecord[] {
    const cleanTerms = Array.from(
      new Set(terms.map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 3))
    ).slice(0, 12);
    if (cleanTerms.length === 0) return [];
    const orClauses = cleanTerms
      .map(() => '(LOWER(subject) LIKE ? OR LOWER(object) LIKE ?)')
      .join(' OR ');
    const params: Array<string | number> = [campaignId];
    for (const term of cleanTerms) {
      params.push(`%${term}%`, `%${term}%`);
    }
    const supClause = includeSuperseded ? '' : ' AND valid_to IS NULL';
    params.push(limit);
    const rows = this.db
      .prepare(
        `SELECT * FROM campaign_memories
         WHERE campaign_id = ?${supClause} AND (${orClauses})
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
    filter?: FtsVisibilityFilter
  ): Array<CampaignMemoryRecord & { score: number }> {
    if (!ftsQuery.trim()) return [];
    try {
      const clauses = ['campaign_memories_fts MATCH ?', 'f.campaign_id = ?'];
      const params: Array<string | number> = [ftsQuery, campaignId];

      if (filter && filter.allowedVisibilities.length > 0) {
        const nonPrivate = filter.allowedVisibilities.filter((v) => v !== 'private');
        const visParts: string[] = [];
        if (nonPrivate.length > 0) {
          visParts.push(`m.visibility IN (${nonPrivate.map(() => '?').join(',')})`);
          params.push(...nonPrivate);
        }
        if (filter.allowedVisibilities.includes('private')) {
          const privChecks: string[] = [];
          if (filter.targetPlayerId) {
            privChecks.push('m.known_by_json LIKE ?');
            params.push(`%${filter.targetPlayerId}%`);
          }
          if (filter.knownByToken) {
            privChecks.push('LOWER(m.known_by_json) LIKE ?');
            params.push(`%${filter.knownByToken.toLowerCase()}%`);
          }
          if (privChecks.length > 0) {
            visParts.push(`(m.visibility = 'private' AND (${privChecks.join(' OR ')}))`);
          } else {
            visParts.push("m.visibility = 'private'");
          }
        }
        if (visParts.length > 0) {
          clauses.push(`(${visParts.join(' OR ')})`);
        }
      }

      params.push(limit);
      const rows = this.db
        .prepare(
          `SELECT m.*, bm25(campaign_memories_fts) as score
           FROM campaign_memories_fts f
           JOIN campaign_memories m ON m.id = f.memory_id
           WHERE ${clauses.join(' AND ')}
           ORDER BY score ASC, m.importance DESC
           LIMIT ?`
        )
        .all(...params);
      return rows.map((row) => {
        const plain = toPlain<{ score: number }>(row);
        return { ...this.mapMemoryRow(row), score: plain.score };
      });
    } catch {
      return [];
    }
  }

  public searchEventsFts(
    campaignId: string,
    ftsQuery: string,
    limit = 8,
    filter?: FtsVisibilityFilter
  ): Array<GameEvent & { score: number }> {
    if (!ftsQuery.trim()) return [];
    try {
      const clauses = ['events_fts MATCH ?', 'f.campaign_id = ?'];
      const params: Array<string | number> = [ftsQuery, campaignId];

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
          `SELECT e.*, bm25(events_fts) as score
           FROM events_fts f
           JOIN events e ON e.id = f.event_id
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

  // --- AI Usage Logs ---
  public logAIUsage(log: Omit<AIUsageLog, 'id' | 'createdAt'>): void {
    this.db
      .prepare(
        `INSERT INTO ai_usage_logs (id, campaign_id, provider, model, role, input_tokens, output_tokens, latency_ms, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        crypto.randomUUID(),
        log.campaignId,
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

  public listAIUsageLogs(limit = 50): AIUsageLog[] {
    const rows = this.db.prepare('SELECT * FROM ai_usage_logs ORDER BY created_at DESC LIMIT ?').all(limit);
    return rows.map((row) => {
      const r = toPlain<{
        id: string;
        campaign_id: string;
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
        campaignId: r.campaign_id,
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

  // --- Backup ---
  public exportCampaignBackup(campaignId: string): Record<string, unknown> {
    return {
      exportedAt: new Date().toISOString(),
      campaign: this.getCampaignById(campaignId),
      secrets: this.getCampaignSecrets(campaignId),
      players: this.listPlayers(campaignId),
      characters: this.listCharacters(campaignId),
      npcs: this.listNPCs(campaignId),
      worldMap: this.getWorldMap(campaignId),
      tacticalMap: this.getTacticalMap(campaignId),
      combat: this.getCombat(campaignId),
      events: this.listEvents(campaignId, 2000),
      summaries: this.listMemorySummaries(campaignId, 50),
    };
  }
}
