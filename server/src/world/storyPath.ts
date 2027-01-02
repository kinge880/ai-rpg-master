import type { GameEvent, NarrativePlan, PlayMode, StoryChapter, StoryMilestone, StoryPath, StoryStep, StoryStepKind } from '@rpg/shared';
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
const MAX_ASKED = 8;
/** Cenas sem nenhum passo até o Mestre ser avisado, e até o capítulo ser trocado pelo que a mesa quis fazer. */
const NUDGE_AFTER = 4;
const REPLAN_AFTER = 10;
/** Cenas seguidas em outro rumo até o capítulo sair da frente do Mestre, e até dar lugar ao que o grupo escolheu. */
const AWAY_HIDES = 2;
const AWAY_REPLANS = 3;
/** Cenas perdidas que os bastidores ainda leem depois. */
const MAX_UNREAD = 4;
const NO_STEP = 'nenhum';
/** Cenas até um mistério, consequência ou promessa contar como esquecido. */
const FORGOTTEN_AFTER = 8;
/** Cenas em que o lembrete fica, e a pausa até o próximo: sempre presente, viraria o assunto de todas. */
const REMINDER_LASTS = 2;
const REMINDER_GAP = 4;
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
    // Não estar aqui agora não quer dizer que não se encontraram: a cena pode provar.
    return readWhereabouts(db, campaignId).here.some((n) => normalizeText(n) === normalizeText(found.entry.name)) ? 'done' : undefined;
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
export function sceneHappened(db: GameDatabase, campaignId: string, scene: { id?: string; narration: string; actions: string[] }): void {
  const plan = db.getCampaignSecrets(campaignId).narrativePlan;
  const path = read(db, campaignId);
  // Uma luta pode tomar muitas cenas sem a história estar parada.
  const counts = scene.actions.length > 0 && !inFight(db, campaignId);
  if (counts) path.scenes += 1;
  const folk = contentStems([...db.listNPCs(campaignId), ...db.listCharacters(campaignId)].map((p) => p.name).join(' '));
  const told = contentStems(scene.narration);
  const touched = (text: string) => {
    const about = [...contentStems(text)].filter((w) => !folk.has(w));
    return about.length > 0 && about.filter((w) => told.has(w)).length >= Math.min(2, about.length);
  };
  path.threads = Object.fromEntries(threadsNow(db, campaignId, plan).map((t) => [t, touched(t) ? path.scenes : path.threads[t] ?? path.scenes]));
  if (scene.id) path.unread = [...(path.unread ?? []), scene.id].slice(-MAX_UNREAD);
  remind(path, [...plan.openMysteries, ...plan.pendingConsequences], plotInView({ ...plan, path }));
  tickRegistered(db, campaignId, path);
  save(db, campaignId, path);
}

/** Um fio esquecido por vez. Depois de lembrado, ele vai para o fim da fila: o mais antigo não pode calar os outros. */
function remind(path: StoryPath, plotted: string[], inView: (text: string) => boolean): void {
  const now = path.reminder;
  if (now && path.scenes - now.since < REMINDER_LASTS && (path.threads[now.text] ?? path.scenes) < now.since) return;
  if (now && now.text in path.threads) path.threads[now.text] = Math.max(path.threads[now.text], now.since);
  if (now && path.scenes - now.since < REMINDER_LASTS + REMINDER_GAP) return;
  path.reminder = undefined;
  // Em outro rumo, só volta o que o próprio grupo prometeu: mistério do enredo o puxaria de volta.
  const due = Object.entries(path.threads).filter(([text, last]) => path.scenes - last >= FORGOTTEN_AFTER && (!plotted.includes(text) || inView(text)));
  const [text] = due.sort((a, b) => Number(plotted.includes(a[0])) - Number(plotted.includes(b[0])) || a[1] - b[1])[0] ?? [];
  if (text) path.reminder = { text, since: path.scenes };
}

