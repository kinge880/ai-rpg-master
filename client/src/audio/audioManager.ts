import { voiceNarration, type AmbientSound } from '@rpg/shared';
import { AmbiencePlayer } from './ambiencePlayer';
import { NarrationStream } from './narrationStream';

export interface AudioState {
  /** Escolha do jogador, válida em todas as mesas deste aparelho. null: ainda não escolheu. */
  preference: boolean | null;
  /** O som desta mesa sai da TV: este aparelho fica quieto, a menos que a pessoa peça. */
  elsewhere: boolean;
  /** Este aparelho toca sozinho as cenas: ligado e sem outro tocando por ele. */
  active: boolean;
  status: 'idle' | 'loading' | 'playing' | 'paused';
  speakingId: string | null;
  volume: number;
  /** Volume do som ambiente, separado da voz. Zero desliga. */
  ambience: number;
  /** O navegador só libera o som depois de um toque na página. */
  blocked: boolean;
  lastError: string | null;
}

export interface Narratable {
  id: string;
  content: string;
  metadata?: Record<string, unknown>;
}

export interface SpeakOptions {
  campaignId?: string;
  voiceProvider?: string;
  voiceName?: string;
  voiceStyle?: string;
  rate?: string;
}

const PREFERENCE_KEY = 'rpg_audio';
const LEGACY_PREFERENCE_KEY = 'rpg_player_voice_enabled';
const VOLUME_KEY = 'rpg_master_audio_volume';
const AMBIENCE_KEY = 'rpg_ambience_volume';
/** Voz que chega muito depois do texto quebra a cena mais do que o silêncio. */
const LATE_VOICE_MS = 4000;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Navegação privada: a escolha vale só nesta visita.
  }
}

function savedPreference(): boolean | null {
  const saved = read(PREFERENCE_KEY);
  if (saved) return saved === 'on';
  const legacy = read(LEGACY_PREFERENCE_KEY);
  return legacy === null ? null : legacy === 'true';
}

function savedVolume(key: string, fallback: number): number {
  const saved = Number(read(key) ?? fallback);
  return Number.isFinite(saved) ? Math.max(0, Math.min(1, saved)) : fallback;
}

/** Uma narração carregada mas ainda muda. `ready` avisa quando o primeiro som pode tocar. */
export interface PreparedVoice {
  ready: Promise<boolean>;
  play: (options?: { dropIfLate?: boolean }) => void;
  discard: () => void;
}

/**
 * Som da mesa inteira: uma narração por vez, uma única escolha de ligado ou desligado.
 * Usa Web Audio para tocar enquanto a voz ainda está sendo gerada e começar no instante em que a cena aparece.
 */
export class AudioManager {
  private ctx?: AudioContext;
  private gain?: GainNode;
  private current?: { stop: () => void };
  private background?: AmbiencePlayer;
  private place: AmbientSound[] = [];
  private listeners = new Set<() => void>();
  private state: AudioState = {
    preference: savedPreference(),
    elsewhere: false,
    active: savedPreference() === true,
    status: 'idle',
    speakingId: null,
    volume: savedVolume(VOLUME_KEY, 0.9),
    ambience: savedVolume(AMBIENCE_KEY, 0.35),
    blocked: false,
    lastError: null,
  };

