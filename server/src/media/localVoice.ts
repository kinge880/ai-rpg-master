import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { LocalVoiceStatus } from '@rpg/shared';

const PORT = Number(process.env.VOICE_SERVER_PORT || 3917);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const VOICE_DIR = path.resolve(process.cwd(), 'voice-server');

const pythonPath = () =>
  path.join(VOICE_DIR, '.venv', ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']));

/** O instalador grava este arquivo só depois de a voz falar o teste. */
export function isLocalVoiceInstalled(): boolean {
  return fs.existsSync(path.join(VOICE_DIR, '.venv', 'instalada.txt')) && fs.existsSync(pythonPath());
}

let running: ChildProcess | undefined;

/** Sobe a voz junto com o jogo, uma vez só. Ela encerra sozinha quando o jogo fecha e a entrada padrão é cortada. */
export function startLocalVoice(): void {
  if (running || !isLocalVoiceInstalled()) return;
  console.log('[Voz] Preparando o Cronista das Sombras na placa de vídeo...');
  const child = spawn(pythonPath(), [path.join(VOICE_DIR, 'server.py'), '--porta', String(PORT), '--com-o-jogo'], {
    stdio: ['pipe', 'inherit', 'inherit'],
    env: { ...process.env, PYTHONWARNINGS: 'ignore' },
  });
  running = child;
  const closed = () => (running = undefined);
  child.on('exit', closed);
  child.on('error', (err) => {
    closed();
    console.warn('[Voz] A voz local não abriu:', err.message);
  });
  // Sem isto, um processo que já fechou derrubaria o jogo ao cortar a entrada padrão.
  child.stdin?.on('error', () => {});
}

export async function localVoiceStatus(): Promise<LocalVoiceStatus> {
  try {
    const res = await fetch(`${BASE_URL}/estado`, { signal: AbortSignal.timeout(1500) });
    return (await res.json()) as LocalVoiceStatus;
  } catch {
    return { state: isLocalVoiceInstalled() ? 'desligada' : 'ausente', detail: '' };
  }
}

/** PCM de 16 bits e 24 kHz, recebido enquanto é gerado. */
export async function* localSpeech(p: { text: string; signal: AbortSignal }): AsyncGenerator<Buffer> {
  const res = await fetch(`${BASE_URL}/falar`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: p.text }),
    signal: p.signal,
  });
  if (!res.ok || !res.body) throw new Error(`voz local ${res.status === 503 ? 'ainda não está pronta' : `respondeu ${res.status}`}`);
  let odd: Buffer = Buffer.alloc(0);
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
    const pcm = Buffer.concat([odd, part]);
    const even = pcm.length - (pcm.length % 2);
    odd = pcm.subarray(even);
    if (even > 0) yield pcm.subarray(0, even);
  }
}
