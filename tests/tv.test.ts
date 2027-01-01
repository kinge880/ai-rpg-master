import fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { pickAmbience, type CampaignPublicState } from '@rpg/shared';
import { createAppServer, type AppServerInstance } from '../server/src/index.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';

let current: AppServerInstance | undefined;
let sockets: Socket[] = [];
afterEach(async () => {
  for (const s of sockets) s.close();
  sockets = [];
  await current?.close();
  current = undefined;
});

async function room() {
  const app = (current = await createAppServer({ dbPath: ':memory:', serveStatic: false }));
  app.db.updateAIConfig({ defaultProvider: 'mock', imageProvider: 'off' });
  const camp = app.db.createCampaign({ title: 'Mesa' });
  const ana = app.db.joinPlayer(camp.id, 'Ana');
  app.db.saveCharacter(createCharacterFromInput({ campaignId: camp.id, playerId: ana.id, name: 'Ana', race: 'Humano', archetypeId: 'guardian' }));
  await app.fastify.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(app.fastify.server.address() as AddressInfo).port}`;
  const open = (auth: Record<string, unknown>, at = url) => {
    const seen = { states: [] as CampaignPublicState[], errors: [] as string[], events: [] as string[] };
    const s = io(at, { auth: { campaignId: camp.id, ...auth }, transports: ['websocket'], rejectUnauthorized: false });
    s.on('state:sync', (st) => seen.states.push(st));
    s.on('error:message', (m) => seen.errors.push(m));
    s.on('event:new', (e) => seen.events.push(e.content));
    sockets.push(s);
    return Object.assign(seen, { socket: s, last: () => seen.states.at(-1) });
  };
  const until = async (ok: () => unknown) => {
    const end = Date.now() + 3000;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`não aconteceu: ${ok}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  return { app, camp, ana, url, open, until };
}

describe('Tela da TV', () => {
  it('vê a cena e o grupo, e nunca um segredo, uma ficha ou um lembrete', async () => {
    const t = await room();
    t.app.db.addEvent({ campaignId: t.camp.id, type: 'narration', visibility: 'public', content: 'A porta range.' });
    t.app.db.addEvent({ campaignId: t.camp.id, type: 'whisper', visibility: 'private', targetPlayerId: t.ana.id, content: 'SEGREDO_ANA' });
    t.app.db.addEvent({ campaignId: t.camp.id, type: 'system', visibility: 'gm_only', content: 'SEGREDO_MESTRE' });
    t.app.world.createRollRequest({ campaignId: t.camp.id, targetCharacterName: 'Ana', reason: 'Escalar', attribute: 'FOR', dc: 17 });
    const tv = t.open({ tv: true, roomCode: t.camp.roomCode });
    await t.until(() => tv.last());
    const text = JSON.stringify(tv.last());
    expect(text).toContain('A porta range.');
    expect(text).not.toContain('SEGREDO');
    expect(tv.last()).toMatchObject({ myPlayerId: '', awaitedNames: ['Ana'], gmNotes: [] });
    expect(tv.last()!.myCharacter).toBeUndefined();
    expect(tv.last()!.characters[0].inventory).toBeUndefined();
    expect(text).not.toContain(t.ana.sessionToken);
  });

  it('precisa do código da sala e não consegue agir', async () => {
    const t = await room();
    const wrong = t.open({ tv: true, roomCode: 'XXXX' });
    await t.until(() => wrong.errors.length);
    expect(wrong.states).toHaveLength(0);
    const tv = t.open({ tv: true, roomCode: t.camp.roomCode });
    await t.until(() => tv.last());
    tv.socket.emit('player:action', { text: 'Ataco todos', actionId: 'x' });
    tv.socket.emit('admin:manual_narration', { text: 'invadi' });
    await new Promise((r) => setTimeout(r, 60));
    expect(t.app.db.listEvents(t.camp.id, 20)).toHaveLength(0);
  });

  it('avisa os celulares quando o som está na TV e quando ela sai', async () => {
    const t = await room();
    const phone = t.open({ playerToken: t.ana.sessionToken, audioOn: true });
    await t.until(() => phone.last());
    expect(phone.last()!.tv).toEqual({ connected: false, sound: false });
    const tv = t.open({ tv: true, roomCode: t.camp.roomCode });
    await t.until(() => phone.last()!.tv?.connected);
    expect(phone.last()!.tv!.sound).toBe(false);
    tv.socket.emit('client:audio', { enabled: true });
    await t.until(() => phone.last()!.tv?.sound);
    tv.socket.close();
    await t.until(() => !phone.last()!.tv?.connected);
  });
});

describe('Endereço seguro', () => {
  it('atende as mesmas rotas e a mesma mesa em HTTPS', async () => {
    const t = await room();
    expect(await t.app.listenHttps(0)).toBe(true);
    const info = (await (await fetch(`${t.url}/api/server-info`)).json()) as { secureUrl: string };
    const port = new URL(info.secureUrl).port;
    const status = await new Promise((resolve, reject) =>
      https.get(`https://127.0.0.1:${port}/api/rooms/${t.camp.roomCode}/info`, { rejectUnauthorized: false }, (r) => resolve(r.statusCode)).on('error', reject)
    );
    expect(status).toBe(200);
    const phone = t.open({ playerToken: t.ana.sessionToken }, `https://127.0.0.1:${port}`);
    await t.until(() => phone.last()?.myCharacter);
  });
});

describe('Som ambiente', () => {
  it.each([
    ['A Taverna do Javali', '', false, ['taverna']],
    ['Estrada', 'Chuva fina sobre a floresta', false, ['floresta', 'chuva']],
    ['Convés do Galeão', 'tempestade', true, ['batalha', 'chuva']],
    ['Um lugar qualquer', 'silêncio', false, []],
  ] as const)('%s', (scene, mood, fighting, sounds) => expect(pickAmbience(scene, mood, fighting)).toEqual(sounds));

  it('todo som que a cena pode pedir existe no jogo', () => {
    const files = fs.readdirSync('client/public/sons').filter((f) => f.endsWith('.mp3')).map((f) => f.replace('.mp3', ''));
    const source = fs.readFileSync('shared/src/ambience.ts', 'utf8');
    for (const f of files) expect(source).toContain(f);
    for (const s of pickAmbience('taverna', 'chuva', true)) expect(files).toContain(s);
  });
});
