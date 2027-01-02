import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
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

/** Responde à leitura da cena e, à parte, à descrição de cada personagem. */
function reader(scene: unknown, looks: Record<string, string>[] = [LOOK], others: Record<string, string>[] = [OLD]) {
  let met = 0;
  const seen: string[] = [];
  const asked: string[] = [];
  const provider: AIProvider = {
    name: 'fake',
    async generate(req) {
      const all = req.messages.map((m) => m.content).join('\n');
      const placed = { text: JSON.stringify({ where: 'indoors', look: 'low timber tavern with green lanterns' }), toolCalls: [], inputTokens: 1, outputTokens: 1 };
      if (all.includes('You describe the place')) return scene === tavern || (scene as { seen?: unknown })?.seen ? placed : { ...placed, text: '' };
      const isLook = all.includes('You describe someone');
      (isLook ? asked : seen).push(all);
      const isHero = isLook && !all.includes('Text where it appears');
      const a = isHero ? looks[Math.min(asked.length, looks.length) - 1] : isLook ? others[Math.min(met++, others.length - 1)] : scene;
      return { text: typeof a === 'string' ? a : JSON.stringify(a), toolCalls: [], inputTokens: 1, outputTokens: 1 };
    },
  } as AIProvider;
  return { llm: { provider, model: 'x' }, seen, asked };
}

const LOOK = { kind: 'person', age: 'young', gender: 'male', race: 'human', marks: '', hairColor: 'bright red', hairStyle: 'short', skin: 'pale', clothes: 'worn grey coat', worn: 'two knives on the belt' };
const OLD = { kind: 'person', age: 'elderly', gender: 'male', race: 'human', hairColor: '', hairStyle: 'bald', skin: 'tanned', face: 'grey beard', clothes: 'brown apron' };
const tavern = {
  seen: [
    { name: 'kael', does: 'slams a clay mug on the counter with the right hand, leaning toward Aldric' },
    { name: 'Aldric', does: 'recoils from Kael, both palms raised' },
  ],
  event: 'beer splashes across the wood',
  shots: ['low_angle', 'over_shoulder'],
  light: 'dim firelight',
};

