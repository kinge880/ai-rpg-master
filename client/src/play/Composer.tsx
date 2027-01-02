import React, { useEffect, useRef, useState } from 'react';
import type { Character, CombatState, DieType, ExplorationRoundState, Player, TacticalMapView } from '@rpg/shared';
import { heroDecidedFor, notYours } from '@rpg/shared';
import { Dices, EyeOff, Hourglass, SendHorizontal, SkipForward, Swords, X } from 'lucide-react';
import { VoiceMicButton } from '../components/VoiceMicButton';
import { ActionCards } from './ActionCards';

const DICE: DieType[] = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20'];

type Mode = 'fazer' | 'falar' | 'contar' | 'grupo' | 'perguntar';
const MODES: Array<{ id: Mode; label: string; prompt: string }> = [
  { id: 'fazer', label: 'Fazer', prompt: 'O que você faz?' },
  { id: 'falar', label: 'Falar', prompt: 'O que você diz?' },
  { id: 'contar', label: 'Contar', prompt: 'Escreva um trecho: o que acontece agora?' },
  { id: 'grupo', label: 'Grupo', prompt: 'Combine sem gastar a vez' },
  { id: 'perguntar', label: 'Perguntar', prompt: 'Tire uma dúvida com o Mestre' },
];

interface ComposerProps {
  draft: string;
  onDraft: (text: string) => void;
  /** Em segredo, só o Mestre e quem escreveu ficam sabendo. */
  onSend: (text: string, secret?: boolean) => void;
  onFreeRoll?: (roll: { die: DieType; reason: string }) => void;
  onAsk: (text: string) => Promise<{ answer?: string; error?: string }>;
  /** Modo história: quem joga também escreve a história. */
  canTell?: boolean;
  heroes: Array<{ name: string; playerId?: string }>;
  /** Só existe com mais gente na mesa. */
  onTalk?: (text: string) => void;
  /** Colegas que ainda vão rolar um dado desta cena. */
  awaitedDice: string[];
  gmTyping: boolean;
  disabled: boolean;
  disabledReason?: string;
  myPlayerId: string;
  me?: Character;
  onMove: (x: number, y: number) => void;
  combat?: CombatState;
  tacticalMap?: TacticalMapView;
  round?: ExplorationRoundState;
  players: Player[];
  onPassTurn: () => void;
  onDefend: () => void;
  onResolveRound: () => void;
}