const chapterText = (c: StoryChapter): string => [c.title, c.goal, ...c.milestones.flatMap((m) => [m.change, ...m.steps.map((s) => `${s.target} ${s.text}`)])].join(' ');
const stepText = (c: StoryChapter, a: { milestone: string; step?: string; text: string }): string => `${a.text} ${c.milestones.find((m) => m.id === a.milestone)?.steps.find((s) => s.id === a.step)?.target ?? ''}`;
const isAway = (path: StoryPath | undefined): boolean => (path?.away ?? 0) >= AWAY_HIDES;

/**
 * O que do enredo o Mestre vê. Um mistério, uma missão ou um lugar à vista puxa a cena para si: depois que o grupo larga um
 * capítulo, só fica o que combina com o que ele faz agora.
 */
export function plotInView(plan: NarrativePlan): (text: string) => boolean {
  const path = plan.path;
  if (isAway(path)) return () => false;
  if (!path?.shelved) return () => true;
  const now = path.chapter ? contentStems(chapterText(path.chapter)) : new Set<string>();
  const before = contentStems(path.shelved);
  return (text) => {
    const words = [...contentStems(text)];
    const fits = words.filter((w) => now.has(w)).length;
    return fits > 0 && fits >= words.filter((w) => before.has(w)).length;
  };
}

/** Um acontecimento do mundo que traz de volta o que o grupo largou, sem que ninguém tenha falado disso. */
export function pullsBack(plan: NarrativePlan, text: string, scene: { actions: string[]; place: string; names: string[]; ahead?: string }): boolean {
  const path = plan.path;
  const left = isAway(path) && path?.chapter ? chapterText(path.chapter) : path?.shelved;
  if (!left) return false;
  const inView = plotInView(plan);
  const danger = plan.approachingDanger;
  const plot = [...plan.openMysteries, ...plan.pendingConsequences, ...(danger ? [`${danger.title} ${danger.description}`] : []), ...(scene.ahead ? [scene.ahead] : [])].filter((t) => !inView(t));
  const fine = contentStems([...scene.actions, scene.place, ...scene.names, ...(path?.chapter && !isAway(path) ? [chapterText(path.chapter)] : [])].join(' '));
  const back = contentStems([left, ...plot].join(' '));
  return [...contentStems(text)].filter((w) => back.has(w) && !fine.has(w)).length >= 2;
}

/** A promessa esquecida que o Mestre viu por uma cena e não trouxe: entra no roteiro, por quem a ouviu ou pelo que está à vista. */
export function promiseDue(db: GameDatabase, campaignId: string, script: string, here: string[]): string | undefined {
  const path = read(db, campaignId);
  const r = path.reminder;
  if (!r || path.scenes - r.since < REMINDER_LASTS - 1 || path.scenes - r.since >= REMINDER_LASTS || (path.threads[r.text] ?? 0) >= r.since) return undefined;
  const fact = factsFor(db.getWorldFacts(campaignId)).find((f) => f.kind === 'promise' && f.status === 'open' && f.text === r.text);
  if (!fact || closeness(fact.text, script) > 1) return undefined;
  const who = fact.people.find((p) => here.some((h) => normalizeText(h) === normalizeText(p)));
  return who ? `${who} cobra, em voz alta: ${fact.text}` : `Uma coisa no lugar onde estão, ou alguém de passagem, traz o assunto de volta: ${fact.text}`;
}

const leftBehind = (path: StoryPath): boolean => (path.away ?? 0) >= AWAY_REPLANS || path.scenes - path.lastStep >= REPLAN_AFTER;

export interface PathQuestion {
  /** Falta um capítulo, ou ninguém segue o que está aberto. */
  plan: boolean;
  /** Passos e mudanças que só a leitura da cena pode confirmar, na ordem em que são numerados. */
  asked: Array<{ milestone: string; step?: string; text: string }>;
}

export function pathQuestion(db: GameDatabase, campaignId: string, narration = ''): PathQuestion {
  const path = read(db, campaignId);
  const chapter = path.chapter;
  if (!chapter) return { plan: !inFight(db, campaignId), asked: [] };
  const open = openOf(chapter);
  const all = open.flatMap((m) => [
    ...m.steps.filter((s) => s.status === 'open' && registered(db, campaignId, s) !== 'not_yet').map((s) => ({ milestone: m.id, step: s.id, text: s.text })),
    { milestone: m.id, text: m.change },
  ]);
  // Um passo vale quando acontece, mesmo fora da ordem: entram os do marco atual e os que a cena parece tocar.
  const asked = all.filter((a) => a.milestone === open[0].id || closeness(a.text, narration) > 1).slice(0, MAX_ASKED);
  return { plan: leftBehind(path) && !inFight(db, campaignId), asked };
}

