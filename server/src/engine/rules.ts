import crypto from 'node:crypto';
import type { AttributeKey, Character, CombatStance, Defenses, Intensity, InventoryItem, NPCAttitude } from '@rpg/shared';
import { archetypesFor, type StoryRoles } from '@rpg/shared';
import { rollDiceExpression } from './dice.js';
import {
  ATTRIBUTE_KEYS,
  ATTR_SCORE_MAX,
  ATTR_SCORE_MIN,
  activeConditions,
  POINT_BUY_TOTAL,
  ATTRIBUTE_POINTS_PER_LEVEL,
  scoreToModifier,
} from '@rpg/shared';

export function validateAttributeScores(scores: Record<AttributeKey, number>): {
  valid: boolean;
  sum: number;
  error?: string;
} {
  let sum = 0;
  for (const key of ATTRIBUTE_KEYS) {
    const val = scores[key];
    if (typeof val !== 'number' || Number.isNaN(val) || val < ATTR_SCORE_MIN || val > ATTR_SCORE_MAX) {
      return {
        valid: false,
        sum,
        error: `Atributo ${key} deve estar entre ${ATTR_SCORE_MIN} e ${ATTR_SCORE_MAX}.`,
      };
    }
    sum += val;
  }
  if (sum !== POINT_BUY_TOTAL) {
    return {
      valid: false,
      sum,
      error: `A soma dos atributos deve ser exatamente ${POINT_BUY_TOTAL} pontos (atual: ${sum}).`,
    };
  }
  return { valid: true, sum };
}

export function calculateDefenses(
  character: Pick<Character, 'attributes' | 'armorBonus' | 'inventory' | 'conditions' | 'conditionLevels' | 'stance' | 'effects'>
): Defenses {
  const equippedArmorReflex = character.inventory
    .filter((i) => i.type === 'armor' && i.equipped)
    .reduce((acc, item) => acc + (item.defenseBonus ?? 0), 0);
  const equippedArmorFort = character.inventory
    .filter((i) => i.type === 'armor' && i.equipped)
    .reduce((acc, item) => acc + (item.fortitudeBonus ?? 0), 0);

  const armorReflex = Math.max(character.armorBonus ?? 0, equippedArmorReflex);

  let passiveBase = 10;
  let losesDex = false;
  let condDefPenalty = 0;

  for (const rule of activeConditions(character)) {
    if (typeof rule.passiveBaseOverride === 'number') {
      passiveBase = Math.min(passiveBase, rule.passiveBaseOverride);
    }
    if (rule.losesDexToReflex) losesDex = true;
    condDefPenalty += rule.defensePenalty;
  }

  const stanceBonus =
    character.stance === 'total_defense' ? 4 : character.stance === 'defensive' ? 2 : 0;

  const desMod = losesDex ? 0 : (character.attributes.DES ?? 0);
  const conMod = character.attributes.CON ?? 0;
  const sabMod = character.attributes.SAB ?? 0;

  const timed = (key: 'fortitude' | 'reflexos' | 'vontade') => (character.effects ?? []).reduce((sum, e) => sum + (e[key] ?? 0), 0);

  return {
    fortitude: Math.max(0, passiveBase + conMod + equippedArmorFort + condDefPenalty + timed('fortitude')),
    reflexos:
      passiveBase === 0
        ? 0
        : Math.max(0, passiveBase + desMod + armorReflex + stanceBonus + condDefPenalty + timed('reflexos')),
    vontade: Math.max(0, passiveBase + sabMod + condDefPenalty + timed('vontade')),
  };
}

export function calculateDefense(
  character: Pick<Character, 'attributes' | 'armorBonus' | 'inventory'> &
    Partial<Pick<Character, 'conditions' | 'stance' | 'effects'>>
): number {
  return calculateDefenses({
    attributes: character.attributes,
    armorBonus: character.armorBonus,
    inventory: character.inventory,
    conditions: character.conditions ?? [],
    stance: character.stance ?? 'normal',
    effects: character.effects,
  }).reflexos;
}

