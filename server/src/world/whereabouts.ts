import type { WorldMapState } from '@rpg/shared';
import type { GameDatabase } from '../db/database.js';
import { contentStems } from '../ai/lexicon.js';
import { sentences } from '../ai/secrets.js';
import { normalizeText } from '../engine/transactions.js';

/**
 * Onde cada um está. Sem isto o Mestre só tinha um nome solto de lugar e o texto das últimas cenas, e continuava
 * escrevendo quem já tinha ficado para trás. Serve para qualquer história: nenhum lugar ou pessoa é conhecido aqui.
 */
export interface Whereabouts {
  /** Onde estão os heróis que agem. */
  place: string;
  /** Por onde já passaram, do mais antigo ao mais novo. */
  trail: string[];
  /** Quem do mundo está com eles. */
  here: string[];
  /** Quem ficou em outro lugar: NPC ou herói, e onde. */
  away: Record<string, string>;
  /** Cenas seguidas em que o grupo agiu e nada se abriu. */
  still: number;
}

/** Como alguém chegou a estar na cena. */
export type Presence = { name: string; how: string };
export const PRESENCE = ['ja_estava_neste_lugar', 'veio_junto_com_o_grupo', 'chegou_agora'] as const;
/** Cenas paradas até o Mestre ser avisado, com e sem alguém para conversar. */
const STILL = { alone: 2, talking: 4 };

const same = (a: string, b: string) => normalizeText(a) === normalizeText(b);
const within = (a: Set<string>, b: Set<string>) => a.size > 0 && [...a].every((w) => b.has(w));

/** Dois nomes que podem ser do mesmo lugar: um diz tudo o que o outro diz. */
const alike = (a: string, b: string) => same(a, b) || within(contentStems(a), contentStems(b)) || within(contentStems(b), contentStems(a));

export function readWhereabouts(db: GameDatabase, campaignId: string): Whereabouts {
  const saved = db.getCampaignById(campaignId)?.currentScene ?? '';
  // Mesas antigas guardaram o identificador do mapa no lugar do nome.
  const now = db.getWorldMap(campaignId).nodes.find((n) => n.id === saved)?.name ?? saved;
  const kept = db.getWhereabouts(campaignId);
  // Outro caminho, como o painel do anfitrião, pode ter mudado o lugar.
  if (kept && same(kept.place, now)) return kept;
  const told = db.listStoryEvents(campaignId, 60).filter((e) => e.type === 'narration').map((e) => normalizeText(e.content));
  const seen = told.at(-1) ?? '';
  const npcs = db.listNPCs(campaignId).filter((n) => n.status !== 'dead');
  // Mesa de antes deste registro: de quem já apareceu, vale o último lugar anotado, se ele é mesmo outro.
  const elsewhere = kept ? [] : npcs.filter((n) => n.location && now && told.some((s) => s.includes(normalizeText(n.name))) && !alike(n.location, now));
  const here = npcs.filter((n) => !elsewhere.includes(n) && seen.includes(normalizeText(n.name))).map((n) => n.name);
  return { place: now, trail: kept ? [...kept.trail, kept.place].slice(-6) : [], here, away: Object.fromEntries(elsewhere.map((n) => [n.name, n.location!])), still: 0 };
}

/** O nome do lugar depois da cena. O mesmo lugar dito de outro jeito, ou uma mistura de lugares por onde já passaram, não é um lugar novo. */
export function placeAfter(w: Whereabouts, said: string | undefined): string {
  const name = (said ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!name || same(name, w.place)) return w.place;
  const back = w.trail.find((p) => same(p, name));
  if (back) return back;
  const words = contentStems(name);
  if (words.size === 0 || (within(words, contentStems(w.place)) && within(contentStems(w.place), words))) return w.place;
  const known = [...w.trail, w.place].map(contentStems);
  const mixes = known.filter((k) => [...k].some((x) => words.has(x))).length > 1 && within(words, new Set(known.flatMap((k) => [...k])));
  return mixes ? w.place : name;
}

/** A posição de todos depois da cena. `present`: undefined quando o Mestre não disse quem está ali. */
export function afterScene(w: Whereabouts, place: string, present: Presence[] | undefined, apart?: Array<{ who: string; where: string }>): Whereabouts {
  const moved = !same(place, w.place);
  const away = Object.fromEntries(Object.entries(w.away).filter(([, where]) => !same(where, place)));
  const came = (name: string) => present?.some((p) => same(p.name, name) && p.how !== PRESENCE[0]);
  for (const name of Object.keys(away)) if (came(name)) delete away[name];
  // Andaram, e ninguém disse que esta pessoa veio junto: ela ficou onde estava.
  if (moved && present) for (const name of w.here) if (!came(name)) away[name] = w.place;
  for (const a of apart ?? []) if (!same(a.where, place)) away[a.who] = a.where;
  const gone = (name: string) => Object.keys(away).some((n) => same(n, name));
  const here = [...new Set([...(moved ? [] : w.here), ...(present ?? []).map((p) => p.name)])].filter((n) => !gone(n));
  return { place, trail: moved ? [...w.trail.filter((p) => !same(p, place)), w.place].slice(-6) : w.trail, here, away, still: w.still };
}

/** O lugar do mapa que tem este nome. */
export const nodeAt = (map: WorldMapState, place: string) =>
  map.nodes.find((n) => same(n.name, place)) ?? map.nodes.find((n) => within(contentStems(n.name), contentStems(place)));
/** O próximo lugar da história que o grupo ainda não viu. */
export const nodeAhead = (map: WorldMapState) => map.nodes.find((n) => !n.discovered && n.id !== map.partyNodeId);

export const isStalled = (w: Whereabouts): boolean => w.still >= (w.here.length > 0 ? STILL.talking : STILL.alone);

/** O que o Mestre lê logo antes de decidir. É o estado do servidor, e vale mais que o texto das cenas passadas. */
export function whereLines(w: Whereabouts, map: WorldMapState, called: string[]): string {
  const next = nodeAhead(map);
  return [
    '[ONDE CADA UM ESTÁ · vale mais que as cenas anteriores]',
    `Os heróis estão em: ${w.place}.`,
    ...(w.here.length ? [`Com eles: ${w.here.join(', ')}.`] : ['Ninguém está com eles.']),
    ...Object.entries(w.away).map(([who, where]) => `${who} ficou em ${where}, fora da cena${called.includes(who) ? ': chamaram, e só a voz responde, de lá' : ': não age, não fala e não aparece'}.`),
    ...(next ? [`Adiante na história, ainda não visto pelos jogadores: ${next.name}${next.description ? ` (${next.description})` : ''}.`] : []),
    ...(isStalled(w) ? [`A HISTÓRIA ESTÁ PARADA há ${w.still} cenas: o grupo agiu e nada se abriu. Agora a ação funciona: o que estava fechado cede, alguém novo chega ou a resposta aparece, com nome e forma.`] : []),
  ].join('\n');
}

/** Frases do texto sobre quem não está ali, com o que continua falando dessa pessoa. */
export function absentIn(text: string, absent: string[], heroes: string[]): string[] {
  const marks = absent.map((n) => contentStems(n)).filter((s) => s.size > 0);
  if (marks.length === 0) return [];
  const firsts = heroes.map((h) => normalizeText(h).split(' ')[0]);
  return text.split('\n').flatMap((line) => {
    let on = false;
    return sentences(line).filter((s) => {
      const words = contentStems(s);
      const names = normalizeText(s).split(' ').some((w) => firsts.includes(w));
      if (marks.some((m) => within(m, words))) on = true;
      else if (names) on = false;
      return on;
    });
  });
}
