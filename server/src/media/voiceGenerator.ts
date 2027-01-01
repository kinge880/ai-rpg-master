import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { AUTO_VOICE, LOCAL_NARRATOR, resolveNarrator, type NarratorPersona } from '@rpg/shared';
import { directNarration, type SceneMood, type SpeechSegment } from './voiceDirector.js';
import { localSpeech } from './localVoice.js';

const GEMINI_MODELS = ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'];
const EDGE_FALLBACK_VOICE = 'pt-BR-AntonioNeural';
/** Sem o primeiro som neste prazo, a cena segue com a voz neural gratuita. */
const GEMINI_FIRST_AUDIO_MS = 3500;
/** A voz local costuma começar em menos de 1 s; a folga cobre a placa ocupada com a imagem. */
const LOCAL_FIRST_AUDIO_MS = 4000;
const LOCAL_PAUSE_MS = 30_000;
const EDGE_PARALLEL = 4;
/** Medido em um PC no Brasil: de 1 a 4,2 s até o primeiro som. Um prazo menor deixava cenas inteiras mudas. */
const EDGE_FIRST_AUDIO_MS = 6000;
/** O primeiro trecho segura a cena: se demorar isto, um segundo pedido igual corre junto e vale o que chegar antes. */
const EDGE_SECOND_TRY_MS = 1300;
const EDGE_VOICE_PAUSE_MS = 10 * 60_000;
const KEEP_FILES_MS = 14 * 24 * 60 * 60 * 1000;

/** Limpa a marcação e mantém os parágrafos, que viram pausas na fala. */
export function cleanNarrationText(text: string): string {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[\p{Extended_Pictographic}\uFE0F•▪►▸◆◈✦✧]/gu, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim()
    .slice(0, 6000);
}

/** Blocos do áudio transmitido: 1 byte de tipo, 4 bytes de tamanho e o conteúdo. */
export const FRAME = { pcm: 0, mp3: 1, pause: 2 } as const;

export function frame(type: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head.writeUInt8(type, 0);
  head.writeUInt32LE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

function pauseFrame(ms: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(ms, 0);
  return frame(FRAME.pause, b);
}

export interface NarrationRequest {
  text: string;
  provider: 'local' | 'gemini' | 'edge';
  geminiKey?: string;
  style?: string;
  voiceName?: string;
  rate?: string;
  theme?: string;
  mood?: SceneMood;
}

/** Motores de fala. Separados para que os testes não dependam da rede. */
export interface VoiceEngines {
  local(p: { text: string; signal: AbortSignal }): AsyncIterable<Buffer>;
  gemini(p: { text: string; voice: string; style: string; apiKey: string; signal: AbortSignal }): AsyncIterable<Buffer>;
  edge(segment: SpeechSegment, signal: AbortSignal): Promise<Buffer>;
}

/** Uma narração em produção. Quem chega no meio recebe o que já ficou pronto e acompanha o resto. */
export class NarrationJob {
  private frames: Buffer[] = [];
  private waiters: Array<() => void> = [];
  private settleFirst!: (ok: boolean) => void;
  private abort = new AbortController();
  public done = false;
  public failed = false;
  /** true quando o primeiro trecho já pode tocar; false se a voz não saiu. */
  public readonly firstAudio = new Promise<boolean>((resolve) => (this.settleFirst = resolve));

  constructor(public readonly id: string) {}

  get url(): string {
    return `/api/tts/stream/${this.id}`;
  }

  get signal(): AbortSignal {
    return this.abort.signal;
  }

  push(...frames: Buffer[]): void {
    this.frames.push(...frames);
    this.settleFirst(true);
    this.wake();
  }

  finish(failed = false): void {
    this.done = true;
    this.failed = failed;
    this.settleFirst(!failed && this.frames.length > 0);
    this.wake();
  }

  cancel(): void {
    this.abort.abort();
  }

  bytes(): Buffer {
    return Buffer.concat(this.frames);
  }

  async *stream(): AsyncGenerator<Buffer> {
    for (let i = 0; ; ) {
      if (i < this.frames.length) yield this.frames[i++];
      else if (this.done) return;
      else await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }

  private wake(): void {
    for (const w of this.waiters.splice(0)) w();
  }
}

const httpError = (status: number, body: string) =>
  Object.assign(new Error(`Gemini TTS (${status}): ${body.slice(0, 180)}`), { status });

async function* geminiStream(p: Parameters<VoiceEngines['gemini']>[0]): AsyncGenerator<Buffer> {
  let res: Response | undefined;
  let lastError: unknown;
  for (const model of GEMINI_MODELS) {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': p.apiKey },
      signal: p.signal,
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: p.text, speech_metadata: { style: p.style } }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { voice: p.voice } },
        },
      }),
    });
    if (res.ok) break;
    lastError = httpError(res.status, await res.text());
    res = undefined;
  }
  if (!res?.body) throw lastError ?? new Error('Gemini TTS sem resposta');

  const decoder = new TextDecoder();
  let pending = '';
  let odd: Buffer = Buffer.alloc(0);
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
    pending += decoder.decode(part, { stream: true });
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = JSON.parse(line.slice(5)) as {
        candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string } }> } }>;
      };
      for (const piece of data.candidates?.[0]?.content?.parts ?? []) {
        if (!piece.inlineData?.data) continue;
        let pcm = Buffer.from(piece.inlineData.data, 'base64');
        if (pcm.subarray(0, 4).toString('latin1') === 'RIFF') pcm = pcm.subarray(44);
        pcm = Buffer.concat([odd, pcm]);
        const even = pcm.length - (pcm.length % 2);
        odd = pcm.subarray(even);
        if (even > 0) yield pcm.subarray(0, even);
      }
    }
  }
}

