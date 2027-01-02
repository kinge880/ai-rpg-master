import crypto from 'node:crypto';
import { ATTRIBUTE_KEYS, EQUIPMENT_CATALOG, type Ability, type Character, type CombatStance, type Effect, type Intensity, type InventoryItem, type ItemUse, type Stat } from '@rpg/shared';
import { rollDiceExpression } from './dice.js';
import { applyHpChange, applyPeChange, applyXpChange, resolveHazardDamage, syncCharacterDefenses } from './rules.js';
import { consumeInventoryItem, findByName, isMoney, normalizeText, readCondition, transferCharacterGold } from './transactions.js';

/**
 * Motor de consequências. As causas são infinitas (queda, feitiço, suborno, incêndio, mordida, aposta), mas o que
 * uma ficha pode ganhar ou perder é uma lista curta. Por isso a causa é texto livre e nunca é examinada:
 * toda mudança de ficha do jogo, venha de onde vier, é descrita com estes efeitos e passa por applyEffects.
 */
export interface EffectsResult {
  ok: boolean;
  /** Por que nada mudou. Um efeito impossível cancela todos os outros. */
  reason?: string;
  sheets: Character[];
  /** O que mudou em cada ficha, pelo id. */
  changes: Map<string, string[]>;
  /** Conta do dano sorteado, para o registro. */
  rolls: string[];
  /** Os efeitos com os valores que o servidor decidiu. */
  settled: Effect[];
  /** Pedidos que não são mudança de ficha e ficaram de fora. */
  skipped: string[];
}

/** O que uma coisa pode ser para a mesa. Só as duas primeiras cabem na mochila ou no corpo de alguém: estar atento não muda ficha nenhuma. */
export const NATURES = ['coisa_que_se_guarda', 'estado_que_atrapalha', 'humor_ou_atencao', 'numero_da_ficha', 'marca_ou_parte_de_algo', 'o_que_viu_ou_sabe', 'cenario_ou_ideia'] as const;
const NEEDS: Partial<Record<Stat, string>> = { item: NATURES[0], condition: NATURES[1] };
/** Não estão em ficha nenhuma: quem só viu, ouviu ou achou algo não ganha nem perde vida por isso. */
const OUTSIDE = new Set<string>(['humor_ou_atencao', 'marca_ou_parte_de_algo', 'o_que_viu_ou_sabe', 'cenario_ou_ideia']);
/** Quem descreveu a mudança disse que ela não é do tipo que a ficha guarda ali. Sem essa resposta, vale o pedido. */
export const isMisfiled = (what: Stat, nature: unknown): boolean => typeof nature === 'string' && nature !== '' && (NEEDS[what] ? nature !== NEEDS[what] : OUTSIDE.has(nature));

export const INTENSITIES: Intensity[] = ['minor', 'moderate', 'severe', 'deadly'];
const HEAL_DICE: Record<Intensity, string> = { minor: '1d8+2', moderate: '2d8+2', severe: '3d8+3', deadly: '3d8+3' };
const ENERGY: Record<Intensity, number> = { minor: 1, moderate: 2, severe: 4, deadly: 6 };
/** Dano de uma arma que não consta no catálogo de regras. */
export const UNKNOWN_WEAPON_DAMAGE = '1d6';
/** O que vale uma arma, armadura ou habilidade que só existe nesta história, pelo peso que o Mestre deu. */
const WEAPON_POWER: Record<Intensity, string> = { minor: '1d4', moderate: '1d8', severe: '1d10', deadly: '2d8' };
const ABILITY_POWER: Record<Intensity, string> = { minor: '1d8', moderate: '2d6', severe: '3d6', deadly: '4d6' };
const ARMOR_POWER: Record<Intensity, number> = { minor: 2, moderate: 4, severe: 6, deadly: 8 };
const ITEM_TYPES: InventoryItem['type'][] = ['weapon', 'armor', 'consumable', 'quest', 'misc'];

