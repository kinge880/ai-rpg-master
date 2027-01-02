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

/** Uma fala que cita outro lugar conhecido, ou um dado que decidia uma chegada. O Mestre diz se a pessoa chegou antes de escrever a cena. */
export interface Trip {
  key: string;
  who: string;
  said: string;
  options: string[];
  /** O dado que segurava a chegada já saiu. */
  rolled?: boolean;
}
const ARRIVES = 'chega';
const LOOKS = 'so_olha_ou_cita';
const STAYS = 'nao_foi';
const BLOCKED = 'algo_impediu';
const ROLLS = 'depende_do_dado';
/** O que o nome de um lugar tem de diferente do nome de outro. */
const markOf = (place: string, from: string) => [...contentStems(place)].filter((x) => !contentStems(from).has(x));
/** O texto fala deste lugar por algo que só ele tem no nome. */
export const tells = (text: string, place: string, from: string) => markOf(place, from).some((x) => contentStems(text).has(x));

export function tripsIn(w: Whereabouts, known: string[], speeches: Array<{ who: string; text: string }>, rolled: Array<{ who: string; text: string }> = []): Trip[] {
  const own = contentStems(speeches.map((s) => s.who).join(' '));
  const spoken = speeches
    .map(({ who, text }) => {
      const said = contentStems(text);
      return { who, said: text.replace(/\s+/g, ' ').trim().slice(0, 200), options: known.filter((p) => !same(p, w.place) && markOf(p, w.place).some((x) => said.has(x) && !own.has(x))) };
    })
    .filter((t) => t.options.length > 0);
  const waited = w.heading && !same(w.heading, w.place) ? rolled.filter((r) => !spoken.some((t) => t.who === r.who)).map((r) => ({ who: r.who, said: r.text, options: [w.heading!], rolled: true })) : [];
  return [...spoken, ...waited].map((t, i) => ({ key: `a_goes_${i + 1}`, ...t }));
}
/** Uma pergunta por pessoa, e quem estava com elas na partida: é o que decide quem fica. */
export const tripFields = (trips: Trip[], from = '', people: string[] = []): Record<string, unknown> =>
  Object.fromEntries([
    ...trips.map((t): [string, unknown] => [
      t.key,
      {
        type: 'string',
        enum: [...t.options.map((p) => `${LOOKS}: ${p}`), ...t.options.map((p) => `${ARRIVES}: ${p}`), BLOCKED, ...(t.rolled ? [] : [ROLLS])],
        description: t.rolled
          ? `${t.who} ia para ${t.options[0]}, e o dado já saiu (${t.said}). Com o que o dado decidiu, chega?`
          : `${t.who} disse: "${t.said}". ${ARRIVES}: a fala é ir ou voltar para lá, e a cena inteira já se passa nele. ${LOOKS}: anda por aqui, olha para ele ou só fala dele. ${BLOCKED}: beats mostra o obstáculo no caminho. ${ROLLS}: só quando o dado de a_rules é para conseguir chegar; dado para notar, achar ou convencer não segura a chegada.`,
      },
    ]),
    ...(trips.length > 0 && people.length > 0 ? [['a_here_before', { type: 'array', items: { type: 'string', enum: people }, description: `Quem do mundo está em ${from} quando a cena começa, antes de alguém sair.` }] as [string, unknown]] : []),
  ]);
export type TripAnswer = Trip & { to?: string; rolls?: boolean; /** Só olhou ou citou, sem obstáculo nenhum. */ looks?: boolean };
/** Aonde cada um chegou. Sem lugar: ficou, por vontade, por um obstáculo ou à espera de um dado. Quem o Mestre não respondeu não aparece. */
export const readTrips = (trips: Trip[], goes: Record<string, string> = {}): TripAnswer[] =>
  trips.flatMap((t): TripAnswer[] => {
    const said = goes[t.key];
    if (!said) return [];
    const to = t.options.find((p) => same(p, said) || same(`${ARRIVES}: ${p}`, said));
    if (to) return [{ ...t, to }];
    if (said === ROLLS) return [{ ...t, rolls: true }];
    return said === STAYS || said === BLOCKED || said.startsWith(LOOKS) ? [{ ...t, ...(said.startsWith(LOOKS) ? { looks: true } : {}) }] : [];
  });

/** O que o árbitro leu de cada fala. */
export interface Step {
  who: string;
  goes?: boolean;
  seeks?: boolean;
  strikes?: boolean;
  /** Faz alguma coisa com o corpo que não é ir a outro lugar, e o quê. */
  acts?: string;
}
export interface Journey {
  /** Onde o grupo está ao fim da cena. */
  place: string;
  /** Aonde um dado aberto ainda pode levar. */
  heading?: string;
  /** Quem chegou a outro lugar nesta cena. */
  arrived: string[];
  /** O Mestre levou a outro lugar quem não foi. */
  misled: string[];
}
/**
 * O único ponto que decide o destino e quando a chegada vale. Aonde a pessoa quer ir é a leitura do árbitro, que só vê a fala; o que
 * a impede ou segura é do Mestre, que escreve a cena. Sem o árbitro, vale a resposta do Mestre, e um roteiro que já está no destino conta
 * como chegada. O lugar que a cena escolheu vale quando a fala não cita nenhum.
 */
