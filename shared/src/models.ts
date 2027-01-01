export const CLAUDE_MASTER = 'claude-sonnet-5-6';
export const CLAUDE_FAST = 'claude-haiku-5-5';
export const OPENAI_MODEL = 'gpt-6-luna';

const RETIRED_CLAUDE = /^claude-(?:instant|[23](?:$|[-.])|(?:opus|sonnet)-4(?:$|-[01](?:$|-)|-20\d{6})|sonnet-4-5)/;

/** Um modelo que a Anthropic já desligou responderia sempre com erro: a mesa passa ao substituto atual. */
export function currentClaudeModel<T extends string | undefined>(model: T): T | string {
  if (!model || !RETIRED_CLAUDE.test(model)) return model;
  return /haiku|instant/.test(model) ? CLAUDE_FAST : CLAUDE_MASTER;
}

/** Desligados pela OpenAI até 14/01/2027. Só vale no endereço oficial: um servidor local pode usar o nome que quiser. */
const RETIRED_OPENAI = /^(?:gpt-4o(?:-mini)?|o3-mini|gpt-5(?:-mini|-nano)?)(?:-\d{4}-\d{2}-\d{2})?$/;
export function currentOpenAIModel<T extends string | undefined>(model: T, baseUrl: string): T | string {
  return model && RETIRED_OPENAI.test(model) && baseUrl.includes('api.openai.com') ? OPENAI_MODEL : model;
}
