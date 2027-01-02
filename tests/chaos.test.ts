import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { io, type Socket } from 'socket.io-client';
import { ARCHETYPES, type CampaignPublicState } from '@rpg/shared';
import { createAppServer, type AppServerInstance } from '../server/src/index.js';
import type { AIGenerateParams, AIToolDefinition } from '../server/src/ai/types.js';
import { renderBook } from '../server/src/library/book.js';
import { exportBackup, restoreBackup } from '../server/src/play/campaignBackup.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';

/**
 * Uma IA que usa as ferramentas ao acaso e jogadores que tocam em tudo, sempre com a mesma semente.
 * A mesa não pode perder a conta da vida, travar o turno nem guardar número inválido.
 * CHAOS_SEEDS=200 CHAOS_STEPS=60 roda uma bateria longa.
 */
const SEEDS = Number(process.env.CHAOS_SEEDS || 4);
const STEPS = Number(process.env.CHAOS_STEPS || 25);
const FIRST = Number(process.env.CHAOS_FIRST || 1);

const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

type Schema = { type?: string; enum?: unknown[]; properties?: Record<string, Schema>; required?: string[]; items?: Schema };
const NAMES = ['Ana', 'Bia', 'Goblin', 'Goblin 2', 'Lobo', 'Ninguém', 'ana'];
const WORDS = ['Poção de Cura', 'Espada Longa', 'Adaga', '1d6+1', '2d4', 'Ponte', 'Taverna', 'Aldric', 'Envenenado', 'Caído', 'Golpe', 'Goblin', 'node-a', 'node-b', ''];

let app: AppServerInstance;
let sockets: Socket[] = [];
afterEach(async () => {
  for (const s of sockets) s.close();
  sockets = [];
  await app.close();
  vi.restoreAllMocks();
});

const settle = async (id: string) => {
  const scenes = (app.rooms as unknown as { scenes: Map<string, Promise<void>> }).scenes;
  for (let quiet = 0, i = 0; quiet < 5; i++) {
    if (i > 2000) throw new Error('a cena nunca terminou');
    await new Promise((r) => setTimeout(r, 4));
    quiet = scenes.has(id) ? 0 : quiet + 1;
  }
};

