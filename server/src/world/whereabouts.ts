import type { WorldMapState } from '@rpg/shared';
import type { GameDatabase } from '../db/database.js';
import { contentStems } from '../ai/lexicon.js';
import { sentences } from '../ai/secrets.js';
import { normalizeText } from '../engine/transactions.js';

/**
 * Onde cada um está. Sem isto o Mestre só tinha um nome solto de lugar e o texto das últimas cenas, e continuava
 * escrevendo quem já tinha ficado para trás. Serve para qualquer história: nenhum lugar ou pessoa é conhecido aqui.
 *
 * Um lugar é o nome exato com que entrou no registro. A IA escolhe um deles ou declara um novo. O servidor nunca
 * decide que dois nomes parecidos são o mesmo lugar: o topo e o fundo de uma escada dividem quase todas as palavras.
 */
export interface Whereabouts {
  /** Onde estão os heróis que agem. */
  place: string;
  /** Os outros lugares por onde já passaram, do mais antigo ao mais novo. */
  trail: string[];
  /** Quem do mundo está com eles. */
  here: string[];
  /** Destes, quem anda junto com o grupo. Os outros ficam quando ele sai. */
  with?: string[];
  /** Quem está em outro lugar: NPC ou herói, e onde. */
  away: Record<string, string>;
  /** Cenas seguidas em que o grupo agiu e nada se abriu. */
  still: number;
  /** Para onde iam quando um dado se abriu no caminho. */
  heading?: string;
}

/** Quem mudou de lugar na cena, e a frase que mostra isso. */
export type Move = { name: string; does: string; proof: string };
export const MOVES = ['passa_a_andar_com_o_grupo', 'chega_ate_o_grupo', 'deixa_de_andar_com_o_grupo', 'vai_embora'] as const;
export const NEW_PLACE = 'LUGAR NOVO';
/** Cenas paradas até o Mestre ser avisado, com e sem alguém para conversar. */
const STILL = { alone: 2, talking: 4 };
const MAX_PLACES = 10;

/** "Capítulo I · O Cais" é título de cena: o lugar é o Cais. */
const unlabeled = (s: string) => s.replace(/^cap[ií]tulo\s+\S+\s*·\s*(?=\S)/i, '');
export const same = (a: string, b: string) => {
  const key = (s: string) => normalizeText(unlabeled(s)).replace(/^(?:o|a|os|as) (?=\S)/, '');
  return key(a) === key(b);
};
const words = (s: string) => normalizeText(s).split(' ').filter(Boolean);
const within = (a: Set<string>, b: Set<string>) => a.size > 0 && [...a].every((w) => b.has(w));

export function readWhereabouts(db: GameDatabase, campaignId: string): Whereabouts {
  const w = readRecord(db, campaignId);
  return { ...w, place: unlabeled(w.place), trail: w.trail.map(unlabeled), away: Object.fromEntries(Object.entries(w.away).map(([who, where]) => [who, unlabeled(where)])), ...(w.heading ? { heading: unlabeled(w.heading) } : {}) };
}

function readRecord(db: GameDatabase, campaignId: string): Whereabouts {
  const saved = db.getCampaignById(campaignId)?.currentScene ?? '';
  // Mesas antigas guardaram o identificador do mapa no lugar do nome. O modelo também troca os traços dele.
  const now = db.getWorldMap(campaignId).nodes.find((n) => same(n.id.replace(/[-_]/g, ' '), saved.replace(/[-_]/g, ' ')))?.name ?? (/^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(saved) ? saved.replace(/_/g, ' ') : saved);
  const kept = db.getWhereabouts(campaignId);
  // Outro caminho, como o painel do anfitrião, pode ter mudado o lugar.
  if (kept && same(kept.place, now)) return kept;
  const told = db.listStoryEvents(campaignId, 60).filter((e) => e.type === 'narration').map((e) => normalizeText(e.content));
  const seen = told.at(-1) ?? '';
  const npcs = db.listNPCs(campaignId).filter((n) => n.status !== 'dead');
  // Mesa de antes deste registro: de quem já apareceu, vale o último lugar anotado. Só é o mesmo lugar se for uma parte do nome dele:
  // um nome que diz mais do que o do lugar atual fala de outro ponto.
  const elsewhere = kept ? [] : npcs.filter((n) => n.location && now && told.some((s) => s.includes(normalizeText(n.name))) && !within(new Set(words(n.location)), new Set(words(now))));
  const here = npcs.filter((n) => !elsewhere.includes(n) && seen.includes(normalizeText(n.name))).map((n) => n.name);
  return { place: now, trail: kept ? [...kept.trail.filter((p) => !same(p, now)), kept.place].slice(-MAX_PLACES) : [], here, away: Object.fromEntries(elsewhere.map((n) => [n.name, n.location!])), still: 0 };
}

