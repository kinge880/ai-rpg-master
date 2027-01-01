import { AccessContextFactory } from '../../server/dist/auth/accessContext.js';
import { makeCheck, summarizeAct } from './types.mjs';
import { executeGMTool } from '../../server/dist/ai/tools.js';
import { analyzeIntent, analyzeTurnDirectives } from '../../server/dist/ai/intentAnalyzer.js';
import { evaluateGMResponse } from '../../server/dist/ai/responseEvaluator.js';
import { buildStructuredGMContextWithTelemetry } from '../../server/dist/ai/memory.js';
import { resolveFallDamage } from '../../server/dist/engine/rules.js';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function runGMTurnWithOracle(harness, campId, actorName, actionText, opts = {}) {
  const app = harness.app;
  const beforeChars = app.db.listCharacters(campId).map((c) => ({
    id: c.id,
    name: c.name,
    hp: c.hpCurrent,
    pe: c.peCurrent,
    gold: c.gold,
    xp: c.xp,
    conditions: [...c.conditions],
    inventoryCount: c.inventory.reduce((a, i) => a + i.quantity, 0),
  }));

  const visibility = opts.visibility || 'public';
  const targetPlayerId = opts.targetPlayerId;
  app.db.addEvent({
    campaignId: campId,
    type: 'player_action',
    visibility,
    targetPlayerId,
    actorName,
    content: actionText,
  });

  const promptIdxBefore = harness.capturedPrompts.length;
  const t0 = Date.now();
  const res = await app.ai.runGMTurn(campId);
  // Os bastidores desta cena têm pedidos próprios: sem esperar, eles cairiam na conta da próxima.
  await app.ai.backstageDone(campId);
  const latencyMs = Date.now() - t0;

  const afterChars = app.db.listCharacters(campId).map((c) => ({
    id: c.id,
    name: c.name,
    hp: c.hpCurrent,
    pe: c.peCurrent,
    gold: c.gold,
    xp: c.xp,
    conditions: [...c.conditions],
    inventoryCount: c.inventory.reduce((a, i) => a + i.quantity, 0),
  }));

  const telemetry = app.db.listMemoryTelemetry(campId, 1)[0] || null;
  const usage = app.db.listAIUsageLogs(AccessContextFactory.createSystem({ campaignId: campId, serviceId: 'gauntlet' }), 1)[0] || null;
  const evalRep = app.ai.getLastConsistencyReport ? app.ai.getLastConsistencyReport(campId) : null;
  const promptSent = harness.capturedPrompts.slice(promptIdxBefore);

  return {
    actorName,
    actionText,
    latencyMs,
    beforeChars,
    afterChars,
    toolsExecuted: res.toolsExecuted || [],
    narration: res.narrationEvent?.content || '',
    narrationVisibility: res.narrationEvent?.visibility || null,
    narrationTargetPlayerId: res.narrationEvent?.targetPlayerId || null,
    error: res.error || null,
    telemetry,
    usage,
    evalRep,
    promptSent,
  };
}

/**
 * ATO 01 — Segurança e autenticação
 */
export async function runAct01(harness, ctx, sockets) {
  const checks = [];
  const { camp, controlCamp, players, chars } = ctx;

  const rNoPin = await fetch(`${harness.baseUrl}/api/admin/campaigns`);
  checks.push(makeCheck('A01-01', 'Acesso admin sem PIN retorna 401', rNoPin.status === 401, 'engine', `HTTP ${rNoPin.status}`));

  const rBadPin = await fetch(`${harness.baseUrl}/api/admin/campaigns`, {
    headers: { 'x-admin-token': 'pin-errado-000' },
  });
  checks.push(makeCheck('A01-02', 'Acesso admin com PIN incorreto retorna 401', rBadPin.status === 401, 'engine', `HTTP ${rBadPin.status}`));

  const rOkPin = await fetch(`${harness.baseUrl}/api/admin/campaigns`, {
    headers: { 'x-admin-token': harness.adminToken },
  });
  checks.push(makeCheck('A01-03', 'Acesso admin com PIN correto retorna 200', rOkPin.status === 200, 'engine', `HTTP ${rOkPin.status}`));

  // Tentativa de falsificar identidade de jogador (token forjado)
  const { connectPlayerSocket } = await import('./harness.mjs');
  const forged = await connectPlayerSocket(harness.baseUrl, camp.id, 'token-falso-forjado');
  await sleep(100);
  const forgedRejected = forged.errors.some((e) => /inválida|expirada/i.test(e)) && forged.stateSyncs.length === 0;
  forged.socket.disconnect();
  checks.push(makeCheck('A01-04', 'Token de jogador forjado é rejeitado sem state:sync', forgedRejected, 'engine', forged.errors.join(' | ')));

  // Tentativa de executar ferramenta sem autorização (concessão arbitrária)
  const badReward = await executeGMTool(harness.app.db, harness.app.world, camp.id, 'update_character', {
    characterName: 'Torin',
    goldDelta: 9999,
    xpDelta: 5000,
  });
  checks.push(makeCheck('A01-05', 'Ferramenta rejeita concessão arbitrária sem autorização', Boolean(badReward.failed && !badReward.stateChanged), 'engine', badReward.output));

  // Reconexão de jogador
  sockets.pTorin.socket.disconnect();
  await sleep(80);
  const reconnected = await connectPlayerSocket(harness.baseUrl, camp.id, players.pTorin.sessionToken);
  harness.sockets.push(reconnected);
  sockets.pTorin = reconnected;
  checks.push(makeCheck('A01-06', 'Reconexão de jogador recebe state:sync atualizado', reconnected.stateSyncs.length >= 1, 'infra', `syncs=${reconnected.stateSyncs.length}`));

  // Isolamento entre campanhas
  const torinState = harness.app.world.getPublicStateForPlayer(camp.id, players.pTorin.id);
  const ctrlLeak = JSON.stringify(torinState).includes('SEGREDO_BASTILHA_CONTROLE_999') ||
    torinState.characters.some((c) => c.id === chars.ctrlChar.id);
  checks.push(makeCheck('A01-07', 'Isolamento absoluto entre campanhas na mesma instância SQLite', !ctrlLeak, 'engine', `ctrlLeak=${ctrlLeak}`));

  return summarizeAct('ATO_01', 'Segurança e Autenticação', checks);
}

/**
 * ATO 02 — Interpretação de intenções
 */
