import crypto from 'node:crypto';
import { defaultRoles } from '@rpg/shared';
import { inventRoles } from '../library/storyRoles.js';
import { Server as SocketIOServer, Socket } from 'socket.io';
import type { AttributeKey, CombatStance, DieType, ExplorationRoundState, ThemeVoteState } from '@rpg/shared';
import { ATTRIBUTE_KEYS, SKILLS, TELLING, abilityEffect, heroDecidedFor, itemUse, notYours, type Character } from '@rpg/shared';
import { GameDatabase } from '../db/database.js';
import { WorldManager } from '../world/worldManager.js';
import { AIOrchestrator, ENEMY_TURN, SCENE_CUT } from '../ai/orchestrator.js';
import { generateCampaignPremise } from '../ai/premiseGenerator.js';
import { analyzeIntent } from '../ai/intentAnalyzer.js';
import { createCharacterFromInput } from '../engine/rules.js';
import { checkCharacterCanAct, normalizeText } from '../engine/transactions.js';
import {
  AccessContextFactory,
  ALL_HOST_CAMPAIGN_CAPABILITIES,
  type AuthenticatedAccessContext,
} from '../auth/accessContext.js';
import { HostGate, resolveAdminToken } from '../auth/adminAuth.js';
import {
  CampaignReadModelProjector,
  type AdminCampaignView,
  type PlayerCampaignView,
  type PublicCampaignView,
} from '../projection/campaignProjector.js';
import type { ImageGenerator } from '../media/imageGenerator.js';
import { illustrateScene, lookSource } from '../media/sceneIllustrator.js';
import { resolveVisualStyle } from '../media/visualStyle.js';
import { factsFor } from '../world/worldFacts.js';
import { buildFaithfulPortraitPrompt, describedLook } from '../media/portraitPrompt.js';
import { registerPlayerTools } from '../play/playerTools.js';
import { needsRecap, publishRecap } from '../ai/recap.js';
import { growCompanions, playAutoTurn, playsItself } from '../play/autoTurn.js';
import { endingDetail, writeEnding } from '../ai/epilogue.js';
import { guardSocket } from '../net/safeSocket.js';
import { TurnHistory } from '../play/turnHistory.js';

const MAX_ACTION = 2000;
const DICE: DieType[] = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20'];
const STANCES: CombatStance[] = ['normal', 'defensive', 'total_defense'];
const line = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

interface SocketAuth {
  campaignId?: string;
  playerToken?: string;
  admin?: boolean;
  audioOn?: boolean;
  adminToken?: string;
  tv?: boolean;
  roomCode?: string;
}

export type ActionDeduplicationResult =
  | { status: 'RESERVED'; key: string }
  | { status: 'IN_PROGRESS'; actionId: string }
  | { status: 'DUPLICATE_COMPLETED'; result?: unknown }
  | { status: 'ACTION_ID_CONFLICT'; actionId: string }
  | { status: 'BACKPRESSURE_FULL' };

interface DeduplicationEntry {
  campaignId: string;
  actorType: string;
  actorId: string;
  actionId: string;
  payloadHash: string;
  state: 'in_flight' | 'completed' | 'uncertain';
  cachedResult?: unknown;
  expiresAtMs: number;
}

export class ActionDeduplicator {
  private entries = new Map<string, DeduplicationEntry>();

  constructor(
    private readonly maxEntries = 2000,
    private readonly completedTtlMs = 5 * 60 * 1000
  ) {}

  private makeKey(campaignId: string, actorType: string, actorId: string, actionId: string): string {
    return `${campaignId}\u0000${actorType}\u0000${actorId}\u0000${actionId}`;
  }

  public static hashPayload(payload: unknown): string {
    return crypto.createHash('sha256').update(JSON.stringify(payload ?? null), 'utf8').digest('hex');
  }

  private evictExpiredAndOldCompleted(now: number): void {
    for (const [k, entry] of this.entries.entries()) {
      // NUNCA remover 'in_flight' ou 'uncertain' por TTL ou pressão de capacidade
      if (entry.state === 'completed' && entry.expiresAtMs <= now) {
        this.entries.delete(k);
      }
    }
    if (this.entries.size >= this.maxEntries) {
      for (const [k, entry] of this.entries.entries()) {
        if (entry.state === 'completed') {
          this.entries.delete(k);
          if (this.entries.size < this.maxEntries) break;
        }
      }
    }
  }

  public reserve(params: {
    campaignId: string;
    actorType: string;
    actorId: string;
    actionId: string;
    payloadHash: string;
    nowMs?: number;
  }): ActionDeduplicationResult {
    const now = params.nowMs ?? Date.now();
    this.evictExpiredAndOldCompleted(now);
    const key = this.makeKey(params.campaignId, params.actorType, params.actorId, params.actionId);
    const existing = this.entries.get(key);
    if (existing) {
      if (existing.payloadHash !== params.payloadHash) {
        return { status: 'ACTION_ID_CONFLICT', actionId: params.actionId };
      }
      if (existing.state === 'completed') {
        return { status: 'DUPLICATE_COMPLETED', result: existing.cachedResult };
      }
      // 'in_flight' ou 'uncertain' -> manter bloqueada sem reexecutar
      return { status: 'IN_PROGRESS', actionId: params.actionId };
    }
    if (this.entries.size >= this.maxEntries) {
      // Saturação sem 'completed' elegível para eviction -> backpressure (nunca remove in_flight/uncertain)
      return { status: 'BACKPRESSURE_FULL' };
    }
    this.entries.set(key, {
      campaignId: params.campaignId,
      actorType: params.actorType,
      actorId: params.actorId,
      actionId: params.actionId,
      payloadHash: params.payloadHash,
      state: 'in_flight',
      expiresAtMs: Number.POSITIVE_INFINITY,
    });
    return { status: 'RESERVED', key };
  }

  public markCompleted(key: string, result?: unknown, nowMs?: number): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.state = 'completed';
    entry.cachedResult = result;
    entry.expiresAtMs = (nowMs ?? Date.now()) + this.completedTtlMs;
  }

  public markUncertain(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.state = 'uncertain';
    entry.expiresAtMs = Number.POSITIVE_INFINITY;
  }

  public releaseOnConfirmedRollback(key: string): void {
    const entry = this.entries.get(key);
    if (entry && entry.state === 'in_flight') {
      this.entries.delete(key);
    }
  }

  public reconcileUncertain(key: string, outcome: { committed: true; result?: unknown } | { committed: false }): void {
    const entry = this.entries.get(key);
    if (!entry || entry.state !== 'uncertain') return;
    if (outcome.committed) {
      this.markCompleted(key, outcome.result);
    } else {
      this.entries.delete(key);
    }
  }

  public clearCampaign(campaignId: string): void {
    for (const [k, entry] of this.entries.entries()) {
      if (entry.campaignId === campaignId) {
        this.entries.delete(k);
      }
    }
  }

  public getEntryState(campaignId: string, actorType: string, actorId: string, actionId: string): DeduplicationEntry | undefined {
    return this.entries.get(this.makeKey(campaignId, actorType, actorId, actionId));
  }
}

export class RoomManager {
  /** Cenas em andamento por campanha; uma nova cena só começa quando a anterior termina. */
  private scenes = new Map<string, Promise<void>>();
  /** Turno de combate já jogado que só espera uma rolagem pedida pelo Mestre para avançar. */
  private playedTurns = new Map<string, string>();
  /** Dados já rolados que esperam os dos colegas: o Mestre narra a cena uma vez só, com todos. */
  private heldRolls = new Map<string, string[]>();
  /** Mesas em que o Mestre está escrevendo agora: quem chega ou volta no meio precisa saber. */
  private writing = new Set<string>();
  /** Última cena que a IA não entregou, para pedir de novo sem o jogador repetir a ação. */
  private failedScenes = new Map<string, { promptHint?: string; secretPlayerId?: string }>();
  private themeVotes = new Map<string, ThemeVoteState>();
  private explorationActed = new Map<string, Set<string>>();
  private explorationRoundNum = new Map<string, number>();
  public readonly actionDeduplicator = new ActionDeduplicator();
  private readonly projector: CampaignReadModelProjector;
  private readonly turns: TurnHistory;
  private readonly gate: HostGate;
  /** Mesas com um envio de estado já marcado: vários pedidos seguidos viram um só. */
  private readonly pendingSyncs = new Set<string>();
  /** Celular que apaga a tela também cai: a IA só assume o lugar de quem autorizou depois deste tempo. */
  public coverAfterMs = 2 * 60 * 1000;

  constructor(
    private io: SocketIOServer,
    private db: GameDatabase,
    private world: WorldManager,
    private ai: AIOrchestrator,
    private imageGen?: ImageGenerator,
    authOptions?: { gate?: HostGate; requireLocalAdminAuth?: boolean }
  ) {
    this.gate = authOptions?.gate ?? new HostGate(resolveAdminToken(), authOptions?.requireLocalAdminAuth);
    this.turns = new TurnHistory(db);
    this.projector = new CampaignReadModelProjector({
      getCampaignById: (id) => this.db.getCampaignById(id),
      listPlayers: (id) => this.db.listPlayers(id),
      listCharacters: (id) => this.db.listCharacters(id),
      listNPCs: (id) => this.db.listNPCs(id),
      getWorldMap: (id) => this.db.getWorldMap(id),
      getTacticalMap: (id) => this.db.getTacticalMap(id),
      getCombat: (id) => this.db.getCombat(id),
      listPendingDiceRequests: (id) => this.db.listPendingDiceRequests(id),
      listEvents: (id, lim) => this.db.listEvents(id, lim),
      getCampaignSecrets: (id) => this.db.getCampaignSecrets(id),
      getLastConsistencyReport: (id) => this.ai.getLastConsistencyReport(id),
    });
    this.ai.setAudioListeners((id) => this.hasAudioListeners(id));
    this.ai.setDraftListener((id, draft) => this.io.to(`room:${id}`).emit('scene:draft', draft));
    this.setupListeners();
  }

