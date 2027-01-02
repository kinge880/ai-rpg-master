import { Readable } from 'node:stream';
import os from 'node:os';
import QRCode from 'qrcode';
import type { FastifyInstance } from 'fastify';
import type {
  AIProviderName,
  AttributeKey,
  CampaignPhase,
  ImageProviderName,
  MapNode,
  VoiceProviderName,
} from '@rpg/shared';
import {
  archetypesFor,
  defaultRoles,
  ATTRIBUTE_KEYS,
  ATTR_SCORE_MAX,
  ATTR_SCORE_MIN,
  POINT_BUY_TOTAL,
  scoreToModifier,
} from '@rpg/shared';
import { GameDatabase } from '../db/database.js';
import { WorldManager } from '../world/worldManager.js';
import { RoomManager } from '../rooms/roomManager.js';
import type { ImageGenerator } from '../media/imageGenerator.js';
import { illustrateScene } from '../media/sceneIllustrator.js';
import { voiceNarration } from '@rpg/shared';
import { inventRoles } from '../library/storyRoles.js';
import { narrationRequest } from '../ai/sceneDelivery.js';
import { resolveVisualStyle } from '../media/visualStyle.js';
import { buildFaithfulPortraitPrompt, describedLook } from '../media/portraitPrompt.js';
import { VoiceGenerator } from '../media/voiceGenerator.js';
import { localVoiceStatus, startLocalVoice } from '../media/localVoice.js';
import type { AIOrchestrator } from '../ai/orchestrator.js';
import { generateCampaignPremise } from '../ai/premiseGenerator.js';
import { HostGate, isLoopbackAddress, resolveAdminToken } from '../auth/adminAuth.js';
import { rateLimit } from '../net/rateLimit.js';
import type { WikiEngine } from '../wiki/wikiEngine.js';
import { cameFromOutside, type OutsideAccess } from '../net/outsideAccess.js';
import { getMemoryTelemetry } from '../memory/telemetry.js';

const TOO_MANY_PINS = 'PIN errado muitas vezes. Espere dez minutos, ou abra o painel no próprio computador do jogo.';

export function getLanIp(): string {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] ?? []) {
      if (net.family === 'IPv4' && !net.internal) {
        if (net.address.startsWith('192.168.') || net.address.startsWith('10.') || net.address.startsWith('172.')) {
          return net.address;
        }
      }
    }
  }
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] ?? []) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return '127.0.0.1';
}

