import React, { useEffect, useRef, useState } from 'react';
import type { AttributeKey, Character, DiceRollRequest, DiceRollResult, DieType } from '@rpg/shared';
import { ATTRIBUTE_LABELS, SKILLS } from '@rpg/shared';
import { diceSkin, useProfile } from '../lib/profile';
import { DEGREE } from './Chronicle';

const SHAPE: Record<DieType, string> = {
  d4: '50,8 92,86 8,86',
  d6: '16,16 84,16 84,84 16,84',
  d8: '50,6 90,50 50,94 10,50',
  d10: '50,6 88,42 74,90 26,90 12,42',
  d12: '50,6 84,22 94,58 72,90 28,90 6,58 16,22',
  d20: '50,6 90,28 90,72 50,94 10,72 10,28',
};

const signed = (n: number) => (n >= 0 ? `+${n}` : String(n));

export const rollBonus = (req: DiceRollRequest, character?: Character): number =>
  req.attack?.bonus ??
  (req.attribute ? character?.attributes[req.attribute] ?? 0 : 0) +
  (req.skill && character?.proficientSkills.includes(req.skill) ? 2 : 0);

/** Chance de alcançar a dificuldade. No d20, 20 natural sempre passa e 1 natural sempre falha. */
export function successChance(req: DiceRollRequest, bonus: number): number {
  const faces = Number(req.die.slice(1));
  let wins = Math.max(0, Math.min(faces, faces + 1 - (req.dc - bonus)));
  if (req.die === 'd20') wins = Math.max(1, Math.min(19, wins));
  const p = wins / faces;
  const final = req.advantage && !req.disadvantage ? 1 - (1 - p) ** 2 : req.disadvantage && !req.advantage ? p ** 2 : p;
  return Math.round(final * 100);
}

export const Die: React.FC<{ die: DieType; value: number | string; spinning?: boolean; className?: string; skin?: string }> = ({ die, value, spinning, className = 'size-24', skin }) => {
  const mine = useProfile().dice;
  const c = diceSkin(skin ?? mine);
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" className={`${className} shrink-0 ${spinning ? 'animate-dice-tumble' : ''}`}>
      <polygon points={SHAPE[die]} fill={c.fill} stroke={c.edge} strokeWidth="2.5" strokeLinejoin="round" />
      {die === 'd20' && <path d="M50 6 L76 64 H24 Z M10 28 L24 64 M90 28 L76 64 M24 64 L50 94 L76 64" fill="none" stroke={c.line} strokeWidth="1.5" strokeLinejoin="round" opacity=".7" />}
      <text x="50" y={die === 'd4' ? 72 : 60} textAnchor="middle" fontFamily="Grenze, Georgia, serif" fontWeight="600" fontSize="30" fill={c.ink}>{value}</text>
    </svg>
  );
};

interface RollStageProps {
  request?: DiceRollRequest;
  /** Último resultado deste jogador; só aparece se responder a uma rolagem feita aqui. */
  result?: DiceRollResult | null;
  character?: Character;
  connected: boolean;
  onRoll: (requestId: string) => void;
  onDone: () => void;
  /** O dado parou: o resultado já pode aparecer na história. */
  onReveal: () => void;
}