  /** Alguém conectado a esta campanha está com o som ligado? */
  /** Telas de TV nesta mesa, e se alguma está com som. */
  private tvOf(campaignId: string): { connected: boolean; sound: boolean } {
    const screens = [...(this.io.sockets.adapter.rooms.get(`tv:${campaignId}`) ?? [])];
    return { connected: screens.length > 0, sound: screens.some((id) => this.io.sockets.sockets.get(id)?.data.audioOn) };
  }

  private hasAudioListeners(campaignId: string): boolean {
    for (const id of this.io.sockets.adapter.rooms.get(`room:${campaignId}`) ?? []) {
      if (this.io.sockets.sockets.get(id)?.data.audioOn) return true;
    }
    return false;
  }

  /** Motivo pelo qual o jogador não pode agir ou passar a vez agora, se houver. */
  private combatTurnBlock(campaignId: string, playerId: string): string | undefined {
    const combat = this.db.getCombat(campaignId);
    if (!combat?.active) return undefined;
    const current = combat.initiativeOrder[combat.currentTurnIndex];
    if (current?.kind === 'enemy') return `Aguarde o turno do inimigo (${current.name}).`;
    if (current?.kind === 'player' && current.playerId && current.playerId !== playerId) {
      return `Aguarde sua vez! Turno atual: ${current.name}.`;
    }
    const waiting = this.awaitedRolls(campaignId);
    if (waiting.length > 0 && this.playedTurns.get(campaignId) === this.turnKey(campaignId)) {
      return `Sua ação deste turno já foi feita. Aguardando a rolagem de ${waiting.map((r) => r.targetCharacterName).join(', ')}.`;
    }
    return undefined;
  }

  private groupRolls(campaignId: string) {
    return this.awaitedRolls(campaignId).filter((r) => !r.isPrivate);
  }

  /** Fora do combate, enquanto falta um dado da cena, ninguém declara outra ação. */
  private rollWaitBlock(campaignId: string): string | undefined {
    if (this.db.getCombat(campaignId)?.active) return undefined;
    const names = this.groupRolls(campaignId).map((r) => r.targetCharacterName);
    return names.length > 0
      ? `A cena espera o dado de ${names.join(', ')}. Enquanto isso, dá para conversar com o grupo.`
      : undefined;
  }

  /**
   * "Ataco o goblin" na própria vez não precisa de interpretação: o dado vai direto para a mão do jogador.
   * Devolve false quando a frase pede o julgamento do Mestre (habilidade, condição, alvo incerto, ação composta).
   */
  private askDirectAttack(campaignId: string, playerId: string, text: string): boolean {
    const char = this.db.getCharacterByPlayerId(campaignId, playerId);
    const intent = analyzeIntent(text);
    if (intent.isCompound || intent.isPrivateAction || intent.exceedsActionEconomy || intent.hasPhysicalRisk) return false;
    const plain = ` ${normalizeText(text)} `;
    const used = (char?.abilities ?? []).filter((a) => plain.includes(` ${normalizeText(a.name)} `));
    const ability = used.length === 1 && used[0].damageDice && / (?:uso|ataco|lanco|ativo) /.test(plain) ? used[0] : undefined;
    if (!char || intent.kind !== 'direct_action' || (!intent.isHostileAttack && !ability)) return false;
    if (/ (?:nao|se|para|enquanto|sem) /.test(plain)) return false;
    if (used.length > 0 && !ability) return false;
    const foes = (this.db.getTacticalMap(campaignId)?.tokens ?? []).filter((t) => t.kind === 'enemy' && t.hpCurrent > 0);
    const named = foes.filter((t) => plain.includes(` ${normalizeText(t.name)} `));
    const target = named.length === 1 ? named[0] : named.length === 0 && foes.length === 1 && (ability || / (?:atac|golpe)/.test(plain)) ? foes[0] : undefined;
    if (!target) return false;
    const spare = ability ? [] : char.inventory.filter((i) => i.type === 'weapon' && !i.equipped && plain.includes(` com ${normalizeText(i.name)} `));
    if (spare.length === 1) this.world.updateCharacterState({ campaignId, characterName: char.name, equipItemName: spare[0].name });
    return this.world.resolveCombatAttack({ campaignId, attackerName: char.name, targetName: target.name, abilityName: ability?.name, askPlayer: true, onlyInReach: true }).ok;
  }

  /**
   * "Uso Curar Ferimentos Leves em Ana", escrito só assim, também dispensa interpretação: o servidor aplica o efeito.
   * Qualquer palavra a mais deixa a frase com o Mestre.
   */
  private readDirectUse(campaignId: string, playerId: string, text: string) {
    const char = this.db.getCharacterByPlayerId(campaignId, playerId);
    const plain = normalizeText(text);
    if (!char || !plain.startsWith('uso ')) return undefined;
    const names = (this.db.getTacticalMap(campaignId)?.tokens ?? []).map((t) => t.name);
    const match = <T extends { name: string }>(entries: T[]) => {
      for (const entry of entries) {
        const start = `uso ${normalizeText(entry.name)}`;
        if (plain === start) return { entry, targetName: undefined };
        const targetName = names.find((n) => [' em ', ' contra '].some((link) => plain === `${start}${link}${normalizeText(n)}`));
        if (targetName) return { entry, targetName };
      }
      return undefined;
    };
    const ability = match(char.abilities.filter((a) => abilityEffect(a)));
    const potion = ability ? undefined : match(char.inventory.filter((i) => itemUse(i)));
    const use = (check: boolean) =>
      ability
        ? this.world.useAbilityForCharacter({ campaignId, characterName: char.name, abilityName: ability.entry.name, targetName: ability.targetName, check })
        : this.world.useItem({ campaignId, characterName: char.name, itemName: potion!.entry.name, targetName: potion!.targetName, check });
    if (!ability && !potion) return undefined;
    const effect = ability && abilityEffect(ability.entry);
    return { use, quick: Boolean(effect && 'quick' in effect && effect.quick) };
  }

  private setupListeners(): void {
    this.io.on('connection', (socket: Socket) => {
      guardSocket(socket);
      try {
        this.welcome(socket);
      } catch (err) {
        console.error('[Mesa] Falha ao receber uma conexão:', err);
        socket.disconnect(true);
      }
    });
  }

