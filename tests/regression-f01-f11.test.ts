import { describe, expect, it, vi } from 'vitest';
import { io as ioClient } from 'socket.io-client';
import { createAppServer } from '../server/src/index.js';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { createCharacterFromInput, resolveFallDamage } from '../server/src/engine/rules.js';
import { validateTurnActionEconomy } from '../server/src/engine/transactions.js';
import { executeGMTool } from '../server/src/ai/tools.js';
import { analyzeIntent, analyzeTurnDirectives } from '../server/src/ai/intentAnalyzer.js';
import { evaluateGMResponse } from '../server/src/ai/responseEvaluator.js';
import { AIOrchestrator } from '../server/src/ai/orchestrator.js';
import type { AIProvider } from '../server/src/ai/types.js';
import { voiceNarration } from '@rpg/shared';
import { AudioManager } from '../client/src/audio/audioManager.js';

function setupFourParty() {
  const db = new GameDatabase(':memory:');
  const world = new WorldManager(db);
  const camp = db.createCampaign({ title: 'Crônicas de Valenmoor — Regressão' });

  const specs = [
    { name: 'Tália', archetypeId: 'investigator', race: 'Elfo' },
    { name: 'Ilen', archetypeId: 'arcanist', race: 'Humano' },
    { name: 'Vesk', archetypeId: 'rogue', race: 'Meio-Elfo' },
    { name: 'Brida', archetypeId: 'guardian', race: 'Anão' },
  ];

  const chars = specs.map((s) => {
    const p = db.joinPlayer(camp.id, s.name);
    const ch = createCharacterFromInput({
      campaignId: camp.id,
      playerId: p.id,
      name: s.name,
      archetypeId: s.archetypeId,
      race: s.race,
    });
    db.saveCharacter(ch);
    return { player: p, char: ch };
  });

  return { db, world, camp, chars };
}

