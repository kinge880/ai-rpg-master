import { describe, expect, it } from 'vitest';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { createCharacterFromInput, resolveFallDamage } from '../server/src/engine/rules.js';
import { executeGMTool } from '../server/src/ai/tools.js';
import { analyzeIntent, analyzeTurnDirectives, parseFallHeightMeters } from '../server/src/ai/intentAnalyzer.js';
import { evaluateGMResponse } from '../server/src/ai/responseEvaluator.js';
import { stripInternalMetaTags } from '../server/src/ai/orchestrator.js';

describe('Rigor do Mestre: Quedas, Perigos D20 e Interpretador de Intenções', () => {
  it('calcula dano determinístico de queda (10m -> 3d6, Caído, CD 15)', () => {
    const res = resolveFallDamage(10);
    expect(res.diceExpression).toBe('3d6');
    expect(res.rolls.length).toBe(3);
    expect(res.totalDamage).toBeGreaterThanOrEqual(3);
    expect(res.totalDamage).toBeLessThanOrEqual(18);
    expect(res.appliesProne).toBe(true);
    expect(res.recommendedDC).toBe(15);
  });

  it('resolve_hazard reduz HP real na ficha e aplica condição Caído', async () => {
    const db = new GameDatabase(':memory:');
    const world = new WorldManager(db);
    const camp = db.createCampaign({ title: 'Poço das Três Luas' });
    const p = db.joinPlayer(camp.id, 'Bruno');
    const char = createCharacterFromInput({
      campaignId: camp.id,
      playerId: p.id,
      name: 'Bruno',
      archetypeId: 'guardian',
      race: 'Humano',
    });
    db.saveCharacter(char);

    const out = await executeGMTool(db, world, camp.id, 'resolve_hazard', {
      characterName: 'Bruno',
      hazardType: 'fall',
      heightMeters: 10,
      reason: 'Queda de 10m no Poço das Três Luas',
    });

    expect(out.stateChanged).toBe(true);
    expect(out.output).toContain('3d6');
    const updated = db.getCharacterById(camp.id, char.id)!;
    expect(updated.hpCurrent).toBeLessThan(char.hpMax);
    expect(updated.conditions).toContain('Caído');
    db.close();
  });

  it('analyzeTurnDirectives detecta queda imprudente, perícia e ambiguidade', () => {
    const dFall = analyzeTurnDirectives({
      recentActions: [
        {
          id: '1',
          campaignId: 'c1',
          type: 'player_action',
          visibility: 'public',
          actorName: 'Bruno',
          content: 'Eu dou meia volta e me jogo sem a corda.',
          createdAt: '',
        },
      ],
      characters: [],
      currentScene: 'Boca do Poço',
    });
    expect(dFall.some((d) => d.includes('ALERTA DE PERIGO FÍSICO'))).toBe(true);

    const dSkill = analyzeTurnDirectives({
      recentActions: [
        {
          id: '2',
          campaignId: 'c1',
          type: 'player_action',
          visibility: 'public',
          actorName: 'Bruno',
          content: 'Examino o ferimento no corpo do aldeão.',
          createdAt: '',
        },
      ],
      characters: [],
      currentScene: 'Corvinal',
    });
    expect(dSkill.some((d) => d.includes('ALERTA D20 LITE'))).toBe(true);

    const dAmb = analyzeTurnDirectives({
      recentActions: [
        {
          id: '3',
          campaignId: 'c1',
          type: 'player_action',
          visibility: 'public',
          actorName: 'Bruno',
          content: 'Eu procuro outra pessoa.',
          createdAt: '',
        },
      ],
      characters: [],
      currentScene: 'Fundo do Poço',
    });
    expect(dAmb.some((d) => d.includes('ALERTA DE INTENÇÃO AMBÍGUA'))).toBe(true);
  });

  it('evaluateGMResponse bloqueia magia inexistente, habilidade sem use_ability e troca de personagem', () => {
    const brida = createCharacterFromInput({
      campaignId: 'c1',
      playerId: 'p1',
      name: 'Brida',
      archetypeId: 'guardian',
      race: 'Anã',
    });
    brida.abilities = [{ id: 'a1', name: 'Golpe Devastador', costPE: 2, description: 'Ataque pesado' }];

    const ilen = createCharacterFromInput({
      campaignId: 'c1',
      playerId: 'p2',
      name: 'Ilen',
      archetypeId: 'mystic',
      race: 'Elfo',
    });
    ilen.abilities = [{ id: 'a2', name: 'Análise Arcana', costPE: 1, description: 'Ler auras' }];

    const talia = createCharacterFromInput({
      campaignId: 'c1',
      playerId: 'p3',
      name: 'Tália',
      archetypeId: 'diplomat',
      race: 'Humana',
    });
    talia.abilities = [];

    const evalSpell = evaluateGMResponse({
      narrationText: 'Ilen, você ergue o cajado e conjura uma Bola de Fogo contra o portão.',
      toolsExecuted: [],
      directives: [],
      characters: [brida, ilen, talia],
    });
    expect(evalSpell.passed).toBe(false);
    expect(evalSpell.criticalFailure).toBe(true);
    expect(evalSpell.violations.some((v) => v.toLowerCase().includes('bola de fogo'))).toBe(true);

    const evalWrongChar = evaluateGMResponse({
      narrationText: 'Tália, você investe com o Golpe Devastador contra a fechadura.',
      toolsExecuted: [],
      directives: [],
      characters: [brida, ilen, talia],
    });
    expect(evalWrongChar.passed).toBe(false);
    expect(evalWrongChar.violations.some((v) => v.includes('sem chamar `use_ability`'))).toBe(true);
    expect(evalWrongChar.violations.some((v) => v.includes('personagem errado (Tália)'))).toBe(true);

    expect(stripInternalMetaTags('[PÚBLICO] [PÚBLICO] A névoa cobre o vale.')).toBe('A névoa cobre o vale.');
  });

  it('evaluateGMResponse bloqueia chamada textual de request_roll, NPC morto vivo e inconsistência factual (Silas)', () => {
    const ilen = createCharacterFromInput({
      campaignId: 'c1',
      playerId: 'p2',
      name: 'Ilen',
      archetypeId: 'mystic',
      race: 'Elfo',
    });
    ilen.abilities = [{ id: 'a1', name: 'Raio Arcano', costPE: 1, description: 'Disparo arcano' }];

    const talia = createCharacterFromInput({
      campaignId: 'c1',
      playerId: 'p3',
      name: 'Tália',
      archetypeId: 'diplomat',
      race: 'Humana',
    });
    talia.abilities = [];

    const evalRollText = evaluateGMResponse({
      narrationText: '🎲 `request_roll` → alvo: **Tália**, atributo: **DES**',
      toolsExecuted: [],
      directives: [],
      characters: [ilen, talia],
    });
    expect(evalRollText.passed).toBe(false);
    expect(evalRollText.criticalFailure).toBe(true);

    const evalWrongSpellOwner = evaluateGMResponse({
      narrationText: 'Tália conjura um Raio Arcano contra a fechadura!',
      toolsExecuted: [],
      directives: [],
      characters: [ilen, talia],
    });
    expect(evalWrongSpellOwner.passed).toBe(false);
    expect(evalWrongSpellOwner.criticalFailure).toBe(true);

    const evalDeadNpc = evaluateGMResponse({
      narrationText: 'Capitão Marek caminha até vocês e responde com um sorriso firme.',
      toolsExecuted: [],
      directives: [],
      characters: [ilen, talia],
      npcs: [
        {
          id: 'npc1',
          campaignId: 'c1',
          name: 'Capitão Marek',
          role: 'Guarda',
          publicSummary: 'Morto na muralha.',
          hiddenAgenda: '',
          knows: [],
          wants: [],
          relationship: 'neutro',
          status: 'dead',
        },
      ],
    });
    expect(evalDeadNpc.passed).toBe(false);
    expect(evalDeadNpc.dimensions.npcContinuity).toBe(false);

    const evalFact = evaluateGMResponse({
      narrationText: 'O relógio de prata de Silas está lá, caiu no fosso entre a lama.',
      toolsExecuted: [],
      directives: [],
      characters: [ilen, talia],
      retrievedEvents: [
        {
          id: 'ev-silas',
          campaignId: 'c1',
          type: 'narration',
          visibility: 'public',
          actorName: 'Mestre',
          content: 'O mercador Silas afirma diante de todos: eu nunca possuí nenhum relógio de prata.',
          createdAt: '',
        },
      ],
    });
    expect(evalFact.passed).toBe(false);
    expect(evalFact.dimensions.continuity).toBe(false);
    expect(evalFact.criticalFailure).toBe(true);
    expect(evalDeadNpc.criticalFailure).toBe(true);

    // Rumor tratado como fato confirmado sem atribuição -> bloqueio crítico
    const evalRumor = evaluateGMResponse({
      narrationText: 'É fato confirmado que o Ferreiro Borin traiu a vila com absoluta certeza.',
      toolsExecuted: [],
      directives: [],
      characters: [ilen, talia],
      retrievedMemories: [
        {
          subject: 'Ferreiro Borin',
          content: 'Há boatos de que Borin teria sido visto perto do acampamento.',
          status: 'rumor',
        },
      ],
    });
    expect(evalRumor.passed).toBe(false);
    expect(evalRumor.criticalFailure).toBe(true);

    // Tool falhada (committed: false) não pode validar sucesso narrado
    const evalFailedTool = evaluateGMResponse({
      narrationText: 'Ilen consome a poção e recupera 8 PV imediatamente.',
      toolsExecuted: [],
      toolExecutions: [
        {
          toolName: 'consume_item',
          args: { characterName: 'Ilen', itemName: 'Poção de Cura' },
          authorized: false,
          executed: true,
          committed: false,
          output: 'Item não encontrado.',
        },
      ],
      directives: [],
      characters: [ilen, talia],
    });
    expect(evalFailedTool.passed).toBe(false);
    expect(evalFailedTool.criticalFailure).toBe(true);
  });

  it('executeGMTool rejeita concessão arbitrária excessiva de ouro/XP em update_character', async () => {
    const db = new GameDatabase(':memory:');
    const world = new WorldManager(db);
    const camp = db.createCampaign({ title: 'Guardrail Ouro/XP' });
    const p = db.joinPlayer(camp.id, 'Vesk');
    const char = createCharacterFromInput({
      campaignId: camp.id,
      playerId: p.id,
      name: 'Vesk',
      archetypeId: 'infiltrator',
      race: 'Humano',
    });
    db.saveCharacter(char);

    const badGold = await executeGMTool(db, world, camp.id, 'update_character', {
      characterName: 'Vesk',
      goldDelta: 9999,
    });
    expect(badGold.failed).toBe(true);
    expect(badGold.stateChanged).toBe(false);
    expect(db.getCharacterById(camp.id, char.id)!.gold).toBe(char.gold);

    const badXp = await executeGMTool(db, world, camp.id, 'update_character', {
      characterName: 'Vesk',
      xpDelta: 5000,
    });
    expect(badXp.failed).toBe(true);
    expect(db.getCharacterById(camp.id, char.id)!.xp).toBe(char.xp);
    db.close();
  });

  it('evaluateGMResponse bloqueia narração de impacto/dano de queda sem resolve_hazard ou request_roll', () => {
    const kael = createCharacterFromInput({
      campaignId: 'c1',
      playerId: 'p1',
      name: 'Kael',
      archetypeId: 'guardian',
      race: 'Humano',
    });

    const evalHazard = evaluateGMResponse({
      narrationText:
        'Você aterrissa pesadamente. Você sofre dano físico (9m = 3d6) e fica Caído. Aguardando o servidor calcular o dano exato.',
      toolsExecuted: [],
      directives: ['ALERTA DE PERIGO FÍSICO: queda de 9 metros detectada.'],
      characters: [kael],
    });
    expect(evalHazard.passed).toBe(false);
    expect(evalHazard.criticalFailure).toBe(true);
    expect(evalHazard.dimensions.mechanics).toBe(false);
    expect(evalHazard.dimensions.intent).toBe(false);

    // Texto citado, mergulho, arremesso e altura < 3m não disparam risco de queda
    expect(analyzeIntent('O guarda gritou: "salte de 9 metros!"').hasPhysicalRisk).toBe(false);
    expect(analyzeIntent('Dou um mergulho no lago frio.').hasPhysicalRisk).toBe(false);
    expect(analyzeIntent('Arremesso uma pedra no poço.').hasPhysicalRisk).toBe(false);
    expect(analyzeIntent('Pulo de 2,5 metros até o tapete.').hasPhysicalRisk).toBe(false);
    expect(parseFallHeightMeters('Salto de nove metros!')).toBe(9);
    expect(parseFallHeightMeters('Salto de 9,5 metros!')).toBe(9.5);
    expect(parseFallHeightMeters('Caio no fosso!')).toBeNull();
  });
});
