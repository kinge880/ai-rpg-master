import { describe, expect, it } from 'vitest';
import { scoreToModifier } from '@rpg/shared';
import { resolveActiveDefense, resolveCheck, rollDice } from '../server/src/engine/dice.js';
import {
  applyFirstAid,
  applyHpChange,
  applyXpChange,
  attitudeFromRelationship,
  calculateDefenses,
  canCharacterAttack,
  createCharacterFromInput,
  getAttackModifierPenalty,
  tickBleeding,
  validateAttributeScores,
} from '../server/src/engine/rules.js';
import { createAppServer } from '../server/src/index.js';

describe('D20 Simplificado — Regras, 84 Pontos, Defesas, Condições e Sangramento', () => {
  it('converte pontuação em modificador e valida distribuição de 84 pontos', () => {
    expect(scoreToModifier(3)).toBe(-4);
    expect(scoreToModifier(10)).toBe(0);
    expect(scoreToModifier(16)).toBe(3);
    expect(scoreToModifier(18)).toBe(4);

    expect(
      validateAttributeScores({ FOR: 18, DES: 14, CON: 16, INT: 10, SAB: 12, CAR: 14 }).valid
    ).toBe(true);
    expect(
      validateAttributeScores({ FOR: 18, DES: 18, CON: 18, INT: 18, SAB: 18, CAR: 18 }).valid
    ).toBe(false);
  });

  it('gera rolagens dentro dos limites do dado e suporta defesa ativa', () => {
    for (let i = 0; i < 30; i++) {
      const [val] = rollDice(20, 1);
      expect(val).toBeGreaterThanOrEqual(1);
      expect(val).toBeLessThanOrEqual(20);
    }
    const def = resolveActiveDefense(4);
    expect(def.total).toBe(def.roll + 4);

    const res = resolveCheck({ die: 'd20', attributeMod: 3, isProficient: true, dc: 13 });
    expect(res.total).toBe(res.natural + 5);
  });

  it('calcula 3 Defesas, aplica postura e condições mecânicas automaticamente', () => {
    let char = createCharacterFromInput({
      campaignId: 'c1',
      playerId: 'p1',
      name: 'Kaelen',
      archetypeId: 'vanguard',
      race: 'Humano',
    });

    expect(char.defenses.fortitude).toBe(13);
    expect(char.defenses.reflexos).toBe(16);
    expect(char.defenses.vontade).toBe(11);

    // Postura defensiva: +2 Reflexos, -4 acerto
    char = { ...char, stance: 'defensive' };
    expect(calculateDefenses(char).reflexos).toBe(18);
    expect(getAttackModifierPenalty(char)).toBe(-4);

    // Condição Abalado: -2 acerto e -2 em todas as defesas
    char = { ...char, stance: 'normal', conditions: ['Abalado'] };
    const abaladoDef = calculateDefenses(char);
    expect(abaladoDef.fortitude).toBe(11);
    expect(abaladoDef.reflexos).toBe(14);
    expect(abaladoDef.vontade).toBe(9);
    expect(getAttackModifierPenalty(char)).toBe(-2);

    // Paralisado: defesa passiva 0 e não pode atacar
    char = { ...char, conditions: ['Paralisado'] };
    expect(calculateDefenses(char).reflexos).toBe(0);
    expect(canCharacterAttack(char)).toBe(false);
  });

  it('aplica sangramento em 0 PV, primeiros socorros CD 15 e morte abaixo de -CON/2', () => {
    let char = createCharacterFromInput({
      campaignId: 'c1',
      playerId: 'p1',
      name: 'Lyra',
      archetypeId: 'infiltrator',
      race: 'Elfa',
    });

    // Dano leva a 0 PV -> Inconsciente + Sangrando
    char = applyHpChange(char, -char.hpMax, true);
    expect(char.hpCurrent).toBe(0);
    expect(char.conditions).toContain('Inconsciente');
    expect(char.conditions).toContain('Sangrando');

    // Tick de sangramento reduz 1 PV
    const bled = tickBleeding(char);
    expect(bled.bled).toBe(true);
    expect(bled.character.hpCurrent).toBe(-1);

    // Primeiros socorros CD 15 estanca e cura
    const aid = applyFirstAid(1, bled.character, 17);
    expect(aid.success).toBe(true);
    expect(aid.character.conditions).not.toContain('Sangrando');
    expect(aid.character.hpCurrent).toBeGreaterThan(0);

    // Dano massivo até o limite negativo -> Morto
    const dead = applyHpChange(char, -100, true);
    expect(dead.hpCurrent).toBe(char.deathThreshold);
    expect(dead.conditions).toContain('Morto');

    const lvl = applyXpChange(char, 120);
    expect(lvl.leveledUp).toBe(true);
    expect(lvl.character.level).toBe(2);

    expect(attitudeFromRelationship(-4)).toBe('hostil');
    expect(attitudeFromRelationship(3)).toBe('prestativo');
  });

  it('endpoint /api/ai/suggest-build retorna exatamente 84 pontos e explicações', async () => {
    const app = await createAppServer({ dbPath: ':memory:', port: 0, serveStatic: false });
    const res = await app.fastify.inject({
      method: 'POST',
      url: '/api/ai/suggest-build',
      payload: { concept: 'arqueiro furtivo', archetypeId: 'infiltrator' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      attributeScores: Record<string, number>;
      explanations: Record<string, string>;
      tacticalTip: string;
    };
    const sum = Object.values(body.attributeScores).reduce((a, b) => a + b, 0);
    expect(sum).toBe(84);
    expect(body.explanations.DES).toBeTruthy();
    expect(body.tacticalTip).toBeTruthy();
    await app.close();
  });
});
