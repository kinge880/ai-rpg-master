import type { DatabaseSync } from 'node:sqlite';
import { assertCampaignId } from '../auth/accessContext.js';

export type CampaignLifecycleState = 'active' | 'resetting' | 'deleting';

declare const CampaignGenerationBrand: unique symbol;

export type CampaignGenerationToken = Readonly<{
  readonly [CampaignGenerationBrand]: true;
  readonly campaignId: string;
  readonly generation: number;
  readonly capturedAtUtc: string;
}>;

export type CommitIfCurrentResult<T> =
  | { committed: true; value: T }
  | { committed: false; reason: 'STALE_GENERATION' | 'CAMPAIGN_NOT_ACTIVE' };

export type PublishCacheResult<T> =
  | { published: true; value: T }
  | { published: false; reason: 'STALE_GENERATION' | 'CAMPAIGN_NOT_ACTIVE' };

const trustedTokens = new WeakSet<object>();

function toPlain<T>(row: unknown): T {
  return row as T;
}

export function assertTrustedGenerationToken(token: CampaignGenerationToken): CampaignGenerationToken {
  if (!token || typeof token !== 'object' || !trustedTokens.has(token as object)) {
    throw new Error('GENERATION_TOKEN_UNTRUSTED: token não emitido pelo CampaignLifecycleGuard.');
  }
  assertCampaignId(token.campaignId);
  if (!Number.isInteger(token.generation) || token.generation < 1) {
    throw new Error('GENERATION_TOKEN_INVALID_GENERATION');
  }
  return token;
}

export class CampaignLifecycleGuard {
  private readonly coordinatorActiveGenerations = new Map<
    string,
    { generation: number; state: CampaignLifecycleState }
  >();
  private readonly cacheInvalidationListeners = new Set<(campaignId: string, newGeneration: number) => void>();

  constructor(private readonly db: DatabaseSync) {}

  public onInvalidateCache(listener: (campaignId: string, newGeneration: number) => void): () => void {
    this.cacheInvalidationListeners.add(listener);
    return () => {
      this.cacheInvalidationListeners.delete(listener);
    };
  }

  private emitCacheInvalidation(campaignId: string, generation: number): void {
    for (const listener of this.cacheInvalidationListeners) {
      listener(campaignId, generation);
    }
  }

  private issueToken(campaignId: string, generation: number): CampaignGenerationToken {
    const token = Object.freeze({
      campaignId,
      generation,
      capturedAtUtc: new Date().toISOString(),
    }) as CampaignGenerationToken;
    trustedTokens.add(token as object);
    return token;
  }

  private readCampaignLifecycleRow(
    campaignId: string
  ): { generation: number; state: CampaignLifecycleState } | undefined {
    const row = this.db
      .prepare('SELECT campaign_generation, lifecycle_state FROM campaigns WHERE id = ?')
      .get(campaignId);
    if (!row) return undefined;
    const plain = toPlain<{ campaign_generation: number; lifecycle_state: CampaignLifecycleState }>(row);
    return {
      generation: Number(plain.campaign_generation),
      state: plain.lifecycle_state,
    };
  }

  private syncCoordinator(campaignId: string, generation: number, state: CampaignLifecycleState): void {
    this.coordinatorActiveGenerations.set(campaignId, { generation, state });
  }

  public isCacheEntryCurrent(campaignId: string, entryGeneration: number): boolean {
    const cid = assertCampaignId(campaignId);
    const local = this.coordinatorActiveGenerations.get(cid);
    if (local) {
      return local.state === 'active' && local.generation === entryGeneration;
    }
    const row = this.readCampaignLifecycleRow(cid);
    if (!row) return false;
    this.syncCoordinator(cid, row.generation, row.state);
    return row.state === 'active' && row.generation === entryGeneration;
  }

  public capture(campaignId: string): CampaignGenerationToken {
    const cid = assertCampaignId(campaignId);
    const row = this.readCampaignLifecycleRow(cid);
    if (!row) {
      throw new Error(`CAMPAIGN_NOT_FOUND: ${cid}`);
    }
    if (row.state !== 'active') {
      throw new Error(`CAMPAIGN_NOT_ACTIVE: ${cid} (state=${row.state})`);
    }
    this.syncCoordinator(cid, row.generation, row.state);
    return this.issueToken(cid, row.generation);
  }