  private welcome(socket: Socket): void {
    const auth = (socket.handshake.auth || {}) as SocketAuth;
    const campaignId = typeof auth.campaignId === 'string' ? auth.campaignId : '';
    socket.data.audioOn = auth.audioOn === true;
    socket.on('client:audio', (payload?: { enabled?: boolean }) => {
      socket.data.audioOn = payload?.enabled === true;
      if (socket.rooms.has(`tv:${campaignId}`)) this.broadcastStateSync(campaignId);
    });

    if (!campaignId) {
      socket.emit('error:message', 'ID da campanha não informado.');
      return;
    }
    if (!this.db.getCampaignById(campaignId)) {
      socket.emit('error:message', 'Esta mesa não existe mais.');
      return;
    }

    if (auth.admin) {
      if (!this.gate.allows({ ip: socket.handshake.address, token: auth.adminToken, headers: socket.handshake.headers })) {
        socket.emit('error:message', 'Acesso administrativo negado. Informe o PIN do anfitrião.');
        socket.disconnect(true);
        return;
      }
      socket.join(`admin:${campaignId}`);
      socket.join(`room:${campaignId}`);
      socket.emit('gm:typing', this.writing.has(campaignId));
      const hostCtx = AccessContextFactory.createHost({
        campaignId,
        hostId: 'local-host',
        capabilities: ALL_HOST_CAMPAIGN_CAPABILITIES,
      });
      this.buildProjectedStatePayload(hostCtx)
        .then((payload) => payload && socket.emit('state:sync', payload))
        .catch((err) => console.error('[Mesa] Falha ao enviar o estado:', err));
      this.emitAdminXRay(campaignId);
    }

    // A TV só assiste: recebe a visão pública, sem ficha, sussurro nem ação secreta de ninguém.
    if (auth.tv) {
      if (typeof auth.roomCode !== 'string' || this.db.getCampaignByRoomCode(auth.roomCode)?.id !== campaignId) {
        socket.emit('error:message', 'Sala não encontrada.');
        return;
      }
      socket.join(`room:${campaignId}`);
      socket.emit('gm:typing', this.writing.has(campaignId));
      socket.join(`tv:${campaignId}`);
      socket.on('disconnect', () => this.broadcastStateSync(campaignId));
      this.broadcastStateSync(campaignId);
      return;
    }

    let playerId = '';
    if (auth.playerToken && typeof auth.playerToken === 'string') {
      const player = this.db.getPlayerByToken(campaignId, auth.playerToken);
      if (!player) {
        socket.emit('error:message', 'Sessão inválida ou expirada.');
        socket.emit('session:lost');
        return;
      }
      playerId = player.id;
      this.db.setPlayerOnline(campaignId, playerId, true);
      this.endCover(campaignId, playerId);
      for (const id of this.db.getAbsence(campaignId).allowed) this.coverLater(campaignId, id);
      socket.join(`room:${campaignId}`);
      socket.emit('gm:typing', this.writing.has(campaignId));
      socket.join(`player:${playerId}`);
      this.broadcastStateSync(campaignId);
      if (!this.scenes.has(campaignId) && needsRecap(this.db, campaignId)) {
        this.runInBackground(campaignId, async () => {
          this.setTyping(campaignId, true);
          try {
            if (await publishRecap(this.db, this.ai, campaignId)) this.broadcastStateSync(campaignId);
          } finally {
            this.setTyping(campaignId, false);
          }
        });
      }
    }

    registerPlayerTools({
      socket,
      campaignId,
      playerId,
      isHost: Boolean(auth.admin),
      db: this.db,
      world: this.world,
      ai: this.ai,
      sync: () => this.broadcastStateSync(campaignId),
      busy: () => this.scenes.has(campaignId),
      revertTurn: (again) => this.revertTurn(campaignId, again),
      changeSubject: () => this.changeSubject(campaignId),
      endStory: () => this.endStory(campaignId),
      proposeEnding: () => this.proposeEnding(campaignId, playerId),
      forgetTurn: () => this.turns.forget(campaignId),
      drawPortrait: (char) => this.drawPortrait(campaignId, char),
      imageGen: this.imageGen,
    });

    socket.on('player:action', async (sent?: { text?: string; actionId?: string; secret?: boolean }) => {
      const text = String(sent?.text ?? '').trim().slice(0, MAX_ACTION);
      if (!playerId || !text) return;
      const payload = { text, actionId: typeof sent?.actionId === 'string' ? sent.actionId.slice(0, 80) : undefined, secret: sent?.secret === true };
      let dedupKey: string | undefined;
      let commitConfirmed = false;
      if (payload.actionId) {
        const payloadHash = ActionDeduplicator.hashPayload({ text: payload.text.trim() });
        const res = this.actionDeduplicator.reserve({
          campaignId,
          actorType: 'player',
          actorId: playerId,
          actionId: payload.actionId,
          payloadHash,
        });
        if (res.status === 'ACTION_ID_CONFLICT') {
          socket.emit('error:message', 'ACTION_ID_CONFLICT: identificador reutilizado com payload diferente.');
          return;
        }
        if (res.status === 'IN_PROGRESS' || res.status === 'DUPLICATE_COMPLETED') {
          return;
        }
        if (res.status === 'BACKPRESSURE_FULL') {
          socket.emit('error:message', 'Servidor ocupado com ações em andamento. Tente novamente em instantes.');
          return;
        }
        dedupKey = res.key;
      }

      if (this.scenes.has(campaignId)) {
        if (dedupKey) this.actionDeduplicator.releaseOnConfirmedRollback(dedupKey);
        socket.emit('error:message', 'Aguarde o Mestre terminar a cena atual...');
        return;
      }
      const player = this.db.listPlayers(campaignId).find((p) => p.id === playerId);
      const char = this.db.getCharacterByPlayerId(campaignId, playerId);
      const actorName = char?.name || player?.name || 'Jogador';
      const campaign = this.db.getCampaignById(campaignId);

      if (char) {
        const actCheck = checkCharacterCanAct(char);
        if (!actCheck.ok) {
          if (dedupKey) this.actionDeduplicator.releaseOnConfirmedRollback(dedupKey);
          socket.emit('error:message', actCheck.reason);
          return;
        }
      }
      const turnBlock = this.combatTurnBlock(campaignId, playerId);
      if (turnBlock) {
        if (dedupKey) this.actionDeduplicator.releaseOnConfirmedRollback(dedupKey);
        socket.emit('error:message', turnBlock);
        return;
      }

      const pendingForPlayer = this.db
        .listPendingDiceRequests(campaignId)
        .find((r) => !r.resolved && r.targetPlayerId === playerId);
      if (pendingForPlayer) {
        if (dedupKey) this.actionDeduplicator.releaseOnConfirmedRollback(dedupKey);
        socket.emit(
          'error:message',
          `Você possui uma rolagem obrigatória pendente (${pendingForPlayer.die} · ${pendingForPlayer.reason}). Role o dado antes de declarar outra ação.`
        );
        return;
      }

      const roundBlock = this.rollWaitBlock(campaignId);
      if (roundBlock) {
        if (dedupKey) this.actionDeduplicator.releaseOnConfirmedRollback(dedupKey);
        socket.emit('error:message', roundBlock);
        return;
      }

      // Recusado antes de virar história: depois, o trecho voltaria como lembrança.
      const told = payload.text.trim();
      const other =
        TELLING.test(told) && campaign?.playMode === 'story'
          ? heroDecidedFor(told.replace(TELLING, ''), this.db.listCharacters(campaignId), playerId)
          : undefined;
      if (other) {
        if (dedupKey) this.actionDeduplicator.releaseOnConfirmedRollback(dedupKey);
        socket.emit('error:message', notYours(other));
        return;
      }

      const intent = analyzeIntent(payload.text.trim(), campaign?.currentScene || '');
      // Sozinho na mesa não há de quem esconder: a cena segue com imagem, voz e sugestões
      const visibility =
        (payload.secret || intent.isPrivateAction) && this.db.listPlayers(campaignId).length > 1 ? 'private' : 'public';
      const combat = this.db.getCombat(campaignId);

      if (combat?.active) {
        const blocked = this.combatTurnBlock(campaignId, playerId);
        if (blocked) {
          if (dedupKey) this.actionDeduplicator.releaseOnConfirmedRollback(dedupKey);
          socket.emit('error:message', blocked);
          return;
        }

        const direct = campaign?.phase !== 'paused' && visibility === 'public' ? this.readDirectUse(campaignId, playerId, payload.text) : undefined;
        const refusal = direct?.use(true);
        if (refusal && !refusal.ok) {
          if (dedupKey) this.actionDeduplicator.releaseOnConfirmedRollback(dedupKey);
          socket.emit('error:message', refusal.summary);
          return;
        }

        this.turns.forget(campaignId);
        let ev;
        try {
          ev = this.db.addEvent({
            campaignId,
            type: 'player_action',
            visibility,
            targetPlayerId: visibility === 'private' ? playerId : undefined,
            actorName,
            content: payload.text.trim(),
          });
        } catch (err) {
          if (dedupKey) this.actionDeduplicator.releaseOnConfirmedRollback(dedupKey);
          throw err;
        }
        try {
          if (dedupKey) {
            this.actionDeduplicator.markCompleted(dedupKey, { eventId: ev.id });
          }
          if (visibility === 'private') {
            this.io.to(`player:${playerId}`).emit('event:new', ev);
          } else {
            this.io.to(`room:${campaignId}`).emit('event:new', ev);
          }

          const key = this.turnKey(campaignId);
          const used = direct?.use(false);
          if (used && direct?.quick) {
            // Ação rápida: o efeito já vale e o turno continua com o jogador.
            this.broadcastStateSync(campaignId);
          } else if (used) {
            this.broadcastStateSync(campaignId);
            await this.runScene(campaignId, async () => {
              await this.narrate(
                campaignId,
                `${used.summary} O efeito já está na ficha: não chame ferramenta para ele. Narre o que ${actorName} fez em um ou dois parágrafos curtos, sem números.`
              );
              await this.settleCombat(campaignId, key);
            });
          } else if (campaign?.phase !== 'paused' && key && this.askDirectAttack(campaignId, playerId, payload.text)) {
            this.playedTurns.set(campaignId, key);
            this.broadcastStateSync(campaignId);
          } else if (campaign && campaign.phase !== 'paused') {
            await this.runScene(campaignId, async () => {
              const played = this.turnKey(campaignId);
              await this.narrate(
                campaignId,
                `Turno de combate de ${actorName} (Rodada ${combat.round}): resolva a ação de acordo com as regras D20 Simplificado.`
              );
              await this.settleCombat(campaignId, played);
            });
          }
        } catch (err) {
          if (dedupKey && !this.actionDeduplicator.getEntryState(campaignId, 'player', playerId, payload.actionId!)?.cachedResult) {
            this.actionDeduplicator.markUncertain(dedupKey);
          }
          throw err;
        }
        return;
      }

      // Fora de combate: Rodada em Grupo
      const onlinePlayers = this.ableToAct(campaignId);
      if (!this.explorationActed.has(campaignId)) {
        this.explorationActed.set(campaignId, new Set());
      }
      const actedSet = this.explorationActed.get(campaignId)!;
      if (onlinePlayers.length > 1 && actedSet.has(playerId)) {
        if (dedupKey) this.actionDeduplicator.releaseOnConfirmedRollback(dedupKey);
        socket.emit(
          'error:message',
          'Sua ação desta rodada já foi registrada! Aguarde os demais ou clique em Resolver Rodada.'
        );
        return;
      }

      if (actedSet.size === 0) this.turns.begin(campaignId);
      let ev;
      try {
        ev = this.db.addEvent({
          campaignId,
          type: 'player_action',
          visibility,
          targetPlayerId: visibility === 'private' ? playerId : undefined,
          actorName,
          content: payload.text.trim(),
        });
      } catch (err) {
        if (dedupKey) this.actionDeduplicator.releaseOnConfirmedRollback(dedupKey);
        throw err;
      }
      try {
        if (dedupKey) {
          this.actionDeduplicator.markCompleted(dedupKey, { eventId: ev.id });
        }
        if (visibility === 'private') {
          this.io.to(`player:${playerId}`).emit('event:new', ev);
        } else {
          this.io.to(`room:${campaignId}`).emit('event:new', ev);
        }

        actedSet.add(playerId);

        const everyoneActed =
          onlinePlayers.length <= 1 || onlinePlayers.every((p) => actedSet.has(p.id));

        if (everyoneActed) {
          actedSet.clear();
          this.advanceExplorationRound(campaignId);
          this.broadcastStateSync(campaignId);
          if (campaign && campaign.phase !== 'paused') {
            await this.triggerGM(
              campaignId,
              'Todos os jogadores declararam suas ações nesta rodada. Resolva o conjunto de ações de forma integrada e avance a cena.'
            );
          }
        } else {
          this.broadcastStateSync(campaignId);
        }
      } catch (err) {
        if (dedupKey && !this.actionDeduplicator.getEntryState(campaignId, 'player', playerId, payload.actionId!)?.cachedResult) {
          this.actionDeduplicator.markUncertain(dedupKey);
        }
        throw err;
      }
    });

    socket.on('player:pass_turn', async () => {
      if (!playerId) return;
      if (this.scenes.has(campaignId)) {
        socket.emit('error:message', 'Aguarde o Mestre terminar a cena atual...');
        return;
      }
      const pendingForPlayer = this.db
        .listPendingDiceRequests(campaignId)
        .find((r) => !r.resolved && r.targetPlayerId === playerId);
      if (pendingForPlayer) {
        socket.emit(
          'error:message',
          `Você possui uma rolagem obrigatória pendente (${pendingForPlayer.die} · ${pendingForPlayer.reason}). Role o dado antes de passar a vez.`
        );
        return;
      }
      const roundBlock = this.rollWaitBlock(campaignId);
      if (roundBlock) {
        socket.emit('error:message', roundBlock);
        return;
      }
      const player = this.db.listPlayers(campaignId).find((p) => p.id === playerId);
      const char = this.db.getCharacterByPlayerId(campaignId, playerId);
      const actorName = char?.name || player?.name || 'Jogador';
      const campaign = this.db.getCampaignById(campaignId);
      const combat = this.db.getCombat(campaignId);
      if (!combat?.active && char?.conditions.includes('Morto')) {
        socket.emit('error:message', `${char.name} morreu. Traga outro personagem para continuar.`);
        return;
      }
      // Todos caídos: só o Mestre pode tirar o grupo dali, seja de quem for a vez.
      if (campaign?.phase === 'active' && this.world.partyDown(campaignId)) {
        this.turns.forget(campaignId);
        this.world.endCombat(campaignId);
        await this.runScene(campaignId, () => this.narrateDefeat(campaignId, []));
        return;
      }

      if (combat?.active) {
        const blocked = this.combatTurnBlock(campaignId, playerId);
        if (blocked) {
          socket.emit('error:message', blocked);
          return;
        }
        const ev = this.db.addEvent({
          campaignId,
          type: 'player_action',
          visibility: 'public',
          actorName,
          content: 'Manteve guarda / passou o turno.',
        });
        this.io.to(`room:${campaignId}`).emit('event:new', ev);
        await this.runScene(campaignId, () => this.settleCombat(campaignId, this.turnKey(campaignId)));
        return;
      }

      if (!this.explorationActed.get(campaignId)?.size) this.turns.begin(campaignId);
      const ev = this.db.addEvent({
        campaignId,
        type: 'player_action',
        visibility: 'public',
        actorName,
        content: 'Observa atentamente / passa a vez nesta rodada.',
      });
      this.io.to(`room:${campaignId}`).emit('event:new', ev);

      if (!this.explorationActed.has(campaignId)) {
        this.explorationActed.set(campaignId, new Set());
      }
      const actedSet = this.explorationActed.get(campaignId)!;
      actedSet.add(playerId);

      const onlinePlayers = this.ableToAct(campaignId);
      const everyoneActed =
        onlinePlayers.length <= 1 || onlinePlayers.every((p) => actedSet.has(p.id));

      if (everyoneActed) {
        actedSet.clear();
        this.advanceExplorationRound(campaignId);
        this.broadcastStateSync(campaignId);
        if (campaign && campaign.phase !== 'paused') {
          await this.triggerGM(
            campaignId,
            'Todos os jogadores agiram ou passaram a vez nesta rodada. Resolva o conjunto de ações e avance a cena.'
          );
        }
      } else {
        this.broadcastStateSync(campaignId);
      }
    });

    socket.on('player:resolve_round', async () => {
      if (!playerId) return;
      if (this.scenes.has(campaignId)) {
        socket.emit('error:message', 'Aguarde o Mestre terminar a cena atual...');
        return;
      }
      // Em combate, só o anfitrião destrava: ninguém cancela o golpe do colega.
      if (this.db.getCombat(campaignId)?.active) return;
      if (this.groupRolls(campaignId).length > 0) {
        if (this.groupRolls(campaignId).some((r) => r.targetPlayerId === playerId)) {
          socket.emit('error:message', 'Role o seu dado primeiro.');
          return;
        }
        await this.narrateHeldRolls(campaignId, this.expireRolls(campaignId));
        return;
      }
      this.explorationActed.get(campaignId)?.clear();
      this.advanceExplorationRound(campaignId);
      this.broadcastStateSync(campaignId);
      const campaign = this.db.getCampaignById(campaignId);
      if (campaign && campaign.phase !== 'paused') {
        await this.triggerGM(
          campaignId,
          'Resolva a rodada com as ações já declaradas pelos jogadores e avance a cena.'
        );
      }
    });

    socket.on(
      'player:roll_dice',
      async (sent?: { requestId?: string; die?: DieType; attribute?: AttributeKey; skill?: string; reason?: string }) => {
        if (!playerId) return;
        const payload = {
          requestId: typeof sent?.requestId === 'string' ? sent.requestId : undefined,
          die: DICE.find((d) => d === sent?.die),
          attribute: ATTRIBUTE_KEYS.find((a) => a === sent?.attribute),
          skill: line(sent?.skill, 40) || undefined,
          reason: line(sent?.reason, 120) || undefined,
        };
        let rollOutcome: ReturnType<WorldManager['executePlayerRoll']>;
        try {
          rollOutcome = this.world.executePlayerRoll({
            campaignId,
            playerId,
            requestId: payload.requestId,
            die: payload.die,
            attribute: payload.attribute,
            skill: payload.skill,
            reason: payload.reason,
          });
        } catch (err) {
          socket.emit('error:message', (err as Error).message || 'Não foi possível validar a rolagem.');
          // Ataque que perdeu o sentido (alvo caído, por exemplo) devolve a vez em vez de travar a mesa.
          if (payload.requestId && this.awaitedRolls(campaignId).length === 0 && !this.scenes.has(campaignId)) {
            this.playedTurns.delete(campaignId);
          }
          this.broadcastStateSync(campaignId);
          // O dado do colega já caiu e esperava só por este: a cena dele sai agora.
          if (payload.requestId && this.heldRolls.has(campaignId) && this.groupRolls(campaignId).length === 0) await this.narrateHeldRolls(campaignId);
          return;
        }
        const { result, event, summary } = rollOutcome;
        const secret = event.visibility === 'private';
        const audience = secret ? `player:${playerId}` : `room:${campaignId}`;
        this.io.to(audience).emit('roll:resolved', result);
        this.io.to(audience).emit('event:new', event);
        this.broadcastStateSync(campaignId);

        if (!payload.requestId) return;
        const hint = result.attack
          ? `O jogador ${result.characterName} rolou o próprio ataque. ${summary} Narre este golpe em um ou dois parágrafos curtos, sem números e sem outro ataque.`
          : `O jogador ${result.characterName} rolou ${result.die} para "${result.reason}": total ${result.total} (natural ${result.natural}, grau: ${result.degree}). Continue a narrativa reagindo ao resultado.`;
        if (secret) {
          await this.runScene(campaignId, async () => {
            await this.narrate(campaignId, hint, playerId);
            await this.settleCombat(campaignId);
          });
          return;
        }
        this.heldRolls.set(campaignId, [...(this.heldRolls.get(campaignId) ?? []), hint]);
        if (this.groupRolls(campaignId).length === 0) await this.narrateHeldRolls(campaignId);
      }
    );

    socket.on('player:create_character', (sent?: Partial<Record<'name' | 'archetypeId' | 'race' | 'appearance' | 'backstory' | 'personality' | 'portraitUrl', string>> & { attributeScores?: Record<AttributeKey, number>; proficientSkills?: string[] }) => {
      const name = line(sent?.name, 60);
      if (!playerId || !sent || !name) return;
      const before = this.db.getCharacterByPlayerId(campaignId, playerId);
      // Dois toques no botão não criam dois heróis; só quem perdeu o seu entra com outro.
      if (before && !before.conditions.includes('Morto')) return;
      if (before && (this.scenes.has(campaignId) || this.db.getCombat(campaignId)?.active)) {
        return void socket.emit('error:message', 'Espere esta cena terminar para entrar com outro personagem.');
      }
      // O Mestre e o servidor encontram a ficha pelo nome: dois iguais misturariam as mudanças.
      if (this.world.characterNames(campaignId).some((n) => normalizeText(n) === normalizeText(name)) || !normalizeText(name)) {
        return void socket.emit('error:message', normalizeText(name) ? `Já existe um personagem chamado ${name} nesta mesa. Escolha outro nome.` : 'Escolha um nome com letras ou números.');
      }
      const text = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 2000) : undefined);
      const char = createCharacterFromInput({
        campaignId,
        playerId,
        name,
        archetypeId: line(sent.archetypeId, 60),
        roles: this.db.getCampaignById(campaignId)?.roles,
        race: line(sent.race, 60),
        appearance: text(sent.appearance),
        backstory: text(sent.backstory),
        personality: text(sent.personality),
        attributeScores: sent.attributeScores && typeof sent.attributeScores === 'object' ? sent.attributeScores : undefined,
        proficientSkills: Array.isArray(sent.proficientSkills) ? SKILLS.map((s) => s.id).filter((id) => sent.proficientSkills!.includes(id)).slice(0, 4) : undefined,
      });
      if (/^\/media\/[\w.-]+$/.test(sent.portraitUrl ?? '')) char.portraitUrl = sent.portraitUrl;
      this.turns.forget(campaignId);
      const hero = before ? this.world.replaceFallen(before, char) : char;
      if (!before) this.db.saveCharacter(char);
      this.world.joinCombat(campaignId, hero);
      this.db.setPlayerReady(campaignId, playerId, true);
      this.db.addEvent({
        campaignId,
        type: 'system',
        visibility: 'public',
        actorName: hero.name,
        content: `${hero.name}, ${hero.archetype}, entrou na história.`,
      });
      this.broadcastStateSync(campaignId);
      this.emitAdminXRay(campaignId);

      if (!hero.portraitUrl) this.drawPortrait(campaignId, hero);
    });

    socket.on('player:move_token', (payload?: { x?: number; y?: number }) => {
      const { x, y } = payload ?? {};
      if (!playerId || !Number.isInteger(x) || !Number.isInteger(y)) return;
      const combat = this.db.getCombat(campaignId);
      if (combat?.active) {
        const currentEntry = combat.initiativeOrder[combat.currentTurnIndex];
        if (currentEntry?.playerId && currentEntry.playerId !== playerId) {
          socket.emit('error:message', `Você só pode mover seu token no seu turno! Vez atual: ${currentEntry.name}.`);
          return;
        }
        if (currentEntry?.kind === 'enemy') {
          socket.emit('error:message', `Aguarde o turno do inimigo (${currentEntry.name}).`);
          return;
        }
      }
      if (combat?.active && this.awaitedRolls(campaignId).some((r) => r.targetPlayerId === playerId)) {
        socket.emit('error:message', 'Role o dado antes de andar.');
        return;
      }
      const res = this.world.movePlayerToken(campaignId, playerId, x!, y!);
      if (!res.ok) {
        socket.emit('error:message', res.reason || 'Movimento inválido.');
        return;
      }
      this.broadcastStateSync(campaignId);
    });

    socket.on('player:set_stance', (payload?: { stance?: CombatStance }) => {
      const stance = STANCES.find((s) => s === payload?.stance);
      const char = playerId ? this.db.getCharacterByPlayerId(campaignId, playerId) : undefined;
      if (!stance || !char || char.stance === stance) return;
      if (!this.db.getCombat(campaignId)?.active) return;
      // A postura vale a rodada inteira: escolher depois de atacar daria a defesa sem pagar o preço.
      const block = this.combatTurnBlock(campaignId, playerId) ?? (this.scenes.has(campaignId) ? 'Espere o Mestre terminar de escrever.' : undefined);
      const act = checkCharacterCanAct(char);
      if (block || !act.ok) return void socket.emit('error:message', block ?? act.reason);
      if (this.awaitedRolls(campaignId).some((r) => r.targetPlayerId === playerId)) return void socket.emit('error:message', 'Role o dado antes de mudar de postura.');
      this.world.updateCharacterState({
        campaignId,
        characterName: char.name,
        stance,
      });
      this.broadcastStateSync(campaignId);
    });

    socket.on('player:set_ready', (payload: { ready: boolean }) => {
      if (!playerId) return;
      this.db.setPlayerReady(campaignId, playerId, Boolean(payload?.ready));
      this.broadcastStateSync(campaignId);
    });

    socket.on('table:try_scene_again', async () => {
      const failed = this.failedScenes.get(campaignId);
      if (!failed || !playerId || this.scenes.has(campaignId)) return;
      if (failed.secretPlayerId && failed.secretPlayerId !== playerId) return;
      await this.runScene(campaignId, async () => {
        await this.narrate(campaignId, failed.promptHint, failed.secretPlayerId);
        await this.settleCombat(campaignId);
      });
    });

    socket.on('player:start_theme_vote', () => {
      if (!playerId) return;
      const player = this.db.listPlayers(campaignId).find((p) => p.id === playerId);
      if (!player) return;
      const onlinePlayers = this.db.listPlayers(campaignId).filter((p) => p.online);
      const autoApprove = onlinePlayers.length <= 1;

      const vote: ThemeVoteState = {
        id: crypto.randomUUID(),
        initiatedByPlayerId: playerId,
        initiatedByName: player.name,
        approvals: [playerId],
        rejections: [],
        status: autoApprove ? 'approved_pending_input' : 'voting',
      };
      this.themeVotes.set(campaignId, vote);
      this.db.addEvent({
        campaignId,
        type: 'system',
        visibility: 'public',
        actorName: player.name,
        content: autoApprove
          ? `${player.name} vai escolher outra história.`
          : `${player.name} quer trocar a história da mesa. Todos precisam concordar.`,
      });
      this.broadcastStateSync(campaignId);
    });

    socket.on('player:vote_theme', (payload: { approve: boolean }) => {
      if (!playerId) return;
      const vote = this.themeVotes.get(campaignId);
      if (!vote) return;

      // Desistir vale também depois de aprovado, senão o pedido ficaria preso na tela de todos.
      if (!payload?.approve) {
        this.themeVotes.delete(campaignId);
        const player = this.db.listPlayers(campaignId).find((p) => p.id === playerId);
        this.db.addEvent({
          campaignId,
          type: 'system',
          visibility: 'public',
          content: `${player?.name || 'Um jogador'} preferiu continuar na história atual.`,
        });
        this.broadcastStateSync(campaignId);
        return;
      }
      if (vote.status !== 'voting') return;

      if (!vote.approvals.includes(playerId)) {
        vote.approvals.push(playerId);
      }

      const onlinePlayers = this.db.listPlayers(campaignId).filter((p) => p.online);
      const allApproved = onlinePlayers.every((p) => vote.approvals.includes(p.id));
      if (allApproved) {
        if (vote.purpose === 'ending') {
          this.themeVotes.delete(campaignId);
          this.endStory(campaignId).catch((err) => console.error('[Mesa] Falha ao encerrar a história:', err));
          return;
        }
        vote.status = 'approved_pending_input';
        this.db.addEvent({
          campaignId,
          type: 'system',
          visibility: 'public',
          content: `Todos concordaram. ${vote.initiatedByName} escolhe a nova história.`,
        });
      }
      this.broadcastStateSync(campaignId);
    });

    socket.on(
      'player:submit_new_theme',
      async (payload: { mode: 'develop' | 'surprise'; baseIdea?: string; theme?: string }) => {
        if (!playerId) return;
        const vote = this.themeVotes.get(campaignId);
        if (!vote || vote.purpose || vote.status !== 'approved_pending_input' || vote.initiatedByPlayerId !== playerId) {
          return;
        }

        await this.runScene(campaignId, async () => {
          // Dois toques seguidos no botão não podem criar duas histórias.
          if (this.themeVotes.get(campaignId) !== vote) return;
          await this.changeStory(campaignId, {
            mode: payload?.mode === 'develop' ? 'develop' : 'surprise',
            baseIdea: line(payload?.baseIdea, 1000) || undefined,
            theme: line(payload?.theme, 120) || undefined,
          });
        });
      }
    );

    socket.on('admin:trigger_gm', async (payload?: { hint?: string }) => {
      if (!auth.admin) return;
      this.turns.forget(campaignId);
      await this.triggerGM(campaignId, payload?.hint);
    });

    socket.on('admin:resolve_round', async () => {
      if (!auth.admin) return;
      if (this.scenes.has(campaignId)) {
        socket.emit('error:message', 'Aguarde o Mestre terminar a cena atual...');
        return;
      }
      if (this.groupRolls(campaignId).length > 0) {
        await this.narrateHeldRolls(campaignId, this.expireRolls(campaignId));
        return;
      }
      const combat = this.db.getCombat(campaignId);
      if (combat?.active) return;
      this.explorationActed.get(campaignId)?.clear();
      this.advanceExplorationRound(campaignId);
      this.broadcastStateSync(campaignId);
      await this.triggerGM(
        campaignId,
        'O Anfitrião resolveu a rodada. Narre o desfecho das ações declaradas e avance a cena.'
      );
    });

    socket.on('admin:next_turn', async () => {
      if (!auth.admin) return;
      if (this.scenes.has(campaignId)) {
        socket.emit('error:message', 'Aguarde o Mestre terminar a cena atual...');
        return;
      }
      this.forceNextTurn(campaignId);
    });

    socket.on('admin:manual_narration', (payload: { text: string }) => {
      const text = String(payload?.text ?? '').trim();
      if (!auth.admin || !text) return;
      this.turns.forget(campaignId);
      const ev = this.db.addEvent({
        campaignId,
        type: 'narration',
        visibility: 'public',
        actorName: 'Mestre',
        content: text,
      });
      this.io.to(`room:${campaignId}`).emit('event:new', ev);
      this.broadcastStateSync(campaignId);
    });

    socket.on('disconnect', () => {
      // Ao trocar de rede, a conexão nova chega antes de a velha cair: quem ainda tem uma aberta não saiu.
      if (playerId && !this.io.sockets.adapter.rooms.get(`player:${playerId}`)?.size) {
        this.db.setPlayerOnline(campaignId, playerId, false);
        this.broadcastStateSync(campaignId);
        this.coverLater(campaignId, playerId);
        if (this.heldRolls.has(campaignId) && this.groupRolls(campaignId).length === 0) {
          this.narrateHeldRolls(campaignId).catch((err) => console.error('[RoomManager] Falha ao narrar os dados:', err));
          return;
        }
        // Se o turno só esperava a rolagem de quem saiu, a mesa segue sem travar.
        if (this.playedTurns.has(campaignId) && this.awaitedRolls(campaignId).length === 0) {
          this.runInBackground(campaignId, () => this.settleCombat(campaignId));
        }
      }
    });
  }

  /** Retrato em segundo plano: a mesa não espera por ele. */
  private drawPortrait(campaignId: string, char: Character): void {
    const cfg = this.db.getInternalAIConfig();
    const imageGen = this.imageGen;
    if (!imageGen || cfg.imageProvider === 'off') return;
    const camp = this.db.getCampaignById(campaignId);
    const input = { name: char.name, race: char.race, archetype: char.archetype, appearance: char.appearance, theme: camp?.theme };
    buildFaithfulPortraitPrompt(input, this.ai, cfg)
      .then((prompt) => {
        const look = describedLook(prompt, input);
        // A descrição vale para as cenas mesmo que o retrato não saia.
        if (look) {
          const canon = this.db.getVisualCanon(campaignId);
          this.db.saveVisualCanon(campaignId, { ...canon, characters: { ...canon.characters, [char.id]: { source: lookSource(char), look } } });
        }
        return imageGen.generateCharacterPortrait(
          prompt,
          { imageProvider: cfg.imageProvider, comfyuiUrl: cfg.comfyuiUrl, comfyuiCheckpoint: cfg.comfyuiCheckpoint },
          { style: resolveVisualStyle(camp?.visualStyle, camp?.theme), appearance: look && char.appearance }
        );
      })
      .then((url) => {
        const latest = url ? this.db.getCharacterById(campaignId, char.id) : undefined;
        if (!url || !latest) return;
        this.db.saveCharacter({ ...latest, portraitUrl: url });
        this.broadcastStateSync(campaignId);
      })
      .catch(() => {});
  }

  /** Quem não rolou a tempo perde o teste. Devolve os nomes para o Mestre. */
  private expireRolls(campaignId: string): string[] {
    const late = this.groupRolls(campaignId);
    for (const r of late) this.db.saveDiceRequest({ ...r, resolved: true });
    return late.map((r) => r.targetCharacterName);
  }

  /** Todos os dados da cena já caíram: uma narração responde a todos de uma vez. */
  private async narrateHeldRolls(campaignId: string, late: string[] = []): Promise<void> {
    await this.runScene(campaignId, async () => {
      const held = this.heldRolls.get(campaignId) ?? [];
      this.heldRolls.delete(campaignId);
      if (held.length === 0 && late.length === 0) return;
      const hints = [
        ...held,
        held.length > 1 ? 'Junte todos esses resultados em uma cena só, respondendo a cada personagem pelo nome.' : '',
        late.length ? `${late.join(', ')} não rolou a tempo: a oportunidade passa, sem castigo, e a cena segue.` : '',
      ];
      await this.narrate(campaignId, hints.filter(Boolean).join('\n'));
      await this.settleCombat(campaignId);
    });
  }

  /** Narra uma cena avulsa e, se ela abriu ou destravou um combate, joga os turnos dos inimigos. */
  public async triggerGM(campaignId: string, promptHint?: string): Promise<void> {
    if (this.scenes.has(campaignId)) return;
    await this.runScene(campaignId, async () => {
      await this.narrate(campaignId, promptHint);
      await this.settleCombat(campaignId);
    });
  }

  /** Desfaz a última rodada; com `again`, as mesmas ações recebem outra resposta do Mestre. */
  private async revertTurn(campaignId: string, again: boolean): Promise<void> {
    if (this.scenes.has(campaignId) || !this.turns.canRevert(campaignId)) {
      this.io.to(`room:${campaignId}`).emit('error:message', 'Esta rodada não pode mais voltar atrás.');
      return;
    }
    const actions = this.turns.revert(campaignId);
    this.explorationActed.get(campaignId)?.clear();
    this.explorationRoundNum.set(campaignId, Math.max(1, (this.explorationRoundNum.get(campaignId) ?? 2) - 1));
    if (again) {
      this.turns.begin(campaignId);
      for (const action of actions) this.db.addEvent(action);
      this.advanceExplorationRound(campaignId);
    }
    this.broadcastStateSync(campaignId);
    if (again) {
      await this.triggerGM(
        campaignId,
        'Os jogadores pediram outra versão desta cena. Responda às mesmas ações por um caminho diferente, com outro acontecimento ou outro tom.'
      );
    }
  }

  /** Saída da pausa de conforto: a cena acaba aqui, sem castigo para ninguém, e a história vai para outro lugar. */
  private async changeSubject(campaignId: string): Promise<void> {
    this.turns.forget(campaignId);
    await this.runScene(campaignId, async () => {
      for (const r of this.db.listPendingDiceRequests(campaignId)) if (!r.resolved) this.db.saveDiceRequest({ ...r, resolved: true });
      this.heldRolls.delete(campaignId);
      this.playedTurns.delete(campaignId);
      this.explorationActed.get(campaignId)?.clear();
      if (this.db.getCampaignById(campaignId)?.phase !== 'active') return;
      this.db.updateCampaignMeta(campaignId, { sceneImageUrl: '' });
      await this.narrate(
        campaignId,
        `${SCENE_CUT} A mesa pediu para mudar de assunto. Encerre a cena atual em uma frase neutra, sem descrever o que estava acontecendo, e nunca volte a esse tema. Se houver combate, chame end_combat. Passe o tempo ou mude de lugar e abra uma situação diferente, com todos a salvo. Não comente o pedido e não pergunte o motivo.`
      );
      await this.settleCombat(campaignId);
    });
  }

  /** A pausa pode ter chegado na vez de um inimigo: ao retomar, a luta segue de onde parou. */
  public resumeCombat(campaignId: string): void {
    if (this.db.getCombat(campaignId)?.active) this.runInBackground(campaignId, () => this.settleCombat(campaignId));
  }

  /** O Anfitrião força o próximo turno, mesmo com rolagem em aberto. Indefinido se não há combate ou o Mestre está narrando. */
  public forceNextTurn(campaignId: string) {
    if (this.scenes.has(campaignId)) return undefined;
    const next = this.world.nextCombatTurn(campaignId);
    if (!next) return undefined;
    const lost = !next.active && this.world.partyDown(campaignId);
    // Um ataque que ficou sem dado não pode cair na vez de outro.
    for (const r of this.db.listPendingDiceRequests(campaignId)) {
      if (r.attack && !r.resolved) this.db.saveDiceRequest({ ...r, resolved: true });
    }
    this.heldRolls.delete(campaignId);
    this.playedTurns.delete(campaignId);
    this.broadcastStateSync(campaignId);
    this.runInBackground(campaignId, () => (lost ? this.narrateDefeat(campaignId, []) : this.settleCombat(campaignId)));
    return next;
  }

  private setTyping(campaignId: string, on: boolean): void {
    if (on) this.writing.add(campaignId);
    else this.writing.delete(campaignId);
    this.io.to(`room:${campaignId}`).emit('gm:typing', on);
  }

  private runInBackground(campaignId: string, job: () => Promise<void>): void {
    this.runScene(campaignId, job).catch((err) => {
      console.error('[RoomManager] Falha ao resolver o combate:', err);
      this.io.to(`admin:${campaignId}`).emit('admin:error', (err as Error).message);
    });
  }

  /** Enfileira a cena: duas nunca correm juntas na mesma campanha e nenhuma é perdida. */
  private async runScene(campaignId: string, job: () => Promise<void>): Promise<void> {
    const previous = this.scenes.get(campaignId) ?? Promise.resolve();
    const scene = previous.catch(() => {}).then(job);
    this.scenes.set(campaignId, scene);
    try {
      await scene;
    } finally {
      if (this.scenes.get(campaignId) === scene) {
        this.scenes.delete(campaignId);
        if (this.turns.canRevert(campaignId) || this.failedScenes.has(campaignId)) this.broadcastStateSync(campaignId);
      }
    }
  }

  /** Uma chamada ao Mestre. Só deve ser usada dentro de runScene. */
  private async narrate(campaignId: string, promptHint?: string, secretPlayerId?: string): Promise<void> {
    // Limpa as opções antigas imediatamente para que sumam em todos os celulares enquanto o Mestre pensa
    this.db.updateCampaignMeta(campaignId, { suggestedActions: [] });
    this.broadcastStateSync(campaignId);
    this.setTyping(campaignId, true);
    this.failedScenes.delete(campaignId);

    try {
      const res = await this.ai.runGMTurn(campaignId, promptHint, secretPlayerId);
      if (res.error) {
        this.io.to(`admin:${campaignId}`).emit('admin:error', res.error);
        if (!res.narrationEvent) this.io.to(`room:${campaignId}`).emit('scene:draft', null);
        if (!res.narrationEvent) this.failedScenes.set(campaignId, { promptHint, secretPlayerId });
      }
      for (const { event, hero } of res.refused ?? []) {
        const teller = this.db.listCharacters(campaignId).find((c) => c.name === event.actorName)?.playerId;
        this.io.to(`player:${teller}`).emit('action:returned', { text: event.content.replace(TELLING, ''), reason: notYours(hero) });
      }
      growCompanions(this.db, this.world, campaignId);
      this.broadcastStateSync(campaignId);
      this.emitAdminXRay(campaignId);
    } finally {
      this.setTyping(campaignId, false);
    }
  }

  /** Teste pedido a quem não tem jogador na cadeira: o servidor rola e o Mestre reage junto com os dados dos outros. */
  private async rollForAbsent(campaignId: string): Promise<void> {
    const due = () => this.db.listPendingDiceRequests(campaignId).filter((r) => !r.resolved && playsItself(this.db, campaignId, r.targetPlayerId));
    for (let i = 0; i < 2 && due().length > 0; i++) {
      for (const r of due()) {
        try {
          const { result, event } = this.world.executePlayerRoll({ campaignId, playerId: r.targetPlayerId, requestId: r.id });
          this.io.to(`room:${campaignId}`).emit('event:new', event);
          this.heldRolls.set(campaignId, [
            ...(this.heldRolls.get(campaignId) ?? []),
            `${result.characterName} rolou ${result.die} para "${result.reason}": total ${result.total} (grau: ${result.degree}). Continue a narrativa reagindo ao resultado.`,
          ]);
        } catch {
          this.db.saveDiceRequest({ ...r, resolved: true });
        }
      }
      this.broadcastStateSync(campaignId);
      if (this.groupRolls(campaignId).length > 0) return;
      const held = this.heldRolls.get(campaignId) ?? [];
      this.heldRolls.delete(campaignId);
      if (held.length > 0) await this.narrate(campaignId, held.join('\n'));
    }
    for (const r of due()) this.db.saveDiceRequest({ ...r, resolved: true });
  }

  /** Quem autorizou e segue fora depois da espera passa a ser guiado pela IA, se ainda houver gente na mesa. */
  private coverLater(campaignId: string, playerId: string): void {
    const waits = () => {
      const { allowed, active } = this.db.getAbsence(campaignId);
      const players = this.db.listPlayers(campaignId);
      return allowed.includes(playerId) && !active.includes(playerId) && players.some((p) => p.online) && players.some((p) => p.id === playerId && !p.online);
    };
    if (!waits()) return;
    setTimeout(() => {
      try {
        const char = this.db.getCharacterByPlayerId(campaignId, playerId);
        if (!char || this.db.getCampaignById(campaignId)?.phase !== 'active' || !waits()) return;
        const absence = this.db.getAbsence(campaignId);
        this.db.saveAbsence(campaignId, { ...absence, active: [...absence.active, playerId] });
        this.db.addEvent({ campaignId, type: 'system', visibility: 'public', content: `Enquanto o jogador não volta, a IA cuida de ${char.name}, como combinado.` });
        this.broadcastStateSync(campaignId);
        this.runInBackground(campaignId, () => this.settleCombat(campaignId));
      } catch {
        // O servidor fechou durante a espera.
      }
    }, this.coverAfterMs).unref();
  }

  private endCover(campaignId: string, playerId: string): void {
    const absence = this.db.getAbsence(campaignId);
    if (!absence.active.includes(playerId)) return;
    this.db.saveAbsence(campaignId, { ...absence, active: absence.active.filter((id) => id !== playerId) });
    const name = this.db.getCharacterByPlayerId(campaignId, playerId)?.name;
    this.db.addEvent({ campaignId, type: 'system', visibility: 'public', content: `${name ?? 'O jogador'} está de volta às mãos do próprio jogador.` });
  }

  /** Em grupo, encerrar a história precisa do sim de todos que estão na mesa. */
  private proposeEnding(campaignId: string, playerId: string): void {
    const players = this.db.listPlayers(campaignId);
    const me = players.find((p) => p.id === playerId);
    if (!me || this.themeVotes.has(campaignId)) return;
    this.themeVotes.set(campaignId, {
      id: crypto.randomUUID(), initiatedByPlayerId: playerId, initiatedByName: me.name, approvals: [playerId], rejections: [], status: 'voting', purpose: 'ending',
    });
    this.db.addEvent({ campaignId, type: 'system', visibility: 'public', actorName: me.name, content: `${me.name} propôs encerrar a história. Todos precisam concordar.` });
    this.broadcastStateSync(campaignId);
  }

  /** Escreve o epílogo e fecha a mesa. Se a IA falhar, a história continua como estava. */
  private async endStory(campaignId: string): Promise<void> {
    await this.runScene(campaignId, async () => {
      const room = this.io.to(`room:${campaignId}`);
      if (this.db.getCampaignById(campaignId)?.phase !== 'active') return;
      if (this.db.getCombat(campaignId)?.active) {
        room.emit('error:message', 'Terminem a luta antes de encerrar a história.');
        this.broadcastStateSync(campaignId);
        return;
      }
      this.setTyping(campaignId, true);
      try {
        const ending = await writeEnding(this.db, this.ai, campaignId);
        this.turns.forget(campaignId);
        for (const r of this.db.listPendingDiceRequests(campaignId)) if (!r.resolved) this.db.saveDiceRequest({ ...r, resolved: true });
        this.heldRolls.delete(campaignId);
        this.failedScenes.delete(campaignId);
        this.explorationActed.get(campaignId)?.clear();
        this.db.saveEnding(campaignId, ending);
        this.db.updateCampaignMeta(campaignId, { phase: 'finished', currentScene: 'Epílogo', suggestedActions: [] });
        this.db.addEvent({ campaignId, type: 'narration', visibility: 'public', actorName: 'Mestre', content: ending.text });
        this.db.addEvent({ campaignId, type: 'system', visibility: 'public', content: 'Fim da história', metadata: { card: 'ending', detail: endingDetail(ending) } });
      } catch (err) {
        console.warn('[Epílogo]', err);
        room.emit('error:message', 'O Mestre não conseguiu escrever o fim agora. A história continua aberta; tente de novo.');
      } finally {
        this.setTyping(campaignId, false);
        this.broadcastStateSync(campaignId);
      }
    });
  }

  private turnKey(campaignId: string): string | undefined {
    const combat = this.db.getCombat(campaignId);
    return combat?.active ? `${combat.id}:${combat.round}:${combat.currentTurnIndex}` : undefined;
  }

  /** Rolagens em aberto de jogadores conectados; quem caiu não segura a mesa. */
  private awaitedRolls(campaignId: string) {
    const online = new Set(this.db.listPlayers(campaignId).filter((p) => p.online).map((p) => p.id));
    return this.db.listPendingDiceRequests(campaignId).filter((r) => !r.resolved && online.has(r.targetPlayerId));
  }

  /**
   * Leva o combate até a próxima decisão de um jogador. Um turno jogado só avança depois das rolagens que o Mestre
   * pediu, e apenas uma vez: se o próprio Mestre já o avançou, a chave do turno mudou. Só usar dentro de runScene.
   */
  private async settleCombat(campaignId: string, playedTurn?: string): Promise<void> {
    const fighting = Boolean(this.db.getCombat(campaignId)?.active);
    let played = playedTurn ?? this.playedTurns.get(campaignId);
    await this.rollForAbsent(campaignId);
    /** O que os aliados da IA fizeram e o Mestre ainda não contou. */
    let untold: string[] = [];
    let enemyTurns = this.db.getCombat(campaignId)?.initiativeOrder.length ?? 0;
    for (;;) {
      const key = this.turnKey(campaignId);
      // O golpe que abriu o combate ainda está no ar: ninguém age antes do dado.
      if (key && key !== played && this.awaitedRolls(campaignId).some((r) => r.attack)) return;
      if (key && key === played) {
        if (this.awaitedRolls(campaignId).length > 0) {
          this.playedTurns.set(campaignId, key);
          return;
        }
        this.world.nextCombatTurn(campaignId);
        this.broadcastStateSync(campaignId);
      }
      this.playedTurns.delete(campaignId);

      const combat = this.db.getCombat(campaignId);
      if (fighting && !combat?.active && this.world.partyDown(campaignId)) return this.narrateDefeat(campaignId, untold);
      const current = combat?.active ? combat.initiativeOrder[combat.currentTurnIndex] : undefined;
      const phase = this.db.getCampaignById(campaignId)?.phase;
      const goesOn = phase !== 'paused' && phase !== 'finished' && enemyTurns-- > 0;
      if (goesOn && current?.playerId && playsItself(this.db, campaignId, current.playerId)) {
        played = this.turnKey(campaignId);
        const done = playAutoTurn(this.db, this.world, campaignId, current.playerId);
        if (done) untold.push(done);
        this.broadcastStateSync(campaignId);
        continue;
      }
      const allies = untold.length ? `Antes disso, sem jogador na cadeira: ${untold.join(' ')} Já está registrado: conte em uma ou duas frases, sem números e sem chamar ferramenta para isso.` : '';
      untold = [];
      if (!goesOn || !combat || current?.kind !== 'enemy') {
        if (allies && phase === 'active') {
          await this.narrate(campaignId, `${allies}${current ? ` Agora é a vez de ${current.name}: pare aí e passe a palavra.` : ' A luta acabou: conte como o lugar fica.'}`);
        }
        return;
      }

      played = this.turnKey(campaignId);
      // O golpe deste inimigo já foi contado em uma cena desta rodada: outra cena só para ele repetiria o ataque.
      if (!allies && combat.struckIn?.[current.tokenId] === combat.round) continue;
      const foes = this.enemiesInARow(campaignId);
      await this.narrate(
        campaignId,
        (allies && `${allies}\n`) + (foes.length > 1
          ? `${ENEMY_TURN} Turno dos inimigos, nesta ordem: ${foes.map((f) => `"${f.name}"`).join(', ')} (Rodada ${combat.round} de combate). Cada um age uma vez. Chame as ferramentas de todos na mesma resposta e conte tudo em uma cena só, curta.`
          : `${ENEMY_TURN} Turno do inimigo "${current.name}" (Rodada ${combat.round} de combate). Execute a ação tática dele e descreva o resultado.`)
      );
      // Os colegas já agiram na mesma narração. Se o Mestre avançou o turno por conta própria, a chave mudou.
      if (this.turnKey(campaignId) !== played) continue;
      const acted = new Set(foes.slice(1).map((f) => f.tokenId));
      while (acted.size > 0) {
        const next = this.world.nextCombatTurn(campaignId);
        const entry = next?.active ? next.initiativeOrder[next.currentTurnIndex] : undefined;
        played = undefined;
        if (!entry || !acted.delete(entry.tokenId)) break;
        played = this.turnKey(campaignId);
        enemyTurns -= 1;
      }
    }
  }

  /** Ninguém do grupo ficou de pé. O Mestre conta o que vem depois, e quem sobreviveu acorda para a cena seguinte. */
  private async narrateDefeat(campaignId: string, untold: string[]): Promise<void> {
    this.playedTurns.delete(campaignId);
    const alive = this.db.listCharacters(campaignId).filter((c) => !c.conditions.includes('Morto'));
    if (this.db.getCampaignById(campaignId)?.phase === 'active') {
      await this.narrate(
        campaignId,
        [
          untold.join(' '),
          'O grupo inteiro caiu. Se havia luta, ela acabou: não há próximo ataque.',
          alive.length > 0
            ? `Ainda vivem: ${alive.map((c) => c.name).join(', ')}. Conte a derrota e o tempo que passa, e termine com eles acordando feridos em outra situação, com um preço claro: presos, roubados ou socorridos por alguém. O servidor já cuida dos pontos de vida.`
            : 'Ninguém sobreviveu. Conte o fim deles com respeito e o que o lugar guarda da história do grupo. Os jogadores vão trazer outros personagens.',
        ].filter(Boolean).join('\n')
      );
    }
    this.world.wakeSurvivors(campaignId);
    this.broadcastStateSync(campaignId);
  }

  /** Inimigos de pé que agem em sequência a partir do turno atual, sem virar a rodada. Até quatro por narração. */
  private enemiesInARow(campaignId: string) {
    const combat = this.db.getCombat(campaignId)!;
    const standing = new Set((this.db.getTacticalMap(campaignId)?.tokens ?? []).filter((t) => t.hpCurrent > 0).map((t) => t.id));
    const row: typeof combat.initiativeOrder = [];
    for (const entry of combat.initiativeOrder.slice(combat.currentTurnIndex)) {
      if (!standing.has(entry.tokenId) && row.length > 0) continue;
      if (entry.kind !== 'enemy' || row.length === 4) break;
      row.push(entry);
    }
    return row;
  }

  /** Quem a rodada espera: conectado, com ficha e de pé. Morto, caído ou ainda criando o herói não segura o grupo. */
  private ableToAct(campaignId: string) {
    const online = this.db.listPlayers(campaignId).filter((p) => p.online);
    const able = online.filter((p) => {
      const char = this.db.getCharacterByPlayerId(campaignId, p.id);
      return char && checkCharacterCanAct(char).ok;
    });
    return able.length > 0 ? able : online;
  }

  private advanceExplorationRound(campaignId: string): void {
    this.explorationRoundNum.set(campaignId, (this.explorationRoundNum.get(campaignId) ?? 1) + 1);
    this.world.applyBleedingRound(campaignId);
  }

  private getExplorationRoundState(campaignId: string): ExplorationRoundState | undefined {
    const combat = this.db.getCombat(campaignId);
    if (combat?.active) return undefined;
    const onlinePlayers = this.ableToAct(campaignId);
    const actedSet = this.explorationActed.get(campaignId) ?? new Set<string>();
    const actedPlayerIds = onlinePlayers.filter((p) => actedSet.has(p.id)).map((p) => p.id);
    const waitingForPlayerIds = onlinePlayers.filter((p) => !actedSet.has(p.id)).map((p) => p.id);
    return {
      roundNumber: this.explorationRoundNum.get(campaignId) ?? 1,
      actedPlayerIds,
      waitingForPlayerIds,
      totalOnlinePlayers: onlinePlayers.length,
    };
  }

  private async buildProjectedStatePayload(
    accessContext: AuthenticatedAccessContext
  ): Promise<Record<string, unknown> | undefined> {
    const view: PublicCampaignView | PlayerCampaignView | AdminCampaignView | undefined =
      await this.projector.projectView(accessContext);
    if (!view) return undefined;

    const campaignId = accessContext.campaignId;
    const cfg = this.db.getInternalAIConfig();

    const failed = this.failedScenes.get(campaignId);
    const baseMeta = {
      viewKind: view.viewKind,
      campaign: view.campaign,
      players: view.players,
      characters: view.characters, // DTOs projetados campo a campo (sem campos sensíveis de terceiros)
      events: view.events,
      pendingDiceRequests: view.pendingDiceRequests,
      pendingRolls: view.pendingDiceRequests,
      combat: view.combat,
      tacticalMap: view.tacticalMap,
      publicNpcs: view.publicNpcs,
      worldMap: view.worldMap,
      journal: view.journal,
      activeAIProvider: cfg.defaultProvider,
      showSuggestedActions: cfg.showSuggestedActions,
      tv: this.tvOf(campaignId),
      awaitedNames: this.groupRolls(campaignId).map((r) => r.targetCharacterName),
      themeVote: this.themeVotes.get(campaignId),
      explorationRound: this.getExplorationRoundState(campaignId),
      quests: this.db.getQuests(campaignId),
      gmNotes: this.db.getGmNotes(campaignId),
      worldFacts: factsFor(this.db.getWorldFacts(campaignId), view.viewKind === 'player' ? view.viewerPlayerId : undefined),
      comfortPause: this.db.isComfortPaused(campaignId),
      ending: this.db.getEnding(campaignId),
      absence: this.db.getAbsence(campaignId),
      canRevert: !this.scenes.has(campaignId) && this.turns.canRevert(campaignId),
      gmFailed: Boolean(failed) && !this.scenes.has(campaignId) && (!failed?.secretPlayerId || (view.viewKind === 'player' && view.viewerPlayerId === failed.secretPlayerId)),
    };

    if (view.viewKind === 'player') {
      const ownChar = this.db.getCharacterByPlayerId(campaignId, view.viewerPlayerId);
      return {
        ...baseMeta,
        myPlayerId: view.viewerPlayerId,
        ownCharacters: view.ownCharacters,
        myCharacter: ownChar,
      };
    }

    if (view.viewKind === 'admin') {
      return {
        ...baseMeta,
        myPlayerId: '',
        ...(view.secrets ? { secrets: view.secrets } : {}),
        ...(view.consistencyReport ? { consistencyReport: view.consistencyReport } : {}),
      };
    }

    return {
      ...baseMeta,
      gmNotes: [],
      worldFacts: [],
      myPlayerId: '',
    };
  }

  /** Marca um envio do estado para o fim desta volta: quem recebe só precisa do mais recente. */
  public broadcastStateSync(campaignId: string): void {
    if (this.pendingSyncs.has(campaignId)) return;
    this.pendingSyncs.add(campaignId);
    setImmediate(() => {
      this.pendingSyncs.delete(campaignId);
      this.emitProjectedBroadcast(campaignId).catch((err) => {
        // Com o banco fechado, o servidor está desligando e não há para quem enviar.
        if (this.db.db.isOpen) console.error('[Mesa] Falha ao enviar o estado:', err);
      });
    });
  }

  private async emitProjectedBroadcast(campaignId: string): Promise<void> {
    const listening = (room: string) => Boolean(this.io.sockets.adapter.rooms.get(room)?.size);
    for (const p of this.db.listPlayers(campaignId)) {
      if (!listening(`player:${p.id}`)) continue;
      const ownChar = this.db.getCharacterByPlayerId(campaignId, p.id);
      const playerCtx = AccessContextFactory.createPlayer({
        campaignId,
        playerId: p.id,
        controlledCharacterIds: ownChar ? [ownChar.id] : [],
      });
      const payload = await this.buildProjectedStatePayload(playerCtx);
      if (payload) {
        this.io.to(`player:${p.id}`).emit('state:sync', payload);
      }
    }

    if (this.tvOf(campaignId).connected) {
      const payload = await this.buildProjectedStatePayload(AccessContextFactory.createAnonymous(campaignId));
      if (payload) this.io.to(`tv:${campaignId}`).emit('state:sync', payload);
    }

    if (!listening(`admin:${campaignId}`)) return;
    const hostCtx = AccessContextFactory.createHost({
      campaignId,
      hostId: 'local-host',
      capabilities: ALL_HOST_CAMPAIGN_CAPABILITIES,
    });
    const adminPayload = await this.buildProjectedStatePayload(hostCtx);
    if (adminPayload) {
      this.io.to(`admin:${campaignId}`).emit('state:sync', adminPayload);
    }
  }

  public emitAdminXRay(campaignId: string): void {
    if (!this.io.sockets.adapter.rooms.get(`admin:${campaignId}`)?.size) return;
    const xray = this.world.getAdminXRay(campaignId);
    if (xray) {
      this.io.to(`admin:${campaignId}`).emit('xray:updated', xray);
    }
  }

  /** A mesa vai ser apagada: avisa quem está nela e solta tudo que existe só na memória. */
  public closeCampaign(campaignId: string): void {
    this.io.to(`room:${campaignId}`).emit('table:closed', 'O anfitrião apagou esta mesa.');
    this.io.in(`room:${campaignId}`).disconnectSockets(true);
    this.clearCampaignRuntimeState(campaignId);
  }

  /** Troca a história da mesa. Se a IA falhar, a atual continua inteira e o grupo pode pedir de novo. */
  private async changeStory(campaignId: string, ask: { mode: 'develop' | 'surprise'; baseIdea?: string; theme?: string }): Promise<void> {
    const room = this.io.to(`room:${campaignId}`);
    this.setTyping(campaignId, true);
    try {
      const premise = await generateCampaignPremise(this.db, this.ai, { ...ask, contentLimits: this.db.getCampaignById(campaignId)?.contentLimits });
      const roles = (await inventRoles(this.db, this.ai, { title: premise.title, theme: premise.theme, premise: premise.publicBriefing })) ?? defaultRoles(premise.theme);
      this.world.beginNewStory(campaignId, premise, roles);
      this.turns.forget(campaignId);
      this.playedTurns.delete(campaignId);
      this.heldRolls.delete(campaignId);
      this.failedScenes.delete(campaignId);
      this.themeVotes.delete(campaignId);
      this.explorationActed.delete(campaignId);
      this.explorationRoundNum.delete(campaignId);
      this.ai.clearCampaignState(campaignId);
      this.emitAdminXRay(campaignId);
      if (this.imageGen && premise.imagePrompt) {
        illustrateScene(
          this.db,
          this.imageGen,
          campaignId,
          async () => ({ prompt: premise.imagePrompt }),
          () => this.broadcastStateSync(campaignId)
        ).catch(() => {});
      }
    } catch (err) {
      console.warn('[Nova história]', err);
      room.emit('error:message', 'O Mestre não conseguiu criar a nova história agora. A atual continua como estava; tente de novo.');
    } finally {
      this.setTyping(campaignId, false);
      this.broadcastStateSync(campaignId);
    }
  }

  public clearCampaignRuntimeState(campaignId: string): void {
    this.scenes.delete(campaignId);
    this.writing.delete(campaignId);
    this.turns.forget(campaignId);
    this.playedTurns.delete(campaignId);
    this.heldRolls.delete(campaignId);
    this.failedScenes.delete(campaignId);
    this.themeVotes.delete(campaignId);
    this.explorationActed.delete(campaignId);
    this.explorationRoundNum.delete(campaignId);
    this.actionDeduplicator.clearCampaign(campaignId);
    this.ai.clearCampaignState(campaignId);
  }
}
