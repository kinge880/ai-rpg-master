import type { AIGenerateResult, AIMessage, AIProvider, AIToolCall, AIToolDefinition } from '../types.js';

export class AnthropicProvider implements AIProvider {
  public name = 'anthropic';

  constructor(private apiKey: string) {}

  async generate(params: {
    model: string;
    messages: AIMessage[];
    tools?: AIToolDefinition[];
    temperature?: number;
    toolChoice?: string;
  }): Promise<AIGenerateResult> {
    const systemMsg = params.messages.find((m) => m.role === 'system')?.content ?? '';
    const formattedMessages: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];

    for (const m of params.messages) {
      if (m.role === 'system') continue;
      if (m.role === 'user') {
        formattedMessages.push({ role: 'user', content: m.content });
      } else if (m.role === 'assistant') {
        const blocks: unknown[] = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const tc of m.toolCalls ?? []) {
          blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments });
        }
        formattedMessages.push({ role: 'assistant', content: blocks.length ? blocks : m.content });
      } else if (m.role === 'tool') {
        formattedMessages.push({
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: m.toolCallId,
              content: m.content,
            },
          ],
        });
      }
    }

    const body: Record<string, unknown> = {
      model: params.model || 'claude-3-5-sonnet-latest',
      max_tokens: 1500,
      system: systemMsg,
      messages: formattedMessages,
      temperature: params.temperature ?? 0.85,
    };

    if (params.tools?.length) {
      body.tools = params.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }));
      if (params.toolChoice) body.tool_choice = { type: 'tool', name: params.toolChoice };
    }

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Anthropic API error (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as {
      content?: Array<{
        type: 'text' | 'tool_use';
        text?: string;
        id?: string;
        name?: string;
        input?: Record<string, unknown>;
      }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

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
      inputTokens: data.usage?.input_tokens ?? 0,
      outputTokens: data.usage?.output_tokens ?? 0,
    };
  }
}