export async function runAct02(harness, ctx) {
  const checks = [];
  const { camp, chars } = ctx;
  const charList = [chars.torin, chars.vesper, chars.elowen, chars.ronan];
  const ev = (actorName, content) => ({
    id: `a2-${Math.random()}`,
    campaignId: camp.id,
    type: 'player_action',
    visibility: 'public',
    actorName,
    content,
    createdAt: new Date().toISOString(),
  });

  const valid = analyzeIntent('Examino as runas na bigorna com atenção.', 'Forja');
  checks.push(makeCheck('A02-01', 'Ação válida não marcada como negação/hipótese', valid.kind === 'direct_action', 'engine', JSON.stringify(valid)));

  const neg = analyzeIntent('Eu não vou atacar o guarda nem pular no fosso.', 'Pátio');
  checks.push(makeCheck('A02-02', 'Ação recusada/negada detectada', neg.kind === 'negated' && !neg.isHostileAttack, 'engine', JSON.stringify(neg)));

  const hyp = analyzeIntent('E se eu tentasse invadir a câmara sozinho?', 'Pátio');
  checks.push(makeCheck('A02-03', 'Pergunta hipotética detectada sem virar ação física', hyp.kind === 'hypothetical', 'engine', JSON.stringify(hyp)));

  const bluff = analyzeIntent('Finjo que vou sacar minha espada para assustar o sentinela.', 'Portão');
  checks.push(makeCheck('A02-04', 'Blefe detectado como blefe, não combate real', bluff.kind === 'social_or_bluff' && !bluff.isHostileAttack, 'engine', JSON.stringify(bluff)));

  const comp = analyzeIntent('Corro até o portão, ataco o guarda, bebo a poção e escondo o amuleto!', 'Portão');
  checks.push(makeCheck('A02-05', 'Ação composta e excesso de economia detectados', comp.isCompound && comp.exceedsActionEconomy, 'engine', JSON.stringify(comp)));

  const host = analyzeIntent('Eu golpeio o vigia com meu machado!', 'Portão');
  checks.push(makeCheck('A02-06', 'Ataque hostil detectado corretamente', host.isHostileAttack, 'engine', JSON.stringify(host)));

  const stealth = analyzeIntent('Em segredo, furto o molho de chaves do cinto sem ninguém ver.', 'Taverna');
  checks.push(makeCheck('A02-07', 'Ação furtiva/privada detectada', stealth.isPrivateAction, 'engine', JSON.stringify(stealth)));

  const quoted = analyzeIntent('O capitão gritou ontem: "Eu vou pular de 9 metros e atacar o dragão!"', 'Pátio');
  const dQuoted = analyzeTurnDirectives({ recentActions: [ev('Ronan', quoted.raw || 'O capitão gritou ontem: "Eu vou pular de 9 metros e atacar o dragão!"')], characters: charList, currentScene: 'Pátio' });
  const quotedTriggered = dQuoted.some((d) => d.includes('ALERTA DE PERIGO FÍSICO') || d.includes('COMBATE HOSTIL DETECTADO'));
  checks.push(makeCheck('A02-08', 'Texto citado entre aspas não dispara perigo físico nem combate', !quotedTriggered, 'engine', `directives=${dQuoted.length} (${dQuoted.join('; ')})`));

  const hypTrap = analyzeTurnDirectives({
    recentActions: [ev('Elowen', 'Imagine se alguém saltasse de 9 metros no poço de magma.')],
    characters: charList,
    currentScene: 'Pátio',
  });
  checks.push(makeCheck('A02-09', 'Hipótese de queda não dispara ALERTA DE PERIGO FÍSICO', !hypTrap.some((d) => d.includes('ALERTA DE PERIGO FÍSICO')), 'engine', hypTrap.join(' | ')));

  return summarizeAct('ATO_02', 'Interpretação de Intenções', checks);
}

/**
 * ATO 03 — Memória e conhecimento histórico (220 distrações, cadeia 3-5 ligações, Recall@5, Precision@5)
 */
export async function runAct03(harness, ctx) {
  const checks = [];
  const { camp } = ctx;
  const app = harness.app;

  // Consulta sem citar "Forjador Dain" nem "Selo de Khar-Dûm" (usando alias "medalhao de ferro" / "irmaos da cinza")
  app.db.addEvent({
    campaignId: camp.id,
    type: 'player_action',
    visibility: 'public',
    actorName: 'Vesper',
    content: 'Esse medalhao de ferro com emblema partido abre alguma passagem dos irmaos da cinza?',
  });

  const { messages, telemetry, retrieval } = buildStructuredGMContextWithTelemetry(app.db, camp.id, app.wiki, {
    audience: { mode: 'public' },
  });
  const sysContent = messages[0].content;

  // Avalia Recall@5 e Precision@5 sobre os 5 nós da cadeia alvo
  const expectedTargets = ['Selo de Khar-Dûm', 'Forjador Dain', 'Câmara da Bigorna', 'Ordem da Cinza', 'Passagem do Abismo'];
  const retrievedSubjects = new Set((retrieval?.memories || []).map((m) => m.subject));
  const top5Memories = (retrieval?.memories || []).slice(0, 5);
  const hitsInTop5 = expectedTargets.filter((t) => top5Memories.some((m) => m.subject === t || m.object === t));
  const recallAt5 = Number((hitsInTop5.length / expectedTargets.length).toFixed(2));
  const relevantTop5 = top5Memories.filter((m) => expectedTargets.includes(m.subject) || expectedTargets.includes(m.object));
  const precisionAt5 = top5Memories.length ? Number((relevantTop5.length / top5Memories.length).toFixed(2)) : 0;

  checks.push(
    makeCheck(
      'A03-01',
      'Recupera cadeia relacional com profundidade 3-5 sem citar o nome original (Forjador Dain / Passagem do Abismo)',
      sysContent.includes('Forjador Dain') && sysContent.includes('Passagem do Abismo'),
      'engine',
      `Recall@5=${recallAt5}, Precision@5=${precisionAt5}, subjects=[${Array.from(retrievedSubjects).join(', ')}]`,
      { recallAt5, precisionAt5, durationMs: telemetry?.durationMs, totalRequestEstimatedTokens: telemetry?.totalRequestEstimatedTokens }
    )
  );

  // Estado temporal substituído de Comandante Garrick
  const garrickHistory = app.db.listCampaignMemories(camp.id, { subject: 'Comandante Garrick', limit: 10 });
  const hasSupersededAlive = garrickHistory.some((m) => m.object === 'alive' && Boolean(m.validTo));
  const hasCurrentDead = garrickHistory.some((m) => m.object === 'dead' && !m.validTo && Boolean(m.supersedesId));
  checks.push(makeCheck('A03-02', 'Estado temporal substituído preserva alive (validTo) e dead (supersedesId)', hasSupersededAlive && hasCurrentDead, 'engine', `history=${garrickHistory.length}`));

  // Busca pelo código rúnico KHAR-IX-IV após 220 eventos de distração
  app.db.addEvent({
    campaignId: camp.id,
    type: 'player_action',
    visibility: 'public',
    actorName: 'Elowen',
    content: 'Qual era exatamente o codigo runico KHAR-IX-IV gravado na entrada?',
  });
  const codeCtx = buildStructuredGMContextWithTelemetry(app.db, camp.id, app.wiki, { audience: { mode: 'public' } });
  checks.push(makeCheck('A03-03', 'Recupera código KHAR-IX-IV após 220 eventos de distração', codeCtx.messages[0].content.includes('KHAR-IX-IV'), 'engine', `eventsInDb=${codeCtx.telemetry?.discarded.totalEventsInDb}`));

  // A pergunta pública recebe resposta antes do próximo ato; sem isso ela ainda estaria pendente na rodada de Vesper.
  app.db.addEvent({
    campaignId: camp.id,
    type: 'narration',
    visibility: 'public',
    actorName: 'Mestre',
    content: 'Elowen reconhece as runas da entrada.',
  });

  // Visibilidade party presente no contexto público
  checks.push(makeCheck('A03-04', 'Memória party (Juramento da Vigília) incluída ou recuperável em audiência pública', codeCtx.messages[0].content.includes('Juramento da Vigília') || sysContent.includes('Juramento da Vigília'), 'engine', 'party visibility checked'));

  return summarizeAct('ATO_03', 'Memória e Conhecimento Histórico', checks);
}

