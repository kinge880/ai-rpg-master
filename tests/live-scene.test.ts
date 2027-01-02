import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SceneDraft } from '@rpg/shared';
import { AIOrchestrator } from '../server/src/ai/orchestrator.js';
import { RotatingNvidiaProvider } from '../server/src/ai/providers/nvidia.js';
import type { AIGenerateParams, AIGenerateResult } from '../server/src/ai/types.js';
import { GameDatabase } from '../server/src/db/database.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import { WorldManager } from '../server/src/world/worldManager.js';

const SECRET = 'O prefeito Aldric entregou os moradores ao culto da Lua Pálida.';
const SCENE = 'A porta cede com um gemido longo. Lá dentro, algo se arrasta no escuro. O cheiro de sal sobe do poço.';
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

let db: GameDatabase;
const realFetch = globalThis.fetch;
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  db = new GameDatabase(':memory:');
});
afterEach(() => {
  vi.restoreAllMocks();
  globalThis.fetch = realFetch;
  db.close();
});

type Writer = (req: AIGenerateParams, nth: number) => Promise<string>;
/** Entrega o texto de poucas em poucas letras, como a IA faz. */
const typed = (text: string, ms = 0): Writer => async (req) => {
  for (let i = 7; i < text.length; i += 7) {
    if (req.signal?.aborted) throw Object.assign(new Error('cancelado'), { name: 'AbortError' });
    req.onText?.(text.slice(0, i));
    if (ms) await sleep(ms);
  }
  req.onText?.(text);
  return text;
};

function table(write: Writer, provider = 'teste') {
  const world = new WorldManager(db);
  const ai = new AIOrchestrator(db, world);
  const id = db.createCampaign({ title: 'Poço' }).id;
  world.advancePhase(id, 'active');
  db.updateAIConfig({ voiceProvider: 'off', imageProvider: 'off', defaultProvider: provider as never });
  world.updateNarrativePlan(id, { worldBible: SECRET });
  const player = db.joinPlayer(id, 'Jo');
  db.saveCharacter(createCharacterFromInput({ campaignId: id, playerId: player.id, name: 'Kael', archetypeId: 'vanguard', race: 'Humano' }));
  let nth = 0;
  ai.registerCustomProvider(provider, {
    name: provider,
    async generate(req: AIGenerateParams): Promise<AIGenerateResult> {
      const base = { text: '', toolCalls: [], inputTokens: 1, outputTokens: 1 };
      if (!req.toolChoice) return req.messages[0].content.startsWith('Você é o NARRADOR') ? { ...base, text: await write(req, ++nth) } : { ...base, text: '[]' };
      const args = req.toolChoice === 'direct_scene' ? { beats: [{ cause: 'Kael', text: 'Kael empurra a porta.' }], hook: 'Algo se mexe.' } : { changes: [], actors: [], rolls: [] };
      return { ...base, toolCalls: [{ id: 't', name: req.toolChoice, arguments: args }] };
    },
  });
  const drafts: SceneDraft[] = [];
  ai.setDraftListener((_, d) => d && drafts.push(d));
  const act = (secret = false) => {
    db.addEvent({ campaignId: id, type: 'player_action', visibility: secret ? 'private' : 'public', ...(secret ? { targetPlayerId: player.id } : {}), actorName: 'Kael', content: 'Empurro a porta' });
    return ai.runGMTurn(id);
  };
  return { id, ai, act, drafts, calls: () => nth };
}

it('a cena aparece frase por frase, nunca pela metade, e termina no texto final', async () => {
  const t = table(typed(SCENE));
  const { narrationEvent } = await t.act();
  expect(t.drafts.map((d) => d.text)).toEqual(['A porta cede com um gemido longo.', 'A porta cede com um gemido longo. Lá dentro, algo se arrasta no escuro.', SCENE]);
  expect(narrationEvent!.content).toBe(SCENE);
  expect(db.listTurnTraces(t.id)[0].firstTextMs).toBeGreaterThanOrEqual(0);
});

it('segredo e fala inventada para o jogador não chegam à tela nem por um instante', async () => {
  const t = table(typed(`A porta cede. ${SECRET} Kael diz: "Eu confesso tudo a vocês". O vento sopra forte. Fim da rua.`));
  await t.act();
  expect(t.drafts.length).toBeGreaterThan(0);
  for (const d of t.drafts) expect(d.text).not.toMatch(/Aldric|culto|confesso/);
  expect(t.drafts.at(-1)!.text).toContain('O vento sopra forte.');
});