  constructor() {
    if (typeof window === 'undefined') return;
    const unlock = () => {
      if (this.state.preference) void this.unlock();
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    window.addEventListener('storage', (e) => {
      if (e.key !== PREFERENCE_KEY) return;
      this.emit({ preference: savedPreference() });
      if (!this.state.preference) this.stop();
    });
  }

  getState = (): AudioState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit(patch: Partial<AudioState>): void {
    this.state = { ...this.state, ...patch };
    this.state.active = this.state.preference === true && !this.state.elsewhere;
    this.playBackground();
    for (const l of this.listeners) l();
  }

  /** Troca o som do lugar. Ele abaixa enquanto o Mestre fala e some quando o som está desligado. */
  setAmbience = (place: AmbientSound[]): void => {
    if (place.join() === this.place.join()) return;
    this.place = place;
    this.playBackground();
  };

  setAmbienceVolume = (volume: number): void => {
    write(AMBIENCE_KEY, String(volume));
    this.emit({ ambience: volume });
  };

  /** A TV assumiu ou largou o som da mesa. */
  setElsewhere = (elsewhere: boolean): void => {
    if (elsewhere === this.state.elsewhere) return;
    this.emit({ elsewhere });
    if (elsewhere) this.stop();
  };

  private playBackground(): void {
    const sounds = this.state.active && this.state.ambience > 0 ? this.place : [];
    if (!this.background && sounds.length === 0) return;
    this.background ??= new AmbiencePlayer(this.output().ctx);
    this.background.play(sounds, this.state.ambience * (this.state.status === 'playing' ? 0.45 : 1));
  }

  private output(): { ctx: AudioContext; gain: GainNode } {
    if (!this.ctx || !this.gain) {
      // No iPhone, toca mesmo com a chave lateral no silencioso, como um vídeo.
      const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
      if (session) session.type = 'playback';
      this.ctx = new AudioContext();
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.state.volume;
      this.gain.connect(this.ctx.destination);
    }
    return { ctx: this.ctx, gain: this.gain };
  }

  private async unlock(): Promise<void> {
    const { ctx } = this.output();
    if (ctx.state !== 'running' && this.state.status !== 'paused') await ctx.resume().catch(() => {});
    if (this.state.blocked && ctx.state === 'running') this.emit({ blocked: false });
  }

  /** Chame a partir de um toque: é ele que libera o som no navegador. */
  setEnabled = (enabled: boolean): void => {
    write(PREFERENCE_KEY, enabled ? 'on' : 'off');
    this.emit({ preference: enabled, elsewhere: false, lastError: null });
    if (enabled) void this.unlock();
    else this.stop();
  };

  setVolume = (volume: number): void => {
    write(VOLUME_KEY, String(volume));
    if (this.gain) this.gain.gain.value = volume;
    this.emit({ volume });
  };

  stop = (): void => {
    this.current?.stop();
    this.current = undefined;
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    this.emit({ status: 'idle', speakingId: null, blocked: false });
  };

  pause = (): void => {
    if (this.state.status !== 'playing') return;
    void this.ctx?.suspend();
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.pause();
    this.emit({ status: 'paused' });
  };

  resume = (): void => {
    if (this.state.status !== 'paused') return;
    void this.ctx?.resume();
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.resume();
    this.emit({ status: 'playing' });
  };

  /** Pedido explícito de ouvir um trecho, mesmo com a narração automática desligada. */
  speak = (item: Narratable, options: SpeakOptions = {}): void => {
    this.prepare(item, options).play();
    void this.unlock();
  };

  prepare = (item: Narratable, options: SpeakOptions = {}): PreparedVoice => {
    if (!voiceNarration.enabled) return { ready: Promise.resolve(false), play: () => {}, discard: () => {} };
    const { ctx, gain } = this.output();
    const abort = new AbortController();
    let stream: NarrationStream | undefined;
    let useBrowserVoice = false;

    const open = async (url: string): Promise<boolean> => {
      stream = new NarrationStream(ctx, gain);
      return stream.load(url, abort.signal);
    };

    const ready = (async () => {
      const known = item.metadata?.audioUrl;
      if (typeof known === 'string' && (await open(known))) return true;
      const res = await fetch('/api/tts/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abort.signal,
        body: JSON.stringify({ text: item.content, ...options }),
      });
      const answer = (await res.json()) as { mode?: 'audio' | 'browser' | 'off'; audioUrl?: string };
      if (answer.mode === 'audio' && answer.audioUrl && (await open(answer.audioUrl))) return true;
      useBrowserVoice = answer.mode === 'audio' || answer.mode === 'browser';
      return useBrowserVoice;
    })().catch(() => false);

    const discard = () => {
      abort.abort();
      stream?.stop();
    };

    const play: PreparedVoice['play'] = ({ dropIfLate = false } = {}) => {
      this.stop();
      const session = { stop: discard };
      this.current = session;
      const active = () => this.current === session;
      this.emit({ status: 'loading', speakingId: item.id, lastError: null });

      let late = false;
      const timer = dropIfLate ? setTimeout(() => ((late = true), active() && this.stop()), LATE_VOICE_MS) : undefined;
      void ready.then((ok) => {
        clearTimeout(timer);
        if (late || !active()) return;
        if (!ok) {
          this.stop();
          this.emit({ lastError: 'A voz do Mestre não respondeu. O texto continua normalmente.' });
          return;
        }
        const ended = () => active() && this.stop();
        if (useBrowserVoice) {
          this.speakWithBrowser(item.content, options.rate, ended);
        } else {
          stream!.play(ended);
          // Sem um toque na página o relógio de áudio fica parado: a fala espera e começa do início.
          if (ctx.state !== 'running') void ctx.resume().catch(() => {});
          setTimeout(() => {
            if (active() && ctx.state !== 'running' && this.state.status !== 'paused') this.emit({ blocked: true });
          }, 250);
        }
        this.emit({ status: 'playing' });
      });
    };

    return { ready, play, discard };
  };

  /** Último recurso: a voz do próprio aparelho. */
  private speakWithBrowser(text: string, rate: string | undefined, onEnd: () => void): void {
    if (typeof speechSynthesis === 'undefined') return onEnd();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'pt-BR';
    utterance.rate = 1 + (Number.parseInt(rate ?? '0', 10) || 0) / 100;
    utterance.volume = this.state.volume;
    const voice = speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith('pt'));
    if (voice) utterance.voice = voice;
    utterance.onend = onEnd;
    utterance.onerror = onEnd;
    speechSynthesis.speak(utterance);
  }
}

export const audioManager = new AudioManager();