export function getAttackModifierPenalty(character: Pick<Character, 'conditions' | 'conditionLevels' | 'stance'>): number {
  let pen = character.stance === 'defensive' ? -4 : 0;
  for (const rule of activeConditions(character)) pen += rule.attackPenalty;
  return pen;
}

export function canCharacterAttack(character: Pick<Character, 'conditions' | 'conditionLevels' | 'stance'>): boolean {
  if (character.stance === 'total_defense') return false;
  return !activeConditions(character).some((c) => c.cannotAttack);
}

export function createCharacterFromInput(params: {
  campaignId: string;
  playerId: string;
  name: string;
  archetypeId: string;
  race: string;
  appearance?: string;
  backstory?: string;
  personality?: string;
  attributeScores?: Record<AttributeKey, number>;
  attributes?: Record<AttributeKey, number>;
  proficientSkills?: string[];
  /** Nomes das classes na história da mesa. */
  roles?: StoryRoles;
}): Character {
  const archetypes = archetypesFor(params.roles);
  const archetype = archetypes.find((a) => a.id === params.archetypeId) ?? archetypes[0];

  let scores: Record<AttributeKey, number> = { ...archetype.suggestedScores };
  if (params.attributeScores) {
    const check = validateAttributeScores(params.attributeScores);
    if (check.valid) {
      scores = { ...params.attributeScores };
    }
  }

  const attrs: Record<AttributeKey, number> = {
    FOR: scoreToModifier(scores.FOR),
    DES: scoreToModifier(scores.DES),
    CON: scoreToModifier(scores.CON),
    INT: scoreToModifier(scores.INT),
    SAB: scoreToModifier(scores.SAB),
    CAR: scoreToModifier(scores.CAR),
  };

  if (params.attributes && !params.attributeScores) {
    for (const k of ATTRIBUTE_KEYS) {
      if (typeof params.attributes[k] === 'number') {
        attrs[k] = Math.max(-4, Math.min(10, params.attributes[k]));
      }
    }
  }

  const hpMax = Math.max(8, archetype.baseHp + (attrs.CON ?? 0) * 2);
  const peMax = Math.max(4, archetype.basePe + Math.max(0, attrs.INT ?? 0, attrs.SAB ?? 0));
  const inventory: InventoryItem[] = archetype.startingInventory.map((item) => ({ ...item }));
  const stance: CombatStance = 'normal';
  const defenses = calculateDefenses({
    attributes: attrs,
    armorBonus: archetype.armorBonus,
    inventory,
    conditions: [],
    stance,
  });
  const deathThreshold = -Math.max(1, Math.floor(scores.CON / 2));

  return {
    id: crypto.randomUUID(),
    campaignId: params.campaignId,
    playerId: params.playerId,
    name: params.name.trim(),
    archetype: archetype.name,
    race: params.race.trim() || 'Humano',
    appearance: params.appearance?.trim() || 'Olhar determinado e equipamento de viagem.',
    backstory: params.backstory?.trim() || 'Em busca de propósito e aventura.',
    personality: params.personality?.trim() || 'Corajoso e curioso.',
    level: 1,
    xp: 0,
    hpCurrent: hpMax,
    hpMax,
    peCurrent: peMax,
    peMax,
    armorBonus: archetype.armorBonus,
    defense: defenses.reflexos,
    defenses,
    stance,
    deathThreshold,
    attributes: attrs,
    attributeScores: scores,
    proficientSkills: params.proficientSkills?.length ? params.proficientSkills : [...archetype.defaultSkills],
    abilities: archetype.abilities.map((a) => ({ ...a })),
    inventory,
    conditions: [],
    gold: 15,
    avatarColor: archetype.color,
  };
}

export function syncCharacterDefenses(character: Character): Character {
  const defenses = calculateDefenses(character);
  return {
    ...character,
    defenses,
    defense: defenses.reflexos,
  };
}