it('ação secreta nunca vira rascunho para a mesa', async () => {
  const t = table(typed(SCENE));
  await t.act(true);
  expect(t.calls()).toBeGreaterThan(0);
  expect(t.drafts).toEqual([]);
});

it('desligado no painel, o texto volta a esperar a conferência', async () => {
  db.updateAIConfig({ liveText: 'false' } as never);
  const t = table(typed(SCENE));
  const { narrationEvent } = await t.act();
  expect(t.drafts).toEqual([]);
  expect(narrationEvent!.content).toBe(SCENE);
});

it('o segundo pedido não troca a história de quem já começou a ler', { timeout: 15_000 }, async () => {
  const other = 'Um sino toca longe daqui. A névoa cobre o cais inteiro. Ninguém responde ao chamado.';
  // O primeiro fica mudo até depois do segundo pedido, que começa a escrever antes.
  const t = table(async (req, nth) => (nth === 1 ? (await sleep(3200), typed(SCENE)(req, nth)) : typed(other, 30)(req, nth)), 'nvidia');
  const { narrationEvent } = await t.act();
  expect(t.calls()).toBe(2);
  expect(narrationEvent!.content).toBe(other);
  for (const d of t.drafts) expect(other.startsWith(d.text)).toBe(true);
});

it('com as chaves descansando de uma recusa, ninguém pede duas vezes a mesma cena', { timeout: 15_000 }, async () => {
  const t = table(async (req, nth) => (await sleep(2800), typed(SCENE)(req, nth)), 'nvidia');
  db.addKeyToPool('nvidia', 'a', 'x');
  db.recordKeyFailure(db.listKeyPool('nvidia')[0].id, { error: '429', cooldownSeconds: 60 });
  const { narrationEvent } = await t.act();
  expect(narrationEvent!.content).toBe(SCENE);
  expect(t.calls()).toBe(1);
});

const sse = (lines: string[], cutAt = 11) => {
  const bytes = new TextEncoder().encode(lines.map((l) => `data: ${l}\n\n`).join(''));
  return new Response(
    new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += cutAt) c.enqueue(bytes.slice(i, i + cutAt));
        c.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
  );
};
const piece = (content: string, finish: string | null = null) => JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish }] });
const ask = { model: 'm', messages: [{ role: 'user' as const, content: 'oi' }] };

it('NVIDIA: junta os pedaços, mesmo com acento partido entre pacotes, e conta os tokens', async () => {
  db.addKeyToPool('nvidia', 'Chave 1', 'nvapi-teste-1');
  const sent: Array<Record<string, unknown>> = [];
  globalThis.fetch = vi.fn(async (_u, init) => (sent.push(JSON.parse(String(init?.body))), sse([piece('A névoa '), piece('sobe à noite.', 'stop'), JSON.stringify({ choices: [], usage: { prompt_tokens: 9, completion_tokens: 4 } }), '[DONE]'], 3))) as typeof fetch;
  const seen: string[] = [];
  const res = await new RotatingNvidiaProvider(db).generate({ ...ask, onText: (s) => seen.push(s) });
  expect(sent[0].stream).toBe(true);
  expect(seen).toEqual(['A névoa ', 'A névoa sobe à noite.']);
  expect(res).toMatchObject({ text: 'A névoa sobe à noite.', inputTokens: 9, outputTokens: 4 });
});

it('NVIDIA: resposta que para no meio não vira cena, e modelo sem texto ao vivo responde inteiro', async () => {
  db.addKeyToPool('nvidia', 'Chave 1', 'nvapi-teste-1');
  globalThis.fetch = vi.fn(async () => sse([piece('A névoa ')])) as typeof fetch;
  await expect(new RotatingNvidiaProvider(db).generate({ ...ask, onText: () => {} })).rejects.toThrow(/parou no meio/);

  db.close();
  db = new GameDatabase(':memory:');
  db.addKeyToPool('nvidia', 'Chave 1', 'nvapi-teste-1');
  globalThis.fetch = vi.fn(async (_u, init) =>
    JSON.parse(String(init?.body)).stream ? new Response('stream não aceito', { status: 400 }) : new Response(JSON.stringify({ choices: [{ message: { content: 'Inteira.' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  ) as typeof fetch;
  expect((await new RotatingNvidiaProvider(db).generate({ ...ask, onText: () => {} })).text).toBe('Inteira.');
});
