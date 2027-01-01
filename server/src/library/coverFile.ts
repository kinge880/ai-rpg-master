import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 10 * 1024 * 1024;

/** Só o conteúdo decide o tipo: o nome e o que o arquivo diz de si não valem. */
export function imageKind(bytes: Buffer): 'png' | 'jpg' | 'webp' | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return undefined;
}

/** Lê uma imagem gerada aqui. Endereço de fora ou caminho estranho não é lido. */
export function readMedia(url: string | undefined, mediaDir: string | undefined): Buffer | undefined {
  const name = url?.match(/^\/media\/([\w.-]+)$/)?.[1];
  if (!name || !mediaDir) return undefined;
  try {
    return fs.readFileSync(path.join(mediaDir, path.basename(name)));
  } catch {
    return undefined;
  }
}

/** A capa vai dentro do arquivo da história: o endereço local não abriria em outro computador. */
export function coverToDataUrl(url: string | undefined, mediaDir: string | undefined): string | undefined {
  const bytes = readMedia(url, mediaDir);
  const kind = bytes && imageKind(bytes);
  return kind && bytes.length <= MAX_BYTES ? `data:image/${kind === 'jpg' ? 'jpeg' : kind};base64,${bytes.toString('base64')}` : undefined;
}

export function coverFromDataUrl(data: string, mediaDir: string): string | undefined {
  const base64 = data.match(/^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/)?.[1];
  if (!base64) return undefined;
  const bytes = Buffer.from(base64, 'base64');
  const kind = imageKind(bytes);
  if (!kind || bytes.length > MAX_BYTES) return undefined;
  const name = `capa-${crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 24)}.${kind}`;
  fs.writeFileSync(path.join(mediaDir, name), bytes);
  return `/media/${name}`;
}
