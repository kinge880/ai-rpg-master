export interface AudioPlaybackState {
  isPlaying: boolean;
  isPaused: boolean;
  loadingAudio: boolean;
  speakingId: string | null;
  currentExcerpt: string | null;
  volume: number;
  lastError: string | null;
}

type AudioListener = (state: AudioPlaybackState) => void;

const VOLUME_STORAGE_KEY = 'rpg_master_audio_volume';

function parseRateToNumber(rate?: string): number {
  if (!rate) return 1;
  const m = rate.match(/^([+-]?\d+)%$/);
  if (!m) return 1;
  const pct = Number(m[1]);
  return Math.max(0.6, Math.min(1.6, 1 + pct / 100));
}

function readInitialVolume(): number {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(VOLUME_STORAGE_KEY) : null;
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return Math.max(0, Math.min(1, parsed));
    }
  } catch {
    // ignore
  }
  return 0.9;
}

/**
 * Singleton central de reprodução de áudio (Etapa 7.3).
 * Garante no máximo um fluxo de narração ativo por vez, cancela reproduções obsoletas
 * e sincroniza pausa, retomada, parada e volume em toda a interface.
 */
export class AudioPlaybackManager {
  private audio: HTMLAudioElement | null = null;
  private generation = 0;
  private listeners = new Set<AudioListener>();
  private state: AudioPlaybackState = {
    isPlaying: false,
    isPaused: false,
    loadingAudio: false,
    speakingId: null,
    currentExcerpt: null,
    volume: readInitialVolume(),
    lastError: null,
  };

  public getState(): AudioPlaybackState {
    return { ...this.state };
  }

  public subscribe(listener: AudioListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<AudioPlaybackState>): void {
    this.state = { ...this.state, ...patch };
    const snap = this.getState();
    for (const l of this.listeners) {
      l(snap);
    }
  }

  public getGeneration(): number {
    return this.generation;
  }

  public setVolume(next: number): void {
    const clamped = Math.max(0, Math.min(1, next));
    if (this.audio) {
      this.audio.volume = clamped;
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(VOLUME_STORAGE_KEY, String(clamped));
      }
    } catch {
      // ignore
    }
    this.emit({ volume: clamped });
  }

  public stop(): void {
    this.generation += 1;
    if (this.audio) {
      this.audio.onended = null;
      this.audio.onerror = null;
      this.audio.pause();
      this.audio.currentTime = 0;
      this.audio = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    this.emit({
      isPlaying: false,
      isPaused: false,
      loadingAudio: false,
      speakingId: null,
      currentExcerpt: null,
    });
  }

  public pause(): void {
    if (this.audio && !this.audio.paused) {
      this.audio.pause();
      this.emit({ isPlaying: false, isPaused: true });
      return;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis.speaking) {
      window.speechSynthesis.pause();
      this.emit({ isPlaying: false, isPaused: true });
    }
  }

  public resume(): void {
    if (this.audio && this.audio.paused) {
      void this.audio.play();
      this.emit({ isPlaying: true, isPaused: false });
      return;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
      this.emit({ isPlaying: true, isPaused: false });
    }
  }

  public beginLoading(id: string | null, excerpt: string): number {
    this.stop();
    const token = this.generation;
    this.emit({
      loadingAudio: true,
      speakingId: id,
      currentExcerpt: excerpt.slice(0, 72),
      lastError: null,
    });
    return token;
  }

  public setError(msg: string): void {
    this.emit({ loadingAudio: false, isPlaying: false, isPaused: false, lastError: msg });
  }

  public async playUrl(
    audioUrl: string,
    cleanText: string,
    id?: string,
    rate?: string,
    expectedToken?: number
  ): Promise<void> {
    if (expectedToken !== undefined && expectedToken !== this.generation) {
      return;
    }
    if (this.audio) {
      this.audio.onended = null;
      this.audio.onerror = null;
      this.audio.pause();
      this.audio = null;
    }

    const audio = new Audio(audioUrl);
    audio.volume = this.state.volume;
    this.audio = audio;

    audio.onended = () => {
      if (this.audio !== audio) return;
      this.audio = null;
      this.emit({
        isPlaying: false,
        isPaused: false,
        loadingAudio: false,
        speakingId: null,
        currentExcerpt: null,
      });
    };

    audio.onerror = () => {
      if (this.audio !== audio) return;
      this.audio = null;
      this.playBrowser(cleanText, id, rate, expectedToken);
    };

    try {
      await audio.play();
      if (expectedToken !== undefined && expectedToken !== this.generation) {
        audio.pause();
        return;
      }
      this.emit({
        isPlaying: true,
        isPaused: false,
        loadingAudio: false,
        speakingId: id || null,
        currentExcerpt: cleanText.slice(0, 72),
        lastError: null,
      });
    } catch {
      this.audio = null;
      this.emit({
        isPlaying: false,
        isPaused: false,
        loadingAudio: false,
        speakingId: null,
        lastError: 'Toque em Ouvir para liberar o áudio no navegador.',
      });
    }
  }

  public playBrowser(
    text: string,
    id?: string,
    rate?: string,
    expectedToken?: number
  ): void {
    if (expectedToken !== undefined && expectedToken !== this.generation) {
      return;
    }
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      this.setError('Seu navegador não suporta síntese de voz offline.');
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'pt-BR';
    utter.rate = parseRateToNumber(rate);
    utter.volume = this.state.volume;
    const voices = window.speechSynthesis.getVoices();
    const ptVoice =
      voices.find((v) => v.lang.toLowerCase().startsWith('pt-br')) ||
      voices.find((v) => v.lang.toLowerCase().startsWith('pt'));
    if (ptVoice) utter.voice = ptVoice;

    utter.onstart = () => {
      this.emit({
        isPlaying: true,
        isPaused: false,
        loadingAudio: false,
        speakingId: id || null,
        currentExcerpt: text.slice(0, 72),
      });
    };
    utter.onend = () => {
      this.emit({
        isPlaying: false,
        isPaused: false,
        loadingAudio: false,
        speakingId: null,
        currentExcerpt: null,
      });
    };
    utter.onerror = () => {
      this.emit({
        isPlaying: false,
        isPaused: false,
        loadingAudio: false,
        speakingId: null,
      });
    };
    window.speechSynthesis.speak(utter);
  }
}

export const audioManager = new AudioPlaybackManager();
