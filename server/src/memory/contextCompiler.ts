import type { Meant } from './meaning.js';
import { chapterMemories, pathLines, plotInView } from '../world/storyPath.js';
import { autoPlayedLines } from '../play/autoTurn.js';
import fs from 'node:fs';
import path from 'node:path';
import type { GameEvent, NPCEntity } from '@rpg/shared';
import { SKILLS } from '@rpg/shared';
import type { AIMessage } from '../ai/types.js';
import { buildGMSystemPrompt } from '../ai/prompts.js';
import { GM_TOOLS } from '../ai/tools.js';
import type { GameDatabase } from '../db/database.js';
import type { WikiEngine } from '../wiki/wikiEngine.js';
import { retrieveCampaignMemory, type MemoryAudience, type RetrievedCampaignMemory } from './memoryEngine.js';
import { closeness, contentStems, contentWords, excerpt } from '../ai/lexicon.js';
import { compileNarrationContext, publicKnowledge } from './narrationContext.js';
import { factsAbout, factsFor, MASTER_FACT_CHARS, worldFactLines } from '../world/worldFacts.js';
import { readWhereabouts } from '../world/whereabouts.js';
import { onSubject, recordLines, unheardNames } from './record.js';
import { recordMemoryTelemetry, type MemoryRetrievalTelemetry } from './telemetry.js';