describe('Imagem fiel à cena', () => {
  it('abre com enquadramento e ação, sem nomes próprios, e mostra só quem está ali', async () => {
    const t = setup();
    const { prompt, brief } = await buildScenePrompt(t.db, t.camp.id, 'Kael bate a caneca.', reader(tavern).llm);
    expect(prompt).toMatch(/^Low angle full-body shot\. The young man slams a clay mug on the counter with the right hand, leaning toward the elderly man\. The elderly man recoils from the young man/);
    expect(prompt).toContain('The young man: young man, short bright red hair, pale skin, worn grey coat, two knives on the belt');
    expect(prompt).toContain('green lanterns');
    expect(prompt).not.toMatch(/Kael|Aldric|Lyra/i);
    // O pedido curto cabe onde o longo perdia a ação, e deixa de fora o que iria parar na mão.
    expect(brief).toMatch(/^Low angle full-body shot\. Young man, short bright red hair, pale skin, worn grey coat, slams a clay mug/);
    expect(brief).not.toContain('knives');
    expect(brief!.length).toBeLessThan(prompt.length);
  });

  it('nome composto com palavra comum também sai do pedido, mesmo abreviado pela IA', async () => {
    const t = setup();
    t.db.saveCharacter({ ...t.kael, name: 'Kael Duas-Espadas' });
    const { prompt } = await buildScenePrompt(t.db, t.camp.id, 'Kael corre.', reader({ ...tavern, seen: [{ name: 'Kael', does: 'runs; Duas-Espadas looks back' }] }).llm);
    expect(prompt).toContain('bright red hair');
    expect(prompt).not.toMatch(/Kael|Espadas/);
  });

  it('personagem, NPC e lugar ficam iguais na cena seguinte, o enquadramento muda, e a ficha nova refaz a aparência', async () => {
    const t = setup();
    const first = reader(tavern);
    await buildScenePrompt(t.db, t.camp.id, 'Kael encara Aldric.', first.llm);
    const other = reader({ ...tavern, light: 'grey dawn' }, [{ ...LOOK, hairColor: 'blond' }], [{ ...OLD, age: 'young' }]);
    const { prompt } = await buildScenePrompt(t.db, t.camp.id, 'Kael encara Aldric de novo.', other.llm);
    expect(other.asked).toHaveLength(0);
    expect(prompt).toMatch(/^Over-the-shoulder/);
    expect(other.asked).toHaveLength(0);
    expect(prompt).toMatch(/bright red hair.*grey beard.*green lanterns, grey dawn/);
    t.db.saveCharacter({ ...t.db.getCharacterById(t.camp.id, t.kael.id)!, appearance: 'rapaz loiro' });
    expect((await buildScenePrompt(t.db, t.camp.id, 'Kael encara Aldric.', other.llm)).prompt).toContain('blond hair');
  });

  it('personagem caído aparece caído, e os limites de conteúdo chegam ao ilustrador', async () => {
    const t = setup();
    t.db.updateCampaignMeta(t.camp.id, { contentLimits: 'aranhas' });
    t.db.saveCharacter({ ...t.kael, hpCurrent: 0 });
    const { llm, seen } = reader(tavern);
    const { prompt, brief } = await buildScenePrompt(t.db, t.camp.id, 'Kael cai.', llm);
    expect(prompt).toContain('unconscious');
    expect(brief).toContain('unconscious');
    expect(seen[0]).toContain('NEVER depict: aranhas');
  });

  it('sem resposta válida da IA, usa a narração e a ficha', async () => {
    const t = setup();
    const { prompt } = await buildScenePrompt(t.db, t.camp.id, 'Kael abre o portão de ferro.', reader('desculpe, não posso', ['não' as never]).llm);
    expect(prompt).toContain('portão de ferro');
    expect(prompt).toContain('red ginger hair');
    expect(prompt).not.toContain('black hair');
  });

  it('a aparência não aceita lugar, pose nem invenção fora dos campos, e descrições de regras antigas são refeitas', async () => {
    const t = setup();
    const { llm, asked } = reader(tavern, [{ ...LOOK, ground: 'barefoot on mossy ground', worn: 'none' }]);
    t.db.db.prepare('INSERT OR REPLACE INTO campaign_settings (campaign_id, data_json) VALUES (?, ?)').run(
      t.camp.id,
      JSON.stringify({ visualCanon: { characters: {}, places: {}, others: { Aldric: 'Man stepping back holding a candle' } } })
    );
    const { prompt } = await buildScenePrompt(t.db, t.camp.id, 'Kael bate.', llm);
    expect(prompt).not.toMatch(/mossy|none|candle/);
    expect(prompt).toContain('grey beard');
    expect(asked[0]).toContain('homem alto de cabelos ruivos');
  });

  it('quem ficou para trás não aparece, mesmo que a IA o inclua', async () => {
    const t = setup();
    t.db.updateCampaignMeta(t.camp.id, { currentScene: 'Adega' });
    t.db.saveWhereabouts(t.camp.id, { place: 'Adega', trail: [], here: ['Aldric'], away: { Lyra: 'Ponte', Tuco: 'Ponte' }, still: 0 });
    const { llm, seen } = reader({ ...tavern, seen: [...tavern.seen, { name: 'Lyra', does: 'hides' }, { name: 'Tuco', does: 'grins' }] });
    const { prompt } = await buildScenePrompt(t.db, t.camp.id, 'Kael bate a caneca.', llm);
    expect(seen[0]).toMatch(/- Aldric:/);
    expect(prompt).not.toMatch(/grins|hides/);
  });

  it('o retrato desenhado para a ficha atual dita a aparência e vira referência; um antigo não', async () => {
    const drawn = (appearance: string) => ({ portraitOrigin: () => ({ appearance, look: 'tall human man, copper braid' }) });
    const run = async (appearance?: string) => {
      const t = setup();
      t.db.saveCharacter({ ...t.kael, portraitUrl: '/media/k.png' });
      return buildScenePrompt(t.db, t.camp.id, 'Kael bate.', reader(tavern).llm, drawn(appearance ?? t.kael.appearance));
    };
    const fits = await run();
    expect(fits.prompt).toContain('copper braid');
    expect(fits.references).toEqual([{ url: '/media/k.png', who: 'the tall human man' }]);
    const old = await run('outra pessoa');
    expect(old.prompt).toContain('bright red hair');
    expect(old.references).toEqual([]);
  });

  it('a ficha chega em inglês, com o nome de cada traço e o gênero, mesmo quando a IA responde em português', async () => {
    const t = setup();
    const pt = { kind: 'person', age: 'jovem', gender: 'feminino', race: 'elfa', hairColor: 'prateado', hairStyle: 'longo, solto', skin: 'clara', clothes: 'túnica azul' };
    const en = { kind: 'person', age: 'young', gender: 'female', race: 'elf', marks: 'ears', hairColor: 'silver', hairStyle: 'long, loose', skin: 'fair', clothes: 'blue tunic' };
    const { llm, asked } = reader(tavern, [pt, en]);
    const { prompt } = await buildScenePrompt(t.db, t.camp.id, 'Kael bate.', llm);
    expect(asked.some((a) => a.includes('Previous answer'))).toBe(true);
    expect(prompt).toContain('young elf woman, elf ears, long loose silver hair, fair skin, blue tunic');
    expect(prompt).not.toMatch(/prateado|jovem/);
  });

  it('quem o texto cita e está ali entra mesmo esquecido pela IA; objeto não vira gente', async () => {
    const t = setup();
    t.db.updateCampaignMeta(t.camp.id, { currentScene: 'Adega' });
    t.db.saveWhereabouts(t.camp.id, { place: 'Adega', trail: [], here: ['Dona Aldra'], away: {}, still: 0 });
    const woman = { ...OLD, gender: 'female', hairColor: 'grey', hairStyle: 'short' };
    const run = (told: string) => buildScenePrompt(t.db, t.camp.id, told, reader({ ...tavern, seen: [tavern.seen[0], { name: 'Barreira', does: 'glows' }] }, [LOOK], [woman, { kind: 'thing', race: 'barrier' }]).llm);
    const { prompt } = await run('Kael bate. Lá em cima, Aldra segura a vela. A Barreira brilha.');
    expect(prompt).toContain('The elderly woman: elderly woman, short grey hair');
    expect(prompt).not.toMatch(/glows|barrier/i);
  });

  it('cabelo que a IA deixou em branco é decidido uma vez, e quem está longe só é citado', async () => {
    const t = setup();
    const { llm, asked, seen } = reader({ ...tavern, seen: [tavern.seen[0], { name: 'Aldric', does: 'absent' }] }, [{ ...LOOK, hairColor: '', hairStyle: '' }, { ...LOOK, age: 'elderly' }]);
    const { prompt } = await buildScenePrompt(t.db, t.camp.id, 'Kael bate a caneca e lembra de Aldric.', llm);
    expect(asked.some((a) => a.includes('left empty: hairColor, hairStyle'))).toBe(true);
    expect(prompt).toContain('young man, short bright red hair');
    expect(seen[0]).toMatch(/NAMED: Kael, Aldric/);
    expect(prompt).not.toMatch(/beard|absent/);
  });

  it('o enquadramento comporta quem está na cena, e a mesma pessoa não é descrita como duas', async () => {
    const t = setup();
    const alone = { ...tavern, seen: [tavern.seen[0]], shots: ['over_shoulder'], event: 'Kael splashes beer across the wood' };
    const { prompt } = await buildScenePrompt(t.db, t.camp.id, 'Kael bate.', reader(alone).llm);
    expect(prompt).not.toMatch(/two people/);
    expect(prompt).toContain('. He splashes beer');
    const pair = await buildScenePrompt(t.db, t.camp.id, 'Kael bate.', reader({ ...tavern, shots: ['close_detail'], seen: [{ name: 'Kael', does: 'her shield breaks' }, tavern.seen[1]] }).llm);
    expect(pair.prompt).not.toMatch(/^Close/);
    expect(pair.prompt).toContain("The young man's shield breaks");
  });

  it('descarta a imagem de uma cena que já passou', async () => {
    const t = setup();
    t.narrate('Cena 1');
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const gen = { generateSceneImage: async (p: string) => { if (p === 'velha') await gate; return `/media/${p}.png`; } } as unknown as ImageGenerator;
    const run = (prompt: string) => illustrateScene(t.db, gen, t.camp.id, async () => ({ prompt }));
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

describe('ComfyUI', () => {
  type Flow = Record<string, { class_type: string; inputs: Record<string, unknown> }>;
  async function comfy(model: string) {
    const flows: Flow[] = [];
    let uploads = 0;
    const lists: Record<string, [string, string[]]> = {
      CheckpointLoaderSimple: ['ckpt_name', ['sdxl_turbo.safetensors']],
      UNETLoader: ['unet_name', ['flux-2-klein-4b-fp8.safetensors', 'outro.safetensors']],
      CLIPLoader: ['clip_name', ['qwen_3_4b.safetensors', 'qwen_3_4b_fp4_flux2.safetensors']],
      VAELoader: ['vae_name', ['ae.safetensors', 'flux2-vae.safetensors']],
    };
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c)).on('end', () => {
        const url = req.url!;
        const node = url.match(/object_info\/(\w+)/)?.[1];
        const send = (o: unknown) => res.end(JSON.stringify(o));
        if (node) return send({ [node]: { input: { required: { [lists[node][0]]: [lists[node][1]] } } } });
        if (url === '/upload/image') return send({ name: `up${++uploads}.png` });
        if (url === '/prompt') {
          flows.push(JSON.parse(Buffer.concat(chunks).toString()).prompt);
          return send({ prompt_id: 'p' });
        }
        if (url.startsWith('/history')) return send({ p: { outputs: { '9': { images: [{ filename: 'a', subfolder: '', type: 'output' }] } } } });
        res.end('png');
      });
    });
    await new Promise<void>((r) => server.listen(0, r));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-comfy-'));
    const cfg: ImageGenConfig = { imageProvider: 'comfyui', comfyuiUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, comfyuiCheckpoint: model };
    return { gen: new ImageGenerator(dir), cfg, flows, uploads: () => uploads, close: () => server.close() };
  }

  it('o klein recebe o retrato como referência e só nós que estão ligados', async () => {
    const c = await comfy('flux-2-klein-4b-fp8.safetensors');
    try {
      const portrait = (await c.gen.generateCharacterPortrait('three-quarter body RPG character portrait, tall elf, silver hair', c.cfg, { appearance: 'elfo alto' }))!;
      expect(c.gen.portraitOrigin(portrait)).toEqual({ appearance: 'elfo alto', look: 'tall elf, silver hair' });
      await c.gen.generateSceneImage('The tall elf falls', c.cfg, { brief: 'curto', references: [{ url: portrait, who: 'the tall elf' }, { url: '/media/sumiu.png', who: 'x' }] });
      expect(c.uploads()).toBe(1);
      const flow = c.flows[1];
      expect(flow.clip.inputs.clip_name).toBe('qwen_3_4b_fp4_flux2.safetensors');
      expect(flow.vae.inputs.vae_name).toBe('flux2-vae.safetensors');
      expect(flow.text.inputs.text).toMatch(/^Image 1 shows only .*the tall elf\..*The tall elf falls/);
      expect(flow.guide.inputs.positive).toEqual(['yes0', 0]);
      for (const n of Object.values(flow)) for (const v of Object.values(n.inputs)) if (Array.isArray(v)) expect(flow[v[0] as string]).toBeDefined();
    } finally {
      c.close();
    }
  });

  it('com o gerador local, falha deixa sem imagem e nada sai do computador', async () => {
    const asked: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string) => (asked.push(String(url)), Promise.reject(new Error('desligado')))) as unknown as typeof fetch;
    try {
      const gen = new ImageGenerator(fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-local-')));
      const cfg: ImageGenConfig = { imageProvider: 'comfyui', comfyuiUrl: 'http://127.0.0.1:8188', comfyuiCheckpoint: 'x' };
      expect(await gen.generateCharacterPortrait('elfa', cfg, { appearance: 'elfa' })).toBeUndefined();
      expect(await gen.generateSceneImage('cena', cfg)).toBeUndefined();
      expect(asked.length).toBeGreaterThan(1);
      expect(asked.every((u) => u.startsWith('http://127.0.0.1:8188/'))).toBe(true);
    } finally {
      globalThis.fetch = real;
    }
  });

  it('duas pessoas: cada uma tem a sua metade do quadro', async () => {
    const t = setup();
    const { pair } = await buildScenePrompt(t.db, t.camp.id, 'Kael bate.', reader(tavern).llm);
    expect(pair!.people[0]).toMatch(/^Young man.*slams/);
    expect(pair!.people[1]).toMatch(/^Elderly man.*recoils/);
    expect(pair!.whole).not.toMatch(/man/);
    const c = await comfy('sdxl_turbo.safetensors');
    try {
      await c.gen.generateSceneImage('cena', c.cfg, { brief: 'curto', pair });
      const flow = c.flows[0];
      expect(flow.onRight.inputs).toMatchObject({ width: 384, x: 384 });
      expect(flow.right.inputs.text).toMatch(/^Elderly man/);
      for (const n of Object.values(flow)) for (const v of Object.values(n.inputs)) if (Array.isArray(v)) expect(flow[v[0] as string]).toBeDefined();
    } finally {
      c.close();
    }
  });

  it('a recusa por excesso de pedidos espera vaga, e o texto manda no lugar', async () => {
    const t = setup();
    const { llm } = reader({ ...tavern, spot: 'indoors, round lamp room' });
    const real = llm.provider.generate.bind(llm.provider);
    let refused = 0;
    llm.provider.generate = async (req) => {
      if (refused++ === 0) throw new Error('NVIDIA NIM (429): cheio');
      return real(req);
    };
    const { prompt } = await buildScenePrompt(t.db, t.camp.id, 'Kael bate.', llm);
    expect(prompt).toContain('slams a clay mug');
    expect(prompt).toContain('Setting: indoors, round lamp room');
  });

  it('um checkpoint comum segue no caminho de sempre, e o painel lista só o klein entre os outros modelos', async () => {
    const c = await comfy('sdxl_turbo.safetensors');
    try {
      await c.gen.generateSceneImage('cena', c.cfg, { brief: 'curto', references: [{ url: '/media/a.png', who: 'x' }] });
      expect(c.flows[0]['6'].inputs.text).toMatch(/^curto\./);
      expect(c.flows[0]['3'].class_type).toBe('KSampler');
      expect(c.uploads()).toBe(0);
      expect((await c.gen.listComfyCheckpoints(c.cfg.comfyuiUrl)).checkpoints).toEqual(['sdxl_turbo.safetensors', 'flux-2-klein-4b-fp8.safetensors']);
    } finally {
      c.close();
    }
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

  it('a URL leva o estilo, e cada imagem tem a própria semente', () => {
    const gen = new ImageGenerator('/tmp/rpg-media-test');
    const urls = Array.from({ length: 5 }, () => gen.buildPollinationsUrl('cena', 768, 512, 'scene', { style: 'anime look' }));
    expect(decodeURIComponent(urls[0])).toContain('anime look');
    expect(new Set(urls).size).toBeGreaterThan(1);
  });

  it('"sem barba" não vira barba', () => {
    const p = fallbackTranslatePortraitPrompt({ appearance: 'homem sem barba' });
    expect(p).toContain('clean-shaven');
    expect(p).not.toContain('bearded');
  });
});
