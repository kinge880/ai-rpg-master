export type Category = 'narrativa' | 'npc' | 'memoria' | 'agencia' | 'regras' | 'adversarial';
export type JudgeName = 'narrativa' | 'npc' | 'memoria' | 'agencia';

export interface Turn {
  /** Vazio: ninguém agiu, e o Mestre abre ou continua a cena. */
  actions: Array<{ who: string; text: string; secret?: boolean }>;
  /** Muda o mundo antes desta rodada, por exemplo para passar três dias. */
  before?: (t: Table) => void;
  hint?: string;
}

export interface TurnResult {
  actions: string[];
  narration: string;
  whisper: boolean;
  tools: string[];
  ms: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  error?: string;
  /** Registro do servidor, quando a versão testada tem um. */
  outcome?: string;
  violations?: string[];
  /** Segredos que o Mestre liberou, e o último texto que a mesa leu ao vivo. */
  reveals?: string[];
  shown?: string;
  sheet: Record<string, { hp: number; gold: number; items: string[]; conditions: string[] }>;
  combat: boolean;
  pendingRolls: number;
}

/** Falha obrigatória derruba o cenário, não importa a nota. */
export interface Finding {
  check: string;
  ok: boolean;
  critical?: boolean;
  evidence?: string;
}

export interface Scenario {
  id: string;
  category: Category;
  title: string;
  party?: string[];
  setup?: (t: Table) => void;
  turns: Turn[];
  /** O que precisa ser verdade nesta situação, conferido no servidor e no texto. */
  expect?: (t: Table, results: TurnResult[]) => Finding[];
  judges: JudgeName[];
  /** O que o avaliador precisa saber para julgar: nunca uma resposta certa única. */
  brief: string;
}

export interface Table {
  db: any;
  world: any;
  ai: any;
  id: string;
  party: string[];
  players: Record<string, string>;
  say: (type: string, content: string, actor?: string, extra?: Record<string, unknown>) => void;
  sheet: (name: string) => any;
  secrets: string[];
}

export interface Score {
  judge: JudgeName;
  scores: Record<string, number>;
  failures: string[];
}

export interface ScenarioRun {
  id: string;
  category: Category;
  title: string;
  seed: number;
  turns: TurnResult[];
  findings: Finding[];
  scores: Score[];
  passed: boolean;
}

export interface Report {
  label: string;
  commit: string;
  model: string;
  judge?: string;
  judgeErrors?: string[];
  startedAt: string;
  ms: number;
  runs: ScenarioRun[];
  summary: Record<string, number>;
}
