import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { resolveNarrator, voiceNarration } from '@rpg/shared';
import { AIOrchestrator } from '../server/src/ai/orchestrator.js';
import type { AIProvider } from '../server/src/ai/types.js';
import { GameDatabase } from '../server/src/db/database.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import type { ImageGenerator } from '../server/src/media/imageGenerator.js';
import { directNarration } from '../server/src/media/voiceDirector.js';
import { VoiceGenerator, type VoiceEngines } from '../server/src/media/voiceGenerator.js';
import { WorldManager } from '../server/src/world/worldManager.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'voz-'));

/** Motores falsos: registram os pedidos e demoram o que o teste mandar. */
function voices(opts: { local?: 'ok' | 'fora'; geminiFirst?: number; geminiFails?: number; edgeMs?: number } = {}) {
  const calls: string[] = [];
  const engines: VoiceEngines = {
    async *local(p) {
      calls.push(`local:${p.text}`);
      if (opts.local !== 'ok') throw new Error('desligada');
      yield Buffer.alloc(4, 3);
    },
    async *gemini(p) {
      calls.push(`gemini:${p.voice}`);
      if (opts.geminiFails) throw Object.assign(new Error('cota'), { status: opts.geminiFails });
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, opts.geminiFirst ?? 5);
        p.signal.addEventListener('abort', () => (clearTimeout(t), reject(new Error('tarde'))));
      });
      yield Buffer.alloc(4, 1);
      await wait(60);
      yield Buffer.alloc(4, 2);
    },
    async edge(segment) {
      calls.push(`edge:${segment.voice}:${segment.text}`);
      await wait(opts.edgeMs ?? 5);
      return Buffer.from(segment.text);
    },
  };
  return { calls, gen: new VoiceGenerator(tmp(), engines) };
}

// O motor de voz segue testado mesmo com a voz desativada no jogo.
const shipped = voiceNarration.enabled;
beforeAll(() => void (voiceNarration.enabled = true));
afterAll(() => void (voiceNarration.enabled = shipped));

describe('Direção de voz', () => {
  it('uma voz só narra a cena, inclusive as falas', () => {
    const scene = directNarration({
      text: 'A porta range. “Entrem logo”, diz Aldric.\n— Eles já sabem — sussurra Mirena.',
      narrator: resolveNarrator('mystery'),
    });
    expect(new Set(scene.map((s) => `${s.voice}|${s.pitch}|${s.rate}`)).size).toBe(1);
    expect(scene.map((s) => s.text).join(' ')).toContain('Entrem logo');
  });

  it('suspense, grito e combate mudam o ritmo', () => {
    const narrator = resolveNarrator('mystery');
    const [calm, hush, shout] = directNarration({ text: 'A vela treme. Algo respira... Corram!', narrator });
    expect(hush.rate).toBeLessThan(calm.rate);
    expect(shout.rate).toBeGreaterThan(calm.rate);
    expect(directNarration({ text: 'A vela treme.', narrator, mood: { combat: true } })[0].rate).toBeGreaterThan(calm.rate);
  });

  it('no automático, o narrador combina com o tema', () => {
    expect(resolveNarrator('auto', 'Terror em mansão').id).toBe('dark_whisper');
    expect(resolveNarrator('auto', 'Piratas espaciais').id).toBe('epic');
    expect(resolveNarrator('tavern', 'Terror').id).toBe('tavern');
  });
});

