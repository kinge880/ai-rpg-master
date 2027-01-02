import { CONDITION_RULES, activeConditions, type Ability, type Character, type InventoryItem } from '@rpg/shared';
import { applyPeChange } from './rules.js';

export type TransactionErrorCode =
  | 'CHARACTER_NOT_FOUND'
  | 'CHARACTER_INCAPACITATED'
  | 'ITEM_NOT_FOUND'
  | 'INSUFFICIENT_QUANTITY'
  | 'ABILITY_NOT_FOUND'
  | 'INSUFFICIENT_PE'
  | 'INSUFFICIENT_GOLD'
  | 'ACTION_ECONOMY_EXCEEDED'
  | 'ROLL_ALREADY_RESOLVED'
  | 'ROLL_FORBIDDEN'
  | 'INVALID_OPERATION';

export interface TransactionResult<T = Character> {
  ok: boolean;
  code?: TransactionErrorCode;
  reason: string;
  character?: T;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

/**
 * Verifica se o personagem está apto a agir mecanicamente no servidor.
 */
export function checkCharacterCanAct(character: Character): TransactionResult {
  const blocking = activeConditions(character).filter((c) => c.cannotAct).map((c) => c.name);
  if (blocking.length > 0 || character.hpCurrent <= (character.deathThreshold ?? -1)) {
    return {
      ok: false,
      code: 'CHARACTER_INCAPACITATED',
      reason: `${character.name} está incapacitado (${blocking.join(', ') || 'PV crítico'}) e não pode agir.`,
    };
  }
  return { ok: true, reason: 'Personagem apto a agir.', character };
}

export function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export type NameLookup<T> = { status: 'found'; entry: T } | { status: 'ambiguous'; options: T[] } | { status: 'missing' };

/**
 * Resolve um nome citado pelo Mestre para uma entrada real: ignora acentos e maiúsculas; o nome exato vence;
 * nome parcial só vale por palavras inteiras e quando corresponde a uma única entrada.
 */
/** A moeda do jogo é um número da ficha. Moeda de outro material ou com história própria continua sendo um objeto. */
export const isMoney = (name: string): boolean => /^(?:\d+ )?(?:ouro|(?:moedas?|po)(?: de ouro)?|pecas? de ouro)$/.test(normalizeText(name));

/** Cada palavra no singular, para comparar nomes já sem acento. */
const singular = (text: string): string =>
  text.split(' ').map((w) => (w.length < 4 ? w : w.replace(/[oa]es$/, 'ao').replace(/ns$/, 'm').replace(/s$/, ''))).join(' ');

export function findByName<T extends { name: string }>(entries: T[], query: string): NameLookup<T> {
  const target = normalizeText(query);
  if (!target) return { status: 'missing' };
  const exact = entries.find((e) => normalizeText(e.name) === target);
  if (exact) return { status: 'found', entry: exact };
  if (target.length < 3) return { status: 'missing' };
  const has = (fit: (s: string) => string) => entries.filter((e) => ` ${fit(normalizeText(e.name))} `.includes(` ${fit(target)} `));
  const written = has((s) => s);
  // "Adaga" também acha "Adagas Gêmeas", e "poções" acha "Poção de Cura".
  const partial = written.length > 0 ? written : has(singular);
  // "Adaga Gêmea (x1)", "o guarda": quantidade e artigo não fazem parte do nome.
  const bare = target.replace(/^(?:\d+x?|x\d+|[oa]s?|uma?) | (?:x\d+|\d+x)$/g, '');
  if (partial.length === 0 && bare !== target) return findByName(entries, bare);
  if (partial.length === 1) return { status: 'found', entry: partial[0] };
  return partial.length > 1 ? { status: 'ambiguous', options: partial } : { status: 'missing' };
}

/**
 * Consome atomicamente uma quantidade de item do inventário do personagem.
 * Nunca remove o stack inteiro quando quantity > 1 (Bug 9.1) e nunca permite uso de item inexistente (F-01/F-03).
 */
export function consumeInventoryItem(
  character: Character,
  itemName: string,
  quantity = 1
): TransactionResult & { consumedItem?: InventoryItem } {
  if (!itemName.trim() || !Number.isInteger(quantity) || quantity <= 0) {
    return {
      ok: false,
      code: 'INVALID_OPERATION',
      reason: 'Nome de item ou quantidade inválida para consumo.',
    };
  }

  const found = findByName(character.inventory, itemName);
  if (found.status === 'ambiguous') {
    return {
      ok: false,
      code: 'INVALID_OPERATION',
      reason: `Nome de item ambíguo ("${itemName}"): corresponde a ${found.options.map((i) => i.name).join(', ')}.`,
    };
  }
  if (found.status === 'missing') {
    return {
      ok: false,
      code: 'ITEM_NOT_FOUND',
      reason: `Operação rejeitada: "${character.name}" não possui "${itemName}" no inventário.`,
    };
  }

  const existing = found.entry;
  const idx = character.inventory.indexOf(existing);
  if (existing.quantity < quantity) {
    return {
      ok: false,
      code: 'INSUFFICIENT_QUANTITY',
      reason: `Operação rejeitada: "${character.name}" possui apenas ${existing.quantity}x "${existing.name}" (solicitado ${quantity}x).`,
    };
  }

  const remainingQty = existing.quantity - quantity;
  const nextInventory: InventoryItem[] =
    remainingQty > 0
      ? character.inventory.map((item, i) => (i === idx ? { ...item, quantity: remainingQty } : item))
      : character.inventory.filter((_, i) => i !== idx);

  const updated: Character = {
    ...character,
    inventory: nextInventory,
  };

  return {
    ok: true,
    reason: `Consumido ${quantity}x "${existing.name}" (restante: ${remainingQty}).`,
    character: updated,
    consumedItem: existing,
    before: { item: existing.name, quantity: existing.quantity },
    after: { item: existing.name, quantity: remainingQty },
  };
}

/**
 * Executa o uso de uma habilidade da ficha com validação de existência e débito atômico de PE (F-01 / F-02).
 */
export function useCharacterAbility(
  character: Character,
  abilityName: string
): TransactionResult & { ability?: Ability } {
  const actCheck = checkCharacterCanAct(character);
  if (!actCheck.ok) return actCheck;

  if (!abilityName.trim()) {
    return {
      ok: false,
      code: 'INVALID_OPERATION',
      reason: 'Nome da habilidade não informado.',
    };
  }

  const found = findByName(character.abilities, abilityName);
  if (found.status === 'ambiguous') {
    return {
      ok: false,
      code: 'INVALID_OPERATION',
      reason: `Nome de habilidade ambíguo ("${abilityName}"): corresponde a ${found.options.map((a) => a.name).join(', ')}.`,
    };
  }
  if (found.status === 'missing') {
    return {
      ok: false,
      code: 'ABILITY_NOT_FOUND',
      reason: `Operação rejeitada: "${character.name}" não conhece a habilidade ou magia "${abilityName}".`,
    };
  }
  const ability = found.entry;

  const cost = Math.max(0, Number(ability.costPE || 0));
  if (character.peCurrent < cost) {
    return {
      ok: false,
      code: 'INSUFFICIENT_PE',
      reason: `Operação rejeitada: "${character.name}" possui ${character.peCurrent} PE, mas "${ability.name}" exige ${cost} PE.`,
      before: { peCurrent: character.peCurrent },
      after: { peCurrent: character.peCurrent },
    };
  }

  const updated = cost > 0 ? applyPeChange(character, -cost) : character;
  return {
    ok: true,
    reason: `Habilidade "${ability.name}" ativada (-${cost} PE; restante: ${updated.peCurrent}/${updated.peMax} PE).`,
    character: updated,
    ability,
    before: { peCurrent: character.peCurrent },
    after: { peCurrent: updated.peCurrent },
  };
}

/**
 * Aplica débito/crédito de ouro validando saldo suficiente em débitos (F-03).
 */
export function transferCharacterGold(character: Character, goldDelta: number): TransactionResult {
  if (!Number.isFinite(goldDelta) || goldDelta === 0) {
    return { ok: true, reason: 'Nenhuma alteração de ouro.', character };
  }
  if (goldDelta < 0 && character.gold + goldDelta < 0) {
    return {
      ok: false,
      code: 'INSUFFICIENT_GOLD',
      reason: `Operação rejeitada: "${character.name}" possui ${character.gold} PO, insuficiente para gastar ${Math.abs(goldDelta)} PO.`,
      before: { gold: character.gold },
      after: { gold: character.gold },
    };
  }
  const nextGold = character.gold + goldDelta;
  return {
    ok: true,
    reason: `Ouro ${goldDelta > 0 ? '+' : ''}${goldDelta} PO (${character.gold} -> ${nextGold} PO).`,
    character: { ...character, gold: nextGold },
    before: { gold: character.gold },
    after: { gold: nextGold },
  };
}

export interface TurnActionSlot {
  label: string;
  slot: 'main' | 'bonus' | 'move';
}

/**
 * Valida economia de ações de um turno D20 Simplificado:
 * máximo 1 ação principal, 1 ação bônus e 1 movimento por turno (F-07).
 */
export function validateTurnActionEconomy(requested: TurnActionSlot[]): {
  ok: boolean;
  allowed: TurnActionSlot[];
  rejected: TurnActionSlot[];
  reason?: string;
} {
  const used = { main: false, bonus: false, move: false };
  const allowed: TurnActionSlot[] = [];
  const rejected: TurnActionSlot[] = [];

  for (const act of requested) {
    if (!used[act.slot]) {
      used[act.slot] = true;
      allowed.push(act);
    } else {
      rejected.push(act);
    }
  }

  if (rejected.length > 0) {
    return {
      ok: false,
      allowed,
      rejected,
      reason: `Economia de ações excedida neste turno (${rejected.map((r) => `${r.label} [${r.slot}]`).join(', ')}). Limite: 1 ação principal, 1 bônus e 1 movimento.`,
    };
  }
  return { ok: true, allowed, rejected };
}

/**
 * O nome oficial da condição, ou uma condição própria da história ("Envenenado", "Perna quebrada").
 * Uma frase contando o que o personagem fez não é condição e não entra na ficha.
 */
export function readCondition(value: string): string | undefined {
  const name = value.trim().replace(/[.!]+$/, '');
  const plain = normalizeText(name);
  const root = (v: string) => v.replace(/[oa]$/, '');
  const official = Object.keys(CONDITION_RULES).find((c) => root(normalizeText(c)) === root(plain));
  if (official) return official;
  const words = plain.split(' ').filter(Boolean);
  const isSentence = words.length > 2 || name.length > 28 || /[,;:"“(]/.test(name);
  const isAction = /(?:[oe]u|iu|ndo|ing)$/.test(words[0] ?? '');
  const isNothing = /^(?:nenhum|nada|sem|normal|ok|none|null|saudavel|ileso|bem)/.test(plain);
  // PV, PO, PE: sigla da ficha, não estado de alguém.
  return plain.length < 3 || isSentence || isAction || isNothing ? undefined : name[0].toUpperCase() + name.slice(1);
}
