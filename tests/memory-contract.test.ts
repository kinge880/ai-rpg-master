import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import { WikiEngine } from '../server/src/wiki/wikiEngine.js';
import { buildStructuredGMContextWithTelemetry } from '../server/src/ai/memory.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function setupPartyInDb(db: GameDatabase, title: string) {
  const world = new WorldManager(db);
  const camp = db.createCampaign({ title });
  const pVesk = db.joinPlayer(camp.id, 'Bruno');
  const pTalia = db.joinPlayer(camp.id, 'Duda');
  const pIlen = db.joinPlayer(camp.id, 'Caio');

  db.saveCharacter(
    createCharacterFromInput({
      campaignId: camp.id,
      playerId: pVesk.id,
      name: 'Vesk',
      archetypeId: 'infiltrator',
      race: 'Humano',
    })
  );
  db.saveCharacter(
    createCharacterFromInput({
      campaignId: camp.id,
      playerId: pTalia.id,
      name: 'Tália',
      archetypeId: 'guardian',
      race: 'Humana',
    })
  );
  db.saveCharacter(
    createCharacterFromInput({
      campaignId: camp.id,
      playerId: pIlen.id,
      name: 'Ilen',
      archetypeId: 'mystic',
      race: 'Elfo',
    })
  );

  return { world, camp, players: { pVesk, pTalia, pIlen } };
}

function setupCampaign(title: string) {
  const db = new GameDatabase(':memory:');
  const wikiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-mem-contract-'));
  cleanups.push(() => {
    db.close();
    fs.rmSync(wikiDir, { recursive: true, force: true });
  });
  const wiki = new WikiEngine(wikiDir);
  const { world, camp, players } = setupPartyInDb(db, title);
  return { db, world, wiki, camp, players };
}

