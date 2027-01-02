import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { io, type Socket } from 'socket.io-client';
import type { CampaignPublicState } from '@rpg/shared';
import { HostGate, isForeignPage, resolveAdminToken } from '../server/src/auth/adminAuth.js';
import { executeGMTool } from '../server/src/ai/tools.js';
import { createAppServer, type AppServerInstance } from '../server/src/index.js';
import { applyHpChange, applyXpChange, createCharacterFromInput } from '../server/src/engine/rules.js';
import { compileGMContext } from '../server/src/memory/contextCompiler.js';

const until = async (ok: () => unknown, what: string) => {
  for (let i = 0; i < 300; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Não aconteceu: ${what}`);
};
const pause = (ms = 60) => new Promise((r) => setTimeout(r, ms));

describe('a mesa aguenta falhas', () => {
  let app: AppServerInstance;
  let id: string;
  let base: string;
  let sockets: Socket[];

  const connect = async (token: string) => {
    const socket = io(base, { auth: { campaignId: id, playerToken: token }, transports: ['websocket'], forceNew: true });
    sockets.push(socket);
    const seen = { state: undefined as CampaignPublicState | undefined, errors: [] as string[], syncs: 0, closed: '' };
    socket.on('state:sync', (s: CampaignPublicState) => ((seen.state = s), seen.syncs++));
    socket.on('error:message', (m: string) => seen.errors.push(m));
    socket.on('table:closed', (m: string) => (seen.closed = m));
    await until(() => seen.state, 'conexão');
    return { socket, seen };
  };
  const seat = async (name: string, withHero = true) => {
    const player = app.db.joinPlayer(id, name);
    if (withHero) app.db.saveCharacter(createCharacterFromInput({ campaignId: id, playerId: player.id, name, race: 'Humano', archetypeId: 'guardian' }));
    return { player, token: player.sessionToken, ...(await connect(player.sessionToken)) };
  };
  const hero = (playerId: string) => app.db.getCharacterByPlayerId(id, playerId)!;
  const online = (playerId: string) => app.db.listPlayers(id).find((p) => p.id === playerId)!.online;
  const fight = () => app.world.startCombat({ campaignId: id, mapTitle: 'Ponte', enemies: [{ name: 'Goblin', hp: 30, defense: 12 }] });
  const giveTurn = (kind: 'player' | 'enemy') => {
    const combat = app.db.getCombat(id)!;
    app.db.saveCombat(id, { ...combat, currentTurnIndex: combat.initiativeOrder.findIndex((e) => e.kind === kind) });
  };

  beforeEach(async () => {
    app = await createAppServer({ dbPath: ':memory:', serveStatic: false });
    app.db.updateAIConfig({ defaultProvider: 'mock', imageProvider: 'off', voiceProvider: 'off' });
    id = app.db.createCampaign({ title: 'Mesa antiga' }).id;
    app.db.updateCampaignMeta(id, { phase: 'active' });
    await app.fastify.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.fastify.server.address() as AddressInfo).port}`;
    sockets = [];
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(async () => {
    for (const s of sockets) s.close();
    await app.close();
    vi.restoreAllMocks();
  });

  it('quem volta no meio da escrita vê que o Mestre está escrevendo, e quem perdeu a chave é avisado', async () => {
    const ana = await seat('Ana');
    let finish = () => {};
    vi.spyOn(app.ai, 'runGMTurn').mockImplementation(() => new Promise((done) => (finish = () => done({} as never))));
    const typing = (socket: Socket) => {
      const seen: boolean[] = [];
      socket.on('gm:typing', (on: boolean) => seen.push(on));
      return seen;
    };
    const first = typing(ana.socket);
    ana.socket.emit('player:action', { text: 'Abro a porta devagar' });
    await until(() => first.includes(true), 'o Mestre começar');

    const again = io(base, { auth: { campaignId: id, playerToken: ana.token }, transports: ['websocket'], forceNew: true });
    sockets.push(again);
    const back = typing(again);
    await until(() => back[0] === true, 'o aviso para quem voltou');
    finish();
    await until(() => back.at(-1) === false, 'o fim da escrita');

    const stranger = io(base, { auth: { campaignId: id, playerToken: 'chave-antiga' }, transports: ['websocket'], forceNew: true });
    sockets.push(stranger);
    let lost = false;
    stranger.on('session:lost', () => (lost = true));
    await until(() => lost, 'aviso de chave perdida');
  });

  it('pausa na vez do inimigo: ao retomar, a luta segue até um jogador', async () => {
    await seat('Ana');
    fight();
    giveTurn('enemy');
    const phase = (to: string) => app.fastify.inject({ method: 'POST', url: `/api/admin/campaigns/${id}/phase`, payload: { phase: to } });
    await phase('paused');
    await pause();
    expect(app.db.getCombat(id)!.initiativeOrder[app.db.getCombat(id)!.currentTurnIndex].kind).toBe('enemy');
    await phase('active');
    await until(() => app.db.getCombat(id)!.initiativeOrder[app.db.getCombat(id)!.currentTurnIndex].kind === 'player', 'a vez voltar ao jogador');
  });

  it('o Mestre não pausa a mesa nem volta à sessão zero por conta própria', () => {
    for (const phase of ['paused', 'session_zero', 'char_creation']) executeGMTool(app.db, app.world, id, 'advance_campaign_phase', { phase });
    expect(app.db.getCampaignById(id)!.phase).toBe('active');
  });

  it('pedido com erro responde em português, e a configuração sai sem espaços colados', async () => {
    const bad = await app.fastify.inject({ method: 'POST', url: '/api/admin/campaigns', payload: { title: {} } });
    expect(bad.json()).toEqual({ error: 'O servidor não conseguiu concluir o pedido.' });
    await app.fastify.inject({ method: 'PUT', url: '/api/admin/config', payload: { geminiKey: ' abc\n', masterModel: ' gemini-3.8-flash ', fastModel: 5 } });
    expect(app.db.getInternalAIConfig()).toMatchObject({ geminiKey: 'abc', masterModel: 'gemini-3.8-flash', fastModel: 'gemini-3.5-flash-lite' });
  });

  it('mensagem malformada de um aparelho não derruba a mesa', async () => {
    const ana = await seat('Ana');
    const events = ['player:action', 'player:roll_dice', 'player:create_character', 'player:move_token', 'player:set_stance', 'player:set_ready', 'player:vote_theme', 'player:submit_new_theme', 'player:table_talk', 'player:edit_fate', 'table:save_note', 'table:edit_fact', 'table:add_companion', 'table:comfort_resume', 'player:equip_item', 'player:learn_ability', 'player:raise_attribute', 'admin:manual_narration', 'admin:trigger_gm'];
    for (const event of events) for (const junk of [undefined, null, 5, 'x', [], { text: 5, name: 7, x: 'a', stance: 'voando', die: 'd999', approve: {}, ready: [] }]) ana.socket.emit(event, junk);
    await pause(200);
    expect(ana.socket.connected).toBe(true);
    expect(hero(ana.player.id).stance).toBe('normal');
    const bia = await seat('Bia');
    expect(bia.seen.state?.campaign.title).toBe('Mesa antiga');
  });

  it('se a IA falha ao trocar de história, a atual continua e dá para tentar de novo', async () => {
    const ana = await seat('Ana');
    app.world.upsertNPC({ campaignId: id, name: 'Velho Tomé', role: 'ferreiro', publicSummary: 'Conhece a ponte.' });
    app.db.saveQuests(id, [{ id: 'q', title: 'Missão antiga', status: 'active' } as never]);
    app.db.addEvent({ campaignId: id, type: 'narration', visibility: 'public', actorName: 'Mestre', content: 'O corvo de cobre pousou na ponte.' });
    app.db.saveCharacter(applyHpChange(hero(ana.player.id), -3));
    ana.socket.emit('player:start_theme_vote');
    await until(() => ana.seen.state?.themeVote, 'voto');

    const down = vi.spyOn(app.ai, 'resolveProvider').mockImplementation(() => {
      throw new Error('IA fora do ar');
    });
    ana.socket.emit('player:submit_new_theme', { mode: 'surprise' });
    await until(() => ana.seen.errors.length, 'aviso');
    expect(app.db.getCampaignById(id)!.title).toBe('Mesa antiga');
    expect(app.db.listNPCs(id)).toHaveLength(1);
    expect(ana.seen.state?.themeVote?.status).toBe('approved_pending_input');

    down.mockRestore();
    ana.socket.emit('player:submit_new_theme', { mode: 'surprise' });
    ana.socket.emit('player:submit_new_theme', { mode: 'surprise' });
    await until(() => app.db.getCampaignById(id)!.title !== 'Mesa antiga', 'história nova');
    await pause();
    expect(app.db.listNPCs(id)).toEqual([]);
    expect(app.db.getQuests(id)).toEqual([]);
    expect(app.db.getWorldMap(id).nodes.some((n) => n.id === 'node-start')).toBe(false);
    expect(hero(ana.player.id).hpCurrent).toBe(hero(ana.player.id).hpMax);
    expect(app.db.listEvents(id).filter((e) => e.content.startsWith('"Mesa antiga" ficou para trás'))).toHaveLength(1);
    // A crônica guarda o passado, mas o Mestre não o recebe mais.
    expect(app.db.listEvents(id).some((e) => e.content.includes('corvo de cobre'))).toBe(true);
    expect(JSON.stringify(compileGMContext(app.db, id).messages)).not.toContain('corvo de cobre');
  });

  it('apagar a mesa avisa e solta quem está nela', async () => {
    const ana = await seat('Ana');
    ana.socket.emit('player:action', { text: 'Olho em volta' });
    const res = await fetch(`${base}/api/admin/campaigns/${id}`, { method: 'DELETE' });
    expect(res.status).toBe(200);
    await until(() => ana.seen.closed && !ana.socket.connected, 'aviso de mesa apagada');
    const alive = await fetch(`${base}/api/library`);
    expect((await alive.json()).length ?? 1).toBeGreaterThan(0);
  });

  it('trocar de rede não marca o jogador como ausente, e fechar a última conexão marca', async () => {
    const ana = await seat('Ana');
    const again = await connect(ana.token);
    ana.socket.close();
    await pause();
    expect(online(ana.player.id)).toBe(true);
    again.socket.close();
    await until(() => !online(ana.player.id), 'ausência');
  });

  it('depois de uma queda, ninguém aparece como presente', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-queda-'));
    const open = () => createAppServer({ dbPath: path.join(dir, 'a.db'), serveStatic: false });
    let other = await open();
    const table = other.db.createCampaign({ title: 'B' }).id;
    other.db.joinPlayer(table, 'Ana');
    expect(other.db.listPlayers(table)[0].online).toBe(true);
    const pin = other.adminToken;
    await other.close();
    other = await open();
    expect(other.db.listPlayers(table)[0].online).toBe(false);
    expect(other.adminToken).toBe(pin);
    await other.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('dois heróis não podem ter o mesmo nome, nem um jogador dois heróis', async () => {
    await seat('Ana');
    const bia = await seat('Bia', false);
    bia.socket.emit('player:create_character', { name: ' ÁNA ', archetypeId: 'guardian', race: 'Elfo' });
    await until(() => bia.seen.errors.length, 'recusa');
    expect(bia.seen.errors[0]).toContain('Já existe');
    bia.socket.emit('player:create_character', { name: 'Bia', archetypeId: 'guardian', race: 'Elfo', portraitUrl: 'https://fora.example/x.png', attributes: { FOR: 10 } });
    bia.socket.emit('player:create_character', { name: 'Bia Dois', archetypeId: 'guardian', race: 'Elfo' });
    await until(() => hero(bia.player.id), 'ficha');
    await pause();
    expect(app.db.listCharacters(id).map((c) => c.name)).toEqual(['Ana', 'Bia']);
    expect(hero(bia.player.id).portraitUrl).toBeUndefined();
    expect(hero(bia.player.id).attributes.FOR).toBeLessThan(6);
  });

  it('grupo caído encerra a luta, uma narração só, e quem sobrevive acorda', async () => {
    const ana = await seat('Ana');
    fight();
    giveTurn('player');
    const calls = vi.spyOn(app.ai, 'runGMTurn');
    app.db.saveCharacter(applyHpChange(hero(ana.player.id), -hero(ana.player.id).hpCurrent));
    ana.socket.emit('player:pass_turn');
    await until(() => hero(ana.player.id).hpCurrent === 1, 'acordar');
    expect(app.db.getCombat(id)!.active).toBe(false);
    expect(hero(ana.player.id).conditions).toEqual([]);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('quem morre entra com outro herói no mesmo nível, com o item de missão', async () => {
    const ana = await seat('Ana');
    app.world.updateCharacterState({ campaignId: id, characterName: 'Ana', xpDelta: 100 });
    app.world.updateCharacterState({ campaignId: id, characterName: 'Ana', addItem: { name: 'Chave de osso', type: 'quest' } });
    app.world.updateCharacterState({ campaignId: id, characterName: 'Ana', addCondition: 'Morto' });
    ana.socket.emit('player:create_character', { name: 'Ana', archetypeId: 'guardian', race: 'Elfo' });
    await until(() => ana.seen.errors.length, 'nome do morto é recusado');
    ana.socket.emit('player:create_character', { name: 'Caio', archetypeId: 'guardian', race: 'Elfo' });
    await until(() => hero(ana.player.id).name === 'Caio', 'novo herói');
    const next = hero(ana.player.id);
    expect(next.level).toBe(2);
    expect(next.hpCurrent).toBe(next.hpMax);
    expect(next.inventory.some((i) => i.name === 'Chave de osso')).toBe(true);
    expect(app.db.listCharacters(id)).toHaveLength(1);
    expect(app.db.listNPCs(id)).toMatchObject([{ name: 'Ana', status: 'dead' }]);
  });

  it('morto ou sem ficha não segura a rodada do grupo', async () => {
    const ana = await seat('Ana');
    const bia = await seat('Bia');
    const caio = await seat('Caio', false);
    app.world.updateCharacterState({ campaignId: id, characterName: 'Bia', addCondition: 'Morto' });
    expect([bia, caio].every((s) => online(s.player.id))).toBe(true);
    const gm = vi.spyOn(app.ai, 'runGMTurn');
    ana.socket.emit('player:action', { text: 'Converso com ela' });
    await until(() => gm.mock.calls.length, 'narração');
  });

  it('postura só muda na própria vez, e dura até a vez seguinte', async () => {
    const ana = await seat('Ana');
    ana.socket.emit('player:set_stance', { stance: 'defensive' });
    await pause();
    expect(hero(ana.player.id).stance).toBe('normal');
    fight();
    giveTurn('enemy');
    ana.socket.emit('player:set_stance', { stance: 'total_defense' });
    await until(() => ana.seen.errors.length, 'recusa');
    giveTurn('player');
    const before = hero(ana.player.id).defense;
    ana.socket.emit('player:set_stance', { stance: 'total_defense' });
    await until(() => hero(ana.player.id).defense === before + 4, 'defesa total');
    app.world.nextCombatTurn(id);
    expect(hero(ana.player.id).stance).toBe('total_defense');
    app.world.nextCombatTurn(id);
    expect(hero(ana.player.id).stance).toBe('normal');
  });

  it('vários avisos seguidos viram um envio só, sem repetir o estado dentro dele', async () => {
    const ana = await seat('Ana');
    await pause();
    const before = ana.seen.syncs;
    for (let i = 0; i < 10; i++) app.rooms.broadcastStateSync(id);
    await until(() => ana.seen.syncs > before, 'envio');
    await pause();
    expect(ana.seen.syncs).toBe(before + 1);
    expect(ana.seen.state).not.toHaveProperty('projectedView');
  });

  it('ações sugeridas vêm desligadas, e ligar ou desligar chega na hora a quem está jogando', async () => {
    const ana = await seat('Ana');
    await pause();
    expect(app.db.getInternalAIConfig().showSuggestedActions).toBe(false);
    for (const on of [true, false]) {
      await app.fastify.inject({ method: 'PUT', url: '/api/admin/config', payload: { showSuggestedActions: on } });
      await until(() => ana.seen.state?.showSuggestedActions === on, 'a mudança chegar');
    }
  });

  it('outra página da internet não fala com o jogo', async () => {
    const Origin = 'https://site-estranho.example';
    expect((await fetch(`${base}/api/admin/config`, { headers: { Origin } })).status).toBe(403);
    expect((await fetch(`${base}/api/admin/config`, { headers: { Origin: base } })).status).toBe(200);
    const spy = io(base, { auth: { campaignId: id, admin: true }, transports: ['websocket'], extraHeaders: { Origin }, reconnection: false });
    sockets.push(spy);
    await new Promise<void>((resolve, reject) => (spy.on('connect_error', () => resolve()), spy.on('connect', () => reject(new Error('conectou')))));
  });
});

describe('porta do anfitrião', () => {
  it('sorteia um PIN por instalação e respeita o escolhido', () => {
    vi.stubEnv('ADMIN_PIN', '');
    vi.stubEnv('ADMIN_TOKEN', '');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-pin-'));
    const pin = resolveAdminToken(undefined, dir);
    expect(pin).toMatch(/^\d{6}$/);
    expect(resolveAdminToken(undefined, dir)).toBe(pin);
    expect(resolveAdminToken('meu-pin', dir)).toBe('meu-pin');
    fs.rmSync(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it('bloqueia o aparelho que chuta PINs, sem punir quem repete um antigo', () => {
    const gate = new HostGate('123456');
    const headers = { host: '192.168.0.9:3000' };
    for (let i = 0; i < 50; i++) expect(gate.allows({ ip: '192.168.0.5', token: 'pin-antigo', headers })).toBe(false);
    expect(gate.allows({ ip: '192.168.0.5', token: '123456', headers })).toBe(true);
    for (let i = 0; i < 10; i++) gate.checkPin(String(i), '192.168.0.6', 1000);
    expect(gate.checkPin('123456', '192.168.0.6', 2000)).toBe(false);
    expect(gate.checkPin('123456', '192.168.0.6', 1000 + 11 * 60_000)).toBe(true);
    expect(gate.allows({ ip: '192.168.0.5', token: '123456', headers })).toBe(true);
  });

  it('só dispensa o PIN no próprio computador, pelo endereço do próprio computador', () => {
    const gate = new HostGate('123456');
    expect(gate.allows({ ip: '127.0.0.1', headers: { host: 'localhost:3000' } })).toBe(true);
    expect(gate.allows({ ip: '::1', headers: { host: '[::1]:3000' } })).toBe(true);
    expect(gate.allows({ ip: '127.0.0.1', headers: { host: 'site-estranho.example:3000' } })).toBe(false);
    expect(gate.allows({ ip: '192.168.0.5', headers: { host: 'localhost:3000' } })).toBe(false);
    expect(isForeignPage({ host: 'localhost:3000', origin: 'null' })).toBe(true);
  });
});

describe('subir de nível', () => {
  const ana = () => createCharacterFromInput({ campaignId: 'c', playerId: 'p', name: 'Ana', race: 'Humano', archetypeId: 'guardian' });

  it('levanta quem estava caído e não ressuscita quem morreu', () => {
    const down = applyHpChange(ana(), -ana().hpCurrent);
    expect(down.conditions).toContain('Sangrando');
    const up = applyXpChange(down, 100).character;
    expect(up.hpCurrent).toBe(4);
    expect(up.conditions).toEqual([]);
    const dead = applyHpChange(ana(), -999);
    expect(applyXpChange(dead, 500)).toEqual({ character: dead, leveledUp: false });
  });
});