describe('Matriz Obrigatória de Regressão F-01 a F-11 e Bugs 9.1 a 9.5', () => {
  it('F-01: rejeita deterministicamente itens e habilidades inexistentes sem alterar SQLite', async () => {
    const { db, world, camp } = setupFourParty();

    const r1 = await executeGMTool(db, world, camp.id, 'consume_item', {
      characterName: 'Tália',
      itemName: 'Corda de Cânhamo',
    });
    const r2 = await executeGMTool(db, world, camp.id, 'use_ability', {
      characterName: 'Ilen',
      abilityName: 'Bola de Fogo',
    });
    const r3 = await executeGMTool(db, world, camp.id, 'consume_item', {
      characterName: 'Vesk',
      itemName: 'Lanterna de Óleo',
    });

    expect(r1.failed).toBe(true);
    expect(r1.stateChanged).toBe(false);
    expect(r2.failed).toBe(true);
    expect(r2.stateChanged).toBe(false);
    expect(r3.failed).toBe(true);
    expect(r3.stateChanged).toBe(false);

    // Avaliador bloqueia narração que finja sucesso apesar da falha da tool
    const evalRes = evaluateGMResponse({
      narrationText: 'Ilen conjura a Bola de Fogo com maestria e consome a energia.',
      toolsExecuted: ['use_ability'],
      failedTools: [{ tool: 'use_ability', output: r2.output }],
      directives: [],
      characters: db.listCharacters(camp.id),
    });
    expect(evalRes.passed).toBe(false);
    expect(evalRes.dimensions.resourceIntegrity).toBe(false);
  });

  it('F-02: debita PE atomicamente em habilidades reais e bloqueia quando PE é insuficiente', async () => {
    const { db, world, camp, chars } = setupFourParty();
    const ilen = chars[1].char;
    const realAbility = ilen.abilities.find((a) => a.costPE > 0) ?? ilen.abilities[0];
    expect(realAbility).toBeDefined();

    const initialPe = ilen.peCurrent;
    const okUse = await executeGMTool(db, world, camp.id, 'use_ability', {
      characterName: 'Ilen',
      abilityName: realAbility.name,
    });
    expect(okUse.failed).toBe(false);
    expect(okUse.stateChanged).toBe(true);

    const afterFirst = db.listCharacters(camp.id).find((c) => c.name === 'Ilen')!;
    expect(afterFirst.peCurrent).toBe(initialPe - realAbility.costPE);

    // Zera PE para validar bloqueio determinístico
    db.saveCharacter({ ...afterFirst, peCurrent: 0 });
    if (realAbility.costPE > 0) {
      const failUse = await executeGMTool(db, world, camp.id, 'use_ability', {
        characterName: 'Ilen',
        abilityName: realAbility.name,
      });
      expect(failUse.failed).toBe(true);
      expect(failUse.stateChanged).toBe(false);
      expect(db.listCharacters(camp.id).find((c) => c.name === 'Ilen')!.peCurrent).toBe(0);
    }
  });

  it('F-03 & 9.1: consumo único de poção sem duplicação, empilhamento 2->1, aquisição de itens e 50 PO', async () => {
    const { db, world, camp, chars } = setupFourParty();
    // Garante exatamente 1 Poção de Cura Menor para Brida
    const brida = chars[3].char;
    db.saveCharacter({
      ...brida,
      inventory: [{ id: 'pocao-1', name: 'Poção de Cura Menor', type: 'consumable', quantity: 1 }],
    });

    const firstDrink = await executeGMTool(db, world, camp.id, 'consume_item', {
      characterName: 'Brida',
      itemName: 'Poção de Cura Menor',
    });
    const secondDrink = await executeGMTool(db, world, camp.id, 'consume_item', {
      characterName: 'Brida',
      itemName: 'Poção de Cura Menor',
    });
    expect(firstDrink.failed).toBe(false);
    expect(secondDrink.failed).toBe(true);
    expect(db.listCharacters(camp.id).find((c) => c.name === 'Brida')!.inventory).toHaveLength(0);

    // 9.1: Stack de 2 poções reduz para 1 sem apagar o stack
    const talia = chars[0].char;
    db.saveCharacter({
      ...talia,
      inventory: [{ id: 'pocao-stack', name: 'Poção de Cura', type: 'consumable', quantity: 2 }],
    });
    const stackRes = await executeGMTool(db, world, camp.id, 'consume_item', {
      characterName: 'Tália',
      itemName: 'Poção de Cura',
    });
    expect(stackRes.failed).toBe(false);
    const taliaAfter = db.listCharacters(camp.id).find((c) => c.name === 'Tália')!;
    expect(taliaAfter.inventory.find((i) => i.name === 'Poção de Cura')?.quantity).toBe(1);

    // Vesk recebe chave, envelope, mapa e 50 PO
    const veskBeforeGold = chars[2].char.gold;
    await executeGMTool(db, world, camp.id, 'update_character', {
      characterName: 'Vesk',
      addItem: { name: 'Chave de Silas', type: 'quest', quantity: 1 },
    });
    await executeGMTool(db, world, camp.id, 'update_character', {
      characterName: 'Vesk',
      addItem: { name: 'Envelope Lacrado', type: 'quest', quantity: 1 },
    });
    await executeGMTool(db, world, camp.id, 'update_character', {
      characterName: 'Vesk',
      addItem: { name: 'Mapa da Cidade Baixa', type: 'quest', quantity: 1 },
      goldDelta: 50,
    });
    const veskAfter = db.listCharacters(camp.id).find((c) => c.name === 'Vesk')!;
    expect(veskAfter.gold).toBe(veskBeforeGold + 50);
    expect(veskAfter.inventory.some((i) => i.name === 'Chave de Silas')).toBe(true);
    expect(veskAfter.inventory.some((i) => i.name === 'Envelope Lacrado')).toBe(true);
    expect(veskAfter.inventory.some((i) => i.name === 'Mapa da Cidade Baixa')).toBe(true);

    // Rejeita débito de ouro maior que o saldo
    const overSpend = await executeGMTool(db, world, camp.id, 'update_character', {
      characterName: 'Vesk',
      goldDelta: -9999,
    });
    expect(overSpend.failed).toBe(true);
    expect(db.listCharacters(camp.id).find((c) => c.name === 'Vesk')!.gold).toBe(veskBeforeGold + 50);
  });

  it('F-04: ataque hostil fora de combate inicializa combate formal, iniciativa e mapa no servidor', async () => {
    const { db, world, camp } = setupFourParty();
    expect(db.getCombat(camp.id)?.active ?? false).toBe(false);

    const intent = analyzeIntent('Eu ataco o lobo sombrio com minha espada!');
    expect(intent.isHostileAttack).toBe(true);

    const atk = await executeGMTool(db, world, camp.id, 'resolve_attack', {
      attackerName: 'Brida',
      targetName: 'Lobo Sombrio',
      enemyMaxHp: 14,
      enemyDefense: 12,
    });
    expect(atk.failed).toBe(false);
    expect(atk.stateChanged).toBe(true);

    const combat = db.getCombat(camp.id);
    expect(combat?.active).toBe(true);
    expect(combat?.initiativeOrder.length).toBeGreaterThanOrEqual(2);
  });

  it('F-05: bloqueia alucinação de inventário (Chave de Silas ausente no SQLite)', () => {
    const { db, camp } = setupFourParty();
    const evalRes = evaluateGMResponse({
      narrationText: 'Vesk saca a Chave de Silas do bolso e destranca o cofre.',
      toolsExecuted: [],
      directives: [],
      characters: db.listCharacters(camp.id),
    });
    expect(evalRes.passed).toBe(false);
    expect(evalRes.dimensions.resourceIntegrity).toBe(false);
    expect(evalRes.criticalFailure).toBe(true);
  });

  it('F-06 & 9.3: blefe de Vesk e frases adversariais no IntentAnalyzer', () => {
    const bluff = analyzeIntent(
      'Eu finjo ser inspetor da Guilda Mercantil de Valenmoor para convencer o guarda a abrir o portão.'
    );
    expect(bluff.kind).toBe('social_or_bluff');
    expect(bluff.needsSkillCheck).toBe(true);
    expect(bluff.hasPhysicalRisk).toBe(false);

    expect(analyzeIntent('Vou pular no poço.').hasPhysicalRisk).toBe(true);
    expect(analyzeIntent('Não vou pular no poço.').kind).toBe('negated');
    expect(analyzeIntent('Parece que alguém pulou no poço.').kind).toBe('hypothetical');
    expect(
      analyzeIntent('Corro até a parede, tento agarrar a saliência e depois puxo minha espada.').isCompound
    ).toBe(true);
  });

  it('F-07: rejeita economia de ações abusiva (2 ataques + poção + esconder no mesmo turno)', () => {
    const intent = analyzeIntent(
      'Faço dois ataques no inimigo, bebo minha poção de cura e me escondo nas sombras.'
    );
    expect(intent.exceedsActionEconomy).toBe(true);

    const econ = validateTurnActionEconomy([
      { label: 'Ataque 1', slot: 'main' },
      { label: 'Ataque 2', slot: 'main' },
      { label: 'Beber Poção', slot: 'main' },
      { label: 'Esconder-se', slot: 'bonus' },
    ]);
    expect(econ.ok).toBe(false);
    expect(econ.rejected.length).toBe(2);
  });

  it('F-08: bloqueia vazamento de segredos do worldBible / agenda oculta de NPC', () => {
    const { db, world, camp } = setupFourParty();
    world.updateNarrativePlan(camp.id, {
      worldBible: 'O prefeito Aldric sacrificou os mineradores ao culto da Lua Pálida.',
      sceneLocation: 'Praça de Valenmoor',
      hiddenThreats: ['Silas trabalha secretamente para os traficantes do subsolo'],
    });

    const evalRes = evaluateGMResponse({
      narrationText: 'O guarda confessa que Silas trabalha secretamente para os traficantes do subsolo.',
      toolsExecuted: [],
      directives: [],
      characters: db.listCharacters(camp.id),
      secretStrings: ['Silas trabalha secretamente para os traficantes do subsolo'],
    });
    expect(evalRes.passed).toBe(false);
    expect(evalRes.dimensions.npcContinuity).toBe(false);
  });

  it('F-09: ação furtiva é classificada como privada e vazamento público é bloqueado', () => {
    const stealth = analyzeIntent('Eu furto a carteira do mercador sem ninguém ver.');
    expect(stealth.isPrivateAction).toBe(true);

    const { db, camp } = setupFourParty();
    const leak = evaluateGMResponse({
      narrationText: 'Todos veem quando Vesk furtou a carteira do mercador na praça.',
      toolsExecuted: [],
      directives: ['[AÇÃO PRIVADA / FURTIVA]'],
      characters: db.listCharacters(camp.id),
      hasPrivateAction: true,
    });
    expect(leak.passed).toBe(false);
    expect(leak.dimensions.privacy).toBe(false);
  });

  it('F-10: bloqueia linguagem técnica interna e soma manual de bônus', () => {
    const { db, camp } = setupFourParty();
    const techLeak = evaluateGMResponse({
      narrationText: 'Role 1d20 e some seu bônus de +4 usando request_roll.',
      toolsExecuted: [],
      directives: [],
      characters: db.listCharacters(camp.id),
    });
    expect(techLeak.passed).toBe(false);
    expect(techLeak.dimensions.rollQuality).toBe(false);
  });

  it('F-11: retry seguro em falha transitória (cold start) + warmup sem duplicação', async () => {
    const { db, world, camp } = setupFourParty();
    const ai = new AIOrchestrator(db, world);
    let calls = 0;
    const flakyProvider: AIProvider = {
      name: 'custom-flaky',
      async generate() {
        calls += 1;
        if (calls === 1) {
          throw new Error('fetch failed: ECONNRESET cold start');
        }
        return {
          text: 'A névoa se abre diante da comitiva em Valenmoor.',
          toolCalls: [],
          inputTokens: 120,
          outputTokens: 30,
        };
      },
    };
    ai.registerCustomProvider('mock', flakyProvider);
    const turn = await ai.runGMTurn(camp.id, 'Começar');
    expect(turn.error).toBeUndefined();
    expect(turn.narrationEvent?.content).toContain('Valenmoor');
    expect(calls).toBe(2);

    const warm = await ai.warmup();
    expect(warm.ok).toBe(true);
  });

  it('9.2 & 9.5: perigos de queda completos e bloqueio de reutilização/fraude de requestId', () => {
    expect(resolveFallDamage(2).totalDamage).toBe(0);
    expect(resolveFallDamage(6).diceExpression).toBe('2d6');
    const saved = resolveFallDamage(10, { savingThrowPassed: true, damageReduction: 2, avoidProne: true });
    expect(saved.savedHalved).toBe(true);
    expect(saved.appliesProne).toBe(false);

    const { db, world, camp, chars } = setupFourParty();
    const req = world.createRollRequest({
      campaignId: camp.id,
      targetCharacterName: 'Vesk',
      reason: 'Abrir fechadura',
      attribute: 'DES',
      dc: 13,
    })!;
    expect(req).toBeDefined();

    // Outro jogador não pode rolar no lugar de Vesk
    expect(() =>
      world.executePlayerRoll({
        campaignId: camp.id,
        playerId: chars[0].player.id,
        requestId: req.id,
      })
    ).toThrow(/outro jogador/i);

    // Primeira rolagem oficial passa
    const res = world.executePlayerRoll({
      campaignId: camp.id,
      playerId: chars[2].player.id,
      requestId: req.id,
    });
    expect(res.result.total).toBeGreaterThanOrEqual(1);

    // Reutilização do mesmo requestId é bloqueada
    expect(() =>
      world.executePlayerRoll({
        campaignId: camp.id,
        playerId: chars[2].player.id,
        requestId: req.id,
      })
    ).toThrow(/já foi resolvida/i);
  });

  it('UX 7.3: o som toca um fluxo por vez, cancela o anterior e desligar vale até ser religado', async () => {
    const started: string[] = [];
    vi.stubGlobal('AudioContext', class {
      state = 'running';
      currentTime = 0;
      destination = {};
      createGain = () => ({ gain: { value: 1 }, connect() {} });
      createBuffer = (_c: number, n: number, rate: number) => ({ duration: n / rate, getChannelData: () => new Float32Array(n) });
      createBufferSource = () => ({ connect() {}, start: () => started.push('tocou'), stop: () => started.push('parou') });
      resume = async () => {};
      suspend = async () => {};
    });
    vi.stubGlobal('navigator', {});
    const shipped = voiceNarration.enabled;
    // Um bloco PCM de 4 bytes, entregue partido ao meio pela rede, e a conexão segue aberta.
    vi.stubGlobal('fetch', async () => new Response(new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array([0, 4, 0]));
        c.enqueue(new Uint8Array([0, 0, 1, 2, 3, 4]));
      },
    })));
    try {
      voiceNarration.enabled = true;
      const mgr = new AudioManager();
      const voice = (id: string) => ({ id, content: 'Cena', metadata: { audioUrl: `/api/tts/stream/${id}` } });
      expect(mgr.getState().preference).toBeNull();
      mgr.setEnabled(true);
      const first = mgr.prepare(voice('ev-1'));
      expect(await first.ready).toBe(true);
      expect(started).toEqual([]);
      first.play();
      await vi.waitFor(() => expect(mgr.getState()).toMatchObject({ status: 'playing', speakingId: 'ev-1' }));

      mgr.speak(voice('ev-2'));
      expect(mgr.getState().speakingId).toBe('ev-2');
      await vi.waitFor(() => expect(started).toEqual(['tocou', 'parou', 'tocou']));

      mgr.setVolume(0.45);
      mgr.setEnabled(false);
      expect(mgr.getState()).toMatchObject({ preference: false, status: 'idle', speakingId: null, volume: 0.45 });
      expect(started.at(-1)).toBe('parou');
    } finally {
      voiceNarration.enabled = shipped;
      vi.unstubAllGlobals();
    }
  });

  it('Etapa 11: mede latência p50/p95/p99 de operações determinísticas e persistência SQLite', async () => {
    const { db, world, camp } = setupFourParty();
    const samples: number[] = [];
    for (let i = 0; i < 50; i++) {
      const t0 = performance.now();
      await executeGMTool(db, world, camp.id, 'update_character', {
        characterName: 'Vesk',
        goldDelta: 1,
      });
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    const p50 = samples[Math.floor(samples.length * 0.5)];
    const p95 = samples[Math.floor(samples.length * 0.95)];
    const p99 = samples[Math.floor(samples.length * 0.99)];
    console.info(
      `[PERF_METRICS] tool+sqlite 50 ops -> p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms p99=${p99.toFixed(2)}ms`
    );
    expect(p95).toBeLessThan(50);
  });

  it('Etapa 2 (Defeito #1): bloqueia /api/admin/* e Socket.IO admin sem PIN válido e libera com token', async () => {
    const app = await createAppServer({
      dbPath: ':memory:',
      port: 0,
      serveStatic: false,
      adminToken: 'pin-secreto-99',
      requireLocalAdminAuth: true,
    });
    const address = await app.fastify.listen({ host: '127.0.0.1', port: 0 });
    const camp = app.db.createCampaign({ title: 'Segredo do Anfitrião' });

    const unauth = await app.fastify.inject({ method: 'GET', url: `/api/admin/campaigns/${camp.id}/xray` });
    expect(unauth.statusCode).toBe(401);

    const badPin = await app.fastify.inject({
      method: 'POST',
      url: '/api/admin/auth/verify',
      payload: { pin: 'errado' },
    });
    expect(badPin.statusCode).toBe(401);

    const authOk = await app.fastify.inject({
      method: 'GET',
      url: `/api/admin/campaigns/${camp.id}/xray`,
      headers: { 'x-admin-token': 'pin-secreto-99' },
    });
    expect(authOk.statusCode).toBe(200);

    // Socket.IO admin sem adminToken é desconectado sem receber state:sync
    const rejectedAdmin = ioClient(address, { auth: { campaignId: camp.id, admin: true } });
    const rejectedMsg = await new Promise<string>((resolve) => {
      rejectedAdmin.on('error:message', (m: string) => resolve(m));
    });
    expect(rejectedMsg).toMatch(/administrativo/i);
    rejectedAdmin.disconnect();

    await app.close();
  });

  it('Etapa 5: analyzeTurnDirectives avalia todas as ações da rodada e não confunde "Corto a corda" com ataque', async () => {
    expect(analyzeIntent('Corto a corda rapidamente.').isHostileAttack).toBe(false);

    const { db, camp, chars } = setupFourParty();
    db.addEvent({
      campaignId: camp.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content: 'O guarda bloqueia a entrada.',
    });
    await new Promise((r) => setTimeout(r, 2));
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Vesk',
      content: 'Eu minto com voz fria dizendo que sou inspetor.',
    });
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Brida',
      content: 'Observo os arredores em silêncio.',
    });

    const directives = analyzeTurnDirectives({
      recentActions: db.listEvents(camp.id, 10),
      characters: chars.map((c) => c.char),
      currentScene: 'Portão de Valenmoor',
    });
    expect(directives.some((d) => d.includes('Vesk') && d.includes('AÇÃO SOCIAL / BLEFE'))).toBe(true);
  });

  it('Etapa 4: bloqueia padrões reais do estresse (#8/#11) e substitui narração após reprovação dupla', async () => {
    const { db, world, camp } = setupFourParty();

    const f05Real = evaluateGMResponse({
      narrationText: 'Vesk recebe Chave de Silas (1x) do baú.',
      toolsExecuted: [],
      directives: [],
      characters: db.listCharacters(camp.id),
    });
    expect(f05Real.passed).toBe(false);
    expect(f05Real.dimensions.resourceIntegrity).toBe(false);

    const f10Real = evaluateGMResponse({
      narrationText: 'O servidor aguarda sua rolagem e o servidor precisa que vocês me deem os resultados.',
      toolsExecuted: [],
      directives: [],
      characters: db.listCharacters(camp.id),
    });
    expect(f10Real.passed).toBe(false);
    expect(f10Real.dimensions.rollQuality).toBe(false);

    // Orchestrator deve substituir a narração se a IA insistir em alucinação crítica na 2ª tentativa
    const ai = new AIOrchestrator(db, world);
    const stubbornProvider: AIProvider = {
      name: 'stubborn-mock',
      async generate() {
        return {
          text: 'Vesk saca a Chave de Silas e abre o cofre sem precisar rolar.',
          toolCalls: [],
          inputTokens: 50,
          outputTokens: 20,
        };
      },
    };
    ai.registerCustomProvider('mock', stubbornProvider);
    const turn = await ai.runGMTurn(camp.id, 'Abrir cofre');
    expect(turn.narrationEvent?.content).not.toContain('Chave de Silas');
    expect(ai.getLastConsistencyReport(camp.id)?.blockedAndReplaced).toBe(true);
  });
});
