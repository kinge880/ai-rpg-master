import React, { useRef } from 'react';
import { Tv, Volume2, VolumeX } from 'lucide-react';
import { voiceNarration } from '@rpg/shared';
import { audioManager, type Narratable } from '../audio/audioManager';
import { useVoiceNarrator } from '../hooks/useVoiceNarrator';

const SOUND = voiceNarration.enabled ? 'Voz do Mestre' : 'Som ambiente';

/** Liga e desliga o som em um toque: a voz do Mestre, quando ela existe, e o som ambiente. A escolha vale para todas as cenas e mesas deste aparelho. */
export const AudioControl: React.FC<{ className?: string; labelClassName?: string }> = ({ className = '', labelClassName = '' }) => {
  const voice = useVoiceNarrator();
  const onTv = voice.enabled && voice.elsewhere;
  const speaking = voice.active && voice.status === 'playing' && !voice.blocked;
  // Com o som preso pelo navegador, qualquer toque já o libera; este aqui não deve também desligar.
  const wasBlocked = useRef(false);
  const Icon = onTv ? Tv : voice.enabled ? Volume2 : VolumeX;
  return (
    <button
      type="button"
      aria-label={onTv ? 'Som na TV. Ouvir também aqui' : voice.blocked ? 'Tocar a voz do Mestre' : SOUND}
      aria-pressed={voice.enabled}
      title={onTv ? 'O som está na TV. Toque para ouvir também aqui.' : voice.enabled ? `${SOUND}: ligado em todas as mesas. Toque para silenciar.` : `${SOUND}: desligado em todas as mesas. Toque para ouvir.`}
      onPointerDown={() => (wasBlocked.current = voice.blocked)}
      onClick={() => {
        voice.setEnabled(onTv || wasBlocked.current || !voice.enabled);
        wasBlocked.current = false;
      }}
      className={`relative ${className} ${voice.enabled ? 'text-lamp' : ''}`}
    >
      {speaking ? (
        <span className="voice-bars size-5" aria-hidden="true"><i /><i /><i /></span>
      ) : (
        <Icon className="size-5" />
      )}
      <span className={labelClassName}>{onTv ? 'Na TV' : voice.enabled ? 'Som' : 'Mudo'}</span>
      {voice.blocked && <span className="absolute top-1 right-1.5 size-2 animate-pulse rounded-full bg-ember" />}
    </button>
  );
};

/** Primeira mesa neste aparelho: a pessoa escolhe antes de qualquer som tocar. */
export const AudioInvite: React.FC<{ narration?: Narratable; campaignId: string }> = ({ narration, campaignId }) => {
  const voice = useVoiceNarrator();
  if (!voiceNarration.enabled || voice.elsewhere) return null;
  if (voice.preference === null) {
    return (
      <section aria-label="Escolha do som" className="mx-4 mt-3 rounded-xl border border-lamp/40 bg-raised p-4">
        <p className="font-semibold">Quer ouvir o Mestre narrar as cenas?</p>
        <p className="mt-0.5 text-sm text-slate-300">Vale para todas as mesas. Mude quando quiser no botão de som.</p>
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            className="btn btn-primary flex-1"
            onClick={() => {
              voice.setEnabled(true);
              if (narration && audioManager.getState().status === 'idle') voice.speak(narration, { campaignId });
            }}
          >
            <Volume2 className="size-4" /> Com voz
          </button>
          <button type="button" className="btn btn-quiet flex-1" onClick={() => voice.setEnabled(false)}>Só texto</button>
        </div>
      </section>
    );
  }
  if (voice.blocked) {
    return (
      <button type="button" className="btn btn-quiet mx-4 mt-3 w-[calc(100%-2rem)]" onClick={() => voice.setEnabled(true)}>
        <Volume2 className="size-4 text-lamp" /> Toque para ouvir esta cena
      </button>
    );
  }
  return voice.lastError ? <p role="status" className="mx-4 mt-3 text-sm text-slate-400">{voice.lastError}</p> : null;
};