  public commitIfCurrent<T>(
    token: CampaignGenerationToken,
    operation: (txContext: { campaignId: string; generation: number }) => T extends PromiseLike<unknown> ? never : T
  ): CommitIfCurrentResult<T> {
    assertTrustedGenerationToken(token);
    const cid = token.campaignId;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.readCampaignLifecycleRow(cid);
      if (!row || row.generation !== token.generation) {
        this.db.exec('ROLLBACK');
        return { committed: false, reason: 'STALE_GENERATION' };
      }
      if (row.state !== 'active') {
        this.db.exec('ROLLBACK');
        return { committed: false, reason: 'CAMPAIGN_NOT_ACTIVE' };
      }

      const result = operation({ campaignId: cid, generation: token.generation });
      // Guarda em runtime contra callbacks assíncronos / thenables dentro da transação
      if (result && (typeof result === 'object' || typeof result === 'function') && typeof (result as { then?: unknown }).then === 'function') {
        throw new Error('ASYNC_CALLBACK_FORBIDDEN_IN_TRANSACTION: commitIfCurrent exige operação síncrona.');
      }

      this.db.exec('COMMIT');
      this.syncCoordinator(cid, row.generation, row.state);
      return { committed: true, value: result };
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Já revertida
      }
      throw err;
    }
  }

  public publishCacheIfCurrent<T>(
    token: CampaignGenerationToken,
    cacheWrite: (entryMeta: { campaignId: string; generation: number }) => T
  ): PublishCacheResult<T> {
    assertTrustedGenerationToken(token);
    const cid = token.campaignId;
    const local = this.coordinatorActiveGenerations.get(cid);
    const current = local ?? this.readCampaignLifecycleRow(cid);
    if (!current || current.generation !== token.generation) {
      return { published: false, reason: 'STALE_GENERATION' };
    }
    if (current.state !== 'active') {
      return { published: false, reason: 'CAMPAIGN_NOT_ACTIVE' };
    }
    this.syncCoordinator(cid, current.generation, current.state);
    const value = cacheWrite({ campaignId: cid, generation: token.generation });
    return { published: true, value };
  }

  public beginReset(campaignId: string): CampaignGenerationToken {
    const cid = assertCampaignId(campaignId);
    this.db.exec('BEGIN IMMEDIATE');
    let nextGen = 0;
    try {
      const row = this.readCampaignLifecycleRow(cid);
      if (!row) {
        throw new Error(`CAMPAIGN_NOT_FOUND: ${cid}`);
      }
      if (row.state === 'resetting' || row.state === 'deleting') {
        throw new Error(`LIFECYCLE_CONFLICT: campanha ${cid} já está em estado ${row.state}.`);
      }
      nextGen = row.generation + 1;
      this.db
        .prepare("UPDATE campaigns SET campaign_generation = ?, lifecycle_state = 'resetting' WHERE id = ?")
        .run(nextGen, cid);
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Já revertida
      }
      throw err;
    }

    // Linearização ordenada após COMMIT antes de devolver controle
    this.syncCoordinator(cid, nextGen, 'resetting');
    this.emitCacheInvalidation(cid, nextGen);
    return this.issueToken(cid, nextGen);
  }

  public completeReset(token: CampaignGenerationToken, onResetDataInTx?: (campaignId: string) => void): void {
    assertTrustedGenerationToken(token);
    const cid = token.campaignId;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.readCampaignLifecycleRow(cid);
      if (!row || row.generation !== token.generation || row.state !== 'resetting') {
        throw new Error(`STALE_GENERATION: completeReset inválido para ${cid}.`);
      }
      if (onResetDataInTx) {
        onResetDataInTx(cid);
      }
      this.db.prepare("UPDATE campaigns SET lifecycle_state = 'active' WHERE id = ?").run(cid);
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Já revertida
      }
      throw err;
    }
    this.syncCoordinator(cid, token.generation, 'active');
  }

  public beginDelete(campaignId: string): CampaignGenerationToken {
    const cid = assertCampaignId(campaignId);
    this.db.exec('BEGIN IMMEDIATE');
    let nextGen = 0;
    try {
      const row = this.readCampaignLifecycleRow(cid);
      if (!row) {
        throw new Error(`CAMPAIGN_NOT_FOUND: ${cid}`);
      }
      if (row.state === 'resetting' || row.state === 'deleting') {
        throw new Error(`LIFECYCLE_CONFLICT: campanha ${cid} já está em estado ${row.state}.`);
      }
      nextGen = row.generation + 1;
      this.db
        .prepare("UPDATE campaigns SET campaign_generation = ?, lifecycle_state = 'deleting' WHERE id = ?")
        .run(nextGen, cid);
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Já revertida
      }
      throw err;
    }

    // Linearização ordenada após COMMIT antes de devolver controle
    this.syncCoordinator(cid, nextGen, 'deleting');
    this.emitCacheInvalidation(cid, nextGen);
    return this.issueToken(cid, nextGen);
  }

  /**
   * Modelo A — Exclusão física em transação única seguindo a ordem topológica verificada em AUDITORIA_DDL_FASE_B.md.
   */
  public completeDelete(token: CampaignGenerationToken): void {
    assertTrustedGenerationToken(token);
    const cid = token.campaignId;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.readCampaignLifecycleRow(cid);
      if (!row) {
        throw new Error(`CAMPAIGN_NOT_FOUND: ${cid}`);
      }
      if (row.generation !== token.generation || row.state !== 'deleting') {
        throw new Error(`STALE_GENERATION: completeDelete inválido para ${cid}.`);
      }
      this.executeOrderedCampaignPhysicalDelete(cid);
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Já revertida
      }
      throw err;
    }
    this.coordinatorActiveGenerations.delete(cid);
    this.emitCacheInvalidation(cid, token.generation + 1);
  }

  /**
   * Ordem topológica verificada (folhas -> raiz) após desvincular FKs RESTRICT e remover FTS5.
   */
  public executeOrderedCampaignPhysicalDelete(campaignId: string): void {
    const cid = assertCampaignId(campaignId);
    // 1. Esvaziar primeiro os índices de busca: cada linha mexida depois procura a si mesma neles, um por um
    this.db.prepare('DELETE FROM events_fts WHERE campaign_id = ?').run(cid);
    this.db.prepare('DELETE FROM campaign_memories_fts WHERE campaign_id = ?').run(cid);

    // 2. Desvincular referências opcionais protegidas por ON DELETE RESTRICT, só onde existem
    this.db.prepare('UPDATE events SET target_player_id = NULL WHERE campaign_id = ? AND target_player_id IS NOT NULL').run(cid);
    this.db.prepare('UPDATE memory_summaries SET up_to_event_id = NULL WHERE campaign_id = ? AND up_to_event_id IS NOT NULL').run(cid);
    this.db.prepare('UPDATE campaign_memories SET supersedes_id = NULL WHERE campaign_id = ? AND supersedes_id IS NOT NULL').run(cid);

    // 3. Nível 3 -> Nível 2 -> Nível 1 -> Nível 0 (Raiz)
    const orderedTables = [
      'memory_summaries', // Nível 3
      'events', // Nível 2
      'characters', // Nível 2
      'campaign_memories', // Nível 1
      'memory_telemetry', // Nível 1
      'dice_requests', // Nível 1
      'players', // Nível 1
      'entities', // Nível 1
      'combats', // Nível 1
      'tactical_maps', // Nível 1
      'world_maps', // Nível 1
      'campaign_secrets', // Nível 1
      'ai_usage_logs', // Nível 1
    ];
    for (const table of orderedTables) {
      this.db.prepare(`DELETE FROM ${table} WHERE campaign_id = ?`).run(cid);
    }
    // Nível 0 (Raiz)
    this.db.prepare('DELETE FROM campaigns WHERE id = ?').run(cid);
  }

  /**
   * Recupera transições interrompidas por queda antes do completeReset/completeDelete.
   */
  public recoverInterruptedTransitions(): { abortedResets: string[]; resumedDeletes: string[] } {
    const rows = this.db
      .prepare("SELECT id, campaign_generation, lifecycle_state FROM campaigns WHERE lifecycle_state != 'active'")
      .all() as Array<{ id: string; campaign_generation: number; lifecycle_state: CampaignLifecycleState }>;

    const abortedResets: string[] = [];
    const resumedDeletes: string[] = [];

    for (const row of rows) {
      if (row.lifecycle_state === 'resetting') {
        const token = this.issueToken(row.id, Number(row.campaign_generation));
        this.completeReset(token);
        abortedResets.push(row.id);
      } else if (row.lifecycle_state === 'deleting') {
        const token = this.issueToken(row.id, Number(row.campaign_generation));
        this.completeDelete(token);
        resumedDeletes.push(row.id);
      } else {
        throw new Error(`LIFECYCLE_CORRUPTED_STATE: campanha ${row.id} em estado inválido (${String(row.lifecycle_state)}).`);
      }
    }

    return { abortedResets, resumedDeletes };
  }
}