/** As perguntas que entram na mesma ida dos bastidores. */
export function pathSchema(q: PathQuestion): Record<string, unknown> {
  const numbers = q.asked.map((_, i) => i + 1);
  return {
    ...(numbers.length
      ? {
          b_serves: { type: 'string', enum: [NO_STEP, ...numbers.map(String)], description: `A qual item do CAMINHO DA HISTÓRIA serve o que os jogadores fizeram, pelas ações deles e não pelo que o mundo mostrou. ${NO_STEP}: cuidam de outro assunto, mesmo que no mesmo lugar ou com as mesmas pessoas.` },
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
            description: 'O próximo capítulo, a partir do que o grupo está fazendo e quer agora. Usa as missões, os mistérios e as consequências abertas que combinam com isso.',
            properties: {
              a_doing: { type: 'string', description: 'O que os jogadores escolheram fazer por último, em uma frase. O capítulo inteiro trata disto, e não do que eles deixaram.' },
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
                      description: 'De 1 a 4 passos que ainda faltam.',
                      items: {
                        type: 'object',
                        properties: {
                          kind: { type: 'string', enum: KINDS, description: 'lugar: chegar a ele. pessoa: encontrar alguém. item: ter algo. luta: vencer alguém. missao: concluir uma missão aberta. cena: qualquer outra coisa, como convencer, descobrir ou escolher.' },
                          target: { type: 'string', description: 'Nome exato do lugar, pessoa, item ou missão. Vazio em cena.' },
                          text: { type: 'string', description: 'O passo em uma frase curta.' },
                          when: { type: 'string', enum: ['falta_fazer', 'ja_aconteceu'], description: 'O que a história já mostrou, antes ou nesta cena, é ja_aconteceu.' },
                        },
                        required: ['kind', 'target', 'text', 'when'],
                      },
                    },
                  },
                  required: ['change', 'steps'],
                },
              },
            },
            required: ['a_doing', 'title', 'goal', 'milestones'],
          },
        }
      : {}),
  };
}

