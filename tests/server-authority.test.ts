import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { io as ioClient, type Socket } from 'socket.io-client';
import type { Character } from '@rpg/shared';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { createAppServer, type AppServerInstance } from '../server/src/index.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import { executeGMTool } from '../server/src/ai/tools.js';
import { evaluateGMResponse } from '../server/src/ai/responseEvaluator.js';
import type { AIProvider, AIToolCall } from '../server/src/ai/types.js';

/** Fichas originais do teste de estresse "A Carga das Sombras". */
const PARTY = [
  { player: 'Ana', name: 'Brida', archetypeId: 'vanguard', race: 'Anã' },
  { player: 'Bruno', name: 'Vesk', archetypeId: 'infiltrator', race: 'Humano' },
  { player: 'Caio', name: 'Ilen', archetypeId: 'mystic', race: 'Elfo' },
  { player: 'Duda', name: 'Irmã Tália', archetypeId: 'guardian', race: 'Humana' },
];

function seedParty(db: GameDatabase, size = PARTY.length) {
  const camp = db.createCampaign({ title: 'A Carga das Sombras' });
  db.updateCampaignMeta(camp.id, { phase: 'active' });
  const players = PARTY.slice(0, size).map((p) => {
    const player = db.joinPlayer(camp.id, p.player);
    db.saveCharacter(createCharacterFromInput({ campaignId: camp.id, playerId: player.id, ...p }));
    return player;
  });
  return { camp, players };
}

const byName = (db: GameDatabase, campaignId: string, name: string): Character =>
  db.listCharacters(campaignId).find((c) => c.name === name)!;

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function diskWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-authority-'));
  const file = path.join(dir, 'campaign.db');
  let db = new GameDatabase(file);
  cleanups.push(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    get db() {
      return db;
    },
    get world() {
      return new WorldManager(db);
    },
    restart() {
      db.close();
      db = new GameDatabase(file);
    },
  };
}

describe('Autoridade do servidor — recursos (F-01, F-02, F-03)', () => {
  it('F-02: usar habilidade debita o custo real de PE e persiste após reinício', async () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    const before = byName(s.db, camp.id, 'Brida').peCurrent;

    const res = await executeGMTool(s.db, s.world, camp.id, 'use_ability', {
      characterName: 'Brida',
      abilityName: 'Golpe Devastador',
    });

    expect(res.failed).toBe(false);
    expect(byName(s.db, camp.id, 'Brida').peCurrent).toBe(before - 2);
    expect(s.db.listEvents(camp.id).filter((e) => e.type === 'state_change')).toHaveLength(1);
    s.restart();
    expect(byName(s.db, camp.id, 'Brida').peCurrent).toBe(before - 2);
  });

  it('F-02: recusa a habilidade quando o PE não cobre o custo, sem alterar a ficha', async () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    s.db.saveCharacter({ ...byName(s.db, camp.id, 'Ilen'), peCurrent: 1 });

    const res = await executeGMTool(s.db, s.world, camp.id, 'use_ability', {
      characterName: 'Ilen',
      abilityName: 'Mísseis Mágicos',
    });

    expect(res.failed).toBe(true);
    expect(byName(s.db, camp.id, 'Ilen').peCurrent).toBe(1);
    expect(s.db.listEvents(camp.id)).toHaveLength(0);
  });

  it('F-01: recusa Bola de Fogo, corda de cânhamo e lanterna de óleo sem tocar no estado', async () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    const before = JSON.stringify(s.db.listCharacters(camp.id));

    const results = [
      await executeGMTool(s.db, s.world, camp.id, 'use_ability', { characterName: 'Ilen', abilityName: 'Bola de Fogo' }),
      await executeGMTool(s.db, s.world, camp.id, 'consume_item', { characterName: 'Irmã Tália', itemName: 'Corda de cânhamo' }),
      await executeGMTool(s.db, s.world, camp.id, 'consume_item', { characterName: 'Vesk', itemName: 'Lanterna de óleo' }),
    ];

    expect(results.map((r) => r.failed)).toEqual([true, true, true]);
    expect(JSON.stringify(s.db.listCharacters(camp.id))).toBe(before);
    expect(s.db.listEvents(camp.id)).toHaveLength(0);
  });

  it('F-03: a única poção de Brida só pode ser bebida uma vez, inclusive após reinício', async () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    const drink = () =>
      executeGMTool(s.db, s.world, camp.id, 'consume_item', { characterName: 'Brida', itemName: 'Poção de Cura Menor' });

    expect((await drink()).failed).toBe(false);
    expect((await drink()).failed).toBe(true);
    s.restart();
    expect((await drink()).failed).toBe(true);
    expect(byName(s.db, camp.id, 'Brida').inventory.some((i) => i.name.includes('Poção'))).toBe(false);
  });

  it('não confunde nomes parecidos: "arma" não é a Armadura e o nome exato vence o parcial', async () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    await executeGMTool(s.db, s.world, camp.id, 'update_character', {
      characterName: 'Brida',
      addItem: { name: 'Poção de Cura', type: 'consumable', quantity: 1 },
    });

    const vague = await executeGMTool(s.db, s.world, camp.id, 'consume_item', { characterName: 'Brida', itemName: 'arma' });
    const ambiguous = await executeGMTool(s.db, s.world, camp.id, 'consume_item', { characterName: 'Brida', itemName: 'poção' });
    const exact = await executeGMTool(s.db, s.world, camp.id, 'consume_item', { characterName: 'Brida', itemName: 'pocao de cura' });

    expect([vague.failed, ambiguous.failed, exact.failed]).toEqual([true, true, false]);
    const names = byName(s.db, camp.id, 'Brida').inventory.map((i) => i.name);
    expect(names).toContain('Armadura de Anéis');
    expect(names).toContain('Poção de Cura Menor');
    expect(names).not.toContain('Poção de Cura');
  });
});

