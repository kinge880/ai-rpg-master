import React, { useState } from 'react';
import type { CampaignPublicState } from '@rpg/shared';
import { BookDown } from 'lucide-react';
import { Link } from '../lib/router';

export const BookLink: React.FC<{ roomCode: string; className?: string }> = ({ roomCode, className = 'btn btn-quiet w-full' }) => (
  <a href={`/api/rooms/${encodeURIComponent(roomCode)}/livro.pdf`} download className={className}><BookDown className="size-5" /> Baixar o livro em PDF</a>
);

/** Ocupa o lugar da escrita quando a história acaba. */
export const StoryEnd: React.FC<{ state: CampaignPublicState; onFate: (text: string) => void; onReopen: () => void }> = ({ state, onFate, onReopen }) => {
  const fate = state.ending?.fates.find((f) => f.characterId === state.myCharacter?.id);
  const [text, setText] = useState<string>();
  if (text !== undefined) {
    return (
      <form
        className="space-y-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          onFate(text);
          setText(undefined);
        }}
      >
        <label htmlFor="fate" className="field-label">O destino de {state.myCharacter?.name}</label>
        <textarea id="fate" autoFocus required rows={4} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} className="field font-story" />
        <div className="flex gap-2">
          <button type="submit" disabled={!text.trim()} className="btn btn-primary flex-1">Salvar destino</button>
          <button type="button" onClick={() => setText(undefined)} className="btn btn-quiet flex-1">Cancelar</button>
        </div>
      </form>
    );
  }
  return (
    <div className="space-y-3 p-4 short:space-y-2 short:p-3">
      <p className="text-sm text-slate-300 short:sr-only">Esta história terminou. O livro traz o texto, as imagens e os grandes momentos.</p>
      <BookLink roomCode={state.campaign.roomCode} className="btn btn-primary w-full" />
      {fate && <button type="button" onClick={() => setText(fate.text)} className="btn btn-quiet w-full">Reescrever o meu destino</button>}
      <div className="flex gap-2">
        <Link to="/explorar" className="btn btn-ghost flex-1">Nova história</Link>
        {state.players.length === 1 && <button type="button" onClick={onReopen} className="btn btn-ghost flex-1">Continuar esta</button>}
      </div>
    </div>
  );
};

/** Pede confirmação na própria tela: encerrar por engano seria frustrante. */
export const EndStoryButton: React.FC<{ group: boolean; disabled?: boolean; onEnd: () => void }> = ({ group, disabled, onEnd }) => {
  const [asking, setAsking] = useState(false);
  if (!asking) return <button type="button" disabled={disabled} onClick={() => setAsking(true)} className="btn btn-quiet w-full">Encerrar a história</button>;
  return (
    <div role="group" aria-label="Encerrar a história" className="rounded-xl bg-raised p-4">
      <p className="text-sm">{group ? 'O grupo vota. Se todos concordarem, o' : 'O'} Mestre escreve o epílogo e o destino de cada herói.</p>
      <div className="mt-3 flex gap-2">
        <button type="button" disabled={disabled} onClick={() => { setAsking(false); onEnd(); }} className="btn btn-primary flex-1">{group ? 'Propor o fim' : 'Encerrar'}</button>
        <button type="button" onClick={() => setAsking(false)} className="btn btn-quiet flex-1">Ainda não</button>
      </div>
    </div>
  );
};
