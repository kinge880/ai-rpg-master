import crypto from 'node:crypto';
import { playableTurns, requestSignal, type AIGenerateParams, type AIGenerateResult, type AIProvider, type AIToolCall } from '../types.js';

export class GeminiProvider implements AIProvider {
  public name = 'gemini';

  constructor(private apiKey: string) {}

  async generate(params: AIGenerateParams): Promise<AIGenerateResult> {
    const model = params.model || 'gemini-3.5-flash-lite';
    const systemMsg = params.messages.find((m) => m.role === 'system')?.content;

    const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [];
    for (const m of playableTurns(params.messages)) {
      if (m.role === 'user') {
        contents.push({ role: 'user', parts: [{ text: m.content }] });
      } else if (m.role === 'assistant') {
        if (m.raw?.provider === this.name) {
          contents.push({ role: 'model', parts: m.raw.content as Array<Record<string, unknown>> });
          continue;
        }
        const parts: Array<Record<string, unknown>> = [];
        if (m.content) parts.push({ text: m.content });
        for (const tc of m.toolCalls ?? []) {
          parts.push({ functionCall: { name: tc.name, args: tc.arguments } });
        }
        contents.push({ role: 'model', parts });
      } else if (m.role === 'tool') {
        // As respostas de chamadas feitas juntas voltam juntas, na mesma mensagem.
        const answer = { functionResponse: { name: m.toolName || 'tool', response: { result: m.content } } };
        const last = contents.at(-1);
        if (last?.role === 'user' && last.parts[0]?.functionResponse) last.parts.push(answer);
        else contents.push({ role: 'user', parts: [answer] });
      }
    }

    const body: Record<string, unknown> = {
      contents,
      generationConfig: {
        temperature: params.temperature ?? 0.85,
      },
    };

    if (systemMsg) {
      body.systemInstruction = { parts: [{ text: systemMsg }] };
    }

    const tools = params.tools?.length ? params.tools : params.historyTools;
    if (tools?.length) {
      body.tools = [
        {
          functionDeclarations: tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ];
      if (!params.tools?.length) {
        body.toolConfig = { functionCallingConfig: { mode: 'NONE' } };
      } else if (params.toolChoice) {
        body.toolConfig = {
          functionCallingConfig: { mode: 'ANY', allowedFunctionNames: [params.toolChoice] },
        };
      }
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: requestSignal(params.signal),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini API error (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string;
            thought?: boolean;
            functionCall?: { name: string; args?: Record<string, unknown> };
          }>;
        };
      }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };

    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const textParts: string[] = [];
    const toolCalls: AIToolCall[] = [];

    for (const part of parts) {
      if (part.text && !part.thought) textParts.push(part.text);
      if (part.functionCall) {
        toolCalls.push({
          id: crypto.randomUUID(),
          name: part.functionCall.name,
          arguments: part.functionCall.args ?? {},
        });
      }
    }

    return {
      text: textParts.join('\n').trim(),
      toolCalls,
      raw: { provider: this.name, content: parts },
      inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
    };
  }
}
