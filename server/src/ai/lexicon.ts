import { normalizeText } from '../engine/transactions.js';

/** Palavras que não dizem de que assunto a frase trata. */
const EMPTY = new Set(
  `que para com uma uns umas por dos das nos nas como mais mas foi sao ser tem ter nao sim seu sua seus suas meu minha este esta esse essa
  isso isto aqui ali onde quando quem qual quais muito muita sobre entre ate apos antes depois entao agora hoje ontem algo algum alguma
  fazer estou estao voce voces eles elas dela dele deles delas ele ela pelo pela pelos pelas num numa aos sem sob cada todo toda todos todas
  ainda ja tambem porque pois cujo cuja era eram sera havia tinha vai vao vou pode podem deve apenas outro outra outros outras mesmo mesma
  nosso nossa lhe lhes nem tao tudo nada assim quer querem esta estava estavam sendo sido seria teria contra desde durante
  mestre lembra exatamente`.split(/\s+/)
);

const ENDINGS = [
  'amentos', 'imentos', 'amento', 'imento', 'adoras', 'adores', 'adora', 'ador', 'acoes', 'acao', 'aram', 'eram', 'iram', 'avam', 'ando', 'endo', 'indo',
  'ados', 'adas', 'idos', 'idas', 'ado', 'ada', 'ido', 'ida', 'ava', 'ou', 'eu', 'iu', 'ar', 'er', 'ir', 'am', 'em', 'as', 'os', 'es', 'a', 'o', 'e', 's',
];

/** Raiz aproximada de uma palavra já sem acento: "fabricou" e "fabricado" viram "fabric". */
export function stem(word: string): string {
  if (word.length < 5) return word.replace(/s$/, '');
  const end = ENDINGS.find((e) => word.endsWith(e) && word.length - e.length >= 4);
  return end ? word.slice(0, -end.length) : word;
}

/** Palavras com assunto, sem acento e na ordem do texto. */
export const contentWords = (text: string): string[] => normalizeText(text).split(' ').filter((w) => w.length >= 3 && !EMPTY.has(w));
export const contentStems = (text: string): Set<string> => new Set(contentWords(text).map(stem));

/**
 * Jeitos diferentes de dizer a mesma coisa em uma mesa de RPG. Um termo com * vale como começo de palavra.
 * O jogador pergunta "quem fabricou isto?" e a memória guarda "o ferreiro forjou o selo".
 */
const SAME_IDEA: string[][] = [
  'forj* fabric* criou criado criada construi* produzi* fez feito feita'.split(' '),
  'matou matar morto morta mortos morreu morte assassin* execut* falec*'.split(' '),
  'roub* furt* surrupi* ladrao ladra saque*'.split(' '),
  'escond* ocult* enterr* guardou guardado guardada'.split(' '),
  'promet* promess* jurou jurar jurament* compromiss*'.split(' '),
  'traiu trair traicao traidor* traid*'.split(' '),
  'divida* devia deve devendo emprest* fiado'.split(' '),
  'medalha* amuleto* pingente* colar talisma* selo* emblema*'.split(' '),
  'ferreir* forjador* armeir* artesao artesa'.split(' '),
  'taverna* estalagem hospedaria pousada bar'.split(' '),
  'taverneir* estalajadeir* hospedeir*'.split(' '),
  'prefeit* governant* governador* alcaide lider chefe'.split(' '),
  'rei rainha monarca soberan* coroa trono'.split(' '),
  'espada* lamina* sabre*'.split(' '),
  'faca* adaga* punhal punhais'.split(' '),
  'carta* bilhete* mensag* recado*'.split(' '),
  'guarda* sentinela* soldado* vigia* patrulh*'.split(' '),
  'crianca* menin* garot*'.split(' '),
  'floresta* mata bosque* selva'.split(' '),
  'navio* barco* embarcac* nau barqueir* marinheir*'.split(' '),
  'brux* feiticeir* maga mago* curandeir*'.split(' '),
  'envenen* venen* peconh*'.split(' '),
  'fogo incendi* queim* chama* brasa*'.split(' '),
  'dinheiro ouro moeda* pagament* pagou'.split(' '),
  'tunel tuneis passagem passagens galeria* subterrane*'.split(' '),
  'templo* capela* igreja* santuario* altar altares'.split(' '),
  'sacerdot* padre* clerig* monge*'.split(' '),
  'casou casad* espos* marido noiv*'.split(' '),
  'salvou salvar resgat* libert* socorr*'.split(' '),
  'feriu ferid* machuc* cicatri*'.split(' '),
  'humilh* insult* ofend* ofens* zomb*'.split(' '),
];

const matches = (term: string, word: string) => (term.endsWith('*') ? word.startsWith(term.slice(0, -1)) : term === word);

/** Quantos assuntos da pergunta aparecem no texto, mesmo ditos com outra terminação ou com um termo parecido. */
export function closeness(asked: string, text: string): number {
  const words = contentWords(text);
  return [...new Set(contentWords(asked))].filter((w) => {
    const terms = relatedTerms(w);
    return words.some((x) => terms.some((t) => matches(t, x)));
  }).length;
}

/** O pedaço do texto que mais fala do assunto, inteiro em frases. Cortar pelo começo perderia justamente a resposta. */
export function excerpt(text: string, asked: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const parts = clean.match(/[^.!?…]+[.!?…]+["”»]?\s*|[^.!?…]+$/g) ?? [clean];
  const score = parts.map((p) => closeness(asked, p));
  let from = score.indexOf(Math.max(...score));
  let to = from + 1;
  const size = (a: number, b: number) => parts.slice(a, b).join('').length;
  // A frase de antes costuma dizer de quem se fala; a de depois completa a resposta.
  for (let grew = true; grew; ) {
    grew = false;
    if (from > 0 && size(from - 1, to) <= max) { from -= 1; grew = true; }
    if (to < parts.length && size(from, to + 1) <= max) { to += 1; grew = true; }
  }
  return parts.slice(from, to).join('').trim().slice(0, max);
}

/** Consulta ampla: começo das palavras e termos parecidos. Serve para achar o que a busca exata não acha. */
export function relatedTerms(text: string, limit = 24): string[] {
  const out = new Set<string>();
  for (const word of [...new Set(contentWords(text))].slice(0, 12)) {
    const root = stem(word);
    out.add(root.length >= 4 ? `${root}*` : word);
    for (const term of SAME_IDEA.find((g) => g.some((t) => matches(t, word))) ?? []) out.add(term);
  }
  return [...out].slice(0, limit);
}
