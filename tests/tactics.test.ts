import { afterEach, describe, expect, it } from 'vitest';
import { SCENERY, canReach, characterSpeed, planApproach, reachable, weaponReach, type Scenery, type TacticalMapState } from '@rpg/shared';
import { createAppServer, type AppServerInstance } from '../server/src/index.js';
import { createBattleMap } from '../server/src/engine/combat.js';
import { layoutsOf, pickScenery, startingCells } from '../server/src/engine/scenery.js';
import { rollDiceExpression } from '../server/src/engine/dice.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';

const sceneries = Object.keys(SCENERY) as Scenery[];
let app: AppServerInstance;
afterEach(async () => app?.close());

/** Herói em (1,1) e inimigo em (8,1) num campo aberto, para contar casas sem sorte. */
async function duel(archetypeId: string, enemies = [{ name: 'Lobo', hp: 50, defense: 1 }]) {
  app = await createAppServer({ dbPath: ':memory:', serveStatic: false });
  const id = app.db.createCampaign({ title: 'Luta' }).id;
  const player = app.db.joinPlayer(id, 'Kael');
  app.db.saveCharacter(createCharacterFromInput({ campaignId: id, playerId: player.id, name: 'Kael', race: 'Humano', archetypeId }));
  const { combat, tacticalMap } = app.world.startCombat({ campaignId: id, mapTitle: 'Arena', enemies });
  const order = (name: string) => combat.initiativeOrder.findIndex((e) => e.name === name);
  app.db.saveCombat(id, { ...combat, currentTurnIndex: order('Kael') });
  app.db.saveTacticalMap(id, {
    ...tacticalMap,
    tiles: tacticalMap.tiles.map((row) => row.map(() => 'floor' as const)),
    tokens: tacticalMap.tokens.map((t, i) => ({ ...t, x: t.kind === 'player' ? 1 : 8, y: 1 + (t.kind === 'player' ? 0 : i - 1) })),
  });
  const token = (name: string) => app.db.getTacticalMap(id)!.tokens.find((t) => t.name === name)!;
  const place = (name: string, x: number, y: number) =>
    app.db.saveTacticalMap(id, { ...app.db.getTacticalMap(id)!, tokens: app.db.getTacticalMap(id)!.tokens.map((t) => (t.name === name ? { ...t, x, y } : t)) });
  const act = (name: string) => app.db.saveCombat(id, { ...app.db.getCombat(id)!, currentTurnIndex: order(name) });
  return { id, player, token, place, act, sheet: () => app.world.findCharacter(id, 'Kael')!, use: (abilityName: string, targetName?: string) => app.world.useAbilityForCharacter({ campaignId: id, characterName: 'Kael', abilityName, targetName }) };
}

describe('Cenários', () => {
  it.each(sceneries)('%s: todo desenho cabe em 10x8, é ligado e deixa os lados se alcançarem', (scenery) => {
    for (const tiles of layoutsOf(scenery)) {
      expect(tiles).toHaveLength(8);
      for (const row of tiles) expect(row.length === 10 && row.every(Boolean)).toBe(true);
      const left = startingCells(tiles, 'left');
      const right = startingCells(tiles, 'right');
      const grid = { width: 10, height: 8, tiles, tokens: [] };
      const from = reachable(grid, left[0], Infinity);
      for (const c of [...left, ...right]) expect(from.has(`${c.x},${c.y}`)).toBe(true);
      expect(from.get(`${right[0].x},${right[0].y}`)).toBeLessThanOrEqual(7);
    }
  });

  it('o lugar da cena escolhe o mapa, e seis inimigos não se empilham', () => {
    expect(pickScenery('Convés do Galeão')).toBe('navio');
    expect(pickScenery('Confronto Imediato', 'A taverna do Javali')).toBe('taverna');
    expect(pickScenery('Arena', undefined, 'nada')).toBe('masmorra');
    const foes = Array.from({ length: 9 }, (_, i) => ({ name: `Rato ${i}`, hp: 3, defense: 8 }));
    for (const s of sceneries) {
      const map = createBattleMap('x', s, [], foes);
      expect(new Set(map.tokens.map((t) => `${t.x},${t.y}`)).size).toBe(9);
    }
  });
});

