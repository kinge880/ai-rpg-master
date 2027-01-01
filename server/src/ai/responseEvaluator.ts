import type { Character, GameEvent, NPCEntity } from '@rpg/shared';
import { normalizeText } from '../engine/transactions.js';
import type { LedgerReport } from './stateLedger.js';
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
}

export interface EvaluationResult {
  passed: boolean;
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

/** Personagens de jogadores que ganharam, na narração, uma fala ou decisão que ninguém declarou. */
export function findPuppetedCharacters(text: string, characters: Character[], declared: string[]): string[] {
  const said = normalizeText(declared.join(' '));
  const words = new Set(said.split(' '));
  const wasSaid = (quote: string) => {
    const parts = normalizeText(quote).split(' ').filter((w) => w.length > 2);
    return parts.length === 0 || parts.filter((w) => words.has(w)).length / parts.length >= 0.6;
  };
  return characters
    .filter((c) => {
      const name = c.name.split(' ')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const start = `(?<![\\p{L}])${name}(?![\\p{L}])`;
      const speech = [
        new RegExp(`${start}${LINK}\\s+${SPEECH}(?![\\p{L}])[^.!?"“”\\n]{0,40}["“]([^"”\\n]+)["”]`, 'gu'),
        new RegExp(`["“]([^"”\\n]+)["”][\\s,—–-]*${SPEECH}\\s+(?:[oa]\\s+)?${start}`, 'gu'),
      ];
      if (speech.some((re) => [...text.matchAll(re)].some((m) => !wasSaid(m[1])))) return true;
      const choices = text.matchAll(new RegExp(`${start}${LINK}\\s+(${CHOICE})(?![\\p{L}])`, 'gu'));
      return [...choices].some((m) => !said.includes(normalizeText(m[1]).slice(0, 5)));
    })
    .map((c) => c.name);
}

/**
 * Avaliador determinístico independente (Narrative-State Consistency)
 * em 8 dimensões reais sem mascaramento por média.
 */
export function evaluateGMResponse(params: {
  narrationText: string;
  toolsExecuted: string[];
  toolExecutions?: ToolExecutionRecord[];
  failedTools?: Array<{ tool: string; output: string }>;
  directives: string[];
  characters: Character[];
  npcs?: NPCEntity[];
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
  /** Aliados da IA e ausentes que autorizaram: por eles, o Mestre pode decidir. */
  freeCharacters?: string[];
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

  if (!text) {
    narrative = false;
    violations.push('Resposta narrativa vazia.');
  }

  // 1. Mecânica: não inventar perda/ganho numérico de PV nem resultado de d20 sem tool oficial
  const claimsHpChange = /\b(?:perdeu|sofreu|recebeu|recuperou|curou)\s+\d+\s*(?:pv|hp|pontos?\s+de\s+vida)\b/i.test(lower);
  const claimsDiceResult = /\b(?:tirou|rolou|resultado)\s+\d+\s+(?:no\s+d20|no\s+dado)\b/i.test(lower);

  if (
    claimsHpChange &&
    !tools.has('update_character') &&
    !tools.has('resolve_hazard') &&
    !tools.has('resolve_attack') &&
    !tools.has('rest')
  ) {
    mechanics = false;
    violations.push(
      'Declarou alteração numérica de PV sem chamar `update_character`, `resolve_hazard` ou `resolve_attack`.'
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
    (hadHostileDirective || claimsCombatOutcome) &&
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
  if (hadPhysicalAlert && !tools.has('resolve_hazard') && !tools.has('request_roll') && (minimizedFall || narratedUnresolvedHazard)) {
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
    const ignored = roundActors.filter((name) => !` ${plain} `.includes(` ${normalizeText(name).split(' ')[0]} `));
    if (ignored.length > 0) {
      intent = false;
      violations.push(`A narração não respondeu à ação de: ${ignored.join(', ')}. Cite cada um pelo nome e mostre o resultado do que fez.`);
    }
  }

  // 2c. O personagem é do jogador: o Mestre não fala nem decide por ele
  const puppeted = findPuppetedCharacters(text, params.characters.filter((c) => !params.freeCharacters?.includes(c.name)), params.declaredActions ?? []);
  if (puppeted.length > 0) {
    intent = false;
    violations.push(
      `A narração falou ou decidiu por ${puppeted.join(', ')}. Isso é escolha do jogador: retire a fala ou a decisão, mostre só o resultado do que foi declarado e devolva a palavra a ele.`
    );
  }

  // 3. Estado: personagem Morto, Inconsciente ou Paralisado não pode agir fisicamente
  for (const ch of params.characters) {
    const incapacitated = (ch.conditions || []).some(
      (c) => c === 'Morto' || c === 'Inconsciente' || c === 'Paralisado' || c === 'Atordoado' || c === 'Pânico'
    );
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
  if (failedTools.length > 0) {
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
  for (const m of itemPossessionMatches) {
    const mentionedItem = m[1].trim().toLowerCase();
    if (mentionedItem.length < 6) continue;
    if (/(?:espada|lanterna|chave|poção|pocao|corda|envelope|mapa|adaga|arco|grimório)/i.test(mentionedItem)) {
      const existsInAnyInventory = params.characters.some((c) =>
        c.inventory.some((i) => i.name.toLowerCase().includes(mentionedItem) || mentionedItem.includes(i.name.toLowerCase()))
      );
      if (!existsInAnyInventory && !tools.has('update_character')) {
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
  for (const m of lower.matchAll(spellCastRegex)) {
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
  for (const owner of params.characters) {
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
  for (const npc of params.npcs ?? []) {
    if (npc.status !== 'dead') continue;
    const npcTokens = npc.name.trim().split(/\s+/).filter((t) => t.length >= 4);
    const lastToken = (npcTokens[npcTokens.length - 1] || npc.name).toLowerCase();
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
    if (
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
    /🎲\s*`?(?:request_roll|update_character|resolve_hazard|resolve_attack|use_ability|start_combat|send_whisper)|\b(?:some\s+(?:seu\s+)?b[ôo]nus|adicione\s+\+?\d+\s+ao\s+seu\s+dado|o\s+servidor\s+(?:aguarda|precisa|exige|espera|calcula)|me\s+deem\s+os\s+resultados|banco\s+de\s+dados|sistema\s+d20|request_roll|update_character|resolve_hazard|resolve_attack|use_ability|start_combat|send_whisper|worldbible|tool_calls?)\b/i.test(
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

  const criticalFailure =
    !mechanics || !state || !resourceIntegrity || !privacy || !continuity || !npcContinuity || !rollQuality;

  return {
    passed: violations.length === 0,
    criticalFailure,
    dimensions: {
      mechanics,
      state,
      continuity,
      intent,
      narrative,
      resourceIntegrity,
      npcContinuity,
      privacy,
      rollQuality,
    },
    violations,
    checkedAt: new Date().toISOString(),
  };
}
