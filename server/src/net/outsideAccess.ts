import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { spawn, type ChildProcess } from 'node:child_process';
import type { FastifyInstance } from 'fastify';

const COOKIE = 'rpg_convite';
const START_TIMEOUT_MS = 30_000;
const OUTSIDE_MARK = 'x-rpg-de-fora';

/** O pedido veio pelo link externo: nada de anfitrião vale para ele, nem com o PIN certo. */
export const cameFromOutside = (headers: IncomingMessage['headers']): boolean => headers[OUTSIDE_MARK] !== undefined;

export interface OutsideStatus {
  state: 'desligado' | 'abrindo' | 'ligado';
  installed: boolean;
  /** Endereço com o convite; some quando o acesso é desligado. */
  inviteBase?: string;
  error?: string;
}

const WINDOWS_PATHS = ['C:\\Program Files (x86)\\cloudflared\\cloudflared.exe', 'C:\\Program Files\\cloudflared\\cloudflared.exe'];

/** O instalador do Windows só põe o programa no PATH das janelas abertas depois dele. */
function findTunnel(): string | undefined {
  const own = process.env.CLOUDFLARED_PATH;
  if (own) return fs.existsSync(own) ? own : undefined;
  const fixed = WINDOWS_PATHS.find((p) => process.platform === 'win32' && fs.existsSync(p));
  if (fixed) return fixed;
  const name = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const sep = process.platform === 'win32' ? ';' : ':';
  return (process.env.PATH ?? '').split(sep).filter(Boolean).map((dir) => `${dir}${process.platform === 'win32' ? '\\' : '/'}${name}`).find((p) => fs.existsSync(p));
}

/**
 * Abre a mesa para amigos em outra cidade por um túnel temporário do Cloudflare, só enquanto o anfitrião quiser.
 * O túnel chega a uma porta própria, que só este computador alcança: quem entra por ela precisa do convite
 * e nunca é tratado como anfitrião.
 */
export class OutsideAccess {
  private child?: ChildProcess;
  private server?: http.Server;
  private secret = '';
  private url?: string;
  private error?: string;
  private opening?: Promise<OutsideStatus>;

  constructor(
    private readonly fastify: FastifyInstance,
    private readonly attach: (server: http.Server) => void,
    private readonly tunnel: () => string | undefined = findTunnel
  ) {}

  public status(): OutsideStatus {
    return {
      state: this.opening ? 'abrindo' : this.url ? 'ligado' : 'desligado',
      installed: Boolean(this.tunnel()),
      ...(this.url ? { inviteBase: `${this.url}/convite/${this.secret}` } : {}),
      ...(this.error ? { error: this.error } : {}),
    };
  }

  private invited(req: IncomingMessage): boolean {
    const sent = (req.headers.cookie ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? '';
    return this.matches(sent);
  }

  private matches(sent: string): boolean {
    const a = Buffer.from(sent);
    const b = Buffer.from(this.secret);
    return b.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  /** Porta só para visitas. Separada do túnel para poder ser testada sem internet. */
  public async openGate(): Promise<{ port: number; secret: string }> {
    this.secret = crypto.randomBytes(24).toString('base64url');
    await this.fastify.ready();
    const server = http.createServer();
    // O Socket.IO se liga ao servidor e atende os próprios pedidos; a conferência do convite vem antes dele.
    this.attach(server);
    const socketRequest = server.listeners('request') as Array<(...args: unknown[]) => void>;
    const socketUpgrade = server.listeners('upgrade') as Array<(...args: unknown[]) => void>;
    server.removeAllListeners('request').removeAllListeners('upgrade');

    server.on('request', (req, res) => {
      req.headers[OUTSIDE_MARK] = '1';
      const [, sent, rest] = req.url?.match(/^\/convite\/([\w-]+)(\/[^?#]*)?/) ?? [];
      if (sent && this.matches(sent)) {
        // Só caminhos desta casa: "//outro.site" levaria a visita para fora.
        const to = `/${(rest ?? '').replace(/^\/+/, '')}`;
        res.writeHead(302, {
          Location: to,
          'Set-Cookie': `${COOKIE}=${this.secret}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${14 * 86_400}`,
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        });
        res.end();
        return;
      }
      if (!this.invited(req)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('<!doctype html><html lang="pt-BR"><meta name="viewport" content="width=device-width"><title>Convite necessário</title><body style="font:18px/1.5 system-ui;background:#0b0d12;color:#e8e2d6;max-width:28rem;margin:20vh auto;padding:0 1.5rem"><h1>Esta mesa é só para convidados</h1><p>Peça ao anfitrião o link do convite e abra por ele. Links antigos deixam de valer quando o acesso é desligado.</p></body></html>');
        return;
      }
      if (req.url?.startsWith('/socket.io/')) for (const l of socketRequest) l.call(server, req, res);
      else this.fastify.routing(req, res);
    });
    server.on('upgrade', (req, socket, head) => {
      req.headers[OUTSIDE_MARK] = '1';
      if (!this.invited(req)) return void socket.destroy();
      for (const l of socketUpgrade) l.call(server, req, socket, head);
    });
    // Uma conexão do jogo já aberta não cai com closeAllConnections.
    server.on('connection', (socket) => server.once('close-visits', () => socket.destroy()));
    server.setMaxListeners(0);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    this.server = server;
    return { port: (server.address() as AddressInfo).port, secret: this.secret };
  }

  public open(): Promise<OutsideStatus> {
    if (this.url) return Promise.resolve(this.status());
    this.opening ??= this.start().finally(() => (this.opening = undefined));
    return this.opening.then(() => this.status());
  }

  private async start(): Promise<OutsideStatus> {
    this.error = undefined;
    const program = this.tunnel();
    if (!program) {
      this.error = 'Falta instalar o programa do túnel.';
      return this.status();
    }
    try {
      const { port } = await this.openGate();
      const child = spawn(program, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      this.child = child;
      process.once('exit', () => child.kill());
      this.url = await new Promise<string>((resolve, reject) => {
        let log = '';
        const timer = setTimeout(() => reject(new Error('O túnel demorou demais para abrir. Confira a internet e tente de novo.')), START_TIMEOUT_MS);
        const read = (part: Buffer) => {
          log = (log + part.toString()).slice(-8000);
          const found = log.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/g)?.find((u) => !u.startsWith('https://api.'));
          if (found) {
            clearTimeout(timer);
            resolve(found);
          }
        };
        child.stdout.on('data', read);
        child.stderr.on('data', read);
        child.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        child.once('exit', () => {
          clearTimeout(timer);
          reject(new Error('O túnel fechou antes de abrir o link.'));
        });
      });
      child.once('exit', () => {
        if (this.child !== child) return;
        this.close();
        this.error = 'O túnel caiu. Ligue de novo para receber outro link.';
      });
    } catch (err) {
      this.close();
      this.error = (err as Error).message;
    }
    return this.status();
  }

  /** Desliga o túnel, derruba quem está de fora e invalida o convite. */
  public close(): void {
    const { child, server } = this;
    this.child = undefined;
    this.server = undefined;
    this.url = undefined;
    this.secret = '';
    this.error = undefined;
    child?.kill();
    server?.emit('close-visits');
    server?.close();
  }
}
