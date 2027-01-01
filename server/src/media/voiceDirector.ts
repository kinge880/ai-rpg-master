import type { NarratorPersona } from '@rpg/shared';

/** Trecho de fala com voz e ritmo próprios. rate em %, pitch em Hz, pausa depois do trecho em ms. */
export interface SpeechSegment {
  text: string;
  voice: string;
  rate: number;
  pitch: number;
  pauseMs: number;
}

export interface SceneMood {
  combat?: boolean;
  tension?: number;
}

const MAX_SEGMENT = 240;
/** O primeiro trecho é curto: a fala começa assim que ele fica pronto, sem esperar o parágrafo. */
const FIRST_SEGMENT = 110;

/** Variação por frase: é o que tira a leitura do tom único. */
function inflection(sentence: string): { rate: number; pitch: number } {
  if (/(\.\.\.|…)["”»]?$/.test(sentence)) return { rate: -8, pitch: -4 };
  if (/!["”»]?$/.test(sentence)) return { rate: 6, pitch: 7 };
  if (/\?["”»]?$/.test(sentence)) return { rate: 0, pitch: 4 };
  return { rate: 0, pitch: 0 };
}

const sentencesOf = (text: string): string[] =>
  (text.match(/[^.!?…]+(?:[.!?…]+["”»]?|$)/g) ?? [text]).map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));

/**
 * Divide a narração em trechos com ritmo próprio. Uma voz só, a do narrador: como numa mesa de RPG,
 * ele conta o que os personagens dizem e fazem, sem interpretar cada um.
 */
export function directNarration(params: {
  text: string;
  narrator: NarratorPersona;
  voice?: string;
  rate?: number;
  mood?: SceneMood;
}): SpeechSegment[] {
  const { mood, narrator } = params;
  const voice = params.voice ?? narrator.edge.voice;
  const pace = narrator.edge.rate + (params.rate ?? 0) + (mood?.combat ? 7 : (mood?.tension ?? 0) >= 4 ? -3 : 0);
  const out: SpeechSegment[] = [];

  for (const paragraph of params.text.split(/\n+/).filter((p) => p.trim())) {
    let openKey = '';
    for (const sentence of sentencesOf(paragraph)) {
      const shift = inflection(sentence);
      const key = `${shift.rate}|${shift.pitch}`;
      const last = out[out.length - 1];
      if (key === openKey && last.text.length + sentence.length < MAX_SEGMENT) {
        last.text += ` ${sentence}`;
        continue;
      }
      openKey = key;
      out.push({
        text: sentence,
        voice,
        rate: pace + shift.rate,
        pitch: narrator.edge.pitch + shift.pitch,
        pauseMs: shift.rate < 0 ? 420 : 160,
      });
    }
    if (openKey) out[out.length - 1].pauseMs = Math.max(out[out.length - 1].pauseMs, 520);
  }
  return shortStart(out);
}

/** Separa o começo da fala em uma vírgula ou, sem ela, em um espaço, para o primeiro som sair logo. */
function shortStart(segments: SpeechSegment[]): SpeechSegment[] {
  const first = segments[0];
  if (!first || first.text.length <= FIRST_SEGMENT) return segments;
  const head = first.text.slice(0, FIRST_SEGMENT);
  const sentence = Math.max(...[...head.matchAll(/[.!?…]["”»]?(?=\s)/g)].map((m) => m.index + m[0].length), 0);
  const clause = Math.max(...[...head.matchAll(/[,;:—](?=\s)/g)].map((m) => m.index + 1), 0);
  const cut = sentence >= 30 ? sentence : clause >= 30 ? clause : 0;
  if (!cut) return segments;
  return [
    { ...first, text: first.text.slice(0, cut).trim(), pauseMs: cut === sentence ? 160 : 40 },
    { ...first, text: first.text.slice(cut).trim() },
    ...segments.slice(1),
  ];
}
