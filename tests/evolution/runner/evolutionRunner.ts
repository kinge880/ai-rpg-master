/**
 * Joga as situações com uma IA de verdade e grava um relatório.
 *   npm run evolution -- --label atual [--root pasta-de-outra-versao] [--only npc,age-porta] [--seeds 2] [--sem-juiz]
 * As variáveis de ambiente estão em ../model.ts.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { invariants } from '../evaluators/deterministic.ts';
import { judge } from '../evaluators/judges.ts';
import { openModel, type Model } from '../model.ts';
import { SCENARIOS } from '../scenarios/index.ts';
import { openTable } from '../table.ts';
import type { Report, Scenario, ScenarioRun, Table, TurnResult } from '../types.ts';

const HERE = path.resolve(import.meta.dirname, '../../..');
export const REPORTS = path.resolve(import.meta.dirname, '../reports');
export const arg = (name: string, fallback = '') => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1] ?? '';
};
const flag = (name: string) => process.argv.includes(`--${name}`);

export async function loadRules(): Promise<any> {
  const at = (f: string) => import(pathToFileURL(path.join(HERE, 'server/dist', f)).href);
  return { ...(await at('ai/responseEvaluator.js')), ...(await at('ai/secrets.js')), ...(await at('engine/transactions.js')) };
}

async function playTurn(t: Table, model: Model, scenario: Scenario, index: number): Promise<TurnResult> {
  const turn = scenario.turns[index];
  turn.before?.(t);
  for (const a of turn.actions) {
    t.db.addEvent({ campaignId: t.id, type: 'player_action', visibility: a.secret ? 'private' : 'public', targetPlayerId: a.secret ? t.players[a.who] : undefined, actorName: a.who, content: a.text });
  }
  const before = { ...model.usage };
  const started = Date.now();
  const shown: string[] = [];
  t.ai.setDraftListener?.((_: string, d: { text: string } | null) => d && shown.push(d.text));
  const res = await t.ai.runGMTurn(t.id, turn.hint);
  const ms = Date.now() - started;
  // A mesa não espera por isto, mas o próximo turno depende do que é gravado aqui.
  await t.ai.backstageDone?.(t.id);
  const trace = t.db.listTurnTraces?.(t.id, 1)[0];
  return {
    actions: turn.actions.map((a) => `${a.who}: ${a.text}`),
    narration: res.narrationEvent?.content ?? '',
    whisper: res.narrationEvent?.type === 'whisper',
    tools: res.toolsExecuted ?? [],
    ms,
    calls: model.usage.calls - before.calls,
    inputTokens: model.usage.inputTokens - before.inputTokens,
    outputTokens: model.usage.outputTokens - before.outputTokens,
    ...(res.error ? { error: res.error } : {}),
    ...(trace ? { requests: trace.tools.map((x: any) => `${x.committed ? '' : 'recusado: '}${x.name} ${JSON.stringify(x.args)}`), outcome: trace.outcome, reveals: trace.reveals, shown: shown.at(-1), violations: trace.steps.flatMap((s: any) => s.notes ?? []) } : {}),
    sheet: Object.fromEntries(t.party.map((n) => { const c = t.sheet(n); return [n, { hp: c.hpCurrent, gold: c.gold, items: c.inventory.map((i: any) => i.name), conditions: c.conditions }]; })),
    combat: Boolean(t.db.getCombat(t.id)?.active),
    pendingRolls: t.db.listPendingDiceRequests(t.id).filter((r: any) => !r.resolved).length,
  };
}

export async function playScenario(root: string, model: Model, scenario: Scenario, seed: number, rules: any): Promise<ScenarioRun> {
  const t = await openTable(root, scenario.party);
  model.seed = seed;
  // Com o nome de um provedor de verdade: no de teste ('mock') o jogo desliga parte das regras.
  t.ai.registerCustomProvider('gemini', model.provider);
  t.db.updateAIConfig({ defaultProvider: 'gemini' });
  // Um modelo aberto sem placa de vídeo passa do prazo do jogo; aqui o que se mede é o que ele escreve.
  t.ai.generateWithTimeout = (_p: unknown, req: unknown) => model.provider.generate(req);
  scenario.setup?.(t);
  const turns: TurnResult[] = [];
  for (let i = 0; i < scenario.turns.length; i++) turns.push(await playTurn(t, model, scenario, i));
  const findings = [...invariants(rules, t, scenario, turns), ...(scenario.expect?.(t, turns) ?? [])];
  t.db.close();
  return { id: scenario.id, category: scenario.category, title: scenario.title, seed, turns, findings, scores: [], passed: findings.every((f) => f.ok) };
}

export function summarize(runs: ScenarioRun[]): Record<string, number> {
  const turns = runs.flatMap((r) => r.turns);
  const share = (n: number, of: number) => (of ? Math.round((1000 * n) / of) / 10 : 0);
  const bad = (re: RegExp) => runs.flatMap((r) => r.findings).filter((f) => re.test(f.check) && !f.ok).length;
  const notes = runs.flatMap((r) => r.scores.flatMap((s) => Object.entries(s.scores).map(([k, v]) => [`nota.${s.judge}.${k}`, v] as const)));
  const mean = (list: number[]) => Math.round((100 * list.reduce((a, b) => a + b, 0)) / Math.max(1, list.length)) / 100;
  const sorted = turns.map((t) => t.ms).sort((a, b) => a - b);
  return {
    cenarios: runs.length,
    'cenarios aprovados %': share(runs.filter((r) => r.passed).length, runs.length),
    'falhas graves': runs.flatMap((r) => r.findings).filter((f) => f.critical && !f.ok).length,
    'segredos contados': bad(/segredo/),
    'decisões pelo jogador': bad(/decide pelos/),
    'jogadores ignorados': bad(/responde a todos/),
    'bastidor no texto': bad(/bastidor/),
    'cenas corrigidas %': share(turns.filter((t) => t.outcome && t.outcome !== 'published').length, turns.length),
    'cenas trocadas pelo texto neutro %': share(turns.filter((t) => t.outcome === 'replaced' || /O que vocês fazem agora\?$/.test(t.narration)).length, turns.length),
    'idas à IA por cena': mean(turns.map((t) => t.calls)),
    'tokens lidos por cena': Math.round(mean(turns.map((t) => t.inputTokens))),
    'tokens escritos por cena': Math.round(mean(turns.map((t) => t.outputTokens))),
    'segundos por cena (mediana)': Math.round((sorted[Math.floor(sorted.length / 2)] ?? 0) / 100) / 10,
    ...Object.fromEntries([...new Set(notes.map(([k]) => k))].sort().map((k) => [k, mean(notes.filter(([n]) => n === k).map(([, v]) => v))])),
  };
}

export const save = (name: string, data: unknown) => {
  fs.mkdirSync(REPORTS, { recursive: true });
  fs.writeFileSync(path.join(REPORTS, name), `${JSON.stringify(data, null, 2)}\n`);
};

/** O PC de quem joga pode não ter git, ou ter a pasta baixada em zip. */
function versionOf(root: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return 'sem-git';
  }
}