export function applyHpChange(character: Character, delta: number, causesBleeding = true): Character {
  const deathThreshold =
    typeof character.deathThreshold === 'number'
      ? character.deathThreshold
      : -Math.max(1, Math.floor((character.attributeScores?.CON ?? 10) / 2));

  const hpCurrent = Math.max(deathThreshold, Math.min(character.hpMax, character.hpCurrent + delta));
  const conditions = new Set(character.conditions);

  if (hpCurrent <= deathThreshold) {
    conditions.add('Inconsciente');
    conditions.add('Morto');
    conditions.delete('Sangrando');
  } else if (hpCurrent <= 0) {
    conditions.add('Inconsciente');
    conditions.delete('Morto');
    if (causesBleeding && delta < 0) {
      conditions.add('Sangrando');
    }
  } else {
    conditions.delete('Inconsciente');
    conditions.delete('Morto');
    if (delta > 0) {
      conditions.delete('Sangrando');
    }
  }

  return syncCharacterDefenses({
    ...character,
    hpCurrent,
    deathThreshold,
    conditions: Array.from(conditions),
  });
}

export function tickBleeding(character: Character): { character: Character; bled: boolean } {
  if (!character.conditions.includes('Sangrando') || character.conditions.includes('Morto')) {
    return { character, bled: false };
  }
  return {
    character: applyHpChange(character, -1, false),
    bled: true,
  };
}

export function applyFirstAid(
  healerLevel: number,
  target: Character,
  rollTotal: number
): { character: Character; success: boolean; healed: number } {
  if (target.conditions.includes('Morto') || rollTotal < 15) {
    return { character: target, success: false, healed: 0 };
  }
  const healed = Math.max(1, healerLevel + (rollTotal - 15));
  const withoutBleeding: Character = {
    ...target,
    conditions: target.conditions.filter((c) => c !== 'Sangrando'),
  };
  return {
    character: applyHpChange(withoutBleeding, healed, false),
    success: true,
    healed,
  };
}

export function applyPeChange(character: Character, delta: number): Character {
  const peCurrent = Math.max(0, Math.min(character.peMax, character.peCurrent + delta));
  return { ...character, peCurrent };
}

export function applyXpChange(character: Character, xpDelta: number): { character: Character; leveledUp: boolean } {
  // Quem morreu não aprende mais nada, e um nível novo não pode trazê-lo de volta.
  if (character.conditions.includes('Morto')) return { character, leveledUp: false };
  let xp = Math.max(0, character.xp + xpDelta);
  let level = character.level;
  let hpMax = character.hpMax;
  let hpCurrent = character.hpCurrent;
  let peMax = character.peMax;
  let peCurrent = character.peCurrent;
  let attributePoints = character.attributePoints ?? 0;
  let abilityPicks = character.abilityPicks ?? 0;
  let leveledUp = false;

  while (xp >= level * 100) {
    xp -= level * 100;
    level += 1;
    hpMax += 4;
    hpCurrent += 4;
    peMax += 2;
    peCurrent += 2;
    attributePoints += ATTRIBUTE_POINTS_PER_LEVEL;
    abilityPicks += 1;
    leveledUp = true;
  }

  // A vida do nível novo pode levantar quem estava caído.
  const woke = leveledUp && character.hpCurrent <= 0 && hpCurrent > 0;
  const conditions = woke ? character.conditions.filter((c) => c !== 'Inconsciente' && c !== 'Sangrando') : character.conditions;

  return {
    leveledUp,
    character: {
      ...character,
      conditions,
      xp,
      level,
      hpMax,
      hpCurrent,
      peMax,
      peCurrent,
      ...(attributePoints ? { attributePoints } : {}),
      ...(abilityPicks ? { abilityPicks } : {}),
    },
  };
}

export function attitudeFromRelationship(rel: number): NPCAttitude {
  if (rel <= -3) return 'hostil';
  if (rel <= -1) return 'inamavel';
  if (rel === 0) return 'indiferente';
  if (rel <= 2) return 'amigavel';
  return 'prestativo';
}

