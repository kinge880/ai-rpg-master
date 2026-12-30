import React, { useRef, useState } from 'react';
import { Mic, MicOff } from 'lucide-react';

interface VoiceMicButtonProps {
  onTranscript: (text: string) => void;
  disabled?: boolean;
  className?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export const VoiceMicButton: React.FC<VoiceMicButtonProps> = ({
  onTranscript,
  disabled,
  className = '',
}) => {
  const [listening, setListening] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const recRef = useRef<SpeechRecognitionLike | null>(null);

  const showHint = (msg: string) => {
    setHint(msg);
    setTimeout(() => setHint(null), 4500);
  };

  const toggleListen = () => {
    if (disabled) return;
    if (listening && recRef.current) {
      recRef.current.stop();
      setListening(false);
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRec) {
      showHint('Navegador sem suporte a voz direta. Use o microfone do teclado do celular!');
      return;
    }

    if (!window.isSecureContext) {
      showHint('Em HTTP na rede local o navegador bloqueia o mic. Use o microfone do teclado do celular!');
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = 'pt-BR';
      rec.interimResults = false;
      rec.continuous = false;
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript;
        if (transcript) {
          onTranscript(transcript.trim());
        }
      };
      rec.onerror = (ev) => {
        setListening(false);
        if (ev.error === 'not-allowed') {
          showHint('Permissão de microfone negada. Use o mic do teclado ou libere nas configurações.');
        } else {
          showHint('Não foi possível captar o áudio. Tente novamente.');
        }
      };
      rec.onend = () => setListening(false);
      recRef.current = rec;
      setListening(true);
      rec.start();
    } catch {
      setListening(false);
      showHint('Use o microfone do teclado do celular para ditar.');
    }
  };

  return (
    <div className="relative inline-flex items-center">
      <button
        type="button"
        onClick={toggleListen}
        disabled={disabled}
        title={listening ? 'Parar gravação' : 'Falar (transcrever para texto)'}
        aria-label="Falar por voz"
        className={`p-2.5 rounded-xl border transition shrink-0 ${
          listening
            ? 'bg-rose-600 border-rose-400 text-white animate-pulse'
            : 'bg-[#131722] border-slate-700/80 hover:border-[#d4a853] text-[#d4a853]'
        } disabled:opacity-40 ${className}`}
      >
        {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
      </button>

      {hint && (
        <div className="absolute bottom-12 right-0 w-60 rounded-xl bg-[#1a2030] border border-[#d4a853]/50 p-2.5 text-[11px] text-amber-100 shadow-2xl z-50">
          {hint}
        </div>
      )}
    </div>
  );
};