const escapeXml = (s: string) =>
  s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
const signed = (n: number, unit: string) => `${n >= 0 ? '+' : ''}${Math.round(n)}${unit}`;

async function edgeSpeech(segment: SpeechSegment, signal: AbortSignal): Promise<Buffer> {
  const tts = new MsEdgeTTS({ connectionTimeoutMs: 5000, synthesisTimeoutMs: 12_000 });
  const stop = () => tts.close();
  signal.addEventListener('abort', stop, { once: true });
  let silent: NodeJS.Timeout | undefined;
  try {
    await tts.setMetadata(segment.voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(escapeXml(segment.text), {
      rate: signed(segment.rate, '%'),
      pitch: signed(segment.pitch, 'Hz'),
    });
    const chunks: Buffer[] = [];
    silent = setTimeout(() => audioStream.destroy(new Error(`${segment.voice} não respondeu a tempo`)), EDGE_FIRST_AUDIO_MS);
    for await (const chunk of audioStream) {
      clearTimeout(silent);
      chunks.push(Buffer.from(chunk as Buffer));
    }
    const audio = Buffer.concat(chunks);
    if (audio.length < 256) throw new Error('Áudio retornado pelo Edge TTS está vazio.');
    return audio;
  } finally {
    clearTimeout(silent);
    signal.removeEventListener('abort', stop);
    tts.close();
  }
}

export class VoiceGenerator {
  private ttsDir: string;
  private narrationJobs = new Map<string, NarrationJob>();
  private geminiBlockedUntil = 0;
  private localBlockedUntil = 0;
  /** Vozes que falharam há pouco: os próximos trechos vão direto para a reserva. */
  private edgeBlockedUntil: Record<string, number> = {};

  constructor(
    mediaRootDir: string = path.join(process.cwd(), 'data', 'media'),
    private engines: VoiceEngines = { local: localSpeech, gemini: geminiStream, edge: edgeSpeech }
  ) {
    this.ttsDir = path.join(mediaRootDir, 'tts');
    fs.mkdirSync(this.ttsDir, { recursive: true });
    for (const name of fs.readdirSync(this.ttsDir)) {
      if (!name.endsWith('.voz')) continue;
      const file = path.join(this.ttsDir, name);
      if (Date.now() - fs.statSync(file).mtimeMs > KEEP_FILES_MS) fs.rmSync(file, { force: true });
    }
  }

  private fileOf(id: string): string {
    return path.join(this.ttsDir, `${id}.voz`);
  }

  /** Narração em andamento ou já guardada. */
  public get(id: string): NarrationJob | undefined {
    if (!/^[a-f0-9]{24}$/.test(id)) return undefined;
    const running = this.narrationJobs.get(id);
    // Uma narração cancelada não volta a tocar: quem pede o mesmo texto depois recebe outra.
    if (running && !running.signal.aborted) return running;
    if (!fs.existsSync(this.fileOf(id))) return undefined;
    const job = new NarrationJob(id);
    job.push(fs.readFileSync(this.fileOf(id)));
    job.finish();
    return job;
  }

  /** Começa a falar já. O mesmo pedido em andamento é reaproveitado, nunca refeito. */
  public start(req: NarrationRequest): NarrationJob {
    const text = cleanNarrationText(req.text);
    if (!text) throw new Error('Texto vazio para narração.');
    const narrator = resolveNarrator(req.provider === 'local' ? LOCAL_NARRATOR : req.style, req.theme);
    const id = crypto
      .createHash('sha256')
      .update(JSON.stringify([3, text, req.provider, narrator.id, req.voiceName, req.rate, req.mood]))
      .digest('hex')
      .slice(0, 24);
    const known = this.get(id);
    if (known) return known;

    const job = new NarrationJob(id);
    this.narrationJobs.set(id, job);
    this.produce(job, text, narrator, req)
      .then((complete) => {
        if (complete) fs.writeFileSync(this.fileOf(id), job.bytes());
        job.finish();
      })
      .catch((err) => {
        if (!job.signal.aborted) console.warn('[Voz] Narração sem áudio:', err instanceof Error ? err.message : err);
        job.finish(true);
      })
      .finally(() => this.narrationJobs.get(id) === job && this.narrationJobs.delete(id));
    return job;
  }

  /** Devolve false quando a fala saiu incompleta e não deve ser guardada. */
  private async produce(job: NarrationJob, text: string, narrator: NarratorPersona, req: NarrationRequest): Promise<boolean> {
    const chosen = req.voiceName && req.voiceName !== AUTO_VOICE ? req.voiceName : undefined;
    // Nomes do Edge têm o formato "pt-BR-AntonioNeural"; os do Gemini são uma palavra só.
    const edgeVoice = chosen?.includes('-') ? chosen : undefined;
    const geminiVoice = chosen && !edgeVoice ? chosen : narrator.gemini.voice;

    if (req.provider === 'local' && Date.now() >= this.localBlockedUntil) {
      const outcome = await this.speakLocal(job, text);
      if (outcome !== 'nothing') return outcome === 'complete';
    }
    // Com a voz local fora do ar, quem tem chave do Gemini ouve a segunda melhor voz.
    if (req.provider !== 'edge' && req.geminiKey && Date.now() >= this.geminiBlockedUntil) {
      const outcome = await this.speakGemini(job, text, geminiVoice, narrator, req);
      if (outcome !== 'nothing') return outcome === 'complete';
    }
    return this.speakEdge(
      job,
      directNarration({
        text,
        narrator,
        voice: edgeVoice,
        rate: Number.parseInt(req.rate ?? '0', 10) || 0,
        mood: req.mood,
      })
    );
  }

  private async speakLocal(job: NarrationJob, text: string): Promise<'complete' | 'partial' | 'nothing'> {
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(new Error('voz local demorou a começar')), LOCAL_FIRST_AUDIO_MS);
    let spoke = false;
    try {
      for await (const pcm of this.engines.local({ text, signal: AbortSignal.any([job.signal, late.signal]) })) {
        clearTimeout(timer);
        spoke = true;
        job.push(frame(FRAME.pcm, pcm));
      }
      return spoke ? 'complete' : 'nothing';
    } catch (err) {
      if (job.signal.aborted) throw err;
      this.localBlockedUntil = Date.now() + LOCAL_PAUSE_MS;
      console.warn('[Voz] Voz local indisponível, usando a reserva:', err instanceof Error ? err.message : err);
      return spoke ? 'partial' : 'nothing';
    } finally {
      clearTimeout(timer);
    }
  }

  private async speakGemini(
    job: NarrationJob,
    text: string,
    voice: string,
    narrator: NarratorPersona,
    req: NarrationRequest
  ): Promise<'complete' | 'partial' | 'nothing'> {
    const tone = req.mood?.combat ? ', urgent and breathless' : (req.mood?.tension ?? 0) >= 4 ? ', tense' : '';
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(), GEMINI_FIRST_AUDIO_MS);
    let spoke = false;
    try {
      for await (const pcm of this.engines.gemini({
        text: text.replace(/\n/g, ' <short pause> '),
        voice,
        style: `${narrator.gemini.style}${tone}`,
        apiKey: req.geminiKey!,
        signal: AbortSignal.any([job.signal, late.signal]),
      })) {
        clearTimeout(timer);
        spoke = true;
        job.push(frame(FRAME.pcm, pcm));
      }
      return spoke ? 'complete' : 'nothing';
    } catch (err) {
      if (job.signal.aborted) throw err;
      const status = (err as { status?: number }).status;
      // Cota esgotada ou chave recusada: as próximas cenas não perdem tempo tentando de novo.
      this.geminiBlockedUntil = Date.now() + (status === 429 ? 10 : status ? 5 : 1) * 60_000;
      console.warn('[Voz] Gemini indisponível, usando a voz neural gratuita:', err instanceof Error ? err.message : err);
      return spoke ? 'partial' : 'nothing';
    } finally {
      clearTimeout(timer);
    }
  }

  /** O tempo de resposta do serviço varia muito de um pedido para outro; o segundo pedido corta os piores casos. */
  private async edgeTwice(segment: SpeechSegment, signal: AbortSignal): Promise<Buffer> {
    const over = new AbortController();
    const both = AbortSignal.any([signal, over.signal]);
    const main = this.engines.edge(segment, both);
    let timer: NodeJS.Timeout | undefined;
    const slow = new Promise<true>((resolve) => (timer = setTimeout(() => resolve(true), EDGE_SECOND_TRY_MS)));
    try {
      // Falha rápida sai daqui direto para a voz reserva, sem repetir o pedido.
      const answer = await Promise.race([main, slow]);
      if (answer !== true) return answer;
      return await Promise.any([main, this.engines.edge(segment, both)]);
    } catch (err) {
      throw err instanceof AggregateError ? err.errors[0] : err;
    } finally {
      clearTimeout(timer);
      over.abort();
    }
  }

  /** Produz os trechos em paralelo e entrega na ordem. */
  private async speakEdge(job: NarrationJob, segments: SpeechSegment[]): Promise<boolean> {
    const ready: Array<Promise<Buffer | undefined>> = [];
    let active = 0;
    const queue: Array<() => void> = [];
    const speak = async (segment: SpeechSegment, first: boolean): Promise<Buffer | undefined> => {
      if (active >= EDGE_PARALLEL) await new Promise<void>((resolve) => queue.push(resolve));
      active++;
      try {
        if (job.signal.aborted) return undefined;
        const spare = { ...segment, voice: EDGE_FALLBACK_VOICE };
        if (Date.now() < (this.edgeBlockedUntil[segment.voice] ?? 0)) return await this.engines.edge(spare, job.signal).catch(() => undefined);
        return await (first ? this.edgeTwice(segment, job.signal) : this.engines.edge(segment, job.signal))
          .catch((err) => {
            if (!job.signal.aborted && segment.voice !== EDGE_FALLBACK_VOICE) {
              this.edgeBlockedUntil[segment.voice] = Date.now() + EDGE_VOICE_PAUSE_MS;
              console.warn('[Voz] Trocando pela voz reserva:', err instanceof Error ? err.message : err);
            }
            return this.engines.edge(spare, job.signal);
          })
          .catch(() => undefined);
      } finally {
        active--;
        queue.shift()?.();
      }
    };
    for (const [i, segment] of segments.entries()) ready.push(speak(segment, i === 0));

    let spoken = 0;
    for (const [i, segment] of segments.entries()) {
      const audio = await ready[i];
      if (job.signal.aborted) throw new Error('Narração cancelada.');
      if (!audio) continue;
      spoken++;
      job.push(frame(FRAME.mp3, audio), pauseFrame(segment.pauseMs));
    }
    if (spoken === 0) throw new Error('Nenhum trecho de voz foi gerado.');
    return spoken === segments.length;
  }
}
