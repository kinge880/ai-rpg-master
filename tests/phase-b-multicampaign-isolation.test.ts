import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
import Fastify from 'fastify';
import { Server as SocketIOServer } from 'socket.io';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { describe, expect, it } from 'vitest';
import { AccessContextFactory } from '../server/src/auth/accessContext.js';
import { exportBackup } from '../server/src/play/campaignBackup.js';
import { GameDatabase } from '../server/src/db/database.js';
import {
  ExclusiveFileLock,
  getWriterLockPath,
  writeMigrationStateMarker,
} from '../server/src/db/locks.js';
import {
  applyPhaseBMigrationInConnection,
  migrateDatabaseViaStaging,
} from '../server/src/db/migrations.js';
import { ActionDeduplicator, RoomManager } from '../server/src/rooms/roomManager.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { AIOrchestrator } from '../server/src/ai/orchestrator.js';
import { registerApiRoutes } from '../server/src/routes/api.js';

function createLegacyDb(dbPath: string, opts?: { withOrphan?: boolean; withPrivateNoRecipient?: boolean }): void {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE campaigns (
      id TEXT PRIMARY KEY, room_code TEXT UNIQUE NOT NULL, title TEXT NOT NULL,
      theme TEXT NOT NULL DEFAULT 'Fantasia Sombria', phase TEXT NOT NULL DEFAULT 'session_zero',
      current_scene TEXT NOT NULL DEFAULT 'Prólogo', atmosphere TEXT NOT NULL DEFAULT 'Misteriosa',
      objectives_json TEXT NOT NULL DEFAULT '[]', tension_level INTEGER NOT NULL DEFAULT 1,
      scene_image_url TEXT, scene_image_prompt TEXT, suggested_actions_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );
    CREATE TABLE campaign_secrets (
      campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
      world_bible TEXT NOT NULL DEFAULT '', narrative_plan_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE players (
      id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      name TEXT NOT NULL, session_token TEXT NOT NULL, online INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
    );
    CREATE TABLE characters (
      id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE, data_json TEXT NOT NULL
    );
    CREATE TABLE entities (id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE, data_json TEXT NOT NULL);
    CREATE TABLE world_maps (campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE, data_json TEXT NOT NULL);
    CREATE TABLE tactical_maps (campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE, data_json TEXT NOT NULL);
    CREATE TABLE combats (campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE, data_json TEXT NOT NULL);
    CREATE TABLE dice_requests (id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE, data_json TEXT NOT NULL, resolved INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE events (
      id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      type TEXT NOT NULL, visibility TEXT NOT NULL, target_player_id TEXT, actor_name TEXT,
      content TEXT NOT NULL, metadata_json TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE memory_summaries (id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE, summary TEXT NOT NULL, up_to_event_id TEXT, created_at TEXT NOT NULL);
    CREATE TABLE ai_usage_logs (id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, role TEXT NOT NULL, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, latency_ms INTEGER NOT NULL DEFAULT 0, error TEXT, created_at TEXT NOT NULL);
    CREATE TABLE app_config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE ai_key_pool (id TEXT PRIMARY KEY, provider TEXT NOT NULL, label TEXT NOT NULL, api_key TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, cooldown_until TEXT, total_requests INTEGER NOT NULL DEFAULT 0, total_errors INTEGER NOT NULL DEFAULT 0, last_error TEXT, last_used_at TEXT, created_at TEXT NOT NULL);
    CREATE TABLE campaign_memories (
      id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      memory_type TEXT NOT NULL, subject TEXT NOT NULL, predicate TEXT NOT NULL, object TEXT NOT NULL,
      aliases TEXT NOT NULL DEFAULT '', content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'confirmed',
      source_event_ids_json TEXT NOT NULL DEFAULT '[]', visibility TEXT NOT NULL DEFAULT 'public',
      known_by_json TEXT NOT NULL DEFAULT '[]', importance REAL NOT NULL DEFAULT 0.5,
      confidence REAL NOT NULL DEFAULT 1.0, valid_from TEXT NOT NULL, valid_to TEXT,
      supersedes_id TEXT, created_at TEXT NOT NULL
    );
  `);

  const now = new Date().toISOString();
  db.prepare("INSERT INTO campaigns (id, room_code, title, created_at) VALUES ('c1', 'AAAA', 'Legado 1', ?)").run(now);
  db.prepare("INSERT INTO campaign_secrets (campaign_id) VALUES ('c1')").run();
  db.prepare("INSERT INTO world_maps (campaign_id, data_json) VALUES ('c1', '{}')").run();
  db.prepare("INSERT INTO players (id, campaign_id, name, session_token, created_at) VALUES ('p1', 'c1', 'Bruno', 'tok1', ?)").run(now);
  db.prepare("INSERT INTO events (id, campaign_id, type, visibility, content, created_at) VALUES ('e1', 'c1', 'narration', 'public', 'Entrada antiga do poço', ?)").run(now);
  db.prepare("INSERT INTO ai_usage_logs (id, campaign_id, provider, model, role, created_at) VALUES ('u1', 'global', 'mock', 'mock', 'fast', ?)").run(now);

  if (opts?.withOrphan) {
    db.exec('PRAGMA foreign_keys = OFF');
    db.prepare("INSERT INTO entities (id, campaign_id, data_json) VALUES ('ent-orphan', 'camp-inexistente', '{}')").run();
  }
  if (opts?.withPrivateNoRecipient) {
    db.prepare(
      "INSERT INTO campaign_memories (id, campaign_id, memory_type, subject, predicate, object, content, visibility, valid_from, created_at) VALUES ('m-priv', 'c1', 'episodic', 'Anel', 'roubado', 'Vesk', 'Segredo sem dono', 'private', ?, ?)"
    ).run(now, now);
  }
  db.close();
}

describe('Fase B — B-03: Migração WAL-safe, Corrida Servidor/Migrador (writer.lock), Marker e Recuperação', () => {
  it('impede 2ª instância escritora, serializa corrida servidor vs migrador e recupera swap interrompido', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-b03-'));
    try {
      const dbPath = path.join(tmpDir, 'test.db');
      createLegacyDb(dbPath);

      // 1. Servidor abre o banco e adquire writer.lock; 2ª instância e migrador devem falhar enquanto ativo
      const server1 = new GameDatabase(dbPath);
      expect(() => new GameDatabase(dbPath)).toThrow(/LOCK_HELD/);
      expect(() => migrateDatabaseViaStaging(dbPath)).toThrow(/LOCK_HELD/);
      server1.close();

      // 2. Migrador adquire writer.lock + migrate.lock: enquanto migrador detém writer.lock, servidor não pode iniciar como escritor
      const migWriterLock = new ExclusiveFileLock(getWriterLockPath(dbPath), 'migrator', 1);
      migWriterLock.acquire();
      expect(() => new GameDatabase(dbPath)).toThrow(/LOCK_HELD/);
      migWriterLock.release();

      // 3. Criar banco com WAL efetivamente NÃO VAZIO, simular queda no swap e comprovar recuperação
      const walSrcPath = path.join(tmpDir, 'wal-src.db');
      const walDbPath = path.join(tmpDir, 'wal-nonempty.db');
      createLegacyDb(walSrcPath);
      const walConn = new DatabaseSync(walSrcPath);
      walConn.exec('PRAGMA wal_autocheckpoint = 0;');
      const now = new Date().toISOString();
      for (let i = 0; i < 20; i++) {
        walConn
          .prepare("INSERT INTO events (id, campaign_id, type, visibility, content, created_at) VALUES (?, 'c1', 'narration', 'public', ?, ?)")
          .run(`evt-wal-${i}`, `Evento WAL não vazio ${i}`, now);
      }
      // Copiar com WAL ativo antes do close() (que faria checkpoint automático)
      fs.copyFileSync(walSrcPath, walDbPath);
      fs.copyFileSync(`${walSrcPath}-wal`, `${walDbPath}-wal`);
      if (fs.existsSync(`${walSrcPath}-shm`)) {
        fs.copyFileSync(`${walSrcPath}-shm`, `${walDbPath}-shm`);
      }
      walConn.close();
      expect(fs.statSync(`${walDbPath}-wal`).size).toBeGreaterThan(0);

      expect(() => migrateDatabaseViaStaging(walDbPath, { injectSwapCrash: true })).toThrow(/INJECTED_SWAP_CRASH/);
      const recoveredServer = new GameDatabase(walDbPath);
      expect(recoveredServer.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      const migRow = recoveredServer.db.prepare('SELECT version FROM schema_migrations WHERE version = 1').get() as { version: number };
      expect(migRow.version).toBe(1);
      // 'global' virou NULL em ai_usage_logs e todos os 21 eventos sobreviveram
      const globalLog = recoveredServer.db.prepare("SELECT campaign_id FROM ai_usage_logs WHERE id = 'u1'").get() as { campaign_id: string | null };
      expect(globalLog.campaign_id).toBeNull();
      expect(recoveredServer.countEvents('c1')).toBe(21);
      recoveredServer.close();

      // 4. Marker corrompido bloqueia startup
      writeMigrationStateMarker(dbPath, {
        version: 1,
        state: 'RECOVERY_REQUIRED',
        dbPath,
        backupPath: `${dbPath}.bak`,
        originalSha256: 'abc',
        backupSha256: 'def',
        updatedAtUtc: new Date().toISOString(),
      });
      const markerFile = `${dbPath}.migration-state.json`;
      fs.writeFileSync(markerFile, fs.readFileSync(markerFile, 'utf8').replace('"RECOVERY_REQUIRED"', '"TAMPERED"'));
      expect(() => new GameDatabase(dbPath)).toThrow(/STARTUP_BLOCKED_CORRUPTED_MIGRATION_MARKER/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('aborta diante de órfãos estruturais, memória privada sem destinatário, falha pré-COMMIT e checksum divergente', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-b03-abort-'));
    try {
      const orphanDb = path.join(tmpDir, 'orphan.db');
      createLegacyDb(orphanDb, { withOrphan: true });
      expect(() => migrateDatabaseViaStaging(orphanDb)).toThrow(/MIGRATION_PRECHECK_BLOCKED/);

      const privDb = path.join(tmpDir, 'priv.db');
      createLegacyDb(privDb, { withPrivateNoRecipient: true });
      expect(() => migrateDatabaseViaStaging(privDb)).toThrow(/LEGACY_PRIVATE_MEMORY_MISSING_RECIPIENT|MIGRATION_PRECHECK_BLOCKED/);

      const rollbackDb = path.join(tmpDir, 'rollback.db');
      createLegacyDb(rollbackDb);
      const raw = new DatabaseSync(rollbackDb);
      expect(() => applyPhaseBMigrationInConnection(raw, { injectPreCommitFailure: true })).toThrow(/INJECTED_PRE_COMMIT_FAILURE/);
      // Tabela schema_migrations não deve existir após ROLLBACK
      const hasMig = raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get();
      expect(hasMig).toBeUndefined();
      raw.close();

      // Migração real + adulteração de checksum deve abortar startup
      migrateDatabaseViaStaging(rollbackDb);
      const raw2 = new DatabaseSync(rollbackDb);
      raw2.prepare("UPDATE schema_migrations SET checksum = 'bad-checksum' WHERE version = 1").run();
      raw2.close();
      expect(() => new GameDatabase(rollbackDb)).toThrow(/SCHEMA_MIGRATION_CHECKSUM_MISMATCH/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('garante recuperação atômica de lock abandonado entre múltiplos processos concorrentes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-b03-multiproc-'));
    try {
      const lockPath = path.join(tmpDir, 'shared.db.writer.lock');
      // Grava um lock abandonado com PID inexistente (999999)
      fs.writeFileSync(
        lockPath,
        JSON.stringify({
          pid: 999999,
          processStartTime: new Date(Date.now() - 60000).toISOString(),
          hostname: os.hostname(),
          startedAtUtc: new Date(Date.now() - 60000).toISOString(),
          ownerRole: 'server',
          lockNonce: 'dead-nonce-1',
        }),
        'utf8'
      );

      const workerScript = `
        import { ExclusiveFileLock } from './server/dist/db/locks.js';
        const lock = new ExclusiveFileLock(${JSON.stringify(lockPath)}, 'server');
        try {
          lock.acquire();
          await new Promise((r) => setTimeout(r, 250));
          lock.release();
          process.stdout.write('ACQUIRED');
        } catch (err) {
          process.stdout.write('REJECTED:' + (err?.message || err));
        }
      `;

      const runChild = () =>
        new Promise<string>((resolve) => {
          const child = spawn(process.execPath, ['--input-type=module', '-e', workerScript], {
            cwd: process.cwd(),
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let out = '';
          child.stdout.on('data', (d) => {
            out += d.toString();
          });
          child.on('close', () => resolve(out));
        });

      const results = await Promise.all([runChild(), runChild(), runChild()]);
      const acquiredCount = results.filter((r) => r.startsWith('ACQUIRED')).length;
      const rejectedCount = results.filter((r) => r.startsWith('REJECTED:')).length;
      expect(acquiredCount).toBe(1);
      expect(rejectedCount).toBe(2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('recupera .recover.lock abandonado após morte abrupta em acquired_recover_lock e unlinked_primary com múltiplos recuperadores', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-b03-recover-crash-'));
    try {
      const runCrashAtStage = (stage: 'acquired_recover_lock' | 'unlinked_primary') =>
        new Promise<number | null>((resolve) => {
          const script = `
            import { ExclusiveFileLock } from './server/dist/db/locks.js';
            const lock = new ExclusiveFileLock(${JSON.stringify(path.join(tmpDir, `${stage}.db.writer.lock`))}, 'server');
            lock.acquire({
              onRecoveryStage: (s) => {
                if (s === ${JSON.stringify(stage)}) {
                  process.exit(137);
                }
              }
            });
          `;
          const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
            cwd: process.cwd(),
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          child.on('close', (code) => resolve(code));
        });

      const runConcurrentAcquirer = (lockPath: string) =>
        new Promise<string>((resolve) => {
          const script = `
            import { ExclusiveFileLock } from './server/dist/db/locks.js';
            const lock = new ExclusiveFileLock(${JSON.stringify(lockPath)}, 'server');
            try {
              lock.acquire();
              await new Promise((r) => setTimeout(r, 250));
              lock.release();
              process.stdout.write('ACQUIRED');
            } catch (err) {
              process.stdout.write('REJECTED:' + (err?.message || err));
            }
          `;
          const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
            cwd: process.cwd(),
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let out = '';
          child.stdout.on('data', (d) => {
            out += d.toString();
          });
          child.on('close', () => resolve(out));
        });

      for (const stage of ['acquired_recover_lock', 'unlinked_primary'] as const) {
        const lockPath = path.join(tmpDir, `${stage}.db.writer.lock`);
        const recoverPath = `${lockPath}.recover.lock`;
        fs.writeFileSync(
          lockPath,
          JSON.stringify({
            pid: 999999,
            processStartTime: new Date(Date.now() - 60000).toISOString(),
            hostname: os.hostname(),
            startedAtUtc: new Date(Date.now() - 60000).toISOString(),
            ownerRole: 'server',
            lockNonce: `dead-${stage}`,
          }),
          'utf8'
        );

        const exitCode = await runCrashAtStage(stage);
        expect(exitCode).toBe(137);
        expect(fs.existsSync(recoverPath)).toBe(true);
        if (stage === 'acquired_recover_lock') {
          expect(fs.existsSync(lockPath)).toBe(true);
        } else {
          expect(fs.existsSync(lockPath)).toBe(false);
        }

        const results = await Promise.all([
          runConcurrentAcquirer(lockPath),
          runConcurrentAcquirer(lockPath),
          runConcurrentAcquirer(lockPath),
        ]);
        expect(results.filter((r) => r.startsWith('ACQUIRED')).length).toBe(1);
        expect(results.filter((r) => r.startsWith('REJECTED:')).length).toBe(2);
        expect(fs.existsSync(lockPath)).toBe(false);
        expect(fs.existsSync(recoverPath)).toBe(false);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Fase B — B-04 & B-05: 4 Campanhas x 4 Jogadores Socket.IO, Homônimos, IDs Colidentes e Adulteração Cruzada', () => {
  it('isola 4 campanhas simultâneas x 4 jogadores Socket.IO com NPCs/itens homônimos e IDs locais idênticos', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-b04-'));
    const dbPath = path.join(tmpDir, 'multi.db');
    const db = new GameDatabase(dbPath);
    const fastify = Fastify({ logger: false });
    const io = new SocketIOServer(fastify.server, { cors: { origin: '*' } });
    const world = new WorldManager(db);
    const ai = new AIOrchestrator(db, world);
    const rooms = new RoomManager(io, db, world, ai, undefined, { requireLocalAdminAuth: false });
    registerApiRoutes(fastify, db, world, ai, rooms, undefined, { requireLocalAdminAuth: false });

    const address = await fastify.listen({ port: 0, host: '127.0.0.1' });
    const sockets: ClientSocket[] = [];

    try {
      const campaigns = ['c-1', 'c-2', 'c-3', 'c-4'].map((cid, idx) => {
        const c = db.createCampaign({ title: `Campanha ${idx + 1}`, theme: 'Mistério' });
        // Forçar IDs locais colidentes em NPCs, personagens e eventos
        db.saveNPC({
          id: 'npc-borin-1',
          campaignId: c.id,
          name: 'Ferreiro Borin',
          role: `Ferreiro da Mesa ${idx + 1}`,
          publicSummary: `Forja exclusiva de ${c.title}`,
          knows: [`Segredo ${c.title}`],
          wants: [],
          hiddenAgenda: `Agenda secreta ${c.title}`,
          relationship: 1,
          status: 'alive',
        });
        db.addEvent({
          id: 'evt-1',
          campaignId: c.id,
          type: 'narration',
          visibility: 'public',
          content: `Abertura exclusiva de ${c.title} com Chave dos Três Corvos`,
        });
        const players = [1, 2, 3, 4].map((pIdx) => {
          const p = db.joinPlayer(c.id, `Jogador_${idx + 1}_${pIdx}`);
          db.saveCharacter({
            id: `char-${pIdx}`, // ID local colidente nas 4 campanhas!
            campaignId: c.id,
            playerId: p.id,
            name: `Heroi_${idx + 1}_${pIdx}`,
            archetype: 'Guardião',
            race: 'Humano',
            appearance: '...',
            backstory: '...',
            personality: '...',
            level: 1,
            xp: 0,
            hpCurrent: 20,
            hpMax: 20,
            peCurrent: 6,
            peMax: 6,
            armorBonus: 0,
            defense: 12,
            defenses: { fortitude: 12, reflexos: 12, vontade: 10 },
            stance: 'normal',
            deathThreshold: -5,
            attributes: { FOR: 2, DES: 1, CON: 2, INT: 0, SAB: 0, CAR: 0 },
            attributeScores: { FOR: 14, DES: 12, CON: 14, INT: 10, SAB: 10, CAR: 10 },
            proficientSkills: ['Atletismo'],
            abilities: [],
            inventory: [{ id: 'item-chave', name: 'Chave dos Três Corvos', type: 'quest', quantity: 1, description: `Chave de ${c.title}` }],
            conditions: [],
            gold: 10 * (idx + 1),
            avatarColor: '#fff',
          });
          return p;
        });
        return { campaign: c, players };
      });

      // Conectar 4x4 = 16 clientes Socket.IO reais e capturar state:sync + campos DTO projetados por jogador
      const receivedByCampaign = new Map<string, string[]>();
      for (const entry of campaigns) {
        for (const p of entry.players) {
          const sock = ioClient(address, {
            auth: { campaignId: entry.campaign.id, playerToken: p.sessionToken },
            transports: ['websocket'],
          });
          sockets.push(sock);
          await new Promise<void>((resolve) => {
            sock.once(
              'state:sync',
              (state: {
                viewKind?: string;
                campaign: { id: string; title: string };
                characters: Array<Record<string, unknown>>;
                ownCharacters?: Array<Record<string, unknown>>;
                publicNpcs: Array<Record<string, unknown>>;
                worldMap: { nodes: unknown[] };
                journal: unknown[];
                events: Array<{ content: string }>;
              }) => {
                // Verifica que o projetor está ativo e nenhum campo sensível de terceiros vaza em characters[] ou publicNpcs[]
                expect(state.viewKind).toBe('player');
                expect(state.ownCharacters?.length).toBe(1);
                expect(state.ownCharacters?.[0].playerId).toBe(p.id);
                expect(Array.isArray(state.publicNpcs)).toBe(true);
                expect(state.publicNpcs.length).toBe(1);
                expect(state.publicNpcs[0].hiddenAgenda).toBeUndefined();
                expect(state.publicNpcs[0].knows).toBeUndefined();
                expect(state.publicNpcs[0].wants).toBeUndefined();
                expect(state.worldMap).toBeDefined();
                expect(Array.isArray(state.journal)).toBe(true);
                for (const c of state.characters) {
                  expect(c.gold).toBeUndefined();
                  expect(c.inventory).toBeUndefined();
                  expect(c.abilities).toBeUndefined();
                  expect(c.attributes).toBeUndefined();
                  expect(c.internalNotes).toBeUndefined();
                }
                const list = receivedByCampaign.get(entry.campaign.id) ?? [];
                list.push(state.campaign.title + '|' + (state.events[0]?.content ?? ''));
                receivedByCampaign.set(entry.campaign.id, list);
                resolve();
              }
            );
          });
        }
      }

      // Verificar que nenhuma mesa recebeu dados de outra mesa
      for (const entry of campaigns) {
        const msgs = receivedByCampaign.get(entry.campaign.id) ?? [];
        expect(msgs.length).toBe(4);
        for (const msg of msgs) {
          expect(msg).toContain(entry.campaign.title);
          for (const other of campaigns) {
            if (other.campaign.id !== entry.campaign.id) {
              expect(msg).not.toContain(other.campaign.title);
            }
          }
        }
      }

      // B-05: Adulteração cruzada (playerToken de C2 tentando conectar em C1)
      const crossSock = ioClient(address, {
        auth: { campaignId: campaigns[0].campaign.id, playerToken: campaigns[1].players[0].sessionToken },
        transports: ['websocket'],
      });
      sockets.push(crossSock);
      const errMsg = await new Promise<string>((resolve) => {
        crossSock.once('error:message', (m: string) => resolve(m));
      });
      expect(errMsg).toContain('Sessão inválida');

      // B-04: Deduplicação com mesmo actionId por atores distintos, 'uncertain' protegido sob TTL/saturação e ACTION_ID_CONFLICT
      const dedup = new ActionDeduplicator(2, 100);
      const h1 = ActionDeduplicator.hashPayload({ text: 'Atacar' });
      const h2 = ActionDeduplicator.hashPayload({ text: 'Fugir' });
      const rA = dedup.reserve({ campaignId: 'c1', actorType: 'player', actorId: 'p1', actionId: 'act-1', payloadHash: h1, nowMs: 1000 });
      const rB = dedup.reserve({ campaignId: 'c1', actorType: 'player', actorId: 'p2', actionId: 'act-1', payloadHash: h1, nowMs: 1000 });
      expect(rA.status).toBe('RESERVED');
      expect(rB.status).toBe('RESERVED');
      if (rA.status === 'RESERVED') dedup.markUncertain(rA.key);

      // Mesmo depois de ultrapassar TTL e sob capacidade máxima (maxEntries=2), 'uncertain' continua bloqueada e aplica backpressure
      const rRetry = dedup.reserve({ campaignId: 'c1', actorType: 'player', actorId: 'p1', actionId: 'act-1', payloadHash: h1, nowMs: 999999 });
      expect(rRetry.status).toBe('IN_PROGRESS');
      const rConflict = dedup.reserve({ campaignId: 'c1', actorType: 'player', actorId: 'p1', actionId: 'act-1', payloadHash: h2, nowMs: 999999 });
      expect(rConflict.status).toBe('ACTION_ID_CONFLICT');
      const rBackpressure = dedup.reserve({ campaignId: 'c1', actorType: 'player', actorId: 'p3', actionId: 'act-2', payloadHash: h1, nowMs: 999999 });
      expect(rBackpressure.status).toBe('BACKPRESSURE_FULL');

      // Ação rejeitada por rolagem pendente não pode ficar marcada como 'completed' no deduplicador da sala
      const targetPlayer = campaigns[0].players[0];
      db.saveDiceRequest({
        id: 'pending-dr-b04',
        campaignId: campaigns[0].campaign.id,
        targetPlayerId: targetPlayer.id,
        targetCharacterName: 'Heroi_1_1',
        reason: 'Teste de bloqueio',
        attribute: 'DES',
        dc: 14,
        die: 'd20',
        resolved: false,
      });
      const actErrPromise = new Promise<string>((resolve) => {
        sockets[0].once('error:message', (msg: string) => resolve(msg));
      });
      sockets[0].emit('player:action', { text: 'Tento correr', actionId: 'act-rejected-1' });
      const actErr = await actErrPromise;
      expect(actErr).toContain('rolagem obrigatória pendente');
      expect(rooms.actionDeduplicator.getEntryState(campaigns[0].campaign.id, 'player', targetPlayer.id, 'act-rejected-1')).toBeUndefined();
    } finally {
      for (const s of sockets) s.disconnect();
      await fastify.close();
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Fase B — B-06 & B-08: FTS Seletivo/Integral, Fencing Pós-Crash, Exclusão Física e ON DELETE RESTRICT', () => {
  it('mantém evt-1/mem-1 independentes no FTS, protege leitura lenta com publishCacheIfCurrent, recupera crash pós-beginReset/beginDelete e executa B-08', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-b06-b08-'));
    const dbPath = path.join(tmpDir, 'lifecycle.db');
    let db = new GameDatabase(dbPath);
    try {
      const c1 = db.createCampaign({ title: 'Mesa Alfa', theme: 'Fantasia' });
      const c2 = db.createCampaign({ title: 'Mesa Beta', theme: 'Fantasia' });
      const p1 = db.joinPlayer(c1.id, 'P1');
      const p2 = db.joinPlayer(c2.id, 'P2');

      db.addEvent({ id: 'evt-1', campaignId: c1.id, type: 'narration', visibility: 'public', content: 'Runa escarlate em Alfa' });
      db.addEvent({ id: 'evt-1', campaignId: c2.id, type: 'narration', visibility: 'public', content: 'Runa azul em Beta' });
      db.addCampaignMemory({
        id: 'mem-1',
        campaignId: c1.id,
        memoryType: 'episodic',
        subject: 'Borin',
        predicate: 'forjou',
        object: 'Espada Alfa',
        aliases: '',
        content: 'Borin forjou a lâmina de Alfa',
        status: 'confirmed',
        sourceEventIds: ['evt-1'],
        visibility: 'private',
        knownBy: [p1.id],
        recipientPrincipalType: 'player',
        recipientPrincipalId: p1.id,
        importance: 0.8,
        confidence: 1,
      });
      db.addCampaignMemory({
        id: 'mem-1',
        campaignId: c2.id,
        memoryType: 'episodic',
        subject: 'Borin',
        predicate: 'forjou',
        object: 'Escudo Beta',
        aliases: '',
        content: 'Borin forjou o escudo de Beta',
        status: 'confirmed',
        sourceEventIds: ['evt-1'],
        visibility: 'private',
        knownBy: [p2.id],
        recipientPrincipalType: 'player',
        recipientPrincipalId: p2.id,
        importance: 0.8,
        confidence: 1,
      });

      // Rebuild seletivo de c1 e rebuild integral
      db.rebuildFtsIndexes(c1.id);
      const p1Ctx = AccessContextFactory.createPlayer({ campaignId: c1.id, playerId: p1.id, controlledCharacterIds: [] });
      const p2Ctx = AccessContextFactory.createPlayer({ campaignId: c2.id, playerId: p2.id, controlledCharacterIds: [] });
      expect(db.searchCampaignMemoriesFts(c1.id, 'Borin', 5, undefined, p1Ctx).map((m) => m.object)).toEqual(['Espada Alfa']);
      expect(db.searchCampaignMemoriesFts(c2.id, 'Borin', 5, undefined, p2Ctx).map((m) => m.object)).toEqual(['Escudo Beta']);
      db.rebuildFtsIndexes();
      expect(db.searchEventsFts(c1.id, 'Runa', 5).map((e) => e.content)).toEqual(['Runa escarlate em Alfa']);

      // B-06: Corrida leitura lenta vs beginReset/completeReset + publishCacheIfCurrent
      const slowReadToken = db.lifecycleGuard.capture(c1.id);
      const resetToken = db.lifecycleGuard.beginReset(c1.id);
      // Conflito LIFECYCLE_CONFLICT se tentar outro reset/delete concorrente
      expect(() => db.lifecycleGuard.beginDelete(c1.id)).toThrow(/LIFECYCLE_CONFLICT/);
      db.lifecycleGuard.completeReset(resetToken);

      const cacheMap = new Map<string, { generation: number; value: string }>();
      const pubRes = db.lifecycleGuard.publishCacheIfCurrent(slowReadToken, (meta) => {
        cacheMap.set(`${meta.campaignId}:${meta.generation}`, { generation: meta.generation, value: 'stale' });
        return 'stale';
      });
      expect(pubRes.published).toBe(false);
      expect(cacheMap.size).toBe(0);

      // B-08: Exclusão transacional de jogador com falha proposital (rollback) e depois sucesso
      db.addEvent({ id: 'evt-priv', campaignId: c1.id, type: 'whisper', visibility: 'private', targetPlayerId: p1.id, content: 'Sussurro' });
      expect(() => db.deletePlayer(c1.id, p1.id, true)).toThrow(/INJECTED_PLAYER_DELETE_FAILURE/);
      expect(db.listPlayers(c1.id).length).toBe(1);
      expect(db.deletePlayer(c1.id, p1.id, false)).toBe(true);
      const evtAfterDel = db.listEvents(c1.id, 10).find((e) => e.id === 'evt-priv');
      expect(evtAfterDel?.targetPlayerId).toBeUndefined();
      expect(evtAfterDel?.campaignId).toBe(c1.id);

      // B-06: Crash após beginReset (c1) e beginDelete (c2) + recuperação no reinício
      db.lifecycleGuard.beginReset(c1.id);
      db.lifecycleGuard.beginDelete(c2.id);
      db.close();

      db = new GameDatabase(dbPath);
      expect(db.getCampaignById(c1.id)).toBeDefined();
      expect(db.getCampaignById(c2.id)).toBeUndefined();
      // Nenhum resultado FTS órfão de c2 após exclusão física
      expect(db.db.prepare('SELECT COUNT(*) as c FROM events_fts WHERE campaign_id = ?').get(c2.id)).toEqual({ c: 0 });
      expect(db.db.prepare('SELECT COUNT(*) as c FROM campaign_memories_fts WHERE campaign_id = ?').get(c2.id)).toEqual({ c: 0 });

      const backupC1 = JSON.stringify(exportBackup(db, c1.id));
      expect(backupC1).not.toContain('Mesa Beta');
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
