import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeIntent } from '../server/src/ai/intentAnalyzer.js';
import { evaluateGMResponse } from '../server/src/ai/responseEvaluator.js';
import { measureRecall } from './evolution/evaluators/recall.js';

const data = (name: string) => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'evolution/datasets', name), 'utf8'));

describe('Avaliador contra o gabarito', () => {
  const golden = data('golden-scenarios.json');
  const verdict = (text: string) => {
    const r = evaluateGMResponse({
      narrationText: text, toolsExecuted: [], directives: [],
      characters: ['Kael', 'Lyra'].map((name) => ({ id: name, name, conditions: [], inventory: [], abilities: [] })) as never,
      declaredActions: golden.declarado, silentCharacters: golden.calado,
      secrets: golden.segredos.map((t: string) => ({ from: 'mundo', text: t })), knownFacts: [],
    });
    if (r.dimensions.agency === false) return 'agencia';
    if (/ainda não descobriram/.test(r.violations.join())) return 'segredo';
    return r.dimensions.rollQuality ? null : 'bastidor';
  };
  it.each(golden.casos as Array<{ texto: string; erro: string | null }>)('$erro: $texto', ({ texto, erro }) => expect(verdict(texto)).toBe(erro));
});

describe('O que o jogador fez de verdade', () => {
  it.each(data('regression-cases.json').falas as Array<{ texto: string; ataque: boolean; queda: boolean }>)('$texto', ({ texto, ataque, queda }) => {
    const r = analyzeIntent(texto);
    expect({ ataque: r.isHostileAttack, queda: r.hasPhysicalRisk }).toEqual({ ataque, queda });
  });
});

describe('Memória em campanha longa', () => {
  // Quanto maior a campanha, mais fácil uma lembrança se perder no meio das outras.
  it.each([[50, 0.9], [100, 0.9], [300, 0.85], [1000, 0.85]])('com %i acontecimentos, acha pelo menos %f das lembranças', async (size, floor) => {
    const r = await measureRecall(path.resolve(import.meta.dirname, '..'), data('memory-recall.json').lembrancas, size);
    expect(r.recall, r.missed.join('\n')).toBeGreaterThanOrEqual(floor);
    expect(r.leaked).toEqual([]);
  });
});
