import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GameDatabase } from '../server/src/db/database.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import { BackupError, exportBackup, restoreBackup } from '../server/src/play/campaignBackup.js';

describe('Backup da mesa', () => {
  let dir: string;
  let db: GameDatabase;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-'));
    db = new GameDatabase(path.join(dir, 'jogo.db'));
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const table = () => {
    const c = db.createCampaign({ title: 'A Ponte' });
    const p = db.joinPlayer(c.id, 'Ana');
    db.saveCharacter(createCharacterFromInput({ campaignId: c.id, playerId: p.id, name: 'Lia', race: 'Humano', archetypeId: 'guardian' }));
    db.saveGmNotes(c.id, ['O sino nunca toca']);
    // Uma gravação só: no disco, 2.100 separadas levam segundos.
    db.runInTransaction(c.id, () => {
      for (let i = 0; i < 2100; i++) db.addEvent({ campaignId: c.id, type: 'narration', visibility: i === 5 ? 'private' : 'public', targetPlayerId: i === 5 ? p.id : undefined, content: `cena ${i}` });
    });
    return { c, p, file: () => JSON.parse(JSON.stringify(exportBackup(db, c.id))) };
  };

  it('volta inteira depois de apagada, com o mesmo código e o acesso dos celulares', () => {
    const { c, p, file } = table();
    const saved = file();
    db.deleteCampaign(c.id);
    const { campaign } = restoreBackup(db, saved);
    expect(campaign.roomCode).toBe(c.roomCode);
    const ana = db.getPlayerByToken(campaign.id, p.sessionToken)!;
    expect(ana).toMatchObject({ name: 'Ana', online: false });
    expect(db.getCharacterByPlayerId(campaign.id, ana.id)).toMatchObject({ name: 'Lia', campaignId: campaign.id });
    expect(db.listEvents(campaign.id, 5000)).toHaveLength(2100);
    expect(db.getGmNotes(campaign.id)).toEqual(['O sino nunca toca']);
  });

  it('com a original ainda aberta, cria outra mesa e não mexe na primeira', () => {
    const { c, file } = table();
    const { campaign } = restoreBackup(db, file());
    expect(campaign.id).not.toBe(c.id);
    expect(campaign.roomCode).not.toBe(c.roomCode);
    expect(db.listCharacters(c.id)).toHaveLength(1);
    expect(db.listCharacters(campaign.id)).toHaveLength(1);
  });

  it('recusa arquivo estranho, antigo ou danificado sem deixar resto', () => {
    const { file } = table();
    const before = db.listCampaigns().length;
    const broken = file();
    broken.tables.characters[0].data_json = '{';
    const orphan = file();
    orphan.players = [];
    const noTitle = file();
    delete noTitle.campaign.title;
    for (const bad of [null, [], { a: 1 }, { ...file(), format: undefined }, broken, orphan, noTitle, { ...file(), events: 'x' }]) {
      expect(() => restoreBackup(db, bad)).toThrow(BackupError);
    }
    expect(db.listCampaigns()).toHaveLength(before);
  });
});
