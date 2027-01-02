import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARCHETYPES, LEVEL_ABILITIES, PLAIN_ROLES, abilityEffect, abilityOffers, abilityReach, abilityRule, archetypesFor, characterSpeed, itemUse, readRoles, redress, roleParts, weaponReach,
  type StoryRoles,
} from '@rpg/shared';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import { createAppServer, type AppServerInstance } from '../server/src/index.js';
import { STORY_CATALOG } from '../server/src/library/catalog.js';
import { CATALOG_ROLES } from '../server/src/library/catalogRoles.js';
import { dressWaitingTables } from '../server/src/library/startStory.js';
import { echoes } from '../server/src/library/storyRoles.js';
import { StoryStore } from '../server/src/library/storyStore.js';

const PIN = 'pin-de-teste';
const headers = { 'x-admin-token': PIN };
const STORE = CATALOG_ROLES['turno-da-madrugada'];
const hero = (archetypeId: string, roles?: StoryRoles) => createCharacterFromInput({ campaignId: 'c', playerId: 'p', name: 'Ana', race: 'Humana', archetypeId, roles });
const allNames = (roles: StoryRoles) => Object.values(roles).flatMap((r) => [r.name, ...r.abilities, ...r.items]);

const LETTERS = 'abcdefghi';
/** Uma resposta completa, com as chaves do pedido. */
const full = (tag: string): Record<string, Record<string, string>> =>
  Object.fromEntries(roleParts().map((p) => [p.id, {
    nome: `${tag} ${p.id}`, frase: 'Faz bem o que faz.',
    ...Object.fromEntries(p.abilities.map((_, i) => [`h${i + 1}`, `${tag} ${p.id} h${LETTERS[i]}`])),
    ...Object.fromEntries(p.items.map((_, i) => [`i${i + 1}`, `${tag} ${p.id} i${LETTERS[i]}`])),
  }]));

describe('classes vestidas para a história', () => {
  it('todo elenco de nomes está completo e sem repetição', () => {
    for (const [id, roles] of Object.entries({ ...CATALOG_ROLES, reserva: PLAIN_ROLES })) {
      expect(readRoles(roles), id).toEqual(roles);
      const names = allNames(roles).map((n) => n.toLowerCase());
      expect(names.filter((n, i) => names.indexOf(n) !== i), id).toEqual([]);
    }
    for (const s of STORY_CATALOG) if (s.genre !== 'fantasia') expect(s.roles, s.id).toBeDefined();
  });

  it('o nome muda e a regra não', () => {
    for (const roles of [...Object.values(CATALOG_ROLES), PLAIN_ROLES]) {
      for (const a of ARCHETYPES) {
        const book = hero(a.id);
        const dressed = hero(a.id, roles);
        expect(dressed.archetype).toBe(roles[a.id].name);
        for (const key of ['hpMax', 'peMax', 'defenses', 'attributes', 'armorBonus'] as const) expect(dressed[key]).toEqual(book[key]);
        expect(characterSpeed(dressed)).toBe(characterSpeed(book));
        dressed.abilities.forEach((x, i) => {
          expect(abilityEffect(x), x.name).toEqual(abilityEffect(book.abilities[i]));
          expect(abilityReach(x, dressed.inventory[0])).toBe(abilityReach(book.abilities[i], book.inventory[0]));
        });
        dressed.inventory.forEach((x, i) => expect(itemUse(x), x.name).toEqual(itemUse(book.inventory[i])));
        expect(weaponReach(dressed.inventory[0])).toBe(weaponReach(book.inventory[0]));
      }
    }
  });

  it('a descrição diz a regra, sem época', () => {
    for (const a of [...ARCHETYPES.flatMap((x) => x.abilities), ...Object.values(LEVEL_ABILITIES).flat()]) {
      expect(abilityRule(a), a.name).not.toMatch(/undefined|NaN|arcan|mágic/i);
    }
    expect(abilityRule(hero('guardian').abilities[0])).toBe('Recupera a vida de alguém ao seu lado.');
  });

  it('ao subir de nível, as opções falam a língua da história', () => {
    const c = hero('vanguard', STORE);
    const offers = abilityOffers(c, STORE);
    expect(offers.map((a) => a.name)).toEqual(STORE.vanguard.abilities.slice(3, 6));
    expect(abilityOffers({ ...c, abilities: [...c.abilities, offers[0]] }, STORE)[0].name).toBe(STORE.vanguard.abilities[4]);
    // Ficha antiga, feita com o nome do livro, continua recebendo as do próprio arquétipo.
    expect(abilityOffers(hero('mystic'), STORE)[0].name).toBe(STORE.mystic.abilities[3]);
    expect(abilityOffers(hero('mystic'))[0].name).toBe('Raio Congelante');
  });

  it('a mesa que troca de história troca os nomes e guarda o que foi ganho', () => {
    const c = hero('vanguard');
    const won = { id: 'x1', name: 'Chave do Farol', type: 'quest' as const, quantity: 1, description: 'Enferrujada.' };
    const now = redress({ ...c, inventory: [...c.inventory, won] }, undefined, STORE);
    expect(now.archetype).toBe('Vigia Noturno');
    expect(now.inventory.map((i) => i.name)).toEqual([...STORE.vanguard.items, 'Chave do Farol']);
    expect(now.inventory[0].damageDice).toBe(c.inventory[0].damageDice);
    expect(redress(now, STORE, undefined)).toMatchObject({ archetype: c.archetype, abilities: c.abilities });
  });

  it('resposta torta: nome repetido ou vazio vira reserva, e sem as quatro classes nada vale', () => {
    const broken = structuredClone(STORE);
    broken.mystic.abilities[1] = broken.vanguard.abilities[0];
    broken.mystic.items = [];
    const read = readRoles(broken)!;
    expect(read.mystic.abilities[1]).toBe(PLAIN_ROLES.mystic.abilities[1]);
    expect(read.mystic.items).toEqual(PLAIN_ROLES.mystic.items);
    expect(readRoles({ vanguard: STORE.vanguard })).toBeUndefined();
    expect(readRoles('x')).toBeUndefined();
  });
});

