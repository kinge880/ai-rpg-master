import React, { useEffect, useState } from 'react';
import type { AttributeKey, DiceRollRequest, DiceRollResult, DieType } from '@rpg/shared';
import { ATTRIBUTE_KEYS } from '@rpg/shared';
import { Dices, Sparkles } from 'lucide-react';

interface DiceTrayProps {
  pendingRolls: DiceRollRequest[];
  lastRoll: DiceRollResult | null;
  onRoll: (payload: { requestId?: string; die?: DieType; attribute?: AttributeKey; reason?: string }) => void;
}

const DICE_LIST: DieType[] = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20'];

const DEGREE_INFO: Record<string, { label: string; color: string }> = {
  critical_success: { label: 'SUCESSO CRÍTICO!', color: 'text-amber-300 border-amber-400/60 bg-amber-500/15' },
  success: { label: 'SUCESSO PLENO', color: 'text-emerald-300 border-emerald-400/60 bg-emerald-500/15' },
  partial_success: { label: 'SUCESSO COM CUSTO', color: 'text-sky-300 border-sky-400/60 bg-sky-500/15' },
  failure: { label: 'FALHA COM COMPLICAÇÃO', color: 'text-rose-300 border-rose-400/60 bg-rose-500/15' },
};

function DieShape({ die, value, spinning }: { die: DieType; value: number | string; spinning: boolean }) {
  const shapes: Record<DieType, string> = {
    d4: '50,8 92,86 8,86',
    d6: '16,16 84,16 84,84 16,84',
    d8: '50,6 90,50 50,94 10,50',
    d10: '50,6 88,42 74,90 26,90 12,42',
    d12: '50,6 84,22 94,58 72,90 28,90 6,58 16,22',
    d20: '50,6 90,28 90,72 50,94 10,72 10,28',
  };

  return (
    <svg
      viewBox="0 0 100 100"
      className={`w-24 h-24 drop-shadow-[0_0_18px_rgba(212,168,83,0.35)] ${
        spinning ? 'animate-dice-tumble' : ''
      }`}
    >
      <defs>
        <linearGradient id={`grad-${die}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#26314a" />
          <stop offset="100%" stopColor="#101522" />
        </linearGradient>
      </defs>
      <polygon
        points={shapes[die]}
        fill={`url(#grad-${die})`}
        stroke="#d4a853"
        strokeWidth="3.5"
        strokeLinejoin="round"
      />
      <text
        x="50"
        y={die === 'd4' ? '66' : '58'}
        textAnchor="middle"
        fontFamily="Cinzel, Georgia, serif"
        fontWeight="700"
        fontSize="28"
        fill="#f3d48b"
      >
        {value}
      </text>
    </svg>
  );
}

export const DiceTray: React.FC<DiceTrayProps> = ({ pendingRolls, lastRoll, onRoll }) => {
  const [selectedDie, setSelectedDie] = useState<DieType>('d20');
  const [selectedAttr, setSelectedAttr] = useState<AttributeKey | ''>('');
  const [spinning, setSpinning] = useState(false);
  const [displayVal, setDisplayVal] = useState<number | string>(20);

  useEffect(() => {
    if (!lastRoll) return;
    setSelectedDie(lastRoll.die);
    setSpinning(true);
    const max = Number(lastRoll.die.slice(1));
    const interval = setInterval(() => {
      setDisplayVal(Math.floor(Math.random() * max) + 1);
    }, 65);
    const timer = setTimeout(() => {
      clearInterval(interval);
      setSpinning(false);
      setDisplayVal(lastRoll.natural);
    }, 480);
    return () => {
      clearInterval(interval);
      clearTimeout(timer);
    };
  }, [lastRoll]);

  const handleManualRoll = (die: DieType) => {
    setSelectedDie(die);
    setSpinning(true);
    onRoll({
      die,
      attribute: selectedAttr || undefined,
      reason: selectedAttr ? `Teste livre de ${selectedAttr}` : `Rolagem livre (${die.toUpperCase()})`,
    });
  };

  const degreeInfo = lastRoll?.degree ? DEGREE_INFO[lastRoll.degree] : undefined;

  return (
    <div className="space-y-4 pb-6">
      {/* Pending GM Requests */}
      {pendingRolls.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-bold uppercase tracking-widest text-[#d4a853] flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5" /> Testes Solicitados pelo Mestre
          </div>
          {pendingRolls.map((req) => (
            <button
              key={req.id}
              onClick={() => onRoll({ requestId: req.id })}
              className="w-full rounded-xl bg-gradient-to-r from-[#242c42] to-[#171d2c] border border-[#d4a853]/60 p-3.5 flex items-center justify-between gap-3 text-left shadow-lg active:scale-[0.99] transition"
            >
              <div>
                <div className="text-xs text-[#d4a853] font-bold uppercase">
                  {req.die.toUpperCase()} · CD {req.dc} {req.attribute ? `· ${req.attribute}` : ''}
                </div>
                <div className="text-sm font-medium text-white mt-0.5">{req.reason}</div>
              </div>
              <span className="px-3.5 py-2 rounded-lg bg-[#d4a853] text-[#0b0d12] font-bold text-xs shrink-0">
                Rolar Agora
              </span>
            </button>
          ))}
        </div>
      )}

      {/* RollFate-inspired Velvet Obsidian Tray */}
      <div className="rounded-2xl bg-[radial-gradient(circle_at_center,#182034_0%,#0b0e16_80%)] border border-[#d4a853]/30 p-6 flex flex-col items-center justify-center min-h-[240px] shadow-2xl relative overflow-hidden">
        <div className="text-[11px] uppercase tracking-[0.2em] text-slate-400 mb-3">
          Bandeja Autoritativa do Servidor
        </div>

        <DieShape die={selectedDie} value={displayVal} spinning={spinning} />

        {lastRoll && !spinning ? (
          <div className="mt-4 text-center space-y-1.5">
            <div className="text-xs text-slate-400">
              {lastRoll.characterName} · {lastRoll.reason}
            </div>
            <div className="flex items-center justify-center gap-2 text-sm text-slate-200">
              <span className="px-2 py-0.5 rounded bg-slate-800/80">
                Natural: <strong>{lastRoll.natural}</strong>
              </span>
              {lastRoll.attributeMod !== 0 && (
                <span className="px-2 py-0.5 rounded bg-slate-800/80">
                  Atr: <strong>{lastRoll.attributeMod >= 0 ? `+${lastRoll.attributeMod}` : lastRoll.attributeMod}</strong>
                </span>
              )}
              {lastRoll.proficiencyMod > 0 && (
                <span className="px-2 py-0.5 rounded bg-slate-800/80">
                  Prof: <strong>+{lastRoll.proficiencyMod}</strong>
                </span>
              )}
              <span className="px-2.5 py-0.5 rounded bg-[#d4a853]/20 border border-[#d4a853]/50 text-[#f3d48b] font-bold">
                Total: {lastRoll.total}
              </span>
            </div>
            {degreeInfo && (
              <div className={`inline-block mt-1.5 text-xs font-bold px-3 py-1 rounded-full border ${degreeInfo.color}`}>
                {degreeInfo.label} {lastRoll.dc ? `(CD ${lastRoll.dc})` : ''}
              </div>
            )}
          </div>
        ) : (
          <p className="mt-4 text-xs text-slate-400">
            {spinning ? 'Rolando no servidor...' : 'Toque em um dado abaixo para rolar'}
          </p>
        )}
      </div>

      {/* Optional Attribute Modifier */}
      <div className="rounded-xl bg-[#131722] border border-slate-800 p-3">
        <div className="text-[11px] uppercase tracking-wider text-slate-400 mb-2">
          Somar Atributo (opcional para rolagem livre)
        </div>
        <div className="grid grid-cols-7 gap-1">
          <button
            onClick={() => setSelectedAttr('')}
            className={`py-1.5 rounded-lg text-xs font-semibold transition ${
              selectedAttr === '' ? 'bg-[#d4a853] text-[#0b0d12]' : 'bg-[#0b0d12] text-slate-400'
            }`}
          >
            Nenhum
          </button>
          {ATTRIBUTE_KEYS.map((k) => (
            <button
              key={k}
              onClick={() => setSelectedAttr(k)}
              className={`py-1.5 rounded-lg text-xs font-semibold transition ${
                selectedAttr === k ? 'bg-[#d4a853] text-[#0b0d12]' : 'bg-[#0b0d12] text-slate-300'
              }`}
            >
              {k}
            </button>
          ))}
        </div>
      </div>

      {/* Active Defense Quick Rolls (D20 SF) */}
      <div className="rounded-xl bg-[#131722] border border-slate-800 p-3">
        <div className="text-[11px] uppercase tracking-wider text-slate-400 mb-2">
          Defesa Ativa Rápida (1d20 + Atributo)
        </div>
        <div className="grid grid-cols-3 gap-2">
          {[
            { label: 'Esquivar · REFL', attr: 'DES' as AttributeKey, reason: 'Defesa Ativa de Reflexos (Esquiva)' },
            { label: 'Resistir · FORT', attr: 'CON' as AttributeKey, reason: 'Defesa Ativa de Fortitude' },
            { label: 'Foco · VONT', attr: 'SAB' as AttributeKey, reason: 'Defesa Ativa de Vontade' },
          ].map((def) => (
            <button
              key={def.label}
              type="button"
              onClick={() => {
                setSelectedDie('d20');
                setSpinning(true);
                onRoll({ die: 'd20', attribute: def.attr, reason: def.reason });
              }}
              className="py-2 px-2 rounded-lg bg-[#0b0d12] hover:bg-[#1c2233] border border-[#d4a853]/30 text-[11px] font-semibold text-[#f3d48b] transition active:scale-95"
            >
              {def.label}
            </button>
          ))}
        </div>
      </div>

      {/* Polyhedral Dice Selector */}
      <div className="grid grid-cols-3 gap-2.5">
        {DICE_LIST.map((die) => (
          <button
            key={die}
            onClick={() => handleManualRoll(die)}
            className="rounded-xl bg-[#131722] hover:bg-[#1c2334] border border-slate-700/80 hover:border-[#d4a853]/60 py-3.5 px-3 flex items-center justify-center gap-2 transition active:scale-95"
          >
            <Dices className="w-4 h-4 text-[#d4a853]" />
            <span className="font-display font-bold text-sm text-[#f3d48b]">{die.toUpperCase()}</span>
          </button>
        ))}
      </div>
    </div>
  );
};