/** Acrescenta o item à ficha com as estatísticas oficiais; a primeira arma ou armadura já fica equipada. */
export function withItem(char: Character, item: Partial<InventoryItem> & { name: string }, power?: Intensity): Character {
  const quantity = item.quantity ?? 1;
  const key = normalizeText(item.name);
  if (char.inventory.some((i) => normalizeText(i.name) === key)) {
    return { ...char, inventory: char.inventory.map((i) => (normalizeText(i.name) === key ? { ...i, quantity: i.quantity + quantity } : i)) };
  }
  const stats = Object.entries(EQUIPMENT_CATALOG).find(([name]) => normalizeText(name) === key)?.[1];
  const type = stats?.type ?? ITEM_TYPES.find((t) => t === item.type) ?? 'misc';
  const wearable = type === 'weapon' || type === 'armor';
  const added: InventoryItem = {
    ...(type === 'weapon' ? { damageDice: power ? WEAPON_POWER[power] : UNKNOWN_WEAPON_DAMAGE } : {}),
    ...(type === 'armor' && power ? { defenseBonus: ARMOR_POWER[power] } : {}),
    // Um item que troca de mãos mantém o que tem de próprio.
    ...item,
    ...stats,
    id: crypto.randomUUID(),
    name: item.name.trim(),
    type,
    quantity,
    description: item.description ?? 'Item obtido na aventura.',
    equipped: undefined,
    ...(wearable ? { equipped: !char.inventory.some((i) => i.type === type && i.equipped) } : {}),
  };
  return { ...char, inventory: [...char.inventory, added] };
}

/** Quanto dói, para qualquer alvo: ficha ou inimigo no mapa. */
export function rollHarm(e: Effect): { amount: number; prone: boolean; detail?: string } {
  const reduction = Math.max(0, e.reduction ?? 0);
  if (e.amount !== undefined) return { amount: Math.max(0, (e.resisted ? Math.floor(e.amount / 2) : e.amount) - reduction), prone: false };
  const calc = resolveHazardDamage({
    hazardType: e.fallMeters === undefined ? 'other' : 'fall',
    heightMeters: e.fallMeters,
    severity: e.intensity,
    savingThrowPassed: e.resisted,
    damageReduction: reduction,
    avoidProne: e.avoidProne,
  });
  const dice = calc.rolls.length ? ` [${calc.rolls.join(' + ')}]` : '';
  return {
    amount: calc.totalDamage,
    prone: calc.appliesProne,
    detail: `${calc.diceExpression}${dice}${calc.savedHalved ? ' (metade por resistência)' : ''}${reduction ? ` (-${reduction} RD)` : ''} = ${calc.totalDamage} de dano`,
  };
}

interface Step {
  sheet: Character;
  text?: string;
  detail?: string;
  /** O que saiu desta ficha e pode entrar em outra. */
  moved?: Partial<Effect>;
  skipped?: string;
  amount?: number;
  name?: string;
}
type Handler = (sheet: Character, e: Effect) => Step | string;

const sign = (n: number) => `${n > 0 ? '+' : ''}${n}`;
const addCondition = (sheet: Character, name: string, intensity?: Intensity): Character => ({
  ...sheet,
  conditions: [...sheet.conditions, name],
  ...(intensity ? { conditionLevels: { ...sheet.conditionLevels, [name]: intensity } } : {}),
});