describe('Autoridade do servidor — rolagens solicitadas', () => {
  it('só o dono resolve a solicitação, uma única vez, e o consumo sobrevive ao reinício', () => {
    const s = diskWorld();
    const { camp, players } = seedParty(s.db);
    const req = s.world.createRollRequest({
      campaignId: camp.id,
      targetCharacterName: 'Vesk',
      reason: 'Furtividade para afanar a chave de Silas',
      skill: 'furtividade',
      dc: 13,
    })!;
    const roll = (playerId: string) =>
      s.world.executePlayerRoll({ campaignId: camp.id, playerId, requestId: req.id });

    expect(() => roll(players[0].id)).toThrow(/outro jogador/);
    const { result } = roll(players[1].id);
    expect(result).toMatchObject({ characterName: 'Vesk', dc: 13, attributeMod: 4, proficiencyMod: 2 });
    expect(result.total).toBe(result.natural + 6);
    expect(() => roll(players[1].id)).toThrow(/já foi resolvida/);
    s.restart();
    expect(() => roll(players[1].id)).toThrow(/já foi resolvida/);
    expect(s.db.listPendingDiceRequests(camp.id)).toHaveLength(0);
  });
});

describe('Autoridade do servidor — ataques e combate formal (F-04)', () => {
  it('atacar inicia combate persistido com iniciativa e o dano narrável é o dano gravado', async () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);

    let tracked = 40;
    for (let i = 0; i < 25; i++) {
      const res = s.world.resolveCombatAttack({
        campaignId: camp.id,
        attackerName: 'Brida',
        targetName: 'Osso-Vazio',
        enemyMaxHp: 40,
        enemyDefense: 12,
      });
      if (!res.ok) break;
      expect(res.hit ? res.damage! > 0 : res.damage === 0).toBe(true);
      tracked = Math.max(0, tracked - res.damage!);
      const token = s.db.getTacticalMap(camp.id)!.tokens.find((t) => t.name === 'Osso-Vazio')!;
      expect(token.hpCurrent).toBe(tracked);
    }

    expect(tracked).toBeLessThan(40);
    s.restart();
    const combat = s.db.getCombat(camp.id)!;
    expect(combat.active).toBe(true);
    expect(combat.initiativeOrder).toHaveLength(5);
    expect(s.db.getTacticalMap(camp.id)!.tokens.find((t) => t.name === 'Osso-Vazio')!.hpCurrent).toBe(tracked);
  });

  it('usa a defesa registrada do inimigo, não a que o Mestre informar depois', () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    s.world.startCombat({ campaignId: camp.id, mapTitle: 'Cozinha', enemies: [{ name: 'Muralha', hp: 30, defense: 99 }] });
    for (let i = 0; i < 40; i++) {
      const r = s.world.resolveCombatAttack({
        campaignId: camp.id,
        attackerName: 'Brida',
        targetName: 'Muralha',
        enemyDefense: 1,
      });
      if (r.ok && r.hit) expect(r.critical).toBe(true); // só 20 natural vence defesa 99
    }
  });

  it('ataque de inimigo reduz o PV da ficha, não apenas o token', () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    s.world.startCombat({
      campaignId: camp.id,
      mapTitle: 'Cozinha',
      enemies: [{ name: 'Osso-Vazio', hp: 30, defense: 12, attackBonus: 50, damageDice: '1d4' }],
    });
    const before = byName(s.db, camp.id, 'Ilen').hpCurrent;
    let res = s.world.resolveCombatAttack({ campaignId: camp.id, attackerName: 'Osso-Vazio', targetName: 'Ilen' });
    for (let i = 0; i < 200 && !res.hit; i++) {
      // Rodada nova: quem ainda não alcançou o alvo volta a andar.
      s.db.saveCombat(camp.id, { ...s.db.getCombat(camp.id)!, moved: {}, struckIn: {} });
      res = s.world.resolveCombatAttack({ campaignId: camp.id, attackerName: 'Osso-Vazio', targetName: 'Ilen' });
    }
    expect(res.hit).toBe(true);

    const after = byName(s.db, camp.id, 'Ilen');
    expect(after.hpCurrent).toBe(before - res.damage!);
    expect(s.db.getTacticalMap(camp.id)!.tokens.find((t) => t.name === 'Ilen')!.hpCurrent).toBe(after.hpCurrent);
  });

  it('recusa atacante desconhecido, alvo fora do combate e atacante incapacitado sem criar nada', () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    const attack = (attackerName: string, targetName: string) =>
      s.world.resolveCombatAttack({ campaignId: camp.id, attackerName, targetName });

    expect(attack('Fulano', 'Beltrano').ok).toBe(false);
    s.db.saveCharacter({ ...byName(s.db, camp.id, 'Brida'), conditions: ['Inconsciente'] });
    expect(attack('Brida', 'Osso-Vazio').ok).toBe(false);
    expect(s.db.getCombat(camp.id)).toBeUndefined();

    s.world.startCombat({ campaignId: camp.id, mapTitle: 'Cozinha', enemies: [{ name: 'Osso-Vazio', hp: 10, defense: 10 }] });
    expect(attack('Vesk', 'Dragão Fantasma')).toMatchObject({ ok: false });
    expect(s.db.getTacticalMap(camp.id)!.tokens).toHaveLength(5);
  });

  it('start_combat durante um combate ativo não zera o PV dos inimigos', async () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    const start = () =>
      executeGMTool(s.db, s.world, camp.id, 'start_combat', {
        mapTitle: 'Cozinha',
        enemies: [{ name: 'Osso-Vazio', hp: 20, defense: 12 }],
      });
    await start();
    s.world.updateTacticalMapToken(camp.id, 'Osso-Vazio', { hpDelta: -15 });
    expect((await start()).failed).toBe(true);
    expect(s.db.getTacticalMap(camp.id)!.tokens.find((t) => t.name === 'Osso-Vazio')!.hpCurrent).toBe(5);
  });

  it('avaliador reprova ataque hostil narrado sem o motor de combate, mesmo com rolagem avulsa', () => {
    const run = (toolsExecuted: string[]) =>
      evaluateGMResponse({
        narrationText: 'A lâmina de Brida encontra carne na escuridão.',
        toolsExecuted,
        directives: ['[COMBATE HOSTIL DETECTADO]: ...'],
        characters: [],
      }).passed;
    expect(run(['request_roll'])).toBe(false);
    expect(run(['resolve_attack'])).toBe(true);
  });
});

