import type { Ability, Character, InventoryItem, ItemUse, Scenery, TacticalTileType } from './types.js';
import { ARCHETYPES, EQUIPMENT_CATALOG, LEVEL_ABILITIES } from './rules-data.js';

/** Regras de movimento e alcance usadas pelo servidor, que decide, e pela tela, que mostra antes de tocar. */
const METERS_PER_SQUARE = 1.5;

interface GridToken {
  id: string;
  x: number;
  y: number;
  hpCurrent?: number;
  status?: string;
}
export interface Grid {
  width: number;
  height: number;
  tiles: TacticalTileType[][];
  tokens: GridToken[];
}
interface Cell {
  x: number;
  y: number;
}

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const keyOf = (c: Cell) => `${c.x},${c.y}`;
const standing = (t: GridToken) => (t.status ? t.status !== 'down' : (t.hpCurrent ?? 1) > 0);
const solid = (tile?: TacticalTileType) => !tile || tile === 'wall' || tile === 'pillar';
export const squaresBetween = (a: Cell, b: Cell) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** "1,5m / 9m" vira 6 casas: vale o maior alcance da arma. */
export function squaresFromRange(range?: string): number | undefined {
  const meters = (range?.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => Number(n.replace(',', '.')));
  return meters.length ? Math.max(1, Math.round(Math.max(...meters) / METERS_PER_SQUARE)) : undefined;
}

export function weaponReach(weapon?: Pick<InventoryItem, 'name' | 'range'>): number {
  if (!weapon) return 1;
  const own = squaresFromRange(weapon.range);
  if (own) return own;
  const name = plain(weapon.name);
  const listed = Object.entries(EQUIPMENT_CATALOG).find(([n]) => plain(n) === name)?.[1];
  const known = squaresFromRange(listed?.range);
  if (known) return known;
  if (/\b(arco|besta|pistola|revolver|rifle|fuzil|escopeta|espingarda|metralhadora|arma de raio|blaster|laser|estilingue|funda|lanca (granada|missil|chamas))\b/.test(name)) return 20;
  if (/\b(adaga|lanca|dardo|azagaia|machadinha|bumerangue)s?\b/.test(name)) return 6;
  return 1;
}

/** Casas por turno (mundo/regras 02 e 07): 9 m, ou menos com armadura pesada; anões andam 6 m. */
export function characterSpeed(c: Pick<Character, 'race' | 'inventory'>): number {
  const armor = c.inventory.filter((i) => i.type === 'armor' && i.equipped);
  // O nome só decide em armaduras que não dizem a própria velocidade.
  const worn = armor.filter((i) => !i.speed).map((i) => plain(i.name));
  const slowest = Math.min(6, ...armor.map((i) => i.speed ?? 6));
  if (worn.some((n) => /armadura de (talas|batalha)|escudo de corpo/.test(n))) return 3;
  if (worn.some((n) => /armadura de (aneis|aco)/.test(n)) || slowest <= 4 || /\ban(a|ao|oes)\b/.test(plain(c.race))) return 4;
  return 6;
}
export const ENEMY_SPEED = 6;

export type AbilityEffect =
  | { kind: 'heal'; reach: number; note: string }
  | { kind: 'guard'; reach: number; fortitude: number; reflexos: number; vontade: number; rounds: string; quick?: boolean; note: string }
  | { kind: 'fear'; reach: number; rounds: string; note: string }
  | { kind: 'expose'; reach: number; penalty: number; rounds: string; quick: true; note: string }
  | { kind: 'step'; reach: number; quick: true; note: string };