describe('Produção da voz', () => {
  const text = 'A noite cai. “Quem vem lá?”, pergunta o guarda.';

  it('o primeiro som sai antes do fim e o mesmo pedido não é refeito', async () => {
    const { gen, calls } = voices();
    const job = gen.start({ text, provider: 'gemini', geminiKey: 'k' });
    expect(await job.firstAudio).toBe(true);
    expect(job.done).toBe(false);
    expect(gen.start({ text, provider: 'gemini', geminiKey: 'k' })).toBe(job);
    const parts: Buffer[] = [];
    for await (const p of job.stream()) parts.push(p);
    expect(parts).toHaveLength(2);
    await vi.waitFor(() => expect(gen.get(job.id)).not.toBe(job));
    expect(gen.get(job.id)!.bytes()).toEqual(Buffer.concat(parts));
    expect(calls).toHaveLength(1);
  });

  it('sem cota no Gemini, usa voz neural válida e não insiste na cena seguinte', async () => {
    const { gen, calls } = voices({ geminiFails: 429 });
    expect(await gen.start({ text, provider: 'gemini', geminiKey: 'k', voiceName: 'Charon' }).firstAudio).toBe(true);
    expect(await gen.start({ text: 'Outra cena.', provider: 'gemini', geminiKey: 'k' }).firstAudio).toBe(true);
    expect(calls.filter((c) => c.startsWith('gemini'))).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith('edge')).every((c) => c.includes('Neural'))).toBe(true);
  });

  it('com a voz local, a cena inteira vai em um pedido só, sem tocar na internet', async () => {
    const { gen, calls } = voices({ local: 'ok' });
    expect(await gen.start({ text, provider: 'local', geminiKey: 'k' }).firstAudio).toBe(true);
    expect(calls).toEqual([`local:${text}`]);
  });

  it('voz local fora do ar cede lugar à reserva e não atrasa a cena seguinte', async () => {
    const { gen, calls } = voices({ local: 'fora' });
    expect(await gen.start({ text, provider: 'local' }).firstAudio).toBe(true);
    expect(await gen.start({ text: 'Outra cena.', provider: 'local' }).firstAudio).toBe(true);
    expect(calls.filter((c) => c.startsWith('local'))).toHaveLength(1);
    expect(calls.some((c) => c.startsWith('edge'))).toBe(true);
  });

  it('a voz local assume uma vez só; depois vale a escolha do anfitrião', () => {
    const db = new GameDatabase(':memory:');
    db.updateAIConfig({ voiceProvider: 'edge', voiceName: 'pt-BR-FranciscaNeural' });
    expect(db.adoptLocalVoice()).toBe(true);
    expect(db.getInternalAIConfig()).toMatchObject({ voiceProvider: 'local', voiceName: 'auto', voiceStyle: 'mystery' });
    db.updateAIConfig({ voiceProvider: 'off' });
    expect(db.adoptLocalVoice()).toBe(false);
    expect(db.getInternalAIConfig().voiceProvider).toBe('off');
    db.close();
  });

  it('voz do Edge que falha cede lugar à reserva e não é tentada de novo em seguida', async () => {
    const asked: string[] = [];
    const gen = new VoiceGenerator(tmp(), {
      local: async function* () {},
      gemini: async function* () {},
      edge: async (s) => {
        asked.push(s.voice);
        if (s.voice.startsWith('en-US')) throw new Error('fora do ar');
        return Buffer.from(s.text);
      },
    });
    const say = (text: string) => gen.start({ text, provider: 'edge', voiceName: 'en-US-AndrewMultilingualNeural' }).firstAudio;
    expect(await say('Primeira.')).toBe(true);
    expect(await say('Segunda.')).toBe(true);
    expect(asked).toEqual(['en-US-AndrewMultilingualNeural', 'pt-BR-AntonioNeural', 'pt-BR-AntonioNeural']);
  });

  it('entrega os trechos na ordem mesmo produzindo em paralelo', async () => {
    const order: string[] = [];
    const gen = new VoiceGenerator(tmp(), {
      local: async function* () {},
      gemini: async function* () {},
      edge: async (s) => {
        await wait(s.text.startsWith('Um') ? 40 : 1);
        return Buffer.from(s.text);
      },
    });
    const job = gen.start({ text: 'Um.\nDois.\nTrês.', provider: 'edge' });
    for await (const p of job.stream()) if (p[0] === 1) order.push(p.subarray(5).toString());
    expect(order).toEqual(['Um.', 'Dois.', 'Três.']);
  });
});

