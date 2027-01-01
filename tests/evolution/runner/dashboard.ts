import type { Report } from '../types.ts';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
/** Nestes indicadores, menos é melhor. */
const LOWER = /falhas|segredos|decisões|ignorados|bastidor|corrigidas|trocadas|idas|tokens|segundos/;

/** Página única, sem rede, para abrir no navegador e comparar as versões. */
export function dashboard(before: Report, after: Report, blind: Record<string, string>, trends: Array<{ label: string; commit: string; at: string; summary: Record<string, number> }>): string {
  const names = Object.keys({ ...before.summary, ...after.summary }).filter((n) => n !== 'cenarios');
  const rows = names.map((n) => {
    const [a, b] = [before.summary[n], after.summary[n]];
    const diff = a === undefined || b === undefined ? 0 : b - a;
    const good = diff === 0 ? '' : diff < 0 === LOWER.test(n) ? 'bom' : 'ruim';
    return `<tr><td>${esc(n.replace(/^nota\./, 'nota: ').replace('.', ', '))}</td><td>${a ?? '-'}</td><td class="${good}">${b ?? '-'}</td></tr>`;
  });
  const wins = Object.values(blind);
  const count = (v: string) => wins.filter((w) => w === v).length;
  const cases = after.runs.map((r) => {
    const was = before.runs.find((x) => x.id === r.id && x.seed === r.seed);
    const side = (run: typeof r | undefined, title: string) =>
      `<div><h4>${title}</h4>${run ? run.turns.map((t) => `<p class="acao">${t.actions.map(esc).join('<br>')}</p><p>${esc(t.narration).replace(/\n+/g, '<br><br>')}</p>`).join('') + run.findings.filter((f) => !f.ok).map((f) => `<p class="ruim">${esc(f.check)}: ${esc(f.evidence)}</p>`).join('') : '<p>Não jogada.</p>'}</div>`;
    return `<details><summary><b class="${r.passed ? 'bom' : 'ruim'}">${r.passed ? 'Passou' : 'Falhou'}</b> ${esc(r.title)}${blind[`${r.id}#${r.seed}`] ? ` <small>às cegas: ${esc(blind[`${r.id}#${r.seed}`])}</small>` : ''}</summary><div class="lado">${side(was, `Antes (${esc(before.label)})`)}${side(r, `Depois (${esc(after.label)})`)}</div></details>`;
  });
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Evolução do Mestre</title><style>
body{font:16px/1.55 system-ui,sans-serif;margin:0 auto;max-width:70rem;padding:2rem 1rem;background:#15171c;color:#e8e6e1}h1,h2{line-height:1.15}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.4rem .75rem .4rem 0;border-bottom:1px solid #333843}
td:not(:first-child),th:not(:first-child){text-align:right;font-variant-numeric:tabular-nums}.bom{color:#8fd19e}.ruim{color:#ff9d8a}details{border-bottom:1px solid #333843}summary{cursor:pointer;padding:.8rem 0}small{color:#a5abb8}.lado{display:grid;gap:2rem;grid-template-columns:repeat(auto-fit,minmax(18rem,1fr));padding-bottom:1.5rem}.acao{color:#e9c46a}</style></head><body>
<h1>Evolução do Mestre</h1><p>IA que mestrou: ${esc(after.model)}. Juiz: ${esc(after.judge ?? 'nenhum')}. ${after.runs.length} situações.${wins.length ? ` Às cegas, o juiz preferiu a versão nova em ${count('depois')}, a antiga em ${count('antes')} e empatou em ${count('empate')}.` : ''}</p>
<table><tr><th>Indicador</th><th>Antes</th><th>Depois</th></tr>${rows.join('')}</table>
<h2>Situações</h2>${cases.join('')}
<h2>Histórico</h2><table><tr><th>Versão</th><th>Falhas graves</th><th>Aprovadas %</th></tr>${trends.map((t) => `<tr><td>${esc(t.label)} <small>${esc(t.commit)}, ${esc(t.at.slice(0, 10))}</small></td><td>${t.summary['falhas graves']}</td><td>${t.summary['cenarios aprovados %']}</td></tr>`).join('')}</table></body></html>`;
}
