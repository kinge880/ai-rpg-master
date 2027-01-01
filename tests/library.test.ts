import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ARCHETYPES } from '@rpg/shared';
import { createAppServer, type AppServerInstance } from '../server/src/index.js';
import { STORY_CATALOG } from '../server/src/library/catalog.js';
import { StoryStore } from '../server/src/library/storyStore.js';

const PIN = 'pin-de-teste';
const admin = { 'x-admin-token': PIN };

describe('biblioteca de histórias', () => {
  let app: AppServerInstance;

  beforeEach(async () => {
    app = await createAppServer({ dbPath: ':memory:', serveStatic: false, adminToken: PIN, requireLocalAdminAuth: true });
    app.db.updateAIConfig({ defaultProvider: 'mock', imageProvider: 'off' });
  });
  afterEach(() => app.close());

  it('o catálogo é completo e usa arquétipos que existem', () => {
    const ids = new Set(ARCHETYPES.map((a) => a.id));
    for (const story of STORY_CATALOG) {
      expect(story.characters.length, story.id).toBeGreaterThanOrEqual(3);
      expect(story.suggestedActions, story.id).toHaveLength(3);
      for (const hero of story.heroes) expect(ids.has(hero.archetypeId), hero.name).toBe(true);
    }
  });

  it('as rotas públicas não entregam segredos do Mestre', async () => {
    const start = await app.fastify.inject({
      method: 'POST',
      url: '/api/admin/library/farol-que-respira/start',
      headers: admin,
      payload: { mode: 'rpg' },
    });
    const urls = ['/api/library', '/api/library/farol-que-respira', `/api/rooms/${start.json().roomCode}/story`];
    for (const url of urls) {
      const body = (await app.fastify.inject({ url })).body;
      expect(body).toContain('O Farol que Respira');
      for (const secret of ['worldBible', 'hiddenAgenda', '"knows"', '"wants"', 'Lucra com os naufrágios', 'mapNodes']) {
        expect(body, `${url}: ${secret}`).not.toContain(secret);
      }
    }
  });

  it('só o anfitrião cria, edita e inicia histórias', async () => {
    for (const [method, url] of [
      ['POST', '/api/admin/library'],
      ['GET', '/api/admin/library/farol-que-respira'],
      ['POST', '/api/admin/library/farol-que-respira/start'],
    ] as const) {
      expect((await app.fastify.inject({ method, url, payload: method === 'POST' ? {} : undefined })).statusCode).toBe(401);
    }
  });

  it('iniciar uma história deixa a mesa pronta', async () => {
    const res = await app.fastify.inject({
      method: 'POST',
      url: '/api/admin/library/coroas-de-cinza/start',
      headers: admin,
      payload: { mode: 'story' },
    });
    expect(res.statusCode).toBe(201);
    const { id, roomCode } = res.json();
    const campaign = app.db.getCampaignById(id)!;
    expect(campaign.phase).toBe('char_creation');
    expect(campaign.currentScene).toContain('Ponte dos Estandartes');
    expect(campaign.suggestedActions).toHaveLength(3);
    expect(app.db.listNPCs(id).map((n) => n.name)).toContain('Brasa');
    expect(app.db.getWorldMap(id).nodes.filter((n) => n.discovered)).toHaveLength(1);
    expect(app.db.listEvents(id)[0].content).toContain('Cinza cai sobre a ponte');
    const bible = app.db.getCampaignSecrets(id).worldBible;
    expect(bible).toContain('MODO HISTÓRIA');
    expect(bible).toContain('LIMITES DE CONTEÚDO');
    const room = (await app.fastify.inject({ url: `/api/rooms/${roomCode}/story` })).json();
    expect(room.mode).toBe('story');
    expect(room.story.heroes).toHaveLength(3);
  });

  it('cria, edita e exclui histórias próprias, mas não as do catálogo', async () => {
    const call = (method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
      app.fastify.inject({ method, url, headers: admin, payload });
    expect((await call('POST', '/api/admin/library', { title: 'Sem premissa' })).statusCode).toBe(400);

    const created = (await call('POST', '/api/admin/library', {
      title: 'Minha história',
      premise: 'Uma ideia.',
      coverImageUrl: 'javascript:alert(1)',
      heroes: [{ name: 'Lia', archetypeId: 'inexistente' }],
    })).json();
    expect(created.source).toBe('criada');
    expect(created.coverImageUrl).toBeUndefined();
    expect(created.heroes[0].archetypeId).toBe(ARCHETYPES[0].id);

    const url = `/api/admin/library/${created.id}`;
    expect((await call('PUT', url, { ...created, title: 'Novo título' })).json().title).toBe('Novo título');
    expect((await call('PUT', '/api/admin/library/icaro-7', created)).statusCode).toBe(404);
    expect((await call('DELETE', '/api/admin/library/icaro-7')).statusCode).toBe(404);
    expect((await call('DELETE', url)).statusCode).toBe(200);
    expect((await app.fastify.inject({ url: `/api/library/${created.id}` })).statusCode).toBe(404);
  });

  it('sem IA configurada, o rascunho preserva a ideia do autor e avisa que é offline', async () => {
    const res = await app.fastify.inject({
      method: 'POST',
      url: '/api/admin/library/draft',
      headers: admin,
      payload: { idea: 'A lua sumiu. Alguém a vendeu.', genre: 'misterio' },
    });
    expect(res.json()).toMatchObject({
      generatedBy: 'offline',
      story: { title: 'A lua sumiu', genre: 'misterio', premise: 'A lua sumiu. Alguém a vendeu.' },
    });
  });

  it('guarda as histórias em disco e recusa arquivo corrompido em vez de sobrescrever', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biblioteca-'));
    const file = path.join(dir, 'biblioteca.json');
    const created = new StoryStore(file).create({ title: 'Persistente', premise: 'Continua aqui.' });
    expect(new StoryStore(file).get(created.id)?.title).toBe('Persistente');
    fs.writeFileSync(file, '{quebrado');
    expect(() => new StoryStore(file)).toThrow();
    expect(fs.readFileSync(file, 'utf-8')).toBe('{quebrado');
    fs.rmSync(dir, { recursive: true });
  });
});
