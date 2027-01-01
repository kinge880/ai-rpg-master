import crypto from 'node:crypto';
import type { AIGenerateResult, AIMessage, AIProvider, AIToolCall, AIToolDefinition } from '../types.js';

export class GeminiProvider implements AIProvider {
  public name = 'gemini';

  constructor(private apiKey: string) {}

  async generate(params: {
    model: string;
    messages: AIMessage[];
    tools?: AIToolDefinition[];
    temperature?: number;
    toolChoice?: string;
  }): Promise<AIGenerateResult> {
    const model = params.model || 'gemini-3.5-flash-lite';
    const systemMsg = params.messages.find((m) => m.role === 'system')?.content;

    const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [];
    for (const m of params.messages) {
      if (m.role === 'system') continue;
      if (m.role === 'user') {
        contents.push({ role: 'user', parts: [{ text: m.content }] });
      } else if (m.role === 'assistant') {
        const parts: Array<Record<string, unknown>> = [];
        if (m.content) parts.push({ text: m.content });
        for (const tc of m.toolCalls ?? []) {
          parts.push({ functionCall: { name: tc.name, args: tc.arguments } });
        }
        contents.push({ role: 'model', parts });
      } else if (m.role === 'tool') {
        contents.push({
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: m.toolName || 'tool',
                response: { result: m.content },
              },
            },
          ],
        });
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

    if (params.tools?.length) {
      body.tools = [
        {
          functionDeclarations: params.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ];
      if (params.toolChoice) {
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
      if (part.text) textParts.push(part.text);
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
      inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
    };
  }
}
