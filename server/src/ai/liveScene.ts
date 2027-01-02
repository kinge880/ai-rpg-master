import type { Character } from '@rpg/shared';
import { findPuppetry } from './responseEvaluator.js';
import { repeatedSentences, sheetTalk } from './sceneBrief.js';
import { dropSentences, findLeaks, type Secret } from './secrets.js';
import { absentIn } from '../world/whereabouts.js';

/** Até onde o texto já tem frases inteiras: uma frase pela metade ainda não pode ser conferida. */
export function wholeSentences(text: string): string {
  const ends = [...text.matchAll(/[.!?…]+["”»)*]*(?=\s)/g)];
  const last = ends.at(-1);
  return last ? text.slice(0, last.index + last[0].length) : '';
}

/**
 * A cena aparece enquanto é escrita. Cada frase passa antes pelo que o servidor confere sozinho, sem ida à IA:
 * segredo, fala inventada para um jogador e repetição. A conferência completa vem depois, e o texto final troca este.
 */
export class LiveScene {
  private cut = '';
  private sent = '';

  constructor(
    private rules: { secrets: Secret[]; known: string[]; shownBefore: string[]; characters: Character[]; declared: string[]; silent: string[]; absent?: string[]; places?: string[] },
    private send: (text: string) => void
  ) {}

  /** O texto acabou: a última frase não tem nada depois dela. */
  public finish(text: string): void {
    this.show(text.trim());
  }

  public push(soFar: string): void {
    this.show(wholeSentences(soFar));
  }

  private show(cut: string): void {
    // Um segundo pedido à IA pode recomeçar o texto: o novo só aparece quando alcança o que já foi lido.
    if (cut.length <= this.cut.length) return;
    this.cut = cut;
    const { secrets, known, shownBefore, characters, declared, silent, absent = [], places } = this.rules;
    const bad = [
      ...findLeaks(cut, secrets, known).map((l) => l.sentence),
      ...findPuppetry(cut, characters, declared, { silent }).map((p) => p.sentence),
      ...repeatedSentences(cut, shownBefore),
      ...sheetTalk(cut),
      ...absentIn(cut, absent, characters.map((c) => c.name), places),
    ];
    const clean = bad.length ? dropSentences(cut, bad) : cut.trim();
    if (!clean || clean === this.sent) return;
    this.sent = clean;
    this.send(clean);
  }
}
