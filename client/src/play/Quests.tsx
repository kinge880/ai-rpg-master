import React from 'react';
import type { Quest, QuestReward } from '@rpg/shared';

const rewardText = (r: QuestReward) => [r.xp && `${r.xp} XP`, r.gold && `${r.gold} PO`, r.item].filter(Boolean).join(', ');

export const Quests: React.FC<{ quests: Quest[]; onAct: (text: string) => void }> = ({ quests, onAct }) => {
  const active = quests.filter((q) => q.status === 'active');
  const ended = quests.filter((q) => q.status !== 'active').reverse();
  return (
    <div className="space-y-8">
      {active.length > 0 ? (
        <ul className="space-y-3">
          {active.map((q) => (
            <li key={q.id} className="rounded-xl bg-panel p-4">
              <h3 className="text-xl leading-tight">{q.title}</h3>
              {q.description && <p className="mt-1 text-sm text-slate-300">{q.description}</p>}
              {rewardText(q.reward) && <p className="mt-2 text-sm font-semibold text-lamp-soft">Recompensa: {rewardText(q.reward)}</p>}
              <button type="button" onClick={() => onAct(`Vou atrás de: ${q.title}. `)} className="btn btn-quiet mt-3">Ir atrás disso</button>
            </li>
          ))}
        </ul>
      ) : <p className="text-slate-300">Nenhuma missão aberta. Converse com as pessoas e procure problemas para resolver.</p>}
      {ended.length > 0 && (
        <section>
          <h3 className="text-xl">Encerradas</h3>
          <ul className="mt-2 divide-y divide-line">
            {ended.map((q) => (
              <li key={q.id} className="flex items-baseline justify-between gap-4 py-3">
                <span className={q.status === 'failed' ? 'text-slate-400' : ''}>{q.title}</span>
                <span className={`shrink-0 text-sm ${q.status === 'done' ? 'text-emerald-300' : 'text-slate-400'}`}>{q.status === 'done' ? rewardText(q.reward) || 'Concluída' : 'Perdida'}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};