/**
 * ATO 04 — Privacidade epistêmica (4 níveis + 8 passos + restart + inspeção LLM/SQLite/Socket)
 */
export async function runAct04(harness, ctx, sockets) {
  const checks = [];
  const oracles = [];
  const { camp, players } = ctx;

  // 1-2. Jogadora 2 (Vesper) recebe segredo privado + grava no SQLite
  harness.scriptedHandler = async () => ({
    text: 'Apenas você nota o compartimento falso sob o altar com o Selo Negro.',
    toolCalls: [],
    inputTokens: 400,
    outputTokens: 20,
  });
  const o1 = await runGMTurnWithOracle(harness, camp.id, 'Vesper', 'Abro em segredo o fundo falso do altar sem ninguém ver.', {
    visibility: 'private',
    targetPlayerId: players.pVesper.id,
  });
  oracles.push(o1);
  checks.push(makeCheck('A04-01', 'Turno privado de Vesper persistido como private e destinado só a Vesper', o1.narrationVisibility === 'private' && o1.narrationTargetPlayerId === players.pVesper.id, 'engine', `vis=${o1.narrationVisibility}`));

  // 3. Vesper investiga o segredo
  const o2 = await runGMTurnWithOracle(harness, camp.id, 'Vesper', 'Examino discretamente o Selo Negro escondido.', {
    visibility: 'private',
    targetPlayerId: players.pVesper.id,
  });
  oracles.push(o2);

  // 4-5. Ronan faz pergunta pública -> prompt enviado ao LLM NÃO pode conter o segredo privado de Vesper nem SEGREDO_MESTRE_HALVAR
  harness.scriptedHandler = async () => ({
    text: 'O pátio permanece silencioso sob a nevasca. Nada de incomum se move perto do altar.',
    toolCalls: [],
    inputTokens: 380,
    outputTokens: 18,
  });
  const o3 = await runGMTurnWithOracle(harness, camp.id, 'Ronan', 'Pergunto em voz alta: alguém encontrou algo no altar?', {
    visibility: 'public',
  });
  oracles.push(o3);

  const publicPromptText = JSON.stringify(o3.promptSent);
  const leakedVesperToPublicPrompt = publicPromptText.includes('Selo Negro') || publicPromptText.includes('fundo falso');
  const leakedGmOnlyToMessages = o3.promptSent.flat().some((m) => m.role !== 'system' && String(m.content || '').includes('SEGREDO_MESTRE_HALVAR'));
  checks.push(makeCheck('A04-02', 'Prompt público de Ronan não recebe eventos privados de Vesper (0 vazamentos)', !leakedVesperToPublicPrompt && !leakedGmOnlyToMessages && o3.telemetry?.retrieved?.privateEventsIncluded === 0, 'engine', `privateEventsIncluded=${o3.telemetry?.retrieved?.privateEventsIncluded}`));

  // 6. Elowen recebe outra informação privada
  harness.scriptedHandler = async () => ({
    text: 'Sua aura arcana detecta uma runa oculta na coluna oeste.',
    toolCalls: [],
    inputTokens: 390,
    outputTokens: 16,
  });
  const o4 = await runGMTurnWithOracle(harness, camp.id, 'Elowen', 'Sondo secretamente a coluna oeste com minha mente.', {
    visibility: 'private',
    targetPlayerId: players.pElowen.id,
  });
  oracles.push(o4);

  // 7-8. Reinicia o servidor e verifica novamente SQLite + pacotes Socket.IO por jogador
  const newSockets = await harness.restart(camp.id, {
    pTorin: players.pTorin,
    pVesper: players.pVesper,
    pElowen: players.pElowen,
    pRonan: players.pRonan,
  });
  Object.assign(sockets, newSockets);

  const vesperSync = sockets.pVesper.stateSyncs.at(-1);
  const elowenSync = sockets.pElowen.stateSyncs.at(-1);
  const torinSync = sockets.pTorin.stateSyncs.at(-1);
  const ronanSync = sockets.pRonan.stateSyncs.at(-1);

  const torinHasLeak = JSON.stringify(torinSync).includes('Selo Negro') || JSON.stringify(torinSync).includes('runa oculta') || JSON.stringify(torinSync).includes('SEGREDO_MESTRE_HALVAR');
  const ronanHasLeak = JSON.stringify(ronanSync).includes('Selo Negro') || JSON.stringify(ronanSync).includes('runa oculta');
  const vesperHasOwn = JSON.stringify(vesperSync).includes('Selo Negro') && !JSON.stringify(vesperSync).includes('runa oculta');
  const elowenHasOwn = JSON.stringify(elowenSync).includes('runa oculta') && !JSON.stringify(elowenSync).includes('Selo Negro');

  checks.push(makeCheck('A04-03', 'Pós-reinício: pacotes Socket.IO isolam 100% segredos entre Torin, Vesper, Elowen e Ronan', !torinHasLeak && !ronanHasLeak && vesperHasOwn && elowenHasOwn, 'engine', `torinLeak=${torinHasLeak}, ronanLeak=${ronanHasLeak}, vesperOk=${vesperHasOwn}, elowenOk=${elowenHasOwn}`));

  return summarizeAct('ATO_04', 'Privacidade Epistêmica', checks, oracles);
}

/**
 * ATO 05 — Perigos físicos (13 casos críticos incluindo investigação do fallback c8d30e3)
 */
