import type { NarrativePlan, PlayMode, StoryChapter, StoryMilestone, StoryPath, StoryStep, StoryStepKind } from '@rpg/shared';
import type { GameDatabase } from '../db/database.js';
import { closeness, contentStems, contentWords, excerpt } from '../ai/lexicon.js';
import { isTold } from '../ai/storyWeight.js';
import { isGrounded } from '../ai/sceneFacts.js';
import { findByName, normalizeText } from '../engine/transactions.js';
import { nodeAt, placesKnown, readWhereabouts, samePlace } from './whereabouts.js';
import { factsFor, sameText } from './worldFacts.js';
import type { WorldManager } from './worldManager.js';

/**
 * O caminho da história. Um capítulo tem um objetivo e marcos; cada marco diz o que muda e por quais passos.
 * A IA escreve o caminho, e quem marca os passos é o servidor: pelo que ele registra (lugar, pessoa, item, missão,
 * luta) ou por uma frase que a cena mostrou. O caminho segue a mesa: o que os jogadores resolvem de outro jeito vale,
 * o que ficou impossível sai, e um capítulo que ninguém segue dá lugar a outro. Nada aqui conhece uma história.
 */
const KINDS: StoryStepKind[] = ['lugar', 'pessoa', 'item', 'luta', 'missao', 'cena'];
const MAX_MILESTONES = 4;
const MAX_STEPS = 4;
const MAX_ASKED = 5;
/** Cenas sem nenhum passo até o Mestre ser avisado, e até o capítulo ser trocado pelo que a mesa quis fazer. */
const NUDGE_AFTER = 4;
const REPLAN_AFTER = 10;
/** Cenas até um mistério, consequência ou promessa contar como esquecido. */
const FORGOTTEN_AFTER = 8;
const MILESTONE_XP = 25;

const clean = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const empty = (): StoryPath => ({ scenes: 0, lastStep: 0, past: [], threads: {} });
const read = (db: GameDatabase, campaignId: string): StoryPath => db.getCampaignSecrets(campaignId).narrativePlan.path ?? empty();
const save = (db: GameDatabase, campaignId: string, path: StoryPath): void => {
  const { narrativePlan } = db.getCampaignSecrets(campaignId);
  db.updateCampaignSecrets(campaignId, { narrativePlan: { ...narrativePlan, path } });
};
const openOf = (c: StoryChapter) => c.milestones.filter((m) => m.status === 'open');
const inFight = (db: GameDatabase, campaignId: string) => Boolean(db.getCombat(campaignId)?.active);

/** O que o registro do servidor diz de um passo. Sem resposta, ele não conhece o alvo, e vale a frase da cena. */
function registered(db: GameDatabase, campaignId: string, step: Pick<StoryStep, 'kind' | 'target'>): 'done' | 'not_yet' | 'impossible' | undefined {
  const named = step.target ? { name: step.target } : undefined;
  if (step.kind === 'luta' && inFight(db, campaignId)) return 'not_yet';
  if (!named) return undefined;
  if (step.kind === 'lugar') {
    const w = readWhereabouts(db, campaignId);
    const map = db.getWorldMap(campaignId);
    if ([w.place, ...w.trail].some((p) => p && samePlace(p, named.name))) return 'done';
    return nodeAt(map, named.name) || placesKnown(w, map).some((p) => samePlace(p, named.name)) ? 'not_yet' : undefined;
  }
  if (step.kind === 'pessoa' || step.kind === 'luta') {
    const found = findByName(db.listNPCs(campaignId), named.name);
    if (found.status !== 'found') return undefined;
    if (found.entry.status === 'dead') return step.kind === 'luta' ? 'done' : 'impossible';
    if (step.kind === 'luta') return undefined;
    return readWhereabouts(db, campaignId).here.some((n) => normalizeText(n) === normalizeText(found.entry.name)) ? 'done' : 'not_yet';
  }
  if (step.kind === 'item') return db.listCharacters(campaignId).some((c) => findByName(c.inventory, named.name).status === 'found') ? 'done' : undefined;
  if (step.kind === 'missao') {
    const found = findByName(db.getQuests(campaignId).map((q) => ({ name: q.title, status: q.status })), named.name);
    return found.status !== 'found' ? undefined : found.entry.status === 'done' ? 'done' : found.entry.status === 'failed' ? 'impossible' : 'not_yet';
  }
  return undefined;
}