describe('Alcance', () => {
  const grid = (rows: string[], a: [number, number], b: [number, number]) =>
    ({ title: '', width: rows[0].length, height: rows.length, tiles: rows.map((r) => [...r].map((c) => (c === '#' ? 'wall' : c === '~' ? 'water' : 'floor'))), tokens: [{ id: 'a', x: a[0], y: a[1], hpCurrent: 1 }, { id: 'b', x: b[0], y: b[1], hpCurrent: 1 }] }) as unknown as TacticalMapState;

  it('lê o alcance das armas e a velocidade das armaduras', () => {
    expect(weaponReach({ name: 'Espada Longa' })).toBe(1);
    expect(weaponReach({ name: 'Adagas', range: '1,5m / 9m' })).toBe(6);
    expect(weaponReach({ name: 'Arco e Flechas de Guerra' })).toBeGreaterThan(9);
    expect(weaponReach({ name: 'Pistola velha' })).toBeGreaterThan(9);
    const c = (archetypeId: string, race = 'Humano') => characterSpeed(createCharacterFromInput({ campaignId: 'c', playerId: 'p', name: 'x', race, archetypeId }));
    expect([c('infiltrator'), c('warrior'), c('infiltrator', 'Anão')]).toEqual([6, 4, 4]);
  });

  it('parede bloqueia tiro, água cansa e o alvo longe rende só o avanço', () => {
    const wall = grid(['.....', '..#..', '.....'], [0, 1], [4, 1]);
    expect(canReach(wall, { x: 0, y: 1 }, { x: 4, y: 1 }, 9)).toBe(false);
    const open = grid(['..~...'], [0, 0], [5, 0]);
    expect(reachable(open, open.tokens[0], 9).get('3,0')).toBe(4);
    expect(planApproach(open, 'a', 'b', 1, 5)).toMatchObject({ status: 'move', x: 4, cost: 5 });
    expect(planApproach(open, 'a', 'b', 1, 2)).toMatchObject({ status: 'far', x: 1 });
    expect(planApproach(open, 'a', 'b', 6, 0)).toMatchObject({ status: 'ready' });
  });
});

describe('Turno no mapa', () => {
  it('ninguém atravessa o mapa em um turno, e o movimento volta no seguinte', async () => {
    const t = await duel('warrior');
    const go = (x: number) => app.world.movePlayerToken(t.id, t.player.id, x, 1);
    expect(go(7).ok).toBe(false);
    expect(go(4).ok).toBe(true);
    expect(go(6)).toMatchObject({ ok: false, reason: expect.stringContaining('resta 1 casa') });
    expect(go(5).ok).toBe(true);
    expect(go(4).reason).toContain('já andou tudo');
    app.world.nextCombatTurn(t.id);
    app.world.nextCombatTurn(t.id);
    expect(go(4).ok).toBe(true);
  });

  it('espada não alcança do outro lado; quem ataca anda, e o inimigo também', async () => {
    const t = await duel('warrior');
    const hit = (attackerName: string, targetName: string, onlyInReach = false) => app.world.resolveCombatAttack({ campaignId: t.id, attackerName, targetName, onlyInReach });
    expect(hit('Kael', 'Lobo', true).ok).toBe(false);
    expect(t.token('Kael').x).toBe(1);
    const far = hit('Kael', 'Lobo');
    expect(far).toMatchObject({ ok: true, summary: expect.stringContaining('avançou 4 casas') });
    expect(far.roll).toBeUndefined();
    expect(t.token('Kael').x).toBe(5);
    expect(hit('Lobo', 'Kael').roll).toBeDefined();
    expect(Math.abs(t.token('Lobo').x - 5)).toBe(1);
  });

  it('as adagas voam, e o resumo conta quem derrubou quem e o tesouro', async () => {
    const t = await duel('infiltrator', [{ name: 'Lobo', hp: 1, defense: 1 }]);
    t.place('Lobo', 7, 1);
    let res;
    do res = app.world.resolveCombatAttack({ campaignId: t.id, attackerName: 'Kael', targetName: 'Lobo' });
    while (!res.hit);
    expect(t.token('Kael').x).toBe(1);
    app.world.nextCombatTurn(t.id);
    app.world.updateCharacterState({ campaignId: t.id, characterName: 'Kael', goldDelta: 20 });
    app.world.endCombat(t.id);
    const cards = app.db.listEvents(t.id, 50).filter((e) => e.metadata?.card === 'fight');
    expect(cards).toHaveLength(1);
    expect(cards[0].content).toBe('Vitória em 1 rodada');
    expect(cards[0].metadata).toMatchObject({ detail: 'Kael: 1 de dano em 1 acerto, derrubou Lobo', reward: 'Kael: 20 PO' });
  });
});