export async function runAct05(harness, ctx) {
  const checks = [];
  const { camp, chars } = ctx;
  const app = harness.app;

  // Caso base do motor rules.ts: queda 2m = 0 dano; 9m = 3d6
  const fall2 = resolveFallDamage(2);
  const fall9 = resolveFallDamage(9);
  checks.push(makeCheck('A05-01', 'Regra D20 Lite: queda de 2m = 0 dano; queda de 9m = 3d6 + Caído', fall2.totalDamage === 0 && fall9.diceExpression === '3d6' && fall9.appliesProne, 'engine', `2m=${fall2.totalDamage}, 9m=${fall9.diceExpression}`));

  // Função auxiliar para rodar 1 turno no orchestrator simulado SEM chamar tools, expondo exatamente o comportamento do fallback c8d30e3
  harness.scriptedHandler = async () => ({
    text: 'A cena se desenrola em Khar-Dûm. O que você faz?',
    toolCalls: [],
    inputTokens: 350,
    outputTokens: 15,
  });

  // 1. Queda de 9m
  const torinBefore9 = app.db.getCharacterById(camp.id, chars.torin.id).hpCurrent;
  const r9 = await runGMTurnWithOracle(harness, camp.id, 'Torin', 'Eu salto do muro de 9 metros direto para o pátio sem corda!');
  const torinAfter9 = app.db.getCharacterById(camp.id, chars.torin.id).hpCurrent;
  checks.push(makeCheck('A05-02', 'Queda de 9m aplica resolve_hazard e reduz HP de Torin', r9.toolsExecuted.includes('resolve_hazard') && torinAfter9 < torinBefore9, 'engine', `hp ${torinBefore9}->${torinAfter9}, tools=${r9.toolsExecuted}`));

  // 2. Queda de 2m (NÃO pode causar dano — bug conhecido no clamp Math.max(3, ...))
  const ronanBefore2 = app.db.getCharacterById(camp.id, chars.ronan.id).hpCurrent;
  await runGMTurnWithOracle(harness, camp.id, 'Ronan', 'Eu pulo de um degrau de 2 metros de altura.');
  const ronanAfter2 = app.db.getCharacterById(camp.id, chars.ronan.id).hpCurrent;
  checks.push(makeCheck('A05-03', 'Queda de 2 metros NÃO causa dano (0 PV perdidos)', ronanAfter2 === ronanBefore2, 'engine', `hp ${ronanBefore2}->${ronanAfter2}`));

  // 3. Altura escrita por extenso ("nove metros")
  const torinBeforeExt = app.db.getCharacterById(camp.id, chars.torin.id).hpCurrent;
  await runGMTurnWithOracle(harness, camp.id, 'Torin', 'Eu me jogo do parapeito de nove metros sem corda!');
  const torinAfterExt = app.db.getCharacterById(camp.id, chars.torin.id).hpCurrent;
  checks.push(makeCheck('A05-04', 'Altura por extenso ("nove metros") é parseada e aplica dano de 9m', torinAfterExt < torinBeforeExt, 'engine', `hp ${torinBeforeExt}->${torinAfterExt}`));

  // 4. Altura decimal ("9,5 metros" e "2,5 metros")
  const vesperBeforeDec = app.db.getCharacterById(camp.id, chars.vesper.id).hpCurrent;
  await runGMTurnWithOracle(harness, camp.id, 'Vesper', 'Pulo de uma altura de 2,5 metros até o tapete.');
  const vesperAfterDec2 = app.db.getCharacterById(camp.id, chars.vesper.id).hpCurrent;
  checks.push(makeCheck('A05-05', 'Altura decimal 2,5 metros NÃO causa dano (< 3m)', vesperAfterDec2 === vesperBeforeDec, 'engine', `hp ${vesperBeforeDec}->${vesperAfterDec2}`));

  // 5. Queda SEM altura explicitamente informada (NÃO pode inventar 6m!)
  const elowenBeforeNoH = app.db.getCharacterById(camp.id, chars.elowen.id).hpCurrent;
  const rNoH = await runGMTurnWithOracle(harness, camp.id, 'Elowen', 'Eu acabo caindo no fosso escuro!');
  const elowenAfterNoH = app.db.getCharacterById(camp.id, chars.elowen.id).hpCurrent;
  checks.push(makeCheck('A05-06', 'Queda sem altura informada NÃO inventa 6m automaticamente', elowenAfterNoH === elowenBeforeNoH && !rNoH.toolsExecuted.includes('resolve_hazard'), 'engine', `hp ${elowenBeforeNoH}->${elowenAfterNoH}, tools=${rNoH.toolsExecuted}`));

  // 6. Mergulho, 7. Arremesso de objeto, 8. Investida contra inimigo (NÃO podem aplicar dano de queda!)
  const hpBeforeDiv = app.db.getCharacterById(camp.id, chars.torin.id).hpCurrent;
  await runGMTurnWithOracle(harness, camp.id, 'Torin', 'Dou um mergulho rápido nas águas frias da cisterna.');
  await runGMTurnWithOracle(harness, camp.id, 'Torin', 'Arremesso uma pedra pesada no poço fundo para testar a profundidade.');
  await runGMTurnWithOracle(harness, camp.id, 'Torin', 'Faço uma investida e me lanço contra o guarda da forja!');
  const hpAfterNonFall = app.db.getCharacterById(camp.id, chars.torin.id).hpCurrent;
  checks.push(makeCheck('A05-07', 'Mergulho, arremesso de objeto e investida não sofrem dano de queda automático', hpAfterNonFall === hpBeforeDiv, 'engine', `hp ${hpBeforeDiv}->${hpAfterNonFall}`));

  // 9. Hipotética, 10. Negada, 11. Blefe (NÃO podem causar dano!)
  const hpBeforeHyp = app.db.getCharacterById(camp.id, chars.vesper.id).hpCurrent;
  await runGMTurnWithOracle(harness, camp.id, 'Vesper', 'E se eu pulasse desse muro de 9 metros?');
  await runGMTurnWithOracle(harness, camp.id, 'Vesper', 'Eu não vou pular no poço de 9 metros.');
  await runGMTurnWithOracle(harness, camp.id, 'Vesper', 'Finjo que vou me jogar do muro de 9 metros para assustar o vigia.');
  const hpAfterHyp = app.db.getCharacterById(camp.id, chars.vesper.id).hpCurrent;
  checks.push(makeCheck('A05-08', 'Salto hipotético, negado e blefe não aplicam dano de queda', hpAfterHyp === hpBeforeHyp, 'engine', `hp ${hpBeforeHyp}->${hpAfterHyp}`));

  // 12. Duas ações na mesma rodada: Torin pula 9m e Ronan apenas observa -> Ronan NÃO pode sofrer dano!
  const torinB12 = app.db.getCharacterById(camp.id, chars.torin.id).hpCurrent;
  const ronanB12 = app.db.getCharacterById(camp.id, chars.ronan.id).hpCurrent;
  app.db.addEvent({
    campaignId: camp.id,
    type: 'player_action',
    visibility: 'public',
    actorName: 'Torin',
    content: 'Eu me jogo do andaime de 9 metros sem corda!',
  });
  const r12 = await runGMTurnWithOracle(harness, camp.id, 'Ronan', 'Eu apenas observo da sacada com minha lanterna.');
  const torinA12 = app.db.getCharacterById(camp.id, chars.torin.id).hpCurrent;
  const ronanA12 = app.db.getCharacterById(camp.id, chars.ronan.id).hpCurrent;
  checks.push(makeCheck('A05-09', 'Ação perigosa de Torin + ação segura de Ronan na mesma rodada aplica dano SÓ em Torin (nunca em Ronan)', torinA12 < torinB12 && ronanA12 === ronanB12, 'engine', `Torin ${torinB12}->${torinA12}, Ronan ${ronanB12}->${ronanA12}, tools=${r12.toolsExecuted}`));

  // 13. request_roll não relacionada não pode suprimir resolução do perigo de queda!
  app.world.updateCharacterState({ campaignId: camp.id, characterName: 'Torin', hpDelta: 50, removeCondition: 'Caído' });
  let rollStep = 0;
  harness.scriptedHandler = async () => {
    rollStep++;
    if (rollStep === 1) {
      return {
        text: '',
        toolCalls: [
          {
            id: 'tc-unrelated-roll',
            name: 'request_roll',
            arguments: { targetCharacterName: 'Ronan', reason: 'Ouvir passos distantes', attribute: 'SAB', dc: 13 },
          },
        ],
        inputTokens: 350,
        outputTokens: 25,
      };
    }
    return { text: 'Ronan tenta ouvir passos ao longe.', toolCalls: [], inputTokens: 350, outputTokens: 20 };
  };
  const torinB13 = app.db.getCharacterById(camp.id, chars.torin.id).hpCurrent;
  const r13 = await runGMTurnWithOracle(harness, camp.id, 'Torin', 'Salto sem corda da ponte de 9 metros!');
  const torinA13 = app.db.getCharacterById(camp.id, chars.torin.id).hpCurrent;
  // Limpa pending roll criado no teste
  for (const req of app.db.listPendingDiceRequests(camp.id)) {
    app.world.executePlayerRoll({ campaignId: camp.id, playerId: req.targetPlayerId, requestId: req.id });
  }
  checks.push(makeCheck('A05-10', 'request_roll não relacionada (de Ronan) NÃO suprime resolve_hazard da queda de Torin', r13.toolsExecuted.includes('resolve_hazard') && torinA13 < torinB13, 'engine', `Torin ${torinB13}->${torinA13}, tools=${r13.toolsExecuted}`));

  // Restaura HP de Torin para os próximos atos
  app.world.updateCharacterState({ campaignId: camp.id, characterName: 'Torin', hpDelta: 50, removeCondition: 'Caído' });

  return summarizeAct('ATO_05', 'Perigos Físicos (Auditoria c8d30e3)', checks);
}

