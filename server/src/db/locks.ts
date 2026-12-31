import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface LockFilePayload {
  pid: number;
  processStartTime: string;
  hostname: string;
  startedAtUtc: string;
  ownerRole: 'server' | 'migrator';
  lockNonce: string;
  targetVersion?: number;
}

export interface RecoverLockPayload {
  pid: number;
  processStartTime: string;
  hostname: string;
  startedAtUtc: string;
  recoverNonce: string;
  targetLockNonce: string;
}

interface ReapLockPayload {
  pid: number;
  processStartTime: string;
  hostname: string;
  startedAtUtc: string;
  reapNonce: string;
  targetRecoverNonce: string;
}

export interface AcquireLockOptions {
  onRecoveryStage?: (stage: 'acquired_recover_lock' | 'unlinked_primary') => void;
}

const PROCESS_START_TIME_ISO = new Date(Date.now() - Math.floor(process.uptime() * 1000)).toISOString();

function isLocalProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return code === 'EPERM';
  }
}

export class ExclusiveFileLock {
  private acquired = false;
  private ownedNonce?: string;

  constructor(
    public readonly lockPath: string,
    private readonly ownerRole: 'server' | 'migrator',
    private readonly targetVersion?: number
  ) {}

  private buildPayload(): LockFilePayload {
    return {
      pid: process.pid,
      processStartTime: PROCESS_START_TIME_ISO,
      hostname: os.hostname(),
      startedAtUtc: new Date().toISOString(),
      ownerRole: this.ownerRole,
      lockNonce: crypto.randomUUID(),
      ...(this.targetVersion !== undefined ? { targetVersion: this.targetVersion } : {}),
    };
  }

