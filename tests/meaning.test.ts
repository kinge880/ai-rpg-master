import { afterEach, describe, expect, it } from 'vitest';
import { GameDatabase } from '../server/src/db/database.js';
import { MeaningIndex, loadEmbedder, type Embed } from '../server/src/memory/meaning.js';
import { retrieveCampaignMemory } from '../server/src/memory/memoryEngine.js';
import { compileGMContext } from '../server/src/memory/contextCompiler.js';

let db: GameDatabase;
let index: MeaningIndex;
afterEach(() => {
  index.close();
  db.close();
});

/** Um modelo de brinquedo: cada assunto é um eixo, e cada texto sem assunto cai em um eixo só dele. */
const TOPICS = [/forro do casaco|roupa do governante/, /abelhas|pavor do grandalhão/];
let calls = 0;
const embed: Embed = async (texts) =>
  texts.map((t) => {
    calls += 1;
    const v = new Float32Array(64);
    const topic = TOPICS.findIndex((r) => r.test(t));
    v[topic >= 0 ? topic : 2 + ([...t].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 7) % 62)] = 1;
    return v;
  });

function campaign(how: Embed = embed) {
  db = new GameDatabase(':memory:');
  index = new MeaningIndex(db, how);
  const id = db.createCampaign({ title: 'Vila' }).id;
  db.updateCampaignMeta(id, { phase: 'active' });
  const ana = db.joinPlayer(id, 'Ana').id;
  const bia = db.joinPlayer(id, 'Bia').id;
  const add = (content: string, extra = {}) => db.addEvent({ campaignId: id, type: 'narration', visibility: 'public', actorName: 'Mestre', content, ...extra });
  return { id, ana, bia, add };
}
const FEAR = 'Qual é o pavor do grandalhão?';
const ASK = 'Onde puseram a mensagem na roupa do governante?';

describe('Busca por sentido', () => {
  it('acha a cena sem nenhuma palavra em comum e a leva ao registro do Mestre', async () => {
    const t = campaign();
    const old = t.add('Bor foge correndo das abelhas.');
    for (let i = 0; i < 60; i++) t.add(`Dia ${i}: nada muda na vila.`);
    await index.index(t.id);
    db.addEvent({ campaignId: t.id, type: 'player_action', visibility: 'public', actorName: 'Ana', content: FEAR });
    const meant = await index.nearest(t.id, [FEAR]);
    expect(meant.get(FEAR)![0]).toEqual({ id: old.id, sure: true });
    const text = (m?: typeof meant) => compileGMContext(db, t.id, undefined, { audience: { mode: 'public' }, meant: m }).record.join('\n');
    expect(text()).not.toContain('abelhas');
    expect(text(meant)).toMatch(/Aconteceu: Bor foge correndo das abelhas/);
  });

  it('segredo de outro jogador e nota só do Mestre não aparecem', async () => {
    const t = campaign();
    for (let i = 0; i < 40; i++) t.add(`Dia ${i}: nada muda na vila.`);
    const secret = t.add('O bilhete está no forro do casaco.', { type: 'whisper', visibility: 'private', targetPlayerId: t.bia });
    t.add('Nota: o forro do casaco é falso.', { visibility: 'gm_only' });
    await index.index(t.id);
    const meant = await index.nearest(t.id, [ASK]);
    const seen = (audience: Parameters<typeof retrieveCampaignMemory>[5]) => {
      const r = retrieveCampaignMemory(db, t.id, ASK, new Set(), 8, audience, [ASK], meant);
      return [...r.historicalEvents, ...r.askedEvents, ...r.meantEvents].filter((e) => /forro/.test(e.content)).map((e) => e.id);
    };
    expect(seen({ mode: 'public' })).toEqual([]);
    expect(seen({ mode: 'private', targetPlayerId: t.ana, targetCharacterName: 'Ana' })).toEqual([]);
    expect(new Set(seen({ mode: 'private', targetPlayerId: t.bia, targetCharacterName: 'Bia' }))).toEqual(new Set([secret.id]));
  });

  it('lê cada cena uma vez e esquece a que foi desfeita', async () => {
    const t = campaign();
    const gone = t.add('Simão costurou o bilhete no forro do casaco.');
    t.add('O gigante Bor foge de abelhas.');
    await index.index(t.id);
    const before = calls;
    await index.index(t.id);
    expect(calls).toBe(before);
    db.db.prepare('DELETE FROM events WHERE id = ?').run(gone.id);
    await index.index(t.id);
    expect((await index.nearest(t.id, [ASK])).get(ASK)!.map((m) => m.id)).not.toContain(gone.id);
    index.forget(t.id);
    expect((await index.nearest(t.id, [ASK])).get(ASK)).toEqual([]);
  });

  it('modelo lento, quebrado ou ausente não atrasa nem derruba a cena', async () => {
    const t = campaign(() => new Promise(() => {}));
    t.add('O gigante Bor foge de abelhas.');
    const started = Date.now();
    expect((await index.nearest(t.id, [ASK])).size).toBe(0);
    expect(Date.now() - started).toBeLessThan(1500);
    const broken = new MeaningIndex(db, async () => Promise.reject(new Error('sem memória')));
    expect((await broken.nearest(t.id, [ASK])).size).toBe(0);
    await broken.index(t.id);
    broken.close();
    expect(await loadEmbedder('/pasta/que/nao/existe')).toBeUndefined();
  });
});
