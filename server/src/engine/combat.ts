import crypto from 'node:crypto';
import type {
  Character,
  CombatInitiativeEntry,
  CombatState,
  Scenery,
  TacticalMapState,
  TacticalToken,
} from '@rpg/shared';
import { rollDice, rollDiceExpression } from './dice.js';
import { drawScenery, startingCells } from './scenery.js';
import { normalizeText } from './transactions.js';

export interface EnemySetup {
  name: string;
  hp: number;
  defense: number;
  attackBonus?: number;
  damageDice?: string;
  ranged?: boolean;
}

/** Só quando a IA não disse se o inimigo ataca de longe. */
const SHOOTER = /\b(arqueir|besteir|atirador|franco|mago|maga|brux|feiticeir|xama|conjurador|pistoleir|sniper|drone|torreta)/;

const initialsOf = (name: string, fallback: string) =>
  name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase() || fallback;

export function createBattleMap(title: string, scenery: Scenery, characters: Character[], enemies: EnemySetup[]): TacticalMapState {
  const tiles = drawScenery(scenery);
  const taken = new Set<string>();
  const place = (side: 'left' | 'right') => {
    const cells = startingCells(tiles, side);
    const cell = cells.find((c) => !taken.has(`${c.x},${c.y}`)) ?? cells[0];
    taken.add(`${cell.x},${cell.y}`);
    return cell;
  };

  const tokens: TacticalToken[] = characters.map((c) => ({
    id: `char-${c.id}`,
    name: c.name,
    kind: 'player',
    ...place('left'),
    hpCurrent: c.hpCurrent,
    hpMax: c.hpMax,
    defense: c.defense,
    color: c.avatarColor,
    avatarInitials: initialsOf(c.name, 'PJ'),
    characterId: c.id,
  }));

  enemies.forEach((e, idx) => {
    tokens.push({
      id: `enemy-${idx + 1}-${crypto.randomUUID().slice(0, 4)}`,
      name: e.name,
      kind: 'enemy',
      ...place('right'),
      hpCurrent: e.hp,
      hpMax: e.hp,
      defense: e.defense,
      color: '#dc2626',
      avatarInitials: initialsOf(e.name, 'IN'),
      attackBonus: e.attackBonus ?? 3,
      damageDice: e.damageDice ?? '1d6+1',
      reach: (e.ranged ?? SHOOTER.test(normalizeText(e.name))) ? 8 : 1,
    });
  });

  return { title, scenery, width: tiles[0].length, height: tiles.length, tiles, tokens };
}

/** Quem chega no meio da luta entra pela ponta do grupo e age por último, sem mexer na vez de ninguém. */
export function joinBattle(combat: CombatState, map: TacticalMapState, hero: Character): { combat: CombatState; map: TacticalMapState } {
  const free = startingCells(map.tiles, 'left').find((c) => !map.tokens.some((t) => t.x === c.x && t.y === c.y && t.hpCurrent > 0));
  if (!free) return { combat, map };
  const token: TacticalToken = {
    id: `char-${hero.id}`,
    name: hero.name,
    kind: 'player',
    ...free,
    hpCurrent: hero.hpCurrent,
    hpMax: hero.hpMax,
    defense: hero.defense,
    color: hero.avatarColor,
    avatarInitials: initialsOf(hero.name, 'PJ'),
    characterId: hero.id,
  };
  const last = Math.min(...combat.initiativeOrder.map((e) => e.initiative));
  const entry: CombatInitiativeEntry = { tokenId: token.id, name: hero.name, kind: 'player', initiative: last, playerId: hero.playerId, characterId: hero.id };
  return { combat: { ...combat, initiativeOrder: [...combat.initiativeOrder, entry] }, map: { ...map, tokens: [...map.tokens, token] } };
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
  // O movimento volta quando a própria vez termina: inimigos em fila agem todos na vez do primeiro.
  const { [combat.initiativeOrder[combat.currentTurnIndex].tokenId]: _spent, ...moved } = combat.moved ?? {};
  return {
    ...combat,
    round,
    currentTurnIndex: nextIndex,
    moved,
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
    damage = Math.max(1, dmg.total) * (critical ? critMultiplier : 1);
  }

  return { attackRoll, attackTotal, hit, critical, damage };
}
