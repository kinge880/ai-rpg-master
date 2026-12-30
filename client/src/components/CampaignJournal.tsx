import React from 'react';
import type { GameEvent, PublicNPC } from '@rpg/shared';
import { BookOpen, Target, Users } from 'lucide-react';

interface CampaignJournalProps {
  objectives: string[];
  journal: GameEvent[];
  npcs: PublicNPC[];
}

export const CampaignJournal: React.FC<CampaignJournalProps> = ({ objectives, journal, npcs }) => {
  return (
    <div className="space-y-4 pb-6">
      {/* Active Objectives */}
      <div className="rounded-xl bg-[#131722] border border-[#d4a853]/30 p-4">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-[#d4a853] mb-2.5">
          <Target className="w-4 h-4" /> Objetivos Atuais
        </div>
        {objectives.length > 0 ? (
          <ul className="space-y-1.5">
            {objectives.map((obj, idx) => (
              <li key={idx} className="text-sm text-slate-200 flex items-start gap-2">
                <span className="text-[#d4a853] mt-0.5">◆</span>
                <span>{obj}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-slate-400">Nenhum objetivo registrado ainda.</p>
        )}
      </div>

      {/* Known NPCs */}
      <div className="rounded-xl bg-[#131722] border border-slate-800 p-4">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-slate-300 mb-2.5">
          <Users className="w-4 h-4 text-[#d4a853]" /> Personagens Encontrados ({npcs.length})
        </div>
        {npcs.length > 0 ? (
          <div className="space-y-2.5">
            {npcs.map((npc) => (
              <div key={npc.id} className="rounded-lg bg-[#0b0d12] border border-slate-800 p-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-sm text-[#f3d48b]">{npc.name}</span>
                  <span className="text-[11px] text-slate-400">{npc.role}</span>
                </div>
                <p className="text-xs text-slate-300 mt-1">{npc.publicSummary}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-400">Vocês ainda não conheceram NPCs relevantes.</p>
        )}
      </div>

      {/* Chronological Journal */}
      <div className="rounded-xl bg-[#131722] border border-slate-800 p-4">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-slate-300 mb-3">
          <BookOpen className="w-4 h-4 text-[#d4a853]" /> Crônica da Campanha
        </div>
        {journal.length > 0 ? (
          <div className="space-y-3 border-l-2 border-[#d4a853]/30 pl-3.5">
            {journal.map((entry) => (
              <div key={entry.id} className="relative">
                <span className="w-2 h-2 rounded-full bg-[#d4a853] absolute -left-[19px] top-1.5" />
                <p className="text-sm text-slate-200 leading-relaxed">{entry.content}</p>
                <span className="text-[10px] text-slate-500">
                  {new Date(entry.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-400">Os grandes marcos da história aparecerão aqui automaticamente.</p>
        )}
      </div>
    </div>
  );
};
