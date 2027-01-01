import crypto from 'node:crypto';
import type { Scenery, TacticalTileType } from '@rpg/shared';
import { SCENERY } from '@rpg/shared';
import { normalizeText } from './transactions.js';

const TILE: Record<string, TacticalTileType> = { '#': 'wall', o: 'pillar', '~': 'water', '^': 'hazard', '+': 'door', '.': 'floor' };

/** Heróis entram pela esquerda e inimigos pela direita. Cada desenho também sai espelhado de cima para baixo. */
const LAYOUTS: Record<Scenery, string[][]> = {
  masmorra: [
    ['##########', '#........#', '#...o....#', '+...o....#', '#....o...+', '#....o...#', '#........#', '##########'],
    ['##########', '#...##...#', '#........#', '+........+', '#...oo...#', '#...^^...#', '#........#', '##########'],
  ],
  floresta: [
    ['##.####.##', '#...o....#', '#.o...o...', '....~.....', '#...~..o..', '..o.~....#', '#....~...#', '###..#####'],
    ['####..####', '#..o.....#', '.....o..o#', '#...^.....', '..o.^.o..#', '#........#', '#o...o..o.', '##.#####.#'],
  ],
  taverna: [
    ['##########', '#..oo....#', '#......o.#', '+...o..o.#', '#...o....+', '#........#', '#.oo.oo..#', '####^^####'],
    ['##########', '#....o...#', '#.o..o.o.#', '+........#', '#........+', '#.o.oo.o.#', '#........#', '##^^######'],
  ],
  caverna: [
    ['##########', '##....o.##', '#...~~...#', '....~~....', '#..o.....#', '#.....o..#', '##..o...##', '##########'],
    ['##########', '#...##...#', '#........#', '...^^.o...', '#...^....#', '#.o......#', '##..~~..##', '##########'],
  ],
  rua: [
    ['####..####', '##......##', '..........', '....oo....', '..........', '...~~~~...', '##..o...##', '####..####'],
    ['###....###', '#...o....#', '....o.....', '..........', '.....^....', '.....o....', '#........#', '###....###'],
  ],
  navio: [
    ['##########', '##......##', '#...o..~.#', '#........#', '#....o...#', '#.~......#', '##......##', '##########'],
    ['##########', '##..oo..##', '#........#', '#...~~...#', '#...~~...#', '#........#', '##..oo..##', '##########'],
  ],
  instalacao: [
    ['##########', '#...o....#', '#...o.o..#', '+........+', '#..^.....#', '#..o.o...#', '#....o...#', '##########'],
    ['##########', '#........#', '#..oo.o..#', '+....~...#', '#...~....+', '#..o.oo..#', '#........#', '##########'],
  ],
};

const CLUES: Array<[Scenery, RegExp]> = [
  ['navio', /\b(navio|barco|conves|galeao|caravela|veleiro|escuna|porao do navio)\b/],
  ['taverna', /\b(taverna|estalagem|taberna|bar|saloon|hospedaria|cozinha|salao|boteco)\b/],
  ['caverna', /\b(caverna|gruta|mina|tunel|tuneis|toca|covil)\b/],
  ['floresta', /\b(floresta|bosque|mata|selva|clareira|trilha|pantano|acampamento|campo|arvores?|jardim)\b/],
  ['instalacao', /\b(laboratorio|estacao|espaconave|nave|bunker|hangar|reator|servidores|instalacao|corredor metalico|complexo)\b/],
  ['rua', /\b(rua|beco|praca|mercado|vila|aldeia|cidade|telhado|feira|patio|ponte|estrada|porto|cais|viela)\b/],
  ['masmorra', /\b(masmorra|cripta|catacumbas?|templo|ruinas?|tumba|castelo|torre|calabouco|santuario|capela)\b/],
];

/** O primeiro texto que der uma pista decide: título do mapa, depois a cena, depois o tema. */
export function pickScenery(...texts: Array<string | undefined>): Scenery {
  for (const text of texts) {
    const plain = normalizeText(text ?? '');
    if (Object.hasOwn(SCENERY, plain)) return plain as Scenery;
    const hit = CLUES.find(([, clue]) => clue.test(plain));
    if (hit) return hit[0];
  }
  return 'masmorra';
}

/** Todos os desenhos do cenário, com os espelhados. */
export function layoutsOf(scenery: Scenery): TacticalTileType[][][] {
  return LAYOUTS[scenery]
    .flatMap((rows) => [rows, [...rows].reverse()])
    .map((rows) => rows.map((row) => [...row].map((c) => TILE[c])));
}

export function drawScenery(scenery: Scenery): TacticalTileType[][] {
  const all = layoutsOf(scenery);
  return all[crypto.randomInt(all.length)];
}

/** Lugares de largada de um lado, do centro para as pontas. Grupos enormes transbordam para o resto do mapa. */
export function startingCells(tiles: TacticalTileType[][], side: 'left' | 'right'): Array<{ x: number; y: number }> {
  const width = tiles[0].length;
  const column = side === 'left' ? 2 : width - 3;
  const middle = (tiles.length - 1) / 2;
  return tiles
    .flatMap((row, y) => row.map((tile, x) => ({ x, y, tile })))
    .filter((c) => c.tile === 'floor' && c.x > 0 && c.x < width - 1)
    .map(({ x, y }) => ({ x, y, far: Math.abs(x - column) * 2 + Math.abs(y - middle) + (Math.abs(x - column) > 1 ? 100 : 0) }))
    .sort((a, b) => a.far - b.far)
    .map(({ x, y }) => ({ x, y }));
}
