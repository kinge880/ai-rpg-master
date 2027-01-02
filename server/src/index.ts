import fs from 'node:fs';
import type https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { MeaningIndex, loadEmbedder } from './memory/meaning.js';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import compress from '@fastify/compress';
import fastifyStatic from '@fastify/static';
import { Server as SocketIOServer } from 'socket.io';
import { GameDatabase } from './db/database.js';
import { WorldManager } from './world/worldManager.js';
import { AIOrchestrator } from './ai/orchestrator.js';
import { RoomManager } from './rooms/roomManager.js';
import { cameFromOutside, OutsideAccess } from './net/outsideAccess.js';
import { createLocalHttps } from './net/localHttps.js';
import { getLanIp, registerApiRoutes } from './routes/api.js';
import { registerLibraryRoutes } from './routes/library.js';
import { dressWaitingTables } from './library/startStory.js';
import { StoryStore } from './library/storyStore.js';
import { ImageGenerator } from './media/imageGenerator.js';
import { voiceNarration } from '@rpg/shared';
import { isLocalVoiceInstalled, startLocalVoice } from './media/localVoice.js';
import { HostGate, isForeignPage, resolveAdminToken } from './auth/adminAuth.js';
import { WikiEngine } from './wiki/wikiEngine.js';

export interface AppServerInstance {
  fastify: ReturnType<typeof Fastify>;
  io: SocketIOServer;
  db: GameDatabase;
  world: WorldManager;
  ai: AIOrchestrator;
  rooms: RoomManager;
  wiki?: WikiEngine;
  adminToken: string;
  /** Abre a porta segura, que o microfone do celular exige. */
  listenHttps: (port: number) => Promise<boolean>;
  outside: OutsideAccess;
  close: () => Promise<void>;
}

export async function createAppServer(options?: {
  dbPath?: string;
  port?: number;
  serveStatic?: boolean;
  adminToken?: string;
  requireLocalAdminAuth?: boolean;
  wikiDir?: string;
}): Promise<AppServerInstance> {
  const port = options?.port ?? Number(process.env.PORT || 3000);
  const db = new GameDatabase(options?.dbPath);
  const adminToken = resolveAdminToken(options?.adminToken, db.dbPath === ':memory:' ? undefined : path.dirname(db.dbPath));
  const gate = new HostGate(adminToken, options?.requireLocalAdminAuth);
  const fastify = Fastify({ logger: false });
  await fastify.register(compress, { encodings: ['gzip'] });
  fastify.addHook('onRequest', async (req, reply) => {
    if (!cameFromOutside(req.headers) && isForeignPage(req.headers)) return reply.code(403).send({ error: 'Pedido recusado: veio de outro site.' });
  });

  // Sem isto a tela mostraria "Internal Server Error", em inglês e sem dizer o que fazer.
  fastify.setErrorHandler((err: { statusCode?: number }, req, reply) => {
    const status = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    if (status >= 500) console.error(`[Servidor] Falha em ${req.method} ${req.url.split('?')[0]}:`, err);
    const error = status === 413 ? 'O arquivo é grande demais.' : status < 500 ? 'O servidor não entendeu este pedido.' : 'O servidor não conseguiu concluir o pedido.';
    return reply.code(status).send({ error });
  });

  const world = new WorldManager(db);
  const imageGen = new ImageGenerator();
  const wikiBaseDir =
    options?.wikiDir ??
    (options?.dbPath === ':memory:' ? undefined : path.resolve(process.cwd(), 'mundo'));
  const wiki = wikiBaseDir ? new WikiEngine(wikiBaseDir) : undefined;
  wiki?.ensureBaseRules();

  const io = new SocketIOServer(fastify.server, {
    // Sem isto, cada aparelho recebe o estado inteiro da mesa por extenso a cada ação.
    perMessageDeflate: { threshold: 1024 },
    allowRequest: (req, done) => done(null, cameFromOutside(req.headers) || !isForeignPage(req.headers)),
  });

  let rooms: RoomManager;
  const ai = new AIOrchestrator(
    db,
    world,
    imageGen,
    (campaignId) => {
      rooms?.broadcastStateSync(campaignId);
    },
    wiki
  );

  rooms = new RoomManager(io, db, world, ai, imageGen, {
    gate,
  });
  const secure: { port?: number; server?: https.Server } = {};
  const outside = new OutsideAccess(fastify, (server) => void io.attach(server));
  registerApiRoutes(fastify, db, world, rooms, port, imageGen, ai, {
    gate,
    securePort: () => secure.port,
    outside,
    wiki,
  });

  const library = new StoryStore(
    db.dbPath === ':memory:' ? undefined : path.join(path.dirname(db.dbPath), 'biblioteca.json')
  );
  dressWaitingTables(db, library);
  registerLibraryRoutes(fastify, { db, store: library, rooms, ai, imageGen });

  await fastify.register(fastifyStatic, {
    root: imageGen.getMediaDir(),
    prefix: '/media/',
    decorateReply: false,
  });

  if (options?.serveStatic !== false) {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const clientDist = path.resolve(__dirname, '../../client/dist');
    if (fs.existsSync(clientDist)) {
      await fastify.register(fastifyStatic, {
        root: clientDist,
        prefix: '/',
      });

      fastify.setNotFoundHandler((req, reply) => {
        if (req.url.startsWith('/api/')) {
          return reply.code(404).send({ error: 'Rota não encontrada' });
        }
        return reply.sendFile('index.html');
      });
    }
  }

  return {
    fastify,
    io,
    db,
    world,
    ai,
    rooms,
    wiki,
    adminToken,
    outside,
    listenHttps: async (securePort) => {
      const dir = db.dbPath === ':memory:' ? fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-https-')) : path.dirname(db.dbPath);
      const server = await createLocalHttps(fastify, getLanIp(), path.join(dir, 'certificado-local.json'));
      if (!server) return false;
      const open = await new Promise<boolean>((resolve) => {
        server.once('error', () => resolve(false));
        server.listen(securePort, '0.0.0.0', () => resolve(true));
      });
      if (!open) return false;
      io.attach(server);
      secure.server = server;
      secure.port = (server.address() as AddressInfo).port;
      return true;
    },
    close: async () => {
      outside.close();
      secure.server?.closeAllConnections();
      secure.server?.close();
      await io.close();
      await fastify.close();
      db.close();
    },
  };
}

