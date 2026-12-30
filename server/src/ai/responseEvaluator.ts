import type { Character, GameEvent, NPCEntity } from '@rpg/shared';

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
  dimensions: NarrativeStateConsistencyDimensions;
  violations: string[];
  checkedAt: string;
}

/**
 * Avaliador determinístico independente (Narrative-State Consistency)
 * em 8 dimensões reais sem mascaramento por média.
 */
export function evaluateGMResponse(params: {
  narrationText: string;
  toolsExecuted: string[];
  failedTools?: Array<{ tool: string; output: string }>;
  directives: string[];
  characters: Character[];
  npcs?: NPCEntity[];
  secretStrings?: string[];
  recentEvents?: GameEvent[];
  hasPrivateAction?: boolean;
  combatActive?: boolean;
}): EvaluationResult {
  const text = (params.narrationText || '').trim();
  const lower = text.toLowerCase();
  const tools = new Set(params.toolsExecuted);
  const failedTools = params.failedTools ?? [];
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
    !tools.has('resolve_attack')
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
  if (hadPhysicalAlert && !tools.has('resolve_hazard') && !tools.has('request_roll') && minimizedFall) {
    intent = false;
    mechanics = false;
    violations.push(
      'Minimizou uma queda/perigo físico real sem chamar `resolve_hazard` ou `request_roll`.'
    );
  }

  // 3. Estado: personagem Morto, Inconsciente ou Paralisado não pode agir fisicamente
  for (const ch of params.characters) {
    const incapacitated = (ch.conditions || []).some(
      (c) => c === 'Morto' || c === 'Inconsciente' || c === 'Paralisado'
    );
    if (!incapacitated) continue;
    const firstName = ch.name.split(' ')[0].toLowerCase();
    const activePattern = new RegExp(
      `\\b${firstName}\\b[^.!?]{0,40}\\b(?:corre|ataca|salta|escala|golpeia|dispara|caminha)\\b`,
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

  // 5. Continuidade de NPCs e proteção de segredos do worldBible (F-08)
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
    /\b(?:some\s+(?:seu\s+)?b[ôo]nus|adicione\s+\+?\d+\s+ao\s+seu\s+dado|o\s+servidor\s+(?:aguarda|precisa|exige|espera|calcula)|me\s+deem\s+os\s+resultados|banco\s+de\s+dados|sistema\s+d20|request_roll|update_character|resolve_hazard|worldbible|tool_calls?)\b/i.test(
      lower
    );
  if (leaksTechnicalOrManualMath) {
    rollQuality = false;
    narrative = false;
    violations.push(
      'Linguagem técnica interna ou pedido de soma manual de bônus detectado na narração ao jogador.'
    );
  }

  const criticalFailure = !mechanics || !state || !resourceIntegrity || !privacy;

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
