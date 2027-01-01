import { describe, expect, it } from 'vitest';
import { readCondition } from '../server/src/engine/transactions.js';

describe('condições da ficha', () => {
  it('guarda estados e recusa frases que a IA manda no lugar', () => {
    for (const ok of ['Caída', 'envenenado', 'Perna quebrada', 'abalado.']) expect(readCondition(ok), ok).toBeTruthy();
    expect(readCondition('Caída')).toBe('Caído');
    for (const bad of ['Entrou na taverna', 'waiting for a response', 'Nenhuma mudança de condição registrada.', 'percebendo a hesitação', 'seguro Aldric pelo braço', 'Nenhuma'])
      expect(readCondition(bad), bad).toBeUndefined();
  });
});
