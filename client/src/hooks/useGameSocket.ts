import { useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import type { AttributeKey, CampaignPublicState, DiceRollResult, DieType, GameEvent, SceneDraft } from '@rpg/shared';
import { getHostPin } from '../lib/api';
import { audioManager } from '../audio/audioManager';

interface UseGameSocketOptions {
  campaignId?: string;
  playerToken?: string;
  admin?: boolean;
  /** Código da sala quando a tela é a TV, que só assiste. */
  tvRoom?: string;
}

export function useGameSocket(opts: UseGameSocketOptions) {
  const [state, setState] = useState<CampaignPublicState | null>(null);
  const [connected, setConnected] = useState(false);
  const [gmTyping, setGmTyping] = useState(false);
  /** A cena que o Mestre está escrevendo agora. */
  const [draft, setDraft] = useState<SceneDraft | null>(null);
  const [lastRoll, setLastRoll] = useState<DiceRollResult | null>(null);
  const [returned, setReturned] = useState<{ text: string }>();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  /** A mesa foi apagada enquanto este aparelho estava nela. */
  const [closed, setClosed] = useState('');
  /** O servidor não reconhece a chave deste aparelho nesta mesa. */
  const [lost, setLost] = useState(false);
  const errorTimer = useRef<ReturnType<typeof setTimeout>>();
  const draftTimer = useRef<ReturnType<typeof setTimeout>>();
  const socketRef = useRef<Socket | null>(null);

  useEffect(() => {
    setState(null);
    setGmTyping(false);
    setDraft(null);
    setLastRoll(null);
    setErrorMsg(null);
    setClosed('');
    setLost(false);
    if (!opts.campaignId) return;
    if (!opts.admin && !opts.playerToken && !opts.tvRoom) return;

    const socket = io({
      // Função, para a reconexão levar a escolha de som atual.
      auth: (send) => send({
        campaignId: opts.campaignId,
        playerToken: opts.playerToken,
        admin: opts.admin,
        ...(opts.tvRoom ? { tv: true, roomCode: opts.tvRoom } : {}),
        adminToken: opts.admin ? getHostPin() || undefined : undefined,
        audioOn: audioManager.getState().active,
      }),
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
    });

    socketRef.current = socket;

    // O servidor só gera voz, e só espera por ela, se alguém na mesa estiver com o som ligado.
    let audioOn = audioManager.getState().active;
    const stopWatchingAudio = audioManager.subscribe(() => {
      const next = audioManager.getState().active;
      if (next === audioOn) return;
      audioOn = next;
      if (socket.connected) socket.emit('client:audio', { enabled: next });
    });

    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    socket.on('state:sync', (next: CampaignPublicState) => {
      setState(next);
    });
    socket.on('event:new', (ev: GameEvent) => {
      setState((prev) => {
        if (!prev) return prev;
        if (prev.events.some((e) => e.id === ev.id)) return prev;
        return { ...prev, events: [...prev.events, ev] };
      });
    });
    socket.on('gm:typing', (typing: boolean) => {
      setGmTyping(typing);
      clearTimeout(draftTimer.current);
      if (typing) setDraft(null);
      // O texto final ainda pode estar carregando a imagem; depois disso o rascunho não serve mais.
      else draftTimer.current = setTimeout(() => setDraft(null), 5000);
    });
    socket.on('scene:draft', (next: SceneDraft | null) => setDraft(next));
    socket.on('roll:resolved', (res: DiceRollResult) => setLastRoll(res));
    const warn = (msg: string, ms = 5000) => {
      setErrorMsg(msg);
      clearTimeout(errorTimer.current);
      errorTimer.current = setTimeout(() => setErrorMsg(null), ms);
    };
    socket.on('error:message', (msg: string) => warn(msg));
    // O Mestre só viu depois que o trecho decidia pelo herói de outra pessoa: o texto volta para quem escreveu.
    socket.on('action:returned', ({ text, reason }: { text: string; reason: string }) => {
      setReturned({ text });
      warn(reason, 10000);
    });
    socket.on('session:lost', () => setLost(true));
    socket.on('table:closed', (msg: string) => {
      setClosed(msg);
      socket.disconnect();
    });

    return () => {
      stopWatchingAudio();
      clearTimeout(errorTimer.current);
      clearTimeout(draftTimer.current);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [opts.campaignId, opts.playerToken, opts.admin, opts.tvRoom]);

  const sendAction = (text: string, secret = false) => {
    const actionId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    socketRef.current?.emit('player:action', { text, actionId, secret });
  };

  const tableTalk = (text: string) => void socketRef.current?.emit('player:table_talk', { text });

  const rollDice = (payload: {
    requestId?: string;
    die?: DieType;
    attribute?: AttributeKey;
    skill?: string;
    reason?: string;
  }) => {
    socketRef.current?.emit('player:roll_dice', payload);
  };

  const createCharacter = (payload: {
    name: string;
    archetypeId: string;
    race: string;
    appearance?: string;
    backstory?: string;
    personality?: string;
    attributeScores?: Record<AttributeKey, number>;
    attributes?: Record<AttributeKey, number>;
    proficientSkills?: string[];
    portraitUrl?: string;
  }) => {
    setErrorMsg(null);
    socketRef.current?.emit('player:create_character', payload);
  };

  const setReady = (ready: boolean) => {
    socketRef.current?.emit('player:set_ready', { ready });
  };

  const startThemeVote = () => {
    socketRef.current?.emit('player:start_theme_vote');
  };

  const voteTheme = (approve: boolean) => {
    socketRef.current?.emit('player:vote_theme', { approve });
  };

  const submitNewTheme = (payload: { mode: 'develop' | 'surprise'; baseIdea?: string; theme?: string }) => {
    socketRef.current?.emit('player:submit_new_theme', payload);
  };

  const setStance = (stance: 'normal' | 'defensive' | 'total_defense') => {
    socketRef.current?.emit('player:set_stance', { stance });
  };

  const moveToken = (x: number, y: number) => {
    socketRef.current?.emit('player:move_token', { x, y });
  };

  const passTurn = () => {
    socketRef.current?.emit('player:pass_turn');
  };

  const resolveRound = () => {
    socketRef.current?.emit(opts.admin ? 'admin:resolve_round' : 'player:resolve_round');
  };

  const advanceCombatTurn = () => {
    socketRef.current?.emit('admin:next_turn');
  };

  const triggerGM = (hint?: string) => {
    socketRef.current?.emit('admin:trigger_gm', { hint });
  };

  const sendManualNarration = (text: string) => {
    socketRef.current?.emit('admin:manual_narration', { text });
  };

  const saveNote = (text: string) => void socketRef.current?.emit('table:save_note', { text });
  const deleteNote = (id: string) => void socketRef.current?.emit('table:delete_note', { id });
  const equipItem = (itemId: string) => void socketRef.current?.emit('player:equip_item', { itemId });
  const dropItem = (itemId: string) => void socketRef.current?.emit('player:drop_item', { itemId });
  const raiseAttribute = (attribute: AttributeKey) => void socketRef.current?.emit('player:raise_attribute', { attribute });
  const learnAbility = (abilityId: string) => void socketRef.current?.emit('player:learn_ability', { abilityId });
  const editFact = (id: string, change: { text?: string; pinned?: boolean; status?: 'open' | 'closed' }) => void socketRef.current?.emit('table:edit_fact', { id, ...change });
  const deleteFact = (id: string) => void socketRef.current?.emit('table:delete_fact', { id });
  const comfortPause = () => void socketRef.current?.emit('table:comfort_pause');
  const comfortResume = (choice: { change: boolean; avoid?: string }) => void socketRef.current?.emit('table:comfort_resume', choice);
  const drawNpc = async (id: string): Promise<{ error?: string }> => {
    try {
      return (await socketRef.current?.timeout(120_000).emitWithAck('table:npc_portrait', { id })) ?? { error: 'Sem conexão.' };
    } catch {
      return { error: 'O retrato demorou demais. Tente de novo.' };
    }
  };
  const endStory = () => void socketRef.current?.emit('table:end_story');
  const reopenStory = () => void socketRef.current?.emit('table:reopen_story');
  const editFate = (text: string) => void socketRef.current?.emit('player:edit_fate', { text });
  const allowCover = (allowed: boolean) => void socketRef.current?.emit('player:allow_cover', { allowed });
  const addCompanion = (name: string, archetypeId: string) => void socketRef.current?.emit('table:add_companion', { name, archetypeId });
  const removeCompanion = () => void socketRef.current?.emit('table:remove_companion');
  const undoTurn = () => void socketRef.current?.emit('table:undo_turn');
  const trySceneAgain = () => void socketRef.current?.emit('table:try_scene_again');
  const retryTurn = () => void socketRef.current?.emit('table:retry_turn');

  /** Dúvida fora da história: a resposta volta só para quem perguntou. */
  const askMaster = async (text: string): Promise<{ answer?: string; error?: string }> => {
    if (!socketRef.current) return { error: 'Sem conexão. Tentando voltar.' };
    try {
      return await socketRef.current.timeout(90_000).emitWithAck('player:ask_gm', { text });
    } catch {
      return { error: 'O Mestre demorou demais para responder. Pergunte de novo.' };
    }
  };

  return {
    socket: socketRef.current,
    state,
    connected,
    gmTyping,
    draft,
    lastRoll,
    errorMsg,
    returned,
    closed,
    lost,
    sendAction,
    tableTalk,
    rollDice,
    createCharacter,
    setReady,
    startThemeVote,
    voteTheme,
    submitNewTheme,
    setStance,
    moveToken,
    passTurn,
    resolveRound,
    advanceCombatTurn,
    triggerGM,
    sendManualNarration,
    saveNote,
    deleteNote,
    equipItem,
    dropItem,
    raiseAttribute,
    learnAbility,
    editFact,
    deleteFact,
    comfortPause,
    comfortResume,
    drawNpc,
    endStory,
    reopenStory,
    editFate,
    allowCover,
    addCompanion,
    removeCompanion,
    undoTurn,
    retryTurn,
    trySceneAgain,
    askMaster,
  };
}
