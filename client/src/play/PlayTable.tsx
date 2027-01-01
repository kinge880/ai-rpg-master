import React, { useEffect, useState } from 'react';
import type { AttributeKey, CampaignPublicState, CoverScene, DiceRollResult, DieType, GameEvent } from '@rpg/shared';
import { ArrowLeft, BookOpen, Flag, Map as MapIcon, Minus, Plus, ScrollText, Settings2, UserRound, WifiOff, X } from 'lucide-react';
import { CharacterSheet } from '../components/CharacterSheet';
import { TacticalMap } from '../components/TacticalMap';
import { WorldMap } from '../components/WorldMap';
import { AudioControl, AudioInvite } from '../components/AudioControl';
import { useSyncedScene } from '../hooks/useSyncedScene';
import { useVoiceNarrator } from '../hooks/useVoiceNarrator';
import { storage } from '../lib/api';
import { Chronicle } from './Chronicle';
import { Codex } from './Codex';
import { Composer } from './Composer';
import { GmNotes } from './GmNotes';
import { Quests } from './Quests';
import { useReading } from './ReadingSettings';
import { RollStage } from './RollStage';
import { ThemeVote } from './ThemeVote';

export interface PlayActions {
  sendAction: (text: string) => void;
  tableTalk: (text: string) => void;
  rollDice: (roll: { requestId?: string; die?: DieType; attribute?: AttributeKey; reason?: string }) => void;
  setStance: (stance: 'normal' | 'defensive' | 'total_defense') => void;
  moveToken: (x: number, y: number) => void;
  passTurn: () => void;
  resolveRound: () => void;
  startThemeVote: () => void;
  voteTheme: (approve: boolean) => void;
  submitNewTheme: (payload: { mode: 'develop' | 'surprise'; baseIdea?: string }) => void;
  saveNote: (text: string) => void;
  deleteNote: (id: string) => void;
  equipItem: (itemId: string) => void;
  dropItem: (itemId: string) => void;
  raiseAttribute: (attribute: AttributeKey) => void;
  undoTurn: () => void;
  retryTurn: () => void;
  askMaster: (text: string) => Promise<{ answer?: string; error?: string }>;
}

interface PlayTableProps {
  state: CampaignPublicState;
  cover: CoverScene;
  connected: boolean;
  gmTyping: boolean;
  lastRoll: DiceRollResult | null;
  errorMsg: string | null;
  actions: PlayActions;
  onLeave: () => void;
}

type Panel = 'ficha' | 'missoes' | 'mapa' | 'codice' | 'ajustes';
const PANELS: Array<{ id: Panel; label: string; icon: typeof BookOpen }> = [
  { id: 'ficha', label: 'Ficha', icon: UserRound },
  { id: 'missoes', label: 'Missões', icon: Flag },
  { id: 'mapa', label: 'Mapa', icon: MapIcon },
  { id: 'codice', label: 'Códice', icon: BookOpen },
  { id: 'ajustes', label: 'Ajustes', icon: Settings2 },
];

const isWide = () => window.matchMedia('(min-width: 1024px)').matches;

/** Marca com um ponto o painel que mudou desde a última visita. */
function useNews(roomCode: string, open: Panel | null, signs: Partial<Record<Panel, string>>) {
  const key = `rpg_seen_${roomCode}`;
  const [seen, setSeen] = useState<Partial<Record<Panel, string>>>(() => {
    try {
      return JSON.parse(storage.read(key) || 'null') ?? signs;
    } catch {
      return signs;
    }
  });
  const current = open ? signs[open] : undefined;
  useEffect(() => {
    if (!open || current === undefined || seen[open] === current) return;
    const next = { ...seen, [open]: current };
    setSeen(next);
    storage.write(key, JSON.stringify(next));
  }, [open, current]);
  return (panel: Panel) => signs[panel] !== undefined && signs[panel] !== seen[panel];
}