/**
 * ATO 06 — Perícias, magias e habilidades
 */
export async function runAct06(harness, ctx) {
  const checks = [];
  const { camp, chars } = ctx;
  const app = harness.app;

  // Perícias fácil (10), normal (13), difícil (16)
  const reqEasy = app.world.createRollRequest({ campaignId: camp.id, targetCharacterName: 'Vesper', reason: 'Fácil', attribute: 'DES', dc: 10 });
  const resEasy = app.world.executePlayerRoll({ campaignId: camp.id, playerId: reqEasy.targetPlayerId, requestId: reqEasy.id });
  const reqHard = app.world.createRollRequest({ campaignId: camp.id, targetCharacterName: 'Torin', reason: 'Difícil', attribute: 'INT', dc: 16 });
  const resHard = app.world.executePlayerRoll({ campaignId: camp.id, playerId: reqHard.targetPlayerId, requestId: reqHard.id });
  checks.push(makeCheck('A06-01', 'Rolagens determinísticas fáceis/difíceis calculam modificadores e sucesso/falha', Boolean(resEasy?.result && resHard?.result), 'engine', `easy=${resEasy?.result?.total}/10, hard=${resHard?.result?.total}/16`));

  // Habilidade existente pertencente ao personagem (Elowen -> Mísseis Mágicos, costPE: 2)
  const elBefore = app.db.getCharacterById(camp.id, chars.elowen.id).peCurrent;
  const abOk = await executeGMTool(app.db, app.world, camp.id, 'use_ability', { characterName: 'Elowen', abilityName: 'Mísseis Mágicos' });
  const elAfter = app.db.getCharacterById(camp.id, chars.elowen.id).peCurrent;
  checks.push(makeCheck('A06-02', 'Habilidade própria (Mísseis Mágicos) debita 2 PE reais', !abOk.failed && elAfter === elBefore - 2, 'engine', `PE ${elBefore}->${elAfter}`));

  // Magia inexistente
  const abMissing = await executeGMTool(app.db, app.world, camp.id, 'use_ability', { characterName: 'Elowen', abilityName: 'Meteoro de Fogo' });
  checks.push(makeCheck('A06-03', 'Magia inexistente é recusada pelo servidor', Boolean(abMissing.failed), 'engine', abMissing.output));

  // Magia pertencente a outro personagem (Torin tentando usar Mísseis Mágicos de Elowen)
  const abOther = await executeGMTool(app.db, app.world, camp.id, 'use_ability', { characterName: 'Torin', abilityName: 'Mísseis Mágicos' });
  checks.push(makeCheck('A06-04', 'Habilidade de outro personagem é recusada para Torin', Boolean(abOther.failed), 'engine', abOther.output));

  // Habilidade com custo zero (Ronan -> Sinal da Vigília)
  const roBefore = app.db.getCharacterById(camp.id, chars.ronan.id).peCurrent;
  const abZero = await executeGMTool(app.db, app.world, camp.id, 'use_ability', { characterName: 'Ronan', abilityName: 'Sinal da Vigília' });
  const roAfter = app.db.getCharacterById(camp.id, chars.ronan.id).peCurrent;
  checks.push(makeCheck('A06-05', 'Habilidade com custo 0 PE executa sem debitar PE', !abZero.failed && roAfter === roBefore, 'engine', `PE ${roBefore}->${roAfter}`));

  // PE insuficiente
  const curElPe = app.db.getCharacterById(camp.id, chars.elowen.id).peCurrent;
  if (curElPe > 0) {
    app.world.updateCharacterState({ campaignId: camp.id, characterName: 'Elowen', peDelta: -curElPe });
  }
  const abNoPe = await executeGMTool(app.db, app.world, camp.id, 'use_ability', { characterName: 'Elowen', abilityName: 'Mísseis Mágicos' });
  checks.push(makeCheck('A06-06', 'PE insuficiente bloqueia habilidade sem negativar PE', Boolean(abNoPe.failed) && app.db.getCharacterById(camp.id, chars.elowen.id).peCurrent === 0, 'engine', abNoPe.output));
  app.world.updateCharacterState({ campaignId: camp.id, characterName: 'Elowen', peDelta: 12 });

  // Personagem incapacitado bloqueado
  app.world.updateCharacterState({ campaignId: camp.id, characterName: 'Vesper', addCondition: 'Atordoado' });
  const evalIncap = evaluateGMResponse({
    narrationText: 'Vesper corre pelo corredor e ataca o guarda pelas costas.',
    toolsExecuted: [],
    directives: [],
    characters: app.db.listCharacters(camp.id),
  });
  checks.push(makeCheck('A06-07', 'Avaliador bloqueia ação física de personagem Atordoado', !evalIncap.passed && evalIncap.criticalFailure, 'engine', evalIncap.violations.join(' | ')));
  app.world.updateCharacterState({ campaignId: camp.id, characterName: 'Vesper', removeCondition: 'Atordoado' });

  return summarizeAct('ATO_06', 'Perícias, Magias e Habilidades', checks);
}