/** Os lugares que a IA pode escolher: onde estão, por onde passaram, onde alguém ficou e o próximo da história. */
export function placesKnown(w: Whereabouts, map: WorldMapState): string[] {
  const next = nodeAhead(map);
  const all = [w.place, ...[...w.trail].reverse(), ...Object.values(w.away), ...(w.heading ? [w.heading] : []), ...(next ? [next.name] : []), ...map.nodes.filter((n) => n.discovered).map((n) => n.name)];
  return all.map(unlabeled).filter((p, i, list) => p && list.findIndex((x) => same(x, p)) === i).slice(0, 12);
}

/** Uma fala que cita outro lugar conhecido. O Mestre diz se a pessoa chegou lá antes de escrever a cena, e essa resposta vale para o texto e para o registro. */
export interface Trip {
  key: string;
  who: string;
  said: string;
  options: string[];
}
const STAYS = 'nao_foi';
const BLOCKED = 'algo_impediu';
export function tripsIn(w: Whereabouts, known: string[], speeches: Array<{ who: string; text: string }>): Trip[] {
  const current = contentStems(w.place);
  return speeches
    .map(({ who, text }) => {
      const said = contentStems(text);
      const own = contentStems(speeches.map((s) => s.who).join(' '));
      return { who, said: text.replace(/\s+/g, ' ').trim().slice(0, 200), options: known.filter((p) => !same(p, w.place) && [...contentStems(p)].some((x) => said.has(x) && !current.has(x) && !own.has(x))) };
    })
    .filter((t) => t.options.length > 0)
    .map((t, i) => ({ key: `a_goes_${i + 1}`, ...t }));
}
export const tripFields = (trips: Trip[]): Record<string, unknown> =>
  Object.fromEntries(
    trips.map((t) => [
      t.key,
      {
        type: 'string',
        enum: [...t.options, BLOCKED, STAYS],
        description: `${t.who} disse: "${t.said}". Aonde ${t.who} chega nesta cena? O lugar, se a fala é ir ou voltar para lá: a cena inteira já se passa nele. ${BLOCKED}: beats mostra o obstáculo no caminho. ${STAYS}: só falou dele ou olhou para ele.`,
      },
    ])
  );
/** Aonde cada um chegou. Sem lugar: ficou, por vontade ou por um obstáculo. Quem o Mestre não respondeu não aparece. */
export const readTrips = (trips: Trip[], goes: Record<string, string> = {}): Array<Trip & { to?: string }> =>
  trips.flatMap((t) => {
    const said = goes[t.key];
    const to = t.options.find((p) => said && same(p, said));
    return to ? [{ ...t, to }] : said === STAYS || said === BLOCKED ? [t] : [];
  });

/** O lugar depois da cena. */
export function placeAfter(w: Whereabouts, known: string[], chosen: string | undefined, fresh: string | undefined): string {
  const clean = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const pick = clean(chosen);
  const named = clean(fresh);
  const exact = (s: string) => known.find((p) => same(p, s));
  if (!pick || same(pick, NEW_PLACE)) return named && !same(named, NEW_PLACE) ? exact(named) ?? named : w.place;
  if (exact(pick)) return exact(pick)!;
  // Escreveu o nome em vez de escolher: um pedaço de um só dos conhecidos é ele, e o resto é um lugar novo.
  const short = known.filter((p) => within(new Set(words(pick)), new Set(words(p))));
  return short.length === 1 ? short[0] : pick;
}

