import { contentStems } from './lexicon.js';
import type { AIGenerateResult, AIToolCall, AIToolDefinition } from './types.js';
import { normalizeText } from '../engine/transactions.js';
import { STORY_DIRECTION, type StoryOutcome } from './storyWeight.js';
import { dropSentences, findLeaks, sentences, type Secret } from './secrets.js';
import type { PastAnswer } from '../memory/record.js';
import { MOVES, NEW_PLACE, mentions, type Move } from '../world/whereabouts.js';

/** Liga cada acontecimento a quem o provocou: se essa pessoa ainda vai rolar um dado, ele não aconteceu. */
const CAUSE = { type: 'string', description: 'O nome do personagem de jogador cuja ação causa isto, ou "mundo" se aconteceria de qualquer jeito.' };

/**
 * O que o Mestre, que conhece os segredos, entrega ao narrador, que não conhece.
 * Só passa daqui o que os personagens podem perceber.
 */
const SCENE_TOOL: AIToolDefinition = {
  name: 'direct_scene',
  description:
    'Entrega a cena ao narrador. Ele NÃO conhece seus segredos e escreve só com o que estiver aqui.',
  parameters: {
    type: 'object',
    properties: {
      deal: { type: 'string', enum: ['sem_oferta', 'aceita', 'recusada', 'em_aberto'], description: 'Alguém do grupo ofereceu moedas ou objeto a outra pessoa? O que ela fez com a oferta de AGORA; as recusas de antes não contam. Quem recebe um pagamento justo por algo simples, como contar o que viu, costuma aceitar. Preço irrisório por algo valioso, ou pedir o que não é dela para vender, é recusada. Recusada ou em aberto: nada muda de mãos.' },
      beats: {
        type: 'array',
        maxItems: 3,
        description:
          'De 1 a 3 acontecimentos novos em ordem, só o que se vê, ouve ou sente: primeiro o resultado do que CADA personagem fez, pelo nome, depois a reação do mundo. Quem vai rolar um dado agora não entra aqui: a cena para antes do resultado, e basta um acontecimento do mundo. Nunca explique o motivo escondido.',
        items: {
          type: 'object',
          properties: {
            cause: CAUSE,
            text: { type: 'string', description: 'O que acontece, em até 12 palavras, sem descrever de novo a pessoa ou o lugar. O que alguém diz vai só em npcs.' },
          },
          required: ['cause', 'text'],
        },
      },
      npcs: {
        type: 'array',
        maxItems: 2,
        description: 'Até 2 NPCs que agem na cena, cada um com jeito próprio. Quem já está em beats não se repete aqui, nem quem só reagiria a uma ação que o dado ainda vai decidir.',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            cause: CAUSE,
            reaction: { type: 'string', description: 'O que faz de novo e o tom, em até 12 palavras, conforme o temperamento, o que quer e o que já viveu com o grupo.' },
            says: { type: 'string', description: 'O que afirma em voz alta. Pode ser mentira: não avise que é. Se alguém pagou por uma resposta e foi aceito, a resposta vem aqui, completa.' },
          },
          required: ['name', 'cause', 'reaction'],
        },
      },
      reveals: {
        type: 'array',
        maxItems: 1,
        description: 'Segredos que um personagem descobre DE VERDADE nesta cena, por mérito do que fez. Só escreva este campo se houver um.',
        items: {
          type: 'object',
          properties: {
            earnedBy: { type: 'string', description: 'O personagem de jogador que descobriu, ou "ninguém" se só aconteceu na frente deles.' },
            secret: { type: 'string' },
          },
          required: ['earnedBy', 'secret'],
        },
      },
      a_apart: {
        type: 'array',
        description: 'Só se os heróis se separaram: quem está em outro lugar, e onde.',
        items: { type: 'object', properties: { who: { type: 'string' }, where: { type: 'string' } }, required: ['who', 'where'] },
      },
      hook: { type: 'string', description: 'A situação em aberto que pede uma decisão, em até 12 palavras, sem perguntar o que fazem. Não escreva este campo se alguém vai rolar um dado.' },
      pace: { type: 'string', enum: ['rapido', 'normal', 'lento'], description: 'rapido em luta e fuga, lento em mistério e conversa.' },
    },
    required: ['deal', 'beats'],
  },
};

