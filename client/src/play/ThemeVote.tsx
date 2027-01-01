import React, { useState } from 'react';
import type { CampaignPublicState } from '@rpg/shared';

interface ThemeVoteProps {
  state: CampaignPublicState;
  onVote: (approve: boolean) => void;
  onSubmit: (payload: { mode: 'develop' | 'surprise'; baseIdea?: string }) => void;
}

export const ThemeVote: React.FC<ThemeVoteProps> = ({ state, onVote, onSubmit }) => {
  const [idea, setIdea] = useState('');
  const vote = state.themeVote;
  if (!vote) return null;
  const ending = vote.purpose === 'ending';
  const giveUp = (
    <button type="button" onClick={() => onVote(false)} className="btn btn-ghost mt-2 w-full">Continuar na história atual</button>
  );
  const mine = vote.initiatedByPlayerId === state.myPlayerId;
  return (
    <div className="m-3 rounded-xl bg-raised p-4">
      {vote.status === 'voting' ? (
        <>
          <p className="font-semibold">{vote.initiatedByName} {ending ? 'propôs encerrar a história' : 'quer trocar a história da mesa'}</p>
          {vote.approvals.includes(state.myPlayerId) ? (
            <><p className="mt-1 text-sm text-slate-300">Você concordou. {vote.approvals.length} de {state.players.filter((p) => p.online).length} até agora.</p>{giveUp}</>
          ) : (
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => onVote(true)} className="btn btn-primary flex-1">Concordo</button>
              <button type="button" onClick={() => onVote(false)} className="btn btn-quiet flex-1">Continuar nesta</button>
            </div>
          )}
        </>
      ) : mine ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit({ mode: 'develop', baseIdea: idea });
          }}
        >
          <label htmlFor="new-theme" className="field-label">{state.players.length > 1 ? 'O grupo aceitou. Qual é a nova história?' : 'Qual é a nova história?'}</label>
          <p className="mb-2 text-sm text-slate-300">Ela começa nesta mesa, com os mesmos personagens.</p>
          <input id="new-theme" required value={idea} onChange={(e) => setIdea(e.target.value)} placeholder="Piratas do espaço, terror em uma mansão" className="field" />
          <div className="mt-3 flex gap-2">
            <button type="submit" className="btn btn-primary flex-1">Usar esta ideia</button>
            <button type="button" onClick={() => onSubmit({ mode: 'surprise' })} className="btn btn-quiet flex-1">Surpreender</button>
          </div>
          {giveUp}
        </form>
      ) : (
        <><p className="text-sm">O grupo aceitou trocar. {vote.initiatedByName} está escolhendo a nova história.</p>{giveUp}</>
      )}
    </div>
  );
};