/** Enquanto existe um teste pendente, este painel ocupa o lugar da caixa de texto: é a única ação possível. */
export const RollStage: React.FC<RollStageProps> = ({ request, result, character, connected, onRoll, onDone, onReveal }) => {
  const [phase, setPhase] = useState<'waiting' | 'rolling'>(result ? 'rolling' : 'waiting');
  const [face, setFace] = useState<number>();
  const button = useRef<HTMLButtonElement>(null);
  const die = result?.die ?? request?.die ?? 'd20';
  const revealed = result && phase === 'waiting' ? result : undefined;

  useEffect(() => {
    if (request) button.current?.focus({ preventScroll: true });
  }, [request?.id]);

  useEffect(() => {
    if (!result) return;
    setPhase('rolling');
    const faces = Number(result.die.slice(1));
    const shuffle = setInterval(() => setFace(1 + Math.floor(Math.random() * faces)), 70);
    const stop = setTimeout(() => {
      clearInterval(shuffle);
      setPhase('waiting');
      onReveal();
      if (result.natural === faces) navigator.vibrate?.([30, 40, 30]);
    }, 650);
    return () => {
      clearInterval(shuffle);
      clearTimeout(stop);
    };
  }, [result]);

  // Sem resposta do servidor (queda de conexão, por exemplo), o botão volta a funcionar.
  useEffect(() => {
    if (phase !== 'rolling' || result) return;
    const retry = setTimeout(() => setPhase('waiting'), 6000);
    return () => clearTimeout(retry);
  }, [phase, result]);

  if (revealed) {
    const degree = revealed.degree ? DEGREE[revealed.degree] : undefined;
    return (
      <div role="status" className="flex items-center gap-5 p-4 sm:p-5">
        <Die die={die} value={revealed.natural} />
        <div className="min-w-0 flex-1">
          <p className={`font-display text-3xl leading-none font-semibold ${degree?.className ?? 'text-slate-100'}`}>{revealed.attack ? (revealed.attack.hit ? (revealed.degree === 'critical_success' ? 'Acerto crítico' : 'Acertou') : 'Errou') : degree?.label ?? `Total ${revealed.total}`}</p>
          <p className="mt-2 text-sm text-slate-300">
            {revealed.natural} no dado {signed(revealed.attributeMod + revealed.proficiencyMod)} de bônus = <strong className="text-slate-100">{revealed.total}</strong>
            {revealed.dc !== undefined && `, precisava de ${revealed.dc}`}
            {revealed.attack?.hit && <span className="mt-1 block"><strong className="text-slate-100">{revealed.attack.damage} de dano</strong> em {revealed.attack.targetName}</span>}
          </p>
          <button type="button" onClick={onDone} className="btn btn-quiet mt-3">Continuar</button>
        </div>
      </div>
    );
  }

  if (phase === 'rolling') {
    return (
      <div role="status" className="flex items-center gap-5 p-4 sm:p-5">
        <Die die={die} value={face ?? '?'} spinning />
        <p className="font-display text-3xl font-semibold">Rolando…</p>
      </div>
    );
  }

  if (!request) return null;
  const bonus = rollBonus(request, character);
  const skill = SKILLS.find((s) => s.id === request.skill)?.name;
  return (
    <div className="p-4 sm:p-5 flat:flex flat:items-center flat:gap-4 flat:py-2">
      <div className="flex items-start gap-4 flat:flex-1">
        <Die die={die} value={die.slice(1)} className="size-16 sm:size-20" />
        <div className="min-w-0 flex-1">
          <p className="text-sm text-slate-400">{request.attack ? 'Seu ataque' : request.isPrivate ? 'Teste secreto, só você vê' : 'O Mestre pede um teste'}</p>
          <p className="mt-0.5 font-display text-2xl leading-tight font-semibold">{request.reason}</p>
          <p className="mt-1.5 text-sm text-slate-300">
            {request.attack ? `Seu bônus ${signed(bonus)}. Precisa vencer a defesa de ${request.attack.targetName}.` : <>{skill ?? (ATTRIBUTE_LABELS[request.attribute as AttributeKey]?.name || 'Sorte')}, seu bônus {signed(bonus)}. Precisa de {request.dc}
            {request.advantage && !request.disadvantage ? ', com vantagem' : request.disadvantage && !request.advantage ? ', com desvantagem' : ''}:{' '}
            <strong className="text-slate-100">{successChance(request, bonus)}% de chance</strong>.</>}
          </p>
        </div>
      </div>
      <button
        ref={button}
        type="button"
        disabled={!connected}
        onClick={() => {
          setPhase('rolling');
          onRoll(request.id);
        }}
        className="btn btn-primary mt-4 min-h-14 w-full text-lg flat:mt-0 flat:w-auto flat:px-8"
      >
        {connected ? 'Rolar o dado' : 'Reconectando…'}
      </button>
    </div>
  );
};