/**
 * A resposta inteira do Mestre: o que muda na mesa e a cena, em um pedido só que não pode vir pela metade.
 * As regras vêm antes, para a cena já ser escrita de acordo com elas.
 */
export const briefTool = (rules: string[], places: string[] = [], tries: Record<string, unknown> = {}, trips: Record<string, unknown> = {}): AIToolDefinition => ({
  ...SCENE_TOOL,
  parameters: {
    ...SCENE_TOOL.parameters,
    properties: {
      ...trips,
      a_place: { type: 'string', enum: [...places, NEW_PLACE], description: `Onde os heróis estão ao fim desta cena. O primeiro é onde já estavam. Quem andou, desceu ou entrou chegou, e a porta de um lugar já é esse lugar: é outro da lista ou ${NEW_PLACE}.` },
      a_new_place: { type: 'string', description: `Só com ${NEW_PLACE}: um nome curto e próprio para ele.` },
      a_moves: {
        type: 'array',
        maxItems: 3,
        description: 'Pessoas do mundo que mudaram de lugar NESTA cena. Nunca um herói. Quem não está aqui fica onde estava, mesmo que o grupo saia. Quase sempre vazio.',
        items: { type: 'object', properties: { name: { type: 'string' }, does: { type: 'string', enum: [...MOVES] }, proof: { type: 'string', description: 'A frase da ação do jogador ou de beats que mostra isso, com o nome da pessoa.' } }, required: ['name', 'does', 'proof'] },
      },
      a_rules: {
        type: 'array',
        maxItems: 6,
        description: 'O que muda na mesa. Primeiro apply_consequences para tudo que acontece com certeza: pagar, gastar, entregar, beber, queimar-se, cair. request_roll só se alguém ou algo resiste e a falha mudaria a cena. Só o que muda AGORA: o que já foi pago, entregue ou ferido em cenas anteriores não volta. Vazio se nada muda.',
        items: {
          type: 'object',
          properties: { tool: { type: 'string', enum: [...rules].sort((a, b) => Number(b === 'apply_consequences') - Number(a === 'apply_consequences')) }, args: { type: 'object', description: 'Os campos dessa ferramenta, só os necessários.' } },
          required: ['tool', 'args'],
        },
      },
      ...tries,
      ...(SCENE_TOOL.parameters.properties as object),
    },
    required: [...Object.keys(trips), 'a_place', 'a_moves', 'a_rules', ...Object.keys(tries), 'deal', 'beats'],
  },
});
/** Só a cena, para quando ela faltou. */
export const BRIEF_TOOL = SCENE_TOOL;

/** As ferramentas pedidas dentro do roteiro viram chamadas comuns, conferidas pelo servidor como sempre. */
export function rulesIn(call: AIToolCall, allowed: string[]): AIToolCall[] {
  const given = call.arguments?.a_rules;
  return objects(typeof given === 'string' ? mended(given) : given).flatMap((r, i) => {
    const args = typeof r.args === 'string' ? parsed(r.args) : r.args;
    return allowed.includes(text(r.tool)) && args && typeof args === 'object' ? [{ id: `${call.id}-${i}`, name: text(r.tool), arguments: args as Record<string, unknown> }] : [];
  });
}
/** A lista veio escrita como texto, às vezes com um colchete ou uma chave trocados: fecha o que ficou aberto e ignora o que fecha sem ter aberto. */
function mended(s: string): unknown {
  const whole = parsed(s);
  if (whole !== undefined) return Array.isArray(whole) ? whole : [whole];
  const open: string[] = [];
  let out = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted && c === '\\') out += c + (s[++i] ?? '');
    else if (c === '"') {
      quoted = !quoted;
      out += c;
    } else if (!quoted && (c === '{' || c === '[')) {
      open.push(c === '{' ? '}' : ']');
      out += c;
    } else if (!quoted && (c === '}' || c === ']')) {
      // Fecha também o que ficou aberto por dentro.
      if (open.includes(c)) for (let end = ''; end !== c; out += end) end = open.pop()!;
    } else out += c;
  }
  const fixed = parsed(out + (quoted ? '"' : '') + open.reverse().join(''));
  return Array.isArray(fixed) ? fixed : fixed ? [fixed] : [];
}
const parsed = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};

