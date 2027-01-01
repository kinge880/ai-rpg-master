import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAppServer, type AppServerInstance } from '../server/src/index.js';
import { AccessContextFactory } from '../server/src/auth/accessContext.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import { CampaignReadModelProjector, type PlayerCampaignView } from '../server/src/projection/campaignProjector.js';

/** O que chega à tela de cada jogador: completo o bastante para jogar, sem revelar o que é do Mestre ou de outro. */
describe('visão do jogador', () => {
  let app: AppServerInstance;
  let campaignId: string;
  let ana: string;
  let beto: string;

  const viewOf = async (playerId: string) => {
    const own = app.db.getCharacterByPlayerId(campaignId, playerId)!;
    const ctx = AccessContextFactory.createPlayer({ campaignId, playerId, controlledCharacterIds: [own.id] });
    return (await new CampaignReadModelProjector(app.db).projectView(ctx)) as PlayerCampaignView;
  };

  beforeEach(async () => {
    app = await createAppServer({ dbPath: ':memory:', serveStatic: false });
    campaignId = app.db.createCampaign({ title: 'Mesa' }).id;
    [ana, beto] = ['Ana', 'Beto'].map((name) => {
      const player = app.db.joinPlayer(campaignId, name);
      app.db.saveCharacter(createCharacterFromInput({ campaignId, playerId: player.id, name, race: 'Humano', archetypeId: 'guardian' }));
      return player.id;
    });
  });
  afterEach(() => app.close());

  const request = (isPrivate: boolean) =>
    app.db.saveDiceRequest({
      id: 'teste', campaignId, targetPlayerId: ana, targetCharacterName: 'Ana', reason: 'Abrir o cofre sem ser vista',
      attribute: 'DES', skill: 'furtividade', dc: 13, die: 'd20', advantage: true, isPrivate, resolved: false,
    });

  it('o dono do teste recebe tudo o que precisa para rolar', async () => {
    request(false);
    expect((await viewOf(ana)).pendingDiceRequests).toEqual([
      expect.objectContaining({ die: 'd20', dc: 13, attribute: 'DES', skill: 'furtividade', advantage: true, targetPlayerId: ana }),
    ]);
    const other = (await viewOf(beto)).pendingDiceRequests;
    expect(other).toHaveLength(1);
    expect(other[0]).not.toHaveProperty('dc');
  });

  it('um teste secreto só chega ao dono', async () => {
    request(true);
    expect((await viewOf(ana)).pendingDiceRequests).toHaveLength(1);
    expect(JSON.stringify(await viewOf(beto))).not.toContain('Abrir o cofre');
  });

  it('o combate traz turnos e grade, sem os números dos inimigos', async () => {
    app.world.startCombat({ campaignId, mapTitle: 'Cripta', enemies: [{ name: 'Gárgula', hp: 37, defense: 17 }] });
    const view = await viewOf(ana);
    expect(view.combat?.initiativeOrder).toHaveLength(3);
    expect(view.tacticalMap?.tiles).toHaveLength(view.tacticalMap!.height);
    const enemy = view.tacticalMap!.tokens.find((t) => t.kind === 'enemy')!;
    expect(enemy.status).toBe('healthy');
    for (const key of ['hpCurrent', 'hpMax', 'defense']) expect(enemy).not.toHaveProperty(key);
    expect(view.tacticalMap!.tokens.filter((t) => t.kind === 'player').every((t) => t.hpMax! > 0)).toBe(true);
  });

  it('o resultado do teste mantém total e grau depois de sincronizar', async () => {
    app.db.addEvent({
      campaignId, type: 'roll_result', visibility: 'public', content: 'Ana rolou',
      metadata: { total: 17, natural: 14, dc: 13, degree: 'success', reason: 'Abrir', interno: 'nao-enviar' },
    });
    const event = (await viewOf(beto)).events.find((e) => e.type === 'roll_result');
    expect(event?.metadata).toEqual({ total: 17, natural: 14, dc: 13, degree: 'success', reason: 'Abrir' });
  });
});
