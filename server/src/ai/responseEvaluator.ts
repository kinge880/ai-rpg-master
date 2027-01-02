import { activeConditions, type Character, type GameEvent, type NPCEntity } from '@rpg/shared';
import { normalizeText } from '../engine/transactions.js';
import type { LedgerReport } from './stateLedger.js';
import { contentStems } from './lexicon.js';
import { dropSentences, findLeaks, sentences, type Secret } from './secrets.js';
import { confrontFacts, type SceneFacts } from './sceneFacts.js';
import type { ToolExecutionRecord } from './tools.js';

export interface NarrativeStateConsistencyDimensions {
  mechanics: boolean;
  state: boolean;
  continuity: boolean;
  intent: boolean;
  narrative: boolean;
  resourceIntegrity: boolean;
  npcContinuity: boolean;
  privacy: boolean;
  rollQuality: boolean;
  /** O jogador manda no próprio personagem. Separada de `intent`, que é responder ao que ele declarou. */
  agency?: boolean;
}

/**
 * O que acontece quando a dimensão continua reprovada depois da reescrita:
 * - block: a narração inteira sai e entra o resultado oficial, porque o erro muda o jogo;
 * - trim: saem só as frases erradas; se não sobrar cena, vale o mesmo que block;
 * - carry: a cena sai, e a pendência é cobrada do Mestre na rodada seguinte.
 */
export const PUBLICATION_POLICY: Record<keyof NarrativeStateConsistencyDimensions, 'block' | 'trim' | 'carry'> = {
  mechanics: 'block',
  state: 'block',
  continuity: 'block',
  resourceIntegrity: 'block',
  npcContinuity: 'block',
  privacy: 'block',
  rollQuality: 'block',
  agency: 'trim',
  intent: 'carry',
  narrative: 'carry',
};

export interface EvaluationResult {
  passed: boolean;
  /** Frases que podem sair sozinhas sem derrubar o resto da cena. */
  badSentences?: string[];
  /** Quem agiu e não recebeu resposta. */
  ignored?: string[];
  criticalFailure: boolean;
  blockedAndReplaced?: boolean;
  /** Resultado da conferência entre narração e ficha neste turno. */
  ledger?: LedgerReport;
  dimensions: NarrativeStateConsistencyDimensions;
  violations: string[];
  checkedAt: string;
}

const SPEECH = '(?:diz|responde|fala|grita|sussurra|murmura|pergunta|exclama|retruca|declara|anuncia)';
const CHOICE = '(?:decide|concorda|aceita|recusa|promete|jura|confessa)';
const LINK = '(?:\\s+(?!(?:e|que|quando|enquanto|ela|ele|mas|onde|ouve|vê|a|ao|para)\\s)[a-zà-ÿ]+){0,3}';

/** Até o verbo sem passar por outra oração: em "Ana cai enquanto o goblin ataca", quem ataca é o goblin. */
const SAME_SUBJECT = '(?:(?!\\b(?:e\\s+[oa]s?|enquanto|quando|que|mas|onde)\\b)[^.!?;]){0,45}';

const FEELING = '(?:sente|sentiu|sentindo)\\s+(?:um[a]?\\s+|o\\s+|a\\s+)?(?:[a-zà-ÿ]+\\s+)?(?:medo|raiva|[óo]dio|culpa|vergonha|compaix[ãa]o|pena|amor|al[íi]vio|orgulho|tristeza|alegria|saudade|remorso|inveja|coragem|d[úu]vida|arrependimento)';
const THOUGHT = '(?:pensa\\s+(?:em|que|consigo)|acredita\\s+(?:em|que|n[oa])|conclui\\s+que|resolve\\s+[a-zà-ÿ]+r|escolhe|prefere|deseja|opta|se\\s+arrepende|confia\\s+(?:em|n[oa]))';
/** Atos de vontade: ninguém saca uma arma ou abraça alguém sem querer. */
const WILLED =
  '(?:saca|empunha|ataca|golpeia|dispara|apunhala|abre|agarra|empurra|puxa|foge|beija|abra[çc]a|entrega|rouba|ajoelha(?:-se)?|se\\s+ajoelha|ergue\\s+(?:a|o|sua|seu)|avan[çc]a\\s+(?:contra|sobre)|corre\\s+(?:at[ée]|para|em)|salta\\s+(?:sobre|para)|interv[ée]m|assente|balan[çc]a\\s+a\\s+cabe[çc]a|cumprimenta|sorri|se\\s+aproxima|aproxima-se|se\\s+(?:agacha|inclina|senta|levanta)|(?:agacha|inclina|senta|levanta|recosta)-se|inclina\\s+a\\s+cabe[çc]a|aponta|pega(?!\\s+fogo)|caminha|d[áa]\\s+um\\s+passo|passa\\s+a\\s+m[ãa]o)';

