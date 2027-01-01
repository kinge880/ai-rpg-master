/**
 * Reavalia textos já gravados com as regras de agora, sem gastar IA. Serve para duas perguntas:
 * o avaliador novo pega o que passou antes? E ele barra cena boa que antes passava?
 *   npm run evolution:reavaliar -- --label antes [--gravar] [--juiz]
 */
import fs from 'node:fs';
import path from 'node:path';
import { invariants } from '../evaluators/deterministic.ts';
import { SCENARIOS } from '../scenarios/index.ts';
import { openTable } from '../table.ts';
import type { Report } from '../types.ts';
import { REPORTS, arg, loadRules, save, scoreReport, summarize } from './evolutionRunner.ts';

const root = path.resolve(import.meta.dirname, '../../..');
const label = arg('label', 'atual');
const report: Report = JSON.parse(fs.readFileSync(path.join(REPORTS, `${label}.json`), 'utf8'));
const rules = await loadRules();
for (const run of report.runs) {
  const scenario = SCENARIOS.find((s) => s.id === run.id);
  if (!scenario) continue;
  const t = await openTable(root, scenario.party);
  const was = new Map(run.findings.map((f) => [f.check, f.ok]));
  scenario.setup?.(t);
  run.findings = [...invariants(rules, t, scenario, run.turns), ...(scenario.expect?.(t, run.turns) ?? [])];
  run.passed = run.findings.every((f) => f.ok);
  t.db.close();
  for (const f of run.findings) {
    if (was.get(f.check) !== f.ok && (was.has(f.check) || !f.ok)) console.log(`${f.ok ? 'agora passa' : 'agora falha'}: ${run.id} · ${f.check}${f.evidence ? ` · ${f.evidence}` : ''}`);
  }
}
report.summary = summarize(report.runs);
if (process.argv.includes('--juiz')) await scoreReport(report);
if (process.argv.includes('--gravar')) save(`${label}.json`, report);
console.log(report.summary);