function gpuMemoryMb(): number {
  try {
    return Number(execFileSync('nvidia-smi', ['--query-gpu=memory.total', '--format=csv,noheader,nounits'], { encoding: 'utf8', timeout: 5000 }).split('\n')[0]);
  } catch {
    return 0;
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

function loadDotEnv(): Record<string, string> {
  const envPath = path.resolve(process.cwd(), '.env');
  const loaded: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return loaded;
  const raw = fs.readFileSync(envPath, 'utf-8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (key && val) {
      loaded[key] = val;
      if (!process.env[key]) process.env[key] = val;
    }
  }
  return loaded;
}

if (isDirectRun) {
  const envVars = loadDotEnv();
  const port = Number(process.env.PORT || 3000);
  createAppServer({ port }).then(async (app) => {
    // Último recurso: uma falha que ninguém tratou vira registro, e as mesas continuam abertas.
    process.on('unhandledRejection', (err) => console.error('[Servidor] Falha não tratada:', err));
    process.on('uncaughtException', (err) => console.error('[Servidor] Falha não tratada:', err));

    // Sync .env AI & image settings into SQLite config if provided
    const cfgUpdates: Record<string, string> = {};
    if (envVars.DEFAULT_AI_PROVIDER) cfgUpdates.defaultProvider = envVars.DEFAULT_AI_PROVIDER;
    if (envVars.MASTER_MODEL) cfgUpdates.masterModel = envVars.MASTER_MODEL;
    if (envVars.FAST_MODEL) cfgUpdates.fastModel = envVars.FAST_MODEL;
    if (envVars.GEMINI_API_KEY) cfgUpdates.geminiKey = envVars.GEMINI_API_KEY;
    if (envVars.ANTHROPIC_API_KEY) cfgUpdates.anthropicKey = envVars.ANTHROPIC_API_KEY;
    if (envVars.OPENAI_API_KEY) cfgUpdates.openaiKey = envVars.OPENAI_API_KEY;
    if (envVars.OPENAI_BASE_URL) cfgUpdates.openaiBaseUrl = envVars.OPENAI_BASE_URL;
    if (envVars.NVIDIA_BASE_URL) cfgUpdates.nvidiaBaseUrl = envVars.NVIDIA_BASE_URL;
    if (envVars.IMAGE_PROVIDER) cfgUpdates.imageProvider = envVars.IMAGE_PROVIDER;
    if (envVars.COMFYUI_URL) cfgUpdates.comfyuiUrl = envVars.COMFYUI_URL;
    if (envVars.COMFYUI_CHECKPOINT) cfgUpdates.comfyuiCheckpoint = envVars.COMFYUI_CHECKPOINT;
    if (Object.keys(cfgUpdates).length > 0) {
      app.db.updateAIConfig(cfgUpdates);
    }

    // Load NVIDIA NIM rotation key pool from .env (NVIDIA_API_KEY, NVIDIA_API_KEYS or NVIDIA_API_KEY_1..6)
    const nimKeysRaw: string[] = [];
    if (envVars.NVIDIA_API_KEY) {
      nimKeysRaw.push(envVars.NVIDIA_API_KEY);
    }
    if (envVars.NVIDIA_API_KEYS) {
      nimKeysRaw.push(...envVars.NVIDIA_API_KEYS.split(/[,\n;]+/));
    }
    for (let i = 1; i <= 6; i++) {
      const k = envVars[`NVIDIA_API_KEY_${i}`];
      if (k) nimKeysRaw.push(k);
    }
    nimKeysRaw.forEach((rawKey, idx) => {
      const clean = rawKey.trim();
      if (clean) {
        app.db.addKeyToPool('nvidia', `NIM Chave ${idx + 1} (.env)`, clean);
      }
    });

    // Auto-start ComfyUI in background if COMFYUI_START_CMD is set and ComfyUI is offline
    const comfyCmd = envVars.COMFYUI_START_CMD || process.env.COMFYUI_START_CMD;
    if (comfyCmd) {
      const comfyUrl = app.db.getInternalAIConfig().comfyuiUrl;
      const imgGen = new ImageGenerator();
      const status = await imgGen.listComfyCheckpoints(comfyUrl);
      if (!status.online) {
        console.log(`[Boot] Iniciando ComfyUI em background: ${comfyCmd}`);
        const child = spawn(comfyCmd, [], { detached: true, stdio: 'ignore', shell: true });
        child.unref();
      }
    }

    const imageCfg = app.db.getInternalAIConfig();
    if (imageCfg.imageProvider === 'comfyui') void new ImageGenerator().warmUpComfy(imageCfg);

    // Medido em uma RTX 3060 de 12 GB: a voz ocupa cerca de 6 GB e, com o ComfyUI aberto, uma imagem passou de 3 s para mais de 2 minutos.
    const roomForBoth = imageCfg.imageProvider !== 'comfyui' || gpuMemoryMb() >= 16_000;
    const localVoice = voiceNarration.enabled && isLocalVoiceInstalled();
    if (localVoice && !roomForBoth) console.log('[Voz] A placa não comporta voz e imagens juntas: a voz vem da internet enquanto o ComfyUI estiver ligado.');
    if (localVoice && roomForBoth) {
      app.db.adoptLocalVoice();
      if (app.db.getInternalAIConfig().voiceProvider === 'local') startLocalVoice();
    }

    if (app.db.listCampaigns().length === 0) {
      const starter = app.db.createCampaign({
        title: 'Crônicas de Valenmoor — Teste',
        theme: 'Fantasia Sombria e Mistério',
        publicBriefing:
          'Uma vila fronteiriça cercada por neblina eterna guarda segredos sob sua antiga capela. Vocês chegam ao cair da noite buscando respostas — e sobrevivência.',
      });
      app.db.updateCampaignMeta(starter.id, {
        currentScene: 'Capítulo I · A Vila de Cinza-Bruma',
        suggestedActions: [
          'Explorar a praça central e examinar o poço antigo',
          'Bater na porta iluminada da Taverna da Brasa Fria',
          'Procurar pistas ou pegadas recentes na neblina',
        ],
      });
      app.db.addEvent({
        campaignId: starter.id,
        type: 'narration',
        visibility: 'public',
        actorName: 'Mestre',
        content:
          'A neblina envolve a praça de Cinza-Bruma enquanto o sino da capela badala uma única vez ao longe. As janelas estão trancadas, exceto a da taverna ao norte.\n\nO que vocês fazem?',
      });
    }

    if (app.wiki) {
      for (const camp of app.db.listCampaigns()) {
        try {
          app.wiki.syncCampaign(app.db, camp.id);
        } catch {
          // Non-fatal
        }
      }
    }

    await app.fastify.listen({ host: '0.0.0.0', port });
    // Não segura a abertura do servidor: até o modelo carregar, vale a busca por palavras.
    void loadEmbedder(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../memory-model'))
      .then((embed) => {
        if (!embed) return;
        app.ai.useMeaning(new MeaningIndex(app.db, embed, path.join(path.dirname(app.db.dbPath), 'sentido.db')));
        console.log('  Memória por sentido:       ligada');
      })
      .catch((err) => console.warn('[Memória] O modelo de busca por sentido não abriu. O jogo segue com a busca por palavras:', err instanceof Error ? err.message : err));
    const securePort = Number(process.env.HTTPS_PORT || port + 443);
    const secure = securePort > 0 && (await app.listenHttps(securePort));
    const lanIp = getLanIp();
    const activeCfg = app.db.getPublicAIConfig();
    console.log('\n==================================================');
    console.log('  AI RPG MASTER — Servidor Iniciado!');
    console.log(`  IA Ativa: ${activeCfg.defaultProvider.toUpperCase()} (${activeCfg.masterModel})`);
    console.log(`  Imagens:  ${activeCfg.imageProvider.toUpperCase()}`);
    console.log(`  Painel do Anfitrião (PC):  http://localhost:${port}/admin`);
    console.log(`  PIN do anfitrião:          ${app.adminToken} (só em outro aparelho)`);
    console.log(`  Biblioteca de Histórias:   http://localhost:${port}/`);
    console.log(`  Acesso Celulares (Wi-Fi):  http://${lanIp}:${port}`);
    console.log(`  Tela da TV:                http://${lanIp}:${port}/tv`);
    if (secure) console.log(`  Microfone no celular:      https://${lanIp}:${securePort} (aviso de segurança na primeira vez)`);
    console.log('==================================================\n');
  }).catch((err: NodeJS.ErrnoException) => {
    console.error(err.code === 'EADDRINUSE' ? `A porta ${port} já está em uso. Feche o outro servidor ou mude PORT no arquivo .env.` : err);
    process.exit(1);
  });
}