export interface SceneBrief {
  intents: Array<{ actor?: string; action?: string; modality?: string }>;
  beats: string[];
  /** Quem provocou cada acontecimento, na mesma ordem de beats. */
  causes?: string[];
  npcs: Array<{ name: string; cause?: string; reaction: string; says?: string; tell?: string }>;
  reveals: string[];
  /** Quem descobriu cada segredo, na mesma ordem. Vazio se o Mestre não disse. */
  finders?: string[];
  hook: string;
  place?: string;
  newPlace?: string;
  /** Resposta do Mestre sobre aonde cada um chegou. */
  goes?: Record<string, string>;
  /** Quem estava no lugar quando a cena começou. */
  hereBefore?: string[];
  /** Quem do mundo mudou de lugar. */
  moves?: Move[];
  /** O que o Mestre respondeu a quem perguntou sobre o passado. */
  answers?: PastAnswer[];
  /** Heróis que estão em outro lugar. */
  apart?: Array<{ who: string; where: string }>;
  pace: 'rapido' | 'normal' | 'lento';
}

/** O preço da escolha entra no roteiro como acontecimento: avisar o narrador não basta. */
export function withPrices(brief: SceneBrief, outcomes: Array<Pick<StoryOutcome, 'who' | 'price'>>): SceneBrief {
  const fresh = outcomes.filter((o) => o.price && !wasShown(o.price, brief.beats.map(contentStems)));
  return { ...brief, beats: [...brief.beats, ...fresh.map((o) => o.price!)], causes: [...(brief.causes ?? brief.beats.map(() => '')), ...fresh.map((o) => o.who)] };
}

const text = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : []);
const objects = (v: unknown) => list(v).filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object');

/** A oferta desta cena não foi aceita: nada sai da ficha de quem ofereceu. */
export const dealOff = (args: Record<string, unknown> | undefined): boolean => args?.deal === 'recusada';

export function readBrief(args: Record<string, unknown> | undefined): SceneBrief | undefined {
  if (!args) return undefined;
  const beats = list(args.beats)
    .map((b) => (b && typeof b === 'object' ? { cause: text((b as Record<string, unknown>).cause), text: text((b as Record<string, unknown>).text) } : { cause: '', text: text(b) }))
    .filter((b) => b.text)
    .slice(0, 8);
  // Segredo que ninguém procurou continua segredo.
  const found = list(args.reveals)
    .map((r) => (r && typeof r === 'object' ? { by: text((r as Record<string, unknown>).earnedBy) || 'ninguém', secret: text((r as Record<string, unknown>).secret) } : { by: '', secret: text(r) }))
    .filter((r) => r.secret && !/^(?:ningu[eé]m|mundo|none)$/i.test(r.by))
    .slice(0, 3);
  const brief: SceneBrief = {
    intents: objects(args.intents).map((i) => ({ actor: text(i.actor), action: text(i.action), modality: text(i.modality) })),
    beats: beats.map((b) => b.text),
    causes: beats.map((b) => b.cause),
    npcs: objects(args.npcs)
      .map((n) => ({ name: text(n.name), cause: text(n.cause), reaction: text(n.reaction), says: text(n.says) || undefined, tell: text(n.tell) || undefined }))
      .filter((n) => n.name)
      .slice(0, 6),
    reveals: found.map((r) => r.secret),
    finders: found.map((r) => r.by),
    hook: text(args.hook),
    place: text(args.a_place) || text(args.place) || undefined,
    newPlace: text(args.a_new_place) || undefined,
    goes: Object.fromEntries(Object.entries(args).filter(([k]) => k.startsWith('a_goes_')).map(([k, v]) => [k, text(v)])),
    hereBefore: list(args.a_here_before).map(text).filter(Boolean),
    moves: objects(args.a_moves).map((m) => ({ name: text(m.name), does: text(m.does), proof: text(m.proof) })).filter((m) => m.name && m.does),
    answers: objects(args.a_answers).map((a) => ({ who: text(a.a_who), about: text(a.b_about), basis: text(a.c_basis), text: text(a.d_answer) })).filter((a) => a.who),
    ...(Array.isArray(args.a_apart) ? { apart: objects(args.a_apart).map((a) => ({ who: text(a.who), where: text(a.where) })).filter((a) => a.who && a.where) } : {}),
    pace: args.pace === 'rapido' || args.pace === 'lento' ? args.pace : 'normal',
  };
  // Com um dado pedido, a cena pode não ter mais nada a contar: ela para antes dele.
  const rolls = typeof args.a_rules === 'string' ? /request_roll|resolve_attack/.test(args.a_rules) : objects(args.a_rules).some((r) => r.tool === 'request_roll' || r.tool === 'resolve_attack');
  return brief.beats.length > 0 || brief.npcs.length > 0 || brief.answers!.length > 0 || rolls ? brief : undefined;
}

