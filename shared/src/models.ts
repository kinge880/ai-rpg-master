export const CLAUDE_MASTER = 'claude-sonnet-5-6';
export const CLAUDE_FAST = 'claude-haiku-5-5';

const RETIRED_CLAUDE = /^claude-(?:instant|[23](?:$|[-.])|(?:opus|sonnet)-4(?:$|-[01](?:$|-)|-20\d{6})|sonnet-4-5)/;

/** Um modelo que a Anthropic já desligou responderia sempre com erro: a mesa passa ao substituto atual. */
export function currentClaudeModel<T extends string | undefined>(model: T): T | string {
  if (!model || !RETIRED_CLAUDE.test(model)) return model;
  return /haiku|instant/.test(model) ? CLAUDE_FAST : CLAUDE_MASTER;
}