export interface ContextCompilerOptions {
  maxContextTokens?: number;
  recentEventsLimit?: number;
  audience?: MemoryAudience;
  /** O Mestre dirige a cena e outro contexto, sem segredos, escreve o texto. */
  direct?: boolean;
  /** O que a busca por sentido achou para cada fala desta rodada. */
  meant?: Map<string, Meant[]>;
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function selectRelevantRules(
  wiki: WikiEngine | undefined,
  combatActive: boolean,
  hasConditionOrLowHp: boolean,
  queryHaystack: string
): Array<{ title: string; content: string }> {
  if (!wiki) return [];
  const rulesDir = wiki.getRulesDir();
  if (!fs.existsSync(rulesDir)) return [];

  const picked: Array<{ title: string; content: string }> = [];
  const tryRead = (preferred: string, fallback?: string) => {
    const p1 = path.join(rulesDir, preferred);
    const target = fs.existsSync(p1) ? p1 : fallback ? path.join(rulesDir, fallback) : '';
    if (!target || !fs.existsSync(target)) return;
    picked.push({
      title: path.basename(target, '.md'),
      content: fs.readFileSync(target, 'utf8').trim().slice(0, 2200),
    });
  };

  if (combatActive || /\batac|golpe|combate|espada|inimig|iniciativa/i.test(queryHaystack)) {
    tryRead('08_Combate_e_Acoes.md', 'Combate.md');
  }
  if (hasConditionOrLowHp || /\b(?:queda|cair|sangr|inconsciente|morte|veneno)\b/i.test(queryHaystack)) {
    tryRead('09_Vida_Condicoes_Perigos_e_Morte.md', 'Condicoes_e_Morte.md');
  }
  if (/\b(?:magia|feiti[çc]|conjur|arcano|ocult)\b/i.test(queryHaystack)) {
    tryRead('06_Magias_e_Talentos_Magicos.md');
  }
  return picked;
}

function formatEventWithProvenance(ev: GameEvent, playerNamesById: Map<string, string>): {
  role: 'user' | 'assistant';
  content: string;
} {
  const visTag =
    ev.visibility === 'private'
      ? `[PRIVADO · APENAS: ${
          (ev.targetPlayerId && playerNamesById.get(ev.targetPlayerId)) || ev.actorName || 'Autor'
        }]`
      : ev.visibility === 'gm_only'
      ? '[APENAS MESTRE]'
      : '[PÚBLICO]';

  if (ev.type === 'player_action') {
    return {
      role: 'user',
      content: `${visTag} [${ev.actorName || 'Jogador'}]: ${ev.content}`,
    };
  }
  if (ev.type === 'table_talk') {
    return { role: 'user', content: `${visTag} [CONVERSA DO GRUPO · não é ação] ${ev.actorName || 'Jogador'}: ${ev.content}` };
  }
  if (ev.type === 'whisper') {
    return {
      role: 'assistant',
      content: `${visTag} [SUSSURRO DO MESTRE]: ${ev.content}`,
    };
  }
  if (ev.type === 'roll_result') {
    return {
      role: 'user',
      content: `${visTag} [RESULTADO OFICIAL DO SERVIDOR]: ${ev.content}`,
    };
  }
  if (ev.type === 'narration' || ev.type === 'npc_dialogue') {
    return {
      role: 'assistant',
      content: ev.visibility === 'public' ? ev.content : `${visTag} ${ev.content}`,
    };
  }
  return {
    role: 'user',
    content: `${visTag} [EVENTO DO SISTEMA]: ${ev.content}`,
  };
}

/**
 * Compila o contexto do Mestre em 3 níveis (Estado Atual + Memória Recuperada + Eventos Recentes)
 * respeitando orçamento de tokens, proveniência e privacidade epistêmica.
 */
export function compileGMContext(
  db: GameDatabase,
  campaignId: string,
  wiki?: WikiEngine,
  options?: ContextCompilerOptions
): {
  messages: AIMessage[];
  telemetry: MemoryRetrievalTelemetry | null;
  retrieval?: RetrievedCampaignMemory;
  /** Contexto de quem escreve a cena, sem nenhum segredo. */
  narrator: AIMessage[];
  /** O que a mesa já sabe. */
  known: string[];
  /** O registro mais próximo do que os jogadores acabaram de dizer. */
  record: string[];
  /** Nomes próprios que só existem na fala do jogador. */
  unheard: string[];
} {
  const started = performance.now();
  const campaign = db.getCampaignById(campaignId);
  if (!campaign) return { messages: [], telemetry: null, narrator: [], known: [], record: [], unheard: [] };

  const maxContextTokens = options?.maxContextTokens ?? 9000;
  const recentLimit = options?.recentEventsLimit ?? 14;
  const audience = options?.audience;

  const secrets = db.getCampaignSecrets(campaignId);
  const allNpcs = db.listNPCs(campaignId);
  const chars = db.listCharacters(campaignId);
  const worldMap = db.getWorldMap(campaignId);
  const combat = db.getCombat(campaignId);
  const tacticalMap = db.getTacticalMap(campaignId);
  const allSummaries = db.listMemorySummaries(campaignId, 200);
  // listEvents retorna em ordem cronológica crescente (mais antigo -> mais novo)
  // Só ações e falas contam para o limite: registros de dados e de ficha não empurram a história para fora.
  const window = db.listStoryEvents(campaignId, recentLimit * 6).filter((e) => e.metadata?.card !== 'recap');
  let storyCount = 0;
  let start = window.length;
  while (start > 0 && storyCount < recentLimit) {
    start -= 1;
    if (!['state_change', 'system', 'roll_result', 'table_talk'].includes(window[start].type)) storyCount += 1;
  }
  const rawRecentEvents = window.slice(start);
  const totalEventsInDb = db.countEvents(campaignId);

  // Privacidade por construção: filtra eventos recentes pela audiência antes de montar query FTS5 ou mensagens
  const recentEvents = rawRecentEvents.filter((ev) => {
    if (!audience || audience.mode === 'gm_only') return true;
    const vis = ev.visibility as string;
    if (vis === 'public' || vis === 'party') return true;
    if (audience.mode === 'public') return false;
    return (
      vis === 'private' &&
      Boolean(audience.targetPlayerId && ev.targetPlayerId === audience.targetPlayerId)
    );
  });

  const players = db.listPlayers(campaignId);
  const onlinePlayers = players.filter((p) => p.online);
  const playerNamesById = new Map<string, string>();
  for (const p of players) {
    const ch = chars.find((c) => c.playerId === p.id);
    playerNamesById.set(p.id, ch?.name || p.name);
  }

  const recentIds = new Set(rawRecentEvents.map((e) => e.id));
  const recentText = [campaign.currentScene, ...recentEvents.map((e) => e.content)].join(' ');
  // Inverte para priorizar os 4 eventos MAIS NOVOS na query FTS5
  // Em grupo, cada ação nova cede palavras por vez: a última a chegar não pode gastar a consulta inteira.
  const newest = [...recentEvents].reverse().slice(0, 4).map((e) => e.content);
  const lastScene = recentEvents.map((e) => e.type === 'narration').lastIndexOf(true);
  const spoken = recentEvents.slice(lastScene + 1).filter((e) => e.type === 'player_action').map((e) => e.content);
  const freshActions = spoken.map(contentWords);
  const shared = Array.from({ length: 12 }, (_, i) => freshActions.map((words) => words[i] ?? '').join(' ')).join(' ');
  const ftsSourceText = `${freshActions.length > 1 ? shared : ''} ${newest.join(' ')} ${campaign.currentScene}`.trim();

  // Nível 2: Recuperação FTS5 + 1-hop apenas sobre histórico relevante e autorizado para a audiência
  const retrieval = retrieveCampaignMemory(db, campaignId, ftsSourceText, recentIds, 8, audience, spoken, options?.meant);
  const asked = spoken.join(' ') || ftsSourceText;
  // Os três últimos resumos contam o presente. Dos mais antigos, entram os que falam do que foi dito agora.
  const chapters = chapterMemories(secrets.narrativePlan, asked);
  const older = allSummaries.slice(0, -3).map((s) => ({ s, near: closeness(asked, s.summary) })).filter((x) => x.near > 0).sort((a, b) => b.near - a.near).slice(0, 2).map((x) => x.s);
  const summaries = [...allSummaries.slice(0, -3).filter((s) => older.includes(s)), ...allSummaries.slice(-3).filter((s) => !chapters.covers(s.createdAt))];
  // Na luta ninguém pergunta pelo passado, e o pedido fica menor.
  const recalls = spoken.length > 0 && !combat?.active && campaign.phase === 'active';
  const close = recalls ? [...new Set([...retrieval.meantEvents.slice(0, 2), ...onSubject(retrieval.askedEvents, asked)])].slice(0, 4) : [];

  // Nível 1: Filtrar NPCs relevantes (na cena/local atual, citados recentemente, ou recuperados via FTS5/1-hop)
  const partyNodeName = worldMap.nodes.find((n) => n.id === worldMap.partyNodeId)?.name.toLowerCase();
  const recentLower = recentText.toLowerCase();
  const relevantNpcMap = new Map<string, NPCEntity>();

  for (const npc of retrieval.expandedNpcs) {
    relevantNpcMap.set(npc.id, npc);
  }
  for (const npc of allNpcs) {
    if (relevantNpcMap.has(npc.id)) continue;
    const atPartyLoc = Boolean(partyNodeName && npc.location?.toLowerCase() === partyNodeName);
    const inCurrentScene = Boolean(
      npc.location && campaign.currentScene.toLowerCase().includes(npc.location.toLowerCase())
    );
    const mentioned = recentLower.includes(npc.name.toLowerCase());
    if (atPartyLoc || inCurrentScene || mentioned) {
      relevantNpcMap.set(npc.id, npc);
    }
  }
  // Se não houver nenhum filtro ativo ainda (ex: início de campanha com <= 3 NPCs), inclui até 3
  if (relevantNpcMap.size === 0 && allNpcs.length <= 3) {
    for (const npc of allNpcs) relevantNpcMap.set(npc.id, npc);
  }
  const relevantNpcs = Array.from(relevantNpcMap.values());
  const omittedNpcs = allNpcs.filter((n) => !relevantNpcMap.has(n.id)).map((n) => n.name);

  // Regras cirúrgicas (leitura única)
  const hasCondOrLowHp = chars.some(
    (c) => c.conditions.length > 0 || c.hpCurrent <= Math.ceil(c.hpMax / 2)
  );
  const rulesSnippets = selectRelevantRules(wiki, Boolean(combat?.active), hasCondOrLowHp, recentText);

  const plan = secrets.narrativePlan;
  const danger = plan.approachingDanger;
  const inView = plotInView(plan);
  const seen = (list: string[]) => list.filter(inView);
  const dangerLine = danger && !danger.triggered && !inView(`${danger.title} ${danger.description}`)
    ? 'Perigo em aproximação: longe daqui.'
    : !danger
    ? 'Perigo em aproximação: nenhum planejado.'
    : danger.triggered
    ? `Perigo "${danger.title}" já aconteceu. Explore as consequências e planeje o próximo.`
    : `Perigo em aproximação: ${danger.title} (${danger.progress}/${danger.maxProgress}): ${danger.description} | Pistas para evitar: ${(danger.preventionClues ?? []).join(' | ') || 'nenhuma'}`;
  const clip = (text: string | undefined, max: number) => {
    const clean = (text ?? '').replace(/\s+/g, ' ').trim();
    return clean.length > max ? `${clean.slice(0, max)}…` : clean;
  };
  const skillNames = new Map(SKILLS.map((s) => [s.id, s.name]));
  const quests = db.getQuests(campaignId).filter((q) => q.status === 'active' && inView(`${q.title} ${q.description}`));
  const notes = db.getGmNotes(campaignId);
  const where = readWhereabouts(db, campaignId);
  /** Quem ficou em outro lugar, e ninguém chamou agora. */
  const farFrom = (name: string) => (spoken.some((s) => [...contentStems(name)].some((w) => contentStems(s).has(w))) ? undefined : where.away[name]);
  const tier1Lines = [
    `=== NÍVEL 1 · ESTADO ATUAL DA CAMPANHA ===`,
    `Título: ${campaign.title} | Tema: ${campaign.theme} | Cena: ${campaign.currentScene} | Tensão: ${campaign.tensionLevel}/5`,
    `Atmosfera: ${campaign.atmosphere}`,
    ...(campaign.publicBriefing ? [`Premissa conhecida pelos jogadores: ${clip(campaign.publicBriefing, 600)}`] : []),
    ...(campaign.contentLimits
      ? [`LIMITES DE CONTEÚDO (obrigatórios, nunca apareçam na cena nem em sugestões): ${campaign.contentLimits}`]
      : []),
    ...(quests.length
      ? [`Missões abertas: ${quests.map((q) => `"${q.title}"${q.description ? ` (${q.description})` : ''}`).join(' | ')}`]
      : [`Objetivos visíveis: ${seen(campaign.objectives).join(' | ') || 'Nenhum'}`]),
    ...(notes.length ? [`NOTAS FIXADAS PELOS JOGADORES: ${notes.map((n) => `${n.author}: ${n.text}`).join(' | ')}`] : []),
    ...worldFactLines(factsFor(db.getWorldFacts(campaignId), audience?.targetPlayerId), spoken.join(' '), MASTER_FACT_CHARS),
    `Composição da Mesa: ${players.length} jogador(es) (${onlinePlayers.length} online: ${onlinePlayers.map((p) => p.name).join(', ') || 'nenhum'}).`,
    ...autoPlayedLines(db, campaignId),
    '',
    `=== BÍBLIA SECRETA E PLANO DO MESTRE [APENAS MESTRE] ===`,
    `Bíblia do Mundo: ${secrets.worldBible || '(ainda não definida)'}`,
    `${inView(plan.sceneLocation) ? `Local do Plano: ${plan.sceneLocation} | ` : ''}Ameaças: ${seen(plan.hiddenThreats).join(' | ') || 'Nenhuma'}`,
    `Mentiras de NPCs: ${plan.npcLies.join(' | ') || 'Nenhuma'} | Mistérios: ${seen(plan.openMysteries).join(' | ') || 'Nenhum'}`,
    `Pistas Descobertas: ${plan.discoveredClues.join(' | ') || 'Nenhuma'}`,
    dangerLine,
    ...(plan.distantThreats?.some((t) => inView(t.title)) ? [`Ameaças longe do grupo: ${plan.distantThreats.filter((t) => inView(t.title)).map((t) => `${t.title} (${t.progress}/${t.maxProgress})`).join(' | ')}`] : []),
    `Consequências pendentes: ${seen(plan.pendingConsequences).join(' | ') || 'Nenhuma'}`,
    ...pathLines(plan, Boolean(combat?.active)),
    '',
    `=== NPCS RELEVANTES À CENA/CONSULTA (${relevantNpcs.length}/${allNpcs.length}) ===`,
    relevantNpcs.length
      ? relevantNpcs
          .map(
            (n) =>
              `- ${n.name} (${n.role}, status:${n.status}, rel:${n.relationship}${where.away[n.name] ? `, ficou em ${where.away[n.name]}` : ''}): Sabe=[${n.knows.join('; ')}] | Quer=[${n.wants.join('; ')}] | [APENAS MESTRE] Agenda=[${n.hiddenAgenda}]`
          )
          .join('\n')
      : '(Nenhum NPC relevante ativo nesta cena)',
    '',
    `=== PERSONAGENS DOS JOGADORES ===`,
    chars.length
      ? chars
          .map(
            (c) =>
              `- ${c.name} (${c.archetype} Nv.${c.level}): HP ${c.hpCurrent}/${c.hpMax}, PE ${c.peCurrent}/${c.peMax}, Def ${c.defense} (Fort ${c.defenses?.fortitude ?? c.defense}/Ref ${c.defenses?.reflexos ?? c.defense}/Von ${c.defenses?.vontade ?? c.defense}), Ouro ${c.gold}PO, Habilidades=[${c.abilities.map((a) => a.name).join(', ')}], Inventário=[${c.inventory.map((i) => `${i.name}(x${i.quantity})`).join(', ')}], Condições=[${c.conditions.join(',')}]\n  Quem é: ${c.race}. Aparência: ${clip(c.appearance, 160)} Personalidade: ${clip(c.personality, 160)} História: ${clip(c.backstory, 320)}\n  Atributos: ${Object.entries(c.attributes).map(([k, v]) => `${k} ${v >= 0 ? '+' : ''}${v}`).join(', ')} | Perícias: ${c.proficientSkills.map((s) => skillNames.get(s) ?? s).join(', ') || 'nenhuma'}`
          )
          .join('\n')
      : '(Nenhum personagem criado ainda)',
    '',
    `=== MAPA & COMBATE ===`,
    `Mapa (${worldMap.title}): Locais=${worldMap.nodes.map((n) => `${n.name}[${n.discovered ? 'descoberto' : 'oculto'}]`).join(', ')} | Grupo em: ${where.place || 'indefinido'}`,
    combat?.active
      ? `COMBATE ATIVO (Rodada ${combat.round}): Turno de ${combat.initiativeOrder[combat.currentTurnIndex]?.name} | Tokens: ${tacticalMap?.tokens.map((t) => `${t.name}(${t.hpCurrent}/${t.hpMax}HP @${t.x},${t.y})`).join(', ')}`
      : 'Sem combate ativo.',
  ];

  // Nível 2: Memória Recuperada (FTS5 + 1-hop + Proveniência + Substituições)
  const tier2Lines: string[] = [];
  if (retrieval.memories.length > 0 || retrieval.historicalEvents.length > 0) {
    tier2Lines.push('=== NÍVEL 2 · MEMÓRIA HISTÓRICA RECUPERADA (FTS5 + RELAÇÕES) ===');
    for (const m of retrieval.memories) {
      const origin = m.sourceEventIds.length ? `origem:ev:${m.sourceEventIds.join(',')}` : 'origem:estado';
      const known = m.knownBy.length ? ` | conhecido_por:[${m.knownBy.join(',')}]` : '';
      const validity = m.validTo ? ` [HISTÓRICO SUBSTITUÍDO em ${m.validTo}]` : ' [VIGENTE]';
      const sup = m.supersedesId ? ` (substitui:${m.supersedesId.slice(0, 8)})` : '';
      tier2Lines.push(
        `- [${m.memoryType}/${m.status}${validity}${sup} | ${m.visibility}${known} | ${origin}] ${m.subject} ${m.predicate} ${m.object}: ${m.content}`
      );
    }
    for (const ev of retrieval.historicalEvents) {
      // Já vai no registro, perto da decisão: duas vezes só alongaria o pedido.
      if (close.includes(ev)) continue;
      const vis =
        ev.visibility === 'private'
          ? `PRIVADO:${(ev.targetPlayerId && playerNamesById.get(ev.targetPlayerId)) || ev.actorName || 'Autor'}`
          : ev.visibility.toUpperCase();
      tier2Lines.push(
        `- [evento_historico:${ev.id.slice(0, 8)} | ${vis} | ${ev.createdAt}] ${ev.actorName || 'Sistema'}: ${excerpt(ev.content, asked, 420)}`
      );
    }
  }

  if (chapters.lines.length > 0) tier2Lines.push('=== CAPÍTULOS JÁ VIVIDOS ===', ...chapters.lines);
  if (summaries.length > 0) {
    tier2Lines.push('=== RESUMOS COMPACTADOS ===');
    for (const s of summaries) tier2Lines.push(`- ${s.summary}`);
  }

  const tierRulesLines = rulesSnippets.map((r) => `=== REGRA (${r.title}) ===\n${r.content}`);

  const baseSystem = `${buildGMSystemPrompt(campaign.phase, campaign.playMode, options?.direct, db.getInternalAIConfig().showSuggestedActions)}\n\n${tier1Lines.join('\n')}`;
  let systemContent = baseSystem;

  const tier2Joined = tier2Lines.join('\n');
  const tier1Chars = baseSystem.length;
  let tier2CharsAdded = 0;
  let rulesCharsAdded = 0;

  // Respeita orçamento de tokens ao anexar Nível 2 e Regras, garantindo espaço mínimo para Nível 2 (FTS5)
  const maxSystemChars = Math.floor(maxContextTokens * 4 * 0.72);
  // A mensagem mais nova sempre entra: o mínimo garantido ao Nível 2 não pode ocupar o lugar dela.
  const formattedRecent = recentEvents.map((ev) => formatEventWithProvenance(ev, playerNamesById));
  const newestChars = formattedRecent.at(-1)?.content.length ?? 0;
  const hardSystemLimit = Math.max(maxSystemChars, maxContextTokens * 4 - newestChars - 1);
  const blocksWithKind: Array<{ kind: 'tier2' | 'rules'; text: string }> = [
    ...(tier2Joined ? [{ kind: 'tier2' as const, text: tier2Joined }] : []),
    ...tierRulesLines.map((text) => ({ kind: 'rules' as const, text })),
  ];
  for (const item of blocksWithKind) {
    if (!item.text) continue;
    const minGuaranteedTier2 = item.kind === 'tier2' ? 1400 : 0;
    const effectiveLimit = Math.min(hardSystemLimit, Math.max(maxSystemChars, systemContent.length + minGuaranteedTier2 + 2));
    if (systemContent.length + item.text.length + 2 <= effectiveLimit) {
      systemContent += `\n\n${item.text}`;
      if (item.kind === 'tier2') tier2CharsAdded += item.text.length;
      else rulesCharsAdded += item.text.length;
    } else {
      const remaining = effectiveLimit - systemContent.length - 2;
      if (remaining > 180) {
        const sliced = item.text.slice(0, remaining);
        systemContent += `\n\n${sliced}`;
        if (item.kind === 'tier2') tier2CharsAdded += sliced.length;
        else rulesCharsAdded += sliced.length;
      }
      if (item.kind !== 'tier2') break;
    }
  }

  const messages: AIMessage[] = [{ role: 'system', content: systemContent }];

  // Nível 3: Seleciona dos mais novos para os mais antigos até o orçamento, entregando em ordem cronológica crescente
  const remainingCharBudget = Math.max(0, maxContextTokens * 4 - systemContent.length);
  const selectedRecent: AIMessage[] = [];
  let recentChars = 0;

  for (let i = formattedRecent.length - 1; i >= 0; i--) {
    const msg = formattedRecent[i];
    if (selectedRecent.length > 0 && recentChars + msg.content.length > remainingCharBudget) {
      break;
    }
    selectedRecent.unshift(msg);
    recentChars += msg.content.length;
  }
  messages.push(...selectedRecent);

  if (messages.length === 1) {
    messages.push({
      role: 'user',
      content: 'Inicie a interação com os jogadores de acordo com a fase atual da campanha.',
    });
  }

  const totalChars = messages.reduce((acc, m) => acc + (m.content?.length || 0), 0);
  const privateEventsIncluded = recentEvents.filter((e) => e.visibility === 'private').length;

  // Auditoria real de privacidade no payload montado para o LLM
  const privacyWarnings: string[] = [];
  if (audience?.mode === 'public') {
    for (const msg of messages.slice(1)) {
      if (msg.content.includes('[PRIVADO') || msg.content.includes('[APENAS MESTRE]')) {
        privacyWarnings.push('Evento privado/gm_only detectado no histórico de audiência pública.');
      }
    }
    if (privateEventsIncluded > 0) {
      privacyWarnings.push(`${privateEventsIncluded} evento(s) privado(s) incluído(s) em audiência pública.`);
    }
  } else if (audience?.mode === 'private' && audience.targetPlayerId) {
    const foreignPrivate = recentEvents.filter(
      (e) => e.visibility === 'private' && e.targetPlayerId && e.targetPlayerId !== audience.targetPlayerId
    );
    if (foreignPrivate.length > 0) {
      privacyWarnings.push(`${foreignPrivate.length} evento(s) privado(s) de outro jogador incluído(s).`);
    }
  }

  const estimatedCtxTokens = estimateTokens(messages.map((m) => m.content).join('\n'));
  const toolSchemaEstimatedTokens = estimateTokens(JSON.stringify(GM_TOOLS));
  const selectionReasons = [
    `Nível 1: ${relevantNpcs.length}/${allNpcs.length} NPC(s) relevantes (${omittedNpcs.length} irrelevantes omitidos)`,
    `Nível 2 (FTS5 "${retrieval.ftsQuery || '-'}"): ${retrieval.memories.length} memória(s) + ${retrieval.historicalEvents.length} evento(s) histórico(s) + ${retrieval.expandedNpcs.length} expansão(ões) 1-hop`,
    `Nível 3: ${selectedRecent.length} evento(s) recentes em ordem cronológica crescente (de ${totalEventsInDb} no banco, audiência=${audience?.mode ?? 'gm_only'})`,
  ];

  const telemetry: MemoryRetrievalTelemetry = {
    campaignId,
    timestamp: new Date().toISOString(),
    durationMs: Number((performance.now() - started).toFixed(3)),
    totalChars,
    estimatedTokens: estimatedCtxTokens,
    toolSchemaEstimatedTokens,
    totalRequestEstimatedTokens: estimatedCtxTokens + toolSchemaEstimatedTokens,
    budgetBreakdown: {
      tier1Chars,
      tier2Chars: tier2CharsAdded,
      rulesChars: rulesCharsAdded,
      recentEventsChars: recentChars,
    },
    retrieved: {
      npcsCount: relevantNpcs.length,
      npcNames: relevantNpcs.map((n) => n.name),
      charactersCount: chars.length,
      mapNodesCount: worldMap.nodes.length,
      summariesCount: summaries.length,
      recentEventsCount: selectedRecent.length,
      privateEventsIncluded,
      wikiChars: tierRulesLines.reduce((a, b) => a + b.length, 0),
      wikiLocationsIncluded: worldMap.nodes.filter((n) => n.id === worldMap.partyNodeId).map((n) => n.name),
      wikiNpcsIncluded: retrieval.expandedNpcs.map((n) => n.name),
      wikiRulesIncluded: rulesSnippets.map((r) => r.title),
    },
    discarded: {
      totalEventsInDb,
      olderEventsOmitted: Math.max(0, totalEventsInDb - selectedRecent.length - retrieval.historicalEvents.length),
      wikiLocationsOmitted: worldMap.nodes.filter((n) => n.id !== worldMap.partyNodeId).map((n) => n.name),
      wikiNpcsOmitted: omittedNpcs,
    },
    selectionReasons,
    privacyWarnings,
  };

  recordMemoryTelemetry(telemetry);
  try {
    db.saveMemoryTelemetry(telemetry);
  } catch {
    // Non-fatal if campaign row doesn't exist in mock tests
  }

  const facts = factsFor(db.getWorldFacts(campaignId), audience?.targetPlayerId);
  const npcsAround = relevantNpcs.filter((n) => !farFrom(n.name)).filter((n) => recentLower.includes(n.name.toLowerCase()) || n.status === 'dead' || (partyNodeName && n.location?.toLowerCase() === partyNodeName));
  const narrator = compileNarrationContext({
    campaign,
    characters: chars,
    quiet: combat?.active || lastScene === recentEvents.length - 1 ? [] : chars.filter((c) => !recentEvents.slice(lastScene + 1).some((e) => e.actorName === c.name)).map((c) => c.name),
    npcs: npcsAround,
    combat,
    factLines: worldFactLines(facts, spoken.join(' ')),
    discoveredClues: plan.discoveredClues,
    notes,
    remembered: [
      ...retrieval.askedEvents.filter((e) => e.visibility !== 'gm_only').slice(0, 4).map((e) => `${e.actorName ?? 'Mestre'}: ${excerpt(e.content, asked, 260)}`),
      ...retrieval.memories.filter((m) => !m.validTo && m.visibility !== 'gm_only').map((m) => `${m.status === 'confirmed' ? '' : 'Não confirmado: '}${m.content}`),
      ...retrieval.historicalEvents.filter((e) => e.visibility !== 'gm_only' && !retrieval.askedEvents.slice(0, 4).includes(e)).map((e) => `${e.actorName ?? 'Mestre'}: ${excerpt(e.content, asked, 260)}`),
      ...chapters.near,
      ...allSummaries.slice(-1).map((s) => s.summary),
    ].slice(0, 10),
    recent: recentEvents
      .map((ev, i) => ({ ev, message: formattedRecent[i] }))
      .filter(({ ev }) => ['narration', 'npc_dialogue', 'player_action', 'whisper', 'roll_result'].includes(ev.type) && ev.visibility !== 'gm_only')
      .map(({ message }) => message),
    onlyFor: audience?.mode === 'private' ? audience.targetCharacterName : undefined,
  });
  const known = publicKnowledge({ campaign, events: recentEvents, npcs: allNpcs, clues: plan.discoveredClues, facts: facts.map((f) => f.text) });

  const unheard = recalls ? unheardNames(db, campaignId, spoken, [campaign, secrets, allNpcs, chars, players.map((p) => p.name), worldMap, quests, notes, facts, tacticalMap?.tokens ?? []]) : [];
  const record = recalls
    ? recordLines({
        facts: factsAbout(facts, asked).slice(0, 4),
        events: close,
        asked,
        unheard,
      })
    : [];
  return { messages, telemetry, retrieval, narrator, known, record, unheard };
}