/** Um tratador para cada coisa que a ficha guarda. Situação nova não pede tratador novo. */
const HANDLERS: Record<Stat, Handler> = {
  hp(sheet, e) {
    if (e.change === 'gain') {
      const amount = e.amount ?? rollDiceExpression(HEAL_DICE[e.intensity ?? 'minor']).total;
      if (amount === 0) return { sheet };
      const next = applyHpChange(sheet, amount);
      return { sheet: next, amount, text: `HP +${amount} (${next.hpCurrent}/${next.hpMax})` };
    }
    const harm = rollHarm(e);
    if (harm.amount === 0 && !harm.prone) return { sheet, detail: harm.detail };
    let next = harm.amount ? applyHpChange(sheet, -harm.amount, !e.bloodless) : sheet;
    const falls = harm.prone && !next.conditions.includes('Caído');
    if (falls) next = addCondition(next, 'Caído');
    return { sheet: next, amount: harm.amount, detail: harm.detail, text: `HP -${harm.amount} (${next.hpCurrent}/${next.hpMax})${falls ? ', +Condição: Caído' : ''}` };
  },
  pe(sheet, e) {
    const amount = e.amount ?? ENERGY[e.intensity ?? 'minor'];
    const delta = e.change === 'gain' ? amount : -amount;
    if (delta === 0) return { sheet };
    if (sheet.peCurrent + delta < 0) return `"${sheet.name}" possui ${sheet.peCurrent} PE, insuficiente para gastar ${amount} PE.`;
    const next = applyPeChange(sheet, delta);
    return { sheet: next, amount, text: `PE ${sign(delta)} (${next.peCurrent}/${next.peMax})` };
  },
  xp(sheet, e) {
    if (e.change === 'lose' || !e.amount) return { sheet };
    const res = applyXpChange(sheet, e.amount);
    return { sheet: res.character, amount: e.amount, text: `+${e.amount} XP${res.leveledUp ? ` (SUBIU PARA NÍVEL ${res.character.level}!)` : ''}` };
  },
  gold(sheet, e) {
    if (e.amount === undefined) return `diga quantas PO ${sheet.name} ${e.change === 'gain' ? 'recebe' : 'gasta'}.`;
    if (e.amount === 0) return { sheet };
    const delta = e.change === 'gain' ? e.amount : -e.amount;
    const tx = transferCharacterGold(sheet, delta);
    if (!tx.ok || !tx.character) return tx.reason;
    return { sheet: tx.character, amount: e.amount, moved: { what: 'gold', amount: e.amount }, text: `Ouro ${sign(delta)} (${tx.character.gold} PO)` };
  },
  item(sheet, e) {
    const quantity = e.amount ?? 1;
    const name = e.name?.trim();
    if (!name || !Number.isInteger(quantity) || quantity <= 0) return 'item sem nome ou com quantidade inválida.';
    const count = quantity > 1 ? ` (x${quantity})` : '';
    if (e.change === 'gain') return { sheet: withItem(sheet, { ...e.item, name, quantity }, e.intensity), name, amount: quantity, text: `+Item: ${name}${count}` };
    const tx = consumeInventoryItem(sheet, name, quantity);
    if (!tx.ok || !tx.character) return tx.reason;
    const real = tx.consumedItem?.name ?? name;
    const left = tx.character.inventory.find((i) => i.name === real)?.quantity ?? 0;
    return { sheet: tx.character, name: real, amount: quantity, moved: { what: 'item', name: real, amount: quantity, item: tx.consumedItem }, text: `-Item: ${real}${count}${left ? ` (resta ${left})` : ''}` };
  },
  condition(sheet, e) {
    const name = readCondition(e.name ?? '') ?? (e.change === 'lose' ? e.name?.trim() : undefined);
    if (!name) return { sheet, skipped: `"${e.name ?? ''}" não é uma condição` };
    const has = sheet.conditions.includes(name);
    if (e.change === 'gain') {
      if (has) return { sheet, name };
      if (name === 'Morto') {
        // Morte declarada leva o PV ao limite: a ficha nunca mostra um morto com vida.
        const next = applyHpChange(sheet, -(sheet.hpMax + Math.abs(sheet.deathThreshold ?? 0) + Math.abs(sheet.hpCurrent)));
        return { sheet: next, name, text: `HP ${next.hpCurrent}/${next.hpMax}` };
      }
      return { sheet: addCondition(sheet, name, e.intensity), name, text: `+Condição: ${name}` };
    }
    if (!has) return { sheet, name };
    if (sheet.hpCurrent <= 0 && (name === 'Morto' || name === 'Inconsciente')) {
      return `${sheet.name} está com ${sheet.hpCurrent} PV; recupere PV antes de remover "${name}".`;
    }
    const { [name]: _gone, ...conditionLevels } = sheet.conditionLevels ?? {};
    return { sheet: { ...sheet, conditionLevels, conditions: sheet.conditions.filter((c) => c !== name) }, name, text: `-Condição: ${name}` };
  },
  ability(sheet, e) {
    const name = e.name?.trim();
    if (!name) return 'diga o nome da habilidade.';
    const known = findByName(sheet.abilities, name);
    if (e.change === 'lose') {
      if (known.status !== 'found') return `"${sheet.name}" não conhece "${name}".`;
      const gone = known.entry;
      return { sheet: { ...sheet, abilities: sheet.abilities.filter((a) => a !== gone) }, name: gone.name, text: `-Habilidade: ${gone.name}` };
    }
    if (known.status === 'found') return { sheet, name: known.entry.name };
    const power = e.intensity ?? 'minor';
    const learned: Ability = {
      id: crypto.randomUUID(),
      name,
      custom: true,
      costPE: e.ability?.costPE ?? ENERGY[power],
      description: e.ability?.description ?? 'Aprendida na aventura.',
      ...(e.ability?.attribute ? { attribute: e.ability.attribute } : {}),
      ...(e.ability?.damageDice ? { damageDice: ABILITY_POWER[power] } : {}),
    };
    return { sheet: { ...sheet, abilities: [...sheet.abilities, learned] }, name, text: `+Habilidade: ${name}` };
  },
  equipped(sheet, e) {
    const found = findByName(sheet.inventory, e.name ?? '');
    if (found.status !== 'found' || (found.entry.type !== 'weapon' && found.entry.type !== 'armor')) {
      return `"${sheet.name}" não possui arma ou armadura "${e.name}".`;
    }
    const target = found.entry;
    if (Boolean(target.equipped) === (e.change === 'gain')) return { sheet, name: target.name };
    const inventory = sheet.inventory.map((i) =>
      i.id === target.id ? { ...i, equipped: e.change === 'gain' } : i.type === target.type && e.change === 'gain' ? { ...i, equipped: false } : i
    );
    return { sheet: { ...sheet, inventory }, name: target.name, text: e.change === 'gain' ? `Equipado: ${target.name}` : `Guardado: ${target.name}` };
  },
  stance: (sheet, e) => ({ sheet: { ...sheet, stance: e.name as CombatStance }, text: `Postura: ${e.name}` }),
};

