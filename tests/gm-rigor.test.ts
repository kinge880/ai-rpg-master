import { describe, expect, it } from 'vitest';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { createCharacterFromInput, resolveFallDamage } from '../server/src/engine/rules.js';
import { executeGMTool } from '../server/src/ai/tools.js';
import { analyzeTurnDirectives } from '../server/src/ai/intentAnalyzer.js';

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
    const updated = db.getCharacterById(char.id)!;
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
});
