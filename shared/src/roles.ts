import type { Ability, Character, InventoryItem, StoryRole, StoryRoles } from './types.js';
import { ARCHETYPES, LEVEL_ABILITIES, type ArchetypeTemplate } from './rules-data.js';
import { abilityEffect, abilityReach } from './tactics.js';

/**
 * Uma classe tem duas partes: a regra (números, alcance, custo), que é sempre a do arquétipo,
 * e a roupa (nomes), que pertence à história. Nada no jogo pode decidir regra pelo nome da roupa.
 */

const role = (name: string, tagline: string, abilities: string[], items: string[]): StoryRole => ({ name, tagline, abilities, items });

/** Servem em qualquer época e mundo. Usadas quando a história não tem as próprias e a IA não respondeu. */
export const PLAIN_ROLES: StoryRoles = {
  vanguard: role('Linha de Frente', 'Aguenta o pior e fica entre o perigo e os outros.',
    ['Golpe Pesado', 'Posição Firme', 'Grito de Intimidação', 'Investida', 'Cobrir Aliado', 'Avançar', 'Golpe com Tudo', 'Cabeça Fria', 'Encarada'],
    ['Bastão Reforçado', 'Proteção Pesada', 'Curativo Rápido']),
  infiltrator: role('Mão Leve', 'Entra sem ser visto e acerta onde dói.',
    ['Golpe Surpresa', 'Passo Silencioso', 'Achar o Ponto Fraco', 'Distração', 'Golpe Preciso', 'Esconder nas Sombras', 'Esquiva Rápida', 'Sequência de Golpes', 'Ameaça ao Pé do Ouvido'],
    ['Par de Facas', 'Roupa Discreta', 'Ferramentas de Abertura']),
  mystic: role('Mente Aguçada', 'Percebe o que os outros não veem e usa isso a seu favor.',
    ['Ataque Calculado', 'Antecipar o Golpe', 'Pressentimento', 'Ataque à Distância', 'Atalho', 'Marcar o Alvo', 'Confundir a Visão', 'Ataque Devastador', 'Palavras que Gelam'],
    ['Bengala', 'Casaco Leve', 'Caderno de Anotações']),
  guardian: role('Socorrista', 'Mantém o grupo de pé e a cabeça de todos no lugar.',
    ['Primeiros Cuidados', 'Proteger o Grupo', 'Luz nos Olhos', 'Orientar os Cuidados', 'Clarão', 'Encorajar', 'Bronca', 'Ler a Pessoa', 'Último Recurso'],
    ['Lanterna Pesada', 'Casaco Reforçado', 'Kit de Primeiros Socorros']),
};

/** Reserva para quando não há nomes próprios: os do livro de regras já são de fantasia. */
export const defaultRoles = (theme: string): StoryRoles | undefined => (/fantasia/i.test(theme) ? undefined : PLAIN_ROLES);

const meters = (squares: number) => `${String(squares * 1.5).replace('.', ',')} m`;

/** O que a habilidade faz, dito só pela regra: serve para qualquer nome que ela receba. */
export function abilityRule(a: Ability): string {
  const effect = abilityEffect(a);
  if (!effect) {
    const reach = abilityReach(a);
    return `Causa ${a.damageDice} de dano ${reach > 1 ? `a até ${meters(reach)}` : 'com a arma que estiver na mão'}.`;
  }
  const lasts = 'rounds' in effect ? (effect.rounds === '1' ? ' até a sua próxima vez' : ` por ${effect.rounds} rodadas`) : '';
  const text = {
    heal: () => `Recupera a vida de alguém ${effect.reach > 1 ? `a até ${meters(effect.reach)}` : 'ao seu lado'}.`,
    guard: () => `${effect.reach ? 'Você ou um aliado ganha' : 'Você ganha'} ${effect.note}${lasts}.`,
    fear: () => `Inimigos a até ${meters(effect.reach)} ficam Abalados${lasts}.`,
    expose: () => `${effect.note} ${effect.reach > 1 ? `a até ${meters(effect.reach)}` : 'ao seu lado'},${lasts}.`,
    step: () => 'Anda de novo no mesmo turno.',
  }[effect.kind]();
  return 'quick' in effect && effect.quick ? `${text} Não gasta a ação.` : text;
}

export function itemRule(i: InventoryItem): string {
  if (i.type === 'weapon') return `Causa ${i.damageDice} de dano, com alcance de ${i.range}.`;
  return i.type === 'armor' ? `+${i.defenseBonus} Reflexos.` : i.description;
}

const levelAbilities = (a: ArchetypeTemplate): Ability[] => LEVEL_ABILITIES[ARCHETYPES.find((b) => b.id === a.id)!.name];