describe('classes nas mesas', () => {
  let app: AppServerInstance;
  const create = async (payload: object) => (await app.fastify.inject({ method: 'POST', url: '/api/admin/library', headers, payload })).json();
  const start = async (id: string) => app.db.getCampaignById((await app.fastify.inject({ method: 'POST', url: `/api/admin/library/${id}/start`, headers, payload: {} })).json().id)!;
  /** Uma resposta por pedido, repetindo a última: objeto vem pela ferramenta, texto vem solto. */
  const fakeAI = (...answers: Array<string | object>) => {
    let n = 0;
    const generate = vi.fn(async (_req: { model: string; toolChoice?: string; tools?: Array<{ parameters: { required: string[] } }>; messages: Array<{ content: string }> }) => {
      const a = answers[Math.min(n++, answers.length - 1)];
      return typeof a === 'string' ? { text: a, toolCalls: [] } : { text: '', toolCalls: [{ id: '1', name: 'name_roles', arguments: a }] };
    });
    vi.spyOn(app.ai, 'resolveProvider').mockReturnValue({ provider: { generate }, providerName: 'nvidia' } as never);
    return generate;
  };

  beforeEach(async () => {
    app = await createAppServer({ dbPath: ':memory:', serveStatic: false, adminToken: PIN, requireLocalAdminAuth: true });
    app.db.updateAIConfig({ defaultProvider: 'mock', imageProvider: 'off' });
  });
  afterEach(() => { vi.restoreAllMocks(); return app.close(); });

  it('o catálogo já abre vestido, e a fantasia clássica usa o livro', async () => {
    expect((await start('turno-da-madrugada')).roles?.guardian.name).toBe('Plantonista');
    expect((await start('coroas-de-cinza')).roles).toBeUndefined();
    const page = (await app.fastify.inject({ url: '/api/library/turno-da-madrugada' })).json();
    expect(page.roles.infiltrator.name).toBe('Caça-Lendas');
  });

  it('história criada recebe da IA nomes próprios, pedidos uma vez só', async () => {
    const generate = fakeAI(full('Neon'));
    const story = await create({ title: 'Chuva de Neon', premise: 'Uma cidade de 2190.', genre: 'ficcao', tone: 'Noir' });
    expect((await start(story.id)).roles?.vanguard.name).toBe('Neon vanguard');
    await start(story.id);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(generate.mock.calls[0])).toContain('Uma cidade de 2190.');
  });

  it('mudar o mundo da história pede outros nomes; mudar o resto não', async () => {
    const generate = fakeAI(full('A'));
    const raw = { title: 'T', premise: 'Mar.', genre: 'aventura', tone: 'Leve' };
    const story = await create(raw);
    await start(story.id);
    const put = (payload: object) => app.fastify.inject({ method: 'PUT', url: `/api/admin/library/${story.id}`, headers, payload });
    await put({ ...raw, title: 'Outro título' });
    expect((await start(story.id)).roles?.mystic.name).toBe('A mystic');
    expect(generate).toHaveBeenCalledTimes(1);
    await put({ ...raw, premise: 'Uma base na Lua.' });
    await start(story.id);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('sem IA ou com resposta inválida, ninguém vira guerreiro medieval fora da fantasia', async () => {
    const raw = { title: 'Prédio', premise: 'Um prédio em 2024.', genre: 'terror', tone: 'Seco' };
    expect((await start((await create(raw)).id)).roles).toEqual(PLAIN_ROLES);
    fakeAI('desculpe, não consigo');
    expect((await start((await create(raw)).id)).roles).toEqual(PLAIN_ROLES);
  });

  const city = { title: 'Linha Nove', premise: 'Um condutor de metrô em 2024.', genre: 'terror', tone: 'Seco' };

  it('pede com esquema, as chaves do jogo e o modelo do Mestre', async () => {
    app.db.updateAIConfig({ masterModel: 'mestre', fastModel: 'rapido' });
    const generate = fakeAI(full('M'));
    await start((await create(city)).id);
    const req = generate.mock.calls[0][0];
    expect([req.model, req.toolChoice]).toEqual(['mestre', 'name_roles']);
    expect(req.tools![0].parameters.required).toEqual(ARCHETYPES.map((a) => a.id));
    // O que o pedido diz não pode trazer número de regra para ser copiado.
    expect(req.messages[1].content.split('Classes e peças:')[1]).not.toMatch(/\d+d\d+|\+\d|Reflexos/);
  });

  it('classes embrulhadas em outra chave valem, mesmo em texto', async () => {
    fakeAI(JSON.stringify({ classes: full('W') }));
    expect((await start((await create(city)).id)).roles?.guardian.name).toBe('W guardian');
  });

  it('uma classe só na resposta: avisa no log e não vira nome errado', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const generate = fakeAI(JSON.stringify({ classe: { nome: 'condutor', frase: 'comanda o trem com autoridade', h1: 'anda de novo no mesmo turno' } }));
    expect((await start((await create(city)).id)).roles).toEqual(PLAIN_ROLES);
    expect(generate.mock.calls.length % 2).toBe(0);
    expect(warn.mock.calls.flat().join(' ')).toContain('[Classes da história] "Linha Nove"');
  });

  it('explicação no lugar do nome é recusada, e só ela é pedida de novo', async () => {
    const first = full('A');
    Object.assign(first.vanguard, { h1: 'Causa 1d10 de dano com a arma que estiver na mão', h2: 'proteger a si mesmo', i1: 'arma ou objeto de mão que fere de perto' });
    const generate = fakeAI(first, { vanguard: { h1: 'Chave de Roda', h2: 'Pé Firme', i1: 'Alavanca de Freio' } });
    const roles = (await start((await create(city)).id)).roles!;
    expect(roles.vanguard.abilities.slice(0, 3)).toEqual(['Chave de Roda', 'Pé Firme', 'A vanguard hc']);
    expect(roles.vanguard.items[0]).toBe('Alavanca de Freio');
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][0].tools![0].parameters).toMatchObject({ required: ['vanguard'], properties: { vanguard: { required: ['h1', 'h2', 'i1'] } } });
  });

  it('se a segunda resposta cai, o que já veio certo fica', async () => {
    const first = full('B');
    first.mystic.h4 = '';
    fakeAI(first, 'erro');
    const roles = (await start((await create(city)).id)).roles!;
    expect(roles.mystic.name).toBe('B mystic');
    expect(roles.mystic.abilities[3]).toBe(PLAIN_ROLES.mystic.abilities[3]);
  });

  it('nomes de verdade não são confundidos com cópia', () => {
    for (const roles of Object.values(CATALOG_ROLES)) for (const p of roleParts()) {
      roles[p.id].abilities.forEach((n, i) => expect(echoes(n, abilityRule(p.abilities[i])), n).toBe(false));
    }
    expect(echoes('Kit de Primeiros Socorros', 'estojo para tratar quem se feriu')).toBe(false);
    expect(echoes('arma de mão que fere de perto', 'arma ou objeto de mão que fere de perto, nunca de tiro')).toBe(true);
  });

  it('mesa antiga sem heróis ganha os nomes; com heróis fica como estava', () => {
    const store = new StoryStore();
    const [empty, playing] = ['a', 'b'].map((title) => app.db.createCampaign({ title }).id);
    for (const id of [empty, playing]) store.link(id, { storyId: 'turno-da-madrugada', coverScene: 'loja' });
    const p = app.db.joinPlayer(playing, 'Ana');
    app.db.saveCharacter({ ...hero('guardian'), campaignId: playing, playerId: p.id });
    dressWaitingTables(app.db, store);
    expect(app.db.getCampaignById(empty)?.roles).toEqual(STORE);
    expect(app.db.getCampaignById(playing)?.roles).toBeUndefined();
  });
});