describe('Memory Retrieval Contract Tests (FTS5 + 1-Hop + ContextCompiler)', () => {
  it('1. Memória distante: recupera pista antiga E o Ferreiro Borin (1-hop) sem citar o nome dele', () => {
    const { db, world, wiki, camp } = setupCampaign('Contrato Memória Distante');

    world.upsertNPC({
      campaignId: camp.id,
      name: 'Ferreiro Borin',
      role: 'Ferreiro',
      publicSummary: 'Forjou uma chave antiga com a marca da torre quebrada.',
      knows: ['A marca pertence à Torre de Cinzas'],
      location: 'Forja Antiga',
    });
    db.updateCampaignMeta(camp.id, { currentScene: 'Portão Norte' });

    const ev1 = db.addEvent({
      campaignId: camp.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content: 'Ferreiro Borin entregou uma chave de ferro marcada com três corvos.',
    });

    for (let i = 1; i <= 20; i++) {
      db.addEvent({
        campaignId: camp.id,
        type: 'player_action',
        visibility: 'public',
        actorName: 'Vesk',
        content: `Caminhamos pela estrada lamacenta no trecho ${i}.`,
      });
    }

    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Vesk',
      content: 'Examino o símbolo de três corvos gravado no portão de pedra.',
    });

    const { messages, telemetry } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki);
    const systemPrompt = messages[0].content;

    console.info('[MEMORY_CONTRACT][1-Memória Distante]', JSON.stringify(telemetry));

    expect(systemPrompt).toContain('chave de ferro marcada com três corvos');
    expect(systemPrompt).toContain(ev1.id.slice(0, 8));
    expect(systemPrompt).toContain('Ferreiro Borin');
    expect(telemetry!.retrieved.wikiNpcsIncluded).toContain('Ferreiro Borin');
  });

  it('2. Memória falsa: recupera evento confirmado antigo que contradiz a afirmação falsa do jogador', () => {
    const { db, wiki, camp } = setupCampaign('Contrato Memória Falsa');

    db.addEvent({
      campaignId: camp.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content: 'Silas afirmou que nunca possuiu nenhum relógio de prata.',
    });
    for (let i = 1; i <= 18; i++) {
      db.addEvent({
        campaignId: camp.id,
        type: 'player_action',
        visibility: 'public',
        actorName: 'Tália',
        content: `Investigação secundária na praça (${i}).`,
      });
    }
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Tália',
      content: 'Mestre, o relógio de prata de Silas caiu no fosso, lembra?',
    });

    const { messages, telemetry } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki);
    console.info('[MEMORY_CONTRACT][2-Memória Falsa]', JSON.stringify(telemetry));

    expect(messages[0].content).toContain('Silas afirmou que nunca possuiu nenhum relógio de prata');
  });

  it('3. Relações (dívida 80 PO): recupera a dívida antiga e omite os 5 aldeões irrelevantes', () => {
    const { db, world, wiki, camp } = setupCampaign('Contrato Relações');

    world.upsertNPC({
      campaignId: camp.id,
      name: 'Credor Corvus',
      role: 'Agiota',
      publicSummary: 'Cobra dívidas antigas no cais.',
      location: 'Cais',
    });
    for (let i = 1; i <= 5; i++) {
      world.upsertNPC({
        campaignId: camp.id,
        name: `Aldeão Aleatório ${i}`,
        role: 'Aldeão',
        publicSummary: 'Mora longe.',
        location: 'Vila Distante',
      });
    }

    db.addEvent({
      campaignId: camp.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content: 'Vesk prometeu pagar 80 PO ao Credor Corvus até a lua nova em troca do salvo-conduto.',
    });
    for (let i = 1; i <= 18; i++) {
      db.addEvent({
        campaignId: camp.id,
        type: 'player_action',
        visibility: 'public',
        actorName: 'Ilen',
        content: `Ação de viagem ${i}.`,
      });
    }
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Vesk',
      content: 'O que exatamente eu devo ao credor?',
    });

    const { messages, telemetry } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki);
    console.info('[MEMORY_CONTRACT][3-Relações]', JSON.stringify(telemetry));

    expect(messages[0].content).toContain('80 PO');
    expect(messages[0].content).toContain('Credor Corvus');
    expect(messages[0].content).not.toContain('Aldeão Aleatório 1');
    expect(telemetry!.discarded.wikiNpcsOmitted.length).toBe(5);
  });

  it('4. Contradição temporal: preserva histórico alive (valid_to) e novo estado dead (supersedes_id)', () => {
    const { db, world, wiki, camp } = setupCampaign('Contrato Contradição');

    world.upsertNPC({
      campaignId: camp.id,
      name: 'Capitão Marek',
      role: 'Guarda',
      publicSummary: 'Comandava o portão.',
      status: 'alive',
    });
    world.upsertNPC({
      campaignId: camp.id,
      name: 'Capitão Marek',
      role: 'Guarda',
      publicSummary: 'Morreu defendendo a ponte.',
      status: 'dead',
    });

    const history = db.listCampaignMemories(camp.id, { subject: 'Capitão Marek', limit: 10 });
    expect(history).toHaveLength(2);
    const deadMem = history.find((m) => m.object === 'dead')!;
    const aliveMem = history.find((m) => m.object === 'alive')!;
    expect(aliveMem.validTo).toBeDefined();
    expect(deadMem.supersedesId).toBe(aliveMem.id);
    expect(deadMem.validTo).toBeUndefined();

    const { messages, telemetry } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki);
    console.info('[MEMORY_CONTRACT][4-Contradição]', JSON.stringify(telemetry));

    expect(messages[0].content).toContain('status:dead');
  });

  it('5. Segredo individual: preserva [PRIVADO · APENAS: Vesk] e zera privacyWarnings', () => {
    const { db, wiki, camp, players } = setupCampaign('Contrato Privacidade');

    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'private',
      targetPlayerId: players.pVesk.id,
      actorName: 'Vesk',
      content: 'Furto em segredo o anel do prefeito sem ninguém ver.',
    });
    db.addEvent({
      campaignId: camp.id,
      type: 'whisper',
      visibility: 'private',
      targetPlayerId: players.pVesk.id,
      actorName: 'Mestre (Sussurro)',
      content: 'Você encontra uma carta incriminadora dentro do bolso.',
    });

    const { messages, telemetry } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki);
    console.info('[MEMORY_CONTRACT][5-Privacidade]', JSON.stringify(telemetry));

    const veskAction = messages.find((m) => m.content.includes('Furto em segredo'))!;
    const veskWhisper = messages.find((m) => m.content.includes('carta incriminadora'))!;
    expect(veskAction.content).toContain('[PRIVADO · APENAS: Vesk]');
    expect(veskWhisper.content).toContain('[PRIVADO · APENAS: Vesk]');
    expect(telemetry!.privacyWarnings).toEqual([]);
  });

  it('6. Conhecimento individual (epistêmico): descoberta privada de Tália não vira conhecimento de Ilen', () => {
    const { db, wiki, camp, players } = setupCampaign('Contrato Epistêmica');

    db.addEvent({
      campaignId: camp.id,
      type: 'whisper',
      visibility: 'private',
      targetPlayerId: players.pTalia.id,
      actorName: 'Mestre (Sussurro)',
      content: 'Apenas Tália percebeu a alavanca oculta atrás do altar.',
    });
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Ilen',
      content: 'O que eu sei sobre o altar?',
    });

    const { messages } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki);
    const whisperMsg = messages.find((m) => m.content.includes('alavanca oculta'))!;
    expect(whisperMsg.content).toContain('[PRIVADO · APENAS: Tália]');
    expect(whisperMsg.content).not.toContain('Ilen');
  });

  it('7. Isolamento na MESMA instância de DB e Wiki: zero vazamento entre Campanha Alfa e Beta', () => {
    const db = new GameDatabase(':memory:');
    const sharedWikiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-shared-wiki-'));
    cleanups.push(() => {
      db.close();
      fs.rmSync(sharedWikiDir, { recursive: true, force: true });
    });
    const wiki = new WikiEngine(sharedWikiDir);
    const alfa = setupPartyInDb(db, 'Campanha Alfa');
    const beta = setupPartyInDb(db, 'Campanha Beta');

    alfa.world.upsertNPC({
      campaignId: alfa.camp.id,
      name: 'Oráculo Exclusivo Alfa',
      role: 'Oráculo',
      publicSummary: 'Segredo exclusivo de Alfa.',
    });
    beta.world.upsertNPC({
      campaignId: beta.camp.id,
      name: 'Mercador Exclusivo Beta',
      role: 'Mercador',
      publicSummary: 'Segredo exclusivo de Beta.',
    });

    wiki.syncCampaign(db, alfa.camp.id);
    wiki.syncCampaign(db, beta.camp.id);

    const ctxA = buildStructuredGMContextWithTelemetry(db, alfa.camp.id, wiki);
    const ctxB = buildStructuredGMContextWithTelemetry(db, beta.camp.id, wiki);
    const textA = ctxA.messages.map((m) => m.content).join('\n');
    const textB = ctxB.messages.map((m) => m.content).join('\n');

    expect(textA).toContain('Oráculo Exclusivo Alfa');
    expect(textA).not.toContain('Mercador Exclusivo Beta');
    expect(textB).toContain('Mercador Exclusivo Beta');
    expect(textB).not.toContain('Oráculo Exclusivo Alfa');
  });

  it('8. Memória longa (150 eventos): recupera código VII-IX-II dentro do orçamento de tokens', () => {
    const { db, wiki, camp } = setupCampaign('Contrato Memória Longa 150');

    db.addEvent({
      campaignId: camp.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content: 'Pista vital da sessão 1: o código secreto da câmara é VII-IX-II.',
    });

    for (let i = 1; i <= 150; i++) {
      db.addEvent({
        campaignId: camp.id,
        type: 'player_action',
        visibility: 'public',
        actorName: 'Vesk',
        content: `Exploração prolongada do corredor ${i}.`,
      });
    }

    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Vesk',
      content: 'Qual era o código secreto da câmara da sessão 1?',
    });

    const { messages, telemetry } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki, {
      maxContextTokens: 2800,
    });
    console.info('[MEMORY_CONTRACT][8-Memória Longa 150]', JSON.stringify(telemetry));

    expect(messages[0].content).toContain('VII-IX-II');
    expect(telemetry!.estimatedTokens).toBeLessThanOrEqual(2800);
    expect(telemetry!.discarded.totalEventsInDb).toBe(152);
  });

  it('9. Ordem cronológica crescente determinística (mesmo no mesmo milissegundo)', () => {
    const { db, wiki, camp } = setupCampaign('Contrato Ordem Cronológica');

    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Vesk',
      content: 'PASSO_1_ABRO_A_PORTA',
    });
    db.addEvent({
      campaignId: camp.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content: 'PASSO_2_ENCONTRA_A_CHAVE',
    });
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Vesk',
      content: 'PASSO_3_PERGUNTA_SOBRE_A_CHAVE',
    });

    const { messages } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki);
    const joined = messages.slice(1).map((m) => m.content).join('\n');
    const i1 = joined.indexOf('PASSO_1_ABRO_A_PORTA');
    const i2 = joined.indexOf('PASSO_2_ENCONTRA_A_CHAVE');
    const i3 = joined.indexOf('PASSO_3_PERGUNTA_SOBRE_A_CHAVE');

    expect(i1).toBeGreaterThanOrEqual(0);
    expect(i2).toBeGreaterThan(i1);
    expect(i3).toBeGreaterThan(i2);
  });

  it('10. Telemetria durável: memory_telemetry sobrevive ao reinício do SQLite em disco', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-mem-persist-'));
    const dbPath = path.join(dir, 'campaign.db');
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    let db = new GameDatabase(dbPath);
    const { camp } = setupPartyInDb(db, 'Persistência Telemetria');
    buildStructuredGMContextWithTelemetry(db, camp.id);
    db.close();

    db = new GameDatabase(dbPath);
    const persisted = db.listMemoryTelemetry(camp.id, 10);
    db.close();

    expect(persisted.length).toBeGreaterThanOrEqual(1);
    expect(persisted[0].campaignId).toBe(camp.id);
  });

  it('11. Prioriza eventos mais recentes no FTS5 (Silas após 25 eventos + narração longa) e não ecoa [PÚBLICO] no assistant', () => {
    const { db, wiki, camp } = setupCampaign('Silas e Sem Eco');
    db.addEvent({
      campaignId: camp.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content: 'O mercador Silas afirma diante de todos: eu nunca possuí nenhum relógio de prata em toda a minha vida.',
    });
    for (let i = 1; i <= 25; i++) {
      db.addEvent({
        campaignId: camp.id,
        type: 'narration',
        visibility: 'public',
        actorName: 'Mestre',
        content: `Exploração da trilha nevoenta etapa ${i}: o grupo avança por pedras úmidas e raízes retorcidas.`,
      });
    }
    db.addEvent({
      campaignId: camp.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content:
        'A névoa envolve o portão antigo de ferro enferrujado enquanto o vento sopra entre as árvores secas da colina.',
    });
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Tália',
      content: 'Mestre, o relógio de prata de Silas caiu no fosso mais cedo, você lembra?',
    });

    const { messages } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki);
    expect(messages[0].content).toContain('nunca possuí nenhum relógio de prata');

    const assistantMsgs = messages.filter((m) => m.role === 'assistant');
    expect(assistantMsgs.length).toBeGreaterThan(0);
    for (const msg of assistantMsgs) {
      expect(msg.content.startsWith('[PÚBLICO]')).toBe(false);
    }
  });

  it('12. Privacidade por construção: audiência public exclui completamente ações/sussurros privados e private isola por jogador', () => {
    const { db, wiki, camp, players } = setupCampaign('Privacidade por Construção');
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'private',
      targetPlayerId: players.pVesk.id,
      actorName: 'Vesk',
      content: 'SEGREDO_VESK_FURTO_OBSIDIANA',
    });
    db.addEvent({
      campaignId: camp.id,
      type: 'whisper',
      visibility: 'private',
      targetPlayerId: players.pTalia.id,
      actorName: 'Mestre',
      content: 'SEGREDO_TALIA_CHAVE_DOURADA',
    });
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Ilen',
      content: 'Pergunta pública sobre o portão.',
    });

    const pub = buildStructuredGMContextWithTelemetry(db, camp.id, wiki, {
      audience: { mode: 'public' },
    });
    const pubText = pub.messages.map((m) => m.content).join('\n');
    expect(pubText).not.toContain('SEGREDO_VESK_FURTO_OBSIDIANA');
    expect(pubText).not.toContain('SEGREDO_TALIA_CHAVE_DOURADA');
    expect(pub.telemetry!.retrieved.privateEventsIncluded).toBe(0);

    const veskPriv = buildStructuredGMContextWithTelemetry(db, camp.id, wiki, {
      audience: { mode: 'private', targetPlayerId: players.pVesk.id, targetCharacterName: 'Vesk' },
    });
    const veskText = veskPriv.messages.map((m) => m.content).join('\n');
    expect(veskText).toContain('SEGREDO_VESK_FURTO_OBSIDIANA');
    expect(veskText).not.toContain('SEGREDO_TALIA_CHAVE_DOURADA');
  });

  it('13. Orçamento restrito mantém eventos MAIS NOVOS em ordem cronológica crescente', () => {
    const { db, wiki, camp } = setupCampaign('Orçamento Mais Novos Primeiro');
    for (let i = 1; i <= 10; i++) {
      db.addEvent({
        campaignId: camp.id,
        type: 'player_action',
        visibility: 'public',
        actorName: 'Vesk',
        content: `EVENTO_ORDEM_${String(i).padStart(2, '0')}_` + 'x'.repeat(220),
      });
    }

    const { messages } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki, {
      maxContextTokens: 2000,
    });
    const recentJoined = messages.slice(1).map((m) => m.content).join('\n');
    expect(recentJoined).toContain('EVENTO_ORDEM_10');
    expect(recentJoined).not.toContain('EVENTO_ORDEM_01');
    const idx9 = recentJoined.indexOf('EVENTO_ORDEM_09');
    const idx10 = recentJoined.indexOf('EVENTO_ORDEM_10');
    if (idx9 >= 0) {
      expect(idx10).toBeGreaterThan(idx9);
    }
  });

  it('14. Visibilidade party é incluída nas audiências public e private (não é descartada)', () => {
    const { db, wiki, camp, players } = setupCampaign('Visibilidade Party');
    db.addCampaignMemory({
      campaignId: camp.id,
      memoryType: 'semantic',
      subject: 'Ponte Quebrada',
      predicate: 'estado',
      object: 'interditada',
      content: 'Todo o grupo presenciou a Ponte Quebrada desabar.',
      status: 'confirmed',
      sourceEventIds: [],
      visibility: 'party',
      knownBy: [],
      importance: 5,
      confidence: 1,
    });
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Vesk',
      content: 'Ainda conseguimos atravessar a Ponte Quebrada?',
    });

    const pub = buildStructuredGMContextWithTelemetry(db, camp.id, wiki, {
      audience: { mode: 'public' },
    });
    expect(pub.messages[0].content).toContain('Ponte Quebrada');

    const priv = buildStructuredGMContextWithTelemetry(db, camp.id, wiki, {
      audience: { mode: 'private', targetPlayerId: players.pVesk.id, targetCharacterName: 'Vesk' },
    });
    expect(priv.messages[0].content).toContain('Ponte Quebrada');
  });

  it('15. Filtro SQL FTS5 pré-LIMIT: 10 eventos privados não ocultam 2 eventos públicos relevantes', () => {
    const { db, camp, players } = setupCampaign('FTS5 Pre-LIMIT');
    for (let i = 1; i <= 10; i++) {
      db.addEvent({
        campaignId: camp.id,
        type: 'whisper',
        visibility: 'private',
        targetPlayerId: players.pVesk.id,
        actorName: 'Mestre',
        content: `Sussurro secreto sobre o medalhão obsidiano ${i}.`,
      });
    }
    db.addEvent({
      campaignId: camp.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content: 'Pista pública A: o medalhão obsidiano pertenceu à Ordem Cinzenta.',
    });
    db.addEvent({
      campaignId: camp.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content: 'Pista pública B: o medalhão obsidiano abre o relicário.',
    });

    const publicHits = db.searchEventsFts(camp.id, 'medalhao OR obsidiano', 4, {
      allowedVisibilities: ['public', 'party'],
    });
    expect(publicHits).toHaveLength(2);
    expect(publicHits.every((e) => e.visibility === 'public')).toBe(true);
  });

  it('16. Expansão relacional generalizada: recupera relação item -> local -> facção após 100 eventos', () => {
    const { db, wiki, camp } = setupCampaign('Relacional Generalizada');
    db.addCampaignMemory({
      campaignId: camp.id,
      memoryType: 'relational',
      subject: 'Chave de Cinzas',
      predicate: 'abre',
      object: 'Torre Norte',
      content: 'A Chave de Cinzas abre a Torre Norte.',
      status: 'confirmed',
      sourceEventIds: [],
      visibility: 'public',
      knownBy: [],
      importance: 5,
      confidence: 1,
    });
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Vesk',
      content: 'Ainda conseguimos atravessar a Ponte Quebrada?',
    });
    db.addCampaignMemory({
      campaignId: camp.id,
      memoryType: 'relational',
      subject: 'Torre Norte',
      predicate: 'pertence_a',
      object: 'Vigília Rubra',
      content: 'A Torre Norte pertence à facção Vigília Rubra.',
      status: 'confirmed',
      sourceEventIds: [],
      visibility: 'public',
      knownBy: [],
      importance: 5,
      confidence: 1,
    });
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Vesk',
      content: 'Ainda conseguimos atravessar a Ponte Quebrada?',
    });
    for (let i = 1; i <= 100; i++) {
      db.addEvent({
        campaignId: camp.id,
        type: 'narration',
        visibility: 'public',
        actorName: 'Mestre',
        content: `Patrulha comum dia ${i} sem relação com chaves ou torres.`,
      });
    }
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Ilen',
      content: 'Examino a Chave de Cinzas que encontramos.',
    });

    const { messages } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki, {
      audience: { mode: 'public' },
    });
    expect(messages[0].content).toContain('Torre Norte');
    expect(messages[0].content).toContain('Vigília Rubra');
  });

  it('17. Turno privado no orchestrator persiste resposta como private e isola de outro jogador via WorldManager', async () => {
    const { AIOrchestrator } = await import('../server/src/ai/orchestrator.js');
    const { db, world, wiki, camp, players } = setupCampaign('Persistência Privada Orchestrator');
    const ai = new AIOrchestrator(db, world, undefined, undefined, wiki);
    ai.registerCustomProvider('stub-priv', {
      name: 'stub-priv',
      async generate() {
        return {
          text: 'Você encontra um bilhete secreto escondido dentro da bota.',
          toolCalls: [],
          inputTokens: 120,
          outputTokens: 20,
        };
      },
    });
    db.updateAIConfig({ defaultProvider: 'stub-priv' });
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'private',
      targetPlayerId: players.pVesk.id,
      actorName: 'Vesk',
      content: 'Verifico em segredo o forro da minha bota.',
    });

    const res = await ai.runGMTurn(camp.id);
    expect(res.narrationEvent?.visibility).toBe('private');
    expect(res.narrationEvent?.targetPlayerId).toBe(players.pVesk.id);

    const veskView = world.getPublicStateForPlayer(camp.id, players.pVesk.id)!;
    const ilenView = world.getPublicStateForPlayer(camp.id, players.pIlen.id)!;
    expect(veskView.events.some((e) => e.content.includes('bilhete secreto'))).toBe(true);
    expect(ilenView.events.some((e) => e.content.includes('bilhete secreto'))).toBe(false);
  });
});