export function journey(w: Whereabouts, scene: { /** O lugar que o Mestre escolheu. */ chosen: string; known: string[]; trips: Trip[]; answers: TripAnswer[]; steps: Step[]; speeches: Array<{ who: string; text: string }>; /** Dados ainda abertos. */ rolling: Array<{ who: string; reason: string }>; /** Onde cada um termina, pelo árbitro. Vazio: onde já está. */ ends?: Array<{ who: string; at: string }> }): Journey {
  const { chosen, known, trips, steps, speeches, rolling } = scene;
  const stepOf = (who: string) => steps.find((x) => same(x.who, who));
  const endOf = (t: Trip) => (t.rolled ? undefined : scene.ends?.find((e) => same(e.who, t.who))?.at);
  /** O árbitro leu que a pessoa fica, e o roteiro a levou. */
  const kept: string[] = [];
  const answers = trips.flatMap((t): TripAnswer[] => {
    const told = scene.answers.find((x) => x.key === t.key);
    const scripted = t.options.find((p) => same(p, chosen));
    const end = endOf(t);
    if (end !== undefined) {
      const to = t.options.find((p) => same(p, end));
      if (!to) return (told?.to || scripted) && kept.push(t.who), [t];
      return [told && !told.to && !told.looks ? told : { ...t, to }];
    }
    if (!told?.looks) return told ? [told] : [];
    // Sem essa leitura: quem o árbitro viu ir foi, e com o roteiro já no destino o texto vai contar a chegada.
    const to = scripted ?? (stepOf(t.who)?.goes && t.options.length === 1 ? t.options[0] : undefined);
    const other = stepOf(t.who);
    return [to && (!other || other.goes) ? { ...t, to } : told];
  });
  const acting = speeches.length > 0;
  const stay = { place: w.place, arrived: [], misled: [] };
  // Duas leituras da mesma fala: se o corpo faz outra coisa, e ela não cita o lugar, a pessoa só falou dele.
  const elsewhere = (t: TripAnswer) => { if (endOf(t)) return false; const acts = stepOf(t.who)?.acts; return Boolean(t.to && acts && contentStems(acts).size > 0 && !tells(acts, t.to, w.place)); };
  const misled = [...new Set([...answers.filter(elsewhere).map((t) => t.who), ...kept])];
  // Esperava um dado que ninguém vai rolar: não havia o que pudesse dar errado, e a pessoa chega.
  const settled = answers.map((t) => (t.rolls && rolling.length === 0 ? { ...t, to: t.options.find((p) => same(p, chosen)) ?? t.options[0] } : t));
  const there = settled.filter((t) => t.to && !elsewhere(t));
  if (there.length > 0 && there.every((t) => same(t.to!, there[0].to!))) {
    const to = there[0].to!;
    // Só o dado da própria travessia segura a chegada.
    if (rolling.some((r) => there.some((t) => same(t.who, r.who)) && tells(r.reason, to, w.place))) return { ...stay, heading: to };
    return { place: to, arrived: there.map((t) => t.who), misled };
  }
  const waits = answers.find((t) => t.rolls);
  if (waits && rolling.length > 0) return { ...stay, heading: waits.options.find((p) => same(p, chosen)) ?? waits.options[0], misled };
  const walkers = steps.filter((x) => x.goes && !answers.some((t) => same(t.who, x.who)));
  const textOf = (who: string) => speeches.filter((x) => same(x.who, who)).map((x) => x.text).join(' ');
  const headed = same(chosen, w.place) ? known.filter((p) => markOf(p, w.place).length > 0 && walkers.some((x) => markOf(p, w.place).every((m) => contentStems(textOf(x.who)).has(m)))) : [];
  const every = (test: (x: Step) => boolean | undefined) => acting && speeches.every((x) => { const step = stepOf(x.who); return step && test(step); });
  const target = headed.length === 1
    ? headed[0]
    : // Ninguém foi, e ainda assim a cena mudou para o lugar citado.
      answers.length > 0 && answers.length === trips.length && answers.some((t) => t.options.some((p) => same(p, chosen)))
      ? w.place
      : // Quem só examina ou golpeia continua onde está, a não ser que tenha dito que ia para lá.
        every((x) => x.seeks || x.strikes) && !speeches.some((x) => tells(x.text, chosen, w.place))
        ? w.place
        : every((x) => x.strikes) && w.trail.includes(chosen)
          ? w.place
          : chosen;
  const lost = same(target, chosen) || headed.length === 1 ? misled : [...new Set([...misled, ...(every((x) => x.strikes) ? speeches.map((x) => x.who) : [])])];
  if (rolling.length > 0) return { ...stay, misled: lost, ...(same(target, w.place) ? (w.heading ? { heading: w.heading } : {}) : { heading: target }) };
  return { place: target, arrived: same(target, w.place) ? [] : walkers.filter(() => headed.length === 1).map((x) => x.who), misled: lost };
}

/** Quem fica no lugar de onde o grupo saiu, mesmo que o registro não soubesse que estava ali. */
export function stayBehind(from: string, to: string, scene: { /** Quem o Mestre disse que estava ali. */ before: string[]; /** Quem aparece na cena. */ met: string[]; /** Quem já aparecia na cena anterior, ou foi descrito no lugar de partida. */ seen: string[]; people: Array<{ name: string; home: string }> }): string[] {
  const lives = (n: { home: string }, here: string, there: string) => tells(n.home, here, there);
  const has = (list: string[], name: string) => list.some((x) => same(x, name));
  return scene.people.filter((n) => !(lives(n, to, from) && !has(scene.before, n.name)) && (has(scene.before, n.name) || lives(n, from, to) || (has(scene.met, n.name) && has(scene.seen, n.name)))).map((n) => n.name);
}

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
export function afterScene(w: Whereabouts, place: string, scene: { moves: Move[]; met: string[]; apart?: Array<{ who: string; where: string }>; heroes: string[]; /** Quem ficou no lugar de onde saíram. */ behind?: string[] }): Whereabouts {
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
  if (moved) for (const name of scene.behind ?? []) if (![...w.here, ...Object.keys(w.away)].some((h) => same(h, name)) && !does(name, joins, arrives) && !follows.some((f) => same(f, name))) away[name] = w.place;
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