/** O que cada habilidade sem dano faz na ficha. `quick` não gasta a ação do turno. */
const EFFECTS: Record<string, AbilityEffect> = {
  'Muralha de Aço': { kind: 'guard', reach: 0, fortitude: 3, reflexos: 3, vontade: 0, rounds: '1', note: '+3 Reflexos e Fortitude' },
  'Grito de Guerra': { kind: 'fear', reach: 6, rounds: '1d4', note: 'Abala inimigos' },
  'Passo Fantasma': { kind: 'step', reach: 0, quick: true, note: 'Anda de novo' },
  'Olho Clínico': { kind: 'expose', reach: 12, penalty: 2, rounds: '2', quick: true, note: 'Alvo com defesa -2' },
  'Escudo Mágico': { kind: 'guard', reach: 0, fortitude: 0, reflexos: 4, vontade: 0, rounds: '1d6', note: '+4 Reflexos' },
  'Premonição & Telepatia': { kind: 'guard', reach: 0, fortitude: 0, reflexos: 2, vontade: 2, rounds: '1', quick: true, note: '+2 Reflexos e Vontade' },
  'Curar Ferimentos Leves': { kind: 'heal', reach: 1, note: 'Recupera vida' },
  'Passo Firme': { kind: 'step', reach: 0, quick: true, note: 'Anda de novo' },
  'Escudo do Grupo': { kind: 'guard', reach: 6, fortitude: 0, reflexos: 3, vontade: 0, rounds: '1d4', note: '+3 Reflexos' },
  'Vontade de Ferro': { kind: 'guard', reach: 0, fortitude: 2, reflexos: 0, vontade: 5, rounds: '1d6', quick: true, note: '+5 Vontade e +2 Fortitude' },
  'Olhar de Ferro': { kind: 'fear', reach: 3, rounds: '2', note: 'Abala inimigos' },
  Finta: { kind: 'expose', reach: 1, penalty: 4, rounds: '2', quick: true, note: 'Alvo com defesa -4' },
  'Cortina de Fumaça': { kind: 'guard', reach: 6, fortitude: 0, reflexos: 3, vontade: 0, rounds: '1d4', note: '+3 Reflexos' },
  'Esquiva Felina': { kind: 'guard', reach: 0, fortitude: 0, reflexos: 4, vontade: 0, rounds: '1', quick: true, note: '+4 Reflexos' },
  'Ameaça Sussurrada': { kind: 'fear', reach: 3, rounds: '1d4', note: 'Abala inimigos' },
  'Passo Dimensional': { kind: 'step', reach: 0, quick: true, note: 'Anda de novo' },
  'Marca Arcana': { kind: 'expose', reach: 12, penalty: 3, rounds: '2', quick: true, note: 'Alvo com defesa -3' },
  'Véu de Névoa': { kind: 'guard', reach: 6, fortitude: 0, reflexos: 4, vontade: 0, rounds: '1d4', note: '+4 Reflexos' },
  'Voz do Abismo': { kind: 'fear', reach: 6, rounds: '1d4', note: 'Abala inimigos' },
  'Cura à Distância': { kind: 'heal', reach: 6, note: 'Recupera vida' },
  'Palavra de Coragem': { kind: 'guard', reach: 6, fortitude: 2, reflexos: 0, vontade: 5, rounds: '1d6', quick: true, note: '+5 Vontade e +2 Fortitude' },
  'Julgamento Severo': { kind: 'fear', reach: 6, rounds: '1d4', note: 'Abala inimigos' },
  'Olhar da Alma': { kind: 'expose', reach: 12, penalty: 3, rounds: '2', quick: true, note: 'Alvo com defesa -3' },
  'Áurea de Defesa': { kind: 'guard', reach: 6, fortitude: 5, reflexos: 5, vontade: 5, rounds: '1d6', note: '+5 em toda defesa' },
};
/** Cada história dá outro nome à mesma habilidade: quem diz o que ela faz é o id. */
const BOOK_NAME = new Map([...ARCHETYPES.flatMap((a) => a.abilities), ...Object.values(LEVEL_ABILITIES).flat()].map((a) => [a.id, a.name]));
export const abilityEffect = (a: Pick<Ability, 'name'> & { id?: string }): AbilityEffect | undefined => EFFECTS[BOOK_NAME.get(a.id ?? '') ?? a.name];

/** Magia de dano alcança 9 m; golpe físico usa o alcance da arma empunhada. */
export function abilityReach(ability: Ability, weapon?: Pick<InventoryItem, 'name' | 'range'>): number {
  const effect = abilityEffect(ability);
  if (effect) return effect.reach;
  return ability.attribute && ['INT', 'SAB', 'CAR'].includes(ability.attribute) ? 6 : weaponReach(weapon);
}

/** O que acontece ao usar o item. O nome só decide em itens guardados antes de existir este campo. */
export const itemUse = (i: Pick<InventoryItem, 'name' | 'type' | 'use'>): ItemUse | undefined =>
  i.use ?? (i.type === 'consumable' && /\b(cura|curativa|vida|vitalidade)\b/.test(plain(i.name)) ? { what: 'hp', change: 'gain', intensity: 'minor' } : undefined);