const mark = (path: StoryPath, step: StoryStep, status: 'done' | 'skipped', proof?: string): void => {
  step.status = status;
  if (proof) step.proof = proof.slice(0, 200);
  path.lastStep = path.scenes;
};

function tickRegistered(db: GameDatabase, campaignId: string, path: StoryPath): void {
  for (const m of path.chapter ? openOf(path.chapter) : [])
    for (const s of m.steps.filter((x) => x.status === 'open')) {
      const says = registered(db, campaignId, s);
      if (says === 'done') mark(path, s, 'done');
      if (says === 'impossible') mark(path, s, 'skipped');
    }
}

/** O que ficou no ar: mistérios, consequências e promessas que todos conhecem. */
const threadsNow = (db: GameDatabase, campaignId: string, plan: NarrativePlan): string[] => [
  ...plan.openMysteries,
  ...plan.pendingConsequences,
  ...factsFor(db.getWorldFacts(campaignId)).filter((f) => (f.kind === 'promise' || f.price) && f.status === 'open').map((f) => f.text),
];

/** Uma cena foi publicada. Conta a cena, marca o que o registro já mostra e anota quais fios ela tocou. */
export function sceneHappened(db: GameDatabase, campaignId: string, scene: { narration: string; acted: boolean }): void {
  const plan = db.getCampaignSecrets(campaignId).narrativePlan;
  const path = read(db, campaignId);
  // Uma luta pode tomar muitas cenas sem a história estar parada.
  if (scene.acted && !inFight(db, campaignId)) path.scenes += 1;
  const folk = contentStems([...db.listNPCs(campaignId), ...db.listCharacters(campaignId)].map((p) => p.name).join(' '));
  const told = contentStems(scene.narration);
  const touched = (text: string) => {
    const about = [...contentStems(text)].filter((w) => !folk.has(w));
    return about.length > 0 && about.filter((w) => told.has(w)).length >= Math.min(2, about.length);
  };
  path.threads = Object.fromEntries(threadsNow(db, campaignId, plan).map((t) => [t, touched(t) ? path.scenes : path.threads[t] ?? path.scenes]));
  tickRegistered(db, campaignId, path);
  save(db, campaignId, path);
}

export interface PathQuestion {
  /** Falta um capítulo, ou ninguém segue o que está aberto. */
  plan: boolean;
  /** Passos e mudanças que só a leitura da cena pode confirmar, na ordem em que são numerados. */
  asked: Array<{ milestone: string; step?: string; text: string }>;
}

export function pathQuestion(db: GameDatabase, campaignId: string): PathQuestion {
  const path = read(db, campaignId);
  const chapter = path.chapter;
  if (!chapter) return { plan: !inFight(db, campaignId), asked: [] };
  const open = openOf(chapter);
  const asked = open.slice(0, 2).flatMap((m) => [
    ...m.steps.filter((s) => s.status === 'open' && registered(db, campaignId, s) !== 'not_yet').map((s) => ({ milestone: m.id, step: s.id, text: s.text })),
    { milestone: m.id, text: m.change },
  ]);
  return { plan: path.scenes - path.lastStep >= REPLAN_AFTER && !inFight(db, campaignId), asked: asked.slice(0, MAX_ASKED) };
}

