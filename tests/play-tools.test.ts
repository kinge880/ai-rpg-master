import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import type { CampaignPublicState } from '@rpg/shared';
import { createAppServer, type AppServerInstance } from '../server/src/index.js';
import { askMaster } from '../server/src/ai/askMaster.js';
import { applyNarratedChanges } from '../server/src/ai/stateLedger.js';
import { executeGMTool } from '../server/src/ai/tools.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import { compileGMContext } from '../server/src/memory/contextCompiler.js';
import { TurnHistory } from '../server/src/play/turnHistory.js';

describe('recursos da mesa', () => {
  let app: AppServerInstance;
  let id: string;
  let sockets: Socket[];

  const addPlayer = (name: string) => {
    const player = app.db.joinPlayer(id, name);
    app.db.saveCharacter(createCharacterFromInput({ campaignId: id, playerId: player.id, name, race: 'Humano', archetypeId: 'guardian' }));
    return player;
  };
  const sheet = (name: string) => app.world.findCharacter(id, name)!;
  const tool = (name: string, args: Record<string, unknown>) => executeGMTool(app.db, app.world, id, name, args);

  beforeEach(async () => {
    app = await createAppServer({ dbPath: ':memory:', serveStatic: false });
    app.db.updateAIConfig({ defaultProvider: 'mock', imageProvider: 'off' });
    id = app.db.createCampaign({ title: 'Mesa' }).id;
    app.db.updateCampaignMeta(id, { phase: 'active' });
    sockets = [];
  });
  afterEach(async () => {
    for (const s of sockets) s.close();
    await app.close();
  });

  it('missão concluída paga cada personagem uma única vez, também na conferência da ficha', async () => {
    addPlayer('Ana');
    addPlayer('Beto');
    expect((await tool('update_quest', { action: 'start', title: 'Achar o sino', rewardGold: 40, rewardItem: 'Chave de osso' })).failed).toBe(false);
    expect(app.db.getCampaignById(id)?.objectives).toEqual(['Achar o sino']);
    const before = sheet('Ana').gold;

    const args = { action: 'complete', title: 'achar o sino' };
    const res = await tool('update_quest', args);
    const outcome = await applyNarratedChanges({
      db: app.db,
      world: app.world,
      campaignId: id,
      narration: 'Ana recebe 40 moedas de ouro e guarda a chave de osso.',
      changes: [
        { kind: 'gold_gain', character: 'Ana', evidence: 'Ana recebe 40 moedas de ouro', amount: 40 },
        { kind: 'item_gain', character: 'Ana', evidence: 'guarda a chave de osso', item: 'chave de osso' },
      ],
      executions: [{ toolName: 'update_quest', args, authorized: true, executed: true, committed: true, output: res.output }],
    });
    expect(outcome.applied).toEqual([]);
    for (const name of ['Ana', 'Beto']) {
      expect(sheet(name).gold).toBe(before + 40);
      expect(sheet(name).inventory.filter((i) => i.name === 'Chave de osso')).toHaveLength(1);
      expect(sheet(name).xp).toBe(50);
    }
    expect((await tool('update_quest', args)).failed).toBe(true);
    expect(app.db.getCampaignById(id)?.objectives).toEqual([]);
  });

  it('subir de nível dá pontos que aumentam o atributo até o teto', () => {
    addPlayer('Ana');
    expect(app.world.raiseAttribute(id, 'Ana', 'FOR').ok).toBe(false);
    app.world.updateCharacterState({ campaignId: id, characterName: 'Ana', xpDelta: 100 });
    const before = sheet('Ana');
    expect(before.attributePoints).toBe(2);
    app.world.raiseAttribute(id, 'Ana', 'CON');
    app.world.raiseAttribute(id, 'Ana', 'CON');
    const after = sheet('Ana');
    expect(after.attributePoints).toBe(0);
    expect(after.attributeScores.CON).toBe(before.attributeScores.CON + 2);
    expect(after.attributes.CON).toBe(before.attributes.CON + 1);
    expect(after.hpMax).toBe(before.hpMax + after.level);
    app.db.saveCharacter({ ...after, attributePoints: 1, attributeScores: { ...after.attributeScores, FOR: 20 } });
    expect(app.world.raiseAttribute(id, 'Ana', 'FOR').ok).toBe(false);
  });

  it('voltar a rodada devolve ficha, missões, mapa e crônica, e mantém as notas', async () => {
    addPlayer('Ana');
    await tool('update_quest', { action: 'start', title: 'Achar o sino' });
    const history = new TurnHistory(app.db);
    const state = () => JSON.stringify([app.db.listCharacters(id), app.db.getQuests(id), app.db.getWorldMap(id), app.db.getCampaignSecrets(id), app.db.getCampaignById(id), app.db.listEvents(id)]);
    const before = state();
    history.begin(id);
    expect(history.canRevert(id)).toBe(false);

    app.db.addEvent({ campaignId: id, type: 'player_action', visibility: 'public', actorName: 'Ana', content: 'Compro uma corda' });
    await tool('trade', { characterName: 'Ana', action: 'buy', itemName: 'Corda', gold: 5 });
    await tool('update_character', { characterName: 'Ana', hpDelta: -4 });
    await tool('update_quest', { action: 'complete', title: 'Achar o sino' });
    await tool('update_narrative_plan', { pendingConsequences: ['O ferreiro quer vingança'] });
    app.db.saveGmNotes(id, [{ id: 'n1', text: 'Lutas curtas', author: 'Ana' }]);
    app.db.addEvent({ campaignId: id, type: 'narration', visibility: 'public', content: 'A corda é sua.' });
    expect(state()).not.toBe(before);

    expect(history.revert(id).map((e) => e.content)).toEqual(['Compro uma corda']);
    expect(state()).toBe(before);
    expect(app.db.getGmNotes(id)).toHaveLength(1);
    expect(history.canRevert(id)).toBe(false);
  });

  it('voltar a rodada restaura memórias encadeadas e resumos', () => {
    addPlayer('Ana');
    const fact = { memoryType: 'fact' as const, subject: 'ferreiro', predicate: 'humor', aliases: '', status: 'confirmed' as const, sourceEventIds: [], visibility: 'public' as const, knownBy: [], importance: 0.5, confidence: 1 };
    const first = app.db.addCampaignMemory({ ...fact, campaignId: id, object: 'calmo', content: 'O ferreiro está calmo.' });
    const second = app.db.supersedeCampaignMemory(id, first.id, { ...fact, object: 'bravo', content: 'O ferreiro está bravo.' });
    const memories = () => JSON.stringify(app.db.db.prepare('SELECT * FROM campaign_memories WHERE campaign_id = ? ORDER BY id').all(id));
    const before = memories();
    const history = new TurnHistory(app.db);
    history.begin(id);
    app.db.supersedeCampaignMemory(id, second.id, { ...fact, object: 'morto', content: 'O ferreiro morreu.' });
    const ev = app.db.addEvent({ campaignId: id, type: 'narration', visibility: 'public', content: 'O ferreiro cai.' });
    app.db.addMemorySummary(id, 'O ferreiro morreu.', ev.id);
    history.revert(id);
    expect(memories()).toBe(before);
    expect(app.db.listMemorySummaries(id)).toHaveLength(0);
    expect(app.db.listEvents(id).some((e) => e.id === ev.id)).toBe(false);
  });

  it('rodada com dado não volta atrás', async () => {
    addPlayer('Ana');
    const history = new TurnHistory(app.db);
    history.begin(id);
    await tool('request_roll', { targetCharacterName: 'Ana', reason: 'Escalar', attribute: 'FOR', dc: 13 });
    app.db.addEvent({ campaignId: id, type: 'narration', visibility: 'public', content: 'Role.' });
    expect(history.canRevert(id)).toBe(false);
  });

  it('notas e missões chegam ao Mestre', async () => {
    addPlayer('Ana');
    app.db.saveGmNotes(id, [{ id: 'n1', text: 'Meu personagem nunca mente', author: 'Ana' }]);
    await tool('update_quest', { action: 'start', title: 'Achar o sino' });
    const prompt = JSON.stringify(compileGMContext(app.db, id));
    expect(prompt).toContain('Meu personagem nunca mente');
    expect(prompt).toContain('Achar o sino');
  });

  it('perguntar ao Mestre não leva segredos nem ações secretas dos outros à IA', async () => {
    const ana = addPlayer('Ana');
    const beto = addPlayer('Beto');
    app.db.updateCampaignSecrets(id, { worldBible: 'SEGREDO_DA_BIBLIA' });
    await tool('upsert_npc', { name: 'Borin', role: 'Ferreiro', publicSummary: 'Forja armas', hiddenAgenda: 'SEGREDO_DO_BORIN', knows: ['SEGREDO_SABIDO'] });
    app.db.addEvent({ campaignId: id, type: 'player_action', visibility: 'private', targetPlayerId: beto.id, actorName: 'Beto', content: 'SEGREDO_DO_BETO' });
    let sent = '';
    const ai = {
      resolveProvider: () => ({
        providerName: 'falso',
        provider: { generate: async (req: unknown) => ((sent = JSON.stringify(req)), { text: 'Borin é o ferreiro.', toolCalls: [], inputTokens: 1, outputTokens: 1 }) },
      }),
    };
    expect(await askMaster(app.db, ai as never, id, ana.id, 'Quem é Borin?')).toBe('Borin é o ferreiro.');
    expect(sent).toContain('Forja armas');
    expect(sent).not.toContain('SEGREDO');
  });

  it('pelo celular: agir, pedir outra resposta, desfazer, fixar nota e perguntar', async () => {
    const ana = addPlayer('Ana');
    await app.fastify.listen({ port: 0, host: '127.0.0.1' });
    const url = `http://127.0.0.1:${(app.fastify.server.address() as AddressInfo).port}`;
    const socket = io(url, { auth: { campaignId: id, playerToken: ana.sessionToken }, transports: ['websocket'] });
    sockets.push(socket);
    let state: CampaignPublicState | undefined;
    socket.on('state:sync', (s) => (state = s));
    const until = async (ok: () => boolean | undefined) => {
      for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
      expect(ok()).toBe(true);
    };
    const count = (type: string) => state!.events.filter((e) => e.type === type).length;

    await until(() => Boolean(state));
    socket.emit('player:action', { text: 'Converso com o barqueiro', actionId: 'a1' });
    await until(() => state?.canRevert);
    const first = state!.events.find((e) => e.type === 'narration')!.id;
    socket.emit('table:retry_turn');
    await until(() => state?.canRevert && state.events.every((e) => e.id !== first));
    expect([count('player_action'), count('narration')]).toEqual([1, 1]);
    socket.emit('table:undo_turn');
    await until(() => count('player_action') === 0 && count('narration') === 0);

    socket.emit('table:save_note', { text: 'Lutas curtas' });
    await until(() => state?.gmNotes?.[0]?.text === 'Lutas curtas');
    const reply = await socket.emitWithAck('player:ask_gm', { text: 'Onde estou?' });
    expect(reply.answer).toContain(state!.campaign.currentScene);
  });
});
