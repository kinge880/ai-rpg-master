import type { AIMessage } from './types.js';
import { GameDatabase } from '../db/database.js';
import { buildGMSystemPrompt } from './prompts.js';
import type { WikiEngine } from '../wiki/wikiEngine.js';
import { recordMemoryTelemetry, type MemoryRetrievalTelemetry } from '../memory/telemetry.js';

/**
 * Monta o contexto estruturado em camadas de forma 100% independente de provedor.
 * Isso garante que trocar de OpenAI -> Gemini -> Claude (ou vice-versa) no meio da sessão
 * preserva integralmente a memória narrativa, segredos, NPCs e estado do mundo.
 */
export function buildStructuredGMContextWithTelemetry(
  db: GameDatabase,
  campaignId: string,
  wiki?: WikiEngine
): { messages: AIMessage[]; telemetry: MemoryRetrievalTelemetry | null } {
  const started = performance.now();
  const campaign = db.getCampaignById(campaignId);
  if (!campaign) return { messages: [], telemetry: null };

  const secrets = db.getCampaignSecrets(campaignId);
  const npcs = db.listNPCs(campaignId);
  const chars = db.listCharacters(campaignId);
  const worldMap = db.getWorldMap(campaignId);
  const combat = db.getCombat(campaignId);
  const tacticalMap = db.getTacticalMap(campaignId);
  const summaries = db.listMemorySummaries(campaignId, 3);
  const recentEvents = db.listEvents(campaignId, 14);

  const plan = secrets.narrativePlan;

  const players = db.listPlayers(campaignId);
  const onlinePlayers = players.filter((p) => p.online);

  const memoryBlock = [
    `=== ESTADO DA CAMPANHA ===`,
    `Título: ${campaign.title} | Tema: ${campaign.theme} | Cena: ${campaign.currentScene} | Tensão: ${campaign.tensionLevel}/5`,
    `Atmosfera: ${campaign.atmosphere}`,
    `Objetivos visíveis: ${campaign.objectives.join(' | ') || 'Nenhum'}`,
    `Composição da Mesa: ${players.length} jogador(es) na campanha (${onlinePlayers.length} online: ${onlinePlayers.map((p) => p.name).join(', ') || 'nenhum'}). Nunca invente companheiros inexistentes.`,
    '',
    `=== BÍBLIA SECRETA E INICIATIVA NARRATIVA (INVISÍVEL AOS JOGADORES) ===`,
    `Bíblia do Mundo: ${secrets.worldBible || '(ainda não definida)'}`,
    `Local do Plano: ${plan.sceneLocation}`,
    `Ameaças Ocultas: ${plan.hiddenThreats.join(' | ') || 'Nenhuma'}`,
    `Mentiras de NPCs: ${plan.npcLies.join(' | ') || 'Nenhuma'}`,
    plan.approachingDanger
      ? `Perigo em Aproximação: ${plan.approachingDanger.title} (${plan.approachingDanger.progress}/${plan.approachingDanger.maxProgress}) - ${plan.approachingDanger.description} | Pistas p/ impedir: ${plan.approachingDanger.preventionClues.join(', ')}`
      : '',
    `Mistérios Abertos: ${plan.openMysteries.join(' | ') || 'Nenhum'}`,
    `Pistas Descobertas: ${plan.discoveredClues.join(' | ') || 'Nenhuma'}`,
    `Consequências Pendentes: ${plan.pendingConsequences.join(' | ') || 'Nenhuma'}`,
    '',
    `=== MEMÓRIA DE NPCS (O QUE SABEM / DESEJAM / AGENDA) ===`,
    npcs.length
      ? npcs
          .map(
            (n) =>
              `- ${n.name} (${n.role}, ${n.status}, rel:${n.relationship}): Sabe=[${n.knows.join('; ')}] | Quer=[${n.wants.join('; ')}] | Agenda=[${n.hiddenAgenda}]`
          )
          .join('\n')
      : '(Nenhum NPC registrado ainda)',
    '',
    `=== PERSONAGENS DOS JOGADORES ===`,
    chars.length
      ? chars
          .map(
            (c) =>
              `- ${c.name} (${c.archetype} Nv.${c.level}): HP ${c.hpCurrent}/${c.hpMax}, PE ${c.peCurrent}/${c.peMax}, Def ${c.defense} (Fort ${c.defenses?.fortitude ?? c.defense} / Ref ${c.defenses?.reflexos ?? c.defense} / Von ${c.defenses?.vontade ?? c.defense}), Ouro ${c.gold}PO, Atributos=${JSON.stringify(c.attributes)}, Perícias=[${c.proficientSkills.join(',')}], Habilidades=[${c.abilities.map((a) => a.name).join(', ')}], Inventário=[${c.inventory.map((i) => `${i.name}(x${i.quantity})`).join(', ')}], Condições=[${c.conditions.join(',')}]`
          )
          .join('\n')
      : '(Nenhum personagem criado ainda)',
    '',
    `=== MAPA & COMBATE ===`,
    `Mapa (${worldMap.title}): Locais=${worldMap.nodes.map((n) => `${n.name}[${n.discovered ? 'descoberto' : 'oculto'}]`).join(', ')} | Grupo em: ${worldMap.partyNodeId || 'indefinido'}`,
    combat?.active
      ? `COMBATE ATIVO (Rodada ${combat.round}): Turno de ${combat.initiativeOrder[combat.currentTurnIndex]?.name} | Tokens: ${tacticalMap?.tokens.map((t) => `${t.name}(${t.hpCurrent}/${t.hpMax}HP @${t.x},${t.y})`).join(', ')}`
      : 'Sem combate ativo.',
    '',
    summaries.length
      ? `=== RESUMOS ANTERIORES ===\n${summaries.map((s) => `- ${s.summary}`).join('\n')}`
      : '',
    (() => {
      if (!wiki) return '';
      return `=== WIKI CIRÚRGICA DA CAMPANHA (MEMÓRIA VIVA) ===\n${wiki.buildSurgicalContext(db, campaignId)}`;
    })(),
  ]
    .filter(Boolean)
    .join('\n');

  const messages: AIMessage[] = [
    {
      role: 'system',
      content: `${buildGMSystemPrompt(campaign.phase)}\n\n${memoryBlock}`,
    },
  ];

  for (const ev of recentEvents) {
    if (ev.type === 'player_action') {
      messages.push({
        role: 'user',
        content: `[${ev.actorName || 'Jogador'}]: ${ev.content}`,
      });
    } else if (ev.type === 'roll_result') {
      messages.push({
        role: 'user',
        content: `[RESULTADO OFICIAL DO SERVIDOR]: ${ev.content}`,
      });
    } else if (ev.type === 'narration' || ev.type === 'npc_dialogue') {
      messages.push({
        role: 'assistant',
        content: ev.content,
      });
    } else if (ev.type === 'state_change' || ev.type === 'system') {
      messages.push({
        role: 'user',
        content: `[EVENTO DO SISTEMA]: ${ev.content}`,
      });
    }
  }

  if (messages.length === 1) {
    messages.push({
      role: 'user',
      content: 'Inicie a interação com os jogadores de acordo com a fase atual da campanha.',
    });
  }

  const allEventsCount = db.listEvents(campaignId, 5000).length;
  const olderEventsOmitted = Math.max(0, allEventsCount - recentEvents.length);
  const privateEventsIncluded = recentEvents.filter((e) => e.visibility === 'private').length;
  const wikiSection = wiki ? wiki.buildSurgicalContext(db, campaignId) : '';
  const wikiLocationsIncluded = [...wikiSection.matchAll(/--- LOCAL ATIVO: ([^\n]+) ---/g)].map((m) => m[1].trim());
  const wikiNpcsIncluded = [...wikiSection.matchAll(/--- NPC RELEVANTE: ([^\n]+) ---/g)].map((m) => m[1].trim());
  const wikiRulesIncluded = [...wikiSection.matchAll(/^# (.+)$/gm)].map((m) => m[1].trim());
  const wikiLocationsOmitted = worldMap.nodes
    .map((n) => n.name)
    .filter((name) => !wikiLocationsIncluded.includes(name));
  const wikiNpcsOmitted = npcs
    .map((n) => n.name)
    .filter((name) => !wikiNpcsIncluded.includes(name));

  const totalChars = messages.reduce((acc, m) => acc + (m.content?.length || 0), 0);
  const selectionReasons: string[] = [
    `Injetados todos os ${npcs.length} NPC(s) e ${chars.length} ficha(s) no bloco estruturado`,
    `Janela fixa dos últimos ${recentEvents.length} evento(s) de ${allEventsCount} no banco`,
  ];
  if (wiki) {
    selectionReasons.push(
      `Wiki cirúrgica selecionou ${wikiLocationsIncluded.length} local(is) e ${wikiNpcsIncluded.length} NPC(s) por correspondência literal`
    );
  }
  const privacyWarnings: string[] = [];
  if (privateEventsIncluded > 0) {
    privacyWarnings.push(
      `${privateEventsIncluded} evento(s) com visibility="private" convertidos em mensagem sem preservar visibility/targetPlayerId no prompt.`
    );
  }

  const telemetry: MemoryRetrievalTelemetry = {
    campaignId,
    timestamp: new Date().toISOString(),
    durationMs: Number((performance.now() - started).toFixed(3)),
    totalChars,
    estimatedTokens: Math.ceil(totalChars / 4),
    retrieved: {
      npcsCount: npcs.length,
      npcNames: npcs.map((n) => n.name),
      charactersCount: chars.length,
      mapNodesCount: worldMap.nodes.length,
      summariesCount: summaries.length,
      recentEventsCount: recentEvents.length,
      privateEventsIncluded,
      wikiChars: wikiSection.length,
      wikiLocationsIncluded,
      wikiNpcsIncluded,
      wikiRulesIncluded,
    },
    discarded: {
      totalEventsInDb: allEventsCount,
      olderEventsOmitted,
      wikiLocationsOmitted,
      wikiNpcsOmitted,
    },
    selectionReasons,
    privacyWarnings,
  };
  recordMemoryTelemetry(telemetry);

  return { messages, telemetry };
}

export function buildStructuredGMContext(
  db: GameDatabase,
  campaignId: string,
  wiki?: WikiEngine
): AIMessage[] {
  return buildStructuredGMContextWithTelemetry(db, campaignId, wiki).messages;
}
