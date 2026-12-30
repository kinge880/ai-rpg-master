import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';

describe('Persistência SQLite e Isolamento de Segredos', () => {
  it('persiste campanha, reabre do disco e nunca vaza segredos para jogadores', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-test-'));
    const dbPath = path.join(tmpDir, 'test.db');

    let db = new GameDatabase(dbPath);
    let world = new WorldManager(db);

    const campaign = db.createCampaign({ title: 'Sombra de Valenmoor' });
    const p1 = db.joinPlayer(campaign.id, 'Bruno');
    const p2 = db.joinPlayer(campaign.id, 'Ana');

    const char1 = createCharacterFromInput({
      campaignId: campaign.id,
      playerId: p1.id,
      name: 'Kaelen',
      archetypeId: 'vanguard',
      race: 'Humano',
    });
    db.saveCharacter(char1);

    world.updateNarrativePlan(campaign.id, {
      worldBible: 'SEGREDO ABSOLUTO DO MUNDO',
      sceneLocation: 'Vila',
      hiddenThreats: ['Dragão dormindo sob a praça'],
      npcLies: ['Prefeito é o traidor'],
    });

    world.upsertNPC({
      campaignId: campaign.id,
      name: 'Aldric',
      role: 'Prefeito',
      publicSummary: 'Prefeito simpático.',
      knows: ['O ritual ocorre hoje'],
      wants: ['Expulsar o grupo'],
      hiddenAgenda: 'AGENDA SECRETA DO PREFEITO',
    });

    db.addEvent({
      campaignId: campaign.id,
      type: 'whisper',
      visibility: 'private',
      targetPlayerId: p1.id,
      actorName: 'Mestre',
      content: 'SUSSURRO EXCLUSIVO PARA BRUNO',
    });

    db.close();

    // Reopen database from disk
    db = new GameDatabase(dbPath);
    world = new WorldManager(db);

    const restored = db.getCampaignById(campaign.id);
    expect(restored?.title).toBe('Sombra de Valenmoor');

    const stateP1 = world.getPublicStateForPlayer(campaign.id, p1.id)!;
    const stateP2 = world.getPublicStateForPlayer(campaign.id, p2.id)!;

    // P1 sees their whisper, P2 does NOT
    expect(stateP1.events.some((e) => e.content.includes('SUSSURRO EXCLUSIVO'))).toBe(true);
    expect(stateP2.events.some((e) => e.content.includes('SUSSURRO EXCLUSIVO'))).toBe(false);

    // Neither player receives worldBible or hiddenAgenda in public state
    const serializedP1 = JSON.stringify(stateP1);
    expect(serializedP1).not.toContain('SEGREDO ABSOLUTO DO MUNDO');
    expect(serializedP1).not.toContain('AGENDA SECRETA DO PREFEITO');
    expect(serializedP1).not.toContain('Dragão dormindo sob a praça');

    // Admin X-Ray sees everything
    const xray = world.getAdminXRay(campaign.id)!;
    expect(xray.worldBible).toContain('SEGREDO ABSOLUTO DO MUNDO');
    expect(xray.npcs[0].hiddenAgenda).toContain('AGENDA SECRETA DO PREFEITO');

    // Exclusão em cascata
    expect(db.deleteCampaign(campaign.id)).toBe(true);
    expect(db.getCampaignById(campaign.id)).toBeUndefined();
    expect(db.listPlayers(campaign.id).length).toBe(0);
    expect(db.listCharacters(campaign.id).length).toBe(0);
    expect(db.deleteCampaign(campaign.id)).toBe(false);

    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