/** O que a IA lê antes de responder a essas perguntas. */
export function pathBrief(db: GameDatabase, campaignId: string, q: PathQuestion, mode: PlayMode, scene: { actions: string[]; missed: GameEvent[] } = { actions: [], missed: [] }): string[] {
  const path = read(db, campaignId);
  return [
    ...(scene.missed.length ? [`CENAS ANTERIORES AINDA NÃO ANOTADAS. Tudo abaixo vale também para elas, e a prova pode vir daqui:\n${scene.missed.map((e) => `- ${e.content.replace(/\s+/g, ' ').slice(0, 900)}`).join('\n')}`] : []),
    ...(scene.actions.length ? [`O QUE OS JOGADORES FIZERAM NESTA CENA:\n${scene.actions.map((a) => `- ${a}`).join('\n')}`] : []),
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
      const given = list(m.steps);
      const steps = given
        .filter((s) => s.when !== 'ja_aconteceu')
        .map((s, j): StoryStep => ({ id: `${i + 1}.${j + 1}`, kind: KINDS.find((k) => k === s.kind) ?? 'cena', target: clean(s.target, 80), text: clean(s.text, 200), status: 'open' }))
        // O que já é verdade não é passo, e o que já ficou impossível também não.
        .filter((s) => s.text && !['done', 'impossible'].includes(registered(db, campaignId, s) ?? ''))
        .slice(0, MAX_STEPS);
      return { id: String(i + 1), change, steps: steps.length || given.length ? steps : [{ id: `${i + 1}.1`, kind: 'cena', target: '', text: change, status: 'open' }], status: 'open' };
    })
    // Com todos os passos já dados, o marco ficou para trás.
    .filter((m) => m.change && m.steps.length > 0 && !lived.some((c) => sameText(c, m.change)))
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
  scene: { question: PathQuestion; narration: string; /** O que o servidor registrou nesta cena. */ results?: string[]; actions?: string[]; mode: PlayMode; isSecret: (text: string) => boolean }
): boolean {
  const path = read(db, campaignId);
  // Os acertos da ficha e do mapa chegaram com esta mesma resposta.
  tickRegistered(db, campaignId, path);
  const chapter = path.chapter;
  let closed = false;
  if (chapter) {
    const served = scene.question.asked[Number(answer.b_serves) - 1];
    const away = path.away ?? 0;
    if (!inFight(db, campaignId) && scene.actions?.length) {
      if (answer.b_serves === NO_STEP) path.away = away + 1;
      // A fala e o passo tratam da mesma coisa: voltaram. Só a palavra da IA aproxima, mas não apaga o afastamento.
      else if (served) path.away = scene.actions.some((a) => closeness(stepText(chapter, served), a) > 0) ? 0 : Math.max(0, away - 1);
    }
    // Vale desde o fim do capítulo anterior: a cena em que este nasceu já pode ter dado um passo dele.
    // No modo história, o trecho que o jogador conta também já aconteceu.
    const from = path.past.at(-1)?.endedAt ?? '';
    const story = [
      ...db.listStoryEvents(campaignId, 200).filter((e) => (e.type === 'narration' || e.type === 'npc_dialogue' || e.type === 'state_change' || (scene.mode === 'story' && e.type === 'player_action' && isTold(e.content))) && e.visibility === 'public' && e.createdAt >= from).map((e) => e.content),
      scene.narration,
      ...(scene.results ?? []),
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
  path.unread = [];
  const next = scene.question.plan ? readChapter(db, campaignId, answer.c_chapter, path, scene.isSecret) : undefined;
  const leaving = Boolean(path.chapter && next && leftBehind(path));
  if (leaving) path.shelved = chapterText(path.chapter!);
  else if (closed) path.shelved = undefined;
  if (closed || leaving) closeChapter(db, world, campaignId, path, scene.mode);
  if (next && !path.chapter) {
    path.chapter = { ...next, number: (path.past.at(-1)?.number ?? 0) + 1 };
    path.lastStep = path.scenes;
    path.away = 0;
  }
  save(db, campaignId, path);
  return closed || leaving;
}

/** O que o Mestre lê sobre o caminho antes de dirigir a cena. */
export function pathLines(plan: NarrativePlan, fighting: boolean): string[] {
  const path = plan.path;
  if (!path) return [];
  const lines: string[] = [];
  const away = path.away ?? 0;
  // Um objetivo à vista puxa a cena para ele. Quem mudou de rumo encontra o mundo de onde está.
  if (isAway(path)) lines.push('O grupo escolheu outro rumo, e a história é o que ele faz agora. Os lugares e as pessoas que ele deixou ficam onde estão.');
  else if (path.chapter) {
    const [now, then] = openOf(path.chapter);
    const left = now?.steps.filter((s) => s.status === 'open').map((s) => s.text) ?? [];
    lines.push(
      `Capítulo ${path.chapter.number}, "${path.chapter.title}": ${path.chapter.goal}`,
      ...(now ? [`Agora a história caminha para: ${now.change}${left.length ? ` | Falta: ${left.join('; ')}` : ''}${then ? ` | Depois: ${then.change}` : ''}. Os jogadores podem chegar lá de outro jeito, ou recusar.`] : [])
    );
    const idle = path.scenes - path.lastStep;
    if (!fighting && away === 0 && left.length && idle >= NUDGE_AFTER) lines.push(`Há ${idle} cenas nada disso avança. Nesta, chega até onde o grupo está um sinal, uma pessoa ou uma consequência que trata de "${left[0]}". Ir atrás disso é escolha dos jogadores.`);
  }
  if (!fighting) {
    const r = path.reminder;
    if (r && path.scenes - r.since < REMINDER_LASTS && (path.threads[r.text] ?? r.since) < r.since) lines.push(`Esquecido há ${path.scenes - (path.threads[r.text] ?? r.since)} cenas: "${r.text}". Nesta, alguém ou algum sinal traz o assunto de volta, no lugar onde o grupo está.`);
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
