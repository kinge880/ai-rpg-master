import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = path.resolve(import.meta.dirname, '../..');

export interface Usage { calls: number; inputTokens: number; outputTokens: number }
export interface Model {
  label: string;
  provider: { name: string; generate: (req: any) => Promise<any> };
  usage: Usage;
  seed: number;
}

/**
 * IA usada no loop. Por padrão, qualquer servidor compatível com OpenAI (inclusive um modelo aberto na sua máquina):
 *   EVOLUTION_BASE_URL, EVOLUTION_MODEL, EVOLUTION_API_KEY, EVOLUTION_EXTRA (campos a mais no pedido, em JSON)
 * ou um dos provedores do próprio jogo:
 *   EVOLUTION_PROVIDER=nvidia|gemini|anthropic|openai, com a chave de sempre no .env
 * Na NVIDIA, valem também as chaves cadastradas no painel do jogo, com a mesma troca automática entre elas.
 * O juiz usa as mesmas variáveis com JUDGE no lugar de EVOLUTION. Ele deve ser outro modelo.
 */
export async function openModel(prefix: 'EVOLUTION' | 'JUDGE', root: string): Promise<Model | undefined> {
  const env = (name: string) => process.env[`${prefix}_${name}`];
  const usage: Usage = { calls: 0, inputTokens: 0, outputTokens: 0 };
  const track = (model: Model, generate: (req: any) => Promise<any>): Model => {
    model.provider.generate = async (req) => {
      const res = await generate(req);
      usage.calls += 1;
      usage.inputTokens += res.inputTokens;
      usage.outputTokens += res.outputTokens;
      return res;
    };
    return model;
  };
  const chosen = env('PROVIDER');
  if (chosen === 'nvidia') {
    const provider = await openNvidia(root);
    const name = env('MODEL') ?? (prefix === 'EVOLUTION' ? process.env.MASTER_MODEL : undefined);
    if (!name) throw new Error(`Defina ${prefix}_MODEL.`);
    return track({ label: name, provider: { name: 'nvidia', generate: provider.generate }, usage, seed: 0 }, (req) => provider.generate({ ...req, model: name }));
  }
  if (chosen) {
    const at = (f: string) => import(pathToFileURL(path.join(root, 'server/dist/ai/providers', f)).href);
    const key = process.env[{ gemini: 'GEMINI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY' }[chosen] ?? ''];
    if (!key) throw new Error(`Falta a chave de ${chosen} no .env.`);
    const provider =
      chosen === 'gemini' ? new (await at('gemini.js')).GeminiProvider(key) : chosen === 'anthropic' ? new (await at('anthropic.js')).AnthropicProvider(key) : new (await at('openai.js')).OpenAIProvider(key);
    const name = env('MODEL');
    if (!name) throw new Error(`Defina ${prefix}_MODEL.`);
    const model: Model = { label: `${chosen} ${name}`, provider: { name: chosen, generate: provider.generate }, usage, seed: 0 };
    return track(model, (req) => provider.generate({ ...req, model: name }));
  }
  const base = env('BASE_URL');
  if (!base) return undefined;
  const name = env('MODEL') ?? 'local';
  const model: Model = { label: name, provider: { name: 'evolution', generate: async () => undefined }, usage, seed: 0 };
  return track(model, async (req) => {
    const messages = req.messages.map((m: any) =>
      m.role === 'tool'
        ? { role: 'tool', tool_call_id: m.toolCallId, content: m.content }
        : m.toolCalls?.length
        ? { role: 'assistant', content: m.content || null, tool_calls: m.toolCalls.map((t: any) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.arguments) } })) }
        : { role: m.role, content: m.content }
    );
    const tools = req.tools?.length ? req.tools : undefined;
    const res = await fetch(`${base.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(env('API_KEY') ? { Authorization: `Bearer ${env('API_KEY')}` } : {}) },
      body: JSON.stringify({
        model: name,
        messages,
        temperature: req.temperature ?? 0.8,
        seed: model.seed,
        max_tokens: req.maxTokens ?? 900,
        ...(tools ? { tools: tools.map((t: any) => ({ type: 'function', function: t })), tool_choice: req.toolChoice ? 'required' : 'auto' } : {}),
        ...(env('EXTRA') ? JSON.parse(env('EXTRA')!) : {}),
        ...(req.schema ? { response_format: { type: 'json_schema', json_schema: { name: 'nota', schema: req.schema, strict: true } } } : {}),
      }),
      signal: AbortSignal.timeout(900_000),
    });
    if (!res.ok) throw new Error(`${name} respondeu ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data: any = await res.json();
    const msg = data.choices?.[0]?.message ?? {};
    return {
      text: msg.content ?? '',
      toolCalls: (msg.tool_calls ?? []).map((t: any) => {
        let args = {};
        try { args = JSON.parse(t.function.arguments || '{}'); } catch { /* argumento quebrado conta como vazio */ }
        return { id: t.id, name: t.function.name, arguments: args };
      }),
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
    };
  });
}

/** O provedor do próprio jogo, com as chaves do .env ou do painel. O banco de verdade é aberto só para leitura. */
async function openNvidia(root: string): Promise<{ generate: (req: any) => Promise<any> }> {
  const at = (f: string) => import(pathToFileURL(path.join(root, 'server/dist', f)).href);
  const keys = [process.env.NVIDIA_API_KEY, ...(process.env.NVIDIA_API_KEYS ?? '').split(/[,\n;]+/), ...[1, 2, 3, 4, 5, 6].map((i) => process.env[`NVIDIA_API_KEY_${i}`])].map((k) => k?.trim()).filter((k): k is string => Boolean(k));
  const saved = path.join(HERE, 'data', 'rpg.db');
  if (keys.length === 0 && fs.existsSync(saved)) {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(saved, { readOnly: true });
    keys.push(...db.prepare("SELECT api_key FROM ai_key_pool WHERE provider = 'nvidia' AND active = 1").all().map((r: any) => String(r.api_key)));
    db.close();
  }
  if (keys.length === 0) throw new Error('Nenhuma chave da NVIDIA no .env nem no painel do jogo.');
  const pool = new (await at('db/database.js')).GameDatabase(':memory:');
  for (const [i, key] of [...new Set(keys)].entries()) pool.addKeyToPool('nvidia', `chave ${i + 1}`, key);
  if (process.env.NVIDIA_BASE_URL) pool.updateAIConfig({ nvidiaBaseUrl: process.env.NVIDIA_BASE_URL });
  const { RotatingNvidiaProvider } = await at('ai/providers/nvidia.js');
  return new RotatingNvidiaProvider(pool);
}