/** Aplica todos os efeitos ou nenhum. Não grava nada: devolve as fichas prontas. */
export function applyEffects(party: Character[], effects: Effect[]): EffectsResult {
  const sheets = new Map(party.map((c) => [c.id, c]));
  const changes = new Map<string, string[]>();
  const rolls: string[] = [];
  const settled: Effect[] = [];
  const skipped: string[] = [];
  const fail = (reason: string): EffectsResult => ({
    ok: false, reason: reason.startsWith('Operação rejeitada') ? reason : `Operação rejeitada: ${reason}`, sheets: party, changes: new Map(), rolls: [], settled: [], skipped,
  });
  const find = (name: string) => {
    const found = findByName([...sheets.values()], name);
    return found.status === 'found' ? found.entry : undefined;
  };
  // "Brida entrega a Teodoro" e "Teodoro recebe": é a mesma entrega contada dos dois lados.
  const queue = effects.filter((e) => e.change !== 'gain' || (e.what !== 'item' && e.what !== 'gold') || !effects.some((g) =>
    g !== e && g.change === 'lose' && g.what === e.what && g.to && find(g.to) && find(g.to)?.id === find(e.who)?.id && find(g.who)?.id !== find(e.who)?.id &&
    (e.what === 'gold' ? g.amount === e.amount : findByName([{ name: g.name ?? '' }], e.name ?? '').status === 'found' || findByName([{ name: e.name ?? '' }], g.name ?? '').status === 'found')));
  for (let i = 0; i < queue.length; i++) {
    let e = queue[i];
    // "Teodoro recebe a poção, para Teodoro": quem ganha já é o destino. Se ele "entrega" a si mesmo, quem entrega é o único que tem o item.
    if (e.to && find(e.to) && find(e.to)?.id === find(e.who)?.id) {
      const owners = e.change === 'lose' && e.what === 'item' ? [...sheets.values()].filter((c) => c.id !== find(e.who)!.id && findByName(c.inventory, e.name ?? '').status === 'found') : [];
      if (e.change === 'gain') e = { ...e, to: undefined };
      else if (owners.length === 1) e = { ...e, who: owners[0].name };
    }
    if (e.what === 'item' && e.name && isMoney(e.name)) {
      if (e.amount === undefined) {
        skipped.push('dinheiro sem quantia');
        continue;
      }
      e = { who: e.who, what: 'gold', change: e.change, amount: e.amount, to: e.to };
    }
    // Uma pessoa não é objeto: "recebeu Teodoro" é a IA trocando o item por quem o recebeu.
    if (e.what === 'item' && e.change === 'gain' && e.name && find(e.name)) {
      skipped.push(`"${e.name}" é uma pessoa`);
      continue;
    }
    const before = find(e.who);
    if (!before) return fail(`personagem "${e.who}" não encontrado ou ambíguo. Personagens da mesa: ${party.map((c) => c.name).join(', ') || 'nenhum'}.`);
    if (e.amount !== undefined && (!Number.isFinite(e.amount) || e.amount < 0)) return fail('quantidade ou valor inválido.');
    const receiver = e.to ? find(e.to) : undefined;
    if (receiver?.id === before.id) return fail('o destinatário é o próprio personagem.');
    const step = HANDLERS[e.what](before, e);
    if (typeof step === 'string') return fail(step);
    sheets.set(before.id, step.sheet);
    if (step.skipped) skipped.push(step.skipped);
    if (step.detail) rolls.push(`${before.name}: ${step.detail}`);
    if (!step.text) continue;
    changes.set(before.id, [...(changes.get(before.id) ?? []), e.label ?? step.text]);
    settled.push({ ...e, who: before.name, ...(step.amount !== undefined ? { amount: step.amount } : {}), ...(step.name ? { name: step.name } : {}) });
    if (receiver && step.moved && e.change === 'lose') queue.splice(i + 1, 0, { who: receiver.name, change: 'gain', ...step.moved } as Effect);
  }
  return { ok: true, sheets: [...sheets.values()].map((c) => (changes.has(c.id) ? syncCharacterDefenses(c) : c)), changes, rolls, settled, skipped };
}

