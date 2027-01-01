import { OPENAI_MODEL } from '@rpg/shared';
import { requestSignal, type AIGenerateParams, type AIGenerateResult, type AIProvider, type AIToolCall } from '../types.js';

export class OpenAIProvider implements AIProvider {
  public name = 'openai';

  constructor(private apiKey: string, private baseUrl = 'https://api.openai.com/v1') {}

  async generate(params: AIGenerateParams): Promise<AIGenerateResult> {
    const cleanBase = this.baseUrl.replace(/\/+$/, '');
    const formattedMessages = params.messages.map((m) => {
      if (m.role === 'tool') {
        return {
          role: 'tool',
          tool_call_id: m.toolCallId,
          content: m.content,
        };
      }
      if (m.role === 'assistant' && m.toolCalls?.length) {
        return {
          role: 'assistant',
          content: m.content || null,
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments),
            },
          })),
        };
      }
      return { role: m.role, content: m.content };
    });

    const body: Record<string, unknown> = {
      model: params.model || OPENAI_MODEL,
      messages: formattedMessages,
      temperature: params.temperature ?? 0.8,
    };

    if (params.tools?.length) {
      body.tools = params.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
      body.tool_choice = params.toolChoice
        ? { type: 'function', function: { name: params.toolChoice } }
        : 'auto';
    }
    // Nestes modelos, o Chat Completions só aceita ferramentas e temperatura com o raciocínio desligado.
    if (/^gpt-(?:5\.[4-9]|[6-9]|\d\d)/.test(String(body.model))) body.reasoning_effort = 'none';

    const send = () =>
      fetch(`${cleanBase}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: requestSignal(params.signal),
      });
    let res = await send();
    let errText = res.ok ? '' : await res.text();
    // Modelos de raciocínio só aceitam a temperatura padrão, e alguns não deixam desligar o raciocínio.
    for (const field of ['reasoning_effort', 'temperature']) {
      if (res.status !== 400 || !(field in body) || !errText.toLowerCase().includes(field)) continue;
      delete body[field];
      res = await send();
      errText = res.ok ? '' : await res.text();
    }

    if (!res.ok) {
      throw new Error(`OpenAI API error (${res.status}): ${errText}`);
    }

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
}
