import React, { useState } from 'react';
import type { DiceRollRequest } from '@rpg/shared';
import { Dices, Send } from 'lucide-react';

interface ActionBarProps {
  onSendAction: (text: string) => void;
  pendingRolls: DiceRollRequest[];
  onQuickRoll: (req: DiceRollRequest) => void;
  disabled?: boolean;
}

export const ActionBar: React.FC<ActionBarProps> = ({
  onSendAction,
  pendingRolls,
  onQuickRoll,
  disabled,
}) => {
  const [text, setText] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || disabled) return;
    onSendAction(text.trim());
    setText('');
  };

  return (
    <div className="space-y-2">
      {pendingRolls.length > 0 && (
        <div className="space-y-1.5">
          {pendingRolls.map((req) => (
            <button
              key={req.id}
              onClick={() => onQuickRoll(req)}
              className="w-full flex items-center justify-between gap-3 rounded-xl bg-gradient-to-r from-[#d4a853] to-[#b8862d] text-[#0b0d12] px-4 py-2.5 font-semibold shadow-lg shadow-amber-950/40 active:scale-[0.99] transition"
            >
              <div className="flex items-center gap-2.5 text-left min-w-0">
                <Dices className="w-5 h-5 shrink-0 animate-pulse" />
                <div className="min-w-0">
                  <div className="text-xs uppercase tracking-wider font-bold opacity-80">
                    Teste Solicitado · CD {req.dc}
                  </div>
                  <div className="text-sm truncate">{req.reason}</div>
                </div>
              </div>
              <span className="shrink-0 bg-[#0b0d12] text-[#f3d48b] text-xs font-bold px-3 py-1.5 rounded-lg">
                Rolar {req.die.toUpperCase()}
              </span>
            </button>
          ))}
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex items-center gap-2">
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={disabled}
          placeholder="Descreva sua ação ou fale com um NPC (use o microfone do teclado para ditar)..."
          className="flex-1 bg-[#131722] border border-slate-700/80 focus:border-[#d4a853] rounded-xl px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 outline-none transition"
        />
        <button
          type="submit"
          disabled={!text.trim() || disabled}
          aria-label="Enviar ação"
          className="w-11 h-11 rounded-xl bg-[#d4a853] hover:bg-[#e2b968] disabled:opacity-40 text-[#0b0d12] flex items-center justify-center shrink-0 transition active:scale-95"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
};