/** A posição de todos depois da cena. Quem não tem um fato que o mova fica onde estava. */
export function afterScene(w: Whereabouts, place: string, scene: { moves: Move[]; met: string[]; apart?: Array<{ who: string; where: string }>; heroes: string[]; /** Quem já aparecia na cena anterior. */ seen?: string[] }): Whereabouts {
  const moved = !same(place, w.place);
  const does = (name: string, ...what: string[]) => scene.moves.some((m) => same(m.name, name) && what.includes(m.does));
  const [joins, arrives, stays, leaves] = MOVES;
  const hero = (name: string) => scene.heroes.some((h) => same(h, name));
  const follows = [...new Set([...(w.with ?? []), ...scene.moves.filter((m) => m.does === joins).map((m) => m.name)])].filter((n) => !does(n, stays, leaves));
  const away = Object.fromEntries(Object.entries(w.away).filter(([name, where]) => !same(where, place) && !does(name, joins, arrives) && !(hero(name) && scene.apart)));
  for (const name of w.here) {
    if (does(name, leaves)) away[name] = 'outro lugar';
    else if (moved && !does(name, joins, arrives) && !follows.some((f) => same(f, name))) away[name] = w.place;
  }
  // Já estava com eles antes de saírem, mesmo que o registro não soubesse: também ficou.
  if (moved) for (const name of scene.met) if (scene.seen?.some((s) => same(s, name)) && !w.here.some((h) => same(h, name)) && !Object.keys(w.away).some((h) => same(h, name)) && !does(name, joins, arrives) && !follows.some((f) => same(f, name))) away[name] = w.place;
  for (const a of scene.apart ?? []) if (!same(a.where, place)) away[a.who] = a.where;
  const gone = (name: string) => Object.keys(away).some((n) => same(n, name));
  const back = Object.keys(w.away).filter((n) => !hero(n));
  const here = [...w.here, ...back, ...scene.met].filter((n, i, all) => !gone(n) && all.findIndex((x) => same(x, n)) === i);
  return { place, trail: (moved ? [...w.trail.filter((p) => !same(p, place)), w.place] : w.trail).filter(Boolean).slice(-MAX_PLACES), here, with: follows.filter((n) => !gone(n)), away, still: w.still };
}

/** O mesmo lugar, com ou sem artigo e título de cena. */
export const samePlace = same;
/** O lugar do mapa que tem este nome. */
export const nodeAt = (map: WorldMapState, place: string) => map.nodes.find((n) => same(n.name, place));
/** O próximo lugar da história que o grupo ainda não viu. */
export const nodeAhead = (map: WorldMapState) => map.nodes.find((n) => !n.discovered && n.id !== map.partyNodeId);

export const isStalled = (w: Whereabouts): boolean => w.still >= (w.here.length > 0 ? STILL.talking : STILL.alone);

/** O que o Mestre lê logo antes de decidir. É o estado do servidor, e vale mais que o texto das cenas passadas. */
export function whereLines(w: Whereabouts, map: WorldMapState, called: string[]): string {
  const next = nodeAhead(map);
  return [
    '[ONDE CADA UM ESTÁ · vale mais que as cenas anteriores]',
    `Os heróis estão em: ${w.place}.`,
    ...(w.heading ? [`Antes do dado, iam para: ${w.heading}.`] : []),
    ...(w.here.length ? [`No mesmo lugar: ${w.here.map((n) => ((w.with ?? []).includes(n) ? `${n} (anda com o grupo)` : n)).join(', ')}.`] : ['Ninguém mais está com eles.']),
    ...Object.entries(w.away).map(([who, where]) => `${who} está em ${where}, fora da cena${called.includes(who) ? ': chamaram, e só a voz responde, de lá' : ': não age, não fala e não aparece'}.`),
    ...(next ? [`Adiante na história, ainda não visto pelos jogadores: ${next.name}${next.description ? ` (${next.description})` : ''}.`] : []),
    ...(isStalled(w) ? [`A HISTÓRIA ESTÁ PARADA há ${w.still} cenas: o grupo agiu e nada se abriu. Agora a ação funciona: o que estava fechado cede, alguém novo chega ou a resposta aparece, com nome e forma.`] : []),
  ].join('\n');
}

/** O texto fala dessa pessoa, pelo nome todo ou por parte dele. O nome de um lugar que leva o nome dela não conta. */
export function mentions(text: string, name: string, places: string[] = []): boolean {
  const spots = places.filter((p) => p && !same(p, name)).sort((a, b) => b.length - a.length);
  const rest = spots.reduce((t, p) => t.split(p).join(' '), text);
  const parts = words(name).filter((w) => w.length >= 4);
  // Parte de nome próprio vem com maiúscula: "Brás" é a pessoa, "brasa" e "guarda" não.
  return same(rest, name) || ` ${normalizeText(rest)} `.includes(` ${normalizeText(name)} `) || (rest.match(/\p{Lu}[\p{L}'-]*/gu) ?? []).some((w) => parts.includes(normalizeText(w)));
}

/** Frases do texto sobre quem não está ali, com o que continua falando dessa pessoa. */
export function absentIn(text: string, absent: string[], heroes: string[], places: string[] = []): string[] {
  if (absent.length === 0) return [];
  const firsts = heroes.map((h) => normalizeText(h).split(' ')[0]);
  return text.split('\n').flatMap((line) => {
    let on = false;
    return sentences(line).filter((s) => {
      const names = normalizeText(s).split(' ').some((w) => firsts.includes(w));
      if (absent.some((n) => mentions(s, n, places))) on = true;
      else if (names) on = false;
      return on;
    });
  });
}
