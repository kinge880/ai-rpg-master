import { describe, expect, it } from 'vitest';
import { io as ioClient } from 'socket.io-client';
import { createAppServer } from '../server/src/index.js';
import type { CampaignPublicState, DiceRollResult } from '@rpg/shared';

describe('Multiplayer Tempo Real (Fastify + Socket.IO)', () => {
  it('conecta 2 jogadores, sincroniza estado e executa rolagem autoritativa', async () => {
    const app = await createAppServer({ dbPath: ':memory:', port: 0, serveStatic: false });
    const address = await app.fastify.listen({ host: '127.0.0.1', port: 0 });

    const campaign = app.db.createCampaign({ title: 'Mesa Multiplayer' });
    const p1 = app.db.joinPlayer(campaign.id, 'Jogador 1');
    const p2 = app.db.joinPlayer(campaign.id, 'Jogador 2');

    const c1 = ioClient(address, {
      auth: { campaignId: campaign.id, playerToken: p1.sessionToken },
    });
    const c2 = ioClient(address, {
      auth: { campaignId: campaign.id, playerToken: p2.sessionToken },
    });

    await Promise.all([
      new Promise<void>((resolve) => c1.on('state:sync', () => resolve())),
      new Promise<void>((resolve) => c2.on('state:sync', () => resolve())),
    ]);

    const rollPromise = new Promise<DiceRollResult>((resolve) => {
      c2.on('roll:resolved', (res: DiceRollResult) => resolve(res));
    });

    c1.emit('player:roll_dice', { die: 'd20', reason: 'Teste de Conexão' });
    const rollResult = await rollPromise;

    expect(rollResult.playerId).toBe(p1.id);
    expect(rollResult.natural).toBeGreaterThanOrEqual(1);
    expect(rollResult.natural).toBeLessThanOrEqual(20);

    // Verify state sync reflects both players
    const statePromise = new Promise<CampaignPublicState>((resolve) => {
      c1.on('state:sync', (s: CampaignPublicState) => resolve(s));
    });
    app.rooms.broadcastStateSync(campaign.id);
    const synced = await statePromise;
    expect(synced.players.length).toBe(2);

    c1.disconnect();
    c2.disconnect();
    await app.close();
  });

  it('suporta geração de premissa, teste de IA e votação unânime de mudança de narrativa', async () => {
    const app = await createAppServer({ dbPath: ':memory:', port: 0, serveStatic: false });
    const address = await app.fastify.listen({ host: '127.0.0.1', port: 0 });

    // Test /api/admin/generate-premise and /api/admin/test-ai
    const premRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/admin/generate-premise',
      payload: { mode: 'surprise' },
    });
    expect(premRes.statusCode).toBe(200);
    const prem = premRes.json() as { title: string; publicBriefing: string };
    expect(prem.title.length).toBeGreaterThan(3);
    expect(prem.publicBriefing.length).toBeGreaterThan(10);

    const testAiRes = await app.fastify.inject({ method: 'POST', url: '/api/admin/test-ai' });
    expect(testAiRes.statusCode).toBe(200);
    expect(testAiRes.json().ok).toBe(true);

    const campaign = app.db.createCampaign({ title: 'Mesa Original' });
    const p1 = app.db.joinPlayer(campaign.id, 'Bruno');
    const p2 = app.db.joinPlayer(campaign.id, 'Ana');

    const c1 = ioClient(address, { auth: { campaignId: campaign.id, playerToken: p1.sessionToken } });
    const c2 = ioClient(address, { auth: { campaignId: campaign.id, playerToken: p2.sessionToken } });

    await Promise.all([
      new Promise<void>((r) => c1.on('state:sync', () => r())),
      new Promise<void>((r) => c2.on('state:sync', () => r())),
    ]);

    const votingState = new Promise<CampaignPublicState>((resolve) => {
      c2.on('state:sync', (s: CampaignPublicState) => {
        if (s.themeVote?.status === 'voting') resolve(s);
      });
    });
    c1.emit('player:start_theme_vote');
    const v1 = await votingState;
    expect(v1.themeVote?.initiatedByPlayerId).toBe(p1.id);

    const approvedState = new Promise<CampaignPublicState>((resolve) => {
      c1.on('state:sync', (s: CampaignPublicState) => {
        if (s.themeVote?.status === 'approved_pending_input') resolve(s);
      });
    });
    c2.emit('player:vote_theme', { approve: true });
    await approvedState;

    const updatedCampaignState = new Promise<CampaignPublicState>((resolve) => {
      c2.on('state:sync', (s: CampaignPublicState) => {
        if (!s.themeVote && s.campaign.title !== 'Mesa Original') resolve(s);
      });
    });
    c1.emit('player:submit_new_theme', { mode: 'develop', baseIdea: 'Piratas no espaço sideral' });
    const finalState = await updatedCampaignState;
    expect(finalState.campaign.publicBriefing).toContain('Piratas');

    c1.disconnect();
    c2.disconnect();
    await app.close();
  });

  it('controla rodada em grupo na exploração e bloqueia ações fora da vez no combate por iniciativa', async () => {
    const app = await createAppServer({ dbPath: ':memory:', port: 0, serveStatic: false });
    const address = await app.fastify.listen({ host: '127.0.0.1', port: 0 });

    const camp = app.db.createCampaign({ title: 'Teste Turnos' });
    app.db.updateCampaignMeta(camp.id, { phase: 'active' });

    const p1 = app.db.joinPlayer(camp.id, 'Ana');
    const p2 = app.db.joinPlayer(camp.id, 'Bruno');

    const c1 = ioClient(address, { auth: { campaignId: camp.id, playerToken: p1.sessionToken } });
    const c2 = ioClient(address, { auth: { campaignId: camp.id, playerToken: p2.sessionToken } });
    await Promise.all([
      new Promise<void>((r) => c1.on('state:sync', () => r())),
      new Promise<void>((r) => c2.on('state:sync', () => r())),
    ]);

    c1.emit('player:create_character', { name: 'Lyra', archetypeId: 'mage', race: 'Elfo' });
    c2.emit('player:create_character', { name: 'Bram', archetypeId: 'warrior', race: 'Anão' });
    await new Promise((r) => setTimeout(r, 120));

    // 1. Exploração em grupo: P1 age -> fica aguardando P2
    const waitRound1 = new Promise<CampaignPublicState>((resolve) => {
      c1.on('state:sync', (s: CampaignPublicState) => {
        if (s.explorationRound?.actedPlayerIds.includes(p1.id)) resolve(s);
      });
    });
    c1.emit('player:action', { text: 'Examino as runas da porta.' });
    const r1State = await waitRound1;
    expect(r1State.explorationRound?.roundNumber).toBe(1);
    expect(r1State.explorationRound?.actedPlayerIds).toContain(p1.id);
    expect(r1State.explorationRound?.waitingForPlayerIds).toContain(p2.id);

    // P2 passa a vez -> rodada avança para 2 e limpa actedPlayerIds
    const waitRound2 = new Promise<CampaignPublicState>((resolve) => {
      c1.on('state:sync', (s: CampaignPublicState) => {
        if (s.explorationRound?.roundNumber === 2) resolve(s);
      });
    });
    c2.emit('player:pass_turn');
    const r2State = await waitRound2;
    expect(r2State.explorationRound?.actedPlayerIds).toEqual([]);

    // 2. Combate por iniciativa: jogador fora da vez é bloqueado
    const { combat } = app.world.startCombat({
      campaignId: camp.id,
      mapTitle: 'Emboscada',
      enemies: [{ name: 'Goblin', hp: 10, defense: 12 }],
    });
    app.rooms.broadcastStateSync(camp.id);
    await new Promise((r) => setTimeout(r, 100));

    const firstEntry = combat.initiativeOrder[0];
    const outOfTurnClient = firstEntry.playerId === p1.id ? c2 : c1;

    const errPromise = new Promise<string>((resolve) => {
      outOfTurnClient.on('error:message', (msg: string) => resolve(msg));
    });
    outOfTurnClient.emit('player:action', { text: 'Tento atacar fora da minha vez!' });
    const errMsg = await errPromise;
    expect(errMsg).toMatch(/Aguarde/i);

    c1.disconnect();
    c2.disconnect();
    await app.close();
  });

  it('ignora ações duplicadas com o mesmo actionId (idempotência)', async () => {
    const app = await createAppServer({ dbPath: ':memory:', port: 0, serveStatic: false });
    const address = await app.fastify.listen({ host: '127.0.0.1', port: 0 });

    const camp = app.db.createCampaign({ title: 'Idempotência' });
    app.db.updateCampaignMeta(camp.id, { phase: 'paused' });
    const p1 = app.db.joinPlayer(camp.id, 'Bruno');

    const c1 = ioClient(address, { auth: { campaignId: camp.id, playerToken: p1.sessionToken } });
    await new Promise<void>((r) => c1.on('state:sync', () => r()));

    c1.emit('player:action', { text: 'Descer pelo poço', actionId: 'act-unique-1' });
    c1.emit('player:action', { text: 'Descer pelo poço', actionId: 'act-unique-1' });
    await new Promise((r) => setTimeout(r, 150));

    const actions = app.db.listEvents(camp.id, 20).filter((e) => e.type === 'player_action');
    expect(actions.length).toBe(1);

    c1.disconnect();
    await app.close();
  });

  it('isola estado por campanha ao conectar como admin e gera ficha completa de 84 pontos em /api/ai/generate-character', async () => {
    const app = await createAppServer({ dbPath: ':memory:', port: 0, serveStatic: false });
    const address = await app.fastify.listen({ host: '127.0.0.1', port: 0 });

    const campA = app.db.createCampaign({ title: 'Sala A' });
    app.db.addEvent({
      campaignId: campA.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content: 'Evento exclusivo da Sala A',
    });

    const campB = app.db.createCampaign({ title: 'Sala B', theme: 'Piratas Sombrios' });

    const adminA = ioClient(address, { auth: { campaignId: campA.id, admin: true } });
    const stateA = await new Promise<CampaignPublicState>((r) =>
      adminA.on('state:sync', (s: CampaignPublicState) => r(s))
    );
    expect(stateA.campaign.id).toBe(campA.id);
    expect(stateA.events.some((e) => e.content.includes('Sala A'))).toBe(true);
    adminA.disconnect();

    const adminB = ioClient(address, { auth: { campaignId: campB.id, admin: true } });
    const stateB = await new Promise<CampaignPublicState>((r) =>
      adminB.on('state:sync', (s: CampaignPublicState) => r(s))
    );
    expect(stateB.campaign.id).toBe(campB.id);
    expect(stateB.events.length).toBe(0);
    adminB.disconnect();

    const charRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/ai/generate-character',
      payload: { campaignId: campB.id },
    });
    expect(charRes.statusCode).toBe(200);
    const charBody = charRes.json() as {
      name: string;
      race: string;
      archetypeId: string;
      appearance: string;
      backstory: string;
      attributeScores: Record<string, number>;
    };
    expect(charBody.name.length).toBeGreaterThan(1);
    expect(charBody.appearance.length).toBeGreaterThan(10);
    const sum = Object.values(charBody.attributeScores).reduce((a, b) => a + b, 0);
    expect(sum).toBe(84);

    await app.close();
  });
});