export interface HazardResolution {
  diceExpression: string;
  rolls: number[];
  rawDamage: number;
  savedHalved: boolean;
  damageReduction: number;
  totalDamage: number;
  appliesProne: boolean;
  recommendedDC: number;
}

export interface HazardResolutionOptions {
  savingThrowPassed?: boolean;
  damageReduction?: number;
  avoidProne?: boolean;
}

/**
 * Regra D20 de queda: 1d6 de dano a cada 3 metros (mínimo 1d6 se >= 3m, máximo 20d6).
 * Permite separar o teste de reação (savingThrowPassed -> metade do dano), redução de armadura/habilidade
 * e evitar a condição Caído.
 */
export function resolveFallDamage(
  heightMeters: number,
  options?: HazardResolutionOptions
): HazardResolution {
  const safeHeight = Math.max(0, heightMeters);
  const diceCount = safeHeight < 3 ? 0 : Math.min(20, Math.max(1, Math.floor(safeHeight / 3)));
  const reduction = Math.max(0, options?.damageReduction ?? 0);
  if (diceCount === 0) {
    return {
      diceExpression: '0',
      rolls: [],
      rawDamage: 0,
      savedHalved: Boolean(options?.savingThrowPassed),
      damageReduction: reduction,
      totalDamage: 0,
      appliesProne: false,
      recommendedDC: 10,
    };
  }
  const diceExpression = `${diceCount}d6`;
  const rolled = rollDiceExpression(diceExpression);
  const rawDamage = Math.max(1, rolled.total);
  const afterSave = options?.savingThrowPassed ? Math.floor(rawDamage / 2) : rawDamage;
  const totalDamage = Math.max(0, afterSave - reduction);
  return {
    diceExpression,
    rolls: rolled.rolls,
    rawDamage,
    savedHalved: Boolean(options?.savingThrowPassed),
    damageReduction: reduction,
    totalDamage,
    appliesProne: safeHeight >= 3 && !options?.avoidProne,
    recommendedDC: safeHeight >= 9 ? 15 : 13,
  };
}

export function resolveHazardDamage(params: {
  hazardType: 'fall' | 'trap' | 'fire' | 'poison' | 'other';
  heightMeters?: number;
  severity?: Intensity;
  savingThrowPassed?: boolean;
  damageReduction?: number;
  avoidProne?: boolean;
}): HazardResolution {
  if (params.hazardType === 'fall') {
    const fallbackMeters =
      params.severity === 'deadly' ? 20 : params.severity === 'severe' ? 12 : params.severity === 'moderate' ? 6 : 3;
    return resolveFallDamage(
      typeof params.heightMeters === 'number' && params.heightMeters >= 0
        ? params.heightMeters
        : fallbackMeters,
      {
        savingThrowPassed: params.savingThrowPassed,
        damageReduction: params.damageReduction,
        avoidProne: params.avoidProne,
      }
    );
  }
  const diceExpression =
    params.severity === 'deadly' ? '6d6' : params.severity === 'severe' ? '3d6' : params.severity === 'moderate' ? '2d6' : '1d6';
  const rolled = rollDiceExpression(diceExpression);
  const rawDamage = Math.max(1, rolled.total);
  const afterSave = params.savingThrowPassed ? Math.floor(rawDamage / 2) : rawDamage;
  const reduction = Math.max(0, params.damageReduction ?? 0);
  const totalDamage = Math.max(0, afterSave - reduction);
  return {
    diceExpression,
    rolls: rolled.rolls,
    rawDamage,
    savedHalved: Boolean(params.savingThrowPassed),
    damageReduction: reduction,
    totalDamage,
    appliesProne: false,
    recommendedDC: params.severity === 'severe' || params.severity === 'deadly' ? 16 : params.severity === 'moderate' ? 13 : 10,
  };
}