describe('Habilidades sem dano', () => {

  it('proteção sobe a defesa, vence no prazo e some com a luta', async () => {
    for (let i = 0; i < 30; i++) expect(rollDiceExpression('1').total).toBe(1);
    const t = await duel('warrior');
    const { reflexos, fortitude } = t.sheet().defenses;
    expect(t.use('Muralha de Aço').ok).toBe(true);
    expect(t.sheet().defenses).toMatchObject({ reflexos: reflexos + 3, fortitude: fortitude + 3 });
    expect(t.sheet().defense).toBe(reflexos + 3);
    app.world.nextCombatTurn(t.id);
    expect(t.sheet().defense).toBe(reflexos + 3);
    app.world.nextCombatTurn(t.id);
    expect(t.sheet().defense).toBe(reflexos);
    t.use('Muralha de Aço');
    app.world.endCombat(t.id);
    expect(t.sheet().defense).toBe(reflexos);
  });

  it('o grito só abala quem está perto, e sem ninguém perto não gasta energia', async () => {
    const t = await duel('warrior');
    const pe = t.sheet().peCurrent;
    expect(t.use('Grito de Guerra').ok).toBe(false);
    expect(t.sheet().peCurrent).toBe(pe);
    t.place('Lobo', 3, 1);
    app.db.saveCharacter({ ...t.sheet(), attributes: { ...t.sheet().attributes, CAR: 30 } });
    expect(t.use('Grito de Guerra').summary).toContain('abalado');
    expect(t.token('Lobo').effects).toMatchObject([{ attack: -2, reflexos: -2 }]);
    expect(t.sheet().peCurrent).toBe(pe - 3);
    for (let i = 0; i < 12; i++) app.world.nextCombatTurn(t.id);
    expect(t.token('Lobo').effects).toEqual([]);
  });

  it('cura devolve vida, estanca o sangue e não se gasta à toa', async () => {
    const t = await duel('guardian');
    expect(t.use('Curar Ferimentos Leves').summary).toContain('vida cheia');
    app.db.saveCharacter({ ...t.sheet(), hpCurrent: 2, conditions: ['Sangrando'] });
    expect(t.use('Curar Ferimentos Leves').ok).toBe(true);
    expect(t.sheet().hpCurrent).toBeGreaterThanOrEqual(2 + Math.ceil(t.sheet().hpMax / 4));
    expect(t.sheet().conditions).not.toContain('Sangrando');
  });

  it('passo fantasma dá outro movimento, olho clínico abre a guarda e a poção cura', async () => {
    const t = await duel('infiltrator');
    app.world.movePlayerToken(t.id, t.player.id, 7, 1);
    expect(app.world.movePlayerToken(t.id, t.player.id, 1, 1).ok).toBe(false);
    expect(t.use('Passo Fantasma').ok).toBe(true);
    expect(app.world.movePlayerToken(t.id, t.player.id, 1, 1).ok).toBe(true);
    expect(t.use('Olho Clínico', 'Lobo').ok).toBe(true);
    expect(t.token('Lobo').effects).toMatchObject([{ reflexos: -2 }]);
    app.world.updateCharacterState({ campaignId: t.id, characterName: 'Kael', addItem: { name: 'Poção de Cura Menor', type: 'consumable' }, hpDelta: -8 });
    const hp = t.sheet().hpCurrent;
    expect(app.world.useHealingItem({ campaignId: t.id, characterName: 'Kael', itemName: 'Poção de Cura Menor' }).ok).toBe(true);
    expect(t.sheet().hpCurrent).toBeGreaterThan(hp);
    expect(t.sheet().inventory.some((i) => i.name.includes('Poção'))).toBe(false);
  });
});
