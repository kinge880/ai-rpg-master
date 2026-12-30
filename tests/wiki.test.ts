import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAppServer } from '../server/src/index.js';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import { WikiEngine } from '../server/src/wiki/wikiEngine.js';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe('LLM Wiki Engine (Ingest, Query Cirúrgica e Lint)', () => {
  it('syncCampaign gera regras e páginas Markdown interligadas com WikiLinks válidos', () => {
    const wikiDir = makeTempDir('rpg-wiki-');
    const db = new GameDatabase(':memory:');
    cleanups.push(() => db.close());
    const world = new WorldManager(db);
    const wiki = new WikiEngine(wikiDir);

    const camp = db.createCampaign({ title: 'Valenmoor Viva' });
    const p1 = db.joinPlayer(camp.id, 'Bruno');
    db.saveCharacter(
      createCharacterFromInput({
        campaignId: camp.id,
        playerId: p1.id,
        name: 'Vesk',
        archetypeId: 'infiltrator',
        race: 'Humano',
      })
    );

    world.updateWorldMap({
      campaignId: camp.id,
      title: 'Mapa de Valenmoor',
      partyNodeId: 'taverna',
      addOrUpdateNodes: [
        {
          id: 'taverna',
          name: 'Taverna do Corvo',
          type: 'tavern',
          x: 200,
          y: 200,
          discovered: true,
          description: 'Taverna enfumaçada perto do cais.',
        },
        {
          id: 'cripta',
          name: 'Cripta Antiga',
          type: 'dungeon',
          x: 500,
          y: 300,
          discovered: false,
          description: 'Ruína esquecida.',
        },
      ],
    });

    world.upsertNPC({
      campaignId: camp.id,
      name: 'Ferreiro Borin',
      role: 'Ferreiro',
      publicSummary: 'Forja armas resistentes.',
      knows: ['A chave está na cripta'],
      wants: ['Ferro frio'],
      location: 'Taverna do Corvo',
    });

    const syncRes = wiki.syncCampaign(db, camp.id);
    expect(syncRes.filesWritten).toBeGreaterThanOrEqual(7);
    expect(fs.existsSync(path.join(wikiDir, 'regras', 'Combate.md'))).toBe(true);
    expect(fs.existsSync(path.join(wikiDir, 'campanhas', camp.id, 'index.md'))).toBe(true);
    expect(fs.existsSync(path.join(wikiDir, 'campanhas', camp.id, 'log.md'))).toBe(true);
    expect(
      fs.existsSync(path.join(wikiDir, 'campanhas', camp.id, 'NPCs', 'Ferreiro_Borin.md'))
    ).toBe(true);

    const lint = wiki.lintCampaign(db, camp.id);
    expect(lint.ok).toBe(true);
    expect(lint.issues).toEqual([]);
  });

  it('buildSurgicalContext injeta apenas locais/NPCs relevantes e regras conforme estado', () => {
    const wikiDir = makeTempDir('rpg-wiki-surgical-');
    const db = new GameDatabase(':memory:');
    cleanups.push(() => db.close());
    const world = new WorldManager(db);
    const wiki = new WikiEngine(wikiDir);

    const camp = db.createCampaign({ title: 'Injeção Cirúrgica' });
    db.updateCampaignMeta(camp.id, { currentScene: 'Taverna do Corvo' });
    world.updateWorldMap({
      campaignId: camp.id,
      partyNodeId: 'taverna',
      addOrUpdateNodes: [
        { id: 'taverna', name: 'Taverna do Corvo', type: 'tavern', x: 100, y: 100, discovered: true, description: 'Salão quente.' },
        { id: 'porto', name: 'Porto Distante', type: 'city', x: 400, y: 400, discovered: true, description: 'Docas vazias.' },
      ],
    });
    world.upsertNPC({
      campaignId: camp.id,
      name: 'Ferreiro Borin',
      role: 'Ferreiro',
      publicSummary: 'Na taverna.',
      location: 'Taverna do Corvo',
    });
    world.upsertNPC({
      campaignId: camp.id,
      name: 'Marinheiro Distante',
      role: 'Marujo',
      publicSummary: 'No porto.',
      location: 'Porto Distante',
    });

    wiki.syncCampaign(db, camp.id);
    const ctx = wiki.buildSurgicalContext(db, camp.id);

    expect(ctx).toContain('--- LOCAL ATIVO: Taverna do Corvo ---');
    expect(ctx).toContain('--- NPC RELEVANTE: Ferreiro Borin ---');
    expect(ctx).not.toContain('--- LOCAL ATIVO: Porto Distante ---');
    expect(ctx).not.toContain('--- NPC RELEVANTE: Marinheiro Distante ---');
    expect(ctx).not.toContain('# Regras de Combate');

    // Quando entra em combate, injeta Combate.md cirurgicamente
    world.startCombat({
      campaignId: camp.id,
      mapTitle: 'Briga na Taverna',
      enemies: [{ name: 'Bandido', hp: 10, defense: 11 }],
    });
    const combatCtx = wiki.buildSurgicalContext(db, camp.id);
    expect(combatCtx).toContain('# Regras de Combate');
  });

  it('lintCampaign detecta NPC morto em ameaça ativa e link quebrado', () => {
    const wikiDir = makeTempDir('rpg-wiki-lint-');
    const db = new GameDatabase(':memory:');
    cleanups.push(() => db.close());
    const world = new WorldManager(db);
    const wiki = new WikiEngine(wikiDir);

    const camp = db.createCampaign({ title: 'Lint Test' });
    world.upsertNPC({
      campaignId: camp.id,
      name: 'Silas',
      role: 'Mercador',
      publicSummary: 'Morto na estrada.',
      status: 'dead',
    });
    world.updateNarrativePlan(camp.id, {
      hiddenThreats: ['Silas prepara uma emboscada no cais'],
    });
    wiki.syncCampaign(db, camp.id);

    // Adiciona link quebrado manualmente em index.md
    const idxPath = path.join(wikiDir, 'campanhas', camp.id, 'index.md');
    fs.appendFileSync(idxPath, '\n- [[NPCs/Inexistente]]\n', 'utf8');

    const lint = wiki.lintCampaign(db, camp.id);
    expect(lint.ok).toBe(false);
    expect(lint.issues.some((i) => i.code === 'DEAD_NPC_IN_ACTIVE_THREAT')).toBe(true);
    expect(lint.issues.some((i) => i.code === 'BROKEN_WIKILINK')).toBe(true);
  });

  it('rotas HTTP /api/admin/campaigns/:id/wiki/* executam sync, index e lint respeitando auth', async () => {
    const wikiDir = makeTempDir('rpg-wiki-http-');
    const app = await createAppServer({
      dbPath: ':memory:',
      port: 0,
      serveStatic: false,
      wikiDir,
      adminToken: 'pin-wiki',
      requireLocalAdminAuth: true,
    });
    cleanups.push(() => app.close());

    const camp = app.db.createCampaign({ title: 'HTTP Wiki' });

    const unauth = await app.fastify.inject({
      method: 'POST',
      url: `/api/admin/campaigns/${camp.id}/wiki/sync`,
    });
    expect(unauth.statusCode).toBe(401);

    const syncRes = await app.fastify.inject({
      method: 'POST',
      url: `/api/admin/campaigns/${camp.id}/wiki/sync`,
      headers: { 'x-admin-token': 'pin-wiki' },
    });
    expect(syncRes.statusCode).toBe(200);
    expect(syncRes.json().filesWritten).toBeGreaterThanOrEqual(4);

    const idxRes = await app.fastify.inject({
      method: 'GET',
      url: `/api/admin/campaigns/${camp.id}/wiki/index`,
      headers: { 'x-admin-token': 'pin-wiki' },
    });
    expect(idxRes.statusCode).toBe(200);
    expect(idxRes.json().surgicalContext).toContain('WIKI INDEX');

    const lintRes = await app.fastify.inject({
      method: 'GET',
      url: `/api/admin/campaigns/${camp.id}/wiki/lint`,
      headers: { 'x-admin-token': 'pin-wiki' },
    });
    expect(lintRes.statusCode).toBe(200);
    expect(lintRes.json().ok).toBe(true);
  });

  it('mundo/regras contém o compêndio completo do D20 Simplificado e ensureBaseRules não o sobrescreve', () => {
    const realMundoDir = path.resolve(process.cwd(), 'mundo');
    const rulesDir = path.join(realMundoDir, 'regras');
    const expectedFiles = [
      'INDEX.md',
      '01_Criacao_de_Ficha_e_Evolucao.md',
      '02_Racas.md',
      '03_Pericias_e_Testes.md',
      '04_Aptidoes.md',
      '05_Talentos_Combate_Especialista_Pilotagem_Ocultismo.md',
      '06_Magias_e_Talentos_Magicos.md',
      '07_Equipamentos_Armas_Armaduras_Servicos.md',
      '08_Combate_e_Acoes.md',
      '09_Vida_Condicoes_Perigos_e_Morte.md',
    ];

    const wiki = new WikiEngine(realMundoDir);
    wiki.ensureBaseRules();

    for (const file of expectedFiles) {
      const full = path.join(rulesDir, file);
      expect(fs.existsSync(full)).toBe(true);
      const content = fs.readFileSync(full, 'utf8');
      expect(content.length).toBeGreaterThan(800);
    }
  });
});