export function registerApiRoutes(
  fastify: FastifyInstance,
  db: GameDatabase,
  world: WorldManager,
  rooms: RoomManager,
  port: number,
  imageGen?: ImageGenerator,
  ai?: AIOrchestrator,
  authOptions?: { gate?: HostGate; wiki?: WikiEngine; securePort?: () => number | undefined; outside?: OutsideAccess }
): void {
  const joinCode = async (roomCode: string) => {
    const joinUrl = `http://${getLanIp()}:${port}/play/${roomCode}`;
    const qrDataUrl = await QRCode.toDataURL(joinUrl, { margin: 2, width: 320, color: { dark: '#0b0d12', light: '#ffffff' } });
    return { joinUrl, roomCode, qrDataUrl };
  };
  const gate = authOptions?.gate ?? new HostGate(resolveAdminToken());
  // Rotas abertas aos jogadores: um aparelho só não pode gastar a cota de IA da casa.
  const fewAiRequests = { preHandler: rateLimit(30, 10 * 60_000) };

  fastify.addHook('onRequest', async (req, reply) => {
    // A rota encontrada, e não o texto do endereço: "/api/%61dmin" chega à mesma rota.
    const urlPath = req.routeOptions.url ?? req.url.split('?')[0];
    if (cameFromOutside(req.headers) && urlPath.startsWith('/api/admin')) {
      return reply.code(403).send({ error: 'O painel do anfitrião só abre na rede de casa.' });
    }
    if (!urlPath.startsWith('/api/admin/') || urlPath === '/api/admin/auth/verify') {
      return;
    }
    const rawHeader = req.headers['x-admin-token'];
    const authHeader = req.headers.authorization;
    const bearer =
      typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : undefined;
    const headerToken = (typeof rawHeader === 'string' ? rawHeader : undefined) || bearer;
    if (!gate.allows({ ip: req.ip, token: headerToken, headers: req.headers })) {
      const blocked = gate.isBlocked(req.ip);
      return reply.code(blocked ? 429 : 401).send({
        error: blocked ? TOO_MANY_PINS : 'Acesso administrativo restrito ao anfitrião. Informe o PIN de administrador.',
      });
    }
  });

  fastify.post('/api/admin/auth/verify', async (req, reply) => {
    const body = (req.body || {}) as { pin?: string };
    if (!gate.checkPin(String(body.pin ?? ''), req.ip)) {
      if (gate.isBlocked(req.ip)) return reply.code(429).send({ ok: false, error: TOO_MANY_PINS });
      return reply.code(401).send({ ok: false, error: 'PIN de administrador inválido.' });
    }
    return { ok: true };
  });

  fastify.get('/api/server-info', async (req) => {
    // Quem vem de fora já está em HTTPS e não precisa do endereço da rede de casa.
    if (cameFromOutside(req.headers)) return {};
    const lanIp = getLanIp();
    return {
      lanIp,
      port,
      baseUrl: `http://${lanIp}:${port}`,
      ...(authOptions?.securePort?.() ? { secureUrl: `https://${lanIp}:${authOptions.securePort()}` } : {}),
    };
  });

  // Só quem está sentado no computador do jogo vê o PIN para usar em outro aparelho.
  fastify.get('/api/admin/auth/pin', async (req) => (isLoopbackAddress(req.ip) ? { pin: gate.pin } : {}));

  fastify.get('/api/admin/outside', async () => authOptions?.outside?.status());
  fastify.post('/api/admin/outside', async (req) => {
    if ((req.body as { on?: boolean } | undefined)?.on === true) return authOptions?.outside?.open();
    authOptions?.outside?.close();
    return authOptions?.outside?.status();
  });

  // --- Admin: Campaigns ---
  fastify.get('/api/admin/campaigns', async () => {
    return db.listCampaigns();
  });

  fastify.post('/api/admin/campaigns', async (req) => {
    const body = (req.body || {}) as {
      title?: string;
      theme?: string;
      publicBriefing?: string;
      contentLimits?: string;
      worldBible?: string;
      openingScene?: string;
      openingNarration?: string;
      suggestedActions?: string[];
      imagePrompt?: string;
      mapNodes?: MapNode[];
    };
    const campaign = db.createCampaign({
      title: body.title?.trim() || 'Nova Aventura',
      theme: body.theme?.trim() || 'Fantasia Medieval',
      publicBriefing: body.publicBriefing?.trim() || '',
      contentLimits: body.contentLimits?.trim() || '',
    });

    const roles = await inventRoles(db, ai, { title: campaign.title, theme: campaign.theme, premise: campaign.publicBriefing ?? '' });
    db.saveRoles(campaign.id, roles ?? defaultRoles(campaign.theme));

    if (body.openingScene || body.suggestedActions?.length || body.imagePrompt) {
      db.updateCampaignMeta(campaign.id, {
        currentScene: body.openingScene || campaign.currentScene,
        suggestedActions: body.suggestedActions,
        sceneImagePrompt: body.imagePrompt,
        phase: body.openingNarration ? 'char_creation' : 'session_zero',
      });
    }
    if (body.worldBible) {
      db.updateCampaignSecrets(campaign.id, { worldBible: body.worldBible });
    }
    if (body.mapNodes?.length) {
      world.updateWorldMap({
        campaignId: campaign.id,
        addOrUpdateNodes: body.mapNodes,
        partyNodeId: body.mapNodes[0].id,
      });
    }
    if (body.openingNarration) {
      db.addEvent({
        campaignId: campaign.id,
        type: 'narration',
        visibility: 'public',
        actorName: 'Mestre',
        content: body.openingNarration,
      });
    }
    if (body.imagePrompt && imageGen) {
      const prompt = body.imagePrompt;
      illustrateScene(
        db,
        imageGen,
        campaign.id,
        async () => ({ prompt }),
        () => rooms.broadcastStateSync(campaign.id)
      ).catch(() => {});
    }

    return db.getCampaignById(campaign.id)!;
  });

  fastify.post('/api/admin/generate-premise', async (req, reply) => {
    if (!ai) return reply.code(500).send({ error: 'Orquestrador de IA não inicializado' });
    const body = (req.body || {}) as {
      mode?: 'develop' | 'surprise';
      title?: string;
      theme?: string;
      tone?: string;
      duration?: string;
      baseIdea?: string;
      contentLimits?: string;
    };
    try {
      return await generateCampaignPremise(db, ai, {
        mode: body.mode || 'develop',
        title: body.title,
        theme: body.theme,
        tone: body.tone,
        duration: body.duration,
        baseIdea: body.baseIdea,
        contentLimits: body.contentLimits,
      });
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  fastify.post('/api/admin/test-ai', async () => {
    if (!ai) return { ok: false, error: 'Orquestrador indisponível' };
    const cfg = db.getInternalAIConfig();
    const started = Date.now();
    try {
      const { provider, providerName } = ai.resolveProvider();
      const res = await provider.generate({
        model: cfg.masterModel,
        temperature: 0.1,
        signal: AbortSignal.timeout(30_000),
        messages: [
          { role: 'system', content: 'Responda apenas com: OK' },
          { role: 'user', content: 'Teste de conexão.' },
        ],
      });
      return {
        ok: true,
        provider: providerName,
        requestedProvider: cfg.defaultProvider,
        model: cfg.masterModel,
        latencyMs: Date.now() - started,
        reply: res.text.slice(0, 80),
      };
    } catch (err) {
      return {
        ok: false,
        provider: cfg.defaultProvider,
        requestedProvider: cfg.defaultProvider,
        model: cfg.masterModel,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  fastify.post('/api/admin/warmup', async () => {
    return ai
      ? ai.warmup()
      : { ok: false, latencyMs: 0, provider: 'none', error: 'AIOrchestrator não inicializado.' };
  });

  fastify.get('/api/admin/campaigns/:id/qrcode', async (req, reply) => {
    const { id } = req.params as { id: string };
    const campaign = db.getCampaignById(id);
    if (!campaign) return reply.code(404).send({ error: 'Campanha não encontrada' });

    return joinCode(campaign.roomCode);
  });

  fastify.get('/api/admin/campaigns/:id/xray', async (req, reply) => {
    const { id } = req.params as { id: string };
    const xray = world.getAdminXRay(id);
    if (!xray) return reply.code(404).send({ error: 'Campanha não encontrada' });
    return {
      ...xray,
      consistencyReport: ai?.getLastConsistencyReport(id) ?? null,
      memoryTelemetry: db.listMemoryTelemetry(id, 10),
      turns: db.listTurnTraces(id, 12),
    };
  });

  fastify.post('/api/admin/campaigns/:id/wiki/sync', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!authOptions?.wiki) {
      return reply.code(400).send({ error: 'WikiEngine não configurada neste servidor.' });
    }
    const camp = db.getCampaignById(id);
    if (!camp) return reply.code(404).send({ error: 'Campanha não encontrada' });
    return authOptions.wiki.syncCampaign(db, id);
  });

  fastify.get('/api/admin/campaigns/:id/wiki/index', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!authOptions?.wiki) {
      return reply.code(400).send({ error: 'WikiEngine não configurada neste servidor.' });
    }
    const camp = db.getCampaignById(id);
    if (!camp) return reply.code(404).send({ error: 'Campanha não encontrada' });
    const surgical = authOptions.wiki.buildSurgicalContext(db, id);
    return { campaignId: id, surgicalContext: surgical };
  });

  fastify.get('/api/admin/campaigns/:id/wiki/lint', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!authOptions?.wiki) {
      return reply.code(400).send({ error: 'WikiEngine não configurada neste servidor.' });
    }
    const camp = db.getCampaignById(id);
    if (!camp) return reply.code(404).send({ error: 'Campanha não encontrada' });
    return authOptions.wiki.lintCampaign(db, id);
  });

  fastify.delete('/api/admin/campaigns/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!db.getCampaignById(id)) return reply.code(404).send({ error: 'Campanha não encontrada' });
    rooms.closeCampaign(id);
    db.deleteCampaign(id);
    authOptions?.wiki?.removeCampaign(id);
    return { ok: true, id };
  });

  fastify.post('/api/admin/campaigns/:id/phase', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { phase } = (req.body || {}) as { phase: CampaignPhase };
    const campaign = db.getCampaignById(id);
    if (!campaign) return reply.code(404).send({ error: 'Campanha não encontrada' });
    // O fim tem caminho próprio, com epílogo; voltar a jogar apaga o destino escrito.
    if (!['session_zero', 'char_creation', 'active', 'paused'].includes(phase)) return reply.code(400).send({ error: 'Fase inválida.' });
    if (campaign.phase === 'finished') db.saveEnding(id, undefined);
    world.advancePhase(id, phase);
    rooms.broadcastStateSync(id);
    rooms.emitAdminXRay(id);
    if (phase === 'active') rooms.resumeCombat(id);
    return { ok: true, phase };
  });

  fastify.post('/api/admin/campaigns/:id/next-turn', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!db.getCombat(id)?.active) return reply.code(400).send({ error: 'Nenhum combate ativo' });
    const next = rooms.forceNextTurn(id);
    if (!next) return reply.code(409).send({ error: 'Aguarde o Mestre terminar a cena atual' });
    rooms.emitAdminXRay(id);
    return next;
  });

  // --- Admin: AI Config & Usage ---
  fastify.get('/api/admin/config', async () => {
    return db.getPublicAIConfig();
  });

  fastify.put('/api/admin/config', async (req) => {
    const body = (req.body || {}) as Partial<{
      defaultProvider: AIProviderName;
      masterModel: string;
      fastModel: string;
      openaiBaseUrl: string;
      nvidiaBaseUrl: string;
      openaiKey: string;
      geminiKey: string;
      anthropicKey: string;
      imageProvider: ImageProviderName;
      comfyuiUrl: string;
      comfyuiCheckpoint: string;
      voiceProvider: VoiceProviderName;
      voiceName: string;
      voiceRate: string;
      voiceStyle: string;
      showSuggestedActions: boolean;
      liveText: boolean;
    }>;

    // Espaço colado junto com a chave, o modelo ou o endereço faria a IA recusar todos os pedidos.
    const text = (key: keyof typeof body) => (typeof body[key] === 'string' ? (body[key] as string).trim() : undefined);
    const updates: Record<string, string> = {};
    for (const key of ['masterModel', 'fastModel', 'openaiBaseUrl', 'nvidiaBaseUrl', 'comfyuiUrl', 'comfyuiCheckpoint', 'voiceName', 'voiceRate', 'voiceStyle'] as const) {
      const value = text(key);
      if (value !== undefined) updates[key] = value;
    }
    // Vazio não apaga: a tela manda a chave só quando ela muda.
    for (const key of ['defaultProvider', 'openaiKey', 'geminiKey', 'anthropicKey', 'imageProvider', 'voiceProvider'] as const) {
      const value = text(key);
      if (value) updates[key] = value;
    }
    if (body.liveText !== undefined) updates.liveText = String(Boolean(body.liveText));
    if (body.showSuggestedActions !== undefined) updates.showSuggestedActions = String(Boolean(body.showSuggestedActions));

    db.updateAIConfig(updates);
    // Quem está jogando vê a mudança na hora, sem esperar a próxima cena.
    if (updates.showSuggestedActions) for (const c of db.listCampaigns()) rooms.broadcastStateSync(c.id);
    if (voiceNarration.enabled && updates.voiceProvider === 'local') startLocalVoice();
    return db.getPublicAIConfig();
  });

  fastify.get('/api/admin/voz-local', () => localVoiceStatus());

  fastify.get('/api/admin/comfyui/status', async () => {
    const cfg = db.getInternalAIConfig();
    if (!imageGen) return { online: false, checkpoints: [] };
    return imageGen.listComfyCheckpoints(cfg.comfyuiUrl);
  });

  fastify.post('/api/admin/test-image', async (req) => {
    const body = (req.body || {}) as { prompt?: string; kind?: 'scene' | 'portrait' };
    const cfg = db.getInternalAIConfig();
    if (!imageGen) return { url: null };
    const prompt =
      body.prompt || 'ancient stone archway with glowing blue runes in a dark misty forest, lone traveler with lantern';
    const url =
      body.kind === 'portrait'
        ? await imageGen.generateCharacterPortrait(prompt, cfg)
        : await imageGen.generateSceneImage(prompt, cfg);
    return { url };
  });

  fastify.get('/api/admin/gemini/models', async () => {
    const cfg = db.getInternalAIConfig();
    if (!cfg.geminiKey) {
      return { ok: false, models: [], error: 'Chave Gemini não configurada.' };
    }
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(cfg.geminiKey)}`
      );
      if (!res.ok) {
        return { ok: false, models: [], error: `Erro ${res.status} ao listar modelos.` };
      }
      const data = (await res.json()) as {
        models?: Array<{ name: string; displayName?: string; supportedGenerationMethods?: string[] }>;
      };
      const models = (data.models ?? [])
        .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => ({
          id: m.name.replace(/^models\//, ''),
          displayName: m.displayName || m.name.replace(/^models\//, ''),
        }));
      return { ok: true, models };
    } catch (err) {
      return { ok: false, models: [], error: err instanceof Error ? err.message : String(err) };
    }
  });

  // --- Admin: AI Key Pool (NVIDIA NIM Multi-Key Rotation) ---
  fastify.get('/api/admin/key-pool', async (req) => {
    const q = (req.query || {}) as { provider?: AIProviderName };
    return db.listPublicKeyPool(q.provider);
  });

  fastify.post('/api/admin/key-pool', async (req, reply) => {
    const body = (req.body || {}) as {
      provider?: AIProviderName;
      label?: string;
      keys?: string | string[];
    };
    const provider: AIProviderName = body.provider || 'nvidia';
    const rawList = Array.isArray(body.keys)
      ? body.keys
      : String(body.keys || '').split(/[\r\n,;]+/);
    const cleaned = rawList.map((k) => k.trim()).filter(Boolean);
    if (cleaned.length === 0) {
      return reply.code(400).send({ error: 'Informe pelo menos uma chave de API.' });
    }
    const existingCount = db.listKeyPool(provider).length;
    const added = cleaned
      .map((k, idx) =>
        db.addKeyToPool(provider, body.label || `Chave ${existingCount + idx + 1}`, k)
      )
      .filter(Boolean);
    return { addedCount: added.length, pool: db.listPublicKeyPool(provider) };
  });

  fastify.patch('/api/admin/key-pool/:id', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body || {}) as { active?: boolean };
    db.toggleKeyInPool(id, Boolean(body.active));
    return { ok: true, pool: db.listPublicKeyPool('nvidia') };
  });

  fastify.delete('/api/admin/key-pool/:id', async (req) => {
    const { id } = req.params as { id: string };
    db.removeKeyFromPool(id);
    return { ok: true, pool: db.listPublicKeyPool('nvidia') };
  });

  fastify.get('/api/admin/nvidia/models', async () => {
    const activeKeys = db.listKeyPool('nvidia').filter((k) => k.active);
    if (activeKeys.length === 0) {
      return { ok: false, models: [], error: 'Adicione pelo menos 1 chave NVIDIA NIM ao pool.' };
    }
    const base = (db.getInternalAIConfig().nvidiaBaseUrl || 'https://integrate.api.nvidia.com/v1').replace(/\/+$/, '');
    try {
      const res = await fetch(`${base}/models`, {
        headers: { Authorization: `Bearer ${activeKeys[0].apiKey}` },
      });
      if (!res.ok) {
        return { ok: false, models: [], error: `Erro ${res.status} ao listar modelos NIM.` };
      }
      const data = (await res.json()) as { data?: Array<{ id: string }> };
      const models = (data.data ?? [])
        .map((m) => m.id)
        .sort((a, b) => a.localeCompare(b));
      return { ok: true, models };
    } catch (err) {
      return { ok: false, models: [], error: err instanceof Error ? err.message : String(err) };
    }
  });

  fastify.get('/api/admin/usage', async () => {
    const { GlobalAdminAccessContextFactory, GLOBAL_CAPABILITIES } = await import('../auth/accessContext.js');
    const globalCtx = GlobalAdminAccessContextFactory.create({
      hostId: 'local-admin',
      capabilities: [GLOBAL_CAPABILITIES.READ_GLOBAL_USAGE_LOGS],
    });
    return db.listAIUsageLogs(globalCtx, 60);
  });

  // --- Public Room Join ---
  fastify.get('/api/rooms/:code/qrcode', async (req, reply) => {
    const campaign = db.getCampaignByRoomCode((req.params as { code: string }).code);
    if (!campaign) return reply.code(404).send({ error: 'Sala não encontrada' });
    return joinCode(campaign.roomCode);
  });

  fastify.get('/api/rooms/:code/info', async (req, reply) => {
    const { code } = req.params as { code: string };
    const campaign = db.getCampaignByRoomCode(code);
    if (!campaign) return reply.code(404).send({ error: 'Sala não encontrada' });
    return {
      id: campaign.id,
      roomCode: campaign.roomCode,
      title: campaign.title,
      theme: campaign.theme,
      phase: campaign.phase,
      playersCount: db.listPlayers(campaign.id).length,
    };
  });

  fastify.post('/api/rooms/:code/join', async (req, reply) => {
    const { code } = req.params as { code: string };
    const body = (req.body || {}) as { name?: string; existingToken?: string };
    const campaign = db.getCampaignByRoomCode(code);
    if (!campaign) return reply.code(404).send({ error: 'Sala não encontrada' });

    const name = String(body.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!body.existingToken && !name) {
      return reply.code(400).send({ error: 'Informe seu nome para entrar na sala.' });
    }

    const player = db.joinPlayer(campaign.id, name || 'Aventureiro', body.existingToken ? String(body.existingToken) : undefined);
    rooms.broadcastStateSync(campaign.id);
    return {
      campaignId: campaign.id,
      roomCode: campaign.roomCode,
      playerId: player.id,
      playerName: player.name,
      playerToken: player.sessionToken,
    };
  });

  // --- Portrait Preview Generation ---
  fastify.post('/api/ai/generate-portrait', fewAiRequests, async (req) => {
    const body = (req.body || {}) as {
      name?: string;
      race?: string;
      archetype?: string;
      appearance?: string;
      theme?: string;
      visualStyle?: string;
    };
    if (!imageGen) return { portraitUrl: null };
    const cfg = db.getInternalAIConfig();
    if (cfg.imageProvider === 'off') {
      return { portraitUrl: null, disabled: true };
    }
    const prompt = await buildFaithfulPortraitPrompt(body, ai, cfg);
    const portraitUrl = await imageGen.generateCharacterPortrait(prompt, cfg, {
      style: resolveVisualStyle(body.visualStyle, body.theme),
      appearance: describedLook(prompt, body) && body.appearance,
    });
    return { portraitUrl, promptUsed: prompt, ...(portraitUrl ? {} : { error: 'O gerador de imagens não entregou o retrato. O anfitrião pode conferir se ele está ligado.' }) };
  });

  // --- AI Build Suggestion (84 Points D20 SF) ---
  fastify.post('/api/ai/suggest-build', fewAiRequests, async (req, reply) => {
    const body = (req.body || {}) as {
      concept?: string;
      archetypeId?: string;
      theme?: string;
      campaignId?: string;
      publicBriefing?: string;
    };
    const campaign = body.campaignId ? db.getCampaignById(body.campaignId) : undefined;
    const effectiveTheme = body.theme || campaign?.theme || 'Fantasia';
    const effectiveBriefing = body.publicBriefing || campaign?.publicBriefing || '';
    const concept = (body.concept || '').trim();
    const archetypes = archetypesFor(campaign?.roles);
    const archetype = archetypes.find((a) => a.id === body.archetypeId) ?? archetypes[0];

    const clampScores = (raw: Partial<Record<AttributeKey, number>>): Record<AttributeKey, number> => {
      const scores: Record<AttributeKey, number> = { ...archetype.suggestedScores };
      for (const k of ATTRIBUTE_KEYS) {
        if (typeof raw[k] === 'number' && !Number.isNaN(raw[k])) {
          scores[k] = Math.max(ATTR_SCORE_MIN, Math.min(ATTR_SCORE_MAX, Math.round(raw[k]!)));
        }
      }
      // Adjust sum to exactly POINT_BUY_TOTAL (84)
      let sum = ATTRIBUTE_KEYS.reduce((acc, k) => acc + scores[k], 0);
      let guard = 0;
      while (sum !== POINT_BUY_TOTAL && guard < 100) {
        guard++;
        for (const k of ATTRIBUTE_KEYS) {
          if (sum === POINT_BUY_TOTAL) break;
          if (sum < POINT_BUY_TOTAL && scores[k] < ATTR_SCORE_MAX) {
            scores[k] += 1;
            sum += 1;
          } else if (sum > POINT_BUY_TOTAL && scores[k] > ATTR_SCORE_MIN) {
            scores[k] -= 1;
            sum -= 1;
          }
        }
      }
      return scores;
    };

    const buildFallback = () => {
      const lower = concept.toLowerCase();
      let scores: Record<AttributeKey, number> = { ...archetype.suggestedScores };
      let tacticalTip = `Foque no papel de ${archetype.name}, usando sua Defesa forte e suas perícias iniciais.`;

      if (lower.includes('furtiv') || lower.includes('arqueir') || lower.includes('ladino') || lower.includes('ninja')) {
        scores = { FOR: 10, DES: 18, CON: 12, INT: 14, SAB: 14, CAR: 16 };
        tacticalTip = 'Destreza 18 maximiza sua Defesa de Reflexos, Iniciativa, Furtividade e ataques rápidos.';
      } else if (lower.includes('mago') || lower.includes('arcan') || lower.includes('feitic') || lower.includes('ocult')) {
        scores = { FOR: 8, DES: 14, CON: 12, INT: 18, SAB: 16, CAR: 16 };
        tacticalTip = 'Inteligência 18 + Sabedoria 16 ampliam seus Pontos de Energia (PE), Concentração e Vontade.';
      } else if (lower.includes('tanque') || lower.includes('guerreir') || lower.includes('espada') || lower.includes('brut')) {
        scores = { FOR: 18, DES: 13, CON: 17, INT: 9, SAB: 13, CAR: 14 };
        tacticalTip = 'Força 18 e Constituição 17 garantem dano pesado, mais PV e alta Defesa de Fortitude.';
      } else if (lower.includes('medic') || lower.includes('curand') || lower.includes('diplom') || lower.includes('lider')) {
        scores = { FOR: 11, DES: 13, CON: 14, INT: 12, SAB: 18, CAR: 16 };
        tacticalTip = 'Sabedoria 18 facilita Tratar Ferimentos (CD 15) para estancar sangramentos e fortalece sua Vontade.';
      }

      scores = clampScores(scores);
      const explanations: Record<AttributeKey, string> = {
        FOR: `Força ${scores.FOR} (${scoreToModifier(scores.FOR) >= 0 ? '+' : ''}${scoreToModifier(scores.FOR)}): Define seu impacto em combate corpo a corpo, Escalar e Nadar.`,
        DES: `Destreza ${scores.DES} (${scoreToModifier(scores.DES) >= 0 ? '+' : ''}${scoreToModifier(scores.DES)}): Aumenta diretamente sua Defesa de Reflexos, Iniciativa e Furtividade.`,
        CON: `Constituição ${scores.CON} (${scoreToModifier(scores.CON) >= 0 ? '+' : ''}${scoreToModifier(scores.CON)}): Eleva seus Pontos de Vida máximos, Fortitude e o limite antes da morte.`,
        INT: `Inteligência ${scores.INT} (${scoreToModifier(scores.INT) >= 0 ? '+' : ''}${scoreToModifier(scores.INT)}): Ajuda em Investigação, Mecanismos (armadilhas) e Conhecimento.`,
        SAB: `Sabedoria ${scores.SAB} (${scoreToModifier(scores.SAB) >= 0 ? '+' : ''}${scoreToModifier(scores.SAB)}): Protege sua Defesa de Vontade e melhora Percepção e Tratar Ferimentos.`,
        CAR: `Carisma ${scores.CAR} (${scoreToModifier(scores.CAR) >= 0 ? '+' : ''}${scoreToModifier(scores.CAR)}): Potencializa Persuasão, Dissimulação e liderança com NPCs.`,
      };
      return { attributeScores: scores, explanations, tacticalTip, source: 'deterministic' };
    };

    if (ai) {
      try {
        const { provider, providerName } = ai.resolveProvider();
        if (providerName !== 'mock') {
          const cfg = db.getInternalAIConfig();
          const res = await provider.generate({
            model: cfg.fastModel || cfg.masterModel,
            temperature: 0.4,
            signal: AbortSignal.timeout(30_000),
            messages: [
              {
                role: 'system',
                content:
                  'Você é um especialista no sistema D20 Simplificado. Responda APENAS um JSON válido com: {"attributeScores":{"FOR":10,"DES":14,"CON":14,"INT":14,"SAB":16,"CAR":16},"explanations":{"FOR":"...","DES":"...","CON":"...","INT":"...","SAB":"...","CAR":"..."},"tacticalTip":"..."}. Regras obrigatórias: cada atributo entre 3 e 18, soma EXATA de 84 pontos, explicações curtas em Português para iniciantes.',
              },
              {
                role: 'user',
                content: `Arquétipo: ${archetype.name}. Tema da mesa: ${effectiveTheme}. Resumo da narrativa: ${effectiveBriefing || 'Aventura clássica'}. Conceito do jogador: ${concept || archetype.tagline}`,
              },
            ],
          });
          const jsonMatch = res.text.match(/\{[\s\S]*\}/);
          if (!jsonMatch) {
            return reply.code(502).send({ error: 'A IA não retornou JSON válido para a sugestão.' });
          }
          const parsed = JSON.parse(jsonMatch[0]) as {
            attributeScores?: Partial<Record<AttributeKey, number>>;
            explanations?: Partial<Record<AttributeKey, string>>;
            tacticalTip?: string;
          };
          if (parsed.attributeScores) {
            const scores = clampScores(parsed.attributeScores);
            const fallback = buildFallback();
            return {
              attributeScores: scores,
              explanations: { ...fallback.explanations, ...(parsed.explanations || {}) },
              tacticalTip: parsed.tacticalTip || fallback.tacticalTip,
              source: providerName,
            };
          }
        }
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return buildFallback();
  });

  // --- Full AI Character + Portrait Generation ---
  fastify.post('/api/ai/generate-character', fewAiRequests, async (req, reply) => {
    const body = (req.body || {}) as {
      campaignId?: string;
      theme?: string;
      publicBriefing?: string;
      idea?: string;
      playerName?: string;
    };

    const camp = body.campaignId ? db.getCampaignById(body.campaignId) : undefined;
    const effectiveTheme = body.theme || camp?.theme || 'Fantasia Sombria e Mistério';
    const archetypes = archetypesFor(camp?.roles);
    const effectiveBriefing = body.publicBriefing || camp?.publicBriefing || '';

    const normalizeScores84 = (raw: Partial<Record<AttributeKey, number>>, fallback: Record<AttributeKey, number>): Record<AttributeKey, number> => {
      const out = { ...fallback };
      for (const k of ATTRIBUTE_KEYS) {
        if (typeof raw[k] === 'number' && !Number.isNaN(raw[k])) {
          out[k] = Math.max(ATTR_SCORE_MIN, Math.min(ATTR_SCORE_MAX, Math.round(raw[k]!)));
        }
      }
      let sum = ATTRIBUTE_KEYS.reduce((acc, k) => acc + out[k], 0);
      let guard = 0;
      while (sum !== POINT_BUY_TOTAL && guard < 120) {
        guard++;
        const diff = POINT_BUY_TOTAL - sum;
        const step = diff > 0 ? 1 : -1;
        const sorted = [...ATTRIBUTE_KEYS].sort((a, b) => (diff > 0 ? out[a] - out[b] : out[b] - out[a]));
        const target = sorted.find((k) =>
          step > 0 ? out[k] < ATTR_SCORE_MAX : out[k] > ATTR_SCORE_MIN
        );
        if (!target) break;
        out[target] += step;
        sum += step;
      }
      return out;
    };

    const buildExplanations = (scores: Record<AttributeKey, number>): Record<AttributeKey, string> => ({
      FOR: `Força ${scores.FOR} (${scoreToModifier(scores.FOR) >= 0 ? '+' : ''}${scoreToModifier(scores.FOR)}): Combate corpo a corpo, escalada e esforço físico.`,
      DES: `Destreza ${scores.DES} (${scoreToModifier(scores.DES) >= 0 ? '+' : ''}${scoreToModifier(scores.DES)}): Reflexos, iniciativa, esquiva e furtividade.`,
      CON: `Constituição ${scores.CON} (${scoreToModifier(scores.CON) >= 0 ? '+' : ''}${scoreToModifier(scores.CON)}): Pontos de Vida máximos e resistência física.`,
      INT: `Inteligência ${scores.INT} (${scoreToModifier(scores.INT) >= 0 ? '+' : ''}${scoreToModifier(scores.INT)}): Investigação, armadilhas e conhecimento.`,
      SAB: `Sabedoria ${scores.SAB} (${scoreToModifier(scores.SAB) >= 0 ? '+' : ''}${scoreToModifier(scores.SAB)}): Percepção, Vontade e Tratar Ferimentos.`,
      CAR: `Carisma ${scores.CAR} (${scoreToModifier(scores.CAR) >= 0 ? '+' : ''}${scoreToModifier(scores.CAR)}): Persuasão, dissimulação e liderança.`,
    });

    let charData = {
      name: 'Kaelen Thorne',
      race: 'Humano',
      archetypeId: archetypes[0].id,
      appearance: 'homem jovem de porte ágil, olhos cinzentos atentos, cabelo castanho curto e casaco de viagem gasto pela chuva',
      backstory: `Antigo batedor de estradas que chegou atraído pelos boatos sobre ${effectiveTheme.toLowerCase()}.`,
      attributeScores: normalizeScores84(archetypes[0].suggestedScores, archetypes[0].suggestedScores),
      explanations: buildExplanations(archetypes[0].suggestedScores),
      tacticalTip: `Arquétipo ${archetypes[0].name} equilibrado para sobreviver e investigar.`,
    };

    const cfg = db.getInternalAIConfig();
    if (ai) {
      try {
        const { provider, providerName } = ai.resolveProvider();
        if (providerName !== 'mock') {
          const archList = archetypes.map((a) => `${a.id} (${a.name}: ${a.tagline})`).join('; ');
          const res = await provider.generate({
            model: cfg.fastModel || cfg.masterModel,
            temperature: 0.85,
            signal: AbortSignal.timeout(30_000),
            messages: [
              {
                role: 'system',
                content:
                  `Crie um personagem completo e original de RPG (D20 Simplificado, 84 pontos totais nos 6 atributos entre 3 e 18) em Português (Brasil) adequado à campanha.\n` +
                  `Arquétipos válidos: ${archList}.\n` +
                  `Responda APENAS com um JSON válido no formato:\n` +
                  `{"name":"...","race":"Humano, ou outro povo que exista no mundo desta campanha","archetypeId":"um_dos_ids_validos","appearance":"descrição física clara em PT-BR (altura, biotipo, cabelo, olhos, roupas)","backstory":"2 frases conectando o personagem ao tema sem spoilers","attributeScores":{"FOR":12,"DES":14,"CON":14,"INT":14,"SAB":16,"CAR":14},"explanations":{"FOR":"...","DES":"...","CON":"...","INT":"...","SAB":"...","CAR":"..."},"tacticalTip":"..."}`,
              },
              {
                role: 'user',
                content: `Tema: ${effectiveTheme}\nResumo público: ${effectiveBriefing || 'Aventura de RPG'}\nIdeia do jogador (opcional): ${body.idea || 'Livre — surpreenda com um personagem interessante'}`,
              },
            ],
          });

          const match = res.text.match(/\{[\s\S]*\}/);
          if (match) {
            const parsed = JSON.parse(match[0]) as Partial<typeof charData>;
            const matchedArch =
              archetypes.find((a) => a.id === parsed.archetypeId) ??
              archetypes[Math.floor(Math.random() * archetypes.length)];
            const normalized = normalizeScores84(
              parsed.attributeScores || {},
              matchedArch.suggestedScores
            );
            charData = {
              name: (parsed.name || 'Aventureiro').trim(),
              race: (parsed.race || 'Humano').trim(),
              archetypeId: matchedArch.id,
              appearance: (parsed.appearance || charData.appearance).trim(),
              backstory: (parsed.backstory || charData.backstory).trim(),
              attributeScores: normalized,
              explanations: { ...buildExplanations(normalized), ...(parsed.explanations || {}) },
              tacticalTip: (parsed.tacticalTip || `Arquétipo ${matchedArch.name} pronto para a campanha.`).trim(),
            };
          }
        }
      } catch (err) {
        return reply.code(502).send({
          error: err instanceof Error ? err.message : 'Erro ao gerar personagem com a IA.',
        });
      }
    }

    let portraitUrl: string | undefined;
    if (imageGen && cfg.imageProvider !== 'off') {
      const archObj = archetypes.find((a) => a.id === charData.archetypeId) ?? archetypes[0];
      const input = { name: charData.name, race: charData.race, archetype: archObj.name, appearance: charData.appearance, theme: effectiveTheme };
      const prompt = await buildFaithfulPortraitPrompt(input, ai, cfg);
      portraitUrl = await imageGen.generateCharacterPortrait(prompt, cfg, {
        style: resolveVisualStyle(camp?.visualStyle, effectiveTheme),
        appearance: describedLook(prompt, input) && charData.appearance,
      });
    }

    return {
      ...charData,
      portraitUrl,
    };
  });

  // --- Text-to-Speech (Narração por Voz do Mestre) ---
  // O mesmo gerador do Mestre: um pedido de áudio que já está em produção é acompanhado, não refeito.
  const voiceGen = ai?.voiceGen ?? new VoiceGenerator(imageGen?.getMediaDir());

  fastify.post('/api/tts/speak', { preHandler: rateLimit(60, 60_000) }, async (req, reply) => {
    const body = (req.body || {}) as {
      text?: string;
      campaignId?: string;
      voiceProvider?: VoiceProviderName;
      voiceName?: string;
      voiceStyle?: string;
      rate?: string;
    };
    const text = String(body.text ?? '').trim().slice(0, 6000);
    if (!text) {
      return reply.code(400).send({ error: 'Texto obrigatório para narração.' });
    }

    const cfg = db.getInternalAIConfig();
    const provider = body.voiceProvider || cfg.voiceProvider;
    if (!voiceNarration.enabled || provider === 'off') return { ok: false, mode: 'off' };
    if (provider === 'browser') return { ok: true, mode: 'browser' };

    const scene = body.campaignId ? narrationRequest(db, body.campaignId, text) : undefined;
    try {
      const job = voiceGen.start({
        ...scene,
        text,
        provider,
        geminiKey: cfg.geminiKey,
        voiceName: body.voiceName || cfg.voiceName,
        style: body.voiceStyle || cfg.voiceStyle,
        rate: body.rate || cfg.voiceRate,
      });
      return { ok: true, mode: 'audio', audioUrl: job.url };
    } catch {
      return reply.code(400).send({ error: 'Não há texto para narrar.' });
    }
  });

  // Toca enquanto é gerado: o primeiro trecho sai antes de a narração inteira ficar pronta.
  fastify.get<{ Params: { id: string } }>('/api/tts/stream/:id', async (req, reply) => {
    const job = voiceGen.get(req.params.id);
    if (!job || !(await job.firstAudio)) return reply.code(404).send({ error: 'Narração não disponível.' });
    reply.header('Cache-Control', 'no-store');
    reply.type('application/octet-stream');
    return reply.send(Readable.from(job.stream()));
  });
}