const rename = (abilities: Ability[], names: string[]): Ability[] => abilities.map((a, i) => ({ ...a, name: names[i], description: abilityRule(a) }));

/** Os arquétipos como aparecem nesta história. */
export function archetypesFor(roles?: StoryRoles): ArchetypeTemplate[] {
  return ARCHETYPES.map((a) => {
    const r = roles?.[a.id];
    if (!r) return a;
    return {
      ...a,
      name: r.name,
      tagline: r.tagline,
      abilities: rename(a.abilities, r.abilities),
      startingInventory: a.startingInventory.map((item, i) => ({ ...item, name: r.items[i], description: itemRule(item) })),
    };
  });
}

/** Todas as habilidades do livro, com os nomes desta história, por arquétipo. */
function catalogFor(roles?: StoryRoles): Array<{ id: string; name: string; start: Ability[]; level: Ability[] }> {
  return archetypesFor(roles).map((a) => {
    const names = roles?.[a.id]?.abilities.slice(a.abilities.length);
    return { id: a.id, name: a.name, start: a.abilities, level: names ? rename(levelAbilities(a), names) : levelAbilities(a) };
  });
}

/** Até três opções, do próprio arquétipo primeiro. Quem já aprendeu todas passa a escolher das outras. */
export function abilityOffers(c: { archetype: string; abilities: Ability[] }, roles?: StoryRoles): Ability[] {
  const known = new Set(c.abilities.flatMap((a) => [a.id, a.name]));
  const all = catalogFor(roles);
  // Ficha feita antes de a mesa ter nomes próprios guarda o nome do livro.
  const mine = all.find((a) => a.name === c.archetype)?.id ?? ARCHETYPES.find((a) => a.name === c.archetype)?.id;
  const offers = [...all.filter((a) => a.id === mine), ...all.filter((a) => a.id !== mine)].flatMap((a) => a.level);
  return offers.filter((a) => !known.has(a.id) && !known.has(a.name)).slice(0, 3);
}

/** Troca a roupa de uma ficha quando a mesa muda de história. O que foi ganho jogando fica como está. */
export function redress(c: Character, from?: StoryRoles, to?: StoryRoles): Character {
  const old = archetypesFor(from).find((a) => a.name === c.archetype) ?? ARCHETYPES.find((a) => a.name === c.archetype);
  const now = archetypesFor(to);
  const abilities = new Map(catalogFor(to).flatMap((a) => [...a.start, ...a.level]).map((a) => [a.id, a]));
  const items = new Map(now.flatMap((a) => a.startingInventory).map((i) => [i.id, i]));
  return {
    ...c,
    archetype: now.find((a) => a.id === old?.id)?.name ?? c.archetype,
    abilities: c.abilities.map((a) => ({ ...a, ...pickText(abilities.get(a.id)) })),
    inventory: c.inventory.map((i) => ({ ...i, ...pickText(items.get(i.id)) })),
  };
}

const pickText = (x?: { name: string; description: string }) => (x ? { name: x.name, description: x.description } : {});

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/** Aceita o que veio da IA ou de um arquivo. Nome que falta ou se repete vira o de reserva; sem as quatro classes, nada serve. */
export function readRoles(raw: unknown): StoryRoles | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '').slice(0, max).trim();
  // Nome comprido demais é explicação: cortado no meio, apareceria quebrado na ficha.
  const title = (v: unknown) => { const s = text(v, 200); return s.length <= 40 ? s : ''; };
  const used = new Set<string>();
  const roles: StoryRoles = {};
  for (const a of ARCHETYPES) {
    const given = (raw as Record<string, Partial<StoryRole> | undefined>)[a.id];
    const spare = PLAIN_ROLES[a.id];
    const name = title(given?.name);
    if (!given || !name || used.has(plain(name))) return undefined;
    used.add(plain(name));
    const names = (values: unknown, backup: string[]) =>
      backup.map((b, i) => {
        const asked = title(Array.isArray(values) ? values[i] : '');
        const chosen = asked && !used.has(plain(asked)) ? asked : b;
        used.add(plain(chosen));
        return chosen;
      });
    roles[a.id] = { name, tagline: text(given.tagline, 120) || spare.tagline, abilities: names(given.abilities, spare.abilities), items: names(given.items, spare.items) };
  }
  return roles;
}

/** As peças de cada classe, na ordem em que os nomes são guardados. */
export const roleParts = () =>
  ARCHETYPES.map((a) => ({ id: a.id, abilities: [...a.abilities, ...levelAbilities(a)], items: a.startingInventory }));
