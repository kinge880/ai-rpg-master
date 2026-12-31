/**
 * Tipos e contratos de oráculo do GAUNTLET-01.
 * Todos os resultados separam claramente bugs do motor, falhas do LLM e falhas de infraestrutura.
 */

export function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(3));
}

export function makeCheck(id, name, passed, category, details, evidence = {}) {
  return {
    id,
    name,
    passed: Boolean(passed),
    category, // 'engine' | 'llm' | 'infra'
    details,
    evidence,
  };
}

export function summarizeAct(actId, title, checks, oracles = []) {
  const passedCount = checks.filter((c) => c.passed).length;
  const failedChecks = checks.filter((c) => !c.passed);
  return {
    actId,
    title,
    passed: failedChecks.length === 0,
    totalChecks: checks.length,
    passedChecks: passedCount,
    failedChecksCount: failedChecks.length,
    checks,
    oracles,
  };
}
