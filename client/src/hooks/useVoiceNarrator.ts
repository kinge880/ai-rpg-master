import { useCallback, useEffect, useRef, useState } from 'react';
import { audioManager, type AudioPlaybackState } from '../audio/audioManager';

interface UseVoiceNarratorOptions {
  storageKey: string;
  defaultEnabled?: boolean;
}

export function useVoiceNarrator({
  storageKey,
  defaultEnabled = false,
}: UseVoiceNarratorOptions) {
  const [enabled, setEnabledState] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved === null) return defaultEnabled;
      return saved === 'true';
    } catch {
      return defaultEnabled;
    }
  });
  const [playback, setPlayback] = useState<AudioPlaybackState>(() => audioManager.getState());

  const initializedRef = useRef(false);
  const lastAutoSpokenIdRef = useRef<string | null>(null);

  useEffect(() => {
    return audioManager.subscribe(setPlayback);
  }, []);

  const setEnabled = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setEnabledState((prev) => {
        const val = typeof next === 'function' ? next(prev) : next;
        try {
          localStorage.setItem(storageKey, String(val));
        } catch {
          // ignore storage errors
        }
        return val;
      });
    },
    [storageKey]
  );

  const stop = useCallback(() => {
    audioManager.stop();
  }, []);

  const pause = useCallback(() => {
    audioManager.pause();
  }, []);

  const resume = useCallback(() => {
    audioManager.resume();
  }, []);

  const setVolume = useCallback((vol: number) => {
    audioManager.setVolume(vol);
  }, []);

  useEffect(() => {
    return () => {
      audioManager.stop();
    };
  }, []);

  const speak = useCallback(
    async (
      text: string,
      id?: string,
      overrides?: {
        voiceProvider?: string;
        voiceName?: string;
        voiceStyle?: string;
        rate?: string;
        preloadedAudioUrl?: string;
      }
    ) => {
      const clean = text.trim();
      if (!clean) return;

      const token = audioManager.beginLoading(id || null, clean);

      if (overrides?.preloadedAudioUrl) {
        await audioManager.playUrl(
          overrides.preloadedAudioUrl,
          clean,
          id,
          overrides.rate,
          token
        );
        return;
      }

      try {
        const res = await fetch('/api/tts/speak', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: clean,
            voiceProvider: overrides?.voiceProvider,
            voiceName: overrides?.voiceName,
            voiceStyle: overrides?.voiceStyle,
            rate: overrides?.rate,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          mode?: 'audio' | 'browser' | 'off';
          audioUrl?: string;
        };

        if (token !== audioManager.getGeneration()) {
          return;
        }

        if (!data.ok || data.mode === 'off') {
          audioManager.stop();
          return;
        }

        if (data.mode === 'audio' && data.audioUrl) {
          await audioManager.playUrl(data.audioUrl, clean, id, overrides?.rate, token);
          return;
        }

        audioManager.playBrowser(clean, id, overrides?.rate, token);
      } catch {
        if (token === audioManager.getGeneration()) {
          audioManager.playBrowser(clean, id, overrides?.rate, token);
        }
      }
    },
    []
  );

  const autoNarrate = useCallback(
    (event?: { id: string; content: string; type: string; metadata?: Record<string, unknown> }) => {
      if (!event) return;
      if (!initializedRef.current) {
        initializedRef.current = true;
        lastAutoSpokenIdRef.current = event.id;
        return;
      }
      if (event.id === lastAutoSpokenIdRef.current) return;
      lastAutoSpokenIdRef.current = event.id;
      if (!enabled) return;
      if (event.type === 'narration' || event.type === 'npc_dialogue') {
        const preloaded =
          typeof event.metadata?.audioUrl === 'string' ? event.metadata.audioUrl : undefined;
        void speak(event.content, event.id, { preloadedAudioUrl: preloaded });
      }
    },
    [enabled, speak]
  );

  return {
    enabled,
    setEnabled,
    isSpeaking: playback.isPlaying,
    isPaused: playback.isPaused,
    loadingAudio: playback.loadingAudio,
    speakingId: playback.speakingId,
    currentExcerpt: playback.currentExcerpt,
    volume: playback.volume,
    lastError: playback.lastError,
    speak,
    stop,
    pause,
    resume,
    setVolume,
    autoNarrate,
  };
}
