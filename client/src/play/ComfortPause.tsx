import React, { useEffect, useState } from 'react';
import { useVoiceNarrator } from '../hooks/useVoiceNarrator';

/** Cobre a mesa inteira enquanto ela está parada. Não diz quem pediu. Sem `onResume`, só avisa (TV). */
export const ComfortPause: React.FC<{ onResume?: (choice: { change: boolean; avoid?: string }) => void }> = ({ onResume }) => {
  const voice = useVoiceNarrator();
  const [avoid, setAvoid] = useState('');
  // Uma fala que já vinha a caminho também se cala.
  useEffect(() => voice.stop(), [voice.speakingId]);
  return (
    <div role="alertdialog" aria-modal="true" aria-labelledby="comfort-title" className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-night px-6 py-8">
      <div className={`w-full ${onResume ? 'max-w-md' : 'max-w-3xl text-center'}`}>
        <h2 id="comfort-title" className={onResume ? 'text-3xl' : 'text-[clamp(2.5rem,5vw,5rem)]'}>A mesa fez uma pausa</h2>
        <p className={`mt-3 text-slate-200 ${onResume ? '' : 'text-2xl'}`}>Alguém pediu para parar a cena. O jogo não diz quem foi, e ninguém precisa explicar.</p>
        {onResume && (
          <form onSubmit={(e) => { e.preventDefault(); onResume({ change: true, avoid: avoid.trim() || undefined }); }}>
            <label htmlFor="comfort-avoid" className="field-label mt-6">O que o Mestre deve evitar daqui em diante (opcional)</label>
            <input id="comfort-avoid" maxLength={200} value={avoid} onChange={(e) => setAvoid(e.target.value)} className="field" />
            <p className="field-hint">Entra nos cuidados da mesa, sem nome.</p>
            <button type="submit" autoFocus className="btn btn-primary mt-5 w-full">Mudar de assunto</button>
            <button type="button" onClick={() => onResume({ change: false })} className="btn btn-quiet mt-3 w-full">Continuar de onde parou</button>
          </form>
        )}
      </div>
    </div>
  );
};