  private writeExclusiveFile(filePath: string, payload: unknown): void {
    const fd = fs.openSync(filePath, 'wx');
    try {
      fs.writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }

  private releaseOwnedFile(
    filePath: string,
    nonceField: 'lockNonce' | 'recoverNonce' | 'reapNonce',
    expectedNonce: string
  ): void {
    try {
      if (!fs.existsSync(filePath)) return;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
      if (
        parsed.pid === process.pid &&
        parsed.hostname === os.hostname() &&
        parsed[nonceField] === expectedNonce
      ) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // Melhor esforço: nunca remover arquivo que não pertença comprovadamente a este processo/nonce
    }
  }

  private writeExclusiveLock(payload: LockFilePayload): void {
    this.writeExclusiveFile(this.lockPath, payload);
    this.acquired = true;
    this.ownedNonce = payload.lockNonce;
  }

  private acquireRecoverLock(recoverLockPath: string, targetLockNonce: string): RecoverLockPayload {
    const myRecoverPayload: RecoverLockPayload = {
      pid: process.pid,
      processStartTime: PROCESS_START_TIME_ISO,
      hostname: os.hostname(),
      startedAtUtc: new Date().toISOString(),
      recoverNonce: crypto.randomUUID(),
      targetLockNonce,
    };

    try {
      this.writeExclusiveFile(recoverLockPath, myRecoverPayload);
      return myRecoverPayload;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'EEXIST') throw err;
    }

    let existingRecover: Partial<RecoverLockPayload> | null = null;
    try {
      existingRecover = JSON.parse(fs.readFileSync(recoverLockPath, 'utf8')) as Partial<RecoverLockPayload>;
    } catch (readErr: unknown) {
      if ((readErr as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
        this.writeExclusiveFile(recoverLockPath, myRecoverPayload);
        return myRecoverPayload;
      }
      throw new Error(
        `LOCK_HELD_RECOVERY_UNVERIFIABLE: ${recoverLockPath} existe e não pôde ser verificado.`
      );
    }

    if (
      !existingRecover ||
      existingRecover.hostname !== os.hostname() ||
      typeof existingRecover.pid !== 'number' ||
      typeof existingRecover.processStartTime !== 'string' ||
      typeof existingRecover.recoverNonce !== 'string'
    ) {
      throw new Error(
        `LOCK_HELD_RECOVERY_UNVERIFIABLE: ${recoverLockPath} pertence a outro host ou é inválido.`
      );
    }

    if (
      (existingRecover.pid === process.pid && existingRecover.processStartTime === PROCESS_START_TIME_ISO) ||
      isLocalProcessAlive(existingRecover.pid)
    ) {
      throw new Error(
        `LOCK_HELD_RECOVERY_IN_PROGRESS: recuperação concorrente ativa para ${this.lockPath} (pid=${existingRecover.pid}).`
      );
    }

    // O .recover.lock pertence a um processo local morto: adquirir lock atômico de ceifa (.reap.<nonce>.lock)
    const deadRecoverNonce = existingRecover.recoverNonce;
    const reapPath = `${recoverLockPath}.reap.${deadRecoverNonce}.lock`;
    const myReapPayload: ReapLockPayload = {
      pid: process.pid,
      processStartTime: PROCESS_START_TIME_ISO,
      hostname: os.hostname(),
      startedAtUtc: new Date().toISOString(),
      reapNonce: crypto.randomUUID(),
      targetRecoverNonce: deadRecoverNonce,
    };

    try {
      this.writeExclusiveFile(reapPath, myReapPayload);
    } catch (reapErr: unknown) {
      const reapCode = (reapErr as NodeJS.ErrnoException | undefined)?.code;
      if (reapCode !== 'EEXIST') throw reapErr;

      let existingReap: Partial<ReapLockPayload> | null = null;
      try {
        existingReap = JSON.parse(fs.readFileSync(reapPath, 'utf8')) as Partial<ReapLockPayload>;
      } catch (readReapErr: unknown) {
        if ((readReapErr as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
          this.writeExclusiveFile(reapPath, myReapPayload);
          existingReap = null;
        } else {
          throw new Error(`LOCK_HELD_RECOVERY_IN_PROGRESS: ceifa concorrente não verificável em ${reapPath}.`);
        }
      }

      if (existingReap) {
        const reapAlive =
          existingReap.hostname === os.hostname() &&
          typeof existingReap.pid === 'number' &&
          ((existingReap.pid === process.pid && existingReap.processStartTime === PROCESS_START_TIME_ISO) ||
            isLocalProcessAlive(existingReap.pid));
        if (reapAlive || existingReap.hostname !== os.hostname() || typeof existingReap.reapNonce !== 'string') {
          throw new Error(`LOCK_HELD_RECOVERY_IN_PROGRESS: recuperação concorrente já ceifando ${recoverLockPath}.`);
        }
        // Limpeza única e limitada de reap lock órfão de processo morto usando rename antes de unlink
        const reReadReap = JSON.parse(fs.readFileSync(reapPath, 'utf8')) as Partial<ReapLockPayload>;
        if (reReadReap.reapNonce !== existingReap.reapNonce) {
          throw new Error(`LOCK_HELD_RECOVERY_IN_PROGRESS: ${reapPath} mudou de proprietário.`);
        }
        const deadReapTombstone = `${reapPath}.dead.${crypto.randomUUID()}`;
        try {
          fs.renameSync(reapPath, deadReapTombstone);
          fs.unlinkSync(deadReapTombstone);
        } catch {
          throw new Error(`LOCK_HELD_RECOVERY_IN_PROGRESS: corrida ao limpar ${reapPath}.`);
        }
        try {
          this.writeExclusiveFile(reapPath, myReapPayload);
        } catch (retryErr: unknown) {
          if ((retryErr as NodeJS.ErrnoException | undefined)?.code === 'EEXIST') {
            throw new Error(`LOCK_HELD_RECOVERY_IN_PROGRESS: recuperação concorrente venceu ${reapPath}.`);
          }
          throw retryErr;
        }
      }
    }

    try {
      let reReadRecover: Partial<RecoverLockPayload> | null = null;
      try {
        reReadRecover = JSON.parse(fs.readFileSync(recoverLockPath, 'utf8')) as Partial<RecoverLockPayload>;
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
          throw new Error(`LOCK_HELD_RECOVERY_UNVERIFIABLE: erro ao reler ${recoverLockPath}.`);
        }
      }

      if (reReadRecover) {
        if (reReadRecover.recoverNonce !== deadRecoverNonce) {
          throw new Error(`LOCK_HELD_RECOVERY_IN_PROGRESS: ${recoverLockPath} foi assumido por outro recuperador.`);
        }
        fs.unlinkSync(recoverLockPath);
      }

      try {
        this.writeExclusiveFile(recoverLockPath, myRecoverPayload);
        return myRecoverPayload;
      } catch (createErr: unknown) {
        if ((createErr as NodeJS.ErrnoException | undefined)?.code === 'EEXIST') {
          throw new Error(`LOCK_HELD_RECOVERY_IN_PROGRESS: corrida ao recriar ${recoverLockPath}.`);
        }
        throw createErr;
      }
    } finally {
      this.releaseOwnedFile(reapPath, 'reapNonce', myReapPayload.reapNonce);
    }
  }

  public acquire(options?: AcquireLockOptions): void {
    if (this.acquired) return;
    fs.mkdirSync(path.dirname(this.lockPath), { recursive: true });
    const payload = this.buildPayload();
    const recoverLockPath = `${this.lockPath}.recover.lock`;

    // Se um .recover.lock já existe (ex.: queda após unlink do lock primário), serializar via acquireRecoverLock
    if (fs.existsSync(recoverLockPath)) {
      const recoverPayload = this.acquireRecoverLock(recoverLockPath, 'orphaned-recover-lock');
      try {
        options?.onRecoveryStage?.('acquired_recover_lock');
        if (!fs.existsSync(this.lockPath)) {
          this.writeExclusiveLock(payload);
          return;
        }
        // Lock primário ainda existe: validar proprietário e recuperar se morto
        const existingPrimary = JSON.parse(fs.readFileSync(this.lockPath, 'utf8')) as Partial<LockFilePayload>;
        if (
          !existingPrimary ||
          existingPrimary.hostname !== os.hostname() ||
          typeof existingPrimary.pid !== 'number' ||
          typeof existingPrimary.processStartTime !== 'string' ||
          typeof existingPrimary.lockNonce !== 'string'
        ) {
          throw new Error(
            `LOCK_HELD_FOREIGN_OR_UNVERIFIABLE: ${this.lockPath} pertence a outro host ou proprietário não verificável.`
          );
        }
        if (
          (existingPrimary.pid === process.pid && existingPrimary.processStartTime === PROCESS_START_TIME_ISO) ||
          isLocalProcessAlive(existingPrimary.pid)
        ) {
          throw new Error(
            `LOCK_HELD: ${this.lockPath} está ativo (pid=${existingPrimary.pid}, role=${existingPrimary.ownerRole ?? 'unknown'}).`
          );
        }
        fs.unlinkSync(this.lockPath);
        options?.onRecoveryStage?.('unlinked_primary');
        this.writeExclusiveLock(payload);
        return;
      } finally {
        this.releaseOwnedFile(recoverLockPath, 'recoverNonce', recoverPayload.recoverNonce);
      }
    }

    try {
      this.writeExclusiveLock(payload);
      return;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'EEXIST') {
        throw err;
      }
    }

    // Ler e validar o lock primário antes de tentar adquirir o .recover.lock
    let existing: Partial<LockFilePayload> | null = null;
    try {
      existing = JSON.parse(fs.readFileSync(this.lockPath, 'utf8')) as Partial<LockFilePayload>;
    } catch (readErr: unknown) {
      if ((readErr as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
        try {
          this.writeExclusiveLock(payload);
          return;
        } catch (retryErr: unknown) {
          if ((retryErr as NodeJS.ErrnoException | undefined)?.code === 'EEXIST') {
            throw new Error(`LOCK_HELD: ${this.lockPath} foi adquirido por outro processo.`);
          }
          throw retryErr;
        }
      }
      throw new Error(`LOCK_HELD_UNVERIFIABLE: ${this.lockPath} existe e não pôde ser verificado.`);
    }

    if (
      !existing ||
      existing.hostname !== os.hostname() ||
      typeof existing.pid !== 'number' ||
      typeof existing.processStartTime !== 'string' ||
      typeof existing.lockNonce !== 'string'
    ) {
      throw new Error(
        `LOCK_HELD_FOREIGN_OR_UNVERIFIABLE: ${this.lockPath} pertence a outro host ou proprietário não verificável.`
      );
    }

    if (
      (existing.pid === process.pid && existing.processStartTime === PROCESS_START_TIME_ISO) ||
      isLocalProcessAlive(existing.pid)
    ) {
      throw new Error(
        `LOCK_HELD: ${this.lockPath} está ativo (pid=${existing.pid}, role=${existing.ownerRole ?? 'unknown'}).`
      );
    }

    // Lock primário pertence a processo morto: adquirir .recover.lock com identidade, nonce e recuperação segura de crash
    const recoverPayload = this.acquireRecoverLock(recoverLockPath, existing.lockNonce);

    try {
      options?.onRecoveryStage?.('acquired_recover_lock');

      let reRead: Partial<LockFilePayload> | null = null;
      try {
        reRead = JSON.parse(fs.readFileSync(this.lockPath, 'utf8')) as Partial<LockFilePayload>;
      } catch (reReadErr: unknown) {
        if ((reReadErr as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
          try {
            this.writeExclusiveLock(payload);
            return;
          } catch (retryErr: unknown) {
            if ((retryErr as NodeJS.ErrnoException | undefined)?.code === 'EEXIST') {
              throw new Error(`LOCK_HELD: ${this.lockPath} foi adquirido concorrentemente.`);
            }
            throw retryErr;
          }
        }
        throw new Error(`LOCK_HELD_UNVERIFIABLE: ${this.lockPath} não pôde ser relido durante recuperação.`);
      }

      if (reRead.lockNonce !== existing.lockNonce || (typeof reRead.pid === 'number' && isLocalProcessAlive(reRead.pid))) {
        throw new Error(`LOCK_HELD: ${this.lockPath} mudou de proprietário durante a verificação.`);
      }

      fs.unlinkSync(this.lockPath);
      options?.onRecoveryStage?.('unlinked_primary');
      this.writeExclusiveLock(payload);
    } finally {
      this.releaseOwnedFile(recoverLockPath, 'recoverNonce', recoverPayload.recoverNonce);
    }
  }

  public release(): void {
    if (!this.acquired) return;
    try {
      if (fs.existsSync(this.lockPath)) {
        const raw = fs.readFileSync(this.lockPath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<LockFilePayload>;
        if (
          parsed.pid === process.pid &&
          parsed.hostname === os.hostname() &&
          (!this.ownedNonce || parsed.lockNonce === this.ownedNonce)
        ) {
          fs.unlinkSync(this.lockPath);
        }
      }
    } catch {
      // Melhor esforço na liberação do próprio lock
    } finally {
      this.acquired = false;
      this.ownedNonce = undefined;
    }
  }

  public isAcquired(): boolean {
    return this.acquired;
  }
}

export type MigrationMarkerStateName = 'IN_PROGRESS' | 'SWAPPING_STAGING' | 'RECOVERY_REQUIRED';

export interface MigrationStateMarkerData {
  version: number;
  state: MigrationMarkerStateName;
  dbPath: string;
  backupPath: string;
  stagingPath?: string;
  originalSha256: string;
  backupSha256: string;
  stagingSha256?: string;
  updatedAtUtc: string;
  markerSha256: string;
}

export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJsonStringify(item)).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJsonStringify(obj[k])).join(',') + '}';
}

