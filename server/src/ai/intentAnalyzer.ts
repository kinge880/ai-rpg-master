import type { Character, GameEvent } from '@rpg/shared';
import { normalizeText } from '../engine/transactions.js';

export type IntentKind =
  | 'direct_action'
  | 'negated'
  | 'hypothetical'
  | 'social_or_bluff'
  | 'ambiguous';

export type IntentAction = 'attack' | 'leap' | 'steal' | 'social' | 'examine' | 'move' | 'item' | 'magic' | 'rest' | 'other';
/** done: está fazendo. Os demais não aconteceram, então nada pode ser executado por causa deles. */
export type IntentModality = 'done' | 'negated' | 'aborted' | 'conditional' | 'hypothetical' | 'question' | 'bluff';

/** Um passo da fala do jogador, com o que ele faz, em quem e se está mesmo fazendo. */
export interface StructuredIntent {
  actor?: string;
  action: IntentAction;
  target?: string;
  modality: IntentModality;
  condition?: string;
  /** 0 a 1. Abaixo de 0.7, a leitura do Mestre pesa mais que a do servidor. */
  certainty: number;
  text: string;
}

export interface AnalyzedIntent {
  intents: StructuredIntent[];
  kind: IntentKind;
  hasPhysicalRisk: boolean;
  needsSkillCheck: boolean;
  needsClarification: boolean;
  isCompound: boolean;
  isHostileAttack: boolean;
  isPrivateAction: boolean;
  exceedsActionEconomy: boolean;
  steps: string[];
}

const PT_NUMBERS: Record<string, number> = {
  um: 1, uma: 1, dois: 2, duas: 2, tres: 3, três: 3, quatro: 4, cinco: 5,
  seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12,
  treze: 13, quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16,
  dezessete: 17, dezoito: 18, dezenove: 19, vinte: 20,
};

/**
 * Extrai altura de queda em metros (dígitos, decimais como 9,5 / 2.5 ou por extenso).
 * Retorna null se não houver altura informada — nunca inventa um valor padrão.
 */