const WORDS: Record<string, Stat> = {
  vida: 'hp', pv: 'hp', dano: 'hp', saude: 'hp', energia: 'pe', mana: 'pe', experiencia: 'xp', ouro: 'gold', dinheiro: 'gold', po: 'gold', moedas: 'gold', condicao: 'condition', objeto: 'item', habilidade: 'ability', magia: 'ability', poder: 'ability',
};
const LOSING = /^(?:lose|loss|perde|perder|perda|gasta|gastar|sofre|remove|remover|dano|-)/;

const GAINING = /^(?:gain|ganh|receb|recuper|obt|get|pega|compr|add|adicion|acrescent|\+)/;

/** O sentido da mudança. undefined: a IA disse que o objeto ou o dinheiro continua como está ("keep"), e isso não é ganhar outro. */
export function readChange(r: Record<string, unknown>): 'gain' | 'lose' | undefined {
  const said = normalizeText(String(r.change ?? ''));
  if (LOSING.test(said) || String(r.change ?? '').trim() === '-' || (r.change === undefined && Number(r.amount) < 0)) return 'lose';
  const what = WORDS[normalizeText(String(r.what ?? ''))] ?? normalizeText(String(r.what ?? ''));
  return said && (what === 'item' || what === 'gold') && !GAINING.test(said) && String(r.change).trim() !== '+' ? undefined : 'gain';
}

const RANGES: Record<string, string> = { arremesso: '1,5m / 9m', longe: '30m' };