export function computeMarkerSha256(dataWithoutHash: Omit<MigrationStateMarkerData, 'markerSha256'>): string {
  const canonical = canonicalJsonStringify(dataWithoutHash);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function computeFileSha256(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function getMigrationStatePath(dbPath: string): string {
  return `${dbPath}.migration-state.json`;
}

export function getWriterLockPath(dbPath: string): string {
  return `${dbPath}.writer.lock`;
}

export function getMigrateLockPath(dbPath: string): string {
  return `${dbPath}.migrate.lock`;
}

export function writeMigrationStateMarker(
  dbPath: string,
  dataWithoutHash: Omit<MigrationStateMarkerData, 'markerSha256'>
): MigrationStateMarkerData {
  const markerPath = getMigrationStatePath(dbPath);
  const tmpPath = `${markerPath}.tmp`;
  const fullData: MigrationStateMarkerData = {
    ...dataWithoutHash,
    markerSha256: computeMarkerSha256(dataWithoutHash),
  };

  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeFileSync(fd, JSON.stringify(fullData, null, 2), 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, markerPath);
  return fullData;
}

export function readAndValidateMigrationMarker(dbPath: string): {
  exists: boolean;
  valid: boolean;
  data?: MigrationStateMarkerData;
  error?: string;
} {
  const markerPath = getMigrationStatePath(dbPath);
  if (!fs.existsSync(markerPath)) {
    return { exists: false, valid: true };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as MigrationStateMarkerData;
    const { markerSha256, ...rest } = parsed;
    if (!markerSha256 || computeMarkerSha256(rest) !== markerSha256) {
      return { exists: true, valid: false, error: 'MARKER_CHECKSUM_MISMATCH' };
    }
    return { exists: true, valid: true, data: parsed };
  } catch (err: unknown) {
    return {
      exists: true,
      valid: false,
      error: err instanceof Error ? err.message : 'MARKER_PARSE_ERROR',
    };
  }
}

export function clearMigrationStateMarker(dbPath: string): void {
  const markerPath = getMigrationStatePath(dbPath);
  const tmpPath = `${markerPath}.tmp`;
  if (fs.existsSync(markerPath)) fs.unlinkSync(markerPath);
  if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
}
