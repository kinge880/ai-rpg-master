/** Sons de fundo em client/public/sons. Todos de domínio público; veja CREDITOS.md lá. */
export type AmbientSound =
  | 'taverna' | 'masmorra' | 'caverna' | 'floresta' | 'noite' | 'fogueira' | 'chuva'
  | 'rua' | 'porto' | 'batalha' | 'assombrado' | 'salao' | 'deserto' | 'misterio';

const PLACES: Array<[AmbientSound, RegExp]> = [
  ['taverna', /\b(taverna|estalagem|taberna|saloon|hospedaria|boteco|bar)\b/],
  ['porto', /\b(porto|cais|navio|barco|conves|galeao|mar|praia|ilha|farol|doca)\b/],
  ['caverna', /\b(caverna|gruta|mina|tunel|tuneis|toca|covil|esgotos?)\b/],
  ['assombrado', /\b(assombrad[ao]|mansao|casarao|cemiterio|necroterio|hospicio|sotao|porao)\b/],
  ['masmorra', /\b(masmorra|cripta|catacumbas?|ruinas?|tumba|calabouco|subterrane[ao]|poco)\b/],
  ['deserto', /\b(deserto|dunas?|ermo|cume|desfiladeiro|montanhas?|planicie)\b/],
  ['fogueira', /\b(acampamento|fogueira|lareira)\b/],
  ['floresta', /\b(floresta|bosque|mata|selva|clareira|trilha|pantano|jardim|campo)\b/],
  ['salao', /\b(castelo|salao|trono|palacio|torre|fortaleza|biblioteca|templo|catedral|capela|corte)\b/],
  ['misterio', /\b(laboratorio|estacao|nave|espaconave|bunker|reator|portal|ritual|servidores)\b/],
  ['rua', /\b(rua|beco|praca|mercado|vila|aldeia|cidade|feira|telhados?|bairro|viela)\b/],
];

const plain = (s: string) => ` ${s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()} `;

/** Som do lugar, do mais específico para o mais geral, com chuva por cima quando chove. Sem pista, silêncio. */
export function pickAmbience(scene: string, atmosphere = '', fighting = false): AmbientSound[] {
  const mood = plain(atmosphere);
  const at = (text: string) => PLACES.find(([, clue]) => clue.test(text))?.[0];
  const place = at(plain(scene)) ?? at(mood) ?? (/\b(noite|madrugada|luar|anoitecer)\b/.test(`${plain(scene)}${mood}`) ? 'noite' : undefined);
  const rain = /\b(chuva|chuvos[ao]|tempestade|temporal|garoa|aguaceiro)\b/.test(`${plain(scene)}${mood}`);
  const base: AmbientSound | undefined = fighting ? 'batalha' : place;
  return [...(base ? [base] : []), ...(rain ? ['chuva' as const] : [])];
}
