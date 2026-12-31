import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
import {
  clearMigrationStateMarker,
  computeFileSha256,
  ExclusiveFileLock,
  getMigrateLockPath,
  getWriterLockPath,
  readAndValidateMigrationMarker,
  writeMigrationStateMarker,
} from './locks.js';

export const PHASE_B_MIGRATION_VERSION = 1;
export const PHASE_B_MIGRATION_NAME = '001_phase_b_composite_keys';

/**
 * DDL canônico da Fase B (usado em bancos novos e como destino da migração 001).
 * Mantido determinístico para cálculo de checksum SHA-256.
 */
export const PHASE_B_TARGET_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  checksum TEXT NOT NULL
);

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
  created_at TEXT NOT NULL,
  public_briefing TEXT DEFAULT '',
  content_limits TEXT DEFAULT '',
  campaign_generation INTEGER NOT NULL DEFAULT 1,
  lifecycle_state TEXT NOT NULL DEFAULT 'active' CHECK (lifecycle_state IN ('active', 'resetting', 'deleting'))
);

CREATE TABLE IF NOT EXISTS campaign_secrets (
  campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
  world_bible TEXT NOT NULL DEFAULT '',
  narrative_plan_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS players (
  id TEXT NOT NULL,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  session_token TEXT NOT NULL,
  online INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  ready INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (campaign_id, id),
  UNIQUE (campaign_id, session_token)
);

CREATE TABLE IF NOT EXISTS characters (
  id TEXT NOT NULL,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY (campaign_id, id),
  FOREIGN KEY (campaign_id, player_id) REFERENCES players(campaign_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS entities (
  id TEXT NOT NULL,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  data_json TEXT NOT NULL,
  PRIMARY KEY (campaign_id, id)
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
  id TEXT NOT NULL,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  data_json TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (campaign_id, id)
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT NOT NULL,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  visibility TEXT NOT NULL,
  target_player_id TEXT,
  actor_name TEXT,
  content TEXT NOT NULL,
  metadata_json TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (campaign_id, id),
  FOREIGN KEY (campaign_id, target_player_id) REFERENCES players(campaign_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS memory_summaries (
  id TEXT NOT NULL,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  summary TEXT NOT NULL,
  up_to_event_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (campaign_id, id),
  FOREIGN KEY (campaign_id, up_to_event_id) REFERENCES events(campaign_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS ai_usage_logs (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  role TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_camp ON ai_usage_logs(campaign_id, created_at);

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
  id TEXT NOT NULL,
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
  recipient_principal_type TEXT NULL CHECK (recipient_principal_type IS NULL OR recipient_principal_type IN ('player', 'character', 'npc')),
  recipient_principal_id TEXT NULL,
  importance REAL NOT NULL DEFAULT 0.5,
  confidence REAL NOT NULL DEFAULT 1.0,
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  supersedes_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (campaign_id, id),
  FOREIGN KEY (campaign_id, supersedes_id) REFERENCES campaign_memories(campaign_id, id) ON DELETE RESTRICT,
  CHECK (visibility != 'private' OR (recipient_principal_type IS NOT NULL AND recipient_principal_id IS NOT NULL AND length(trim(recipient_principal_id)) > 0))
);

CREATE INDEX IF NOT EXISTS idx_campaign_memories_camp ON campaign_memories(campaign_id, valid_to);
CREATE INDEX IF NOT EXISTS idx_campaign_memories_subject ON campaign_memories(campaign_id, subject);

CREATE TABLE IF NOT EXISTS memory_telemetry (
  id TEXT NOT NULL,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (campaign_id, id)
);
CREATE INDEX IF NOT EXISTS idx_memory_telemetry_camp ON memory_telemetry(campaign_id, created_at);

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

CREATE TRIGGER IF NOT EXISTS trg_events_fts_insert AFTER INSERT ON events BEGIN
  INSERT INTO events_fts (content, actor_name, campaign_id, event_id)
  VALUES (NEW.content, COALESCE(NEW.actor_name, ''), NEW.campaign_id, NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS trg_events_fts_update AFTER UPDATE ON events BEGIN
  DELETE FROM events_fts WHERE campaign_id = OLD.campaign_id AND event_id = OLD.id;
  INSERT INTO events_fts (content, actor_name, campaign_id, event_id)
  VALUES (NEW.content, COALESCE(NEW.actor_name, ''), NEW.campaign_id, NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS trg_events_fts_delete AFTER DELETE ON events BEGIN
  DELETE FROM events_fts WHERE campaign_id = OLD.campaign_id AND event_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_campaign_memories_fts_insert AFTER INSERT ON campaign_memories BEGIN
  INSERT INTO campaign_memories_fts (content, subject, aliases, campaign_id, memory_id)
  VALUES (NEW.content, NEW.subject, NEW.aliases, NEW.campaign_id, NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS trg_campaign_memories_fts_update AFTER UPDATE ON campaign_memories BEGIN
  DELETE FROM campaign_memories_fts WHERE campaign_id = OLD.campaign_id AND memory_id = OLD.id;
  INSERT INTO campaign_memories_fts (content, subject, aliases, campaign_id, memory_id)
  VALUES (NEW.content, NEW.subject, NEW.aliases, NEW.campaign_id, NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS trg_campaign_memories_fts_delete AFTER DELETE ON campaign_memories BEGIN
  DELETE FROM campaign_memories_fts WHERE campaign_id = OLD.campaign_id AND memory_id = OLD.id;
END;
`;

export function computePhaseBMigrationChecksum(): string {
  return crypto.createHash('sha256').update(PHASE_B_TARGET_SCHEMA_SQL, 'utf8').digest('hex');
}

export class MigrationPrecheckError extends Error {
  constructor(
    message: string,
    public readonly details: Record<string, unknown>
  ) {
    super(message);
    this.name = 'MigrationPrecheckError';
  }
}

export interface MigrationPrecheckReport {
  tableCounts: Record<string, number>;
  structuralOrphans: Record<string, number>;
  sanitizableOptionalRefs: Record<string, number>;
  privateMemoriesWithoutRecipient: Array<{ campaignId: string; memoryId: string; reason: string }>;
  invalidUsageLogCampaignIds: number;
  globalUsageLogMarkers: number;
}

function tableExists(db: DatabaseSyncType, name: string): boolean {
  const row = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) as Record<string, unknown> | undefined;
  return Boolean(row);
}

function getTableColumns(db: DatabaseSyncType, name: string): string[] {
  if (!tableExists(db, name)) return [];
  const rows = db.prepare(`PRAGMA table_xinfo(${JSON.stringify(name)})`).all() as Array<{ name: string }>;
  return rows.map((r) => r.name);
}

export function runMigrationPrecheck(db: DatabaseSyncType): MigrationPrecheckReport {
  const allTables = [
    'campaigns',
    'campaign_secrets',
    'players',
    'characters',
    'entities',
    'world_maps',
    'tactical_maps',
    'combats',
    'dice_requests',
    'events',
    'memory_summaries',
    'ai_usage_logs',
    'app_config',
    'ai_key_pool',
    'campaign_memories',
    'memory_telemetry',
  ];

  const tableCounts: Record<string, number> = {};
  for (const t of allTables) {
    tableCounts[t] = tableExists(db, t)
      ? Number((db.prepare(`SELECT COUNT(*) as c FROM ${t}`).get() as { c: number }).c)
      : 0;
  }

  const structuralOrphans: Record<string, number> = {};
  const checkCount = (key: string, table: string, sql: string) => {
    if (!tableExists(db, table)) {
      structuralOrphans[key] = 0;
      return;
    }
    const c = Number((db.prepare(sql).get() as { c: number }).c);
    structuralOrphans[key] = c;
  };

  checkCount('players_no_campaign', 'players', 'SELECT COUNT(*) as c FROM players WHERE campaign_id NOT IN (SELECT id FROM campaigns)');
  checkCount('characters_no_campaign', 'characters', 'SELECT COUNT(*) as c FROM characters WHERE campaign_id NOT IN (SELECT id FROM campaigns)');
  checkCount(
    'characters_no_player_same_camp',
    'characters',
    'SELECT COUNT(*) as c FROM characters ch WHERE NOT EXISTS (SELECT 1 FROM players p WHERE p.campaign_id = ch.campaign_id AND p.id = ch.player_id)'
  );
  checkCount('entities_no_campaign', 'entities', 'SELECT COUNT(*) as c FROM entities WHERE campaign_id NOT IN (SELECT id FROM campaigns)');
  checkCount('dice_requests_no_campaign', 'dice_requests', 'SELECT COUNT(*) as c FROM dice_requests WHERE campaign_id NOT IN (SELECT id FROM campaigns)');
  checkCount('events_no_campaign', 'events', 'SELECT COUNT(*) as c FROM events WHERE campaign_id NOT IN (SELECT id FROM campaigns)');
  checkCount('memory_summaries_no_campaign', 'memory_summaries', 'SELECT COUNT(*) as c FROM memory_summaries WHERE campaign_id NOT IN (SELECT id FROM campaigns)');
  checkCount('campaign_memories_no_campaign', 'campaign_memories', 'SELECT COUNT(*) as c FROM campaign_memories WHERE campaign_id NOT IN (SELECT id FROM campaigns)');
  checkCount('memory_telemetry_no_campaign', 'memory_telemetry', 'SELECT COUNT(*) as c FROM memory_telemetry WHERE campaign_id NOT IN (SELECT id FROM campaigns)');

  const sanitizableOptionalRefs: Record<string, number> = {
    events_invalid_target_player: tableExists(db, 'events')
      ? Number(
          (
            db
              .prepare(
                'SELECT COUNT(*) as c FROM events e WHERE e.target_player_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM players p WHERE p.campaign_id = e.campaign_id AND p.id = e.target_player_id)'
              )
              .get() as { c: number }
          ).c
        )
      : 0,
    memory_summaries_invalid_event: tableExists(db, 'memory_summaries')
      ? Number(
          (
            db
              .prepare(
                'SELECT COUNT(*) as c FROM memory_summaries m WHERE m.up_to_event_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM events e WHERE e.campaign_id = m.campaign_id AND e.id = m.up_to_event_id)'
              )
              .get() as { c: number }
          ).c
        )
      : 0,
    campaign_memories_invalid_supersedes: tableExists(db, 'campaign_memories')
      ? Number(
          (
            db
              .prepare(
                'SELECT COUNT(*) as c FROM campaign_memories m WHERE m.supersedes_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM campaign_memories p WHERE p.campaign_id = m.campaign_id AND p.id = m.supersedes_id)'
              )
              .get() as { c: number }
          ).c
        )
      : 0,
  };

  let privateMemoriesWithoutRecipient: Array<{ campaignId: string; memoryId: string; reason: string }> = [];
  if (tableExists(db, 'campaign_memories')) {
    const cols = getTableColumns(db, 'campaign_memories');
    const hasRecipientCols = cols.includes('recipient_principal_type') && cols.includes('recipient_principal_id');
    const rows = hasRecipientCols
      ? (db
          .prepare(
            "SELECT id, campaign_id FROM campaign_memories WHERE visibility = 'private' AND (recipient_principal_type IS NULL OR recipient_principal_id IS NULL OR length(trim(recipient_principal_id)) = 0)"
          )
          .all() as Array<{ id: string; campaign_id: string }>)
      : (db
          .prepare("SELECT id, campaign_id FROM campaign_memories WHERE visibility = 'private'")
          .all() as Array<{ id: string; campaign_id: string }>);
    privateMemoriesWithoutRecipient = rows.map((r) => ({
      campaignId: r.campaign_id,
      memoryId: r.id,
      reason: 'LEGACY_PRIVATE_MEMORY_MISSING_RECIPIENT',
    }));
  }

  let globalUsageLogMarkers = 0;
  let invalidUsageLogCampaignIds = 0;
  if (tableExists(db, 'ai_usage_logs')) {
    globalUsageLogMarkers = Number(
      (db.prepare("SELECT COUNT(*) as c FROM ai_usage_logs WHERE campaign_id = 'global'").get() as { c: number }).c
    );
    invalidUsageLogCampaignIds = Number(
      (
        db
          .prepare(
            "SELECT COUNT(*) as c FROM ai_usage_logs WHERE campaign_id IS NOT NULL AND campaign_id != 'global' AND campaign_id NOT IN (SELECT id FROM campaigns)"
          )
          .get() as { c: number }
      ).c
    );
  }

  return {
    tableCounts,
    structuralOrphans,
    sanitizableOptionalRefs,
    privateMemoriesWithoutRecipient,
    invalidUsageLogCampaignIds,
    globalUsageLogMarkers,
  };
}

export function isPhaseBMigrationApplied(db: DatabaseSyncType): boolean {
  if (!tableExists(db, 'schema_migrations')) return false;
  const row = db
    .prepare('SELECT version, checksum FROM schema_migrations WHERE version = ?')
    .get(PHASE_B_MIGRATION_VERSION) as { version: number; checksum: string } | undefined;
  if (!row) return false;
  const expectedChecksum = computePhaseBMigrationChecksum();
  if (row.checksum !== expectedChecksum) {
    throw new Error(
      `SCHEMA_MIGRATION_CHECKSUM_MISMATCH: esperado=${expectedChecksum}, encontrado=${row.checksum}. Inicialização abortada.`
    );
  }
  return true;
}

/**
 * Executa a migração 001 na conexão já aberta (para `:memory:` ou arquivo staging).
 * Respeita o protocolo de 11 etapas da Spec 014:
 * PRAGMA foreign_keys = OFF fora de transação -> BEGIN IMMEDIATE -> reconstrução -> PRAGMA foreign_key_check pré-COMMIT -> paridade -> COMMIT -> PRAGMA foreign_keys = ON.
 */
export function applyPhaseBMigrationInConnection(
  db: DatabaseSyncType,
  options?: { injectPreCommitFailure?: boolean; injectPostCommitFailure?: boolean }
): MigrationPrecheckReport {
  if (isPhaseBMigrationApplied(db)) {
    return runMigrationPrecheck(db);
  }

  // Se banco ainda não tem nem tabela campaigns, criar schema limpo da Fase B direto
  if (!tableExists(db, 'campaigns')) {
    db.exec('PRAGMA foreign_keys = ON');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(PHASE_B_TARGET_SCHEMA_SQL);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at, checksum) VALUES (?, ?, ?, ?)')
        .run(PHASE_B_MIGRATION_VERSION, PHASE_B_MIGRATION_NAME, new Date().toISOString(), computePhaseBMigrationChecksum());
      const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
      if (fkViolations.length > 0) {
        throw new Error(`FOREIGN_KEY_CHECK_FAILED_PRE_COMMIT: ${JSON.stringify(fkViolations)}`);
      }
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Já revertida
      }
      throw err;
    }
    return runMigrationPrecheck(db);
  }

  const precheck = runMigrationPrecheck(db);
  const totalStructuralOrphans = Object.values(precheck.structuralOrphans).reduce((a, b) => a + b, 0);
  if (totalStructuralOrphans > 0 || precheck.invalidUsageLogCampaignIds > 0) {
    throw new MigrationPrecheckError(
      'MIGRATION_PRECHECK_BLOCKED: órfãos estruturais ou campaign_id inválido detectados.',
      { structuralOrphans: precheck.structuralOrphans, invalidUsageLogCampaignIds: precheck.invalidUsageLogCampaignIds }
    );
  }
  if (precheck.privateMemoriesWithoutRecipient.length > 0) {
    throw new MigrationPrecheckError(
      'MIGRATION_PRECHECK_BLOCKED: memórias privadas legadas sem destinatário exigem classificação explícita.',
      { privateMemoriesWithoutRecipient: precheck.privateMemoriesWithoutRecipient }
    );
  }

  // Etapa 4: Desabilitar FKs FORA de qualquer transação
  db.exec('PRAGMA foreign_keys = OFF');

  // Etapa 5: Abrir transação exclusiva
  db.exec('BEGIN IMMEDIATE');
  try {
    const campaignCols = getTableColumns(db, 'campaigns');
    const playerCols = getTableColumns(db, 'players');
    const hasPublicBriefing = campaignCols.includes('public_briefing');
    const hasContentLimits = campaignCols.includes('content_limits');
    const hasPlayerReady = playerCols.includes('ready');
    const hasCampaignMemories = tableExists(db, 'campaign_memories');
    const hasMemoryTelemetry = tableExists(db, 'memory_telemetry');

    // Remover triggers/FTS antigos antes de reconstruir
    db.exec(`
      DROP TRIGGER IF EXISTS trg_events_fts_insert;
      DROP TRIGGER IF EXISTS trg_events_fts_update;
      DROP TRIGGER IF EXISTS trg_events_fts_delete;
      DROP TRIGGER IF EXISTS trg_campaign_memories_fts_insert;
      DROP TRIGGER IF EXISTS trg_campaign_memories_fts_update;
      DROP TRIGGER IF EXISTS trg_campaign_memories_fts_delete;
      DROP TABLE IF EXISTS events_fts;
      DROP TABLE IF EXISTS campaign_memories_fts;
    `);

    // Renomear tabelas legadas
    const legacyRenames = [
      'campaigns',
      'campaign_secrets',
      'players',
      'characters',
      'entities',
      'world_maps',
      'tactical_maps',
      'combats',
      'dice_requests',
      'events',
      'memory_summaries',
      'ai_usage_logs',
    ];
    for (const t of legacyRenames) {
      if (tableExists(db, t)) {
        db.exec(`ALTER TABLE ${t} RENAME TO ${t}__legacy`);
      }
    }
    if (hasCampaignMemories) db.exec('ALTER TABLE campaign_memories RENAME TO campaign_memories__legacy');
    if (hasMemoryTelemetry) db.exec('ALTER TABLE memory_telemetry RENAME TO memory_telemetry__legacy');

    // Criar todas as tabelas, índices e triggers no novo schema composto
    db.exec(PHASE_B_TARGET_SCHEMA_SQL);

    // Copiar dados preservando colunas e saneando referências opcionais inválidas
    db.exec(`
      INSERT INTO campaigns (
        id, room_code, title, theme, phase, current_scene, atmosphere, objectives_json,
        tension_level, scene_image_url, scene_image_prompt, suggested_actions_json, created_at,
        public_briefing, content_limits, campaign_generation, lifecycle_state
      )
      SELECT
        id, room_code, title, theme, phase, current_scene, atmosphere, objectives_json,
        tension_level, scene_image_url, scene_image_prompt, suggested_actions_json, created_at,
        ${hasPublicBriefing ? "COALESCE(public_briefing, '')" : "''"},
        ${hasContentLimits ? "COALESCE(content_limits, '')" : "''"},
        1, 'active'
      FROM campaigns__legacy;
    `);

    db.exec('INSERT INTO campaign_secrets (campaign_id, world_bible, narrative_plan_json) SELECT campaign_id, world_bible, narrative_plan_json FROM campaign_secrets__legacy;');

    db.exec(`
      INSERT INTO players (id, campaign_id, name, session_token, online, created_at, ready)
      SELECT id, campaign_id, name, session_token, online, created_at, ${hasPlayerReady ? 'COALESCE(ready, 0)' : '0'}
      FROM players__legacy;
    `);

    db.exec('INSERT INTO characters (id, campaign_id, player_id, data_json) SELECT id, campaign_id, player_id, data_json FROM characters__legacy;');
    db.exec('INSERT INTO entities (id, campaign_id, data_json) SELECT id, campaign_id, data_json FROM entities__legacy;');
    db.exec('INSERT INTO world_maps (campaign_id, data_json) SELECT campaign_id, data_json FROM world_maps__legacy;');
    db.exec('INSERT INTO tactical_maps (campaign_id, data_json) SELECT campaign_id, data_json FROM tactical_maps__legacy;');
    db.exec('INSERT INTO combats (campaign_id, data_json) SELECT campaign_id, data_json FROM combats__legacy;');
    db.exec('INSERT INTO dice_requests (id, campaign_id, data_json, resolved) SELECT id, campaign_id, data_json, resolved FROM dice_requests__legacy;');

    db.exec(`
      INSERT INTO events (id, campaign_id, type, visibility, target_player_id, actor_name, content, metadata_json, created_at)
      SELECT
        e.id, e.campaign_id, e.type, e.visibility,
        CASE
          WHEN e.target_player_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM players p WHERE p.campaign_id = e.campaign_id AND p.id = e.target_player_id
          ) THEN e.target_player_id
          ELSE NULL
        END,
        e.actor_name, e.content, e.metadata_json, e.created_at
      FROM events__legacy e;
    `);

    db.exec(`
      INSERT INTO memory_summaries (id, campaign_id, summary, up_to_event_id, created_at)
      SELECT
        m.id, m.campaign_id, m.summary,
        CASE
          WHEN m.up_to_event_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM events e WHERE e.campaign_id = m.campaign_id AND e.id = m.up_to_event_id
          ) THEN m.up_to_event_id
          ELSE NULL
        END,
        m.created_at
      FROM memory_summaries__legacy m;
    `);

    db.exec(`
      INSERT INTO ai_usage_logs (id, campaign_id, provider, model, role, input_tokens, output_tokens, latency_ms, error, created_at)
      SELECT
        id,
        CASE WHEN campaign_id = 'global' THEN NULL ELSE campaign_id END,
        provider, model, role, input_tokens, output_tokens, latency_ms, error, created_at
      FROM ai_usage_logs__legacy;
    `);

    if (hasCampaignMemories) {
      const memCols = getTableColumns(db, 'campaign_memories__legacy');
      const hasRecip = memCols.includes('recipient_principal_type') && memCols.includes('recipient_principal_id');
      db.exec(`
        INSERT INTO campaign_memories (
          id, campaign_id, memory_type, subject, predicate, object, aliases, content, status,
          source_event_ids_json, visibility, known_by_json, recipient_principal_type, recipient_principal_id,
          importance, confidence, valid_from, valid_to, supersedes_id, created_at
        )
        SELECT
          m.id, m.campaign_id, m.memory_type, m.subject, m.predicate, m.object, m.aliases, m.content, m.status,
          m.source_event_ids_json, m.visibility, m.known_by_json,
          ${hasRecip ? 'm.recipient_principal_type' : 'NULL'},
          ${hasRecip ? 'm.recipient_principal_id' : 'NULL'},
          m.importance, m.confidence, m.valid_from, m.valid_to,
          CASE
            WHEN m.supersedes_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM campaign_memories__legacy p WHERE p.campaign_id = m.campaign_id AND p.id = m.supersedes_id
            ) THEN m.supersedes_id
            ELSE NULL
          END,
          m.created_at
        FROM campaign_memories__legacy m;
      `);
    }

    if (hasMemoryTelemetry) {
      db.exec('INSERT INTO memory_telemetry (id, campaign_id, payload_json, created_at) SELECT id, campaign_id, payload_json, created_at FROM memory_telemetry__legacy;');
    }

    // Remover tabelas __legacy
    for (const t of legacyRenames) {
      if (tableExists(db, `${t}__legacy`)) db.exec(`DROP TABLE ${t}__legacy;`);
    }
    if (hasCampaignMemories) db.exec('DROP TABLE campaign_memories__legacy;');
    if (hasMemoryTelemetry) db.exec('DROP TABLE memory_telemetry__legacy;');

    // Nota: os triggers trg_events_fts_insert e trg_campaign_memories_fts_insert já indexaram as linhas inseridas acima!
    if (options?.injectPreCommitFailure) {
      throw new Error('INJECTED_PRE_COMMIT_FAILURE');
    }

    // Etapa 7: PRAGMA foreign_key_check ANTES do COMMIT (aprovação = lista vazia)
    const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
    if (fkViolations.length > 0) {
      throw new Error(`FOREIGN_KEY_CHECK_FAILED_PRE_COMMIT: ${JSON.stringify(fkViolations)}`);
    }

    // Etapa 8: Validar paridade de contagens antes do COMMIT
    for (const [table, expected] of Object.entries(precheck.tableCounts)) {
      const actual = Number((db.prepare(`SELECT COUNT(*) as c FROM ${table}`).get() as { c: number }).c);
      if (actual !== expected) {
        throw new Error(`PARITY_MISMATCH_PRE_COMMIT: tabela=${table}, esperado=${expected}, atual=${actual}`);
      }
    }

    // Etapa 9: Registrar migração e COMMIT
    db.prepare('INSERT INTO schema_migrations (version, name, applied_at, checksum) VALUES (?, ?, ?, ?)')
      .run(PHASE_B_MIGRATION_VERSION, PHASE_B_MIGRATION_NAME, new Date().toISOString(), computePhaseBMigrationChecksum());
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Já revertida
    }
    throw err;
  }

  // Etapa 10: Reativar FKs e confirmar = 1
  db.exec('PRAGMA foreign_keys = ON');
  const fkState = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
  if (fkState.foreign_keys !== 1) {
    throw new Error('POST_COMMIT_FOREIGN_KEYS_NOT_ENABLED');
  }
  if (options?.injectPostCommitFailure) {
    throw new Error('INJECTED_POST_COMMIT_FAILURE');
  }

  return precheck;
}

export function createValidatedWalBackup(sourceDbPath: string, backupPath: string): {
  backupSha256: string;
  tableCounts: Record<string, number>;
} {
  if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
  const escapedPath = backupPath.replace(/'/g, "''");
  const srcDb = new DatabaseSync(sourceDbPath);
  try {
    srcDb.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    srcDb.exec(`VACUUM INTO '${escapedPath}'`);
  } finally {
    srcDb.close();
  }

  const bkpDb = new DatabaseSync(backupPath, { readOnly: true });
  try {
    const integrity = bkpDb.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    if (integrity.integrity_check !== 'ok') {
      throw new Error(`BACKUP_INTEGRITY_FAILED: ${integrity.integrity_check}`);
    }
    const report = runMigrationPrecheck(bkpDb);
    return {
      backupSha256: computeFileSha256(backupPath),
      tableCounts: report.tableCounts,
    };
  } finally {
    bkpDb.close();
  }
}

export function migrateDatabaseViaStaging(
  dbPath: string,
  options?: {
    injectPreCommitFailure?: boolean;
    injectPostCommitFailure?: boolean;
    injectSwapCrash?: boolean;
  }
): {
  migrated: boolean;
  backupPath: string;
  precheck: MigrationPrecheckReport;
} {
  const migrateLock = new ExclusiveFileLock(getMigrateLockPath(dbPath), 'migrator', PHASE_B_MIGRATION_VERSION);
  const writerLock = new ExclusiveFileLock(getWriterLockPath(dbPath), 'migrator', PHASE_B_MIGRATION_VERSION);

  migrateLock.acquire();
  try {
    // O migrador assume o mesmo writer.lock compartilhado com o servidor normal
    writerLock.acquire();
    try {
      const existingMarker = readAndValidateMigrationMarker(dbPath);
      if (existingMarker.exists && !existingMarker.valid) {
        throw new Error(`MIGRATION_MARKER_CORRUPTED: ${existingMarker.error}`);
      }
      if (existingMarker.exists && existingMarker.data?.state === 'RECOVERY_REQUIRED') {
        throw new Error('MIGRATION_BLOCKED_RECOVERY_REQUIRED');
      }

      const dir = path.dirname(dbPath);
      const base = path.basename(dbPath);
      const backupPath = path.join(dir, `${base}.pre-phase-b.bak`);
      const stagingPath = path.join(dir, `${base}.phase-b.staging.db`);
      const preSwapPath = path.join(dir, `${base}.pre-swap.bak`);

      if (fs.existsSync(stagingPath)) fs.unlinkSync(stagingPath);
      for (const ext of ['-wal', '-shm']) {
        if (fs.existsSync(`${stagingPath}${ext}`)) fs.unlinkSync(`${stagingPath}${ext}`);
      }

      // Criar e validar backup WAL-safe (executa wal_checkpoint(TRUNCATE)) ANTES de calcular originalSha256
      const { backupSha256 } = createValidatedWalBackup(dbPath, backupPath);
      const originalSha256 = computeFileSha256(dbPath);

      writeMigrationStateMarker(dbPath, {
        version: PHASE_B_MIGRATION_VERSION,
        state: 'IN_PROGRESS',
        dbPath,
        backupPath,
        stagingPath,
        originalSha256,
        backupSha256,
        updatedAtUtc: new Date().toISOString(),
      });

      // Criar staging no mesmo volume a partir do backup validado
      fs.copyFileSync(backupPath, stagingPath);

      let precheck: MigrationPrecheckReport;
      const stagingDb = new DatabaseSync(stagingPath);
      try {
        precheck = applyPhaseBMigrationInConnection(stagingDb, {
          injectPreCommitFailure: options?.injectPreCommitFailure,
          injectPostCommitFailure: options?.injectPostCommitFailure,
        });
        stagingDb.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch (err) {
        try {
          stagingDb.close();
        } catch {
          // ignore
        }
        writeMigrationStateMarker(dbPath, {
          version: PHASE_B_MIGRATION_VERSION,
          state: 'RECOVERY_REQUIRED',
          dbPath,
          backupPath,
          stagingPath,
          originalSha256,
          backupSha256,
          updatedAtUtc: new Date().toISOString(),
        });
        throw err;
      }
      stagingDb.close();

      // Reabrir staging e repetir PRAGMA foreign_key_check + integrity_check
      const verifyDb = new DatabaseSync(stagingPath, { readOnly: true });
      try {
        const integrity = verifyDb.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
        const fkViolations = verifyDb.prepare('PRAGMA foreign_key_check').all();
        if (integrity.integrity_check !== 'ok' || fkViolations.length > 0) {
          throw new Error('STAGING_POST_REOPEN_VERIFICATION_FAILED');
        }
      } finally {
        verifyDb.close();
      }

      const stagingSha256 = computeFileSha256(stagingPath);
      writeMigrationStateMarker(dbPath, {
        version: PHASE_B_MIGRATION_VERSION,
        state: 'SWAPPING_STAGING',
        dbPath,
        backupPath,
        stagingPath,
        originalSha256,
        backupSha256,
        stagingSha256,
        updatedAtUtc: new Date().toISOString(),
      });

      if (options?.injectSwapCrash) {
        throw new Error('INJECTED_SWAP_CRASH');
      }

      // Tratar -wal e -shm residuais do banco principal (com conexões fechadas)
      for (const ext of ['-wal', '-shm']) {
        if (fs.existsSync(`${dbPath}${ext}`)) fs.unlinkSync(`${dbPath}${ext}`);
      }
      if (fs.existsSync(preSwapPath)) fs.unlinkSync(preSwapPath);

      // Troca Windows-safe no mesmo volume
      fs.renameSync(dbPath, preSwapPath);
      fs.renameSync(stagingPath, dbPath);
      for (const ext of ['-wal', '-shm']) {
        if (fs.existsSync(`${stagingPath}${ext}`)) fs.unlinkSync(`${stagingPath}${ext}`);
      }
      if (fs.existsSync(preSwapPath)) fs.unlinkSync(preSwapPath);

      clearMigrationStateMarker(dbPath);
      return { migrated: true, backupPath, precheck };
    } finally {
      writerLock.release();
    }
  } finally {
    migrateLock.release();
  }
}

/**
 * Verificação de marker/artefatos no startup sob propriedade exclusiva de writer.lock.
 * Recupera troca interrompida ou bloqueia startup se houver recuperação pendente/corrompida.
 */
export function verifyOrRecoverMigrationStateOnStartup(dbPath: string): void {
  const marker = readAndValidateMigrationMarker(dbPath);
  const preSwapPath = `${dbPath}.pre-swap.bak`;
  const stagingPath = `${dbPath}.phase-b.staging.db`;

  if (marker.exists && !marker.valid) {
    throw new Error(`STARTUP_BLOCKED_CORRUPTED_MIGRATION_MARKER: ${marker.error}`);
  }

  if (!marker.exists) {
    if (fs.existsSync(preSwapPath) || fs.existsSync(stagingPath)) {
      throw new Error('STARTUP_BLOCKED_ORPHAN_SWAP_ARTIFACTS: artefatos de troca encontrados sem marker válido.');
    }
    return;
  }

  const data = marker.data!;
  if (data.state === 'SWAPPING_STAGING' && data.stagingSha256) {
    // Recuperação determinística por hashes reais em disco (cobre queda antes ou durante o renameSync)
    const stagingExistsAndValid =
      Boolean(data.stagingPath) &&
      fs.existsSync(data.stagingPath!) &&
      computeFileSha256(data.stagingPath!) === data.stagingSha256;

    if (fs.existsSync(dbPath) && computeFileSha256(dbPath) === data.originalSha256 && stagingExistsAndValid) {
      for (const ext of ['-wal', '-shm']) {
        if (fs.existsSync(`${dbPath}${ext}`)) fs.unlinkSync(`${dbPath}${ext}`);
      }
      if (fs.existsSync(preSwapPath)) fs.unlinkSync(preSwapPath);
      fs.renameSync(dbPath, preSwapPath);
      fs.renameSync(data.stagingPath!, dbPath);
      for (const ext of ['-wal', '-shm']) {
        if (fs.existsSync(`${data.stagingPath!}${ext}`)) fs.unlinkSync(`${data.stagingPath!}${ext}`);
      }
      if (fs.existsSync(preSwapPath)) fs.unlinkSync(preSwapPath);
      clearMigrationStateMarker(dbPath);
      return;
    }
    if (!fs.existsSync(dbPath) && stagingExistsAndValid) {
      fs.renameSync(data.stagingPath!, dbPath);
      if (fs.existsSync(preSwapPath)) fs.unlinkSync(preSwapPath);
      clearMigrationStateMarker(dbPath);
      return;
    }
    if (fs.existsSync(dbPath) && computeFileSha256(dbPath) === data.stagingSha256) {
      if (fs.existsSync(preSwapPath)) fs.unlinkSync(preSwapPath);
      clearMigrationStateMarker(dbPath);
      return;
    }
  }

  throw new Error(`STARTUP_BLOCKED_MIGRATION_RECOVERY_REQUIRED: state=${data.state}`);
}
