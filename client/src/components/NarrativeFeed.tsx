import React, { useEffect, useRef } from 'react';
import type { DiceRollResult, GameEvent } from '@rpg/shared';
import { Dices, EyeOff, Sparkles, Swords, User } from 'lucide-react';

interface NarrativeFeedProps {
  events: GameEvent[];
  gmTyping?: boolean;
}

const DEGREE_BADGE: Record<string, { label: string; cls: string }> = {
  critical_success: { label: 'SUCESSO CRÍTICO', cls: 'bg-amber-500/20 text-amber-300 border-amber-400/50' },
  success: { label: 'SUCESSO PLENO', cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50' },
  partial_success: { label: 'SUCESSO COM CUSTO', cls: 'bg-sky-500/20 text-sky-300 border-sky-400/50' },
  failure: { label: 'FALHA COM COMPLICAÇÃO', cls: 'bg-rose-500/20 text-rose-300 border-rose-400/50' },
};

export const NarrativeFeed: React.FC<NarrativeFeedProps> = ({ events, gmTyping }) => {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [events.length, gmTyping]);

  if (events.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 px-6 text-center text-slate-400">
        <Sparkles className="w-10 h-10 text-[#d4a853] mb-3 opacity-80" />
        <p className="font-display text-lg text-[#f3d48b]">O Grimório Aguarda</p>
        <p className="text-sm mt-1 max-w-xs">
          Envie uma mensagem abaixo para iniciar a conversa com o Mestre e moldar a aventura.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3 pb-4">
      {events.map((ev) => {
        if (ev.type === 'narration') {
          return (
            <div
              key={ev.id}
              className="relative rounded-xl bg-gradient-to-b from-[#171c29] to-[#111520] border border-[#d4a853]/30 p-4 shadow-lg"
            >
              <div className="flex items-center gap-2 mb-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest text-[#d4a853]">
                  <Sparkles className="w-3.5 h-3.5" />
                  Mestre da Mesa
                </span>
              </div>
              <div className="text-[15px] leading-relaxed text-[#f3efe6] whitespace-pre-line">
                {ev.content}
              </div>
            </div>
          );
        }

        if (ev.type === 'whisper') {
          return (
            <div
              key={ev.id}
              className="rounded-xl bg-gradient-to-r from-purple-950/70 to-[#161224] border border-purple-400/40 p-3.5 shadow-md"
            >
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-purple-300 mb-1">
                <EyeOff className="w-3.5 h-3.5" />
                Sussurro Privado — Apenas você percebe
              </div>
              <p className="text-sm text-purple-100 leading-relaxed italic">{ev.content}</p>
            </div>
          );
        }

        if (ev.type === 'roll_result') {
          const meta = ev.metadata as unknown as DiceRollResult | undefined;
          const badge = meta?.degree ? DEGREE_BADGE[meta.degree] : undefined;
          return (
            <div
              key={ev.id}
              className="rounded-xl bg-[#141926] border border-slate-700/70 px-3.5 py-2.5 flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-[#1d2538] border border-[#d4a853]/30 flex items-center justify-center shrink-0">
                  <Dices className="w-4 h-4 text-[#d4a853]" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs text-slate-300 truncate">
                    <span className="font-semibold text-white">{ev.actorName}</span> · {meta?.reason || ev.content}
                  </p>
                  <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                    <span className="text-[11px] text-slate-400">
                      {meta?.die?.toUpperCase()} ({meta?.natural})
                      {meta?.attributeMod ? ` ${meta.attributeMod >= 0 ? '+' : ''}${meta.attributeMod} atr` : ''}
                      {meta?.proficiencyMod ? ` +${meta.proficiencyMod} prof` : ''}
                    </span>
                    {badge && (
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${badge.cls}`}>
                        {badge.label}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="font-display text-xl font-bold text-[#f3d48b]">{meta?.total ?? '-'}</div>
                {meta?.dc !== undefined && (
                  <div className="text-[10px] text-slate-400">CD {meta.dc}</div>
                )}
              </div>
            </div>
          );
        }

        if (ev.type === 'player_action') {
          return (
            <div key={ev.id} className="flex justify-end">
              <div className="max-w-[88%] rounded-2xl rounded-tr-sm bg-[#1f293d] border border-sky-400/20 px-3.5 py-2.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-sky-300 mb-0.5">
                  <User className="w-3 h-3" />
                  {ev.actorName || 'Jogador'}
                </div>
                <p className="text-sm text-slate-100 leading-snug">{ev.content}</p>
              </div>
            </div>
          );
        }

        if (ev.type === 'state_change' || ev.type === 'system') {
          return (
            <div
              key={ev.id}
              className="flex items-center justify-center gap-2 text-xs text-amber-200/80 bg-amber-950/20 border border-amber-500/20 rounded-lg py-1.5 px-3"
            >
              <Swords className="w-3.5 h-3.5 text-[#d4a853] shrink-0" />
              <span>{ev.content}</span>
            </div>
          );
        }

        return null;
      })}

      {gmTyping && (
        <div className="rounded-xl bg-[#131722] border border-[#d4a853]/25 px-4 py-3 flex items-center gap-3">
          <div className="flex gap-1">
            <span className="w-2 h-2 rounded-full bg-[#d4a853] animate-bounce" />
            <span className="w-2 h-2 rounded-full bg-[#d4a853] animate-bounce [animation-delay:0.15s]" />
            <span className="w-2 h-2 rounded-full bg-[#d4a853] animate-bounce [animation-delay:0.3s]" />
          </div>
          <span className="text-xs text-[#d4a853] italic">O Mestre está tecendo a próxima cena...</span>
        </div>
      )}

      <div ref={bottomRef} />
    </div>
  );
};
