import crypto from 'node:crypto';
import type {
  Character,
  CombatInitiativeEntry,
  CombatState,
  TacticalMapState,
  TacticalTileType,
  TacticalToken,
} from '@rpg/shared';
import { rollDice, rollDiceExpression } from './dice.js';

export function createDefaultDungeonMap(
  title: string,
  characters: Character[],
  enemies: Array<{ name: string; hp: number; defense: number; attackBonus?: number; damageDice?: string }>
): TacticalMapState {
  const width = 10;
  const height = 8;
  const tiles: TacticalTileType[][] = Array.from({ length: height }, (_, y) =>
    Array.from({ length: width }, (_, x) => {
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) return 'wall';
      if ((x === 3 && y === 3) || (x === 6 && y === 4)) return 'pillar';
      return 'floor';
    })
  );

  const tokens: TacticalToken[] = [];

  characters.forEach((c, idx) => {
    const initials = c.name
      .split(' ')
      .map((p) => p[0])
      .join('')
      .slice(0, 2)
      .toUpperCase();
    tokens.push({
      id: `char-${c.id}`,
      name: c.name,
      kind: 'player',
      x: 1 + (idx % 2),
      y: 2 + Math.floor(idx / 2) * 2,
      hpCurrent: c.hpCurrent,
      hpMax: c.hpMax,
      defense: c.defense,
      color: c.avatarColor,
      avatarInitials: initials || 'PJ',
      characterId: c.id,
    });
  });

  enemies.forEach((e, idx) => {
    const initials = e.name
      .split(' ')
      .map((p) => p[0])
      .join('')
      .slice(0, 2)
      .toUpperCase();
    tokens.push({
      id: `enemy-${idx + 1}-${crypto.randomUUID().slice(0, 4)}`,
      name: e.name,
      kind: 'enemy',
      x: Math.min(width - 2, 7 + (idx % 2)),
      y: 1 + Math.min(height - 3, idx * 2 + 1),
      hpCurrent: e.hp,
      hpMax: e.hp,
      defense: e.defense,
      color: '#dc2626',
      avatarInitials: initials || 'IN',
      attackBonus: e.attackBonus ?? 3,
      damageDice: e.damageDice ?? '1d6+1',
    });
  });

  return { title, width, height, tiles, tokens };
}

export function startCombatState(
  campaignId: string,
  characters: Character[],
  tacticalMap: TacticalMapState
): CombatState {
  const entries: CombatInitiativeEntry[] = tacticalMap.tokens.map((token) => {
    const char = token.characterId ? characters.find((c) => c.id === token.characterId) : undefined;
    const desMod = char ? char.attributes.DES : 1;
    const initRoll = rollDice(20, 1)[0] + desMod;
    return {
      tokenId: token.id,
      name: token.name,
      kind: token.kind,
      initiative: initRoll,
      playerId: char?.playerId,
      characterId: char?.id,
    };
  });

  entries.sort((a, b) => b.initiative - a.initiative);

  return {
    id: crypto.randomUUID(),
    campaignId,
    active: true,
    round: 1,
    currentTurnIndex: 0,
    initiativeOrder: entries,
  };
}

export function advanceTurn(combat: CombatState): CombatState {
  if (!combat.active || combat.initiativeOrder.length === 0) return combat;
  let nextIndex = combat.currentTurnIndex + 1;
  let round = combat.round;
  if (nextIndex >= combat.initiativeOrder.length) {
    nextIndex = 0;
    round += 1;
  }
  return {
    ...combat,
    round,
    currentTurnIndex: nextIndex,
  };
}

export function moveTokenOnGrid(
  map: TacticalMapState,
  tokenId: string,
  targetX: number,
  targetY: number
): { ok: boolean; map: TacticalMapState; reason?: string } {
  if (targetX < 0 || targetY < 0 || targetX >= map.width || targetY >= map.height) {
    return { ok: false, map, reason: 'Posição fora do mapa.' };
  }
  const tile = map.tiles[targetY]?.[targetX];
  if (!tile || tile === 'wall' || tile === 'pillar') {
    return { ok: false, map, reason: 'Obstáculo bloqueando o caminho.' };
  }
  const occupied = map.tokens.some((t) => t.id !== tokenId && t.x === targetX && t.y === targetY && t.hpCurrent > 0);
  if (occupied) {
    return { ok: false, map, reason: 'Espaço ocupado por outro personagem.' };
  }

  const tokens = map.tokens.map((t) => (t.id === tokenId ? { ...t, x: targetX, y: targetY } : t));
  return { ok: true, map: { ...map, tokens } };
}

export function resolveTokenAttack(params: {
  attackerBonus: number;
  targetDefense: number;
  damageDice: string;
  critRange?: number;
  critMultiplier?: number;
  activeDefenseTotal?: number;
  attackerPenalty?: number;
}): {
  attackRoll: number;
  attackTotal: number;
  hit: boolean;
  critical: boolean;
  damage: number;
} {
  const attackRoll = rollDice(20, 1)[0];
  const critRange = params.critRange ?? 20;
  const critMultiplier = params.critMultiplier ?? 2;
  const effectiveDefense = params.activeDefenseTotal ?? params.targetDefense;
  const attackTotal = attackRoll + params.attackerBonus + (params.attackerPenalty ?? 0);

  const hit = attackRoll === 20 || (attackRoll !== 1 && attackTotal >= effectiveDefense);
  const critical = hit && attackRoll >= critRange;

  let damage = 0;
  if (hit) {
    const dmg = rollDiceExpression(params.damageDice);
    damage = critical ? dmg.total * critMultiplier : Math.max(1, dmg.total);
  }

  return { attackRoll, attackTotal, hit, critical, damage };
}
