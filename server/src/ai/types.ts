export interface AIToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AIToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface AIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
  toolName?: string;
  toolCalls?: AIToolCall[];
}

export interface AIGenerateResult {
  text: string;
  toolCalls: AIToolCall[];
  inputTokens: number;
  outputTokens: number;
}

export interface AIProvider {
  name: string;
  generate(params: {
    model: string;
    messages: AIMessage[];
    tools?: AIToolDefinition[];
    temperature?: number;
    /** Nome da única ferramenta que o modelo deve chamar nesta requisição. */
    toolChoice?: string;
  }): Promise<AIGenerateResult>;
}
