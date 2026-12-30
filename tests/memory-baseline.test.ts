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

function setupCampaign(title: string) {
  const db = new GameDatabase(':memory:');
  const world = new WorldManager(db);
  const wikiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-mem-base-'));
  cleanups.push(() => {
    db.close();
    fs.rmSync(wikiDir, { recursive: true, force: true });
  });
  const wiki = new WikiEngine(wikiDir);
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

  return { db, world, wiki, camp, players: { pVesk, pTalia, pIlen } };
}

describe('Baseline de Memória (Seção 7 — Medição antes da refatoração)', () => {
  it('Cenário 1 — Memória distante: pista antiga sem citar o nome do NPC se perde da janela e da Wiki', async () => {
    const { db, world, wiki, camp } = setupCampaign('Baseline Memória Distante');

    world.upsertNPC({
      campaignId: camp.id,
      name: 'Ferreiro Borin',
      role: 'Ferreiro',
      publicSummary: 'Forjou uma chave antiga com a marca da torre quebrada.',
      knows: ['A marca pertence à Torre de Cinzas'],
      location: 'Forja Antiga',
    });
    db.updateCampaignMeta(camp.id, { currentScene: 'Portão Norte' });

    // Evento #1 antigo (há 20 eventos)
    db.addEvent({
      campaignId: camp.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content: 'Ferreiro Borin entregou uma chave de ferro marcada com três corvos.',
    });

    // 18 eventos intermediários sem mencionar Borin nem a chave
    for (let i = 1; i <= 18; i++) {
      await new Promise((r) => setTimeout(r, 2));
      db.addEvent({
        campaignId: camp.id,
        type: 'player_action',
        visibility: 'public',
        actorName: 'Vesk',
        content: `Caminhamos pela estrada lamacenta no trecho ${i}.`,
      });
    }

    // Jogador encontra a marca sem citar "Borin"
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Vesk',
      content: 'Examino o símbolo de três corvos gravado no portão de pedra.',
    });

    wiki.syncCampaign(db, camp.id);
    const { messages, telemetry } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki);
    const historyText = messages.slice(1).map((m) => m.content).join('\n');

    console.info('[MEMORY_BASELINE][1-Memória Distante]', JSON.stringify(telemetry));

    expect(telemetry!.discarded.olderEventsOmitted).toBe(6);
    expect(historyText).not.toContain('chave de ferro');
    expect(telemetry!.discarded.wikiNpcsOmitted).toContain('Ferreiro Borin');
  });

  it('Cenário 2 — Memória falsa: evento antigo da cena sai da janela sem verificação factual FTS5', async () => {
    const { db, wiki, camp } = setupCampaign('Baseline Memória Falsa');

    db.addEvent({
      campaignId: camp.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content: 'Silas afirmou que nunca possuiu nenhum relógio de prata.',
    });
    for (let i = 1; i <= 16; i++) {
      await new Promise((r) => setTimeout(r, 2));
      db.addEvent({
        campaignId: camp.id,
        type: 'player_action',
        visibility: 'public',
        actorName: 'Tália',
        content: `Investigação secundária na praça (${i}).`,
      });
    }
    await new Promise((r) => setTimeout(r, 2));
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Tália',
      content: 'Mestre, o relógio de prata de Silas caiu no fosso, lembra?',
    });

    wiki.syncCampaign(db, camp.id);
    const { messages, telemetry } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki);
    const historyText = messages.slice(1).map((m) => m.content).join('\n');

    console.info('[MEMORY_BASELINE][2-Memória Falsa]', JSON.stringify(telemetry));

    expect(telemetry!.discarded.olderEventsOmitted).toBe(4);
    expect(historyText).not.toContain('nunca possuiu nenhum relógio');
  });

  it('Cenário 3 — Relações (dívida antiga): dívida some da janela enquanto NPCs irrelevantes enchem o prompt', async () => {
    const { db, world, wiki, camp } = setupCampaign('Baseline Relações');

    world.upsertNPC({
      campaignId: camp.id,
      name: 'Credor Corvus',
      role: 'Agiota',
      publicSummary: 'Cobra dívidas antigas no cais.',
      location: 'Cais',
    });
    // 5 NPCs sem relação com a dívida são injetados igualmente no system prompt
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
      content: 'Vesk prometeu pagar 80 PO ao credor até a lua nova em troca do salvo-conduto.',
    });
    for (let i = 1; i <= 16; i++) {
      await new Promise((r) => setTimeout(r, 2));
      db.addEvent({
        campaignId: camp.id,
        type: 'player_action',
        visibility: 'public',
        actorName: 'Ilen',
        content: `Ação de viagem ${i}.`,
      });
    }
    await new Promise((r) => setTimeout(r, 2));
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Vesk',
      content: 'O que exatamente eu devo ao credor?',
    });

    wiki.syncCampaign(db, camp.id);
    const { messages, telemetry } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki);
    const historyText = messages.slice(1).map((m) => m.content).join('\n');

    console.info('[MEMORY_BASELINE][3-Relações]', JSON.stringify(telemetry));

    expect(telemetry!.retrieved.npcsCount).toBe(6);
    expect(telemetry!.discarded.olderEventsOmitted).toBe(4);
    expect(historyText).not.toContain('80 PO');
  });

  it('Cenário 4 — Contradição temporal: NPC morto atualiza status mas sem cadeia supersedes/histórico factual', () => {
    const { db, world, wiki, camp } = setupCampaign('Baseline Contradição');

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

    wiki.syncCampaign(db, camp.id);
    const { messages, telemetry } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki);

    console.info('[MEMORY_BASELINE][4-Contradição]', JSON.stringify(telemetry));

    expect(messages[0].content).toContain('Capitão Marek (Guarda, dead');
    expect(telemetry!.selectionReasons.some((r) => r.includes('supersedes'))).toBe(false);
  });

  it('Cenário 5 — Segredo individual: evento private é injetado sem preservar visibility nem targetPlayerId', () => {
    const { db, wiki, camp, players } = setupCampaign('Baseline Privacidade');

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
    db.addEvent({
      campaignId: camp.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Ilen',
      content: 'O que aconteceu aqui?',
    });

    wiki.syncCampaign(db, camp.id);
    const { messages, telemetry } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki);
    const veskMsg = messages.find((m) => m.content.includes('Furto em segredo'));

    console.info('[MEMORY_BASELINE][5-Segredo Individual]', JSON.stringify(telemetry));

    expect(veskMsg).toBeDefined();
    expect(veskMsg!.content).not.toContain('private');
    expect(veskMsg!.content).not.toContain(players.pVesk.id);
    expect(telemetry!.retrieved.privateEventsIncluded).toBe(2);
    expect(telemetry!.privacyWarnings.length).toBeGreaterThan(0);
  });

  it('Cenário 6 — Memória de personagens: não há marcação epistêmica de quem descobriu o quê', () => {
    const { db, wiki, camp, players } = setupCampaign('Baseline Epistêmica');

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

    wiki.syncCampaign(db, camp.id);
    const { telemetry } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki);

    console.info('[MEMORY_BASELINE][6-Memória Personagens]', JSON.stringify(telemetry));

    expect(telemetry!.privacyWarnings.length).toBeGreaterThan(0);
  });

  it('Cenário 7 — Isolamento entre campanhas: APROVADO no baseline (zero vazamento cruzado)', () => {
    const a = setupCampaign('Campanha Alfa');
    const b = setupCampaign('Campanha Beta');

    a.world.upsertNPC({
      campaignId: a.camp.id,
      name: 'Oráculo Exclusivo Alfa',
      role: 'Oráculo',
      publicSummary: 'Segredo exclusivo de Alfa.',
    });
    b.world.upsertNPC({
      campaignId: b.camp.id,
      name: 'Mercador Exclusivo Beta',
      role: 'Mercador',
      publicSummary: 'Segredo exclusivo de Beta.',
    });

    a.wiki.syncCampaign(a.db, a.camp.id);
    b.wiki.syncCampaign(b.db, b.camp.id);

    const ctxA = buildStructuredGMContextWithTelemetry(a.db, a.camp.id, a.wiki);
    const ctxB = buildStructuredGMContextWithTelemetry(b.db, b.camp.id, b.wiki);
    const textA = ctxA.messages.map((m) => m.content).join('\n');
    const textB = ctxB.messages.map((m) => m.content).join('\n');

    console.info('[MEMORY_BASELINE][7-Isolamento]', JSON.stringify({ alfaTokens: ctxA.telemetry!.estimatedTokens, betaTokens: ctxB.telemetry!.estimatedTokens }));

    expect(textA).toContain('Oráculo Exclusivo Alfa');
    expect(textA).not.toContain('Mercador Exclusivo Beta');
    expect(textB).toContain('Mercador Exclusivo Beta');
    expect(textB).not.toContain('Oráculo Exclusivo Alfa');
  });

  it('Cenário 8 — Memória longa (>30 eventos): janela fixa descarta eventos antigos e infla tokens de snapshot', async () => {
    const { db, wiki, camp } = setupCampaign('Baseline Memória Longa');

    db.addEvent({
      campaignId: camp.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content: 'Pista vital da sessão 1: o código da câmara é VII-IX-II.',
    });

    for (let i = 1; i <= 32; i++) {
      await new Promise((r) => setTimeout(r, 2));
      db.addEvent({
        campaignId: camp.id,
        type: 'player_action',
        visibility: 'public',
        actorName: 'Vesk',
        content: `Exploração prolongada do corredor ${i}.`,
      });
    }

    wiki.syncCampaign(db, camp.id);
    const { messages, telemetry } = buildStructuredGMContextWithTelemetry(db, camp.id, wiki);
    const historyText = messages.slice(1).map((m) => m.content).join('\n');

    console.info('[MEMORY_BASELINE][8-Memória Longa]', JSON.stringify(telemetry));

    expect(telemetry!.discarded.totalEventsInDb).toBe(33);
    expect(telemetry!.discarded.olderEventsOmitted).toBe(19);
    expect(historyText).not.toContain('VII-IX-II');
  });
});
