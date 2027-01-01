import { CLAUDE_MASTER, currentClaudeModel } from '@rpg/shared';
import { playableTurns, requestSignal, type AIGenerateParams, type AIGenerateResult, type AIProvider, type AIToolCall } from '../types.js';

/** A partir do Claude 4.6 o esforço substitui a temperatura, que os modelos novos recusam. */
function usesEffort(model: string): boolean {
  const [, major, minor] = model.match(/^claude-[a-z]+-(\d+)(?:-(\d{1,2}))?(?!\d)/) ?? [];
  return Number(major) >= 5 || (Number(major) === 4 && Number(minor) >= 6);
}

export class AnthropicProvider implements AIProvider {
  public name = 'anthropic';

  constructor(private apiKey: string) {}

  async generate(params: AIGenerateParams): Promise<AIGenerateResult> {
    const model = currentClaudeModel(params.model) || CLAUDE_MASTER;
    const systemMsg = params.messages.find((m) => m.role === 'system')?.content ?? '';
    const turns: Array<{ role: 'user' | 'assistant'; content: unknown[] }> = [];
    // As respostas das ferramentas chamadas juntas precisam voltar na mesma mensagem.
    const add = (role: 'user' | 'assistant', blocks: unknown[]) => {
      const last = turns.at(-1);
      if (last?.role === role) last.content.push(...blocks);
      else turns.push({ role, content: [...blocks] });
    };

    for (const m of playableTurns(params.messages)) {
      if (m.role === 'tool') {
        add('user', [{ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content }]);
      } else if (m.role === 'assistant') {
        add('assistant', m.raw?.provider === this.name ? m.raw.content : [
          ...(m.content.trim() ? [{ type: 'text', text: m.content }] : []),
          ...(m.toolCalls ?? []).map((tc) => ({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments })),
        ]);
      } else {
        add('user', [{ type: 'text', text: m.content }]);
      }
    }
    // Os modelos atuais não aceitam ferramenta obrigatória: o pedido vai por escrito.
    if (params.toolChoice) add('user', [{ type: 'text', text: `Responda somente chamando a ferramenta ${params.toolChoice}.` }]);

    const body: Record<string, unknown> = {
      model,
      // O raciocínio também conta neste limite.
      max_tokens: 8000,
      messages: turns,
      ...(systemMsg ? { system: systemMsg } : {}),
      // Esforço baixo: numa mesa, a demora pesa mais que uma frase mais elaborada.
      ...(usesEffort(model) ? { output_config: { effort: 'low' } } : { temperature: params.temperature ?? 0.85 }),
    };

    const tools = params.tools?.length ? params.tools : params.historyTools;
    if (tools?.length) {
      body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
      if (!params.tools?.length) body.tool_choice = { type: 'none' };
    }

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal: requestSignal(params.signal),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Anthropic API error (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as {
      stop_reason?: string;
      content?: Array<{
        type: string;
        text?: string;
        id?: string;
        name?: string;
        input?: Record<string, unknown>;
      }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    if (data.stop_reason === 'refusal') throw new Error('O Claude recusou esta cena pelas regras de segurança dele. Tente mudar a ação.');

    const textParts: string[] = [];
    const toolCalls: AIToolCall[] = [];

    for (const block of data.content ?? []) {
      if (block.type === 'text' && block.text) textParts.push(block.text);
      if (block.type === 'tool_use' && block.name && block.id) {
        toolCalls.push({
          id: block.id,
          name: block.name,
          arguments: block.input ?? {},
        });
      }
    }

    return {
      text: textParts.join('\n').trim(),
      toolCalls,
      raw: { provider: this.name, content: data.content ?? [] },
      inputTokens: data.usage?.input_tokens ?? 0,
      outputTokens: data.usage?.output_tokens ?? 0,
    };
  }
}