export const Composer: React.FC<ComposerProps> = (props) => {
  const { draft, onDraft, onSend, onFreeRoll, onAsk, onTalk, awaitedDice, gmTyping, combat, tacticalMap, round, players, myPlayerId } = props;
  const [mode, setMode] = useState<Mode>('fazer');
  const [asked, setAsked] = useState<{ question: string; answer?: string; error?: string }>();
  const [refused, setRefused] = useState<string>();
  const [diceOpen, setDiceOpen] = useState(false);
  const [secret, setSecret] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);

  const turn = combat?.active ? combat.initiativeOrder[combat.currentTurnIndex] : undefined;
  const myTurn = !turn || (turn.kind === 'player' && (!turn.playerId || turn.playerId === myPlayerId));
  const acted = Boolean(round?.actedPlayerIds.includes(myPlayerId));
  const group = !combat?.active && round && round.totalOnlinePlayers > 1 ? round : undefined;
  const waitingNames = group
    ? players.filter((p) => p.online && !group.actedPlayerIds.includes(p.id)).map((p) => p.name)
    : [];
  const blocked = props.disabled || gmTyping || awaitedDice.length > 0 || !myTurn || (Boolean(group) && acted);
  const asking = Boolean(asked && !asked.answer && !asked.error);
  // Perguntar e combinar não gastam a vez, então valem enquanto se espera os outros.
  const lockedIn = (m: Mode) => (m === 'perguntar' ? props.disabled || asking : m === 'grupo' ? props.disabled : blocked);
  const locked = lockedIn(mode);
  // Só há de quem esconder com mais gente na mesa.
  const hiding = secret && Boolean(onTalk) && (mode === 'fazer' || mode === 'falar');
  const prompt = hiding ? 'Só o Mestre vai saber' : MODES.find((m) => m.id === mode)?.prompt;

  // A caixa cresce com o texto, inclusive quando ele vem da ficha ou do mapa.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
    if (draft && document.activeElement !== el && window.matchMedia('(pointer: fine)').matches) el.focus();
  }, [draft]);

  const submit = async (text: string, as: Mode = mode) => {
    const clean = text.trim();
    if (!clean || lockedIn(as)) return;
    const other = as === 'contar' ? heroDecidedFor(clean, props.heroes, myPlayerId) : undefined;
    // O texto fica na caixa, para a pessoa só trocar o trecho.
    setRefused(other && notYours(other));
    if (other) return;
    setDiceOpen(false);
    onDraft('');
    if (as === 'perguntar') {
      setAsked({ question: clean });
      const reply = await onAsk(clean);
      setAsked({ question: clean, ...reply });
      return;
    }
    if (as === 'grupo') {
      onTalk?.(clean);
      return;
    }
    onSend(as === 'falar' ? `Digo: "${clean}"` : as === 'contar' ? `Conto: ${clean}` : clean, hiding);
    setSecret(false);
    setMode('fazer');
  };

  const status = refused && mode === 'contar' && !props.disabled && !gmTyping ? refused : props.disabled
    ? props.disabledReason
    : gmTyping
      ? undefined
      : awaitedDice.length > 0
        ? `A cena espera o dado de ${awaitedDice.join(', ')}.`
        : !myTurn
        ? `Vez de ${turn?.name}. Você age em seguida.`
        : group && acted
          ? `Sua ação está registrada. Falta ${waitingNames.join(', ')}.`
          : undefined;

  return (
    <div
      // Tocar em um botão não pode fechar o teclado: a barra de baixo voltaria e o botão sairia de baixo do dedo.
      onMouseDown={(e) => !(e.target instanceof HTMLTextAreaElement) && e.preventDefault()}
      className="space-y-3 p-3 sm:p-4 flat:flex flat:flex-wrap flat:items-center flat:gap-2 flat:space-y-0 flat:py-2"
    >
      {combat?.active && (
        <div className="flex items-center gap-3 flat:w-full">
          <p className="flex shrink-0 items-center gap-2 text-sm font-semibold text-ember"><Swords className="size-4" /> Rodada {combat.round}</p>
          <ol className="rail !gap-1.5 !pb-0" aria-label="Ordem dos turnos">
            {combat.initiativeOrder.map((e, i) => (
              <li
                key={e.tokenId}
                // Quem está na vez fica sempre visível, mesmo com a fila maior que a tela.
                ref={(li) => {
                  const rail = li?.parentElement;
                  if (rail && i === combat.currentTurnIndex) rail.scrollLeft += li.getBoundingClientRect().left - rail.getBoundingClientRect().left;
                }}
                aria-current={i === combat.currentTurnIndex ? 'true' : undefined}
                className="rounded-full bg-raised px-3 py-1 text-sm text-slate-300 aria-[current=true]:bg-lamp aria-[current=true]:font-semibold aria-[current=true]:text-night"
              >
                {e.name}
              </li>
            ))}
          </ol>
          {!blocked && <button type="button" onClick={props.onPassTurn} className="btn btn-ghost -my-1 ml-auto shrink-0 px-2"><SkipForward className="size-4" /> Passar</button>}
        </div>
      )}

      {group && !blocked && (
        <div className="flex items-center justify-between gap-3 text-sm text-slate-300 flat:w-full">
          <span>{group.actedPlayerIds.length === 0 ? 'Todos agem, em qualquer ordem.' : `${group.actedPlayerIds.length} de ${group.totalOnlinePlayers} já agiram. Falta você.`}</span>
          <button type="button" onClick={props.onPassTurn} className="btn btn-ghost -my-1 shrink-0 px-2"><SkipForward className="size-4" /> Só observar</button>
        </div>
      )}

      {status && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-slate-300 flat:w-full">
          <Hourglass className="size-4 shrink-0 text-lamp" aria-hidden="true" />
          <span className="min-w-48 flex-1">{status}</span>
          {((awaitedDice.length > 0 && !combat?.active) || (group && acted)) && <button type="button" onClick={props.onResolveRound} className="btn btn-quiet">Continuar sem esperar</button>}
        </div>
      )}

      {!blocked && !draft && !diceOpen && !asked && mode === 'fazer' && props.me && combat?.active && tacticalMap && (
        <ActionCards me={props.me} combat={combat} map={tacticalMap} onAct={(text) => void submit(text, 'fazer')} onMove={props.onMove} onDefend={props.onDefend} />
      )}

      {diceOpen && onFreeRoll && (
        <div className="rounded-xl bg-raised p-3 flat:w-full">
          <div className="flex items-center justify-between">
            <p className="text-sm text-slate-300">Rolagem livre, sem gastar sua ação</p>
            <button type="button" onClick={() => setDiceOpen(false)} aria-label="Fechar dados" className="-mt-2 -mr-2 grid size-11 place-items-center rounded-lg text-slate-400 hover:text-white"><X className="size-4" /></button>
          </div>
          <div className="grid grid-cols-6 gap-1.5">
            {DICE.map((die) => (
              <button key={die} type="button" onClick={() => { setDiceOpen(false); onFreeRoll({ die, reason: `Rolagem livre (${die})` }); }} className="btn btn-quiet px-0 font-display text-lg">{die}</button>
            ))}
          </div>
        </div>
      )}

      {asked && (
        <div role="status" className="max-h-52 overflow-y-auto rounded-xl bg-raised p-3.5 flat:w-full short:max-h-28">
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm text-slate-400">{asked.question}</p>
            {!asking && <button type="button" onClick={() => setAsked(undefined)} aria-label="Fechar resposta" className="-mt-2 -mr-2 grid size-11 shrink-0 place-items-center rounded-lg text-slate-400 hover:text-white"><X className="size-4" /></button>}
          </div>
          <p className={`mt-1 ${asked.error ? 'text-ember' : ''}`}>{asked.answer ?? asked.error ?? 'O Mestre está pensando…'}</p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1">
        <div role="group" aria-label="Tipo de mensagem" className="flex flex-wrap gap-1 sm:gap-1.5">
          {MODES.filter((m) => (m.id !== 'grupo' || onTalk) && (m.id !== 'contar' || props.canTell)).map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={mode === m.id}
              onClick={() => {
                setMode(m.id);
                input.current?.focus();
              }}
              className="chip !px-[clamp(0.5rem,3.1vw,0.875rem)]"
            >
              {m.label}
            </button>
          ))}
        </div>
        <span className="ml-auto flex">
          {onTalk && (mode === 'fazer' || mode === 'falar') && !props.disabled && (
            <button type="button" aria-pressed={secret} onClick={() => setSecret((v) => !v)} aria-label="Agir em segredo" title="Agir em segredo" className="btn btn-ghost w-10 px-0 sm:w-11 aria-pressed:!bg-lamp aria-pressed:!text-night"><EyeOff className="size-5" /></button>
          )}
          {onFreeRoll && !props.disabled && (
            <button type="button" aria-expanded={diceOpen} onClick={() => setDiceOpen((v) => !v)} aria-label="Rolagem livre" title="Rolagem livre" className="btn btn-ghost w-10 px-0 sm:w-11"><Dices className="size-5" /></button>
          )}
        </span>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(draft);
        }}
        className="flex items-end gap-2 flat:min-w-64 flat:flex-1"
      >
        <textarea
          ref={input}
          rows={1}
          value={draft}
          disabled={locked}
          maxLength={mode === 'perguntar' || mode === 'grupo' ? 500 : 1500}
          enterKeyHint="send"
          aria-label={prompt}
          onChange={(e) => onDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit(draft);
            }
          }}
          placeholder={gmTyping && mode !== 'perguntar' && mode !== 'grupo' ? 'O Mestre está escrevendo' : prompt}
          className="max-h-40 min-h-12 min-w-0 flex-1 resize-none rounded-xl border border-line bg-night px-3.5 py-3 text-base placeholder:text-slate-500 focus:border-lamp focus:outline-none disabled:opacity-60"
        />
        {draft.trim() ? (
          <button type="submit" disabled={locked} aria-label="Enviar" className="btn btn-primary size-12 shrink-0 px-0"><SendHorizontal className="size-5" /></button>
        ) : (
          <VoiceMicButton disabled={locked} onTranscript={(t) => onDraft(draft ? `${draft} ${t}` : t)} className="!size-12 grid place-items-center" />
        )}
      </form>
    </div>
  );
};
