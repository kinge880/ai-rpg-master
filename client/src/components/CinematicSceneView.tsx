import React, { useEffect, useState } from 'react';
import type {
  Character,
  CombatState,
  DiceRollRequest,
  DiceRollResult,
  ExplorationRoundState,
  GameEvent,
  Player,
} from '@rpg/shared';
import {
  BookOpen,
  Compass,
  Dices,
  EyeOff,
  History,
  Lightbulb,
  Pause,
  Play,
  Send,
  Shield,
  SkipForward,
  Sparkles,
  Square,
  Swords,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { NarrativeFeed } from './NarrativeFeed';
import { VoiceMicButton } from './VoiceMicButton';
import { useVoiceNarrator } from '../hooks/useVoiceNarrator';

interface CinematicSceneViewProps {
  sceneTitle: string;
  sceneImageUrl?: string;
  events: GameEvent[];
  suggestedActions?: string[];
  pendingRolls: DiceRollRequest[];
  combat?: CombatState;
  explorationRound?: ExplorationRoundState;
  players?: Player[];
  myPlayerId?: string;
  myCharacter?: Character;
  tableSuggestionsEnabled?: boolean;
  socketError?: string | null;
  gmTyping?: boolean;
  disabled?: boolean;
  onNavigateTab: (tab: 'sheet' | 'map' | 'dice' | 'journal') => void;
  onSendAction: (text: string) => void;
  onPassTurn?: () => void;
  onResolveRound?: () => void;
  onQuickRoll: (req?: DiceRollRequest) => void;
}

const DEFAULT_HERO_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 768 512">
    <defs>
      <radialGradient id="g" cx="50%" cy="35%" r="70%">
        <stop offset="0%" stop-color="#26354d"/>
        <stop offset="60%" stop-color="#121824"/>
        <stop offset="100%" stop-color="#0b0d12"/>
      </radialGradient>
    </defs>
    <rect width="768" height="512" fill="url(#g)"/>
    <path d="M270 430 L270 210 A114 114 0 0 1 498 210 L498 430" fill="none" stroke="#d4a853" stroke-width="18" opacity="0.35"/>
    <circle cx="384" cy="195" r="55" fill="#38bdf8" opacity="0.18"/>
  </svg>`);

export const CinematicSceneView: React.FC<CinematicSceneViewProps> = ({
  sceneTitle,
  sceneImageUrl,
  events,
  suggestedActions = [],
  pendingRolls,
  combat,
  explorationRound,
  players = [],
  myPlayerId,
  myCharacter,
  tableSuggestionsEnabled = true,
  socketError,
  gmTyping,
  disabled,
  onNavigateTab,
  onSendAction,
  onPassTurn,
  onResolveRound,
  onQuickRoll,
}) => {
  const [input, setInput] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState<boolean>(() => {
    try {
      return localStorage.getItem('rpg_show_suggestions') !== 'false';
    } catch {
      return true;
    }
  });
  const [submittedNarrationId, setSubmittedNarrationId] = useState<string | null>(null);
  const [baseImgUrl, setBaseImgUrl] = useState<string>(sceneImageUrl || DEFAULT_HERO_SVG);
  const [incomingImgUrl, setIncomingImgUrl] = useState<string | null>(null);
  const [incomingVisible, setIncomingVisible] = useState(false);

  useEffect(() => {
    const target = sceneImageUrl || DEFAULT_HERO_SVG;
    if (target === baseImgUrl) return;
    setIncomingImgUrl(target);
    setIncomingVisible(false);
  }, [sceneImageUrl, baseImgUrl]);
  const voice = useVoiceNarrator({
    storageKey: 'rpg_player_voice_enabled',
    defaultEnabled: false,
  });

  const latestNarration = [...events].reverse().find((e) => e.type === 'narration');
  const currentNarrationKey = latestNarration?.id || 'initial';
  const latestWhisper = [...events].reverse().find((e) => e.type === 'whisper');
  const latestRoll = [...events].reverse().find((e) => e.type === 'roll_result');
  const recentFeed = events.slice(-6);

  // Turno / Rodada (D20 Simplificado)
  const inCombat = Boolean(combat?.active);
  const currentTurn = inCombat ? combat!.initiativeOrder[combat!.currentTurnIndex] : undefined;
  const isMyCombatTurn = !inCombat || (currentTurn?.kind === 'player' && (!currentTurn.playerId || currentTurn.playerId === myPlayerId));
  const actionBlockedByTurn = Boolean(disabled) || (inCombat && !isMyCombatTurn);
  const hasActedInRound = Boolean(myPlayerId && explorationRound?.actedPlayerIds.includes(myPlayerId));
  const onlinePlayers = players.filter((p) => p.online);

  useEffect(() => {
    voice.autoNarrate(latestNarration);
  }, [latestNarration?.id, voice.autoNarrate]);

  const toggleSuggestions = () => {
    setShowSuggestions((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('rpg_show_suggestions', String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const [rollingRequestId, setRollingRequestId] = useState<string | null>(null);
  const myPendingRolls = pendingRolls.filter(
    (r) => !r.resolved && (!myPlayerId || r.targetPlayerId === myPlayerId)
  );
  const pendingReq = myPendingRolls[0];
  const hasPendingRoll = Boolean(pendingReq);

  useEffect(() => {
    if (!pendingReq || pendingReq.id !== rollingRequestId) {
      setRollingRequestId(null);
    }
  }, [pendingReq?.id, rollingRequestId]);

  const getServerRollBonus = (req?: DiceRollRequest): number | null => {
    if (!req || !myCharacter) return null;
    const attrMod = req.attribute ? myCharacter.attributes[req.attribute] ?? 0 : 0;
    const prof =
      req.skill && myCharacter.proficientSkills.includes(req.skill) ? 2 : 0;
    return attrMod + prof;
  };
  const pendingBonus = getServerRollBonus(pendingReq);

  const dispatchAction = (text: string) => {
    if (!text.trim() || actionBlockedByTurn || hasPendingRoll) return;
    setSubmittedNarrationId(currentNarrationKey);
    onSendAction(text.trim());
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || actionBlockedByTurn || hasPendingRoll) return;
    dispatchAction(input);
    setInput('');
  };

  const triggerPendingRoll = (req?: DiceRollRequest) => {
    if (req) {
      if (rollingRequestId === req.id) return;
      setRollingRequestId(req.id);
    }
    onQuickRoll(req);
  };

  return (
    <div className="flex flex-col min-h-full bg-[#0b0d12]">
      {/* Hero Scene Illustration with Smooth Crossfade + Ken Burns */}
      <div className="relative h-64 w-full shrink-0 overflow-hidden bg-[#10141f]">
        <img
          src={baseImgUrl}
          alt={sceneTitle}
          className="absolute inset-0 w-full h-full object-cover object-center"
        />
        {incomingImgUrl && (
          <img
            key={incomingImgUrl}
            src={incomingImgUrl}
            alt={sceneTitle}
            onLoad={() => {
              setIncomingVisible(true);
              setTimeout(() => {
                setBaseImgUrl(incomingImgUrl);
                setIncomingImgUrl(null);
                setIncomingVisible(false);
              }, 700);
            }}
            onError={() => {
              setIncomingImgUrl(null);
              setIncomingVisible(false);
            }}
            className={`absolute inset-0 w-full h-full object-cover object-center transition-all duration-700 ease-out ${
              incomingVisible ? 'opacity-100 scale-100' : 'opacity-0 scale-105'
            }`}
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[#0b0d12] via-[#0b0d12]/35 to-black/30" />
        {gmTyping && (
          <div className="absolute bottom-8 right-3 z-10 px-2.5 py-1 rounded-full bg-[#0b0d12]/75 backdrop-blur border border-[#d4a853]/35 text-[10px] text-[#f3d48b] flex items-center gap-1.5">
            <Sparkles className="w-3 h-3 animate-spin" /> Tecendo cena...
          </div>
        )}

        {/* Floating Top Pills */}
        <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2 z-10">
          <button
            onClick={() => onNavigateTab('sheet')}
            className="px-3 py-1.5 rounded-full bg-[#0b0d12]/70 backdrop-blur-md border border-[#d4a853]/35 text-xs font-medium text-[#f3efe6] flex items-center gap-1.5 hover:border-[#d4a853] transition"
          >
            <Shield className="w-3.5 h-3.5 text-[#d4a853]" /> Ficha
          </button>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => onNavigateTab('map')}
              className="px-3 py-1.5 rounded-full bg-[#0b0d12]/70 backdrop-blur-md border border-[#d4a853]/35 text-xs font-medium text-[#f3efe6] flex items-center gap-1.5 hover:border-[#d4a853] transition"
            >
              <Compass className="w-3.5 h-3.5 text-[#d4a853]" /> Mapa
            </button>
            <button
              onClick={() => onNavigateTab('journal')}
              className="px-3 py-1.5 rounded-full bg-[#0b0d12]/70 backdrop-blur-md border border-[#d4a853]/35 text-xs font-medium text-[#f3efe6] flex items-center gap-1.5 hover:border-[#d4a853] transition"
            >
              <BookOpen className="w-3.5 h-3.5 text-[#d4a853]" /> Crônicas
            </button>
          </div>
        </div>
      </div>

      {/* Narrative Body */}
      <div className="px-4 -mt-6 relative z-10 space-y-3.5 pb-4 flex-1">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#d4a853] truncate">
            {sceneTitle}
          </div>
          <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
            {(voice.isSpeaking || voice.isPaused || voice.loadingAudio) && (
              <>
                <button
                  type="button"
                  onClick={() => (voice.isPaused ? voice.resume() : voice.pause())}
                  className="px-2 py-1 rounded-full bg-amber-950/60 border border-[#d4a853]/50 text-[10px] font-semibold text-[#f3d48b] flex items-center gap-1"
                  title={voice.isPaused ? 'Continuar narração' : 'Pausar narração'}
                >
                  {voice.isPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                  {voice.isPaused ? 'Continuar' : 'Pausar'}
                </button>
                <button
                  type="button"
                  onClick={voice.stop}
                  className="px-2.5 py-1 rounded-full bg-rose-950/70 border border-rose-500/50 text-[10px] font-semibold text-rose-200 flex items-center gap-1"
                  title="Parar narração em áudio"
                >
                  <Square className="w-2.5 h-2.5 fill-current" /> Parar
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={voice.volume}
                  onChange={(e) => voice.setVolume(Number(e.target.value))}
                  className="w-14 accent-[#d4a853] cursor-pointer"
                  title={`Volume: ${Math.round(voice.volume * 100)}%`}
                />
              </>
            )}
            {!voice.isSpeaking && !voice.isPaused && !voice.loadingAudio && latestNarration && (
              <button
                type="button"
                onClick={() =>
                  voice.speak(latestNarration.content, latestNarration.id, {
                    preloadedAudioUrl:
                      typeof latestNarration.metadata?.audioUrl === 'string'
                        ? latestNarration.metadata.audioUrl
                        : undefined,
                  })
                }
                className="px-2.5 py-1 rounded-full bg-[#131722] border border-slate-700/80 text-[10px] font-semibold text-slate-300 flex items-center gap-1 hover:border-[#d4a853]/50"
                title="Ouvir narração atual"
              >
                <Volume2 className="w-3 h-3 text-[#d4a853]" />
                Ouvir
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                const next = !voice.enabled;
                voice.setEnabled(next);
                if (!next) voice.stop();
              }}
              className={`px-2 py-1 rounded-full border text-[10px] font-semibold flex items-center gap-1 transition ${
                voice.enabled
                  ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                  : 'bg-[#131722] border-slate-700/80 text-slate-400'
              }`}
              title="Ativar/desativar narração automática em voz"
            >
              {voice.enabled ? <Volume2 className="w-3 h-3" /> : <VolumeX className="w-3 h-3" />}
              {voice.enabled ? 'Auto' : 'Mudo'}
            </button>
            {tableSuggestionsEnabled && (
              <button
                type="button"
                onClick={toggleSuggestions}
                className={`px-2 py-1 rounded-full border text-[10px] font-semibold flex items-center gap-1 transition ${
                  showSuggestions
                    ? 'bg-[#1c1810] border-[#d4a853]/40 text-[#f3d48b]'
                    : 'bg-[#131722] border-slate-700/80 text-slate-400'
                }`}
                title="Mostrar ou ocultar opções sugeridas (deixar apenas texto/voz)"
              >
                <Lightbulb className="w-3 h-3" />
                {showSuggestions ? 'Opções' : 'Só Texto'}
              </button>
            )}
            {events.length > 0 && (
              <button
                type="button"
                onClick={() => setShowHistory((v) => !v)}
                className="px-2.5 py-1 rounded-full bg-[#131722] border border-slate-700/80 text-[10px] font-semibold text-slate-300 flex items-center gap-1 hover:border-[#d4a853]/50"
              >
                <History className="w-3 h-3 text-[#d4a853]" />
                {showHistory ? 'Ver Cena' : `Histórico (${events.length})`}
              </button>
            )}
          </div>
        </div>
        {voice.lastError && (
          <div className="text-[11px] text-amber-300/90 bg-amber-950/40 border border-amber-500/30 rounded-lg px-2.5 py-1">
            {voice.lastError}
          </div>
        )}

        {socketError && (
          <div className="text-xs text-rose-200 bg-rose-950/60 border border-rose-500/40 rounded-xl px-3 py-2">
            {socketError}
          </div>
        )}

        {/* Barra de Turno (Combate por Iniciativa) ou Rodada em Grupo (Exploração) */}
        {inCombat && combat ? (
          <div className="rounded-xl bg-[#131722] border border-rose-500/40 p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-bold text-rose-300 flex items-center gap-1.5">
                <Swords className="w-3.5 h-3.5" /> Combate · Rodada {combat.round}
              </span>
              {isMyCombatTurn && onPassTurn && (
                <button
                  type="button"
                  onClick={onPassTurn}
                  className="px-2.5 py-1 rounded-lg bg-[#0b0d12] border border-slate-700 text-[10px] font-semibold text-slate-300 hover:text-white flex items-center gap-1"
                >
                  <SkipForward className="w-3 h-3" /> Passar Turno
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {combat.initiativeOrder.map((entry, idx) => {
                const isCurrent = idx === combat.currentTurnIndex;
                return (
                  <span
                    key={entry.tokenId}
                    className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                      isCurrent
                        ? 'bg-[#d4a853] text-[#0b0d12] border-[#f3d48b]'
                        : entry.kind === 'enemy'
                        ? 'bg-rose-950/40 border-rose-800/50 text-rose-300'
                        : 'bg-[#0b0d12] border-slate-700 text-slate-400'
                    }`}
                  >
                    [{entry.initiative}] {entry.name}
                  </span>
                );
              })}
            </div>
            <div
              className={`text-xs font-semibold rounded-lg px-2.5 py-1.5 ${
                isMyCombatTurn
                  ? 'bg-amber-950/50 border border-[#d4a853]/50 text-[#f3d48b]'
                  : 'bg-[#0b0d12] border border-slate-800 text-slate-400'
              }`}
            >
              {isMyCombatTurn
                ? '⚔️ É a sua vez! Declare 1 Ação Padrão + Movimento.'
                : `⏳ Aguardando turno de ${currentTurn?.name || 'outro participante'}...`}
            </div>
          </div>
        ) : explorationRound && explorationRound.totalOnlinePlayers > 1 ? (
          <div className="rounded-xl bg-[#131722] border border-slate-800 p-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-[#f3d48b]">
                🧭 Rodada {explorationRound.roundNumber} · Ações: {explorationRound.actedPlayerIds.length}/
                {explorationRound.totalOnlinePlayers}
              </span>
              <div className="flex items-center gap-1.5">
                {!hasActedInRound && onPassTurn && (
                  <button
                    type="button"
                    onClick={onPassTurn}
                    className="px-2 py-1 rounded-lg bg-[#0b0d12] border border-slate-700 text-[10px] font-semibold text-slate-300 hover:text-white"
                  >
                    Passar / Observar
                  </button>
                )}
                {explorationRound.actedPlayerIds.length > 0 && onResolveRound && (
                  <button
                    type="button"
                    onClick={onResolveRound}
                    className="px-2 py-1 rounded-lg bg-[#d4a853]/20 border border-[#d4a853]/50 text-[10px] font-semibold text-[#f3d48b]"
                  >
                    Resolver Rodada Agora
                  </button>
                )}
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {onlinePlayers.map((p) => {
                const acted = explorationRound.actedPlayerIds.includes(p.id);
                return (
                  <span
                    key={p.id}
                    className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                      acted
                        ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-300'
                        : 'bg-[#0b0d12] border-slate-800 text-slate-400'
                    }`}
                  >
                    {acted ? '✅' : '⏳'} {p.name}
                  </span>
                );
              })}
            </div>
            {hasActedInRound && (
              <div className="text-[11px] text-emerald-300">
                ✅ Sua ação foi registrada nesta rodada! Aguardando os demais jogadores...
              </div>
            )}
          </div>
        ) : null}

        {showHistory ? (
          <NarrativeFeed events={events} gmTyping={gmTyping} />
        ) : (
          <>
            {/* Main Narration */}
            {latestNarration ? (
          <p className="text-[15px] leading-relaxed text-[#ece6da] whitespace-pre-line">
            {latestNarration.content}
          </p>
        ) : (
          <p className="text-sm text-slate-400 italic">
            O Mestre está preparando a primeira cena. Envie uma mensagem abaixo para começar!
          </p>
        )}

        {/* Private Whisper Card */}
        {latestWhisper && (
          <div className="rounded-xl bg-purple-950/50 border border-purple-400/40 px-3.5 py-2.5 text-xs text-purple-100 flex items-start gap-2">
            <EyeOff className="w-4 h-4 text-purple-300 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold text-purple-300 block text-[10px] uppercase tracking-wider">
                Sussurro Privado
              </span>
              <span className="italic">{latestWhisper.content}</span>
            </div>
          </div>
        )}

        {/* Inline Roll Result Pill */}
        {latestRoll && (
          <div className="inline-flex items-center gap-2 rounded-lg bg-[#211b11] border border-[#d4a853]/45 px-3 py-1.5 text-xs text-[#f3d48b] font-medium">
            <Dices className="w-3.5 h-3.5 text-[#d4a853]" />
            <span>
              {(latestRoll.metadata as unknown as DiceRollResult | undefined)?.total ?? ''} · {latestRoll.content}
            </span>
          </div>
        )}

        {/* Recent Player Actions Mini-Log */}
        {recentFeed.some((e) => e.type === 'player_action') && (
          <div className="space-y-1 pt-1 border-t border-slate-800/70">
            {recentFeed
              .filter((e) => e.type === 'player_action')
              .slice(-2)
              .map((act) => (
                <div key={act.id} className="text-xs text-slate-400">
                  <span className="text-sky-300 font-semibold">{act.actorName}:</span> {act.content}
                </div>
              ))}
          </div>
        )}

        {gmTyping && (
          <div className="flex items-center gap-2 text-xs text-[#d4a853] italic py-1">
            <Sparkles className="w-3.5 h-3.5 animate-spin" /> O Mestre está tecendo a cena...
          </div>
        )}

        {/* Card Prioritário de Rolagem Obrigatória Pendente (inline na própria mesa) */}
        {pendingReq && (
          <div className="rounded-2xl bg-gradient-to-br from-[#2a1f0d] to-[#171209] border-2 border-[#d4a853] p-4 shadow-xl shadow-amber-950/50 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#f3d48b] flex items-center gap-1.5">
                <Dices className="w-4 h-4 text-[#d4a853]" /> Rolagem Obrigatória Pendente
              </span>
              <span className="px-2 py-0.5 rounded-full bg-[#d4a853] text-[#0b0d12] text-[10px] font-extrabold">
                {pendingReq.die.toUpperCase()} · CD {pendingReq.dc}
              </span>
            </div>
            <p className="text-sm font-medium text-white">{pendingReq.reason}</p>
            <div className="flex flex-wrap gap-2 text-[11px] text-amber-200/90">
              {pendingReq.attribute && (
                <span className="px-2 py-0.5 rounded bg-[#0b0d12]/70 border border-[#d4a853]/30">
                  Atributo: {pendingReq.attribute}
                </span>
              )}
              {pendingReq.skill && (
                <span className="px-2 py-0.5 rounded bg-[#0b0d12]/70 border border-[#d4a853]/30">
                  Perícia: {pendingReq.skill}
                </span>
              )}
              {pendingBonus !== null && (
                <span className="px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-500/40 text-emerald-300 font-semibold">
                  Bônus do Servidor: {pendingBonus >= 0 ? `+${pendingBonus}` : pendingBonus}
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={rollingRequestId === pendingReq.id}
              onClick={() => triggerPendingRoll(pendingReq)}
              className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#d4a853] to-[#b8862d] hover:brightness-110 disabled:opacity-60 text-[#0b0d12] font-extrabold text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-amber-900/40"
            >
              <Dices className="w-4 h-4" />
              {rollingRequestId === pendingReq.id
                ? 'Rolando no Servidor...'
                : `Rolar ${pendingReq.die.toUpperCase()} na Mesa`}
            </button>
          </div>
        )}

        {/* 3 Clickable Suggested Actions (ocultas quando há rolagem pendente obrigatória) */}
        {!hasPendingRoll &&
          tableSuggestionsEnabled &&
          showSuggestions &&
          !gmTyping &&
          !actionBlockedByTurn &&
          !hasActedInRound &&
          submittedNarrationId !== currentNarrationKey &&
          suggestedActions.length > 0 && (
          <div className="space-y-2 pt-1">
            {suggestedActions.slice(0, 3).map((act, idx) => (
              <button
                key={`${currentNarrationKey}-${idx}`}
                type="button"
                disabled={actionBlockedByTurn}
                onClick={() => dispatchAction(act)}
                className="w-full text-left rounded-xl bg-[#131722]/90 hover:bg-[#1a2030] border border-slate-700/80 hover:border-[#d4a853]/50 px-3.5 py-2.5 text-[13px] text-[#e8e1d3] flex items-center gap-2.5 transition active:scale-[0.99] disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#d4a853] shrink-0" />
                <span>{act}</span>
              </button>
            ))}
          </div>
        )}
          </>
        )}
      </div>

      {/* Bottom Action + ROLAR d20 Bar */}
      <div className="sticky bottom-0 px-3.5 py-2.5 bg-[#0b0d12]/95 backdrop-blur border-t border-slate-800/90">
        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={actionBlockedByTurn || hasPendingRoll}
            placeholder={
              hasPendingRoll
                ? 'Role o dado obrigatório acima para continuar...'
                : inCombat && !isMyCombatTurn
                ? `Aguarde o turno de ${currentTurn?.name || 'outro'}...`
                : 'O que você faz?'
            }
            className="flex-1 bg-[#131722] border border-slate-700/80 focus:border-[#d4a853] disabled:opacity-50 rounded-xl px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 outline-none"
          />
          <VoiceMicButton
            disabled={actionBlockedByTurn || hasPendingRoll}
            onTranscript={(t) => setInput((prev) => (prev ? `${prev} ${t}` : t))}
          />
          {input.trim() && !hasPendingRoll ? (
            <button
              type="submit"
              disabled={actionBlockedByTurn}
              className="px-3.5 py-2.5 rounded-xl bg-[#d4a853] disabled:opacity-50 text-[#0b0d12] font-bold text-xs flex items-center gap-1.5 shrink-0"
            >
              <Send className="w-3.5 h-3.5" /> Enviar
            </button>
          ) : (
            <button
              type="button"
              disabled={Boolean(pendingReq && rollingRequestId === pendingReq.id)}
              onClick={() => triggerPendingRoll(pendingReq)}
              className={`px-3 py-2.5 rounded-xl font-bold text-xs flex items-center gap-1.5 shrink-0 border transition ${
                pendingReq
                  ? 'bg-gradient-to-r from-[#d4a853] to-[#b8862d] text-[#0b0d12] border-[#f3d48b] animate-pulse shadow-lg shadow-amber-900/40'
                  : 'bg-[#1c1810] text-[#f3d48b] border-[#d4a853]/50 hover:border-[#d4a853]'
              }`}
            >
              <span>{pendingReq ? `ROLAR ${pendingReq.die.toUpperCase()}` : 'ROLAR d20'}</span>
              <Dices className="w-4 h-4" />
            </button>
          )}
        </form>
      </div>
    </div>
  );
};