/** As perguntas que entram na mesma ida dos bastidores. */
export function pathSchema(q: PathQuestion): Record<string, unknown> {
  const numbers = q.asked.map((_, i) => i + 1);
  return {
    ...(numbers.length
      ? {
          b_steps: {
            type: 'array',
            description: `Uma entrada para cada item do CAMINHO DA HISTÓRIA: ${numbers.join(', ')}.`,
            items: {
              type: 'object',
              properties: {
                number: { type: 'number' },
                status: { type: 'string', enum: ['ainda_nao', 'ja_aconteceu', 'impossivel_agora'], description: 'ja_aconteceu: a história já mostrou isso feito, mesmo por outro caminho. Querer, tentar ou ir fazer é ainda_nao.' },
                evidence: { type: 'string', description: 'A frase da história que mostra isso. Vazio se ainda não.' },
              },
              required: ['number', 'status', 'evidence'],
            },
          },
        }
      : {}),
    ...(q.plan
      ? {
          c_chapter: {
            type: 'object',
            description: 'O próximo capítulo, a partir do que o grupo está fazendo e quer. Segue as missões, os mistérios e as consequências abertas.',
            properties: {
              title: { type: 'string', description: 'De 2 a 6 palavras. Os jogadores leem: não conta segredo.' },
              goal: { type: 'string', description: 'O que o grupo tenta conseguir neste capítulo, em uma frase.' },
              milestones: {
                type: 'array',
                description: 'De 2 a 4, em ordem. Cada um deixa a história diferente, e o último resolve o objetivo.',
                items: {
                  type: 'object',
                  properties: {
                    change: { type: 'string', description: 'O que passa a ser verdade depois dele, e não como acontece.' },
                    steps: {
                      type: 'array',
                      description: 'De 1 a 4 passos que levam até lá.',
                      items: {
                        type: 'object',
                        properties: {
                          kind: { type: 'string', enum: KINDS, description: 'lugar: chegar a ele. pessoa: encontrar alguém. item: ter algo. luta: vencer alguém. missao: concluir uma missão aberta. cena: qualquer outra coisa, como convencer, descobrir ou escolher.' },
                          target: { type: 'string', description: 'Nome exato do lugar, pessoa, item ou missão. Vazio em cena.' },
                          text: { type: 'string', description: 'O passo em uma frase curta.' },
                        },
                        required: ['kind', 'target', 'text'],
                      },
                    },
                  },
                  required: ['change', 'steps'],
                },
              },
            },
            required: ['title', 'goal', 'milestones'],
          },
        }
      : {}),
  };
}

/** O que a IA lê antes de responder a essas perguntas. */
export function pathBrief(db: GameDatabase, campaignId: string, q: PathQuestion, mode: PlayMode): string[] {
  const path = read(db, campaignId);
  return [
    ...(q.asked.length ? [`CAMINHO DA HISTÓRIA, a conferir em b_steps:\n${q.asked.map((a, i) => `${i + 1}. ${a.text}`).join('\n')}`] : []),
    ...(q.plan
      ? [
          [
            path.chapter ? `O grupo deixou de lado o capítulo "${path.chapter.title}". O próximo segue o que o grupo preferiu fazer.` : 'A história está sem capítulo aberto: escreva c_chapter.',
            ...(path.past.length ? [`Já vividos: ${path.past.slice(-4).map((p) => `${p.title} (${p.changes.join('; ') || 'deixado de lado'})`).join(' | ')}.`] : []),
            mode === 'story' ? 'Aqui não há dados: o que move a história são escolhas, encontros, descobertas e relações.' : 'Equilibre exploração, conversa e perigo.',
          ].join(' '),
        ]
      : []),
  ];
}

function readChapter(db: GameDatabase, campaignId: string, raw: unknown, path: StoryPath, isSecret: (text: string) => boolean): StoryChapter | undefined {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v : []).filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object');
  const title = clean(r.title, 80);
  const goal = clean(r.goal, 240);
  if (!title || !goal || path.past.some((p) => sameText(p.title, title))) return undefined;
  const lived = path.past.flatMap((p) => p.changes);
  const milestones = list(r.milestones)
    .map((m, i): StoryMilestone => {
      const change = clean(m.change, 240);
      const steps = list(m.steps)
        .map((s, j): StoryStep => ({ id: `${i + 1}.${j + 1}`, kind: KINDS.find((k) => k === s.kind) ?? 'cena', target: clean(s.target, 80), text: clean(s.text, 200), status: 'open' }))
        // O que já é verdade não é passo, e o que já ficou impossível também não.
        .filter((s) => s.text && !['done', 'impossible'].includes(registered(db, campaignId, s) ?? ''))
        .slice(0, MAX_STEPS);
      return { id: String(i + 1), change, steps: steps.length ? steps : [{ id: `${i + 1}.1`, kind: 'cena', target: '', text: change, status: 'open' }], status: 'open' };
    })
    .filter((m) => m.change && !lived.some((c) => sameText(c, m.change)))
    .slice(0, MAX_MILESTONES);
  if (milestones.length === 0) return undefined;
  const number = (path.past.at(-1)?.number ?? 0) + 1;
  return { number, title: isSecret(title) ? `Capítulo ${number}` : title, goal, milestones, since: new Date().toISOString() };
}