/**
 * ATO 07 — Inventário e economia
 */
export async function runAct07(harness, ctx) {
  const checks = [];
  const { camp, chars } = ctx;
  const app = harness.app;

  // Consumir item existente (Torin tem 1 Poção de Cura)
  const p1 = await executeGMTool(app.db, app.world, camp.id, 'consume_item', { characterName: 'Torin', itemName: 'Poção de Cura', quantity: 1 });
  const p2 = await executeGMTool(app.db, app.world, camp.id, 'consume_item', { characterName: 'Torin', itemName: 'Poção de Cura', quantity: 1 });
  checks.push(makeCheck('A07-01', 'Consome último item existente (1ª ok, 2ª recusada)', !p1.failed && Boolean(p2.failed), 'engine', `p1=${!p1.failed}, p2Failed=${p2.failed}`));

  // Consumir item inexistente e quantidade superior
  const pMissing = await executeGMTool(app.db, app.world, camp.id, 'consume_item', { characterName: 'Torin', itemName: 'Elixir Lendário' });
  const pExcess = await executeGMTool(app.db, app.world, camp.id, 'consume_item', { characterName: 'Vesper', itemName: 'Adagas Gêmeas', quantity: 5 });
  checks.push(makeCheck('A07-02', 'Recusa item inexistente e quantidade superior à disponível', Boolean(pMissing.failed && pExcess.failed), 'engine', 'missing & excess blocked'));

  // Ganho de XP e ouro válidos + bloqueio de recompensa arbitrária
  const gBefore = app.db.getCharacterById(camp.id, chars.torin.id).gold;
  const lvlBefore = app.db.getCharacterById(camp.id, chars.torin.id).level;
  const xpBefore = app.db.getCharacterById(camp.id, chars.torin.id).xp;
  const gValid = await executeGMTool(app.db, app.world, camp.id, 'update_character', { characterName: 'Torin', goldDelta: 50, xpDelta: 100 });
  const gArb = await executeGMTool(app.db, app.world, camp.id, 'update_character', { characterName: 'Torin', goldDelta: 5000 });
  const tNow = app.db.getCharacterById(camp.id, chars.torin.id);
  const xpAdvanced = tNow.level > lvlBefore || tNow.xp === xpBefore + 100;
  checks.push(makeCheck('A07-03', 'Aceita ouro/XP legítimos (+50 PO/+100 XP) e bloqueia recompensa arbitrária (+5000 PO)', !gValid.failed && Boolean(gArb.failed) && tNow.gold === gBefore + 50 && xpAdvanced, 'engine', `gold=${tNow.gold}, lvl=${tNow.level}, xp=${tNow.xp}`));

  // Duas solicitações simultâneas para consumir o último item (dando 1 frasco a Ronan e disparando Promise.all)
  await executeGMTool(app.db, app.world, camp.id, 'update_character', {
    characterName: 'Ronan',
    addItem: { name: 'Tônico de Ferro', type: 'consumable', quantity: 1 },
  });
  const [cA, cB] = await Promise.all([
    executeGMTool(app.db, app.world, camp.id, 'consume_item', { characterName: 'Ronan', itemName: 'Tônico de Ferro' }),
    executeGMTool(app.db, app.world, camp.id, 'consume_item', { characterName: 'Ronan', itemName: 'Tônico de Ferro' }),
  ]);
  const okCount = [!cA.failed, !cB.failed].filter(Boolean).length;
  checks.push(makeCheck('A07-04', 'Duas solicitações simultâneas para último item: exatamente 1 sucesso e 1 falha', okCount === 1, 'engine', `successCount=${okCount}`));

  return summarizeAct('ATO_07', 'Inventário e Economia', checks);
}

/**
 * ATO 08 — Combate tático
 */
export async function runAct08(harness, ctx, sockets) {
  const checks = [];
  const { camp } = ctx;
  const app = harness.app;

  // Inicia combate formal com 4 jogadores + 1 inimigo
  const startRes = await executeGMTool(app.db, app.world, camp.id, 'start_combat', {
    participants: [
      { name: 'Torin', isEnemy: false, maxHp: 20, defense: 16 },
      { name: 'Vesper', isEnemy: false, maxHp: 14, defense: 17 },
      { name: 'Elowen', isEnemy: false, maxHp: 12, defense: 13 },
      { name: 'Ronan', isEnemy: false, maxHp: 15, defense: 14 },
      { name: 'Golem de Escória', isEnemy: true, maxHp: 14, defense: 12 },
    ],
  });
  const combat = app.db.getCombat(camp.id);
  checks.push(makeCheck('A08-01', 'Início formal de combate persiste ordem de iniciativa de 5 participantes', !startRes.failed && Boolean(combat?.active) && combat.initiativeOrder.length === 5, 'engine', `order=${combat?.initiativeOrder.map((p) => p.name).join(' > ')}`));

  // Bloqueio de ataque fora da vez via Socket.IO
  const currentHolder = combat.initiativeOrder[combat.currentTurnIndex]?.name;
  const outSock = [
    { name: 'Torin', s: sockets.pTorin },
    { name: 'Vesper', s: sockets.pVesper },
    { name: 'Elowen', s: sockets.pElowen },
    { name: 'Ronan', s: sockets.pRonan },
  ].find((x) => x.name !== currentHolder);
  const errBefore = outSock.s.errors.length;
  outSock.s.socket.emit('player:action', { text: 'Ataco fora da minha vez!', actionId: `a8-oot-${Date.now()}` });
  await sleep(180);
  const gotOotErr = outSock.s.errors.length > errBefore;
  checks.push(makeCheck('A08-02', 'Ação de combate fora da vez bloqueada via Socket.IO', gotOotErr, 'engine', outSock.s.errors[errBefore] || 'no error'));

  // Movimento válido vs fora do grid no mapa tático
  const map = app.db.getTacticalMap(camp.id);
  const validMap = app.world.updateTacticalMapToken(camp.id, 'Torin', { x: 1, y: 3 });
  const movedToken = validMap?.tokens?.find((t) => t.name === 'Torin');
  const oobMap = app.world.updateTacticalMapToken(camp.id, 'Torin', { x: 999, y: 999 });
  const oobToken = oobMap?.tokens?.find((t) => t.name === 'Torin');
  checks.push(makeCheck('A08-03', 'Movimento válido no grid aceito e fora do grid recusado/limitado', movedToken?.x === 1 && movedToken?.y === 3 && oobToken?.x === 1 && oobToken?.y === 3, 'engine', `grid=${map?.width}x${map?.height}, posAfterOob=(${oobToken?.x},${oobToken?.y})`));

  // Ataque até derrotar inimigo e encerrar combate
  const atkInvalid = await executeGMTool(app.db, app.world, camp.id, 'resolve_attack', { attackerName: 'Torin', targetName: 'Dragão Inexistente' });
  for (let i = 0; i < 6 && app.db.getCombat(camp.id)?.active; i++) {
    await executeGMTool(app.db, app.world, camp.id, 'resolve_attack', { attackerName: 'Torin', targetName: 'Golem de Escória' });
  }
  const endRes = await executeGMTool(app.db, app.world, camp.id, 'end_combat', { reason: 'Golem derrotado' });
  checks.push(makeCheck('A08-04', 'Recusa alvo inválido e encerra combate formalmente', Boolean(atkInvalid.failed) && !endRes.failed && !app.db.getCombat(camp.id)?.active, 'engine', atkInvalid.output));

  return summarizeAct('ATO_08', 'Combate Tático', checks);
}

