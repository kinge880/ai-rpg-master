import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnthropicProvider } from '../server/src/ai/providers/anthropic.js';
import { GeminiProvider } from '../server/src/ai/providers/gemini.js';
import { AIOrchestrator } from '../server/src/ai/orchestrator.js';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { OpenAIProvider } from '../server/src/ai/providers/openai.js';
import { CLAUDE_MASTER, OPENAI_MODEL, currentClaudeModel, currentOpenAIModel } from '@rpg/shared';

const tool = { name: 'request_roll', description: 'Pede um teste', parameters: { type: 'object', properties: {} } };

/** Responde a cada fetch com o próximo corpo e guarda o que foi enviado. */
const answer = (...bodies: unknown[]) => {
  const sent: Array<Record<string, any>> = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(bodies.shift()), { status: 200 });
  });
  return sent;
};

describe('conversa com cada IA', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('Gemini recebe de volta a assinatura do raciocínio, e as respostas das ferramentas juntas', async () => {
    const parts = [
      { functionCall: { name: 'request_roll', args: {} }, thoughtSignature: 'assinatura' },
      { functionCall: { name: 'request_roll', args: { b: 1 } } },
    ];
    const sent = answer({ candidates: [{ content: { parts } }] }, { candidates: [{ content: { parts: [{ text: 'pensando', thought: true }, { text: 'A porta cede.' }] } }] });
    const gemini = new GeminiProvider('k');
    const ask = { role: 'user' as const, content: 'Empurro a porta' };
    const first = await gemini.generate({ model: 'gemini-3.5-flash', messages: [ask], tools: [tool] });
    const second = await gemini.generate({
      model: 'gemini-3.5-flash',
      messages: [ask, { role: 'assistant', content: '', toolCalls: first.toolCalls, raw: first.raw }, ...first.toolCalls.map((t) => ({ role: 'tool' as const, content: 'ok', toolCallId: t.id, toolName: t.name }))],
      historyTools: [tool],
    });
    expect(sent[1].contents[1]).toEqual({ role: 'model', parts });
    expect(sent[1].contents[2].parts).toHaveLength(2);
    expect(sent[1].toolConfig.functionCallingConfig.mode).toBe('NONE');
    expect(second.text).toBe('A porta cede.');
  });

  it('Claude atual não recebe temperatura nem ferramenta obrigatória, e o raciocínio volta inteiro', async () => {
    const content = [
      { type: 'thinking', thinking: '', signature: 's' },
      { type: 'tool_use', id: 'a', name: 'request_roll', input: {} },
      { type: 'tool_use', id: 'b', name: 'request_roll', input: {} },
    ];
    const sent = answer({ content }, { content: [{ type: 'text', text: 'Feito.' }] });
    const claude = new AnthropicProvider('k');
    const first = await claude.generate({ model: 'claude-3-5-sonnet-20241022', messages: [{ role: 'system', content: 'Mestre' }, { role: 'assistant', content: 'A ponte range.' }, { role: 'user', content: 'Corro' }], tools: [tool], toolChoice: 'request_roll', temperature: 0.9 });
    expect(sent[0].model).toBe(CLAUDE_MASTER);
    expect(sent[0]).not.toHaveProperty('temperature');
    expect(sent[0]).not.toHaveProperty('tool_choice');
    expect(sent[0].messages[0].role).toBe('user');
    await claude.generate({
      model: CLAUDE_MASTER,
      messages: [{ role: 'user', content: 'Corro' }, { role: 'assistant', content: '', toolCalls: first.toolCalls, raw: first.raw }, { role: 'tool', content: '1', toolCallId: 'a' }, { role: 'tool', content: '2', toolCallId: 'b' }],
      historyTools: [tool],
    });
    expect(sent[1].messages[1].content).toEqual(content);
    expect(sent[1].messages).toHaveLength(3);
    expect(sent[1].messages[2].content.map((b: { tool_use_id: string }) => b.tool_use_id)).toEqual(['a', 'b']);
    expect(sent[1].tool_choice).toEqual({ type: 'none' });
  });

  it('OpenAI: modelo novo usa ferramentas com o raciocínio desligado, e o que ele recusar sai do pedido', async () => {
    const sent: Array<Record<string, any>> = [];
    const replies = [
      new Response(JSON.stringify({ error: { message: "Unsupported value: 'reasoning_effort' does not support 'none'" } }), { status: 400 }),
      new Response(JSON.stringify({ error: { message: "'temperature' is not supported" } }), { status: 400 }),
      new Response(JSON.stringify({ choices: [{ message: { content: 'A porta cede.' } }] }), { status: 200 }),
    ];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => (sent.push(JSON.parse(String(init.body))), replies.shift()));
    const res = await new OpenAIProvider('k').generate({ model: OPENAI_MODEL, messages: [{ role: 'user', content: 'Empurro' }], tools: [tool] });
    expect(sent[0]).toMatchObject({ model: OPENAI_MODEL, reasoning_effort: 'none', temperature: 0.8 });
    expect(sent[2]).not.toHaveProperty('reasoning_effort');
    expect(sent[2]).not.toHaveProperty('temperature');
    expect(res.text).toBe('A porta cede.');
    expect(currentOpenAIModel('gpt-4o', 'https://api.openai.com/v1')).toBe(OPENAI_MODEL);
    expect(currentOpenAIModel('gpt-4o', 'http://127.0.0.1:1234/v1')).toBe('gpt-4o');
  });

  it('modelo aposentado vira o atual; modelo desconhecido fica como está', () => {
    expect(currentClaudeModel('claude-3-haiku-20240307')).not.toContain('claude-3');
    expect(currentClaudeModel('claude-opus-5-6')).toBe('claude-opus-5-6');
  });

  it('pedido que passa do prazo é cancelado antes da nova tentativa', async () => {
    const db = new GameDatabase(':memory:');
    const ai = new AIOrchestrator(db, new WorldManager(db));
    const signals: AbortSignal[] = [];
    const slow = {
      name: 'lenta',
      generate: ({ signal }: { signal?: AbortSignal }) => {
        if (signals.length === 1) expect(signals[0].aborted).toBe(true);
        signals.push(signal!);
        return new Promise<never>(() => {});
      },
    };
    const call = (ai as unknown as { generateWithTimeout: (p: unknown, r: unknown, ms: number) => Promise<unknown> }).generateWithTimeout.bind(ai);
    await expect(call(slow, { model: 'x', messages: [] }, 20)).rejects.toThrow('Timeout');
    expect(signals.map((s) => s.aborted)).toEqual([true, true]);
    db.close();
  });
});