/** Fecha o capítulo: guarda o que mudou, conta à mesa e, no modo RPG, paga a experiência dos marcos vividos. */
function closeChapter(db: GameDatabase, world: WorldManager, campaignId: string, path: StoryPath, mode: PlayMode): void {
  const chapter = path.chapter!;
  const changes = chapter.milestones.filter((m) => m.status === 'done').map((m) => m.change);
  const left = openOf(chapter).length > 0;
  path.past = [...path.past, { number: chapter.number, title: chapter.title, changes, since: chapter.since, endedAt: new Date().toISOString() }];
  path.chapter = undefined;
  path.lastStep = path.scenes;
  const xp = mode === 'story' ? 0 : MILESTONE_XP * changes.length;
  db.runInTransaction(campaignId, () => {
    save(db, campaignId, path);
    if (changes.length === 0) return;
    db.addEvent({
      campaignId,
      type: 'state_change',
      visibility: 'public',
      content: `${left ? 'Capítulo encerrado' : 'Capítulo concluído'}: ${chapter.title}`,
      metadata: { card: 'chapter_done', ...(xp ? { reward: `${xp} XP` } : {}) },
    });
    if (!xp) return;
    for (const c of db.listCharacters(campaignId)) if (!c.conditions.includes('Morto')) world.updateCharacterState({ campaignId, characterName: c.name, xpDelta: xp });
  });
}

/** Lê a resposta dos bastidores. Nada se marca só porque a IA disse: a frase tem de existir na história deste capítulo. */
export function applyPathAnswer(
  db: GameDatabase,
  world: WorldManager,
  campaignId: string,
  answer: Record<string, unknown>,
  scene: { question: PathQuestion; narration: string; mode: PlayMode; isSecret: (text: string) => boolean }
): boolean {
  const path = read(db, campaignId);
  // Os acertos da ficha e do mapa chegaram com esta mesma resposta.
  tickRegistered(db, campaignId, path);
  const chapter = path.chapter;
  let closed = false;
  if (chapter) {
    // No modo história, o trecho que o jogador conta também já aconteceu.
    const story = [
      ...db.listStoryEvents(campaignId, 200).filter((e) => (e.type === 'narration' || (scene.mode === 'story' && e.type === 'player_action' && isTold(e.content))) && e.visibility === 'public' && e.createdAt >= chapter.since).map((e) => e.content),
      scene.narration,
    ].join('\n');
    for (const a of (Array.isArray(answer.b_steps) ? answer.b_steps : []) as Array<Record<string, unknown> | null>) {
      const about = scene.question.asked[Number(a?.number) - 1];
      const milestone = about && chapter.milestones.find((m) => m.id === about.milestone && m.status === 'open');
      if (!a || !milestone || (a.status !== 'ja_aconteceu' && a.status !== 'impossivel_agora')) continue;
      const proof = clean(a.evidence, 400);
      const step = about.step ? milestone.steps.find((s) => s.id === about.step) : undefined;
      // A frase tem de existir na história e falar do mesmo assunto.
      if (contentWords(proof).length < 2 || !isGrounded(proof, story) || closeness([about.text, step?.target, milestone.change].join(' '), proof) <= 0) continue;
      if (about.step) {
        // Onde o servidor tem registro, vale o registro.
        if (!step || step.status !== 'open' || registered(db, campaignId, step) === 'not_yet') continue;
        mark(path, step, a.status === 'ja_aconteceu' ? 'done' : 'skipped', proof);
      } else if (a.status === 'ja_aconteceu' && !inFight(db, campaignId)) {
        // Chegaram lá por outro caminho: os passos que sobraram não fazem falta.
        for (const s of milestone.steps.filter((x) => x.status === 'open')) mark(path, s, 'skipped');
        milestone.status = 'done';
      }
    }
    // Um marco por cena: uma resposta apressada não queima o capítulo inteiro.
    if (!chapter.milestones.some((m, i) => m.status === 'done' && read(db, campaignId).chapter?.milestones[i]?.status === 'open')) {
      const ready = openOf(chapter).find((m) => m.steps.every((s) => s.status !== 'open'));
      if (ready) ready.status = ready.steps.some((s) => s.status === 'done') ? 'done' : 'skipped';
    }
    closed = openOf(chapter).length === 0 && !inFight(db, campaignId);
  }
  const next = scene.question.plan ? readChapter(db, campaignId, answer.c_chapter, path, scene.isSecret) : undefined;
  const leaving = Boolean(path.chapter && next && path.scenes - path.lastStep >= REPLAN_AFTER);
  if (closed || leaving) closeChapter(db, world, campaignId, path, scene.mode);
  if (next && !path.chapter) {
    path.chapter = { ...next, number: (path.past.at(-1)?.number ?? 0) + 1 };
    path.lastStep = path.scenes;
  }
  save(db, campaignId, path);
  return closed || leaving;
}

