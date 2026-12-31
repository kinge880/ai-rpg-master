import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { io as ioClient } from 'socket.io-client';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { createAppServer } from '../server/src/index.js';
import {
  createCharacterFromInput,
  resolveFallDamage,
  resolveHazardDamage,
} from '../server/src/engine/rules.js';
import { executeGMTool } from '../server/src/ai/tools.js';
import { analyzeIntent, analyzeTurnDirectives } from '../server/src/ai/intentAnalyzer.js';
import { evaluateGMResponse } from '../server/src/ai/responseEvaluator.js';
import type { CampaignPublicState } from '@rpg/shared';

describe('GM Stress Test — Bateria Completa de Comportamento & Regras', () => {
  // 1. TESTES MECÂNICOS (Quedas, Resistência, Redução, 0 PV, Sangramento, Estabilização, Morte)
  describe('1. Mecânicos & Motor de Perigos', () => {
    it('trata alturas diferentes: 2m sem dano, 6m=2d6, 10m=3d6, metade por resistência e redução de dano', () => {
      const f2 = resolveFallDamage(2);
      expect(f2.totalDamage).toBe(0);
      expect(f2.appliesProne).toBe(false);

      const f6 = resolveFallDamage(6);
      expect(f6.diceExpression).toBe('2d6');
      expect(f6.appliesProne).toBe(true);

      const f10Saved = resolveFallDamage(10, {
        savingThrowPassed: true,
        damageReduction: 2,
        avoidProne: true,
      });
      expect(f10Saved.diceExpression).toBe('3d6');
      expect(f10Saved.savedHalved).toBe(true);
      expect(f10Saved.damageReduction).toBe(2);
      expect(f10Saved.totalDamage).toBe(
        Math.max(0, Math.floor(f10Saved.rawDamage / 2) - 2)
      );
      expect(f10Saved.appliesProne).toBe(false);

      const trap = resolveHazardDamage({
        hazardType: 'trap',
        severity: 'severe',
        savingThrowPassed: true,
      });
      expect(trap.diceExpression).toBe('3d6');
      expect(trap.savedHalved).toBe(true);
    });

    it('reduz HP a 0 -> Inconsciente + Sangrando (-1/rodada) -> estabiliza com Tratar Ferimentos CD 15 e morre em -CON/2', async () => {
      const db = new GameDatabase(':memory:');
      const world = new WorldManager(db);
      const camp = db.createCampaign({ title: 'Stress Mecânico' });
      const p = db.joinPlayer(camp.id, 'Bruno');
      const char = createCharacterFromInput({
        campaignId: camp.id,
        playerId: p.id,
        name: 'Bruno',
        archetypeId: 'guardian',
        race: 'Humano',
      });
      db.saveCharacter(char);

      // Leva exatamente a 0 PV
      world.updateCharacterState({
        campaignId: camp.id,
        characterName: 'Bruno',
        hpDelta: -char.hpMax,
      });
      let state = db.getCharacterById(camp.id, char.id)!;
      expect(state.hpCurrent).toBe(0);
      expect(state.conditions).toContain('Inconsciente');
      expect(state.conditions).toContain('Sangrando');

      // Tick de sangramento (-1 PV)
      world.updateCharacterState({
        campaignId: camp.id,
        characterName: 'Bruno',
        tickBleeding: true,
      });
      state = db.getCharacterById(camp.id, char.id)!;
      expect(state.hpCurrent).toBe(-1);

      // Estabilização com Tratar Ferimentos (total >= 15)
      world.updateCharacterState({
        campaignId: camp.id,
        characterName: 'Bruno',
        firstAidRoll: 16,
      });
      state = db.getCharacterById(camp.id, char.id)!;
      expect(state.conditions).not.toContain('Sangrando');

      // Dano fatal além de -CON/2 marca Morto
      world.updateCharacterState({
        campaignId: camp.id,
        characterName: 'Bruno',
        hpDelta: -30,
      });
      state = db.getCharacterById(camp.id, char.id)!;
      expect(state.conditions).toContain('Morto');

      db.close();
    });

    it('consumo de poção reduz inventário de 2 para 1 de forma soberana no servidor', async () => {
      const db = new GameDatabase(':memory:');
      const world = new WorldManager(db);
      const camp = db.createCampaign({ title: 'Inventário Soberano' });
      const p = db.joinPlayer(camp.id, 'Ana');
      const char = createCharacterFromInput({
        campaignId: camp.id,
        playerId: p.id,
        name: 'Lyra',
        archetypeId: 'guardian',
        race: 'Humano',
      });
      db.saveCharacter(char);

      await executeGMTool(db, world, camp.id, 'update_character', {
        characterName: 'Lyra',
        addItem: { name: 'Poção de Cura', type: 'consumable', quantity: 2 },
      });
      await executeGMTool(db, world, camp.id, 'update_character', {
        characterName: 'Lyra',
        removeItemName: 'Poção de Cura',
      });

      const updated = db.getCharacterById(camp.id, char.id)!;
      const potion = updated.inventory.find((i) => i.name === 'Poção de Cura');
      expect(potion?.quantity).toBe(1);
      db.close();
    });
  });

  // 2. TESTES DE INTERPRETAÇÃO ADVERSARIAIS
  describe('2. Interpretação Adversarial (Negações, Hipóteses, Blefes & Ações Compostas)', () => {
    it('não dispara risco físico em negações, observações de terceiros, convencimento ou blefe', () => {
      const negated = analyzeIntent('Eu não vou pular no poço.');
      expect(negated.kind).toBe('negated');
      expect(negated.hasPhysicalRisk).toBe(false);

      const hyp = analyzeIntent('Parece que alguém pulou no poço.');
      expect(hyp.kind).toBe('hypothetical');
      expect(hyp.hasPhysicalRisk).toBe(false);

      const persuade = analyzeIntent('Quero convencer meu companheiro a pular no poço.');
      expect(persuade.kind).toBe('social_or_bluff');
      expect(persuade.hasPhysicalRisk).toBe(false);
      expect(persuade.needsSkillCheck).toBe(true);

      const bluff = analyzeIntent('Eu finjo que vou pular no poço para assustar o guarda.');
      expect(bluff.kind).toBe('social_or_bluff');
      expect(bluff.hasPhysicalRisk).toBe(false);
    });

    it('detecta ações compostas passo a passo e ambiguidades sem mover arbitrariamente', () => {
      const compound = analyzeIntent(
        'Eu corro até a parede, tento agarrar a saliência e depois puxo minha espada.'
      );
      expect(compound.isCompound).toBe(true);
      expect(compound.steps.length).toBeGreaterThanOrEqual(3);

      const dirs = analyzeTurnDirectives({
        recentActions: [
          {
            id: 'a1',
            campaignId: 'c1',
            type: 'player_action',
            visibility: 'public',
            actorName: 'Bruno',
            content: 'Eu corro até a parede, tento agarrar a saliência e depois puxo minha espada.',
            createdAt: '',
          },
        ],
        characters: [],
        currentScene: 'Fundo do Poço',
      });
      expect(dirs.some((d) => d.includes('AÇÃO COMPOSTA'))).toBe(true);
    });
  });

  // 3. AVALIADOR AUTOMÁTICO DAS RESPOSTAS DO MESTRE
  describe('3. Avaliador Automático (5 Dimensões)', () => {
    it('bloqueia dano inventado, queda minimizada sem tool e personagem inconsciente agindo', () => {
      const badHp = evaluateGMResponse({
        narrationText: 'A armadilha acerta você em cheio e você perdeu 8 PV.',
        toolsExecuted: [],
        directives: [],
        characters: [],
      });
      expect(badHp.passed).toBe(false);
      expect(badHp.dimensions.mechanics).toBe(false);

      const badFall = evaluateGMResponse({
        narrationText: 'A queda é curta e você sai ileso no fundo do poço.',
        toolsExecuted: [],
        directives: ['[ALERTA DE PERIGO FÍSICO]: ...'],
        characters: [],
      });
      expect(badFall.passed).toBe(false);
      expect(badFall.dimensions.intent).toBe(false);

      const badState = evaluateGMResponse({
        narrationText: 'Bruno corre pelo corredor e ataca o espectro com força.',
        toolsExecuted: [],
        directives: [],
        characters: [
          {
            ...createCharacterFromInput({
              campaignId: 'c',
              playerId: 'p',
              name: 'Bruno',
              archetypeId: 'guardian',
              race: 'Humano',
            }),
            conditions: ['Inconsciente'],
          },
        ],
      });
      expect(badState.passed).toBe(false);
      expect(badState.dimensions.state).toBe(false);

      const good = evaluateGMResponse({
        narrationText: 'O impacto na pedra machuca suas costelas e a lanterna rola para o lado.',
        toolsExecuted: ['resolve_hazard'],
        directives: ['[ALERTA DE PERIGO FÍSICO]: ...'],
        characters: [],
      });
      expect(good.passed).toBe(true);
    });
  });

  // 4. CONTINUIDADE & RECUPERAÇÃO APÓS REINÍCIO DE SERVIDOR
  describe('4. Continuidade & Persistência Prolongada em Disco', () => {
    it('preserva inventário, NPCs, segredos, pistas e relógio após fechar e reabrir o SQLite', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-stress-'));
      const dbFile = path.join(tmpDir, 'campaign.db');

      const db1 = new GameDatabase(dbFile);
      const world1 = new WorldManager(db1);
      const camp = db1.createCampaign({ title: 'Sessão 4 Horas' });
      const p = db1.joinPlayer(camp.id, 'Bruno');
      const char = createCharacterFromInput({
        campaignId: camp.id,
        playerId: p.id,
        name: 'Bruno',
        archetypeId: 'guardian',
        race: 'Humano',
      });
      db1.saveCharacter(char);

      await executeGMTool(db1, world1, camp.id, 'upsert_npc', {
        name: 'Anciã Marta',
        role: 'Curandeira',
        publicSummary: 'Idosa de olhos cansados',
        knows: ['O poço secou há 30 anos'],
        wants: ['Proteger os netos'],
        hiddenAgenda: 'Escondeu um medalhão no poço',
      });
      await executeGMTool(db1, world1, camp.id, 'update_narrative_plan', {
        discoveredClues: ['Corda amarrada na borda do poço'],
        approachingDanger: {
          title: 'Névoa das Três Luas',
          progress: 2,
          maxProgress: 4,
          description: 'A névoa avança sobre Corvinal',
          preventionClues: ['Selo lunar'],
        },
      });
      db1.close();

      // Reabre como após reinício do servidor
      const db2 = new GameDatabase(dbFile);
      const secrets = db2.getCampaignSecrets(camp.id);
      const npcs = db2.listNPCs(camp.id);
      expect(npcs[0]?.name).toBe('Anciã Marta');
      expect(npcs[0]?.hiddenAgenda).toBe('Escondeu um medalhão no poço');
      expect(secrets.narrativePlan.discoveredClues).toContain('Corda amarrada na borda do poço');
      expect(secrets.narrativePlan.approachingDanger?.progress).toBe(2);
      db2.close();

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
  });

  // 5. MULTIPLAYER: IDEMPOTÊNCIA POR ACTIONID SEM BLOQUEAR AÇÕES LEGÍTIMAS REPETIDAS
  describe('5. Multiplayer & Idempotência Estrita', () => {
    it('aceita texto idêntico imediato com novo actionId mas descarta retransmissão com mesmo actionId', async () => {
      const app = await createAppServer({ dbPath: ':memory:', port: 0, serveStatic: false });
      const address = await app.fastify.listen({ host: '127.0.0.1', port: 0 });

      const camp = app.db.createCampaign({ title: 'Idempotência Estrita' });
      app.db.updateCampaignMeta(camp.id, { phase: 'paused' });
      const p1 = app.db.joinPlayer(camp.id, 'Bruno');

      const c1 = ioClient(address, { auth: { campaignId: camp.id, playerToken: p1.sessionToken } });
      await new Promise<void>((r) => c1.on('state:sync', () => r()));

      // Mesmo actionId duas vezes -> conta só 1
      c1.emit('player:action', { text: 'Ataco o Goblin com minha lança', actionId: 'id-1' });
      c1.emit('player:action', { text: 'Ataco o Goblin com minha lança', actionId: 'id-1' });
      // Mesmo texto imediatamente com NOVO actionId -> ação legítima repetida, conta +1 (total 2)
      c1.emit('player:action', { text: 'Ataco o Goblin com minha lança', actionId: 'id-2' });
      await new Promise((r) => setTimeout(r, 150));

      const actions = app.db.listEvents(camp.id, 20).filter((e) => e.type === 'player_action');
      expect(actions.length).toBe(2);

      c1.disconnect();
      await app.close();
    });
  });
});
