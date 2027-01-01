import type { NarratorPersona } from '@rpg/shared';
import { normalizeText } from '../engine/transactions.js';

/** Trecho de fala com voz e ritmo próprios. rate em %, pitch em Hz, pausa depois do trecho em ms. */
export interface SpeechSegment {
  text: string;
  voice: string;
  rate: number;
  pitch: number;
  pauseMs: number;
}

export interface SpeakerInfo {
  name: string;
  /** Papel, raça ou descrição: ajuda a escolher uma voz que combine. */
  about?: string;
}

export interface SceneMood {
  combat?: boolean;
  tension?: number;
}

const MALE_VOICES = ['pt-BR-AntonioNeural'];
const FEMALE_VOICES = ['pt-BR-FranciscaNeural', 'pt-BR-ThalitaMultilingualNeural'];
const FEMININE = /\b(mulher|ela|senhora|dama|garota|menina|moca|rainha|princesa|bruxa|feiticeira|sacerdotisa|taverneira|estalajadeira|guerreira|curandeira|velha|mae|irma|filha|avo|deusa|elfa|ana|capita|guardia)\b/;
const MASCULINE = /\b(homem|ele|senhor|garoto|menino|moco|rei|principe|bruxo|feiticeiro|sacerdote|taverneiro|estalajadeiro|guerreiro|curandeiro|ferreiro|velho|pai|irmao|filho|deus|elfo|anao|capitao|guarda)\b/;

const MAX_SEGMENT = 240;

/** Mantém a mesma voz para o mesmo personagem em todas as cenas. */
function stableNumber(name: string, mod: number): number {
  let h = 7;
  for (const ch of normalizeText(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % mod;
}

function characterVoice(speaker: SpeakerInfo | undefined, narrator: { voice: string; rate: number; pitch: number }) {
  // Sem saber quem fala, o próprio narrador faz a voz do personagem.
  if (!speaker) return { voice: narrator.voice, rate: narrator.rate + 4, pitch: narrator.pitch + 10 };
  const about = normalizeText(speaker.about ?? '');
  const pool = FEMININE.test(about) ? FEMALE_VOICES : MASCULINE.test(about) ? MALE_VOICES : undefined;
  const pitch = [-18, -9, 8, 16][stableNumber(speaker.name, 4)];
  const rate = [-5, 0, 5, 9][stableNumber(`${speaker.name}~`, 4)];
  if (!pool) return { voice: narrator.voice, rate, pitch: narrator.pitch + pitch };
  const voice = pool[stableNumber(speaker.name, pool.length)];
  return { voice, rate, pitch: voice === narrator.voice ? narrator.pitch + pitch : pitch };
}

interface Span {
  text: string;
  speech: boolean;
}

/** Separa falas ("..." ou travessão) da narração dentro de um parágrafo. */
export function splitDialogue(paragraph: string): Span[] {
  const dash = /^\s*[—–-]\s+(.*)$/s.exec(paragraph);
  if (dash) {
    return dash[1]
      .split(/\s+[—–]\s*|\s*[—–]\s+/)
      .map((text, i) => ({ text: text.trim(), speech: i % 2 === 0 }))
      .filter((s) => s.text);
  }
  const spans: Span[] = [];
  let last = 0;
  for (const m of paragraph.matchAll(/“([^”]+)”|"([^"]+)"|«([^»]+)»/g)) {
    const said = m[1] ?? m[2] ?? m[3];
    // Uma palavra entre aspas é ênfase, não fala.
    if (!/\s/.test(said.trim()) && !/[.!?…]$/.test(said.trim())) continue;
    spans.push({ text: paragraph.slice(last, m.index), speech: false }, { text: said, speech: true });
    last = m.index! + m[0].length;
  }
  spans.push({ text: paragraph.slice(last), speech: false });
  return spans.map((s) => ({ ...s, text: s.text.trim() })).filter((s) => /[\p{L}\p{N}]/u.test(s.text));
}

/** Variação por frase: é o que tira a leitura do tom único. */
function inflection(sentence: string): { rate: number; pitch: number } {
  if (/(\.\.\.|…)["”»]?$/.test(sentence)) return { rate: -8, pitch: -4 };
  if (/!["”»]?$/.test(sentence)) return { rate: 6, pitch: 7 };
  if (/\?["”»]?$/.test(sentence)) return { rate: 0, pitch: 4 };
  return { rate: 0, pitch: 0 };
}

const sentencesOf = (text: string): string[] =>
  (text.match(/[^.!?…]+(?:[.!?…]+["”»]?|$)/g) ?? [text]).map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));

/** Transforma a narração em falas dirigidas: o narrador conta e cada personagem tem a própria voz. */
export function directNarration(params: {
  text: string;
  narrator: NarratorPersona;
  voice?: string;
  rate?: number;
  speakers?: SpeakerInfo[];
  mood?: SceneMood;
}): SpeechSegment[] {
  const { mood, speakers = [] } = params;
  const pace = (params.rate ?? 0) + (mood?.combat ? 7 : (mood?.tension ?? 0) >= 4 ? -3 : 0);
  const narrator = {
    voice: params.voice ?? params.narrator.edge.voice,
    rate: params.narrator.edge.rate,
    pitch: params.narrator.edge.pitch,
  };
  const out: SpeechSegment[] = [];

  for (const paragraph of params.text.split(/\n+/).filter((p) => p.trim())) {
    const spans = splitDialogue(paragraph);
    spans.forEach((span, i) => {
      let base = narrator;
      if (span.speech) {
        // Quem fala costuma ser citado logo depois ("disse Aldric") ou logo antes da fala.
        const around = [spans[i + 1], spans[i - 1]].filter((s) => s && !s.speech).map((s) => ` ${normalizeText(s.text)} `);
        const named = (near: string) =>
          speakers.find((s) => {
            const full = normalizeText(s.name);
            const first = full.split(' ')[0];
            return near.includes(` ${full} `) || (first.length > 3 && near.includes(` ${first} `));
          });
        base = characterVoice(around.map(named).find(Boolean), narrator);
      }
      let open: (SpeechSegment & { key: string }) | undefined;
      for (const sentence of sentencesOf(span.text)) {
        const shift = inflection(sentence);
        const key = `${shift.rate}|${shift.pitch}`;
        if (open && open.key === key && open.text.length + sentence.length < MAX_SEGMENT) {
          open.text += ` ${sentence}`;
          continue;
        }
        open = {
          key,
          text: sentence,
          voice: base.voice,
          rate: base.rate + pace + shift.rate,
          pitch: base.pitch + shift.pitch,
          pauseMs: shift.rate < 0 ? 420 : 160,
        };
        out.push(open);
      }
    });
    if (out.length > 0) out[out.length - 1].pauseMs = Math.max(out[out.length - 1].pauseMs, 520);
  }
  return out.map(({ text, voice, rate, pitch, pauseMs }) => ({ text, voice, rate, pitch, pauseMs }));
}
