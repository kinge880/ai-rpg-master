import { requestSignal, type AIGenerateParams, type AIGenerateResult, type AIProvider, type AIToolCall } from '../types.js';
import type { GameDatabase } from '../../db/database.js';

const NVIDIA_MODEL_ALIASES: Record<string, string> = {
  'nvidia/llama-3.1-nemotron-70b-instruct': 'meta/llama-3.1-70b-instruct',
  'deepseek-ai/deepseek-v4-flash': 'deepseek-ai/deepseek-v4-flash-0731',
};

export function normalizeNvidiaModelId(modelId: string): string {
  return NVIDIA_MODEL_ALIASES[modelId] || modelId;
}

export function isNvidiaThinkingCapable(modelId: string): boolean {
  const normalized = normalizeNvidiaModelId(modelId).toLowerCase();
  return (
    /nemotron-3(?:\.\d+)?-(?:super|ultra|nano|lightning)/.test(normalized) ||
    normalized.includes('deepseek-r1')
  );
}

/** Lê a resposta que chega aos poucos. Uma linha pode vir partida entre dois pacotes. */
async function readStream(res: Response, onText: (soFar: string) => void): Promise<AIGenerateResult> {
  const out: AIGenerateResult = { text: '', toolCalls: [], inputTokens: 0, outputTokens: 0 };
  const decoder = new TextDecoder();
  let rest = '';
  let done = false;
  const line = (raw: string) => {
    if (!raw.startsWith('data:')) return;
    const data = raw.slice(5).trim();
    if (data === '[DONE]') return void (done = true);
    if (!data) return;
    const part = JSON.parse(data) as {
      error?: { message?: string };
      choices?: Array<{ delta?: { content?: string | null }; finish_reason?: string | null }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
    };
    if (part.error) throw new Error(part.error.message ?? 'A resposta foi interrompida.');
    if (part.choices?.[0]?.finish_reason) done = true;
    if (part.usage) {
      out.inputTokens = part.usage.prompt_tokens ?? 0;
      out.outputTokens = part.usage.completion_tokens ?? 0;
    }
    const more = part.choices?.[0]?.delta?.content;
    if (!more) return;
    out.text += more;
    onText(out.text);
  };
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split(/\r?\n/);
    rest = lines.pop() ?? '';
    lines.forEach(line);
  }
  line(rest);
  if (!done) throw new Error('A resposta da NVIDIA parou no meio (fetch failed).');
  return out;
}

/**
 * Provedor NVIDIA NIM (OpenAI-compatible REST) com rotação automática de chaves (até 6+ chaves),
 * cooldown em 429/402/5xx e failover imediato sem perder a jogada.
 */
export class RotatingNvidiaProvider implements AIProvider {
  public name = 'nvidia';
  private cursor = 0;

  constructor(
    private db: GameDatabase,
    private baseUrl = 'https://integrate.api.nvidia.com/v1'
  ) {}