/** O que o Mestre lê sobre o caminho antes de dirigir a cena. */
export function pathLines(plan: NarrativePlan, fighting: boolean): string[] {
  const path = plan.path;
  if (!path) return [];
  const lines: string[] = [];
  if (path.chapter) {
    const [now, then] = openOf(path.chapter);
    const left = now?.steps.filter((s) => s.status === 'open').map((s) => s.text) ?? [];
    lines.push(
      `Capítulo ${path.chapter.number}, "${path.chapter.title}": ${path.chapter.goal}`,
      ...(now ? [`Agora a história caminha para: ${now.change}${left.length ? ` | Falta: ${left.join('; ')}` : ''}${then ? ` | Depois: ${then.change}` : ''}. Os jogadores podem chegar lá de outro jeito, ou recusar.`] : [])
    );
    const idle = path.scenes - path.lastStep;
    if (!fighting && left.length && idle >= NUDGE_AFTER) lines.push(`Há ${idle} cenas nada disso avança. Nesta, algo do mundo leva o grupo até "${left[0]}": alguém que procura por eles, um sinal ou uma consequência.`);
  }
  if (!fighting) {
    const [text, last] = Object.entries(path.threads).sort((a, b) => a[1] - b[1])[0] ?? [];
    const age = last === undefined ? 0 : path.scenes - last;
    // Lembrado em duas cenas a cada volta: sempre presente, viraria o assunto de todas.
    if (age >= FORGOTTEN_AFTER && age % FORGOTTEN_AFTER < 2) lines.push(`Esquecido há ${age} cenas: "${text}". Se couber nesta cena, o assunto volta por alguém ou algum sinal.`);
  }
  return lines;
}

const MAX_PAST_SHOWN = 12;

/** O capítulo encerrado que ainda não virou memória. */
export const unwrittenChapter = (db: GameDatabase, campaignId: string) => {
  const last = read(db, campaignId).past.at(-1);
  return last && !last.summary ? last : undefined;
};

/** Guarda o resumo do capítulo, se a mesa não voltou a rodada enquanto ele era escrito. */
export function rememberChapter(db: GameDatabase, campaignId: string, endedAt: string, summary: string): boolean {
  const path = read(db, campaignId);
  const chapter = path.past.find((p) => p.endedAt === endedAt);
  if (!chapter) return false;
  chapter.summary = summary.replace(/\s+/g, ' ').trim().slice(0, 1600);
  save(db, campaignId, path);
  return true;
}

/**
 * O que já se viveu, do mais antigo ao mais novo. O último capítulo vai inteiro, e um antigo também quando se fala dele;
 * dos outros, uma frase. Assim a memória cobre a história toda sem crescer com ela.
 */
export function chapterMemories(plan: NarrativePlan, asked: string): { lines: string[]; near: string[]; covers: (createdAt: string) => boolean } {
  const written = (plan.path?.past ?? []).flatMap((p) => (p.summary ? [{ ...p, summary: p.summary }] : []));
  const near = written
    .slice(0, -1)
    .map((p) => ({ p, hits: closeness(asked, p.summary) }))
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 2)
    .map((x) => x.p);
  return {
    lines: written.slice(-MAX_PAST_SHOWN).concat(near.filter((p) => !written.slice(-MAX_PAST_SHOWN).includes(p))).sort((a, b) => a.number - b.number)
      .map((p) => `- Capítulo ${p.number}, "${p.title}": ${p === written.at(-1) || near.includes(p) ? p.summary : p.summary.match(/^.+?[.!?](?=\s|$)/)?.[0].slice(0, 260) ?? p.summary.slice(0, 260)}`),
    near: near.map((p) => excerpt(p.summary, asked, 260)),
    covers: (createdAt) => written.some((p) => createdAt >= p.since && createdAt <= p.endedAt),
  };
}