/** O que um item da história tem de próprio: alcance da arma e o que faz quando é usado. */
function readItem(r: Record<string, unknown>): Partial<InventoryItem> {
  const use = r.use && typeof r.use === 'object' ? readEffects({ ...(r.use as object), who: '-' }).effects[0] : undefined;
  const range = RANGES[String(r.reach ?? '')];
  return {
    ...(typeof r.itemType === 'string' ? { type: r.itemType as InventoryItem['type'] } : {}),
    ...(typeof r.description === 'string' && r.description.trim() ? { description: r.description.trim() } : {}),
    ...(range ? { range } : {}),
    ...(use ? { type: 'consumable', use: { what: use.what, change: use.change, intensity: use.intensity ?? 'minor', ...(use.amount !== undefined ? { amount: use.amount } : {}), ...(use.name ? { name: use.name } : {}) } satisfies ItemUse } : {}),
  };
}

/**
 * Lê o que a IA mandou. Aceita número em texto e nome de campo em português; o que não der para entender vira recusa.
 * `tolerant`: descarta só o efeito ruim. Serve para o que talvez aconteça, como o preço de um dado; numa troca, perder um lado daria algo de graça.
 */
export function readEffects(raw: unknown, tolerant = false): { effects: Effect[]; error?: string } {
  let list = raw;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      return { effects: [], error: 'effects precisa ser uma lista de efeitos.' };
    }
  }
  const rows = (Array.isArray(list) ? list : [list]).filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object');
  if (rows.length === 0) return { effects: [], error: 'informe ao menos um efeito.' };
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const num = (v: unknown) => {
    if (v === undefined || v === null || v === '') return undefined;
    const n = typeof v === 'string' ? Number(v.replace(/^[−–]/, '-').replace(',', '.')) : Number(v);
    return Number.isFinite(n) ? n : NaN;
  };
  const effects: Effect[] = [];
  for (const r of rows) {
    const said = normalizeText(String(r.what ?? ''));
    const what = (said in HANDLERS ? said : WORDS[said]) as Stat | undefined;
    const who = str(r.who);
    const amount = num(r.amount);
    if (tolerant && (!who || !what || Number.isNaN(amount))) continue;
    if (!who || !what) return { effects: [], error: `cada efeito precisa de who e what (${Object.keys(HANDLERS).slice(0, 8).join(', ')}).` };
    if (Number.isNaN(amount)) return { effects: [], error: `"${String(r.amount)}" não é um número.` };
    // Comprar uma informação gasta o ouro, mas não põe nada na mochila.
    if (what === 'item' && (r.isObject === false || r.isObject === 'false')) continue;
    const change = readChange(r);
    if (!change) continue;
    if ((change === 'gain' || what === 'hp') && isMisfiled(what, r.nature)) continue;
    const meters = num(r.fallMeters);
    const effect: Effect = {
      who,
      what,
      change,
      // A ficha só tem números inteiros, e o sentido já está em `change`.
      ...(amount !== undefined ? { amount: Math.abs(what === 'item' ? amount : Math.round(amount)) } : {}),
      intensity: INTENSITIES.find((x) => x === r.intensity),
      name: str(r.name),
      ...(what === 'item' ? { item: readItem(r) } : {}),
      ...(what === 'ability'
        ? { ability: { description: str(r.description), ...(r.harmful === true || r.harmful === 'true' ? { damageDice: '1d8' } : {}), attribute: ATTRIBUTE_KEYS.find((k) => k === r.attribute), ...(amount !== undefined && !Number.isNaN(amount) ? { costPE: Math.abs(Math.round(amount)) } : {}) } }
        : {}),
      to: str(r.to),
      by: str(r.by),
      ...(meters !== undefined && !Number.isNaN(meters) && meters > 0 && change === 'lose' && what === 'hp' ? { fallMeters: meters } : {}),
      resisted: r.resisted === true || r.resisted === 'true',
    };
    // "Lyra ganha 5 PO de Kael" é o mesmo que "Kael perde 5 PO para Lyra".
    const from = str(r.from);
    effects.push(from && change === 'gain' && (what === 'gold' || what === 'item') ? { ...effect, who: from, to: who, change: 'lose' } : effect);
  }
  if (effects.length === 0) return { effects, error: 'luz, lugar, informação ou promessa não é item. Conte na cena: só entra na ficha o que se guarda ou o que muda a pessoa.' };
  return { effects };
}
