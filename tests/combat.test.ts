import { describe, expect, it } from 'vitest';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import {
  advanceTurn,
  createDefaultDungeonMap,
  moveTokenOnGrid,
  resolveTokenAttack,
  startCombatState,
} from '../server/src/engine/combat.js';

describe('Motor de Combate Tático', () => {
  it('ordena iniciativa, avança turnos e valida paredes no grid', () => {
    const hero = createCharacterFromInput({
      campaignId: 'c1',
      playerId: 'p1',
      name: 'Lyra',
      archetypeId: 'infiltrator',
      race: 'Elfa',
    });

    const map = createDefaultDungeonMap('Cripta Antiga', [hero], [
      { name: 'Esqueleto', hp: 10, defense: 12 },
    ]);
    expect(map.tokens.length).toBe(2);

    const combat = startCombatState('c1', [hero], map);
    expect(combat.active).toBe(true);
    expect(combat.initiativeOrder[0].initiative).toBeGreaterThanOrEqual(
      combat.initiativeOrder[1].initiative
    );

    const next = advanceTurn(combat);
    expect(next.currentTurnIndex).toBe(1);

    const heroToken = map.tokens.find((t) => t.characterId === hero.id)!;
    // Try moving into wall at (0,0)
    const blocked = moveTokenOnGrid(map, heroToken.id, 0, 0);
    expect(blocked.ok).toBe(false);

    // Move to valid floor tile
    const moved = moveTokenOnGrid(map, heroToken.id, 2, 2);
    expect(moved.ok).toBe(true);
    expect(moved.map.tokens.find((t) => t.id === heroToken.id)?.x).toBe(2);

    const atk = resolveTokenAttack({
      attackerBonus: 5,
      targetDefense: 10,
      damageDice: '1d8+2',
      critRange: 19,
      critMultiplier: 3,
      activeDefenseTotal: 14,
    });
    expect(atk.attackRoll).toBeGreaterThanOrEqual(1);
    expect(atk.attackRoll).toBeLessThanOrEqual(20);
  });
});