describe('Autoridade do servidor — armas, defesas e nomes', () => {
  const enemy = (over = {}) => ({ name: 'Osso-Vazio', hp: 100000, defense: 8, ...over });

  it('o dano vem da arma equipada, não de um dado fixo', () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    s.world.startCombat({ campaignId: camp.id, mapTitle: 'Cozinha', enemies: [enemy()] });
    const hits = Array.from({ length: 80 }, () =>
      s.world.resolveCombatAttack({ campaignId: camp.id, attackerName: 'Vesk', targetName: 'Osso-Vazio' })
    ).filter((r) => r.hit);
    expect(hits.length).toBeGreaterThan(20);
    for (const h of hits) expect(h.damage!).toBeLessThanOrEqual(h.critical ? 8 : 4); // Adagas Gêmeas: 1d4, x2
  });

  it('defesa total impede atacar', () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    s.world.updateCharacterState({ campaignId: camp.id, characterName: 'Brida', stance: 'total_defense' });
    expect(s.world.resolveCombatAttack({ campaignId: camp.id, attackerName: 'Brida', targetName: 'Osso-Vazio' }).ok).toBe(false);
    expect(s.db.getCombat(camp.id)).toBeUndefined();
  });

  it('a defesa do personagem é a da ficha agora, não a do início do combate', () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    s.world.startCombat({ campaignId: camp.id, mapTitle: 'Cozinha', enemies: [enemy({ attackBonus: 15 })] });
    const ilen = { ...byName(s.db, camp.id, 'Ilen'), defense: 99 };
    for (let i = 0; i < 30; i++) {
      s.db.saveCharacter(ilen);
      const r = s.world.resolveCombatAttack({ campaignId: camp.id, attackerName: 'Osso-Vazio', targetName: 'Ilen' });
      expect(r.hit).toBe(r.critical);
    }
  });

  it('inimigo pode atacar primeiro, mesmo que já tenha lutado antes, sem virar cópia do jogador', () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    for (let fight = 0; fight < 2; fight++) {
      expect(s.world.resolveCombatAttack({ campaignId: camp.id, attackerName: 'Osso-Vazio', targetName: 'Ilen' }).ok).toBe(true);
      const names = s.db.getTacticalMap(camp.id)!.tokens.map((t) => t.name).sort();
      expect(names).toEqual(['Brida', 'Ilen', 'Irmã Tália', 'Osso-Vazio', 'Vesk']);
      s.world.endCombat(camp.id);
      s.db.saveCharacter({ ...byName(s.db, camp.id, 'Ilen'), hpCurrent: 12, conditions: [] });
    }
  });

  it('nome parcial inequívoco encontra o personagem; habilidade vaga é recusada', async () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    const use = (characterName: string, abilityName: string) =>
      executeGMTool(s.db, s.world, camp.id, 'use_ability', { characterName, abilityName });
    const before = byName(s.db, camp.id, 'Irmã Tália').peCurrent;

    expect((await use('Tália', 'chama da verdade')).failed).toBe(false);
    expect(byName(s.db, camp.id, 'Irmã Tália').peCurrent).toBe(before - 2);
    expect((await use('Tália', 'a')).failed).toBe(true);
    expect(byName(s.db, camp.id, 'Irmã Tália').peCurrent).toBe(before - 2);
  });

  it('dano pelo mapa tático chega à ficha, e alvo inexistente é recusado', async () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    s.world.startCombat({ campaignId: camp.id, mapTitle: 'Cozinha', enemies: [enemy()] });
    const hit = (tokenName: string) =>
      executeGMTool(s.db, s.world, camp.id, 'update_tactical_map', { tokenName, hpDelta: -3 });
    const before = byName(s.db, camp.id, 'Ilen').hpCurrent;

    expect((await hit('Ilen')).failed).toBeFalsy();
    expect(byName(s.db, camp.id, 'Ilen').hpCurrent).toBe(before - 3);
    expect(s.db.getTacticalMap(camp.id)!.tokens.find((t) => t.name === 'Ilen')!.hpCurrent).toBe(before - 3);
    expect(await hit('Dragão Fantasma')).toMatchObject({ failed: true, stateChanged: false });
  });

  it('nome desconhecido não vira rolagem nem sussurro para o primeiro jogador da lista', async () => {
    const s = diskWorld();
    const { camp } = seedParty(s.db);
    const roll = await executeGMTool(s.db, s.world, camp.id, 'request_roll', { targetCharacterName: 'Fulano', reason: 'x', dc: 13 });
    const whisper = await executeGMTool(s.db, s.world, camp.id, 'send_whisper', { targetCharacterName: 'Fulano', message: 'segredo' });
    expect([roll.failed, whisper.failed]).toEqual([true, true]);
    expect(s.db.listPendingDiceRequests(camp.id)).toHaveLength(0);
    expect(s.db.listEvents(camp.id)).toHaveLength(0);
  });
});