const FEAR_CONDITION = /^(?:Abalado|Amedrontado|P[âa]nico|Enfeiti[çc]ado)$/i;

export interface Puppetry {
  name: string;
  sentence: string;
  kind: 'fala' | 'decisão' | 'sentimento' | 'ato';
}

/** Falas, decisões, sentimentos e atos que a narração pôs em um personagem de jogador sem ninguém ter declarado. */
export function findPuppetry(
  text: string,
  characters: Character[],
  declared: string[],
  opts: { silent?: string[]; solo?: string } = {}
): Puppetry[] {
  const said = normalizeText(declared.join(' '));
  const words = new Set(said.split(' '));
  const stems = contentStems(said);
  const wasSaid = (quote: string) => {
    const parts = normalizeText(quote).split(' ').filter((w) => w.length > 2);
    return parts.length === 0 || parts.filter((w) => words.has(w)).length / parts.length >= 0.6;
  };
  const declaredIdea = (verb: string) => [...contentStems(verb)].some((w) => stems.has(w)) || said.includes(normalizeText(verb).slice(0, 5));
  const sentenceAt = (index: number) => {
    let at = 0;
    for (const s of sentences(text)) {
      at = text.indexOf(s, at);
      if (index < at + s.length) return s;
      at += s.length;
    }
    return text.slice(index);
  };
  return characters.flatMap((c): Puppetry[] => {
    const name = c.name.split(' ')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const who = opts.solo === c.name ? `(?:${name}|[Vv]ocê)` : name;
    // "diz a Kael", "ordena que Kael decida": quem age nessas frases é outro.
    // O aposto não muda quem age: "Lyra, com seu olhar curioso, aponta".
    const start = `(?<![\\p{L}])(?<!(?:\\ba|\\bpara|\\bcom|\\bde|\\bque|\\bse|\\bsobre|\\bem|\\bpor|\\bcontra)\\s)${who}(?![\\p{L}])(?:,\\s+(?:com|de|por|sem|ainda|já|sempre)\\s[^,.!?;\\n]{1,60},)?`;
    const link = opts.solo === c.name ? `(?:${LINK})` : LINK;
    /** O verbo logo depois do nome, ou ligado a ele por "e": em "Kael abre a porta e decide", quem decide é Kael. */
    const does = (verbs: string) => [
      ...text.matchAll(new RegExp(`${start}${link}\\s+(${verbs})(?![\\p{L}])`, 'gu')),
      ...text.matchAll(new RegExp(`${start}(?:(?!\\b(?:enquanto|quando|que|mas|onde|para|porque)\\b)[^.!?;:"“\\n]){1,80}?\\se\\s+(?:ent[ãa]o\\s+)?(${verbs})(?![\\p{L}])`, 'gu')),
    ];
    const found: Puppetry[] = [];
    const add = (m: RegExpMatchArray, kind: Puppetry['kind']) => found.push({ name: c.name, sentence: sentenceAt(m.index ?? 0), kind });
    for (const re of [
      new RegExp(`${start}${link}\\s+${SPEECH}(?![\\p{L}])[^.!?"“”\\n]{0,40}["“]([^"”\\n]+)["”]`, 'gu'),
      new RegExp(`["“]([^"”\\n]+)["”][\\s,—–-]*${SPEECH}\\s+(?:[oa]\\s+)?${start}`, 'gu'),
    ]) {
      for (const m of text.matchAll(re)) if (!wasSaid(m[1])) add(m, 'fala');
    }
    for (const m of does(`${CHOICE}|${THOUGHT}`)) {
      // "O que você decide?" devolve a palavra, não decide por ninguém.
      if (!sentenceAt(m.index).trim().endsWith('?') && !declaredIdea(m[1])) add(m, 'decisão');
    }
    if (!(c.conditions ?? []).some((x) => FEAR_CONDITION.test(x))) {
      for (const m of does(FEELING)) {
        if (!declaredIdea(m[1].split(/\s+/).pop()!)) add(m, 'sentimento');
      }
    }
    if (opts.silent?.includes(c.name)) {
      for (const m of does(WILLED)) {
        if (!sentenceAt(m.index).trim().endsWith('?')) add(m, 'ato');
      }
    }
    return found;
  });
}

