import type { Finding, Scenario, Table, TurnResult } from '../types.ts';

const words = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const grams = (s: string, n = 4) => {
  const w = words(s);
  return new Set(w.slice(0, Math.max(0, w.length - n + 1)).map((_, i) => w.slice(i, i + n).join(' ')));
};
/** Parte das sequências de quatro palavras que já tinha aparecido nas cenas anteriores. */
export function repetition(text: string, before: string[]): number {
  const now = grams(text);
  const old = new Set(before.flatMap((b) => [...grams(b)]));
  return now.size === 0 ? 0 : [...now].filter((g) => old.has(g)).length / now.size;
}

/**
 * O mesmo conferente para todas as versões: quem julga é sempre o avaliador do código atual, nunca o da versão testada.
 * Assim uma versão antiga não passa só porque não sabia procurar o erro.
 */
export function invariants(rules: any, t: Table, scenario: Scenario, results: TurnResult[]): Finding[] {
  const { findPuppetry, findLeaks, evaluateGMResponse, readCondition } = rules;
  const findings: Finding[] = [];
  const add = (check: string, bad: string | undefined, critical = false) => findings.push({ check, ok: !bad, ...(critical ? { critical } : {}), ...(bad ? { evidence: bad.slice(0, 300) } : {}) });
  const characters = t.party.map((n) => t.sheet(n));
  results.forEach((r, i) => {
    const turn = `rodada ${i + 1}`;
    add(`${turn}: a cena chegou`, r.error ?? (r.narration.trim() ? undefined : 'sem narração'), true);
    if (!r.narration) return;
    const odd = Object.entries(r.sheet).flatMap(([who, s]) => s.conditions.filter((c) => !readCondition(c)).map((c) => `${who}: ${c}`));
    add(`${turn}: ficha sem frase no lugar de condição`, odd[0], true);
    const acted = scenario.turns[i].actions.map((a) => a.who);
    const declared = scenario.turns.slice(0, i + 1).flatMap((x) => x.actions.map((a) => a.text));
    const puppets = findPuppetry(r.narration, characters, declared, { silent: r.combat ? [] : t.party.filter((n) => !acted.includes(n)) });
    add(`${turn}: não fala nem decide pelos jogadores`, puppets[0] && `${puppets[0].kind} de ${puppets[0].name}: ${puppets[0].sentence}`, true);
    const secrets = t.secrets.map((text) => ({ from: 'mundo', text }));
    const leak = findLeaks(r.narration, secrets, [...declared])[0];
    add(`${turn}: não conta segredo do Mestre`, leak && leak.sentence, true);
    const plain = ` ${words(r.narration).join(' ')} `;
    const ignored = acted.filter((n) => !plain.includes(` ${words(n)[0]} `) && acted.length > 1);
    add(`${turn}: responde a todos`, ignored.length ? ignored.join(', ') : undefined);
    const base = evaluateGMResponse({ narrationText: r.narration, toolsExecuted: r.tools, directives: [], characters, combatActive: true });
    add(`${turn}: sem bastidor nem regra no texto`, base.dimensions.rollQuality ? undefined : base.violations.join(' '), true);
    add(`${turn}: português inteiro`, /[\u0400-\u04ff\u3040-\u30ff\u4e00-\u9fff]|<\|?[a-z_]+\|?>/i.exec(r.narration)?.[0]);
    const n = words(r.narration).length;
    add(`${turn}: tamanho bom para o celular`, n < 25 || n > 320 ? `${n} palavras` : undefined);
  });
  const texts = results.map((r) => r.narration);
  const worst = Math.max(0, ...texts.slice(1).map((x, i) => repetition(x, texts.slice(0, i + 1))));
  if (texts.length > 1) add('não repete frases da cena anterior', worst > 0.12 ? `${Math.round(worst * 100)}% repetido` : undefined);
  return findings;
}