describe('Cena, voz e imagem juntas', () => {
  afterEach(() => vi.restoreAllMocks());

  function table(opts: { listening?: boolean; imageMs?: number; voice?: Parameters<typeof voices>[0]; narration?: string; tool?: string; toolArgs?: Record<string, unknown> } = {}) {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const db = new GameDatabase(':memory:');
    db.updateAIConfig({ voiceProvider: 'edge' });
    const world = new WorldManager(db);
    const camp = db.createCampaign({ title: 'Mesa', theme: 'Fantasia' });
    world.advancePhase(camp.id, 'active');
    const player = db.joinPlayer(camp.id, 'Jo');
    db.saveCharacter(createCharacterFromInput({ campaignId: camp.id, playerId: player.id, name: 'Kael', archetypeId: 'vanguard', race: 'Humano' }));
    let late = 0;
    const gen = {
      getMediaDir: tmp,
      generateSceneImage: async () => {
        await wait(opts.imageMs ?? 30);
        return '/media/cena.png';
      },
    } as unknown as ImageGenerator;
    const voice = voices(opts.voice);
    const ai = new AIOrchestrator(db, world, gen, () => late++, undefined, voice.gen);
    ai.setAudioListeners(() => opts.listening ?? true);
    let masterCalls = 0;
    ai.registerCustomProvider('mock', {
      name: 'fake',
      async generate(req) {
        const usage = { inputTokens: 1, outputTokens: 1 };
        if (req.toolChoice) return { ...usage, text: '', toolCalls: [{ id: 'l', name: req.toolChoice, arguments: { changes: [] } }] };
        if (req.tools?.length) {
          masterCalls++;
          if (opts.tool && masterCalls === 1) {
            return { ...usage, text: opts.narration!, toolCalls: [{ id: 't', name: opts.tool, arguments: opts.toolArgs ?? {} }] };
          }
        }
        return { ...usage, text: opts.narration ?? 'Kael acende a tocha e a caverna se abre.', toolCalls: [] };
      },
    } as AIProvider);
    db.addEvent({ campaignId: camp.id, type: 'player_action', actorName: 'Kael', content: 'Acendo a tocha', visibility: 'public', targetPlayerId: player.id });
    return { db, camp, player, ai, voice, lateCount: () => late, masterCalls: () => masterCalls };
  }

  it('publica o texto já com a voz pronta e a imagem da mesma cena', async () => {
    const t = table();
    const { narrationEvent } = await t.ai.runGMTurn(t.camp.id);
    const id = String(narrationEvent!.metadata!.audioUrl).split('/').pop()!;
    expect(await t.voice.gen.get(id)!.firstAudio).toBe(true);
    expect(t.db.getCampaignById(t.camp.id)!.sceneImageUrl).toBe('/media/cena.png');
    expect(t.lateCount()).toBe(0);
  });

  it('voz desativada no jogo: a cena sai sem gerar nem esperar voz, mesmo com alguém ouvindo', async () => {
    voiceNarration.enabled = false;
    try {
      const t = table();
      const { narrationEvent } = await t.ai.runGMTurn(t.camp.id);
      expect(narrationEvent!.metadata!.audioUrl).toBeUndefined();
      expect(t.voice.calls).toHaveLength(0);
      expect(t.db.getCampaignById(t.camp.id)!.sceneImageUrl).toBe('/media/cena.png');
    } finally {
      voiceNarration.enabled = true;
    }
  });

  it('ninguém ouvindo: não gera voz', async () => {
    const t = table({ listening: false });
    const { narrationEvent } = await t.ai.runGMTurn(t.camp.id);
    expect(narrationEvent!.metadata!.audioUrl).toBeUndefined();
    expect(t.voice.calls).toHaveLength(0);
  });

  it('imagem lenta não segura a cena além do prazo e entra depois', async () => {
    const t = table({ imageMs: 7000 });
    const started = Date.now();
    await t.ai.runGMTurn(t.camp.id);
    expect(Date.now() - started).toBeLessThan(6000);
    expect(t.db.getCampaignById(t.camp.id)!.sceneImageUrl).toBeUndefined();
    await vi.waitFor(() => expect(t.lateCount()).toBe(1), 3000);
    expect(t.db.getCampaignById(t.camp.id)!.sceneImageUrl).toBe('/media/cena.png');
  }, 12000);

  it('ação secreta não gera voz nem imagem', async () => {
    const t = table();
    t.db.addEvent({ campaignId: t.camp.id, type: 'narration', actorName: 'Mestre', content: 'Antes.', visibility: 'public' });
    t.db.addEvent({ campaignId: t.camp.id, type: 'player_action', actorName: 'Kael', content: 'Escondo a chave', visibility: 'private', targetPlayerId: t.player.id });
    await t.ai.runGMTurn(t.camp.id);
    expect(t.voice.calls).toHaveLength(0);
    expect(t.db.getCampaignById(t.camp.id)!.sceneImageUrl).toBeUndefined();
  });

  const full = 'Kael ergue a tocha e a luz revela um salão inteiro coberto de raízes negras. '.repeat(4);
  it('cena completa com ferramenta de bastidor não faz outra ida ao modelo', async () => {
    const t = table({ narration: full, tool: 'update_scene', toolArgs: { currentScene: 'Salão das Raízes', suggestedActions: ['a', 'b', 'c'] } });
    const { narrationEvent } = await t.ai.runGMTurn(t.camp.id);
    expect(t.masterCalls()).toBe(1);
    expect(narrationEvent!.content).toContain('raízes negras');
  });

  it('ferramenta com resultado que importa ainda volta ao modelo antes de narrar', async () => {
    const t = table({ narration: full, tool: 'update_character', toolArgs: { characterName: 'Kael', goldDelta: 5 } });
    await t.ai.runGMTurn(t.camp.id);
    expect(t.masterCalls()).toBe(2);
  });
});