  async generate(params: AIGenerateParams): Promise<AIGenerateResult> {
    const allActive = this.db.listKeyPool('nvidia').filter((k) => k.active);
    if (allActive.length === 0) {
      throw new Error(
        'Nenhuma chave NVIDIA NIM ativa no pool. Adicione de 1 a 6 chaves em /admin → Provedores & Custos (ou NVIDIA_API_KEYS no .env).'
      );
    }

    const nowMs = Date.now();
    const healthy = allActive.filter(
      (k) => !k.cooldownUntil || new Date(k.cooldownUntil).getTime() <= nowMs
    );

    // If all keys are in cooldown, sort by earliest cooldown expiration
    const pool =
      healthy.length > 0
        ? healthy
        : [...allActive].sort(
            (a, b) =>
              new Date(a.cooldownUntil || 0).getTime() - new Date(b.cooldownUntil || 0).getTime()
          );

    // Revezamento entre as chaves livres. Com todas de castigo, só as duas que esperam há mais tempo: bater em todas de novo gera mais recusas.
    const startIdx = healthy.length > 0 ? this.cursor % pool.length : 0;
    this.cursor = (this.cursor + 1) % pool.length;
    const ordered = [...pool.slice(startIdx), ...pool.slice(0, startIdx)];
    const maxAttempts = Math.min(ordered.length, healthy.length > 0 ? 6 : 2);

    const model = normalizeNvidiaModelId(params.model || 'nvidia/nemotron-3.5-super-vl-120b-a12b');
    const configuredBase = this.db.getInternalAIConfig().nvidiaBaseUrl || this.baseUrl;
    const cleanBase = configuredBase.replace(/\/+$/, '');

    const formattedMessages = params.messages.map((m) => {
      if (m.role === 'tool') {
        return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
      }
      if (m.role === 'assistant' && m.toolCalls?.length) {
        return {
          role: 'assistant',
          content: m.content || null,
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
          })),
        };
      }
      return { role: m.role, content: m.content };
    });

    const body: Record<string, unknown> = {
      model,
      messages: formattedMessages,
      temperature: params.temperature ?? 0.8,
      max_tokens: params.maxTokens ?? 1800,
    };

    if (params.schema) {
      body.response_format = { type: 'json_schema', json_schema: { name: 'resposta', schema: params.schema, strict: true } };
    }
    // Com formato obrigatório, o raciocínio gastaria o espaço da resposta.
    if (params.schema || isNvidiaThinkingCapable(model)) {
      body.chat_template_kwargs = { enable_thinking: false };
    }

    if (params.tools?.length) {
      body.tools = params.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
      body.tool_choice = params.toolChoice
        ? { type: 'function', function: { name: params.toolChoice } }
        : 'auto';
    }

    const live = Boolean(params.onText) && !params.tools?.length && !params.schema;
    if (live) {
      body.stream = true;
      body.stream_options = { include_usage: true };
    }

    let lastError = 'Falha desconhecida no NVIDIA NIM';

    for (let i = 0; i < maxAttempts; i++) {
      const candidate = ordered[i];
      try {
        const send = () =>
          fetch(`${cleanBase}/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${candidate.apiKey}`,
            },
            body: JSON.stringify(body),
            signal: requestSignal(params.signal),
          });
        let res = await send();
        // Nem todo modelo aceita ferramenta obrigatória: repete com 'auto' em vez de punir a chave.
        if (params.toolChoice && body.tool_choice !== 'auto' && (res.status === 400 || res.status === 422)) {
          body.tool_choice = 'auto';
          res = await send();
        }
        if (params.schema && body.response_format && (res.status === 400 || res.status === 422)) {
          delete body.response_format;
          if (!isNvidiaThinkingCapable(model)) delete body.chat_template_kwargs;
          res = await send();
        }

        // Modelo que não entrega aos poucos responde inteiro, como antes.
        if (live && body.stream && (res.status === 400 || res.status === 422)) {
          delete body.stream;
          delete body.stream_options;
          res = await send();
        }

        if (res.ok && live && /event-stream/.test(res.headers.get('content-type') ?? '')) {
          const streamed = await readStream(res, params.onText!);
          this.db.recordKeySuccess(candidate.id);
          return streamed;
        }

        if (res.ok) {
          const data = (await res.json()) as {
            choices: Array<{
              message: {
                content?: string | null;
                tool_calls?: Array<{
                  id: string;
                  function: { name: string; arguments: string };
                }>;
              };
            }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };

          this.db.recordKeySuccess(candidate.id);
          const msg = data.choices?.[0]?.message;
          const toolCalls: AIToolCall[] = (msg?.tool_calls ?? []).map((tc) => {
            let args: Record<string, unknown> = {};
            try {
              args = JSON.parse(tc.function.arguments || '{}');
            } catch {
              args = {};
            }
            return { id: tc.id, name: tc.function.name, arguments: args };
          });

          return {
            text: msg?.content ?? '',
            toolCalls,
            inputTokens: data.usage?.prompt_tokens ?? 0,
            outputTokens: data.usage?.completion_tokens ?? 0,
          };
        }

        const errText = await res.text();
        lastError = `NVIDIA NIM (${res.status}): ${errText.slice(0, 220)}`;

        if (res.status === 401 || res.status === 403) {
          this.db.recordKeyFailure(candidate.id, { error: lastError, deactivate: true });
        } else if (res.status === 429) {
          this.db.recordKeyFailure(candidate.id, { error: lastError, cooldownSeconds: 60 });
        } else if (res.status === 402) {
          this.db.recordKeyFailure(candidate.id, { error: lastError, cooldownSeconds: 86400 });
        } else {
          this.db.recordKeyFailure(candidate.id, { error: lastError, cooldownSeconds: 30 });
        }
      } catch (err) {
        // O prazo da cena acabou: a culpa não é da chave, e ninguém mais espera por esta resposta.
        if (params.signal?.aborted) throw err;
        lastError = err instanceof Error ? err.message : String(err);
        this.db.recordKeyFailure(candidate.id, { error: lastError, cooldownSeconds: 30 });
      }
    }

    throw new Error(`Todas as ${maxAttempts} chave(s) NVIDIA NIM falharam. Último erro: ${lastError}`);
  }
}