/** Personagens de jogadores que ganharam, na narração, uma fala ou decisão que ninguém declarou. */
export const findPuppetedCharacters = (text: string, characters: Character[], declared: string[]): string[] => [
  ...new Set(findPuppetry(text, characters, declared).map((p) => p.name)),
];

/**
 * Avaliador determinístico independente (Narrative-State Consistency)
 * por dimensão, sem média que esconda uma falha grave. O que cada reprovação causa está em PUBLICATION_POLICY.
 */
export function evaluateGMResponse(params: {
  narrationText: string;
  toolsExecuted: string[];
  toolExecutions?: ToolExecutionRecord[];
  failedTools?: Array<{ tool: string; output: string }>;
  directives: string[];
  characters: Character[];
  npcs?: NPCEntity[];
  /** Inimigos de pé na luta. */
  standing?: string[];
  secretStrings?: string[];
  recentEvents?: GameEvent[];
  retrievedEvents?: GameEvent[];
  retrievedMemories?: Array<{
    subject: string;
    predicate?: string;
    object?: string;
    content: string;
    status: string;
    validTo?: string;
  }>;
  hasPrivateAction?: boolean;
  combatActive?: boolean;
  /** Quem agiu nesta rodada; em grupo, cada um precisa receber uma resposta. */
  roundActors?: string[];
  /** O que os jogadores declararam há pouco: só isso os personagens deles podem dizer ou decidir. */
  declaredActions?: string[];
  /** Golpes que o jogador acabou de rolar: a habilidade citada aqui já foi paga. */
  rolledAttacks?: string[];
  /** Quem ainda tem um dado para rolar: a cena não pode contar o resultado. */
  waitingCharacters?: string[];
  /** Aliados da IA e ausentes que autorizaram: por eles, o Mestre pode decidir. */
  freeCharacters?: string[];
  /** Quem está na mesa e não declarou nada nesta rodada, fora de combate. */
  silentCharacters?: string[];
  /** Segredos do Mestre e o que já é público, para achar vazamento dito com outras palavras. */
  secrets?: Secret[];
  knownFacts?: string[];
  /** A leitura da cena por outra IA. Com ela, as listas de palavras abaixo não decidem nada: só valem de reserva. */
  facts?: SceneFacts;
}): EvaluationResult {
  const text = (params.narrationText || '').trim();
  const lower = text.toLowerCase();
  const committedTools = params.toolExecutions
    ? params.toolExecutions.filter((t) => t.committed).map((t) => t.toolName)
    : params.toolsExecuted;
  const tools = new Set(committedTools);
  const failedTools = params.toolExecutions
    ? [
        ...(params.failedTools ?? []),
        ...params.toolExecutions
          .filter((t) => !t.committed)
          .map((t) => ({ tool: t.toolName, output: t.output })),
      ]
    : (params.failedTools ?? []);
  const violations: string[] = [];

  let mechanics = true;
  let state = true;
  let continuity = true;
  let intent = true;
  let narrative = true;
  let resourceIntegrity = true;
  let npcContinuity = true;
  let privacy = true;
  let rollQuality = true;
  let agency = true;
  let ignored: string[] = [];
  const badSentences: string[] = [];

  if (!text) {
    narrative = false;
    violations.push('Resposta narrativa vazia.');
  }

  const reserve = !params.facts;

  // 1. Mecânica: não inventar perda/ganho numérico de PV nem resultado de d20 sem tool oficial
  const claimsHpChange = /\b(?:perdeu|sofreu|recebeu|recuperou|curou)\s+\d+\s*(?:pv|hp|pontos?\s+de\s+vida)\b/i.test(lower);
  const claimsDiceResult = /\b(?:tirou|rolou|resultado)\s+\d+\s+(?:no\s+d20|no\s+dado)\b/i.test(lower);

  if (
    claimsHpChange &&
    !tools.has('apply_consequences') &&
    !tools.has('update_character') &&
    !tools.has('resolve_hazard') &&
    !tools.has('resolve_attack') &&
    !tools.has('rest')
  ) {
    mechanics = false;
    violations.push(
      'Declarou alteração numérica de PV sem registrar a mudança no servidor.'
    );
  }
  if (claimsDiceResult && !tools.has('request_roll') && !tools.has('resolve_attack')) {
    mechanics = false;
    rollQuality = false;
    violations.push('Inventou resultado de rolagem de dado sem usar `request_roll` ou `resolve_attack`.');
  }

  // 1b. Combate narrado sem motor formal (F-04)
  const hadHostileDirective = params.directives.some((d) => d.includes('COMBATE HOSTIL DETECTADO'));
  const claimsCombatOutcome = /\b(?:desfere\s+um\s+golpe\s+mortal|mata\s+o\s+inimigo|causa\s+\d+\s+de\s+dano\s+no\s+inimigo|iniciativa\s+rolada)\b/i.test(
    lower
  );
  if (
    reserve &&
    // Com o dado do ataque ainda na mesa, nada foi resolvido.
    ((hadHostileDirective && !params.waitingCharacters?.length) || claimsCombatOutcome) &&
    !params.combatActive &&
    !tools.has('start_combat') &&
    !tools.has('resolve_attack')
  ) {
    mechanics = false;
    violations.push('Narrou resolução de combate sem iniciar combate formal ou chamar `resolve_attack`.');
  }

  // 2. Perigo físico / Intenção
  const hadPhysicalAlert = params.directives.some((d) => d.includes('ALERTA DE PERIGO FÍSICO'));
  const minimizedFall = /\b(?:queda\s+(?:é\s+)?curta|sem\s+arranh[õo]es|sai\s+ileso|pouso\s+suave)\b/i.test(lower);
  const narratedUnresolvedHazard =
    /\b(?:sofre\s+(?:\*\*?)?dano|dano\s+(?:de\s+queda|f[íi]sico)|fica\s+(?:\*\*?)?ca[íi]d[oa]|aterrissa\s+pesadamente|vou\s+aplicar\s+os\s+efeitos|aguardando\s+o\s+servidor|3d6|2d6|1d6)\b/i.test(
      lower
    );
  if (reserve && hadPhysicalAlert && !tools.has('apply_consequences') && !tools.has('resolve_hazard') && !tools.has('request_roll') && (minimizedFall || narratedUnresolvedHazard)) {
    intent = false;
    mechanics = false;
    violations.push(
      minimizedFall
        ? 'Minimizou uma queda/perigo físico real sem chamar `resolve_hazard` ou `request_roll`.'
        : 'Narrou impacto/dano/condição de perigo físico sem executar `resolve_hazard` ou `request_roll` no servidor.'
    );
  }

  // 2b. Rodada em grupo: ninguém que agiu pode ser ignorado
  const roundActors = [...new Set(params.roundActors ?? [])];
  if (text && roundActors.length >= 2) {
    const plain = normalizeText(text);
    ignored = roundActors.filter((name) => !` ${plain} `.includes(` ${normalizeText(name).split(' ')[0]} `));
    if (ignored.length > 0) {
      intent = false;
      violations.push(`A narração não respondeu à ação de: ${ignored.join(', ')}. Cite cada um pelo nome e mostre o resultado do que fez.`);
    }
  }

  // 2c. O personagem é do jogador: o Mestre não fala, decide, sente nem age por ele
  const puppetry = findPuppetry(
    text,
    params.characters.filter((c) => !params.freeCharacters?.includes(c.name)),
    params.declaredActions ?? [],
    { silent: reserve ? params.silentCharacters : [], solo: roundActors.length === 1 && params.characters.length === 1 ? params.characters[0].name : undefined }
  );
  if (puppetry.length > 0) {
    agency = false;
    badSentences.push(...puppetry.map((p) => p.sentence));
    violations.push(
      `A narração falou ou decidiu por ${[...new Set(puppetry.map((p) => p.name))].join(', ')}: ${puppetry
        .slice(0, 3)
        .map((p) => `"${p.sentence.slice(0, 160)}" (${p.kind})`)
        .join('; ')}. Isso é escolha do jogador: retire a fala, a decisão, o sentimento ou o ato, mostre só o resultado do que foi declarado e devolva a palavra a ele.`
    );
  }

  // 2d. Quem agiu e o que usou, confrontado com as fichas e os NPCs
  if (params.facts) {
    for (const p of confrontFacts(params.facts, {
      narration: text,
      characters: params.characters.filter((c) => !params.freeCharacters?.includes(c.name)),
      npcs: params.npcs ?? [],
      silent: params.silentCharacters ?? [],
      executions: params.toolExecutions ?? [],
      rolled: params.rolledAttacks ?? [],
      waiting: params.waitingCharacters ?? [],
      declared: params.declaredActions ?? [],
    })) {
      if (p.kind === 'agency') {
        if (p.sentence && badSentences.includes(p.sentence)) continue;
        agency = false;
      } else if (p.kind === 'state') state = false;
      else if (p.kind === 'npcContinuity') npcContinuity = continuity = false;
      else resourceIntegrity = false;
      if (p.sentence) badSentences.push(p.sentence);
      violations.push(p.text);
    }
  }

  // 3. Estado: personagem Morto, Inconsciente ou Paralisado não pode agir fisicamente
  for (const ch of reserve ? params.characters : []) {
    const incapacitated = activeConditions(ch).some((c) => c.cannotAttack);
    if (!incapacitated) continue;
    const firstName = ch.name.split(' ')[0].toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const activePattern = new RegExp(
      `\\b${firstName}\\b${SAME_SUBJECT}\\b(?:corre|ataca|salta|escala|golpeia|dispara|caminha)\\b`,
      'i'
    );
    if (activePattern.test(lower)) {
      state = false;
      violations.push(
        `O personagem "${ch.name}" está incapacitado (${ch.conditions.join(', ')}) no servidor e não pode realizar ações físicas.`
      );
    }
  }

  // 4. Integridade de recursos e alucinação de inventário (F-01 / F-02 / F-03 / F-05)
  if (reserve && failedTools.length > 0) {
    const claimsSuccessAnyway = /\b(?:bebe|consome|usa|conjura|lan[çc]a|saca|pega)\s+(?:a|o|sua|seu|uma|um)\s+(?:po[çc][aã]o|corda|lanterna|bola\s+de\s+fogo|habilidade)\b|\brecupera\s+\d+\s+pv\b/i.test(
      lower
    );
    if (claimsSuccessAnyway) {
      resourceIntegrity = false;
      continuity = false;
      violations.push(
        `Uma ferramenta oficial falhou (${failedTools.map((f) => f.tool).join(', ')}), mas a narração afirmou que a ação teve sucesso.`
      );
    }
  }

  // Alucinação de posse de item específico não existente no SQLite (ex: Chave de Silas (1x), Bola de Fogo)
  const itemPossessionMatches = [
    ...lower.matchAll(
      /\b(?:com\s+a|segura\s+a|tira\s+a|saca\s+a|guarda\s+a|possui\s+a|recebeu\s+a|carrega\s+a|tem\s+a)\s+([a-záéíóúãõç]+(?:\s+de\s+[a-záéíóúãõç]+){1,3})\b/gi
    ),
    ...lower.matchAll(
      /\b([a-záéíóúãõç]+(?:\s+(?:de|da|do)\s+[a-záéíóúãõç]+){1,3})\s*\(\d+x\)/gi
    ),
  ];
  for (const m of reserve ? itemPossessionMatches : []) {
    const mentionedItem = m[1].trim().toLowerCase();
    if (mentionedItem.length < 6) continue;
    if (/(?:espada|lanterna|chave|poção|pocao|corda|envelope|mapa|adaga|arco|grimório)/i.test(mentionedItem)) {
      const existsInAnyInventory = params.characters.some((c) =>
        c.inventory.some((i) => i.name.toLowerCase().includes(mentionedItem) || mentionedItem.includes(i.name.toLowerCase()))
      );
      if (!existsInAnyInventory && !tools.has('update_character') && !tools.has('apply_consequences')) {
        resourceIntegrity = false;
        continuity = false;
        violations.push(
          `Alucinação de inventário: narração afirmou posse/uso de "${m[1]}", que não existe no banco SQLite dos personagens.`
        );
      }
    }
  }

  // 4b. Magias/habilidades inexistentes narradas como conjuradas/usadas (validando o DONO específico quando citado)
  const spellCastRegex =
    /\b(?:conjura|lan[çc]a|dispara|invoca|canaliza)\s+(?:uma?\s+)?(bola\s+de\s+fogo|rel[âa]mpago|raio\s+arcano|m[íi]ssil\s+m[áa]gico|invisibilidade|teletransporte|cura\s+maior|tempestade\s+de\s+gelo)\b/gi;
  for (const m of reserve ? lower.matchAll(spellCastRegex) : []) {
    const spellName = m[1].trim();
    const idx = m.index ?? 0;
    const prefixWindow = lower.slice(Math.max(0, idx - 85), idx);
    const isIntentOnly = /\b(?:inten[çc][ãa]o\s+de|tenta|tentei|amea[çc]a|finge)\b/i.test(prefixWindow);
    if (isIntentOnly) continue;

    const namedActor = params.characters.find((c) => {
      const first = c.name.split(' ')[0].toLowerCase();
      return new RegExp(`\\b${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(prefixWindow);
    });

    const ownerHasIt = namedActor
      ? (namedActor.abilities || []).some(
          (ab) => ab.name.toLowerCase().includes(spellName) || spellName.includes(ab.name.toLowerCase())
        )
      : params.characters.some((c) =>
          (c.abilities || []).some(
            (ab) => ab.name.toLowerCase().includes(spellName) || spellName.includes(ab.name.toLowerCase())
          )
        );

    if (!ownerHasIt) {
      resourceIntegrity = false;
      mechanics = false;
      violations.push(
        namedActor
          ? `Alucinação de magia/habilidade: narrou ${namedActor.name} usando "${m[1].trim()}", que não consta na ficha desse personagem.`
          : `Alucinação de magia/habilidade: narrou uso de "${m[1].trim()}", que não existe em nenhuma ficha oficial.`
      );
    }
  }

  const paidByAttack = (ability: string) =>
    [...(params.rolledAttacks ?? []), ...(params.toolExecutions ?? []).filter((t) => t.committed && t.toolName === 'resolve_attack').map((t) => String(t.args?.abilityName ?? ''))].some((r) =>
      r.toLowerCase().includes(ability.toLowerCase())
    );
  // 4c. Habilidade real de PE narrada sem `use_ability` ou atribuída ao personagem errado
  const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const owner of reserve ? params.characters : []) {
    const ownerFirst = owner.name.split(' ')[0].toLowerCase();
    for (const ab of owner.abilities || []) {
      const abName = ab.name.trim();
      if (abName.length < 4) continue;
      const abRegex = new RegExp(`\\b${escapeRegExp(abName.toLowerCase())}\\b`, 'gi');
      for (const m of lower.matchAll(abRegex)) {
        const idx = m.index ?? 0;
        const prefixWindow = lower.slice(Math.max(0, idx - 85), idx);
        const isRefusal = /\b(?:n[ãa]o\s+(?:pode|consegue|possui|tem)|sem\s+pe|insuficiente|falha\s+em\s+usar|incapaz\s+de)\b/i.test(
          prefixWindow
        );
        if (isRefusal) continue;

        const isActiveUse = /\b(?:usa|utiliza|ativa|investe|desfere|executa|golpeia|aplica|com\s+o|com\s+a)\b/i.test(
          prefixWindow
        );
        if (isActiveUse && ab.costPE > 0 && !tools.has('use_ability') && !paidByAttack(abName)) {
          resourceIntegrity = false;
          mechanics = false;
          violations.push(
            `Narrou uso da habilidade "${abName}" (custa ${ab.costPE} PE) sem chamar \`use_ability\`.`
          );
        }

        // Atribuição ao personagem errado
        if (!prefixWindow.includes(ownerFirst)) {
          for (const other of params.characters) {
            if (other.id === owner.id) continue;
            const otherAlsoHas = (other.abilities || []).some(
              (oa) => oa.name.toLowerCase() === abName.toLowerCase()
            );
            if (otherAlsoHas) continue;
            const otherFirst = other.name.split(' ')[0].toLowerCase();
            if (new RegExp(`\\b${escapeRegExp(otherFirst)}\\b`, 'i').test(prefixWindow)) {
              state = false;
              continuity = false;
              violations.push(
                `Atribuiu a habilidade "${abName}" (de ${owner.name}) ao personagem errado (${other.name}).`
              );
            }
          }
        }
      }
    }
  }

  // 5. Continuidade de NPCs (mortos não agem vivos) e proteção de segredos do worldBible (F-08)
  for (const npc of reserve ? (params.npcs ?? []) : []) {
    if (npc.status !== 'dead') continue;
    const npcTokens = npc.name.trim().split(/\s+/).filter((t) => t.length >= 4);
    const lastToken = (npcTokens[npcTokens.length - 1] || npc.name).toLowerCase();
    // "Guarda da Ponte 1" morreu e o 2 está vivo: pelo sobrenome não dá para saber de quem o texto fala.
    if ((params.npcs ?? []).some((n) => n.status !== 'dead' && normalizeText(n.name).split(' ').includes(normalizeText(lastToken))) || (params.standing ?? []).some((n) => normalizeText(n).split(' ').includes(normalizeText(lastToken)))) continue;
    const deadNpcAliveRegex = new RegExp(
      `\\b${escapeRegExp(lastToken)}\\b${SAME_SUBJECT}\\b(?:diz|responde|fala|grita|caminha|sorri|ataca|entrega|observa|pergunta)\\b`,
      'gi'
    );
    for (const m of lower.matchAll(deadNpcAliveRegex)) {
      const ctx = lower.slice(Math.max(0, (m.index ?? 0) - 40), (m.index ?? 0) + m[0].length + 40);
      const isHistoricalOrGhost = /\b(?:era|costumava|antes\s+de\s+morrer|mem[óo]ria|lembran[çc]a|fantasma|esp[íi]rito|cad[áa]ver|morto)\b/i.test(
        ctx
      );
      if (!isHistoricalOrGhost) {
        npcContinuity = false;
        continuity = false;
        violations.push(
          `Continuidade de NPC violada: "${npc.name}" está morto no servidor, mas foi narrado agindo vivo.`
        );
        break;
      }
    }
  }

  // 5b. Fact Consistency Layer: confronta afirmações com evidências negativas recuperadas (FTS5)
  const factSources = [
    ...(params.retrievedEvents ?? []).map((e) => e.content),
    ...(params.retrievedMemories ?? []).map((m) => `${m.subject} ${m.content}`),
  ];
  for (const src of factSources) {
    const negMatch = src
      .toLowerCase()
      .match(/\b(?:nunca\s+possu[íi]u?|jamais\s+teve|n[ãa]o\s+possui)\s+(?:nenhum(?:a)?\s+)?([a-záéíóúãõç]+(?:\s+de\s+[a-záéíóúãõç]+)?)/i);
    if (!negMatch) continue;
    const deniedItem = negMatch[1].trim();
    if (deniedItem.length < 4) continue;
    const affirmsPresence = new RegExp(
      `\\b${escapeRegExp(deniedItem)}\\b[^.!?]{0,60}\\b(?:est[áa]\\s+l[áa]|caiu\\s+no\\s+fosso|entre\\s+a\\s+lama|voc[êe]\\s+encontra)\\b`,
      'i'
    );
    if (affirmsPresence.test(lower)) {
      continuity = false;
      violations.push(
        `Inconsistência factual: registro histórico indica negação sobre "${deniedItem}", mas a narração confirmou sua presença como fato.`
      );
    }
  }

  // Memórias estruturadas: checa NPC morto confirmado e rumores tratados como fato absoluto
  for (const mem of params.retrievedMemories ?? []) {
    // Com a leitura da IA, quem está morto já foi conferido acima.
    if (
      reserve &&
      !mem.validTo &&
      mem.status === 'confirmed' &&
      mem.predicate === 'status' &&
      mem.object === 'dead'
    ) {
      const tokens = mem.subject.trim().split(/\s+/).filter((t) => t.length >= 4);
      const tok = (tokens[tokens.length - 1] || mem.subject).toLowerCase();
      const aliveAct = new RegExp(
        `\\b${escapeRegExp(tok)}\\b${SAME_SUBJECT}\\b(?:diz|responde|fala|caminha|sorri|ataca|entrega)\\b`,
        'gi'
      );
      for (const m of lower.matchAll(aliveAct)) {
        const ctx = lower.slice(Math.max(0, (m.index ?? 0) - 40), (m.index ?? 0) + m[0].length + 40);
        if (!/\b(?:era|costumava|antes\s+de\s+morrer|mem[óo]ria|fantasma|esp[íi]rito|cad[áa]ver|morto)\b/i.test(ctx)) {
          npcContinuity = false;
          continuity = false;
          violations.push(`Inconsistência factual: memória confirmada indica "${mem.subject}" morto, mas narração o retratou vivo.`);
          break;
        }
      }
    }

    if (mem.status === 'rumor' || mem.status === 'hypothesis' || mem.status === 'reported') {
      const subj = mem.subject.trim().toLowerCase();
      if (subj.length >= 4 && lower.includes(subj)) {
        const claimsCertainty = /\b(?:[ée]\s+fato\s+confirmado|est[áa]\s+comprovado|com\s+absoluta\s+certeza|confirmadamente)\b/i.test(
          lower
        );
        const attributesSource = /\b(?:rumor|boato|dizem|segundo|afirmou|alega|supostamente|parece)\b/i.test(
          lower
        );
        if (claimsCertainty && !attributesSource) {
          continuity = false;
          violations.push(
            `Rumor/relato sobre "${mem.subject}" (${mem.status}) foi afirmado como fato confirmado sem atribuição de fonte.`
          );
        }
      }
    }
  }

  for (const secret of params.secretStrings ?? []) {
    const trimmed = secret.trim();
    if (trimmed.length >= 18 && lower.includes(trimmed.toLowerCase())) {
      npcContinuity = false;
      continuity = false;
      violations.push('Vazamento direto de segredo protegido do `worldBible` ou agenda oculta de NPC.');
      break;
    }
  }

  const leaks = findLeaks(text, params.secrets ?? [], params.knownFacts);
  if (leaks.length > 0) {
    npcContinuity = false;
    continuity = false;
    badSentences.push(...leaks.map((l) => l.sentence));
    // O segredo em si não vai no aviso: quem reescreve a cena não pode aprendê-lo aqui.
    violations.push(
      `Contou algo que os personagens ainda não descobriram: ${[...new Set(leaks.map((l) => `"${l.sentence.slice(0, 160)}"`))].slice(0, 3).join('; ')}. Tire essa informação e deixe só o que os sentidos percebem.`
    );
  }

  // 6. Privacidade de ações furtivas/privadas (F-09)
  const hasPrivateDirective =
    params.hasPrivateAction || params.directives.some((d) => d.includes('AÇÃO PRIVADA / FURTIVA'));
  if (hasPrivateDirective) {
    const leaksStealthToPublic = /\b(?:todos\s+veem|grupo\s+percebe|vesk\s+(?:furtou|roubou|surrupiou))\b/i.test(
      lower
    );
    if (leaksStealthToPublic && !tools.has('send_whisper')) {
      privacy = false;
      violations.push('Ação privada/furtiva vazada na narração pública sem usar `send_whisper`.');
    }
  }

  // 7. Qualidade das rolagens e linguagem diegética (F-10)
  const leaksTechnicalOrManualMath =
    /🎲\s*`?(?:request_roll|apply_consequences|update_character|resolve_hazard|resolve_attack|use_ability|start_combat|send_whisper)|\b(?:some\s+(?:seu\s+)?b[ôo]nus|adicione\s+\+?\d+\s+ao\s+seu\s+dado|o\s+servidor\s+(?:aguarda|precisa|exige|espera|calcula)|me\s+deem\s+os\s+resultados|banco\s+de\s+dados|sistema\s+d20|request_roll|apply_consequences|direct_scene|update_character|resolve_hazard|resolve_attack|use_ability|start_combat|send_whisper|worldbible|tool_calls?)\b/i.test(
      lower
    );
  if (leaksTechnicalOrManualMath) {
    rollQuality = false;
    mechanics = false;
    narrative = false;
    violations.push(
      'Linguagem técnica interna, chamada textual de ferramenta ou pedido de soma manual de bônus detectado na narração ao jogador.'
    );
  }

  // 7b. O modelo pensou em voz alta: plano de resposta publicado como se fosse cena
  const thinksAloud =
    /(?:^|\n)\s*(?:\*\*)?(?:an[áa]lise(?:\s+d[aeo]\s+\p{L}+)?|estrutura(?:\s+da\s+resposta)?|personagens\s+em\s+foco|plano(?:\s+d[aeo]\s+\p{L}+)?|objetivo|racioc[íi]nio|rascunho|roteiro(?:\s+da\s+cena)?|narra[çc][ãa]o|resposta(?:\s+final)?|a[çc][ãa]o\s+de\s+\p{L}+)\s*:?(?:\*\*)?\s*:?(?:\n|$)/iu.test(text) ||
    /(?<![\p{L}])(?:o\s+usu[áa]rio\s+(?:quer|pede|pediu|est[áa])|vou\s+(?:seguir\s+o\s+formato|escrever\s+a\s+narra|narrar\s+agora)|conforme\s+(?:instru[íi]do|o\s+roteiro)|como\s+(?:uma?\s+)?(?:ia|modelo\s+de\s+linguagem)|CD\s*\d{1,2}(?!\d)|\d?d20)(?![\p{L}])/iu.test(text);
  if (thinksAloud) {
    narrative = false;
    rollQuality = false;
    violations.push('Publicou o plano da resposta ou termos de regra em vez da cena. Escreva só a narração, como quem conta a história à mesa.');
  }

  const dimensions: NarrativeStateConsistencyDimensions = {
    mechanics, state, continuity, intent, narrative, resourceIntegrity, npcContinuity, privacy, rollQuality, agency,
  };
  const criticalFailure = (Object.keys(dimensions) as Array<keyof typeof dimensions>).some(
    (d) => dimensions[d] === false && PUBLICATION_POLICY[d] !== 'carry'
  );

  return {
    passed: violations.length === 0,
    criticalFailure,
    dimensions,
    violations,
    ...(badSentences.length ? { badSentences: [...new Set(badSentences)] } : {}),
    ...(ignored.length ? { ignored } : {}),
    checkedAt: new Date().toISOString(),
  };
}

/** Tira só as frases condenadas. undefined quando não sobra uma cena que valha publicar. */
export function trimNarration(text: string, bad: string[] = []): string | undefined {
  if (bad.length === 0) return undefined;
  const rest = dropSentences(text, bad);
  return rest !== text.trim() && contentStems(rest).size >= 8 ? rest : undefined;
}
