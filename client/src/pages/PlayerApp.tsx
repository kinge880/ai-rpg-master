import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Compass,
  Dices,
  Flame,
  RefreshCw,
  ScrollText,
  Shield,
  Sparkles,
  Users,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { useGameSocket } from '../hooks/useGameSocket';
import { CinematicSceneView } from '../components/CinematicSceneView';
import { CharacterSheet } from '../components/CharacterSheet';
import { CharacterCreator } from '../components/CharacterCreator';
import { DiceTray } from '../components/DiceTray';
import { WorldMap } from '../components/WorldMap';
import { TacticalMap } from '../components/TacticalMap';
import { CampaignJournal } from '../components/CampaignJournal';
import { VoiceMicButton } from '../components/VoiceMicButton';
import { JoinPage } from './JoinPage';

interface PlayerAppProps {
  roomCode: string;
  onNavigate: (path: string) => void;
}

type PlayerTab = 'adventure' | 'sheet' | 'map' | 'dice' | 'journal';

export const PlayerApp: React.FC<PlayerAppProps> = ({ roomCode, onNavigate }) => {
  const code = roomCode.toUpperCase();
  const [playerToken, setPlayerToken] = useState<string | null>(() =>
    localStorage.getItem(`rpg_token_${code}`)
  );
  const [campaignId, setCampaignId] = useState<string | null>(() =>
    localStorage.getItem(`rpg_campaign_${code}`)
  );
  const [tab, setTab] = useState<PlayerTab>('adventure');
  const [mapMode, setMapMode] = useState<'world' | 'tactical'>('world');
  const [newThemeIdea, setNewThemeIdea] = useState('');

  useEffect(() => {
    if (!campaignId) {
      fetch(`/api/rooms/${encodeURIComponent(code)}/info`)
        .then((r) => (r.ok ? r.json() : null))
        .then((info) => {
          if (info?.id) {
            localStorage.setItem(`rpg_campaign_${code}`, info.id);
            setCampaignId(info.id);
          }
        })
        .catch(() => {});
    }
  }, [code, campaignId]);

  const {
    state,
    connected,
    gmTyping,
    lastRoll,
    errorMsg,
    sendAction,
    rollDice,
    createCharacter,
    startThemeVote,
    voteTheme,
    submitNewTheme,
    setStance,
    moveToken,
    passTurn,
    resolveRound,
  } = useGameSocket({
    campaignId: campaignId || undefined,
    playerToken: playerToken || undefined,
  });

  if (!playerToken) {
    return (
      <JoinPage
        initialRoomCode={code}
        onJoined={(joinedCode) => {
          setPlayerToken(localStorage.getItem(`rpg_token_${joinedCode}`));
          setCampaignId(localStorage.getItem(`rpg_campaign_${joinedCode}`));
        }}
        onNavigate={onNavigate}
      />
    );
  }

  if (!state) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0b0d12] text-slate-300 text-sm">
        Conectando à sala {code}...
      </div>
    );
  }

  // Auto-onboarding: send player directly to character creation if they don't have a character yet
  if (!state.myCharacter) {
    return (
      <div className="min-h-screen bg-[#0b0d12] text-[#f3efe6] flex flex-col max-w-xl mx-auto border-x border-slate-900">
        <header className="sticky top-0 z-20 bg-[#0b0d12]/95 backdrop-blur border-b border-[#d4a853]/25 px-4 py-3 flex items-center justify-between">
          <div>
            <span className="font-display text-sm font-bold text-[#f3d48b]">
              {state.campaign.title}
            </span>
            <p className="text-[11px] text-slate-400">Passo 1: Crie sua ficha para entrar na mesa</p>
          </div>
          <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
            Sala {state.campaign.roomCode}
          </span>
        </header>
        <main className="flex-1 overflow-y-auto px-4 pt-3 pb-8">
          <CharacterCreator
            campaignSummary={{
              id: state.campaign.id,
              title: state.campaign.title,
              theme: state.campaign.theme,
              publicBriefing: state.campaign.publicBriefing,
            }}
            onCreate={(payload) => {
              createCharacter(payload);
              setTab('adventure');
            }}
          />
        </main>
      </div>
    );
  }

  const readyCount = state.players.filter((p) => p.ready).length;
  const totalPlayers = state.players.length;
  const vote = state.themeVote;
  const hasVoted = vote ? vote.approvals.includes(state.myPlayerId) : false;

  return (
    <div className="min-h-screen bg-[#0b0d12] text-[#f3efe6] flex flex-col max-w-xl mx-auto border-x border-slate-900">
      {/* Top Scene Banner */}
      <header className="sticky top-0 z-20 bg-[#0b0d12]/95 backdrop-blur border-b border-[#d4a853]/25 px-4 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-display text-sm font-bold text-[#f3d48b] truncate">
                {state.campaign.title}
              </span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
                {state.campaign.roomCode}
              </span>
            </div>
            <p className="text-[11px] text-slate-400 truncate">{state.campaign.currentScene}</p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!vote && (
              <button
                type="button"
                onClick={startThemeVote}
                title="Propor mudança de narrativa (votação)"
                className="px-2 py-1 rounded-lg bg-[#131722] border border-slate-700/80 hover:border-[#d4a853]/50 text-[10px] text-slate-300 flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3 text-[#d4a853]" /> Tema
              </button>
            )}
            <div className="flex items-center gap-0.5" title={`Tensão ${state.campaign.tensionLevel}/5`}>
              {[1, 2, 3, 4, 5].map((lvl) => (
                <Flame
                  key={lvl}
                  className={`w-3.5 h-3.5 ${
                    lvl <= state.campaign.tensionLevel ? 'text-amber-400 fill-amber-500/40' : 'text-slate-700'
                  }`}
                />
              ))}
            </div>
            {connected ? (
              <Wifi className="w-4 h-4 text-emerald-400" />
            ) : (
              <WifiOff className="w-4 h-4 text-rose-400 animate-pulse" />
            )}
          </div>
        </div>
      </header>

      {/* Mock Mode Warning */}
      {state.activeAIProvider === 'mock' && (
        <div className="mx-4 mt-2 rounded-lg bg-amber-950/60 border border-amber-500/40 px-3 py-1.5 text-[11px] text-amber-200 flex items-center justify-between gap-2">
          <span>Modo Demo (MOCK) ativo — respostas simuladas. Configure Gemini ou Claude em /admin.</span>
        </div>
      )}

      {/* Ready Status Bar during prep */}
      {state.campaign.phase !== 'active' && (
        <div className="mx-4 mt-2 rounded-lg bg-[#131722] border border-emerald-500/30 px-3 py-1.5 text-[11px] text-emerald-200 flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-emerald-400" />
            Prontos na mesa: <strong>{readyCount}/{totalPlayers}</strong>
          </span>
          <span className="text-slate-400">Você confirmou sua ficha!</span>
        </div>
      )}

      {errorMsg && (
        <div className="mx-4 mt-2 rounded-lg bg-rose-950/80 border border-rose-500/50 px-3 py-2 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* Theme Change Voting Banner / Modal */}
      {vote?.status === 'voting' && (
        <div className="mx-4 mt-2 rounded-xl bg-[#192031] border border-[#d4a853]/50 p-3 space-y-2 shadow-xl">
          <div className="text-xs font-bold text-[#f3d48b]">
            Votação: {vote.initiatedByName} quer mudar a narrativa da mesa!
          </div>
          <div className="text-[11px] text-slate-300">
            Aprovações: {vote.approvals.length}/{state.players.filter((p) => p.online).length || 1}
          </div>
          {!hasVoted ? (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => voteTheme(true)}
                className="flex-1 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold flex items-center justify-center gap-1"
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> Aprovar
              </button>
              <button
                type="button"
                onClick={() => voteTheme(false)}
                className="flex-1 py-1.5 rounded-lg bg-rose-700 text-white text-xs font-bold flex items-center justify-center gap-1"
              >
                <XCircle className="w-3.5 h-3.5" /> Recusar
              </button>
            </div>
          ) : (
            <div className="text-[11px] text-emerald-300">Você aprovou. Aguardando os demais jogadores...</div>
          )}
        </div>
      )}

      {/* Approved Theme Input (Only for Initiator) */}
      {vote?.status === 'approved_pending_input' && (
        <div className="mx-4 mt-2 rounded-xl bg-[#192031] border border-emerald-500/50 p-3 space-y-2.5 shadow-xl">
          {vote.initiatedByPlayerId === state.myPlayerId ? (
            <>
              <div className="text-xs font-bold text-emerald-300">
                Todos aprovaram! Defina a nova narrativa ou peça surpresa à IA:
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={newThemeIdea}
                  onChange={(e) => setNewThemeIdea(e.target.value)}
                  placeholder="Ex: piratas espaciais ou terror em mansão..."
                  className="flex-1 bg-[#0b0d12] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white outline-none"
                />
                <VoiceMicButton
                  onTranscript={(t) => setNewThemeIdea((prev) => (prev ? `${prev} ${t}` : t))}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => submitNewTheme({ mode: 'develop', baseIdea: newThemeIdea })}
                  className="py-2 rounded-lg bg-[#d4a853] text-[#0b0d12] text-xs font-bold flex items-center justify-center gap-1"
                >
                  <Sparkles className="w-3.5 h-3.5" /> Criar com Ideia
                </button>
                <button
                  type="button"
                  onClick={() => submitNewTheme({ mode: 'surprise' })}
                  className="py-2 rounded-lg bg-[#1c2233] border border-[#d4a853]/40 text-[#f3d48b] text-xs font-bold"
                >
                  🎲 Surpreender do Zero
                </button>
              </div>
            </>
          ) : (
            <div className="text-xs text-slate-300">
              Todos aprovaram! Aguardando <strong>{vote.initiatedByName}</strong> definir a nova narrativa...
            </div>
          )}
        </div>
      )}

      {/* Main Content */}
      <main className={`flex-1 overflow-y-auto pb-16 ${tab === 'adventure' ? '' : 'px-4 pt-3'}`}>
        {tab === 'adventure' && (
          <CinematicSceneView
            sceneTitle={state.campaign.currentScene}
            sceneImageUrl={state.campaign.sceneImageUrl}
            events={state.events}
            suggestedActions={state.campaign.suggestedActions}
            pendingRolls={state.pendingRolls}
            combat={state.combat}
            explorationRound={state.explorationRound}
            players={state.players}
            myPlayerId={state.myPlayerId}
            myCharacter={state.myCharacter}
            tableSuggestionsEnabled={state.showSuggestedActions ?? true}
            socketError={errorMsg}
            gmTyping={gmTyping}
            disabled={!connected || state.campaign.phase === 'paused'}
            onNavigateTab={(t) => setTab(t)}
            onSendAction={sendAction}
            onPassTurn={passTurn}
            onResolveRound={resolveRound}
            onQuickRoll={(req) => {
              if (req) {
                rollDice({ requestId: req.id });
                return;
              }
              setTab('dice');
            }}
          />
        )}

        {tab === 'sheet' && (
          <CharacterSheet character={state.myCharacter} onChangeStance={setStance} />
        )}

        {tab === 'map' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-1 bg-[#131722] p-1 rounded-xl border border-slate-800">
              <button
                onClick={() => setMapMode('world')}
                className={`py-2 rounded-lg text-xs font-semibold transition ${
                  mapMode === 'world' ? 'bg-[#d4a853] text-[#0b0d12]' : 'text-slate-400'
                }`}
              >
                Mapa da Campanha
              </button>
              <button
                onClick={() => setMapMode('tactical')}
                className={`py-2 rounded-lg text-xs font-semibold transition flex items-center justify-center gap-1.5 ${
                  mapMode === 'tactical' ? 'bg-[#d4a853] text-[#0b0d12]' : 'text-slate-400'
                }`}
              >
                Combate Tático
                {state.combat?.active && (
                  <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping" />
                )}
              </button>
            </div>
            {mapMode === 'world' ? (
              <WorldMap worldMap={state.worldMap} />
            ) : (
              <TacticalMap
                tacticalMap={state.tacticalMap}
                combat={state.combat}
                myPlayerId={state.myPlayerId}
                onMoveToken={moveToken}
              />
            )}
          </div>
        )}

        {tab === 'dice' && (
          <DiceTray
            pendingRolls={state.pendingRolls}
            lastRoll={lastRoll}
            onRoll={(p) => rollDice(p)}
          />
        )}

        {tab === 'journal' && (
          <CampaignJournal
            objectives={state.campaign.objectives}
            journal={state.journal}
            npcs={state.publicNpcs}
          />
        )}
      </main>

      {/* Fixed Bottom Navigation */}
      <div className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-xl bg-[#0b0d12]/95 backdrop-blur border-t border-slate-800/90 z-30 pb-[env(safe-area-inset-bottom)]">
        <nav className="grid grid-cols-5 py-1.5 px-1">
          {[
            { id: 'adventure', label: 'Aventura', icon: ScrollText, badge: 0 },
            { id: 'sheet', label: 'Ficha', icon: Shield, badge: 0 },
            { id: 'map', label: 'Mapa', icon: Compass, badge: state.combat?.active ? 1 : 0 },
            { id: 'dice', label: 'Dados', icon: Dices, badge: state.pendingRolls.length },
            { id: 'journal', label: 'Diário', icon: BookOpen, badge: 0 },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id as PlayerTab)}
                className={`relative flex flex-col items-center justify-center py-1 rounded-lg transition ${
                  active ? 'text-[#f3d48b]' : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] font-medium mt-0.5">{item.label}</span>
                {item.badge > 0 && (
                  <span className="absolute top-0.5 right-3 w-4 h-4 rounded-full bg-rose-500 text-white text-[9px] font-bold flex items-center justify-center">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
};
