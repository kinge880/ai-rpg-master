import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createAppServer } from '../../server/dist/index.js';
import { GameDatabase } from '../../server/dist/db/database.js';

const require = createRequire('file:///c:/Users/bruno/Desktop/rpg/package.json');
const { io: ioClient } = require('socket.io-client');

export function loadEnvKeysIntoDb(db) {
  const cfgUpdates = { defaultProvider: 'nvidia' };
  if (process.env.MASTER_MODEL) cfgUpdates.masterModel = process.env.MASTER_MODEL;
  if (process.env.FAST_MODEL) cfgUpdates.fastModel = process.env.FAST_MODEL;
  if (process.env.NVIDIA_BASE_URL) cfgUpdates.nvidiaBaseUrl = process.env.NVIDIA_BASE_URL;
  if (process.env.GEMINI_API_KEY) cfgUpdates.geminiKey = process.env.GEMINI_API_KEY;
  db.updateAIConfig(cfgUpdates);

  const nimKeysRaw = [];
  if (process.env.NVIDIA_API_KEY) nimKeysRaw.push(process.env.NVIDIA_API_KEY);
  if (process.env.NVIDIA_API_KEYS) nimKeysRaw.push(...process.env.NVIDIA_API_KEYS.split(/[,\n;]+/));
  for (let i = 1; i <= 6; i++) {
    const k = process.env[`NVIDIA_API_KEY_${i}`];
    if (k) nimKeysRaw.push(k);
  }
  nimKeysRaw.forEach((rawKey, idx) => {
    const clean = rawKey.trim();
    if (clean) db.addKeyToPool('nvidia', `NIM Chave ${idx + 1} (.env)`, clean);
  });
}

export async function connectPlayerSocket(baseUrl, campaignId, playerToken) {
  return new Promise((resolve, reject) => {
    const socket = ioClient(baseUrl, {
      auth: { campaignId, playerToken },
      transports: ['websocket'],
      reconnection: false,
    });
    const stateSyncs = [];
    const eventsNew = [];
    const errors = [];
    socket.on('state:sync', (s) => stateSyncs.push(s));
    socket.on('event:new', (ev) => eventsNew.push(ev));
    socket.on('error:message', (msg) => errors.push(msg));
    socket.once('connect', () => setTimeout(() => resolve({ socket, stateSyncs, eventsNew, errors }), 120));
    socket.once('connect_error', reject);
  });
}

export class GauntletHarness {
  constructor(mode = 'deterministic') {
    this.mode = mode;
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    this.dbPath = path.join(os.tmpdir(), `gauntlet-${stamp}.sqlite`);
    this.wikiDir = path.join(os.tmpdir(), `gauntlet-wiki-${stamp}`);
    this.adminToken = 'gauntlet-pin-khar-dum-2026';
    this.app = null;
    this.baseUrl = '';
    this.sockets = [];
    this.capturedPrompts = [];
    this.capturedResponses = [];
    this.scriptedHandler = null;
  }

  async boot() {
    fs.mkdirSync(this.wikiDir, { recursive: true });
    this.app = await createAppServer({
      dbPath: this.dbPath,
      wikiDir: this.wikiDir,
      serveStatic: false,
      port: 0,
      adminToken: this.adminToken,
      requireLocalAdminAuth: true,
    });

    if (this.mode === 'live') {
      loadEnvKeysIntoDb(this.app.db);
      const baseProvider = this.app.ai.resolveProvider('nvidia').provider;
      this.app.ai.registerCustomProvider('gauntlet-live-spy', {
        name: 'nvidia',
        generate: async (req) => {
          this.capturedPrompts.push(req.messages);
          const res = await baseProvider.generate(req);
          this.capturedResponses.push(res);
          return res;
        },
      });
      this.app.db.updateAIConfig({ defaultProvider: 'gauntlet-live-spy' });
    } else {
      this.app.ai.registerCustomProvider('gauntlet-sim', {
        name: 'gauntlet-sim',
        generate: async (req) => {
          this.capturedPrompts.push(req.messages);
          const res = this.scriptedHandler
            ? await this.scriptedHandler(req)
            : {
                text: 'A fortaleza silencia sob a neve de Khar-Dûm. O que vocês fazem?',
                toolCalls: [],
                inputTokens: 450,
                outputTokens: 30,
              };
          this.capturedResponses.push(res);
          return res;
        },
      });
      this.app.db.updateAIConfig({ defaultProvider: 'gauntlet-sim' });
    }

    await this.app.fastify.listen({ host: '127.0.0.1', port: 0 });
    const addr = this.app.fastify.server.address();
    this.baseUrl = `http://127.0.0.1:${addr.port}`;
    return this.app;
  }

  async connectParty(campaignId, players) {
    this.disconnectAll();
    const map = {};
    for (const [key, p] of Object.entries(players)) {
      map[key] = await connectPlayerSocket(this.baseUrl, campaignId, p.sessionToken);
      this.sockets.push(map[key]);
    }
    return map;
  }

  disconnectAll() {
    for (const s of this.sockets) {
      try {
        s.socket.disconnect();
      } catch {
        // ignore
      }
    }
    this.sockets = [];
  }

  async restart(campaignId, players) {
    this.disconnectAll();
    if (this.app) {
      await this.app.close();
      this.app = null;
    }
    await this.boot();
    if (campaignId && players) {
      return this.connectParty(campaignId, players);
    }
    return {};
  }

  reopenRawDb() {
    const { DatabaseSync } = require('node:sqlite');
    const raw = new DatabaseSync(this.dbPath, { readOnly: true });
    return {
      getCharacterById: (campaignId, id) => {
        const row = raw.prepare('SELECT data_json FROM characters WHERE campaign_id = ? AND id = ?').get(campaignId, id);
        return row ? JSON.parse(row.data_json) : undefined;
      },
      close: () => raw.close(),
    };
  }

  async cleanup() {
    this.disconnectAll();
    if (this.app) {
      try {
        await this.app.close();
      } catch {
        // ignore
      }
      this.app = null;
    }
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.rmSync(`${this.dbPath}${suffix}`, { force: true });
      } catch {
        // ignore
      }
    }
    try {
      fs.rmSync(this.wikiDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}
