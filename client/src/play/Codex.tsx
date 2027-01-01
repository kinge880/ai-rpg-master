import React, { useState } from 'react';
import type { CampaignPublicState, NPCAttitude } from '@rpg/shared';
import { MessageCircle } from 'lucide-react';
import { storage } from '../lib/api';

const ATTITUDE: Record<NPCAttitude, string> = {
  hostil: 'Hostil', inamavel: 'Desconfiado', indiferente: 'Neutro', amigavel: 'Amigável', prestativo: 'Leal',
};
const STATUS = { alive: '', dead: 'Morreu', missing: 'Desaparecido', unknown: 'Paradeiro desconhecido' } as const;

const Relationship: React.FC<{ value: number; attitude?: NPCAttitude }> = ({ value, attitude }) => {
  const clamped = Math.max(-5, Math.min(5, value));
  return (
    <div className="mt-3 flex items-center gap-3">
      <div role="img" aria-label={`Relação: ${clamped} em uma escala de -5 a 5`} className="relative h-1.5 flex-1 rounded-full bg-line">
        <span className="absolute inset-y-0 left-1/2 w-px bg-slate-400" />
        <span
          className={`absolute inset-y-0 rounded-full ${clamped < 0 ? 'bg-ember' : 'bg-emerald-400'}`}
          style={clamped < 0 ? { right: '50%', width: `${-clamped * 10}%` } : { left: '50%', width: `${clamped * 10}%` }}
        />
      </div>
      <span className="text-sm text-slate-300">{attitude ? ATTITUDE[attitude] : 'Neutro'}</span>
    </div>
  );
};

export const Codex: React.FC<{ state: CampaignPublicState; onAct: (text: string) => void }> = ({ state, onAct }) => {
  const [tab, setTab] = useState<'pessoas' | 'historia' | 'notas'>('pessoas');
  const notesKey = `rpg_notes_${state.campaign.roomCode}`;
  const [notes, setNotes] = useState(() => storage.read(notesKey));
  const { objectives, publicBriefing, contentLimits } = state.campaign;

  return (
    <div className="space-y-5">
      <div role="tablist" aria-label="Códice" className="flex gap-2">
        {([['pessoas', 'Pessoas'], ['historia', 'História'], ['notas', 'Minhas notas']] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className="chip">{label}</button>
        ))}
      </div>

      {tab === 'pessoas' && (
        state.publicNpcs.length > 0 ? (
          <ul className="divide-y divide-line">
            {state.publicNpcs.map((npc) => (
              <li key={npc.id} className="py-4 first:pt-0">
                <h3 className="text-xl leading-tight">{npc.name}</h3>
                <p className="text-sm text-slate-400">{[npc.role, STATUS[npc.status], npc.location].filter(Boolean).join(', ')}</p>
                <p className="mt-1.5 text-sm text-slate-200">{npc.publicSummary}</p>
                <Relationship value={npc.relationship} attitude={npc.attitude} />
                {npc.status !== 'dead' && (
                  <button type="button" onClick={() => onAct(`Procuro ${npc.name} para conversar sobre `)} className="btn btn-ghost -ml-3 mt-1 px-3"><MessageCircle className="size-4" /> Conversar</button>
                )}
              </li>
            ))}
          </ul>
        ) : <p className="text-slate-300">Quem você encontrar na história aparece aqui.</p>
      )}

      {tab === 'historia' && (
        <div className="space-y-7">
          {objectives.length > 0 && (
            <section>
              <h3 className="text-xl">Objetivos</h3>
              <ul className="mt-2 list-disc space-y-1.5 pl-5 text-slate-200 marker:text-lamp">{objectives.map((o) => <li key={o}>{o}</li>)}</ul>
            </section>
          )}
          <section>
            <h3 className="text-xl">O que já aconteceu</h3>
            {state.journal.length > 0 ? (
              <ol className="mt-2 space-y-3">
                {state.journal.map((j) => (
                  <li key={j.id} className="text-slate-200">
                    <time dateTime={j.createdAt} className="block text-sm text-slate-400">{new Date(j.createdAt).toLocaleString('pt-BR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</time>
                    {j.content}
                  </li>
                ))}
              </ol>
            ) : <p className="mt-2 text-slate-300">O Mestre anota aqui os momentos importantes.</p>}
          </section>
          {publicBriefing && (
            <section>
              <h3 className="text-xl">Premissa</h3>
              <p className="mt-2 font-story text-slate-200">{publicBriefing}</p>
              {contentLimits && <p className="mt-3 text-sm text-slate-400">Cuidados da mesa: {contentLimits}</p>}
            </section>
          )}
        </div>
      )}

      {tab === 'notas' && (
        <div>
          <label htmlFor="notes" className="field-label">Pistas, nomes e suspeitas</label>
          <textarea
            id="notes"
            rows={12}
            value={notes}
            onChange={(e) => {
              setNotes(e.target.value);
              storage.write(notesKey, e.target.value);
            }}
            className="field font-story"
          />
          <p className="field-hint">Fica só neste aparelho. Nem o Mestre lê.</p>
        </div>
      )}
    </div>
  );
};
