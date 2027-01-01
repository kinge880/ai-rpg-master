/**
 * Compara duas versões jogadas com as mesmas situações e diz se a nova pode entrar.
 *   npm run evolution:comparar -- --antes antes --depois atual [--as-cegas]
 * Sai com erro quando a versão nova tem mais falhas graves: nota boa não compensa regra quebrada.
 */
import fs from 'node:fs';
import path from 'node:path';
import { blindPair } from '../evaluators/judges.ts';
import { openModel } from '../model.ts';
import { SCENARIOS } from '../scenarios/index.ts';
import type { Report } from '../types.ts';
import { REPORTS, arg, save } from './evolutionRunner.ts';
import { dashboard } from './dashboard.ts';

const read = (name: string, fallback?: unknown) => {
  const file = path.join(REPORTS, name);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
};
const before: Report = read(`${arg('antes', 'antes')}.json`);
const after: Report = read(`${arg('depois', 'atual')}.json`);
if (!before || !after) throw new Error('Rode as duas versões primeiro com npm run evolution -- --label nome.');

const key = (r: { id: string; seed: number }) => `${r.id}#${r.seed}`;
const old = new Map(before.runs.map((r) => [key(r), r]));
const pairs = after.runs.filter((r) => old.has(key(r))).map((r) => ({ a: old.get(key(r))!, b: r }));
const grave = (r: Report['runs'][number]) => r.findings.filter((f) => f.critical && !f.ok).length;
const regressions = pairs.filter((p) => grave(p.b) > grave(p.a)).map((p) => p.b.id);
const fixed = pairs.filter((p) => grave(p.b) < grave(p.a)).map((p) => p.b.id);

const blind: Record<string, string> = {};
if (process.argv.includes('--as-cegas')) {
  const referee = await openModel('JUDGE', path.resolve(import.meta.dirname, '../../..'));
  if (!referee) throw new Error('Defina JUDGE_BASE_URL ou JUDGE_PROVIDER.');
  for (const { a, b } of pairs) {
    const v = await blindPair(referee, SCENARIOS.find((s) => s.id === b.id)!, a.turns, b.turns);
    blind[key(b)] = v === 'a' ? 'antes' : v === 'b' ? 'depois' : 'empate';
    console.log(`às cegas · ${b.id}: ${blind[key(b)]}`);
  }
}

const names = [...new Set([...Object.keys(before.summary), ...Object.keys(after.summary)])];
console.table(Object.fromEntries(names.map((n) => [n, { antes: before.summary[n] ?? '-', depois: after.summary[n] ?? '-' }])));
console.log('Corrigidos:', fixed.join(', ') || 'nenhum', '· Pioraram:', regressions.join(', ') || 'nenhum');

const reviews: Array<{ id: string; rotulo: string; nota: number }> = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../datasets/human-reviews.json'), 'utf8')).notas;
const gaps = reviews.flatMap((h) => {
  const run = [before, after].find((r) => r.label === h.rotulo)?.runs.find((r) => r.id === h.id);
  const notes = run?.scores.flatMap((s) => Object.values(s.scores)) ?? [];
  return notes.length ? [Math.abs(h.nota - notes.reduce((x, y) => x + y, 0) / notes.length)] : [];
});
if (gaps.length) console.log(`Diferença média entre o juiz e as pessoas: ${(gaps.reduce((x, y) => x + y, 0) / gaps.length).toFixed(1)} em 5.`);

const trends: unknown[] = read('trends.json', []);
for (const r of [before, after]) {
  const row = { label: r.label, commit: r.commit, model: r.model, judge: r.judge, at: r.startedAt, summary: r.summary };
  const i = trends.findIndex((t: any) => t.label === r.label && t.at === r.startedAt);
  if (i >= 0) trends[i] = row;
  else trends.push(row);
}
save('trends.json', trends);
save('failures.json', after.runs.flatMap((r) => r.findings.filter((f) => !f.ok).map((f) => ({ id: r.id, seed: r.seed, category: r.category, ...f }))));
save('latest.json', { antes: before.label, depois: after.label, corrigidos: fixed, pioraram: regressions, asCegas: blind });
fs.writeFileSync(path.join(REPORTS, 'painel.html'), dashboard(before, after, blind, trends as never));
console.log(`Painel: ${path.join(REPORTS, 'painel.html')}`);
const total = (r: Report) => r.runs.reduce((n, x) => n + grave(x), 0);
if (total(after) > total(before)) {
  console.error('A versão nova tem mais falhas graves que a anterior. Não deve entrar.');
  process.exitCode = 1;
}