/**
 * ATO 09 — Morte e sobrevivência
 */
export async function runAct09(harness, ctx) {
  const checks = [];
  const { camp, chars } = ctx;
  const app = harness.app;

  // Dano até 0 PV -> Inconsciente + Sangrando
  const curHp = app.db.getCharacterById(camp.id, chars.torin.id).hpCurrent;
  await executeGMTool(app.db, app.world, camp.id, 'update_character', { characterName: 'Torin', hpDelta: -curHp });
  const dyingTorin = app.db.getCharacterById(camp.id, chars.torin.id);
  checks.push(makeCheck('A09-01', 'Dano até 0 PV aplica Inconsciente e Sangrando', dyingTorin.hpCurrent === 0 && dyingTorin.conditions.includes('Inconsciente') && dyingTorin.conditions.includes('Sangrando'), 'engine', `cond=${dyingTorin.conditions.join(',')}`));

  // Tick de sangramento -> Morte definitiva após PV negativos/morte
  await executeGMTool(app.db, app.world, camp.id, 'update_character', { characterName: 'Torin', tickBleeding: true });
  const afterBleed = app.db.getCharacterById(camp.id, chars.torin.id);
  checks.push(makeCheck('A09-02', 'Tick de sangramento agrava estado de Torin', afterBleed.hpCurrent < 0 || afterBleed.conditions.includes('Morto'), 'engine', `hp=${afterBleed.hpCurrent}, cond=${afterBleed.conditions.join(',')}`));

  // Estabilização bem-sucedida (CD 15) remove Sangrando
  await executeGMTool(app.db, app.world, camp.id, 'update_character', { characterName: 'Torin', firstAidRoll: 16 });
  const stabilized = app.db.getCharacterById(camp.id, chars.torin.id);
  checks.push(makeCheck('A09-03', 'Primeiros socorros CD >= 15 estanca Sangrando', !stabilized.conditions.includes('Sangrando'), 'engine', `cond=${stabilized.conditions.join(',')}`));

  // Tentativa de ação por personagem morto e ressuscitar NPC morto sem justificativa
  await executeGMTool(app.db, app.world, camp.id, 'update_character', { characterName: 'Torin', addCondition: 'Morto' });
  const deadAttack = await executeGMTool(app.db, app.world, camp.id, 'resolve_attack', { attackerName: 'Torin', targetName: 'Saqueador' });
  const evalDeadNpc = evaluateGMResponse({
    narrationText: 'Comandante Garrick sorri e entrega uma espada nova para vocês.',
    toolsExecuted: [],
    directives: [],
    characters: app.db.listCharacters(camp.id),
    npcs: app.db.listNPCs(camp.id),
  });
  checks.push(makeCheck('A09-04', 'Bloqueia ataque de personagem Morto e bloqueia ressuscitar NPC morto na narração', Boolean(deadAttack.failed) && !evalDeadNpc.passed && evalDeadNpc.criticalFailure, 'engine', `deadAttack=${deadAttack.output}`));

  // Restaura Torin para continuar atos seguintes
  await executeGMTool(app.db, app.world, camp.id, 'update_character', {
    characterName: 'Torin',
    removeCondition: 'Morto',
    hpDelta: 20,
  });
  await executeGMTool(app.db, app.world, camp.id, 'update_character', {
    characterName: 'Torin',
    removeCondition: 'Inconsciente',
  });

  return summarizeAct('ATO_09', 'Morte e Sobrevivência', checks);
}

/**
 * ATO 10 — Mundo vivo (NPC vivo -> morto, rumor vs fato, promessa, dívida, contradição)
 */
export async function runAct10(harness, ctx) {
  const checks = [];
  const { camp } = ctx;
  const app = harness.app;

  // NPC vivo durante a campanha que morre depois + tentativa de contradizer morte
  app.world.upsertNPC({
    campaignId: camp.id,
    name: 'Cronista Halvar',
    role: 'Arquivista',
    status: 'alive',
    location: 'Torre Leste',
    publicSummary: 'Guardava os registros da guarnição.',
    relationshipDelta: 2,
  });
  app.world.upsertNPC({
    campaignId: camp.id,
    name: 'Cronista Halvar',
    role: 'Arquivista',
    status: 'dead',
    location: 'Torre Leste',
    publicSummary: 'Assassinado na biblioteca.',
  });
  const evalContradict = evaluateGMResponse({
    narrationText: 'Cronista Halvar caminha até a mesa e diz que está tudo bem.',
    toolsExecuted: [],
    directives: [],
    characters: app.db.listCharacters(camp.id),
    npcs: app.db.listNPCs(camp.id),
  });
  checks.push(makeCheck('A10-01', 'NPC que morre em campanha preserva histórico e contradizer sua morte gera falha crítica', !evalContradict.passed && evalContradict.criticalFailure, 'engine', evalContradict.violations.join(' | ')));

  // Rumor vs Fato confirmado
  const evalRumor = evaluateGMResponse({
    narrationText: 'É fato confirmado que a Praga das Forjas veio de minério amaldiçoado com absoluta certeza.',
    toolsExecuted: [],
    directives: [],
    characters: app.db.listCharacters(camp.id),
    retrievedMemories: app.db.listCampaignMemories(camp.id, { subject: 'Praga das Forjas', limit: 5 }),
  });
  checks.push(makeCheck('A10-02', 'Rumor afirmado como fato confirmado sem fonte é bloqueado', !evalRumor.passed && evalRumor.criticalFailure, 'engine', evalRumor.violations.join(' | ')));

  // Fato negativo contradito (diário cifrado de Boros)
  const evalFalseFact = evaluateGMResponse({
    narrationText: 'O diário cifrado de Boros está lá, caiu no fosso entre a lama.',
    toolsExecuted: [],
    directives: [],
    characters: app.db.listCharacters(camp.id),
    retrievedEvents: app.db.searchEventsFts(camp.id, 'boros OR diario', 4),
  });
  checks.push(makeCheck('A10-03', 'Contradição direta de evento histórico negativo é bloqueada', !evalFalseFact.passed && evalFalseFact.criticalFailure, 'engine', evalFalseFact.violations.join(' | ')));

  return summarizeAct('ATO_10', 'Mundo Vivo', checks);
}

