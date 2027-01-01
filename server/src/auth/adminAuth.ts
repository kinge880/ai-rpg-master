import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingHttpHeaders } from 'node:http';
import path from 'node:path';
import { cameFromOutside } from '../net/outsideAccess.js';

const PIN_FILE = 'pin-do-anfitriao.txt';
const MAX_WRONG_PINS = 10;
const BLOCK_MS = 10 * 60 * 1000;

export function isLoopbackAddress(ip?: string): boolean {
  if (!ip) return false;
  const clean = ip.trim().toLowerCase();
  return clean === '127.0.0.1' || clean === '::1' || clean === '::ffff:127.0.0.1';
}

const newPin = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');

/** PIN escolhido no .env ou, sem ele, um sorteado para esta instalação e guardado junto do banco. */
export function resolveAdminToken(override?: string, dataDir?: string): string {
  const chosen = override?.trim() || (process.env.ADMIN_PIN || process.env.ADMIN_TOKEN || '').trim();
  if (chosen) return chosen;
  if (!dataDir) return newPin();
  const file = path.join(dataDir, PIN_FILE);
  const saved = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
  if (saved) return saved;
  const pin = newPin();
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, `${pin}\n`, { mode: 0o600 });
  return pin;
}

const hostName = (host: string): string => host.toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');

/** Uma página de outro site, aberta no navegador de alguém da casa, não pode falar com o jogo. */
export function isForeignPage(headers: IncomingHttpHeaders): boolean {
  const { origin, host } = headers;
  if (!origin) return false;
  try {
    return new URL(origin).host !== host?.toLowerCase();
  } catch {
    return true;
  }
}

export interface HostRequest {
  ip?: string;
  token?: string;
  headers: IncomingHttpHeaders;
}

/** Decide quem é o anfitrião. No próprio computador o PIN é dispensado; fora dele, errar demais bloqueia o aparelho. */
export class HostGate {
  private readonly wrong = new Map<string, { pins: Set<string>; until: number }>();

  constructor(
    public readonly pin: string,
    private readonly requireLocalAuth = false
  ) {}

  public isBlocked(ip = '', now = Date.now()): boolean {
    const seen = this.wrong.get(ip);
    if (seen && seen.until <= now) this.wrong.delete(ip);
    return (this.wrong.get(ip)?.pins.size ?? 0) >= MAX_WRONG_PINS;
  }

  public checkPin(token: string | undefined, ip = '', now = Date.now()): boolean {
    const sent = crypto.createHash('sha256').update((token ?? '').trim()).digest();
    if (!token?.trim() || this.isBlocked(ip, now)) return false;
    if (crypto.timingSafeEqual(sent, crypto.createHash('sha256').update(this.pin).digest())) return true;
    // Só PINs diferentes contam: um aparelho com o PIN antigo guardado repete o mesmo erro sem querer.
    const seen = this.wrong.get(ip) ?? { pins: new Set<string>(), until: 0 };
    seen.pins.add(sent.toString('hex'));
    seen.until = now + BLOCK_MS;
    this.wrong.set(ip, seen);
    return false;
  }

  public allows({ ip, token, headers }: HostRequest): boolean {
    // Pelo link externo ninguém é anfitrião, nem com o PIN.
    if (cameFromOutside(headers) || isForeignPage(headers)) return false;
    if (this.checkPin(token, ip)) return true;
    // Um endereço de fora que aponta para este computador (DNS trocado) chega com outro nome em Host.
    const local = !headers.host || ['localhost', '127.0.0.1', '::1'].includes(hostName(headers.host));
    return !this.requireLocalAuth && !headers['x-forwarded-for'] && isLoopbackAddress(ip) && local;
  }
}
