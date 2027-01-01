import React, { useEffect, useRef, useState } from 'react';
import type { AttributeKey, CombatState, DieType, ExplorationRoundState, Player, TacticalMapView } from '@rpg/shared';
import { Dices, Hourglass, MessageCircle, SendHorizontal, SkipForward, Swords, X } from 'lucide-react';
import { ENEMY_STATUS } from '../components/TacticalMap';
import { VoiceMicButton } from '../components/VoiceMicButton';

const DICE: DieType[] = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20'];
const DEFENSES: Array<[label: string, attribute: AttributeKey, reason: string]> = [
  ['Esquivar', 'DES', 'Defesa Ativa de Reflexos (Esquiva)'],
  ['Aguentar', 'CON', 'Defesa Ativa de Fortitude'],
  ['Resistir', 'SAB', 'Defesa Ativa de Vontade'],
];

interface ComposerProps {
  draft: string;
  onDraft: (text: string) => void;
  onSend: (text: string) => void;
  onFreeRoll?: (roll: { die: DieType; attribute?: AttributeKey; reason: string }) => void;
  suggestions: string[];
  gmTyping: boolean;
  disabled: boolean;
  disabledReason?: string;
  myPlayerId: string;
  weapon?: string;
  combat?: CombatState;
  tacticalMap?: TacticalMapView;
  round?: ExplorationRoundState;
  players: Player[];
  onPassTurn: () => void;
  onResolveRound: () => void;
}

