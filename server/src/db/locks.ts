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

  private writeExclusiveLock(payload: LockFilePayload): void {
    const fd = fs.openSync(this.lockPath, 'wx');
    try {
      fs.writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    this.acquired = true;
    this.ownedNonce = payload.lockNonce;
  }

  public acquire(): void {
    if (this.acquired) return;
    fs.mkdirSync(path.dirname(this.lockPath), { recursive: true });
    const payload = this.buildPayload();

    try {
      this.writeExclusiveLock(payload);
      return;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'EEXIST') {
        throw err;
      }
    }

    // Lock já existe: usar lock auxiliar atômico de recuperação (.recover.lock) para evitar corrida entre 2 recuperadores
    const recoverLockPath = `${this.lockPath}.recover.lock`;
    let recoverFd: number;
    try {
      recoverFd = fs.openSync(recoverLockPath, 'wx');
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'EEXIST') {
        throw new Error(`LOCK_HELD_RECOVERY_IN_PROGRESS: recuperação concorrente já em andamento para ${this.lockPath}.`);
      }
      throw err;
    }

    try {
      fs.writeFileSync(recoverFd, JSON.stringify({ pid: process.pid, processStartTime: PROCESS_START_TIME_ISO }), 'utf8');
      fs.closeSync(recoverFd);

      let existing: Partial<LockFilePayload> | null = null;
      try {
        existing = JSON.parse(fs.readFileSync(this.lockPath, 'utf8')) as Partial<LockFilePayload>;
      } catch (readErr: unknown) {
        if ((readErr as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
          // O proprietário acabou de liberar o lock normalmente; tentar adquirir
          this.writeExclusiveLock(payload);
          return;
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

      if (existing.pid === process.pid && existing.processStartTime === PROCESS_START_TIME_ISO) {
        throw new Error(
          `LOCK_HELD: ${this.lockPath} está ativo no processo atual (pid=${existing.pid}, role=${existing.ownerRole ?? 'unknown'}).`
        );
      }

      if (isLocalProcessAlive(existing.pid)) {
        throw new Error(
          `LOCK_HELD: ${this.lockPath} está ativo (pid=${existing.pid}, role=${existing.ownerRole ?? 'unknown'}).`
        );
      }

      // Confirmar o mesmo lockNonce antes de remover o lock abandonado
      const reRead = JSON.parse(fs.readFileSync(this.lockPath, 'utf8')) as Partial<LockFilePayload>;
      if (reRead.lockNonce !== existing.lockNonce) {
        throw new Error(`LOCK_HELD: ${this.lockPath} mudou de proprietário durante a verificação.`);
      }

      fs.unlinkSync(this.lockPath);
      this.writeExclusiveLock(payload);
    } finally {
      try {
        if (fs.existsSync(recoverLockPath)) fs.unlinkSync(recoverLockPath);
      } catch {
        // ignore
      }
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
