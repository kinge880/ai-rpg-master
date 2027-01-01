import { describe, expect, it, vi } from 'vitest';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { AIOrchestrator } from '../server/src/ai/orchestrator.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import { ImageGenerator, type ImageGenConfig, type SceneImageOptions } from '../server/src/media/imageGenerator.js';
import { fallbackTranslatePortraitPrompt } from '../server/src/media/portraitPrompt.js';
import { buildScenePrompt, illustrateScene } from '../server/src/media/sceneIllustrator.js';
import { resolveVisualStyle } from '../server/src/media/visualStyle.js';
import type { AIProvider } from '../server/src/ai/types.js';

function setup(theme = 'Fantasia Medieval') {
  const db = new GameDatabase(':memory:');
  const world = new WorldManager(db);
  const camp = db.createCampaign({ title: 'Mesa', theme });
  world.advancePhase(camp.id, 'active');
  const add = (name: string, appearance: string) => {
    const p = db.joinPlayer(camp.id, `J-${name}`);
    const c = createCharacterFromInput({ campaignId: camp.id, playerId: p.id, name, archetypeId: 'vanguard', race: 'Humano', appearance });
    db.saveCharacter(c);
    return c;
  };
  const kael = add('Kael', 'homem alto de cabelos ruivos');
  const lyra = add('Lyra', 'mulher baixa de cabelos pretos');
  const narrate = (content: string) =>
    db.addEvent({ campaignId: camp.id, type: 'narration', visibility: 'public', actorName: 'Mestre', content });
  return { db, world, camp, kael, lyra, narrate };
}

function reader(...answers: unknown[]) {
  const seen: string[] = [];
  const provider: AIProvider = {
    name: 'fake',
    async generate(req) {
      seen.push(req.messages.map((m) => m.content).join('\n'));
      const a = answers[Math.min(seen.length, answers.length) - 1];
      return { text: typeof a === 'string' ? a : JSON.stringify(a), toolCalls: [], inputTokens: 1, outputTokens: 1 };
    },
  } as AIProvider;
  return { llm: { provider, model: 'x' }, seen };
}

const tavern = {
  scene: 'A tall man slams a mug on the tavern counter while the innkeeper steps back',
  characters: ['kael'],
  characterLooks: { Kael: 'tall man with bright red hair', Lyra: 'short woman with black hair' },
  place: 'Taverna do Corvo',
  placeLook: 'low timber tavern with green lanterns',
  others: { Aldric: 'bald innkeeper with a grey beard' },
};