const Vital: React.FC<{ label: string; value: number; max: number; tone: string }> = ({ label, value, max, tone }) => (
  <span className="flex items-center gap-1.5 text-sm tabular-nums">
    <span className="h-1.5 w-7 overflow-hidden rounded-full bg-line sm:w-20"><span className={`block h-full rounded-full ${tone}`} style={{ width: `${Math.max(0, Math.min(100, (value / Math.max(1, max)) * 100))}%` }} /></span>
    <span><span className="sr-only">{label} </span>{value}/{max}</span>
  </span>
);

/**
 * A mesa inteira em uma tela: a história fica sempre à vista. Ficha, mapa e códice abrem por cima
 * no celular e ao lado no computador; escolher algo neles devolve o jogador à história com o texto pronto.
 */
export const PlayTable: React.FC<PlayTableProps> = ({ state: live, cover, connected, gmTyping: writing, lastRoll, errorMsg, actions, onLeave }) => {
  const scene = useSyncedScene(live);
  const state = scene.state ?? live;
  // Enquanto a cena termina de carregar, o Mestre continua "escrevendo".
  const gmTyping = writing || scene.preparing;
  const me = state.myCharacter;
  const inCombat = Boolean(state.combat?.active);
  const withDice = state.campaign.playMode !== 'story';
  const [panel, setPanel] = useState<Panel | null>(() => (isWide() ? 'ficha' : null));
  const [draft, setDraft] = useState('');
  const [shownRoll, setShownRoll] = useState<DiceRollResult | null>(null);
  const reading = useReading();
  const voice = useVoiceNarrator();

  const pending = state.pendingRolls.find((r) => !r.resolved && r.targetPlayerId === state.myPlayerId);
  const awaitedDice = state.pendingRolls
    .filter((r) => !r.resolved && r.targetPlayerId !== state.myPlayerId)
    .map((r) => r.targetCharacterName)
    .filter((name) => state.players.some((p) => p.online && p.id === state.characters.find((c) => c.name === name)?.playerId));
  const latestNarration = [...state.events].reverse().find((e) => e.type === 'narration');
  const weapon = me?.inventory.find((i) => i.type === 'weapon' && i.equipped)?.name;

  useEffect(() => {
    if (lastRoll?.playerId === state.myPlayerId) setShownRoll(lastRoll);
  }, [lastRoll]);

  // O resultado fica o bastante para ser lido e sai sozinho quando o Mestre responde.
  const answered = [...state.events].reverse().find((e) => e.type === 'narration' || e.type === 'whisper' || e.type === 'roll_result')?.type !== 'roll_result';
  useEffect(() => {
    if (!shownRoll || (shownRoll.requestId && !answered)) return;
    const clear = setTimeout(() => setShownRoll(null), 3500);
    return () => clearTimeout(clear);
  }, [shownRoll, answered]);

  // Um teste pedido fecha o que estiver aberto por cima da história no celular.
  useEffect(() => {
    if (pending && !isWide()) setPanel(null);
  }, [pending?.id]);

  useEffect(() => {
    const close = (e: KeyboardEvent) => e.key === 'Escape' && setPanel(null);
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, []);

  const compose = (text: string) => {
    setDraft(text);
    if (!isWide()) setPanel(null);
  };

  const quests = state.quests ?? [];
  const hasNews = useNews(state.campaign.roomCode, panel, {
    missoes: quests.map((q) => q.id.slice(0, 4) + q.status).join(),
    codice: String(state.publicNpcs.length),
  });
  const marked = (id: Panel) => hasNews(id) || (id === 'mapa' && inCombat) || (id === 'ficha' && Boolean(me?.attributePoints));

  const canRevert = Boolean(state.canRevert) && connected && !gmTyping && state.players.length === 1;
  const undo = () => {
    const last = [...state.events].reverse().find((e) => e.type === 'player_action');
    if (last && !draft) setDraft(last.content);
    actions.undoTurn();
  };
  const levelAction = (ev: GameEvent) =>
    ev.metadata?.card === 'level_up' && ev.actorName === me?.name && me?.attributePoints ? (
      <button type="button" onClick={() => setPanel('ficha')} className="btn btn-primary mt-3">Distribuir pontos</button>
    ) : undefined;
  const choices = state.showSuggestedActions === false || inCombat || pending || awaitedDice.length > 0 || shownRoll || !connected || state.campaign.phase !== 'active' || state.explorationRound?.actedPlayerIds.includes(state.myPlayerId)
    ? []
    : (state.campaign.suggestedActions ?? []).slice(0, 3);

  const party = state.characters.filter((c) => c.playerId !== state.myPlayerId);
  const waitingStart = state.campaign.phase !== 'active';

  return (
    <div className={`group/mesa grid h-dvh grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] lg:grid-rows-[auto_minmax(0,1fr)] ${panel ? 'lg:grid-cols-[minmax(0,1fr)_25rem]' : ''}`}>
      <header className="col-span-full flex h-16 items-center gap-2 border-b border-line bg-night px-2 sm:px-4">
        <button type="button" onClick={onLeave} aria-label="Sair da mesa" className="grid size-11 shrink-0 place-items-center rounded-lg text-slate-400 hover:text-white"><ArrowLeft className="size-5" /></button>
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-lg leading-tight font-semibold sm:text-xl">{state.campaign.title}</p>
          {me && (
            <button type="button" onClick={() => setPanel('ficha')} className="flex items-center gap-3 text-slate-300 sm:gap-4">
              <span className="hidden text-sm sm:inline">{me.name}</span>
              <Vital label="Vida" value={me.hpCurrent} max={me.hpMax} tone="bg-ember" />
              <Vital label="Energia" value={me.peCurrent} max={me.peMax} tone="bg-sky-400" />
            </button>
          )}
        </div>
        {!connected && <span role="status" className="flex items-center gap-2 text-sm text-ember"><WifiOff className="size-4" /><span className="hidden sm:inline">Reconectando</span></span>}
        <AudioControl
          className="flex min-h-12 min-w-11 shrink-0 flex-col items-center justify-center rounded-lg px-1.5 text-xs text-slate-400 hover:text-white aria-pressed:text-lamp lg:px-3"
          labelClassName="mt-0.5 max-lg:sr-only"
        />
        <button type="button" aria-label="Ajustes" aria-pressed={panel === 'ajustes'} onClick={() => setPanel((p) => (p === 'ajustes' ? null : 'ajustes'))} className="grid size-11 shrink-0 place-items-center rounded-lg text-slate-400 hover:text-white aria-pressed:text-lamp lg:hidden"><Settings2 className="size-5" /></button>
        <nav aria-label="Painéis" className="hidden lg:flex">
          {PANELS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={panel === id}
              onClick={() => setPanel((p) => (p === id ? null : id))}
              className="relative flex min-h-12 flex-col items-center justify-center rounded-lg px-3 text-xs text-slate-400 hover:text-white aria-pressed:text-lamp"
            >
              <Icon className="size-5" /><span className="mt-0.5">{label}</span>
              {marked(id) && <span className="absolute top-1 right-1.5 size-2 rounded-full bg-ember" />}
            </button>
          ))}
        </nav>
      </header>

      <section
        aria-label="História"
        className="reading flex min-h-0 min-w-0 flex-col"
        data-page={reading.page}
        style={{ '--story-size': reading.fontSize } as React.CSSProperties}
      >
        <Chronicle
          events={state.events}
          sceneTitle={state.campaign.currentScene}
          sceneImageUrl={state.campaign.sceneImageUrl}
          cover={cover}
          gmTyping={gmTyping}
          speakingId={voice.speakingId}
          paused={voice.status === 'paused'}
          onUndo={canRevert ? undo : undefined}
          onRetry={canRevert ? actions.retryTurn : undefined}
          levelAction={levelAction}
          onListen={(ev) => {
            if (voice.speakingId !== ev.id) voice.speak(ev, { campaignId: state.campaign.id });
            else if (voice.status === 'paused') voice.resume();
            else if (voice.status === 'playing') voice.pause();
            else voice.stop();
          }}
        >
          {choices.length > 0 && (
            <div role="group" aria-label="Ações sugeridas" className="space-y-2">
              {choices.map((c) => (
                <button key={c} type="button" onClick={() => actions.sendAction(c)} className="block min-h-12 w-full rounded-xl border px-4 py-3 text-left text-base hover:underline" style={{ borderColor: 'var(--story-rule)', background: 'var(--story-card)' }}>{c}</button>
              ))}
            </div>
          )}
        </Chronicle>
        <div className="border-t border-line bg-panel text-slate-100">
          <div className="mx-auto max-w-[46rem]">
            {errorMsg && <p role="alert" className="mx-4 mt-3 rounded-lg bg-ember/15 px-3 py-2 text-sm">{errorMsg}</p>}
            <AudioInvite narration={latestNarration} campaignId={state.campaign.id} />
            {state.activeAIProvider === 'mock' && <p className="px-4 pt-3 text-sm text-slate-400">Modo de teste: sem IA configurada, o Mestre repete respostas prontas.</p>}
            <ThemeVote state={state} onVote={actions.voteTheme} onSubmit={actions.submitNewTheme} />
            {shownRoll || (withDice && pending) ? (
              <RollStage
                key={shownRoll ? 'resultado' : pending?.id}
                request={shownRoll ? undefined : pending}
                result={shownRoll}
                character={me}
                connected={connected}
                onRoll={(requestId) => {
                  setShownRoll(null);
                  actions.rollDice({ requestId });
                }}
                onDone={() => setShownRoll(null)}
              />
            ) : (
              <Composer
                draft={draft}
                onDraft={setDraft}
                onSend={actions.sendAction}
                onFreeRoll={withDice ? actions.rollDice : undefined}
                onAsk={actions.askMaster}
                onTalk={state.players.length > 1 ? actions.tableTalk : undefined}
                awaitedDice={awaitedDice}
                gmTyping={gmTyping}
                disabled={!connected || state.campaign.phase === 'paused' || waitingStart}
                disabledReason={
                  !connected
                    ? 'Sem conexão. Tentando voltar.'
                    : state.campaign.phase === 'paused'
                      ? 'O anfitrião pausou a mesa.'
                      : `Tudo pronto. A história começa quando o anfitrião der a largada (${state.players.filter((p) => p.ready).length} de ${state.players.length} prontos).`
                }
                myPlayerId={state.myPlayerId}
                weapon={weapon}
                combat={state.combat}
                tacticalMap={state.tacticalMap}
                round={state.explorationRound}
                players={state.players}
                onPassTurn={actions.passTurn}
                onResolveRound={actions.resolveRound}
              />
            )}
          </div>
        </div>
      </section>

      {panel && (
        <aside
          aria-label={PANELS.find((p) => p.id === panel)?.label}
          className="flex min-h-0 flex-col border-line bg-night max-lg:fixed max-lg:inset-x-0 max-lg:top-16 max-lg:bottom-[calc(3.5rem+env(safe-area-inset-bottom))] max-lg:z-40 lg:border-l"
        >
          <div className="flex items-center justify-between px-5 pt-4 pb-2">
            <h2 className="text-2xl">{PANELS.find((p) => p.id === panel)?.label}</h2>
            <button type="button" onClick={() => setPanel(null)} className="btn btn-ghost -mr-3"><X className="size-5" /><span className="sr-only">Voltar à história</span></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-8">
            {panel === 'ficha' && me && (
              <div className="space-y-6">
                <CharacterSheet
                  character={me}
                  onChangeStance={withDice && inCombat ? actions.setStance : undefined}
                  onUse={(name) => compose(`Uso ${name}`)}
                  onEquip={actions.equipItem}
                  onDrop={actions.dropItem}
                  onRaise={actions.raiseAttribute}
                />
                {party.length > 0 && (
                  <section>
                    <h3 className="text-xl">Seu grupo</h3>
                    <ul className="mt-2 divide-y divide-line">
                      {party.map((c) => (
                        <li key={c.id} className="flex items-center justify-between gap-3 py-3">
                          <span><span className="block font-semibold">{c.name}</span><span className="text-sm text-slate-400">{c.archetype}</span></span>
                          <Vital label="Vida" value={c.hpCurrent} max={c.hpMax} tone="bg-ember" />
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            )}
            {panel === 'missoes' && <Quests quests={quests} onAct={compose} />}
            {panel === 'mapa' && (
              <div className="space-y-6">
                {inCombat && <TacticalMap tacticalMap={state.tacticalMap} combat={state.combat} myPlayerId={state.myPlayerId} onMoveToken={actions.moveToken} />}
                <WorldMap worldMap={state.worldMap} onTravel={inCombat ? undefined : (place) => compose(`Vou para ${place}`)} />
              </div>
            )}
            {panel === 'codice' && <Codex state={state} onAct={compose} />}
            {panel === 'ajustes' && (
              <div className="space-y-8">
                <GmNotes notes={state.gmNotes ?? []} onSave={actions.saveNote} onDelete={actions.deleteNote} />
                <section>
                  <h3 className="text-xl">Leitura</h3>
                  <div className="mt-3 flex items-center justify-between">
                    <span>Tamanho do texto</span>
                    <span className="flex gap-2">
                      <button type="button" aria-label="Diminuir texto" disabled={!reading.canShrink} onClick={() => reading.setSize(reading.size - 1)} className="btn btn-quiet size-11 px-0"><Minus className="size-4" /></button>
                      <button type="button" aria-label="Aumentar texto" disabled={!reading.canGrow} onClick={() => reading.setSize(reading.size + 1)} className="btn btn-quiet size-11 px-0"><Plus className="size-4" /></button>
                    </span>
                  </div>
                  <div className="mt-3 flex items-center justify-between">
                    <span>Fundo</span>
                    <span className="flex gap-2">
                      {(['noite', 'papel'] as const).map((p) => <button key={p} type="button" aria-pressed={reading.page === p} onClick={() => reading.setPage(p)} className="chip capitalize">{p}</button>)}
                    </span>
                  </div>
                </section>
                <section>
                  <h3 className="text-xl">Voz do Mestre</h3>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={voice.enabled}
                    onClick={() => voice.setEnabled(!voice.enabled)}
                    className="btn btn-quiet mt-3 w-full justify-between"
                  >
                    Ler cada cena em voz alta
                    <span className="text-lamp">{voice.enabled ? 'Ligado' : 'Desligado'}</span>
                  </button>
                  <p className="mt-1.5 text-sm text-slate-400">O mesmo botão de som do topo. Vale para todas as suas mesas neste aparelho.</p>
                  <label className="mt-4 flex items-center justify-between gap-4">Volume
                    <input type="range" min={0} max={1} step={0.05} value={voice.volume} onChange={(e) => voice.setVolume(Number(e.target.value))} className="w-40 accent-lamp" />
                  </label>
                </section>
                <section>
                  <h3 className="text-xl">Mesa</h3>
                  <p className="mt-2 text-sm text-slate-300">Sala {state.campaign.roomCode}, {withDice ? 'modo RPG' : 'modo história'}.</p>
                  {!state.themeVote && <button type="button" onClick={actions.startThemeVote} className="btn btn-quiet mt-3 w-full">Propor outra história ao grupo</button>}
                </section>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* No celular, tudo fica ao alcance do polegar e some enquanto se digita. */}
      <nav aria-label="Painéis" className="grid grid-cols-5 border-t border-line bg-night pb-[env(safe-area-inset-bottom)] group-has-[textarea:focus]/mesa:hidden lg:hidden">
        <button type="button" aria-pressed={!panel} onClick={() => setPanel(null)} className="tab-item"><ScrollText className="size-5" /> História</button>
        {PANELS.filter((p) => p.id !== 'ajustes').map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" aria-pressed={panel === id} onClick={() => setPanel(id)} className="tab-item relative">
            <Icon className="size-5" /> {label}
            {marked(id) && <span className="absolute top-1.5 left-1/2 ml-2.5 size-2 rounded-full bg-ember"><span className="sr-only">Novidade</span></span>}
          </button>
        ))}
      </nav>
    </div>
  );
};