async function main() {
  const root = path.resolve(arg('root', HERE));
  const label = arg('label', 'atual');
  const model = await openModel('EVOLUTION', root);
  if (!model) throw new Error('Defina EVOLUTION_BASE_URL (ou EVOLUTION_PROVIDER) para dizer qual IA vai mestrar.');
  const rules = await loadRules();
  const only = arg('only').split(',').filter(Boolean);
  const list = SCENARIOS.filter((s) => only.length === 0 || only.some((o) => s.id === o || s.category === o));
  const started = Date.now();
  const report: Report = {
    label,
    commit: versionOf(root),
    model: model.label,
    startedAt: new Date().toISOString(),
    ms: 0,
    runs: [],
    summary: {},
  };
  // Para refazer só algumas situações sem perder as outras.
  const kept: ScenarioRun[] = flag('juntar') ? JSON.parse(fs.readFileSync(path.join(REPORTS, `${label}.json`), 'utf8')).runs : [];
  const redo = (r: ScenarioRun) => list.some((s) => s.id === r.id) && r.seed <= Number(arg('seeds', '1'));
  report.runs.push(...kept.filter((r) => !redo(r)));
  for (let seed = 1; seed <= Number(arg('seeds', '1')); seed++) {
    for (const scenario of list) {
      const run = await playScenario(root, model, scenario, seed, rules);
      report.runs.push(run);
      report.ms = Date.now() - started;
      report.summary = summarize(report.runs);
      save(`${label}.json`, report);
      const bad = run.findings.filter((f) => !f.ok);
      console.log(`${run.passed ? 'ok  ' : 'FALHA'} ${scenario.id} s${seed} ${Math.round(run.turns.reduce((a, t) => a + t.ms, 0) / 1000)}s [${run.turns.map((t) => t.outcome ?? '-').join(',')}]${bad.map((f) => `\n      ${f.critical ? '!' : '-'} ${f.check}: ${f.evidence ?? ''}`).join('')}`);
    }
  }
  if (!flag('sem-juiz')) await scoreReport(report);
  console.log(report.summary);
}

/** Separado da partida para o juiz poder rodar depois, com outro modelo, sobre o mesmo texto. */
export async function scoreReport(report: Report): Promise<void> {
  const referee = await openModel('JUDGE', HERE);
  if (!referee) return;
  report.judge = referee.label;
  report.judgeErrors = [];
  for (const run of report.runs) {
    const scenario = SCENARIOS.find((s) => s.id === run.id)!;
    run.scores = [];
    for (const name of scenario.judges) {
      // Um juiz que falha não pode apagar o resto da rodada.
      try {
        run.scores.push(await judge(referee, name, scenario, run.turns));
      } catch (err) {
        const why = `${run.id} s${run.seed}, juiz de ${name}: ${err instanceof Error ? err.message : err}`;
        (report.judgeErrors ??= []).push(why);
        console.error(`Sem nota em ${why}`);
      }
    }
    report.summary = summarize(report.runs);
    save(`${report.label}.json`, report);
  }
}

if (process.argv[1] === import.meta.filename) await main();