/** Custo para chegar a cada casa livre. Água e perigo custam o dobro. */
export function reachable(map: Grid, from: Cell & { id?: string }, budget: number, ignoreTokens = false): Map<string, number> {
  const taken = new Set(ignoreTokens ? [] : map.tokens.filter((t) => t.id !== from.id && standing(t)).map(keyOf));
  const cost = new Map([[keyOf(from), 0]]);
  const queue: Array<Cell & { cost: number }> = [{ x: from.x, y: from.y, cost: 0 }];
  while (queue.length) {
    queue.sort((a, b) => a.cost - b.cost);
    const at = queue.shift()!;
    if (at.cost > cost.get(keyOf(at))!) continue;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const next = { x: at.x + dx, y: at.y + dy };
        const tile = map.tiles[next.y]?.[next.x];
        if (solid(tile) || taken.has(keyOf(next))) continue;
        const total = at.cost + (tile === 'water' || tile === 'hazard' ? 2 : 1);
        if (total > budget || total >= (cost.get(keyOf(next)) ?? Infinity)) continue;
        cost.set(keyOf(next), total);
        queue.push({ ...next, cost: total });
      }
    }
  }
  return cost;
}

/** Parede ou obstáculo no caminho bloqueia tiro e magia. Casas vizinhas sempre se alcançam. */
export function canReach(map: Grid, a: Cell, b: Cell, reach: number): boolean {
  const steps = squaresBetween(a, b);
  if (steps > reach) return false;
  for (let i = 1; i < steps; i++) {
    const x = Math.round(a.x + ((b.x - a.x) * i) / steps);
    const y = Math.round(a.y + ((b.y - a.y) * i) / steps);
    if (solid(map.tiles[y]?.[x])) return false;
  }
  return true;
}

export interface Approach extends Cell {
  /** ready: já alcança. move: alcança andando. far: nem andando tudo. */
  status: 'ready' | 'move' | 'far';
  cost: number;
}

/** A parada mais curta de onde se alcança o alvo; longe demais, a casa que mais encurta o caminho. */
export function planApproach(map: Grid, moverId: string, targetId: string, reach: number, budget: number): Approach | undefined {
  const mover = map.tokens.find((t) => t.id === moverId);
  const target = map.tokens.find((t) => t.id === targetId);
  if (!mover || !target) return undefined;
  const stay = { x: mover.x, y: mover.y, cost: 0 };
  if (moverId === targetId || canReach(map, mover, target, reach)) return { status: 'ready', ...stay };
  const stops = [...reachable(map, mover, budget)]
    .map(([k, cost]) => ({ x: Number(k.split(',')[0]), y: Number(k.split(',')[1]), cost }))
    .filter((c) => map.tiles[c.y][c.x] !== 'hazard')
    .sort((a, b) => a.cost - b.cost);
  const inReach = stops.find((c) => canReach(map, c, target, reach));
  if (inReach) return { status: 'move', ...inReach };
  const path = reachable(map, target, Infinity, true);
  const left = (c: Cell) => path.get(keyOf(c)) ?? Infinity;
  const best = stops.reduce((a, b) => (left(b) < left(a) ? b : a), stay);
  return { status: 'far', ...best };
}

/** Como cada peça do cenário se chama. */
export const SCENERY: Record<Scenery, { label: string; names: Partial<Record<TacticalTileType, string>> }> = {
  masmorra: { label: 'Masmorra', names: { wall: 'parede', pillar: 'pilar', floor: 'laje', water: 'água', hazard: 'fogo' } },
  floresta: { label: 'Floresta', names: { wall: 'mata fechada', pillar: 'árvore', floor: 'relva', water: 'riacho', hazard: 'espinheiro' } },
  taverna: { label: 'Taverna', names: { wall: 'parede', pillar: 'mesa', floor: 'assoalho', hazard: 'lareira' } },
  caverna: { label: 'Caverna', names: { wall: 'rocha', pillar: 'estalagmite', floor: 'pedra', water: 'poça funda', hazard: 'fenda quente' } },
  rua: { label: 'Rua', names: { wall: 'casa', pillar: 'carroça', floor: 'calçamento', water: 'vala', hazard: 'fogueira' } },
  navio: { label: 'Navio', names: { wall: 'amurada', pillar: 'mastro', floor: 'convés', water: 'convés alagado', hazard: 'fogo' } },
  instalacao: { label: 'Instalação', names: { wall: 'anteparo', pillar: 'console', floor: 'piso metálico', water: 'vazamento', hazard: 'cabo exposto' } },
};
