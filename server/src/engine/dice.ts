import crypto from 'node:crypto';
import type { DieType, RollDegree } from '@rpg/shared';
import { PROFICIENCY_BONUS } from '@rpg/shared';

export function parseDieSides(die: DieType): number {
  return Number(die.slice(1));
}

export function rollDice(sides: number, count = 1): number[] {
  const results: number[] = [];
  for (let i = 0; i < count; i++) {
    results.push(crypto.randomInt(1, sides + 1));
  }
  return results;
}

export function rollDiceExpression(expr: string): { rolls: number[]; bonus: number; total: number } {
  // Valor fixo, como a duração "1" de uma habilidade, não é sorteado.
  if (/^\d{1,3}$/.test(expr.trim())) return { rolls: [], bonus: Number(expr), total: Number(expr) };
  const match = expr.trim().match(/^(\d+)d(\d+)([+-]\d+)?$/i);
  if (!match) {
    const fallback = rollDice(6, 1);
    return { rolls: fallback, bonus: 0, total: fallback[0] };
  }
  const count = Math.min(20, Math.max(1, Number(match[1])));
  const sides = Math.min(100, Math.max(2, Number(match[2])));
  const bonus = match[3] ? Number(match[3]) : 0;
  const rolls = rollDice(sides, count);
  const total = rolls.reduce((sum, n) => sum + n, 0) + bonus;
  return { rolls, bonus, total };
}

export function determineDegree(natural: number, total: number, dc: number): RollDegree {
  if (natural === 20) return 'critical_success';
  if (natural === 1) return 'failure';
  if (total >= dc) return 'success';
  if (total >= dc - 3) return 'partial_success';
  return 'failure';
}

export function resolveCheck(params: {
  die?: DieType;
  attributeMod?: number;
  isProficient?: boolean;
  dc?: number;
  advantage?: boolean;
  disadvantage?: boolean;
  penalty?: number;
  take10?: boolean;
}): {
  die: DieType;
  rolls: number[];
  natural: number;
  attributeMod: number;
  proficiencyMod: number;
  total: number;
  dc?: number;
  degree?: RollDegree;
} {
  const die = params.die ?? 'd20';
  const sides = parseDieSides(die);
  const attributeMod = params.attributeMod ?? 0;
  const proficiencyMod = params.isProficient ? PROFICIENCY_BONUS : 0;
  const penalty = params.penalty ?? 0;

  let rolls: number[];
  let natural: number;

  if (die === 'd20' && params.take10) {
    rolls = [10];
    natural = 10;
  } else if (die === 'd20' && (params.advantage || params.disadvantage) && !(params.advantage && params.disadvantage)) {
    rolls = rollDice(20, 2);
    natural = params.advantage ? Math.max(...rolls) : Math.min(...rolls);
  } else {
    rolls = rollDice(sides, 1);
    natural = rolls[0];
  }

  const total = natural + attributeMod + proficiencyMod + penalty;
  const degree = params.dc !== undefined && die === 'd20' ? determineDegree(natural, total, params.dc) : undefined;

  return {
    die,
    rolls,
    natural,
    attributeMod,
    proficiencyMod,
    total,
    dc: params.dc,
    degree,
  };
}

export function resolveActiveDefense(defenseBonus: number): { roll: number; total: number } {
  const [roll] = rollDice(20, 1);
  return { roll, total: roll + defenseBonus };
}
