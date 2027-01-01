import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

const VALID_DAYS = 800;

interface SavedCertificate {
  ip: string;
  expires: number;
  key: string;
  cert: string;
}

/** Certificado próprio deste computador, guardado ao lado do banco. Muda quando o endereço na rede muda. */
async function certificateFor(ip: string, file: string): Promise<SavedCertificate> {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf-8')) as SavedCertificate;
    if (saved.ip === ip && saved.key && saved.expires > Date.now() + 7 * 86_400_000) return saved;
  } catch {
    // primeiro uso
  }
  const { generate } = await import('selfsigned');
  const expires = new Date(Date.now() + VALID_DAYS * 86_400_000);
  const pems = await generate([{ name: 'commonName', value: 'AI RPG Master' }], {
    keySize: 2048,
    algorithm: 'sha256',
    notAfterDate: expires,
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }, { type: 7, ip }] },
    ],
  });
  const made = { ip, expires: expires.getTime(), key: pems.private, cert: pems.cert };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(made), { mode: 0o600 });
  return made;
}

/**
 * Segunda porta, com HTTPS, para o navegador do celular liberar o microfone. Atende as mesmas rotas.
 * Se não der certo, a mesa continua funcionando em HTTP.
 */
export async function createLocalHttps(fastify: FastifyInstance, ip: string, file: string): Promise<https.Server | undefined> {
  try {
    const { key, cert } = await certificateFor(ip, file);
    await fastify.ready();
    return https.createServer({ key, cert }, (req, res) => fastify.routing(req, res));
  } catch (err) {
    console.warn(`[HTTPS] Microfone no celular indisponível: ${(err as Error).message}`);
    return undefined;
  }
}