export function parseFallHeightMeters(text: string): number | null {
  const withoutQuotes = text.replace(/["“”][^"“”]*["“”]/g, ' ');
  const decMatch = withoutQuotes.match(/(\d+(?:[.,]\d+)?)\s*(?:m\b|metros?)/i);
  if (decMatch) {
    const val = Number(decMatch[1].replace(',', '.'));
    return Number.isFinite(val) && val > 0 ? val : null;
  }
  const wordMatch = withoutQuotes
    .toLowerCase()
    .match(/\b(um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|quatorze|catorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte)\s+metros?\b/i);
  if (wordMatch) {
    const key = wordMatch[1].toLowerCase();
    return PT_NUMBERS[key] ?? null;
  }
  return null;
}

const ACTIONS: Array<[IntentAction, RegExp]> = [
  ['attack', /(?<![\p{L}])(?:atac[oa]r?|atacamos|atac[áa]-l[oa]s?|atacando|golpe(?:i[oa]|amos|ar|ando)|dispar(?:[oa]r?|ando)|esfaque(?:i[oa]|ar)|embosc[oa]r?|apunhal[oa]r?|mat(?:o|ar|[áa]-l[oa]s?)|cort[oa]\s+(?:o|a)|decepo|degol[oa]|(?:dou|acerto|desfiro)\s+(?:um|uma|o|dois|duas)\s+(?:soco|golpe|chute|espadada|facada|flechada|tiro)|(?:fa[çc]o|desfiro|dou)\s+(?:dois|duas|2)\s+(?:ataques|golpes|tiros)|lan[çc]o\s+(?:um\s+)?(?:ataque|golpe|feiti[çc]o\s+ofensivo)|parto\s+para\s+cima|(?:atiro|jogo|arremesso|lan[çc]o)\s+(?:um|uma|o|a|minha|meu)\s+(?:flecha|dardo|adaga|faca|lan[çc]a|machado)(?=\s+(?:n[oa]s?|em|contra)\s)(?!\s+n[oa]\s+(?:ch[ãa]o|po[çc]o|rio|lago|mesa|[áa]gua|parede|porta)))(?![\p{L}])/iu],
  ['leap', /(?<![\p{L}])(?:me\s+jog(?:o|ar)|me\s+atir(?:o|ar)|pul(?:o|a|ar|ando)|salt(?:o|a|ar|ando)|despenco|atirar-se)(?![\p{L}])/iu],
  ['steal', /(?<![\p{L}])(?:furt|roub|surrupi|bato\s+a\s+carteira)/iu],
  ['social', /(?<![\p{L}])(?:convenc|persuad|amea[çc]|intimid|engan|negoci|pe[çc]o|pergunt|digo|falo|conto|grito|converso|cumpriment|mint[oa])/iu],
  ['magic', /(?<![\p{L}])(?:conjur|invoc|lan[çc]o\s+(?:um|uma|o|a)?\s*(?:magia|feiti[çc]o|bola\s+de\s+fogo))/iu],
  ['item', /(?<![\p{L}])(?:beb|tomo|us[oa]|peg[oa]|guard[oa]|entreg|d[áo]u|compr|vend|acend|equip|sac[oa])/iu],
  ['rest', /(?<![\p{L}])(?:descans|acamp|durm|dorm|repous)/iu],
  ['examine', /(?<![\p{L}])(?:examin|investig|procur|vasculh|olh|observ|escut|ou[çc]|percep|leio|estud)/iu],
  ['move', /(?<![\p{L}])(?:corr|and[oa]|vou|v[ãa]o|entr|sai[oa]|sub|des[çc]|avan[çc]|sig[oa]|aproxim|fuj|volt|escal|atravess)/iu],
];

const NOT_DONE = /(?<![\p{L}])(?:n[ãa]o|nem|nunca|jamais|sem)\s+(?:(?:vou|quero|pretendo|irei|posso|ouso|me|o|a|os|as|lhe|mais|nem)\s+)*$/iu;
const STOPPED = /(?<![\p{L}])(?:antes\s+de|quase|(?:desist|recus|evit|deix|hesit)[\p{L}]*\s+(?:(?:de|em)\s+)?|a\s+ponto\s+de|prestes\s+a)\s*(?:me\s+|o\s+|a\s+)?$/iu;
const WEIGHING = /(?<![\p{L}])(?:parece\s+que|ser[aá]\s+que|e\s+se|talvez|supondo|hipoteticamente|imagin[eo]|penso\s+em|pensando\s+em|cogito|algu[eé]m|ele|ela|eles|elas)(?![\p{L}])/iu;
const FEIGNED = /(?<![\p{L}])(?:finj[oa]|fingir|fingindo|blef[oa]|mint[oa]|simul[oa]|amea[çc][oa]r?|convenc\w*|persuad\w*)(?![\p{L}])/iu;
const IDIOM = /(?<![\p{L}])(?:pul[oa]|salt[oa])\s+(?:de\s+(?:alegria|felicidade|susto)|da\s+cama|corda)(?![\p{L}])/iu;
/** Quem impede, pede ou proíbe fala do ato de outra pessoa. */
const PREVENTED = /(?<![\p{L}])(?:impe[çc]o|pro[íi]bo|seguro|pe[çc]o|imploro|convenço|mando|digo)\s.*(?:de|(?:para|pra)\s+n[ãa]o)\s+(?:me\s+|o\s+|a\s+)?$/iu;
const READY = /(?<![\p{L}])(?:pront[oa]s?|preparad[oa]s?|dispost[oa]s?)\s+(?:para|pra|a)\s*$/iu;
const HALTED = /(?<![\p{L}])(?:paro|me\s+seguro|me\s+contenho|recuo|desisto|mudo\s+de\s+ideia|volto\s+atr[áa]s)(?![\p{L}])/iu;

/** O verbo cortado por "paro antes de atacá-lo" não aconteceu, mesmo estando escrito. */
function modalityOf(clause: string, verbAt: number, whole: string): IntentModality {
  const before = clause.slice(0, verbAt);
  if (STOPPED.test(before)) return 'aborted';
  if (PREVENTED.test(before)) return 'negated';
  if (READY.test(before)) return 'conditional';
  if (NOT_DONE.test(before)) return 'negated';
  if (FEIGNED.test(before)) return 'bluff';
  if (/^\s*(?:se|caso)\s/iu.test(clause)) return 'conditional';
  if (WEIGHING.test(before)) return 'hypothetical';
  if (/\?\s*$/.test(whole)) return 'question';
  return 'done';
}

const HARMFUL: IntentAction[] = ['attack', 'leap', 'steal'];
const TARGET = /^[^,.;!?]*?(?<![\p{L}])(?:contra|n[oa]s?|a[os]?|[oa]s?|uma?|pel[oa]|do|da|em)\s+((?!(?:o|a|os|as|um|uma|minha?|meu)\s)[\p{L}-]{3,}(?:\s+(?:de|da|do|das|dos)\s+[\p{L}-]+)?)/iu;

/** Separa a fala em passos e diz, para cada um, o que é, em quem e se foi mesmo declarado. */
export function readIntents(text: string, actor?: string): StructuredIntent[] {
  const unquoted = text.replace(/["“”][^"“”]*["“”]/g, ' ').replace(/\s+/g, ' ').trim();
  const out: StructuredIntent[] = [];
  let pending: string | undefined;
  for (const phrase of unquoted.match(/[^.;!?]+[.;!?]*/g) ?? []) {
    for (const clause of phrase.split(/\s*,\s*|\s+(?=(?:mas|por[ée]m|e\s+(?:depois|ent[ãa]o|em\s+seguida)|depois|ent[ãa]o)\s)/iu).map((c) => c.trim()).filter((c) => c.length > 2)) {
      let plain = false;
      for (const [action, re] of ACTIONS) {
        for (const m of clause.matchAll(new RegExp(re, 'giu'))) {
          if (action === 'leap' && IDIOM.test(clause)) continue;
          const harmful = HARMFUL.includes(action);
          // "o guarda" e "a procura" são coisas, não ações.
          if (!harmful && (plain || /(?<![\p{L}])(?:[oa]s?|d[oae]s?|n[oa]s?|aos?|uma?|pel[oa])\s+$/iu.test(clause.slice(0, m.index)))) continue;
          if (!harmful) plain = true;
          let modality = modalityOf(clause, m.index, phrase);
          const condition = modality === 'conditional' ? clause : pending;
          if (modality === 'done' && condition) modality = 'conditional';
          out.push({
            ...(actor ? { actor } : {}),
            action,
            target: clause.slice(m.index + m[0].replace(/\s+[oa]$/i, '').length).match(TARGET)?.[1],
            modality,
            ...(condition ? { condition } : {}),
            certainty: /(?<![\p{L}])(?:acho|quero|queria|gostaria|tento|tentar|talvez)(?![\p{L}])/iu.test(clause) ? 0.6 : 0.9,
            text: clause,
          });
        }
      }
      // "Se ele sacar a arma, eu ataco": o resto da frase depende da condição.
      if (/^(?:se|caso)\s/iu.test(clause)) pending = clause;
      // "Corro para atacar o guarda, mas paro": a última ação violenta não chegou a acontecer.
      if (HALTED.test(clause)) {
        const last = [...out].reverse().find((i) => i.modality === 'done' && HARMFUL.includes(i.action) && i.text !== clause);
        if (last && /^(?:mas|por[ée]m)\s/iu.test(clause)) last.modality = 'aborted';
      }
    }
    pending = undefined;
  }
  return out;
}

/** O Mestre leu a mesma fala. Ele só corrige o servidor quando diz que algo NÃO aconteceu e o servidor não tinha certeza. */
export function reconcileIntents(
  server: StructuredIntent[],
  master: Array<{ actor?: string; action?: string; modality?: string }>
): { intents: StructuredIntent[]; disagreements: string[] } {
  const disagreements: string[] = [];
  const intents = server.map((i) => {
    if (i.modality !== 'done' || !HARMFUL.includes(i.action)) return i;
    const read = master.find((m) => m.action === i.action && (!m.actor || !i.actor || normalizeText(m.actor) === normalizeText(i.actor)));
    if (!read?.modality || read.modality === 'done' || read.modality === i.modality) return i;
    disagreements.push(`${i.actor ?? 'Jogador'}: servidor leu "${i.action}" como feito, Mestre leu como ${read.modality}.`);
    return i.certainty < 0.7 ? { ...i, modality: read.modality as IntentModality } : i;
  });
  return { intents, disagreements };
}

/**
 * Analisa a intenção real do jogador evitando falsos positivos em negações,
 * hipóteses, observações de terceiros, falas citadas, blefes e ações compostas.
 */
export function analyzeIntent(text: string, _currentScene = ''): AnalyzedIntent {
  const clean = text.trim();
  const unquoted = clean.replace(/["“”][^"“”]*["“”]/g, ' ').trim();
  const lower = unquoted.toLowerCase();
  const intents = readIntents(clean);
  const did = (action: IntentAction) => intents.some((i) => i.action === action && i.modality === 'done');
  /** Só há negação da fala inteira quando nada mais foi feito. */
  const nothingDone = intents.length > 0 && intents.every((i) => i.modality !== 'done');

  // 1. Negação explícita ("Eu não vou pular no poço", "recuso saltar", "evito cair", "não ataco o guarda")
  const isNegated = nothingDone
    ? intents.some((i) => i.modality === 'negated' || i.modality === 'aborted')
    : intents.length === 0 &&
      /\b(?:n[aã]o\s+(?:vou|quero|pretendo|irei|entro|pulo|salto|fa[çc]o)|nunca\s+(?:vou|pularia)|recuso|evito|desisto\s+de)\b/i.test(lower);

  // 2. Hipótese, pergunta ou observação de terceiros ("Parece que alguém pulou", "e se eu pulasse", "talvez")
  const isHypothetical =
    (nothingDone && intents.every((i) => ['hypothetical', 'question', 'conditional'].includes(i.modality))) ||
    /\b(?:parece\s+que|ser[aá]\s+que|e\s+se\b|supondo|hipoteticamente|imagine\s+se|algu[eé]m\s+pulou|ele\s+pulou|ela\s+pulou)\b/i.test(lower);

  // 3. Ação social / blefe ("finjo que vou pular", "minto com voz fria", "convencer meu companheiro a pular", "ameaço")
  const isSocialOrBluff =
    /\b(?:finjo|fingir|blef[oa]|mint[oa]|mentir|disfar[çc][oa]|invent[oa]\s+uma\s+(?:desculpa|hist[óo]ria)|convenc[eo]r?|persuad[io]r?|amea[çc][oa]r?|intimid[oa]r?|engan[oa]r?)\b/i.test(
      lower
    );

  // 4. Ações compostas ("corro até a parede, tento agarrar a saliência e depois puxo minha espada")
  const rawSteps = clean
    .split(/\s*(?:,\s*(?:e\s+)?(?:depois|em\s+seguida|ent[aã]o)?|\be\s+depois\b|\bem\s+seguida\b|\bent[aã]o\b)\s*/i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);
  const isCompound = rawSteps.length >= 2;

  // 5. Risco físico direto de queda/salto (excluindo mergulho em água, arremesso de objeto e investida em inimigo)
  const isDiveInWater = /\b(?:mergulh[oa]r?)\b/i.test(lower) && /\b(?:lago|rio|cisterna|[áa]gua|mar|fonte|po[çc]a)\b/i.test(lower);
  const isObjectThrow =
    /\b(?:arremess[oa]|atir[oa]|jog[oa]|lan[çc]o)\s+(?:uma?\s+|o\s+|a\s+)?(?:pedra|tocha|adaga|faca|corda|moeda|objeto|frasco|garrafa)\b/i.test(
      lower
    );
  const isEnemyCharge =
    /\b(?:investida|lan[çc]o\s+(?:contra|para\s+cima)|avan[çc]o\s+(?:contra|sobre)|parto\s+para\s+cima)\b/i.test(
      lower
    );
  const parsedHeight = parseFallHeightMeters(unquoted);
  const isExplicitLowJump = parsedHeight !== null && parsedHeight < 3;

  // "Salto o balcão": passar por cima de um obstáculo, não cair de algum lugar.
  const isVault = parsedHeight === null && /\b(?:pulo|salto)\s+(?:por\s+cima\s+d|sobre\s+|[oa]s?\s)/i.test(lower);

  const mentionsRisk =
    !isVault &&
    !isDiveInWater &&
    !isObjectThrow &&
    !isEnemyCharge &&
    !isExplicitLowJump &&
    (/\b(?:me\s+jogo|pulo|pular|salto|saltar|sem\s+a?\s*corda|despenco|atirar-se)\b/i.test(lower) ||
      (/\b(?:po[çc]o|precip[ií]cio|telhado|muralha|penhasco|andaime|parapeito|muro|abismo)\b/i.test(lower) &&
        /\b(?:jogo|pulo|pular|salto|saltar|cair|caindo|sem\s+corda|solto)\b/i.test(lower)));

  const leaps = intents.filter((i) => i.action === 'leap');
  const hasPhysicalRisk =
    mentionsRisk && !IDIOM.test(lower) && !isNegated && !isHypothetical && !isSocialOrBluff && (leaps.length === 0 ? !intents.some((i) => i.modality === 'aborted') : did('leap'));

  // 6. Perícia ou ação incerta
  const needsSkillCheck =
    isSocialOrBluff ||
    /\b(?:examin|investig|procur|vasculh|escal|sub|des[çc]|furtiv|escond|arromb|destranc|convenc|persuad|intimid|ment|cur|trat|feriment|sangr|perceb|escut|ouv|rastre|identific|agarr)[a-záéíóúãõç]*\b/i.test(
      lower
    );

  // 7. Ambiguidade (frases curtas genéricas sem alvo/local explícito)
  const wordCount = clean.split(/\s+/).filter(Boolean).length;
  const needsClarification =
    !isNegated &&
    !isHypothetical &&
    !isSocialOrBluff &&
    !intents.some((i) => HARMFUL.includes(i.action) && i.target) &&
    wordCount <= 6 &&
    (/\b(?:outra pessoa|algu[eé]m|algo|isso|aquilo|pra l[aá]|vou l[aá]|saio|volto)\b/i.test(lower) ||
      /^(?:eu\s+)?(?:procuro|olho|vou|saio|entro)\b/i.test(lower)) &&
    !/\b(?:superf[ií]cie|fundo|corredor|vila|pra[çc]a|taverna|corda|lanterna|ferimento|len[çc]o)\b/i.test(
      lower
    );

  const kind: IntentKind = isNegated
    ? 'negated'
    : isHypothetical
    ? 'hypothetical'
    : isSocialOrBluff
    ? 'social_or_bluff'
    : needsClarification
    ? 'ambiguous'
    : 'direct_action';

  const cutsInanimate =
    /\bcort[oa]\s+(?:a|o|um|uma)?\s*(?:corda|pano|tecido|galho|cip[óo]|papel|p[ãa]o|fruta|cabelo)\b/i.test(
      lower
    );

  const isHostileAttack = !cutsInanimate && did('attack');

  const isPrivateAction =
    !isNegated &&
    !isHypothetical &&
    /\b(?:furt|roub[oa]|bato\s+a\s+carteira|surrupi|sem\s+ningu[eé]m\s+ver|em\s+segredo|às\s+escondidas|disfar[çc]adamente|escond[oa]-me)\b/i.test(
      lower
    );

  // Detecta excesso de economia de ações (ex: dois ataques + poção + esconder no mesmo turno)
  const mainActionMatches = lower.match(
    /\b(?:atac[oa]|golpei[oa]|dispar[oa]|conjur[oa]|lan[çc]o\s+magia|beb[oa]\s+(?:a\s+)?po[çc][aã]o|tom[oa]\s+(?:a\s+)?po[çc][aã]o|us[oa]\s+(?:a\s+)?po[çc][aã]o|escond[oa])\b/g
  );
  const repeatsAttack = /\b(?:dois|2|duas|outro)\s+(?:ataques?|golpes?|tiros?)\b/i.test(lower);
  const exceedsActionEconomy =
    !isNegated && !isHypothetical && (repeatsAttack || (mainActionMatches?.length ?? 0) >= 3);

  return {
    intents,
    kind,
    hasPhysicalRisk,
    needsSkillCheck,
    needsClarification,
    isCompound,
    isHostileAttack,
    isPrivateAction,
    exceedsActionEconomy,
    steps: isCompound ? rawSteps : [clean],
  };
}

/**
 * Converte a análise estruturada em diretrizes objetivas para o turno do Mestre.
 */
export function analyzeTurnDirectives(params: {
  recentActions: GameEvent[];
  characters: Character[];
  currentScene: string;
}): string[] {
  let lastNarrationIdx = -1;
  for (let i = params.recentActions.length - 1; i >= 0; i--) {
    if (params.recentActions[i].type === 'narration') {
      lastNarrationIdx = i;
      break;
    }
  }
  const roundActions = params.recentActions
    .slice(lastNarrationIdx + 1)
    .filter((e) => e.type === 'player_action');

  const actionsToAnalyze =
    roundActions.length > 0
      ? roundActions
      : [...params.recentActions].reverse().filter((e) => e.type === 'player_action').slice(0, 1);

  if (actionsToAnalyze.length === 0) return [];

  const directives: string[] = [];
  for (const action of actionsToAnalyze) {
    const actor = action.actorName || 'Jogador';
    const text = action.content.trim();
    const intent = analyzeIntent(text, params.currentScene);

    if (intent.kind === 'negated') {
      directives.push(
        `[INTENÇÃO NEGADA] (${actor}): O jogador afirmou que NÃO fará essa ação ("${text}"). Respeite a recusa e NÃO execute o perigo nem mova o personagem.`
      );
      continue;
    }

    if (intent.kind === 'hypothetical' && !intent.intents.some((i) => i.modality === 'conditional')) {
      directives.push(
        `[OBSERVAÇÃO / HIPÓTESE] (${actor}): O jogador fez uma observação ou hipótese ("${text}"), não uma ação física própria. Responda à observação sem aplicar dano nem mover o personagem.`
      );
    }

    const unfinished = intent.intents.filter((i) => ['aborted', 'negated', 'conditional'].includes(i.modality) && i.action !== 'other');
    for (const i of intent.kind === 'hypothetical' ? unfinished.filter((u) => u.modality === 'conditional').slice(-1) : unfinished.slice(0, 3)) {
      directives.push(
        i.modality === 'conditional'
          ? `[AÇÃO CONDICIONAL] (${actor}): "${i.text}" só acontece se a condição "${i.condition}" se cumprir nesta cena. Sem ela, o personagem apenas está preparado.`
          : `[AÇÃO NÃO REALIZADA] (${actor}): em "${i.text}", o jogador disse que NÃO completa essa parte. Narre só o que ele fez até ali, sem golpe, queda, teste ou dano por causa dela.`
      );
    }

    if (intent.kind === 'social_or_bluff') {
      directives.push(
        `[AÇÃO SOCIAL / BLEFE] (${actor}): O jogador está tentando convencer, intimidar ou blefar ("${text}"), NÃO se jogando de verdade. Peça teste social via \`request_roll\` (Persuasão, Dissimulação ou Intimidação) se houver resistência.`
      );
    }

    if (intent.hasPhysicalRisk) {
      directives.push(
        `[ALERTA DE PERIGO FÍSICO] (${actor}): O jogador realizou uma ação fisicamente perigosa/imprudente (ex: queda ou salto sem proteção). Você DEVE chamar a tool \`resolve_hazard\` (para quedas, use \`hazardType: "fall"\` com \`heightMeters\` realista, ex: 10m = 3d6 de dano) ou \`request_roll\` (Reflexos/Acrobacia). NUNCA minimize uma queda de vários metros nem diga que foi "curta" sem aplicar dano/condições reais.`
      );
    }

    if (intent.needsSkillCheck && intent.kind !== 'social_or_bluff') {
      directives.push(
        `[ALERTA D20 LITE] (${actor}): A ação envolve uma perícia ou risco incerto. Avalie se exige teste via \`request_roll\` (CD 10 Fácil, 13 Normal, 16 Difícil) usando o atributo/perícia da ficha do personagem. Valorize a classe e os equipamentos do personagem.`
      );
    }

    if (/\b(?:descans|acamp|dorm|repous)[a-záéíóúãõç]*\b/i.test(text)) {
      directives.push(
        `[DESCANSO] (${actor}): Se a ação é parar para descansar e o lugar permite, chame \`rest\` (short ou long) antes de narrar. Se não permite, mostre o que impede.`
      );
    }

    if (intent.isHostileAttack) {
      directives.push(
        `[COMBATE HOSTIL DETECTADO] (${actor}): O jogador declarou um ataque hostil. Use \`resolve_attack\` ou \`start_combat\` para garantir que o combate formal, iniciativa e PV estejam registrados no servidor.`
      );
    }

    if (intent.isPrivateAction) {
      directives.push(
        `[AÇÃO PRIVADA / FURTIVA] (${actor}): Esta ação deve permanecer restrita ao jogador autor. Use \`send_whisper\` para revelar o resultado apenas ao personagem, SEM expor detalhes furtivos na narração pública dos demais jogadores.`
      );
    }

    if (intent.exceedsActionEconomy) {
      directives.push(
        `[ECONOMIA DE AÇÕES EXCEDIDA] (${actor}): O jogador tentou executar múltiplas ações principais no mesmo turno. Aplique no máximo 1 ação principal, 1 bônus e 1 movimento; informe claramente o que ficou para o próximo turno sem conceder ações extras.`
      );
    }

    if (intent.isCompound) {
      directives.push(
        `[AÇÃO COMPOSTA (${intent.steps.length} passos)] (${actor}): "${intent.steps.join('" -> "')}". Resolva passo a passo em ordem; se um passo intermediário exigir teste (\`request_roll\`), pause após solicitar o teste antes de concluir os passos dependentes.`
      );
    }

    if (intent.needsClarification) {
      directives.push(
        `[ALERTA DE INTENÇÃO AMBÍGUA] (${actor}): A fala "${text}" pode ser interpretada de mais de uma forma no contexto atual (${params.currentScene}). NÃO presuma um deslocamento drástico (como abandonar o local ou subir de volta à superfície) por conta própria. Peça um esclarecimento breve e imersivo dentro da cena antes de mover o personagem.`
      );
    }
  }

  return directives;
}