export const Composer: React.FC<ComposerProps> = (props) => {
  const { draft, onDraft, onSend, onFreeRoll, suggestions, gmTyping, combat, tacticalMap, round, players, myPlayerId } = props;
  const [speaking, setSpeaking] = useState(false);
  const [diceOpen, setDiceOpen] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);

  const turn = combat?.active ? combat.initiativeOrder[combat.currentTurnIndex] : undefined;
  const myTurn = !turn || (turn.kind === 'player' && (!turn.playerId || turn.playerId === myPlayerId));
  const acted = Boolean(round?.actedPlayerIds.includes(myPlayerId));
  const group = !combat?.active && round && round.totalOnlinePlayers > 1 ? round : undefined;
  const waitingNames = group
    ? players.filter((p) => p.online && !group.actedPlayerIds.includes(p.id)).map((p) => p.name)
    : [];
  const blocked = props.disabled || gmTyping || !myTurn || (Boolean(group) && acted);
  const enemies = combat?.active && myTurn ? (tacticalMap?.tokens ?? []).filter((t) => t.kind === 'enemy' && t.status !== 'down') : [];

  // A caixa cresce com o texto, inclusive quando ele vem da ficha ou do mapa.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
    if (draft && document.activeElement !== el && window.matchMedia('(pointer: fine)').matches) el.focus();
  }, [draft]);

  const submit = (text: string) => {
    const clean = text.trim();
    if (!clean || blocked) return;
    onSend(speaking ? `Digo: "${clean}"` : clean);
    onDraft('');
    setSpeaking(false);
  };

  const status = props.disabled
    ? props.disabledReason
    : gmTyping
      ? undefined
      : !myTurn
        ? `Vez de ${turn?.name}. Você age em seguida.`
        : group && acted
          ? `Sua ação está registrada. Falta ${waitingNames.join(', ')}.`
          : undefined;

  return (
    <div className="space-y-3 p-3 sm:p-4">
      {combat?.active && (
        <div className="flex items-center gap-3">
          <p className="flex shrink-0 items-center gap-2 text-sm font-semibold text-ember"><Swords className="size-4" /> Rodada {combat.round}</p>
          <ol className="rail !gap-1.5 !pb-0" aria-label="Ordem dos turnos">
            {combat.initiativeOrder.map((e, i) => (
              <li
                key={e.tokenId}
                aria-current={i === combat.currentTurnIndex ? 'true' : undefined}
                className="rounded-full bg-raised px-3 py-1 text-sm text-slate-300 aria-[current=true]:bg-lamp aria-[current=true]:font-semibold aria-[current=true]:text-night"
              >
                {e.name}
              </li>
            ))}
          </ol>
        </div>
      )}

      {status && (
        <div role="status" className="flex flex-wrap items-center gap-3 text-sm text-slate-300">
          <Hourglass className="size-4 shrink-0 text-lamp" aria-hidden="true" />
          <span className="flex-1">{status}</span>
          {group && acted && <button type="button" onClick={props.onResolveRound} className="btn btn-quiet">Continuar sem esperar</button>}
        </div>
      )}

      {!blocked && !draft && (enemies.length > 0 || suggestions.length > 0) && (
        <div className="rail !gap-2 !pb-0 sm:flex-wrap" aria-label="Ações sugeridas">
          {enemies.map((e) => (
            <button
              key={e.id}
              type="button"
              onClick={() => submit(`Ataco ${e.name}${props.weapon ? ` com ${props.weapon}` : ''}`)}
              className="flex min-h-11 items-center gap-2 rounded-lg border border-ember/50 px-3.5 text-sm font-semibold text-slate-100 hover:bg-ember/10"
            >
              <Swords className="size-4 text-ember" /> Atacar {e.name}
              {e.status && <span className="font-normal text-slate-400">{ENEMY_STATUS[e.status]}</span>}
            </button>
          ))}
          {suggestions.slice(0, 3).map((s) => (
            <button key={s} type="button" onClick={() => submit(s)} className="min-h-11 max-w-[17rem] rounded-lg border border-line bg-panel px-3.5 py-2 text-left text-sm text-slate-200 hover:border-lamp sm:max-w-none">{s}</button>
          ))}
        </div>
      )}

      {diceOpen && onFreeRoll && (
        <div className="rounded-xl bg-raised p-3">
          <div className="flex items-center justify-between">
            <p className="text-sm text-slate-300">Rolagem livre, sem gastar sua ação</p>
            <button type="button" onClick={() => setDiceOpen(false)} aria-label="Fechar dados" className="grid size-9 place-items-center rounded-lg text-slate-400 hover:text-white"><X className="size-4" /></button>
          </div>
          <div className="mt-1 flex flex-wrap gap-2">
            {DICE.map((die) => (
              <button key={die} type="button" onClick={() => { setDiceOpen(false); onFreeRoll({ die, reason: `Rolagem livre (${die})` }); }} className="btn btn-quiet min-w-14 px-3 font-display text-lg">{die}</button>
            ))}
            {combat?.active && DEFENSES.map(([label, attribute, reason]) => (
              <button key={label} type="button" onClick={() => { setDiceOpen(false); onFreeRoll({ die: 'd20', attribute, reason }); }} className="btn btn-quiet">{label}</button>
            ))}
          </div>
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit(draft);
        }}
        className="flex items-end gap-2"
      >
        <div className={`flex min-w-0 flex-1 items-end rounded-xl border bg-night ${speaking ? 'border-sky-400' : 'border-line focus-within:border-lamp'}`}>
          <button
            type="button"
            aria-pressed={speaking}
            onClick={() => {
              setSpeaking((v) => !v);
              input.current?.focus();
            }}
            title={speaking ? 'Voltar a descrever ações' : 'Falar como o personagem'}
            className="grid size-12 shrink-0 place-items-center text-slate-400 hover:text-slate-100 aria-pressed:text-sky-300"
          >
            <MessageCircle className="size-5" /><span className="sr-only">Falar como o personagem</span>
          </button>
          <textarea
            ref={input}
            rows={1}
            value={draft}
            disabled={blocked}
            maxLength={1500}
            aria-label={speaking ? 'O que você diz' : 'O que você faz'}
            onChange={(e) => onDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit(draft);
              }
            }}
            placeholder={gmTyping ? 'O Mestre está escrevendo' : speaking ? 'O que você diz?' : 'O que você faz?'}
            className="max-h-40 min-w-0 flex-1 resize-none bg-transparent py-3 pr-2 text-base placeholder:text-slate-500 focus:outline-none disabled:opacity-60"
          />
        </div>
        {draft.trim() ? (
          <button type="submit" disabled={blocked} aria-label="Enviar" className="btn btn-primary size-12 shrink-0 px-0"><SendHorizontal className="size-5" /></button>
        ) : (
          <>
            <VoiceMicButton disabled={blocked} onTranscript={(t) => onDraft(draft ? `${draft} ${t}` : t)} className="!size-12 grid place-items-center" />
            {onFreeRoll && (
              <button type="button" aria-expanded={diceOpen} onClick={() => setDiceOpen((v) => !v)} aria-label="Rolagem livre" title="Rolagem livre" className="btn btn-quiet size-12 shrink-0 px-0"><Dices className="size-5" /></button>
            )}
          </>
        )}
        {!blocked && (combat?.active || group) && !draft && (
          <button type="button" onClick={props.onPassTurn} aria-label={combat?.active ? 'Passar o turno' : 'Só observar nesta rodada'} title={combat?.active ? 'Passar o turno' : 'Só observar nesta rodada'} className="btn btn-quiet size-12 shrink-0 px-0"><SkipForward className="size-5" /></button>
        )}
      </form>
    </div>
  );
};