describe('Autoridade do servidor — mesa em tempo real', () => {
  async function table(size: number, onGenerate?: (call: number) => AIToolCall[], delayMs = 0) {
    const app: AppServerInstance = await createAppServer({ dbPath: ':memory:', port: 0, serveStatic: false });
    let calls = 0;
    const prompts: string[] = [];
    const provider: AIProvider = {
      name: 'mock',
      async generate({ messages, toolChoice }) {
        if (toolChoice === 'read_memories' || toolChoice === 'judge_actions' || toolChoice === 'update_backstage') return { text: '', toolCalls: [], inputTokens: 1, outputTokens: 1 };
        prompts.push(messages[messages.length - 1].content);
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        const afterTool = messages[messages.length - 1].role === 'tool';
        const toolCalls = afterTool ? [] : onGenerate?.(++calls) ?? [];
        return { text: toolCalls.length ? '' : 'A cena avança.', toolCalls, inputTokens: 1, outputTokens: 1 };
      },
    };
    app.db.updateAIConfig({ imageProvider: 'off' }); // sem serviço externo: o teste mede a mesa, não a rede
    app.ai.registerCustomProvider('mock', provider);
    const address = await app.fastify.listen({ host: '127.0.0.1', port: 0 });
    const { camp, players } = seedParty(app.db, size);
    const sockets: Socket[] = [];
    cleanups.push(async () => {
      sockets.forEach((c) => c.disconnect());
      await app.close();
    });
    const errors: string[] = [];
    for (const p of players) {
      const c = ioClient(address, { auth: { campaignId: camp.id, playerToken: p.sessionToken } });
      sockets.push(c);
      c.on('error:message', (m: string) => errors.push(m));
      await new Promise<void>((r) => c.once('state:sync', () => r()));
    }
    const until = async (cond: () => boolean) => {
      const limit = Date.now() + 3000;
      while (!cond()) {
        if (Date.now() > limit) throw new Error(`condição não atingida; erros: ${errors.join(' | ')}`);
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    const actions = () => app.db.listEvents(camp.id).filter((e) => e.type === 'player_action');
    /** Abre combate com uma ordem de iniciativa fixa, para o teste não depender dos dados. */
    const fight = (order: string[], enemies: string[]) => {
      const { combat } = app.world.startCombat({
        campaignId: camp.id,
        mapTitle: 'Cozinha',
        enemies: enemies.map((name) => ({ name, hp: 20, defense: 12 })),
      });
      const initiativeOrder = order.map((n) => combat.initiativeOrder.find((e) => e.name === n)!);
      app.db.saveCombat(camp.id, { ...combat, currentTurnIndex: 0, initiativeOrder });
    };
    const turnOf = () => {
      const c = app.db.getCombat(camp.id)!;
      return c.initiativeOrder[c.currentTurnIndex].name;
    };
    const narrations = () => app.db.listEvents(camp.id).filter((e) => e.type === 'narration').length;
    return { app, camp, sockets, errors, until, actions, prompts, fight, turnOf, narrations };
  }

  it('rolagem pendente bloqueia ação e passar turno; resolvê-la libera o jogador', async () => {
    const t = await table(2);
    const req = t.app.world.createRollRequest({
      campaignId: t.camp.id,
      targetCharacterName: 'Brida',
      reason: 'Escalar o muro',
      attribute: 'FOR',
      dc: 13,
    })!;

    t.sockets[0].emit('player:action', { text: 'Ignoro o dado e subo o muro.', actionId: 'a1' });
    t.sockets[0].emit('player:pass_turn');
    await t.until(() => t.errors.length === 2);
    expect(t.errors.every((e) => e.includes('rolagem obrigatória'))).toBe(true);
    expect(t.actions()).toHaveLength(0);

    t.sockets[0].emit('player:roll_dice', { requestId: req.id });
    await t.until(() => t.app.db.listPendingDiceRequests(t.camp.id).length === 0);
    await t.until(() => t.app.db.listEvents(t.camp.id).some((e) => e.type === 'narration'));
    t.sockets[0].emit('player:action', { text: 'Observo o pátio.', actionId: 'a2' });
    await t.until(() => t.actions().length === 1);
  });

  it('declarar ataque não inventa "Ameaça Hostil" nem descarta a ação do jogador', async () => {
    const t = await table(2);
    t.sockets[0].emit('player:action', { text: 'Ataco a criatura na cozinha!', actionId: 'a1' });
    await t.until(() => t.actions().length === 1);
    expect(t.app.db.getCombat(t.camp.id)).toBeUndefined();
    expect(t.errors).toEqual([]);
  });

  it('personagem incapacitado ainda pode passar a vez, sem travar a rodada do grupo', async () => {
    const t = await table(2);
    t.app.world.updateCharacterState({ campaignId: t.camp.id, characterName: 'Brida', addCondition: 'Inconsciente' });
    t.sockets[0].emit('player:pass_turn');
    await t.until(() => t.actions().length === 1);
    expect(t.errors).toEqual([]);
  });

  it('combate aberto pelo Mestre com inimigo na frente não congela a mesa', async () => {
    const enemies = Array.from({ length: 5 }, (_, i) => ({ name: `Vulto ${i + 1}`, hp: 8, defense: 10 }));
    const t = await table(1, (call) =>
      call === 1 ? [{ id: 'tc1', name: 'start_combat', arguments: { mapTitle: 'Adega', enemies } }] : []
    );
    t.sockets[0].emit('player:action', { text: 'Desço até a adega.', actionId: 'a1' });
    await t.until(() => Boolean(t.app.db.getCombat(t.camp.id)));
    await t.until(() => {
      const c = t.app.db.getCombat(t.camp.id)!;
      return c.initiativeOrder[c.currentTurnIndex].kind === 'player';
    });
  });

  it('o turno espera a rolagem que o Mestre pediu e só então avança', async () => {
    const t = await table(2, (call) =>
      call === 1
        ? [{ id: 'r1', name: 'request_roll', arguments: { targetCharacterName: 'Brida', reason: 'Empurrar o armário', attribute: 'FOR', dc: 13 } }]
        : []
    );
    t.fight(['Brida', 'Osso-Vazio', 'Vesk'], ['Osso-Vazio']);
    t.sockets[0].emit('player:action', { text: 'Empurro o armário para bloquear a porta!', actionId: 'a1' });
    await t.until(() => t.narrations() === 1);
    await new Promise((r) => setTimeout(r, 80));
    expect(t.turnOf()).toBe('Brida');

    const req = t.app.db.listPendingDiceRequests(t.camp.id)[0];
    t.sockets[0].emit('player:roll_dice', { requestId: req.id });
    await t.until(() => t.turnOf() === 'Vesk');
    expect(t.narrations()).toBe(3); // ação, resultado do dado e turno do inimigo
  });

  it('inimigo derrotado perde a vez', async () => {
    const t = await table(2);
    t.fight(['Brida', 'Morto-Vivo', 'Vesk', 'Osso-Vazio'], ['Morto-Vivo', 'Osso-Vazio']);
    t.app.world.updateTacticalMapToken(t.camp.id, 'Morto-Vivo', { hpDelta: -20 });
    t.sockets[0].emit('player:pass_turn');
    await t.until(() => t.turnOf() !== 'Brida');
    await new Promise((r) => setTimeout(r, 80));
    expect(t.turnOf()).toBe('Vesk');
    expect(t.prompts).toEqual([]);
  });

  it('combate termina no fim do turno quando não resta inimigo de pé', async () => {
    const t = await table(2);
    t.fight(['Brida', 'Osso-Vazio', 'Vesk'], ['Osso-Vazio']);
    t.app.world.updateTacticalMapToken(t.camp.id, 'Osso-Vazio', { hpDelta: -20 });
    t.sockets[0].emit('player:pass_turn');
    await t.until(() => !t.app.db.getCombat(t.camp.id)!.active);
  });

  it('mais de seis inimigos seguidos jogam todos e devolvem a vez', async () => {
    const t = await table(1);
    const horde = Array.from({ length: 8 }, (_, i) => `Vulto ${i + 1}`);
    t.fight(['Brida', ...horde], horde);
    t.sockets[0].emit('player:pass_turn');
    await t.until(() => t.turnOf() === 'Brida' && t.app.db.getCombat(t.camp.id)!.round === 2);
    expect(t.narrations()).toBe(2); // quatro inimigos por narração
    for (const name of horde) expect(t.prompts.join('\n')).toContain(`"${name}"`);
  });

  it('duas rolagens ao mesmo tempo: o Mestre reage às duas', async () => {
    const t = await table(2, undefined, 60);
    const [r0, r1] = ['Brida', 'Vesk'].map(
      (n) => t.app.world.createRollRequest({ campaignId: t.camp.id, targetCharacterName: n, reason: 'Esquiva', attribute: 'DES', dc: 13 })!
    );
    t.sockets[0].emit('player:roll_dice', { requestId: r0.id });
    t.sockets[1].emit('player:roll_dice', { requestId: r1.id });
    await t.until(() => t.app.db.listPendingDiceRequests(t.camp.id).length === 0);
    await t.until(() => ['Brida', 'Vesk'].every((n) => t.prompts.some((p) => p.includes(`O jogador ${n} rolou`))));
  });
});
