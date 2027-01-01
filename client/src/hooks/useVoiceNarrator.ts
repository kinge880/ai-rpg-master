import { useSyncExternalStore } from 'react';
import { audioManager } from '../audio/audioManager';

/** Estado do som neste aparelho. Todas as telas leem e mudam a mesma escolha. */
export function useVoiceNarrator() {
  const state = useSyncExternalStore(audioManager.subscribe, audioManager.getState);
  return {
    ...state,
    enabled: state.preference === true,
    setEnabled: audioManager.setEnabled,
    setVolume: audioManager.setVolume,
    setAmbienceVolume: audioManager.setAmbienceVolume,
    speak: audioManager.speak,
    stop: audioManager.stop,
    pause: audioManager.pause,
    resume: audioManager.resume,
  };
}
