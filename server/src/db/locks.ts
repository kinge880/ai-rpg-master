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

  constructor(
    public readonly lockPath: string,
    private readonly ownerRole: 'server' | 'migrator',
    private readonly targetVersion?: number
  ) {}

  public acquire(): void {
    if (this.acquired) return;
    fs.mkdirSync(path.dirname(this.lockPath), { recursive: true });
    const payload: LockFilePayload = {
      pid: process.pid,
      processStartTime: PROCESS_START_TIME_ISO,
      hostname: os.hostname(),
      startedAtUtc: new Date().toISOString(),
      ownerRole: this.ownerRole,
      ...(this.targetVersion !== undefined ? { targetVersion: this.targetVersion } : {}),
    };

    try {
      const fd = fs.openSync(this.lockPath, 'wx');
      try {
        fs.writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      this.acquired = true;
      return;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'EEXIST') {
        throw err;
      }
    }

    // Lock já existe: verificar se pertence a processo morto no mesmo host.
    // Regra de segurança: é PROIBIDO remover lock cujo proprietário não possa ser verificado com segurança.
    let existing: Partial<LockFilePayload> | null = null;
    try {
      existing = JSON.parse(fs.readFileSync(this.lockPath, 'utf8')) as Partial<LockFilePayload>;
    } catch {
      throw new Error(`LOCK_HELD_UNVERIFIABLE: ${this.lockPath} existe e não pôde ser verificado.`);
    }

    if (!existing || existing.hostname !== os.hostname() || typeof existing.pid !== 'number') {
      throw new Error(
        `LOCK_HELD_FOREIGN_OR_UNVERIFIABLE: ${this.lockPath} pertence a outro host ou proprietário não verificável.`
      );
    }

    if (isLocalProcessAlive(existing.pid)) {
      throw new Error(
        `LOCK_HELD: ${this.lockPath} está ativo (pid=${existing.pid}, role=${existing.ownerRole ?? 'unknown'}).`
      );
    }

    // Proprietário local comprovadamente morto: remover lock abandonado e tentar novamente uma vez.
    fs.unlinkSync(this.lockPath);
    const fd = fs.openSync(this.lockPath, 'wx');
    try {
      fs.writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    this.acquired = true;
  }

  public release(): void {
    if (!this.acquired) return;
    try {
      if (fs.existsSync(this.lockPath)) {
        const raw = fs.readFileSync(this.lockPath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<LockFilePayload>;
        if (parsed.pid === process.pid && parsed.hostname === os.hostname()) {
          fs.unlinkSync(this.lockPath);
        }
      }
    } catch {
      // Melhor esforço na liberação do próprio lock
    } finally {
      this.acquired = false;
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