/** Trechos { ... } completos de um texto, mesmo com chaves dentro de aspas. Um bloco cortado no meio vai até o fim. */
function jsonBlocks(draft: string): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  let depth = 0, from = 0, quoted = false;
  for (let i = 0; i < draft.length; i++) {
    const c = draft[i];
    if (depth > 0 && c === '\\') i++;
    else if (depth > 0 && c === '"') quoted = !quoted;
    else if (!quoted && c === '{' && depth++ === 0) from = i;
    else if (!quoted && c === '}' && depth > 0 && --depth === 0) out.push({ from, to: i + 1 });
  }
  return depth > 0 ? [...out, { from, to: draft.length }] : out;
}

/** Procura o roteiro em qualquer nível do que o modelo escreveu. */
function findBrief(value: unknown, depth = 0): SceneBrief | undefined {
  if (!value || typeof value !== 'object' || depth > 5) return undefined;
  const own = !Array.isArray(value) && 'beats' in value ? readBrief(value as Record<string, unknown>) : undefined;
  if (own) return own;
  for (const inner of Object.values(value)) {
    const found = findBrief(inner, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/**
 * O Mestre respondeu sem chamar o roteiro: ou escreveu a cena pronta, ou escreveu as ferramentas como texto.
 * No segundo caso só o roteiro é aproveitado; o resto é plano secreto e nunca chega ao narrador.
 */
export function briefFromDraft(draft: string, actions: string[] = []): SceneBrief {
  const blocks = jsonBlocks(draft);
  let prose = '';
  let at = 0;
  for (const b of blocks) {
    prose += draft.slice(at, b.from);
    at = b.to;
    try {
      const found = findBrief(JSON.parse(draft.slice(b.from, b.to)));
      if (found) return found;
    } catch {
      // JSON quebrado: fica de fora
    }
  }
  prose = (prose + draft.slice(at)).replace(/```\w*/g, '').trim();
  // Sobra como "update_scene: , direct_scene:" não é cena.
  const beats = blocks.length > 0 && prose.length < 120 ? actions : prose ? [prose] : actions;
  return { intents: [], beats, npcs: [], reveals: [], hook: '', pace: 'normal' };
}

export const briefFrom = (res: AIGenerateResult): SceneBrief | undefined =>
  readBrief(res.toolCalls.find((t) => t.name === BRIEF_TOOL.name)?.arguments);

/** Última porta antes do narrador: uma frase do roteiro que conta um segredo não liberado não passa. */
export function sanitizeBrief(brief: SceneBrief, secrets: Secret[], known: string[]): { brief: SceneBrief; removed: string[] } {
  const removed: string[] = [];
  const open = [...known, ...brief.reveals];
  const all = [...brief.beats, ...brief.npcs.flatMap((n) => [n.reaction, n.says ?? '', n.tell ?? '']), brief.hook];
  const hot = [...new Set(all.flatMap((s) => findLeaks(s, secrets, open).map((l) => l.secret)))];
  const clean = (s: string) => {
    const bad = findLeaks(s, secrets, open, hot).map((l) => l.sentence);
    removed.push(...bad);
    return bad.length ? dropSentences(s, bad) : s;
  };
  const kept = brief.beats.map((b, i) => ({ text: clean(b), cause: brief.causes?.[i] ?? '' })).filter((b) => b.text);
  const npcs = brief.npcs.map((n) => ({ ...n, reaction: clean(n.reaction), says: n.says && (clean(n.says) || undefined), tell: n.tell && (clean(n.tell) || undefined) }));
  return { brief: { ...brief, beats: kept.map((b) => b.text), causes: kept.map((b) => b.cause), npcs, hook: clean(brief.hook) }, removed: [...new Set(removed)] };
}

/** Só fica a revelação de quem fez por merecer: o Mestre às vezes entrega o segredo a quem só estava por perto. */
export function keepEarned(brief: SceneBrief, earned: (finder: string, secret: string) => boolean, secrets: Secret[] = [], sought: (finder: string) => boolean = () => false): SceneBrief {
  // A resposta que alguém buscou às vezes vem na cena, e não em reveals: sem isto ele pagaria por nada.
  const said = [...brief.beats.map((text, i) => ({ text, by: brief.causes?.[i] ?? '' })), ...brief.npcs.map((n) => ({ text: n.says ?? '', by: n.cause ?? '' }))];
  const answers = said.filter((s) => s.by && sought(s.by)).flatMap((s) => findLeaks(s.text, secrets).map((l) => ({ secret: l.secret.text, by: s.by })));
  const kept = [...brief.reveals.map((secret, i) => ({ secret, by: brief.finders?.[i] ?? '' })).filter((r) => earned(r.by, r.secret)), ...answers.slice(0, 1)];
  return { ...brief, reveals: kept.map((r) => r.secret), finders: kept.map((r) => r.by) };
}

/**
 * Tira do roteiro o que ainda não aconteceu: tudo o que nasce da ação de quem vai rolar um dado ou teve o pedido recusado.
 * Quem escreve a cena não recebe o desfecho, então não tem como adiantá-lo.
 */
export function withholdOutcomes(brief: SceneBrief, unsettled: string[]): SceneBrief {
  if (unsettled.length === 0) return brief;
  const first = (s: string) => normalizeText(s).split(' ')[0];
  const names = unsettled.map(first);
  // Sem a causa escrita, vale quem é citado.
  const depends = (cause: string | undefined, said: string) => {
    const words = normalizeText(cause || said).split(' ');
    return names.some((n) => words.includes(n));
  };
  const kept = brief.beats.map((text, i) => ({ text, cause: brief.causes?.[i] ?? '' })).filter((b) => !depends(b.cause, b.text));
  return {
    ...brief,
    beats: kept.map((b) => b.text),
    causes: kept.map((b) => b.cause),
    npcs: brief.npcs.filter((n) => !depends(n.cause, `${n.name} ${n.reaction}`)),
    reveals: [],
    place: undefined,
    newPlace: undefined,
    moves: undefined,
    apart: undefined,
    hook: '',
  };
}

/**
 * Tira o que o Mestre decidiu no lugar de outro: feitos de quem o jogador não mandou agir, e golpes escritos antes de o
 * dado do combate dizer se acertaram.
 */
export function dropDeeds(brief: SceneBrief, idle: string[], strikers: string[]): SceneBrief {
  const first = (s: string) => normalizeText(s).split(' ')[0];
  const byIdle = (cause = '') => idle.some((n) => normalizeText(cause).split(' ').includes(first(n)));
  const blow = (said: string) => {
    const words = contentStems(said);
    return strikers.some((n) => [...contentStems(n)].length > 0 && [...contentStems(n)].every((w) => words.has(w)));
  };
  const kept = brief.beats.map((text, i) => ({ text, cause: brief.causes?.[i] ?? '' })).filter((b) => !byIdle(b.cause) && !blow(`${b.cause} ${b.text}`));
  return { ...brief, beats: kept.map((b) => b.text), causes: kept.map((b) => b.cause), npcs: brief.npcs.filter((n) => !byIdle(n.cause) && !blow(n.name)) };
}

/** O que um NPC sabe sai pela boca dele. Contado pelo narrador ("ela sabe que..."), seria ler a mente de alguém. */
export function dropMinds(brief: SceneBrief, minds: Secret[], known: string[]): SceneBrief {
  const open = [...known, ...brief.reveals, ...brief.npcs.map((n) => n.says ?? '')];
  const clean = (s: string, who: string) => {
    const mine = minds.filter((m) => m.npc && normalizeText(who).includes(normalizeText(m.npc).split(' ')[0]));
    const bad = findLeaks(s, mine, open).map((l) => l.sentence);
    return bad.length ? dropSentences(s, bad) : s;
  };
  const kept = brief.beats.map((text, i) => ({ text: clean(text, text), cause: brief.causes?.[i] ?? '' })).filter((b) => b.text);
  return { ...brief, beats: kept.map((b) => b.text), causes: kept.map((b) => b.cause), npcs: brief.npcs.map((n) => ({ ...n, reaction: clean(n.reaction, n.name), tell: n.tell && (clean(n.tell, n.name) || undefined) })), hook: clean(brief.hook, brief.hook) };
}

/** Golpe de inimigo que o combate não resolveu não aconteceu, mesmo que o Mestre o tenha escrito. */
export function dropPhantomBlows(brief: SceneBrief, foes: string[], heroes: string[]): SceneBrief {
  const has = (said: string, names: string[]) => {
    const words = contentStems(said);
    return names.some((n) => [...contentStems(n)].length > 0 && [...contentStems(n)].every((w) => words.has(w)));
  };
  const firsts = heroes.map((h) => normalizeText(h).split(' ')[0]);
  const onHero = (said: string) => normalizeText(said).split(' ').some((w) => firsts.includes(w));
  /** "O guarda revida e atinge Teodoro" vem na conta de Teodoro, mas quem age é o guarda: ele aparece primeiro. */
  const foeActs = (said: string) => {
    const words = normalizeText(said).split(' ');
    const at = words.findIndex((w) => firsts.includes(w));
    return at > 0 && has(words.slice(0, at).join(' '), foes);
  };
  const kept = brief.beats.map((text, i) => ({ text, cause: brief.causes?.[i] ?? '' })).filter((b) => !foeActs(b.text) && (onHero(b.cause) || !(has(`${b.cause} ${b.text}`, foes) && onHero(b.text))));
  return { ...brief, beats: kept.map((b) => b.text), causes: kept.map((b) => b.cause), npcs: brief.npcs.filter((n) => !(has(n.name, foes) && onHero(n.reaction))) };
}

/** Quem ficou em outro lugar não age nesta, mesmo que o Mestre o tenha escrito de memória. O que um herói fez continua. */
export function dropAbsent(brief: SceneBrief, absent: string[], heroes: string[], places: string[] = []): SceneBrief {
  if (absent.length === 0) return brief;
  const cites = (s: string) => absent.some((n) => mentions(s, n, places));
  const names = heroes.map((h) => normalizeText(h).split(' ')[0]);
  const byHero = (cause = '') => normalizeText(cause).split(' ').some((w) => names.includes(w));
  const kept = brief.beats.map((t, i) => ({ text: t, cause: brief.causes?.[i] ?? '' })).filter((b) => !cites(b.cause) && (byHero(b.cause) || !cites(b.text)));
  return { ...brief, beats: kept.map((b) => b.text), causes: kept.map((b) => b.cause), npcs: brief.npcs.filter((n) => !cites(n.name)), hook: cites(brief.hook) ? '' : brief.hook };
}

/** Quase tudo o que o trecho diz já estava em uma das cenas anteriores. */
const wasShown = (said: string, before: Array<Set<string>>): boolean => {
  const ideas = [...contentStems(said)];
  return ideas.length >= 2 && before.some((old) => ideas.filter((w) => old.has(w)).length / ideas.length >= 0.75);
};

/** O mundo não repete a mesma coisa em toda cena. O resultado do que um jogador fez fica sempre. */
export function dropStale(brief: SceneBrief, before: string[], heroes: string[]): SceneBrief {
  const old = before.map(contentStems);
  const names = heroes.map((h) => normalizeText(h).split(' ')[0]);
  const byHero = (cause = '') => normalizeText(cause).split(' ').some((w) => names.includes(w));
  const kept = brief.beats.map((t, i) => ({ text: t, cause: brief.causes?.[i] ?? '' })).filter((b) => !b.cause || byHero(b.cause) || !wasShown(b.text, old));
  /** Fala já ouvida não volta igual. Quem foi perguntado pode repetir uma vez. */
  const heard = (n: SceneBrief['npcs'][number]) => Boolean(n.says) && before.filter((b) => sentences(n.says!).every((s) => normalizeText(b).includes(normalizeText(s)))).length >= (byHero(n.cause) ? 2 : 1);
  const npcs = brief.npcs.map((n) => (heard(n) ? { ...n, says: undefined } : n)).filter((n) => byHero(n.cause) || !wasShown(`${n.reaction} ${n.says ?? ''}`, old));
  if (kept.length + npcs.length === 0) return brief;
  return { ...brief, beats: kept.map((b) => b.text), causes: kept.map((b) => b.cause), npcs, hook: wasShown(brief.hook, old) ? '' : brief.hook };
}

/** Frases que voltaram quase iguais de uma cena anterior. */
export function repeatedSentences(narration: string, before: string[]): string[] {
  const grams = (s: string) => {
    const w = normalizeText(s).split(' ').filter(Boolean);
    return w.slice(0, Math.max(0, w.length - 3)).map((_, i) => w.slice(i, i + 4).join(' '));
  };
  const old = new Set(before.flatMap(grams));
  const whole = new Set(before.flatMap(sentences).map(normalizeText));
  return sentences(narration).filter((s) => {
    const plain = normalizeText(s);
    if (plain.split(' ').length >= 3 && whole.has(plain)) return true;
    const now = grams(s);
    return now.length >= 2 && now.filter((g) => old.has(g)).length / now.length >= 0.5;
  });
}

/** Instruções que só o narrador deve ler. Se uma delas volta no texto, a frase sai como qualquer repetição. */
export const instructionsIn = (script: string): string[] => script.split('\n').filter((line) => !/^(?:- |Termine em: )/.test(line));

/** O registro da ficha dito como na mesa: quem escreve a cena não vê números de regra, então não os copia. */
export const inWords = (line: string): string =>
  line
    .replace(/^Combate iniciado! Ordem de iniciativa: .*$/, 'A luta começa')
    .replace(/ \(d20 [^)]*\): (?:CRÍTICO! )?ACERTO \([^)]*\)/g, ' e ACERTOU um golpe')
    .replace(/ \(d20 [^)]*\): ERROU/g, ' e ERROU: a arma não chega a tocar o corpo, e ninguém se fere')
    .replace(/HP -(\d+) \((-?\d+)\/(\d+)\)/g, (_, lost, now, max) => (Number(now) <= 0 ? 'cai com o ferimento' : Number(lost) * 3 >= Number(max) ? 'leva um ferimento grave, que não mata, e continua de pé' : 'leva um ferimento leve e continua de pé'))
    .replace(/HP \+\d+ \([^)]*\)/g, 'recupera parte das forças')
    .replace(/HP -?\d+\/\d+/g, 'morre')
    .replace(/PE -\d+ \([^)]*\)/g, 'gasta energia')
    .replace(/PE \+\d+ \([^)]*\)/g, 'recupera energia')
    .replace(/Ouro -(\d+) \([^)]*\)/g, 'entrega $1 moedas')
    .replace(/Ouro \+(\d+) \([^)]*\)/g, 'recebe $1 moedas')
    .replace(/\+Condição: /g, 'fica ')
    .replace(/-Condição: ([^,.]+)/g, 'não está mais $1')
    .replace(/\+Item: /g, 'fica com ')
    .replace(/-Item: ([^,(]+?)(?: \(x(\d+)\))? \(resta (\d+)\)/g, (_, item, n, rest) => `usa ou entrega ${n ?? 1} de ${item}, e ainda tem ${rest}`)
    .replace(/-Item: /g, 'já não tem ');

/** Frases que mostram a ficha: siglas e contas do jogo nunca são fala de narrador. */
export const sheetTalk = (narration: string): string[] =>
  sentences(narration).filter((s) => /(?<![\p{L}])(?:HP|PV|PE|XP|CD|\d?d20)(?![\p{L}])|\(-?\d+\/\d+\)|pontos? de (?:vida|energia|experiência)|(?<![\p{L}])(?:na|da|sua) ficha(?![\p{L}])/u.test(s));

/** O roteiro em linguagem de narrador. `waiting`: quem ainda vai rolar e o que tentou. */
export function briefLines(brief: SceneBrief, results: string[], refused: string[], silent: string[] = [], waiting: string[] = [], rolled = false, blow = false): string {
  const pace = { rapido: 'Ritmo rápido: frases curtas, de 50 a 80 palavras.', normal: 'Ritmo normal: de 70 a 120 palavras.', lento: 'Ritmo lento, de 90 a 150 palavras: deixe o detalhe e o silêncio trabalharem.' }[brief.pace];
  return [
    '[ROTEIRO DA CENA]',
    ...(brief.beats.length ? [`O que acontece, em ordem:\n${brief.beats.map((b) => `- ${b}`).join('\n')}`] : []),
    ...(brief.npcs.length
      ? [
          `NPCs em cena:\n${brief.npcs
            .map((n) => `- ${n.name}: ${n.reaction}${n.says ? ` Afirma: ${n.says}` : ''}${n.tell ? ` Sinal visível, sem explicar: ${n.tell}` : ''}`)
            .join('\n')}`,
        ]
      : []),
    ...(brief.reveals.length ? [`Os personagens descobrem agora:\n${brief.reveals.map((r) => `- ${r}`).join('\n')}`] : []),
    ...(results.length ? [`RESULTADO OFICIAL (vale mais que o roteiro; cada linha aparece na cena com a causa, sem números):\n${results.map((r) => `- ${inWords(r)}`).join('\n')}`] : []),
    ...(refused.length ? [`NÃO ACONTECEU (o servidor recusou):\n${refused.map((r) => `- ${inWords(r)}`).join('\n')}`] : []),
    ...(rolled ? ['O dado já caiu e a tentativa já foi contada: comece pelo resultado, sem contar de novo o lugar nem o que levou até ele.'] : []),
    ...(blow ? ['Tamanho: de quatro a seis frases, de 60 a 100 palavras, com a arma, o chão, o som e o rosto de quem recebeu o golpe ou escapou. Outro movimento e outra parte do corpo, diferentes das cenas anteriores. Conte apenas os golpes do resultado oficial.'] : []),
    ...(brief.hook ? [`Termine em: ${brief.hook}`] : []),
    ...(waiting.length
      ? [`AINDA NÃO ACONTECEU, o dado vai decidir:\n${waiting.map((w) => `- ${w}`).join('\n')}\nA cena termina antes do contato: mostre o lugar e como os outros reagem ao primeiro movimento. O leitor ainda não sabe se dará certo, e o texto não comenta isso.`]
      : []),
    waiting.length ? 'Cena curta: de 30 a 50 palavras.' : blow ? '' : pace,
    ...(silent.length ? [`${silent.join(' e ')} não agiu: não escreva o que faz, olha, pensa ou sente.`] : []),
    'Escreva agora a narração, e só ela.',
  ].join('\n');
}

/** Ficha, dado e roteiro saem da mesma resposta: pedidos separados decidiam finais diferentes para a mesma ação. */
const direction = (rule: string) => `[DIREÇÃO] Decida uma vez só, em uma única chamada de ${SCENE_TOOL.name}. Em a_rules, as ferramentas que a situação exige. Em beats, a cena que elas produzem: nada ganho, perdido, pago ou ferido em um só dos dois. Dano só quando algo machuca o corpo nesta cena, nunca por ver, ouvir, achar ou temer.
${rule}
A cena anda: cada acontecimento muda algo. O que o jogador fez tem resultado concreto: a marca achada tem forma, o obstáculo atacado cede, racha ou mostra por que resiste, e quem andou chegou. Imagem, gesto, fala e ameaça que as últimas cenas já mostraram não voltam iguais: aproxime, transforme ou encerre.
Seja breve: cada campo com o mínimo de palavras.`;
export const DIRECT_NOW = direction(
  'O que é certo acontece sem dado e vai para a ficha. Atacar alguém sempre pede dado. Por dinheiro ninguém arrisca a vida, trai os seus nem entrega o que ama: a pessoa recusa do jeito dela. Quem vai rolar um dado agora fica fora de beats, npcs, reveals e hook: isso só se decide depois do dado.'
);
/** No modo história não há dado a esperar. */
export const DIRECT_STORY = direction(STORY_DIRECTION);
export const SCRIPT_MISSING = `[ROTEIRO] Falta entregar a cena. Chame ${BRIEF_TOOL.name} agora, de acordo com os resultados acima.`;