describe('Imagem fiel à cena', () => {
  it('mostra só quem está na cena, com a aparência da ficha', async () => {
    const t = setup();
    const { llm } = reader(tavern);
    const { prompt } = await buildScenePrompt(t.db, t.camp.id, 'Kael bate a caneca. Aldric recua.', llm);
    expect(prompt).toContain('slams a mug');
    expect(prompt).toContain('tall man with bright red hair');
    expect(prompt).toContain('bald innkeeper');
    expect(prompt).toContain('green lanterns');
    expect(prompt).not.toContain('Lyra');
  });

  it('mantém personagem, NPC e lugar iguais na cena seguinte e refaz se a ficha mudar', async () => {
    const t = setup();
    const { llm, seen } = reader(tavern, {
      ...tavern,
      characterLooks: { Kael: 'blond boy' },
      placeLook: 'marble palace',
      others: { Aldric: 'young knight' },
    });
    const first = await buildScenePrompt(t.db, t.camp.id, 'Kael encara Aldric.', llm);
    const second = await buildScenePrompt(t.db, t.camp.id, 'Kael encara Aldric de novo.', llm);
    expect(second).toEqual(first);
    expect(seen[1]).toContain('tall man with bright red hair');
    t.db.saveCharacter({ ...t.db.getCharacterById(t.camp.id, t.kael.id)!, appearance: 'rapaz loiro' });
    expect((await buildScenePrompt(t.db, t.camp.id, 'Kael encara Aldric.', llm)).prompt).toContain('blond boy');
  });

  it('personagem caído aparece caído, e os limites de conteúdo chegam ao ilustrador', async () => {
    const t = setup();
    t.db.updateCampaignMeta(t.camp.id, { contentLimits: 'aranhas' });
    t.db.saveCharacter({ ...t.kael, hpCurrent: 0 });
    const { llm, seen } = reader(tavern);
    expect((await buildScenePrompt(t.db, t.camp.id, 'Kael cai.', llm)).prompt).toContain('unconscious');
    expect(seen[0]).toContain('NEVER depict: aranhas');
  });

  it('sem resposta válida da IA, usa a narração e a ficha', async () => {
    const t = setup();
    const { llm } = reader('desculpe, não posso');
    const { prompt } = await buildScenePrompt(t.db, t.camp.id, 'Kael abre o portão de ferro.', llm);
    expect(prompt).toContain('portão de ferro');
    expect(prompt).toContain('red ginger hair');
    expect(prompt).not.toContain('black hair');
  });

  it('descarta a imagem de uma cena que já passou', async () => {
    const t = setup();
    t.narrate('Cena 1');
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const gen = { generateSceneImage: async (p: string) => { if (p === 'velha') await gate; return `/media/${p}.png`; } } as unknown as ImageGenerator;
    const run = (prompt: string) => illustrateScene(t.db, gen, t.camp.id, async () => ({ prompt, seedKey: 'k' }));
    const old = run('velha');
    t.narrate('Cena 2');
    await run('nova');
    release();
    await old;
    expect(t.db.getCampaignById(t.camp.id)!.sceneImageUrl).toBe('/media/nova.png');
  });

  it('no turno, a imagem parte da narração publicada e ação secreta não gera imagem', async () => {
    const t = setup('Ficção científica');
    const calls: Array<{ prompt: string; opts?: SceneImageOptions }> = [];
    const gen = {
      getMediaDir: () => '/tmp',
      generateSceneImage: async (prompt: string, _c: ImageGenConfig, opts?: SceneImageOptions) => {
        calls.push({ prompt, opts });
        return '/media/a.png';
      },
    } as unknown as ImageGenerator;
    const ai = new AIOrchestrator(t.db, t.world, gen);
    ai.registerCustomProvider('mock', {
      name: 'fake',
      async generate(req) {
        const usage = { inputTokens: 1, outputTokens: 1 };
        if (req.toolChoice) return { ...usage, text: '', toolCalls: [{ id: 'l', name: req.toolChoice, arguments: { changes: [] } }] };
        const secret = req.messages.some((m) => m.content.includes('SOMENTE a ação secreta'));
        return { ...usage, text: secret ? 'Lyra esconde o cristal.' : 'Kael liga o reator azul.', toolCalls: [] };
      },
    } as AIProvider);
    t.db.addEvent({ campaignId: t.camp.id, type: 'player_action', actorName: 'Kael', content: 'Ligo o reator', visibility: 'public' });
    t.db.addEvent({ campaignId: t.camp.id, type: 'player_action', actorName: 'Lyra', content: 'Escondo o cristal', visibility: 'private', targetPlayerId: t.lyra.playerId });
    await ai.runGMTurn(t.camp.id);
    await vi.waitFor(() => expect(t.db.getCampaignById(t.camp.id)!.sceneImageUrl).toBe('/media/a.png'));
    expect(calls).toHaveLength(1);
    expect(calls[0].prompt).toContain('reator azul');
    expect(calls[0].prompt).not.toContain('cristal');
    expect(calls[0].opts?.style).toContain('science fiction');
  });
});

describe('Estilo visual', () => {
  it('usa o escolhido, a descrição livre ou o tema, sem forçar fantasia sombria', () => {
    expect(resolveVisualStyle('anime', 'Fantasia Sombria')).toContain('anime');
    expect(resolveVisualStyle('pixel art 16 bits')).toBe('pixel art 16 bits');
    expect(resolveVisualStyle('', 'Terror espacial')).toContain('science fiction');
    expect(resolveVisualStyle(undefined, 'Fantasia Sombria')).toContain('dark fantasy');
    expect(resolveVisualStyle(undefined, 'Fantasia Medieval')).not.toContain('dark fantasy');
    const t = setup();
    t.db.updateCampaignMeta(t.camp.id, { visualStyle: 'anime' });
    t.db.updateCampaignMeta(t.camp.id, { playMode: 'story' });
    expect(t.db.getCampaignById(t.camp.id)).toMatchObject({ visualStyle: 'anime', playMode: 'story' });
  });

  it('a URL leva o estilo, e o mesmo lugar repete a semente', () => {
    const gen = new ImageGenerator('/tmp/rpg-media-test');
    const url = (seedKey: string) => gen.buildPollinationsUrl('cena', 768, 512, 'scene', { style: 'anime look', seedKey });
    expect(decodeURIComponent(url('a'))).toContain('anime look');
    expect(url('a')).toBe(url('a'));
    expect(url('a')).not.toBe(url('b'));
  });

  it('"sem barba" não vira barba', () => {
    const p = fallbackTranslatePortraitPrompt({ appearance: 'homem sem barba' });
    expect(p).toContain('clean-shaven');
    expect(p).not.toContain('bearded');
  });
});
