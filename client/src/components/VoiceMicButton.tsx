import React, { useRef, useState } from 'react';
import { Mic, MicOff } from 'lucide-react';
import { api, storage } from '../lib/api';
import { Dialog } from '../lib/ui';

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

/** A mesma mesa no endereço seguro. A chave do jogador vai depois do #, que nunca sai do aparelho. */
async function secureAddress(): Promise<string | undefined> {
  const info = await api<{ secureUrl?: string }>('/api/server-info').catch(() => undefined);
  if (!info?.secureUrl) return undefined;
  const code = window.location.pathname.split('/')[2]?.toUpperCase() ?? '';
  return `${info.secureUrl}${window.location.pathname}#chave=${encodeURIComponent(storage.read(`rpg_token_${code}`))}`;
}

export const VoiceMicButton: React.FC<VoiceMicButtonProps> = ({
  onTranscript,
  disabled,
  className = '',
}) => {
  const [listening, setListening] = useState(false);
  const [secureLink, setSecureLink] = useState<string>();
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
      showHint('Este navegador não transcreve a fala. Use o microfone do teclado do celular.');
      return;
    }

    if (!window.isSecureContext) {
      void secureAddress().then((link) => (link ? setSecureLink(link) : showHint('O navegador só libera o microfone em endereço seguro. Use o microfone do teclado do celular.')));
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
            : 'bg-panel border-slate-700/80 hover:border-lamp text-lamp'
        } disabled:opacity-40 ${className}`}
      >
        {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
      </button>

      {secureLink && (
        <Dialog title="Falar pelo celular" onClose={() => setSecureLink(undefined)}>
          <p>O navegador só libera o microfone em um endereço seguro. Vamos abrir esta mesma mesa nele, e você continua de onde parou.</p>
          <p className="mt-3 text-slate-300">Na primeira vez aparece um aviso de segurança, porque o certificado é do próprio computador do anfitrião. Toque em “Avançado” e depois em “Continuar”. No iPhone, “Mostrar detalhes” e “visitar este site”.</p>
          <a href={secureLink} className="btn btn-primary mt-5 w-full">Abrir o endereço seguro</a>
        </Dialog>
      )}

      {hint && (
        <div className="absolute bottom-12 right-0 w-60 rounded-xl bg-raised border border-lamp/50 p-2.5 text-xs text-amber-100 shadow-2xl z-50">
          {hint}
        </div>
      )}
    </div>
  );
};
