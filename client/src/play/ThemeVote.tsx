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
  const mine = vote.initiatedByPlayerId === state.myPlayerId;
  return (
    <div className="m-3 rounded-xl bg-raised p-4">
      {vote.status === 'voting' ? (
        <>
          <p className="font-semibold">{vote.initiatedByName} quer trocar a história da mesa</p>
          {vote.approvals.includes(state.myPlayerId) ? (
            <p className="mt-1 text-sm text-slate-300">Você concordou. {vote.approvals.length} de {state.players.filter((p) => p.online).length} até agora.</p>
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
          <label htmlFor="new-theme" className="field-label">O grupo aceitou. Qual é a nova história?</label>
          <input id="new-theme" required value={idea} onChange={(e) => setIdea(e.target.value)} placeholder="Piratas do espaço, terror em uma mansão" className="field" />
          <div className="mt-3 flex gap-2">
            <button type="submit" className="btn btn-primary flex-1">Usar esta ideia</button>
            <button type="button" onClick={() => onSubmit({ mode: 'surprise' })} className="btn btn-quiet flex-1">Surpreender</button>
          </div>
        </form>
      ) : (
        <p className="text-sm">O grupo aceitou trocar. {vote.initiatedByName} está escolhendo a nova história.</p>
      )}
    </div>
  );
};
