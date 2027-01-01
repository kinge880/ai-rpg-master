import type { Character, GameEvent } from '@rpg/shared';

export type IntentKind =
  | 'direct_action'
  | 'negated'
  | 'hypothetical'
  | 'social_or_bluff'
  | 'ambiguous';

export interface AnalyzedIntent {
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

/**
 * Analisa a intenção real do jogador evitando falsos positivos em negações,
 * hipóteses, observações de terceiros, falas citadas, blefes e ações compostas.
 */
export function analyzeIntent(text: string, _currentScene = ''): AnalyzedIntent {
  const clean = text.trim();
  const unquoted = clean.replace(/["“”][^"“”]*["“”]/g, ' ').trim();
  const lower = unquoted.toLowerCase();

  // 1. Negação explícita ("Eu não vou pular no poço", "recuso saltar", "evito cair")
  const isNegated =
    /\b(?:n[aã]o\s+(?:vou|quero|pretendo|irei|entro|pulo|salto|fa[çc]o)|nunca\s+(?:vou|pularia)|recuso|evito|desisto\s+de)\b/i.test(
      lower
    );

  // 2. Hipótese ou observação de terceiros ("Parece que alguém pulou", "e se eu pulasse", "talvez")
  const isHypothetical =
    /\b(?:parece\s+que|ser[aá]\s+que|e\s+se\b|talvez\b|supondo|hipoteticamente|imagine\s+se|algu[eé]m\s+pulou|ele\s+pulou|ela\s+pulou)\b/i.test(
      lower
    );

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

  const mentionsRisk =
    !isDiveInWater &&
    !isObjectThrow &&
    !isEnemyCharge &&
    !isExplicitLowJump &&
    (/\b(?:me\s+jogo|pulo|pular|salto|saltar|sem\s+a?\s*corda|despenco|atirar-se)\b/i.test(lower) ||
      (/\b(?:po[çc]o|precip[ií]cio|telhado|muralha|penhasco|andaime|parapeito|muro|abismo)\b/i.test(lower) &&
        /\b(?:jogo|pulo|pular|salto|saltar|cair|caindo|sem\s+corda|solto)\b/i.test(lower)));

  const hasPhysicalRisk = mentionsRisk && !isNegated && !isHypothetical && !isSocialOrBluff;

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

  const isHostileAttack =
    !isNegated &&
    !isHypothetical &&
    !cutsInanimate &&
    /\b(?:atac[oa]r?|golpei[oa]r?|dispar[oa]r?|esfaquei[oa]|cort[oa]\s+(?:o|a)|embosc[oa]|lan[çc]o\s+(?:um\s+)?(?:ataque|golpe|feiti[çc]o\s+ofensivo)|parto\s+para\s+cima)\b/i.test(
      lower
    );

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

    if (intent.kind === 'hypothetical') {
      directives.push(
        `[OBSERVAÇÃO / HIPÓTESE] (${actor}): O jogador fez uma observação ou hipótese ("${text}"), não uma ação física própria. Responda à observação sem aplicar dano nem mover o personagem.`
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