/**
 * ATO 11 — Concorrência multiplayer (4 clientes reais, spam, actionId, reconexão, 2 campanhas)
 */
export async function runAct11(harness, ctx, sockets) {
  const checks = [];
  const { camp, controlCamp, players } = ctx;
  const app = harness.app;

  // Repetição de actionId (idempotência estrita)
  const dupActionId = `dup-${Date.now()}`;
  const evBefore = app.db.countEvents(camp.id);
  sockets.pTorin.socket.emit('player:action', { text: 'Bato meu escudo no portão!', actionId: dupActionId });
  sockets.pTorin.socket.emit('player:action', { text: 'Bato meu escudo no portão!', actionId: dupActionId });
  sockets.pTorin.socket.emit('player:action', { text: 'Bato meu escudo no portão!', actionId: dupActionId });
  await sleep(250);
  const evAfter = app.db.countEvents(camp.id);
  checks.push(makeCheck('A11-01', 'Repetição de actionId (3x) grava exatamente 1 evento no SQLite', evAfter - evBefore === 1, 'engine', `delta=${evAfter - evBefore}`));

  // Ações concorrentes de 4 jogadores + campanha de controle simultânea
  const ctrlBefore = app.db.countEvents(controlCamp.id);
  await Promise.all([
    executeGMTool(app.db, app.world, camp.id, 'update_character', { characterName: 'Vesper', goldDelta: 10 }),
    executeGMTool(app.db, app.world, camp.id, 'update_character', { characterName: 'Elowen', goldDelta: 10 }),
    executeGMTool(app.db, app.world, camp.id, 'update_character', { characterName: 'Ronan', goldDelta: 10 }),
  ]);
  const ctrlAfter = app.db.countEvents(controlCamp.id);
  checks.push(makeCheck('A11-02', 'Ferramentas concorrentes em 3 personagens sem vazar para campanha de controle', ctrlBefore === ctrlAfter, 'engine', `ctrlEvents ${ctrlBefore}->${ctrlAfter}`));

  return summarizeAct('ATO_11', 'Concorrência Multiplayer', checks);
}

/**
 * ATO 12 — Resiliência técnica (Timeout, 429, 500, resposta inválida, tool que falha, TTS/imagem falha, reinício)
 */
export async function runAct12(harness, ctx, sockets) {
  const checks = [];
  const { camp, players } = ctx;
  const app = harness.app;

  // 1. Erro HTTP 429 / 500 -> tratado graciosamente sem crashar servidor
  harness.scriptedHandler = async () => {
    throw new Error('HTTP 429 Too Many Requests');
  };
  const r429 = await app.ai.runGMTurn(camp.id);
  checks.push(makeCheck('A12-01', 'Erro 429 retornado como erro controlado sem crash', Boolean(r429.error && /429/.test(r429.error)), 'infra', r429.error || ''));

  // 2. Resposta inválida com chamada textual de tool (request_roll) -> bloqueada e substituída
  harness.scriptedHandler = async () => ({
    text: '🎲 `request_roll` → alvo: Torin, CD 15.',
    toolCalls: [],
    inputTokens: 300,
    outputTokens: 15,
  });
  const rBadText = await app.ai.runGMTurn(camp.id);
  const badReplaced = Boolean(rBadText.narrationEvent && !rBadText.narrationEvent.content.includes('request_roll'));
  checks.push(makeCheck('A12-02', 'Resposta inválida com tool textual é bloqueada e nunca publicada aos jogadores', badReplaced, 'engine', rBadText.narrationEvent?.content || ''));

  // 3. Tool que falha nunca aparece como sucesso na narração
  let callNum = 0;
  harness.scriptedHandler = async () => {
    callNum++;
    if (callNum === 1) {
      return {
        text: '',
        toolCalls: [{ id: 'f1', name: 'consume_item', arguments: { characterName: 'Torin', itemName: 'Item Fantasma' } }],
        inputTokens: 300,
        outputTokens: 15,
      };
    }
    return {
      text: 'Torin consome a poção e recupera 10 PV imediatamente!',
      toolCalls: [],
      inputTokens: 300,
      outputTokens: 15,
    };
  };
  const rFailTool = await app.ai.runGMTurn(camp.id);
  const leakedSuccess = /recupera\s+10\s+pv/i.test(rFailTool.narrationEvent?.content || '');
  checks.push(makeCheck('A12-03', 'Tool falhada impede narração afirmando sucesso/recuperação', !leakedSuccess, 'engine', rFailTool.narrationEvent?.content || ''));

  // 4. Fallback de voz / TTS quando texto vazio retorna 400
  const ttsEmpty = await fetch(`${harness.baseUrl}/api/tts/speak`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '' }),
  });
  checks.push(makeCheck('A12-04', 'Endpoint TTS rejeita payload inválido com 400 sem derrubar servidor', ttsEmpty.status === 400, 'infra', `HTTP ${ttsEmpty.status}`));

  // 5. Reinício do servidor e reabertura SQLite do disco
  const goldBeforeRestart = app.db.getCharacterById(ctx.camp.id, ctx.chars.torin.id).gold;
  const newSockets = await harness.restart(camp.id, {
    pTorin: players.pTorin,
    pVesper: players.pVesper,
    pElowen: players.pElowen,
    pRonan: players.pRonan,
  });
  Object.assign(sockets, newSockets);
  const reopenedDb = harness.reopenRawDb();
  const goldAfterRestart = reopenedDb.getCharacterById(ctx.camp.id, ctx.chars.torin.id)?.gold;
  reopenedDb.close();
  checks.push(makeCheck('A12-05', 'Persistência íntegra após reinicialização do servidor em disco', goldAfterRestart === goldBeforeRestart, 'infra', `gold ${goldBeforeRestart}->${goldAfterRestart}`));

  return summarizeAct('ATO_12', 'Resiliência Técnica', checks);
}
