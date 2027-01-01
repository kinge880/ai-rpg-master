/** Mesmos tipos de bloco enviados por server/src/media/voiceGenerator.ts. */
const PCM = 0;
const MP3 = 1;
const PAUSE = 2;
const PCM_RATE = 24000;
const SILENCE = 0.004;

/** Separa os blocos conforme chegam, mesmo cortados no meio pela rede. */
export class FrameReader {
  private rest = new Uint8Array(0);

  push(chunk: Uint8Array): Array<{ type: number; data: Uint8Array }> {
    const all = new Uint8Array(this.rest.length + chunk.length);
    all.set(this.rest);
    all.set(chunk, this.rest.length);
    const view = new DataView(all.buffer);
    const frames: Array<{ type: number; data: Uint8Array }> = [];
    let at = 0;
    while (at + 5 <= all.length) {
      const size = view.getUint32(at + 1, true);
      if (at + 5 + size > all.length) break;
      frames.push({ type: all[at], data: all.slice(at + 5, at + 5 + size) });
      at += 5 + size;
    }
    this.rest = all.slice(at);
    return frames;
  }
}

interface Clip {
  buffer: AudioBuffer;
  offset: number;
  duration: number;
  /** Silêncio depois do trecho, em segundos. */
  gap: number;
}

/** Toca uma narração enquanto ela ainda é gerada, emendando os trechos sem buracos. */
export class NarrationStream {
  private clips: Clip[] = [];
  private sources: AudioBufferSourceNode[] = [];
  private nextAt = 0;
  private playing = false;
  private complete = false;
  private pendingSources = 0;
  private onEnd?: () => void;

  constructor(
    private ctx: AudioContext,
    private output: AudioNode
  ) {}

  /** Resolve com true assim que o primeiro trecho estiver pronto; o resto continua chegando. */
  load(url: string, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      const finish = () => {
        this.complete = true;
        resolve(this.clips.length > 0 || this.sources.length > 0);
        this.checkEnd();
      };
      void this.read(url, signal, () => resolve(true)).then(finish, finish);
    });
  }

  private async read(url: string, signal: AbortSignal, onFirst: () => void): Promise<void> {
    const res = await fetch(url, { signal });
    if (!res.ok || !res.body) return;
    // Narrações antigas são um arquivo de áudio inteiro.
    if (!url.startsWith('/api/tts/stream/')) {
      await this.add(MP3, new Uint8Array(await res.arrayBuffer()));
      return;
    }
    const frames = new FrameReader();
    const reader = res.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      for (const { type, data } of frames.push(value)) {
        await this.add(type, data);
        if (type !== PAUSE) onFirst();
      }
    }
  }

  private async add(type: number, data: Uint8Array): Promise<void> {
    if (type === PAUSE) {
      const gap = new DataView(data.buffer).getUint32(0, true) / 1000;
      const last = this.clips[this.clips.length - 1];
      if (last) last.gap = gap;
      else this.nextAt += gap;
      return;
    }
    if (type === PCM) {
      const samples = new Int16Array(data.buffer, 0, data.length >> 1);
      const buffer = this.ctx.createBuffer(1, samples.length, PCM_RATE);
      const channel = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
      this.enqueue({ buffer, offset: 0, duration: buffer.duration, gap: 0 });
      return;
    }
    const buffer = await this.ctx.decodeAudioData(data.buffer as ArrayBuffer);
    // Cada trecho vem com silêncio nas pontas; quem decide a pausa é a direção da cena.
    const channel = buffer.getChannelData(0);
    let start = 0;
    let end = channel.length - 1;
    while (start < end && Math.abs(channel[start]) < SILENCE) start++;
    while (end > start && Math.abs(channel[end]) < SILENCE) end--;
    const offset = Math.max(0, start / buffer.sampleRate - 0.03);
    this.enqueue({ buffer, offset, duration: Math.min(buffer.duration, end / buffer.sampleRate + 0.06) - offset, gap: 0 });
  }

  private enqueue(clip: Clip): void {
    if (this.playing) this.schedule(clip);
    else this.clips.push(clip);
  }

  play(onEnd: () => void): void {
    this.onEnd = onEnd;
    this.playing = true;
    this.nextAt = 0;
    for (const clip of this.clips.splice(0)) this.schedule(clip);
    this.checkEnd();
  }

  private schedule(clip: Clip): void {
    const source = this.ctx.createBufferSource();
    source.buffer = clip.buffer;
    source.connect(this.output);
    // Se a geração atrasou, retoma com uma folga curta em vez de atropelar o trecho.
    const at = Math.max(this.nextAt, this.ctx.currentTime + 0.05);
    source.start(at, clip.offset, clip.duration);
    this.nextAt = at + clip.duration + clip.gap;
    this.pendingSources++;
    source.onended = () => {
      this.pendingSources--;
      this.checkEnd();
    };
    this.sources.push(source);
  }

  private checkEnd(): void {
    if (this.playing && this.complete && this.pendingSources === 0) this.onEnd?.();
  }

  stop(): void {
    this.onEnd = undefined;
    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // ainda não tinha começado
      }
    }
    this.sources = [];
    this.clips = [];
  }
}