for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
  it(`mesa ao acaso, semente ${seed}`, { timeout: 60_000 }, async () => {
    const r = random(seed);
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(r() * list.length)];
    const value = (s: Schema, key = ''): unknown => {
      if (r() < 0.03) return pick([null, '', -5, 1e9, 'x', [], {}]);
      if (s.enum) return pick(s.enum);
      if (s.type === 'object') return Object.fromEntries(Object.entries(s.properties ?? {}).filter(([k]) => s.required?.includes(k) || r() < 0.5).map(([k, v]) => [k, value(v, k)]));
      if (s.type === 'array') return Array.from({ length: Math.floor(r() * 4) }, () => value(s.items ?? { type: 'string' }, key));
      if (s.type === 'number' || s.type === 'integer') return pick([0, 1, 2, 3, 5, 8, 12, 20, -4, -15, 2.5]);
      if (s.type === 'boolean') return r() < 0.5;
      return /name|target|attacker|character|actor|player/i.test(key) ? pick(NAMES) : pick(WORDS);
    };
    const log: string[] = [];
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a) => {
      // Ferramenta chamada com dados sem sentido é recusada e registrada: é o esperado.
      if (!String(a[0]).startsWith('[Ferramenta ')) errors.push(a.map((x) => (x instanceof Error ? x.stack : String(x))).join(' '));
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(Math, 'random').mockImplementation(r);

    app = await createAppServer({ dbPath: ':memory:', serveStatic: false });
    app.db.updateAIConfig({ defaultProvider: 'mock', imageProvider: 'off', voiceProvider: 'off' });
    const generate = async (p: AIGenerateParams) => {
      if (r() < 0.05) throw new Error('IA fora do ar');
      const tools = p.tools ?? [];
      const calls = tools.length && p.messages.at(-1)?.role !== 'tool' ? Array.from({ length: Math.floor(r() * 4) }, () => (r() < 0.25 && tools.find((t) => t.name === 'start_combat' || t.name === 'resolve_attack')) || pick<AIToolDefinition>(tools)) : [];
      const toolCalls = calls.map((t, i) => ({ id: `c${i}`, name: t.name, arguments: value(t.parameters as Schema) as Record<string, unknown> }));
      for (const c of toolCalls) log.push(`IA ${c.name} ${JSON.stringify(c.arguments)}`);
      return { text: pick(['A ponte range sob os pés de vocês. O vento sopra frio entre as tábuas soltas. O que vocês fazem?', 'O goblin recua e rosna, com a lâmina erguida. A névoa cobre o rio. O que vocês fazem?']), toolCalls, inputTokens: 1, outputTokens: 1 };
    };
    vi.spyOn(app.ai, 'resolveProvider').mockReturnValue({ provider: { name: 'caos', generate }, providerName: 'mock' } as never);
    const id = app.db.createCampaign({ title: 'Caos' }).id;
    app.db.updateCampaignMeta(id, { playMode: seed % 4 === 0 ? 'story' : 'rpg' });
    app.db.updateCampaignMeta(id, { phase: 'active' });
    await app.fastify.listen({ port: 0, host: '127.0.0.1' });
    const base = `http://127.0.0.1:${(app.fastify.server.address() as AddressInfo).port}`;

    const seats = ['Ana', 'Bia'].map((name) => {
      const player = app.db.joinPlayer(id, name);
      app.db.saveCharacter(createCharacterFromInput({ campaignId: id, playerId: player.id, name, race: 'Humano', archetypeId: pick(ARCHETYPES).id }));
      return { name, player, socket: undefined as Socket | undefined, state: undefined as CampaignPublicState | undefined };
    });
    const join = async (s: (typeof seats)[number]) => {
      s.state = undefined;
      const socket = io(base, { auth: { campaignId: id, playerToken: s.player.sessionToken }, transports: ['websocket'], forceNew: true });
      sockets.push(socket);
      s.socket = socket;
      socket.on('state:sync', (state: CampaignPublicState) => (s.state = state));
      for (let i = 0; i < 500 && !s.state; i++) await new Promise((done) => setTimeout(done, 2));
    };
    for (const s of seats) await join(s);

    for (let step = 0; step < STEPS; step++) {
      const s = pick(seats);
      if (!s.socket?.connected) await join(s);
      const st = s.state!;
      const me = st.myCharacter;
      const foe = pick((st.combat?.initiativeOrder ?? []).filter((e) => e.kind === 'enemy').concat({ name: 'Goblin' } as never)).name;
      const open = (st.pendingRolls ?? []).filter((q) => !q.resolved);
      const moves: Array<[string, unknown?]> = [
        ['player:action', { text: pick([`Ataco ${foe}`, `Uso ${me?.abilities[0]?.name ?? 'Golpe'} em ${foe}`, 'Bebo a Poção de Cura', 'Converso com a guarda', 'Descanso um pouco', 'Procuro pistas']) }],
        ['player:pass_turn'], ['player:move_token', { x: Math.floor(r() * 12), y: Math.floor(r() * 12) }],
        ['player:set_stance', { stance: pick(['normal', 'defensive', 'total_defense']) }], ['player:resolve_round'],
        ['player:equip_item', { itemId: pick(me?.inventory ?? [])?.id }], ['player:drop_item', { itemId: pick(me?.inventory ?? [])?.id }],
        ['table:undo_turn'], ['table:retry_turn'], ['table:try_scene_again'], ['player:roll_dice', { die: 'd20' }],
        ['player:raise_attribute', { attribute: pick(['FOR', 'DES', 'CON']) }], ['table:add_companion', { name: 'Cão', archetypeId: ARCHETYPES[0].id }], ['table:remove_companion'],
        ['player:create_character', { name: pick(['Caio', 'Duda', 'Ana']), archetypeId: pick(ARCHETYPES).id, race: 'Humano' }],
        ...open.flatMap((q) => Array.from({ length: 6 }, () => ['player:roll_dice', { requestId: q.id }] as [string, unknown])),
      ];
      if (r() < 0.05) {
        log.push(`${s.name} sai`);
        s.socket!.close();
        s.socket = undefined;
      } else {
        // Às vezes dois ou três toques chegam juntos, com o Mestre ainda escrevendo.
        for (let burst = r() < 0.25 ? 3 : 1; burst > 0; burst--) {
          const [event, payload] = pick(moves);
          log.push(`${s.name} ${event} ${JSON.stringify(payload)}`);
          s.socket!.emit(event, payload);
        }
        if (r() < 0.06) {
          log.push('pausa e retomada');
          for (const phase of ['paused', 'active']) await app.fastify.inject({ method: 'POST', url: `/api/admin/campaigns/${id}/phase`, payload: { phase } });
        }
      }
      await settle(id);
      const trail = () => `passo ${step}\n${log.slice(-14).join('\n')}`;

      expect(errors, trail()).toEqual([]);
      const heroes = app.db.listCharacters(id);
      for (const c of heroes) {
        for (const n of [c.hpMax, c.peCurrent, c.peMax, c.gold, c.xp, c.level]) expect(Number.isInteger(n) && n >= 0, `${c.name} ${JSON.stringify([c.hpCurrent, c.hpMax, c.peCurrent, c.peMax, c.gold, c.xp, c.level])} ${trail()}`).toBe(true);
        expect(Number.isInteger(c.hpCurrent) && c.hpCurrent <= c.hpMax && c.hpCurrent >= (c.deathThreshold ?? -20), `vida ${c.hpCurrent} ${trail()}`).toBe(true);
        expect(c.peCurrent, trail()).toBeLessThanOrEqual(c.peMax);
        for (const i of c.inventory) expect(i.name && Number.isInteger(i.quantity) && i.quantity > 0, `${JSON.stringify(i)} ${trail()}`).toBeTruthy();
      }
      const map = app.db.getTacticalMap(id);
      for (const t of map?.tokens ?? []) expect(map!.tiles[t.y]?.[t.x], `${JSON.stringify(t)} ${trail()}`).toBeDefined();
      for (const n of app.db.getWorldMap(id)?.nodes ?? []) expect(Number.isFinite(n.x) && Number.isFinite(n.y) && Boolean(n.name), `${JSON.stringify(n)} ${trail()}`).toBe(true);
      const fight = app.db.getCombat(id);
      if (fight?.active) {
        const turn = fight.initiativeOrder[fight.currentTurnIndex];
        expect(turn, trail()).toBeDefined();
        for (const e of fight.initiativeOrder) expect(Number.isInteger(e.hpCurrent ?? 0), `${JSON.stringify(e)} ${trail()}`).toBe(true);
        const online = app.db.listPlayers(id).filter((p) => p.online).map((p) => p.id);
        const waiting = app.db.listPendingDiceRequests(id).some((q) => !q.resolved);
        const alive = heroes.filter((c) => online.includes(c.playerId) && c.hpCurrent > 0);
        if (online.length > 0 && alive.length > 0 && !waiting && !app.rooms['failedScenes'].has(id)) expect(turn.kind, `turno parado em ${turn.name} ${trail()}`).toBe('player');
      }
    }

    // O que sobrou da bagunça ainda vira livro, e volta igual de um backup.
    expect((await renderBook(app.db, id, {})).length).toBeGreaterThan(1000);
    const heroes = app.db.listCharacters(id).map((c) => [c.name, c.hpCurrent, c.gold, c.inventory.length]);
    const { campaign } = restoreBackup(app.db, JSON.parse(JSON.stringify(exportBackup(app.db, id, undefined))));
    expect(app.db.listCharacters(campaign.id).map((c) => [c.name, c.hpCurrent, c.gold, c.inventory.length])).toEqual(heroes);
  });
}
