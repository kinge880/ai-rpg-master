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
  raw?: RawReply;
}

/** Resposta como o provedor a enviou. Assinaturas de raciocínio precisam voltar sem nenhuma mudança. */
export interface RawReply {
  provider: string;
  content: unknown[];
}

export interface AIGenerateResult {
  text: string;
  toolCalls: AIToolCall[];
  raw?: RawReply;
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
    /** Ferramentas já usadas na conversa, quando esta requisição não pode chamar nenhuma. */
    historyTools?: AIToolDefinition[];
    /** Formato JSON obrigatório da resposta, nos provedores que aceitam. */
    schema?: Record<string, unknown>;
    maxTokens?: number;
    /** Quantas chaves tentar quando o provedor recusa por excesso. Pedido que pode ficar para depois não gasta a vez dos outros. */
    maxKeys?: number;
    signal?: AbortSignal;
    /** Recebe o texto escrito até agora, nos provedores que entregam aos poucos. Só para pedidos sem ferramenta. */
    onText?: (soFar: string) => void;
  }): Promise<AIGenerateResult>;
}

export type AIGenerateParams = Parameters<AIProvider['generate']>[0];

/** Nenhum pedido fica aberto para sempre, mesmo quando quem chamou não pôs prazo. */
export const requestSignal = (signal?: AbortSignal): AbortSignal => signal ?? AbortSignal.timeout(120_000);

/** Claude e Gemini exigem que a conversa comece e termine em quem joga, e recusam mensagens vazias. */
export function playableTurns(messages: AIMessage[]): AIMessage[] {
  const turns = messages.filter((m) => m.role !== 'system' && (m.role === 'tool' || m.content.trim() || m.toolCalls?.length));
  if (turns[0]?.role !== 'user') turns.unshift({ role: 'user', content: 'A história até aqui:' });
  if (turns.at(-1)?.role === 'assistant') turns.push({ role: 'user', content: 'Continue.' });
  return turns;
}
