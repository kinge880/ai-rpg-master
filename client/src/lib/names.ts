const FIRST = [
  'Aurora', 'Bento', 'Cassiano', 'Dandara', 'Elara', 'Fausto', 'Guiomar', 'Hélio', 'Inácia', 'Jandira', 'Kael', 'Liora', 'Moacir', 'Nayara',
  'Odilon', 'Petra', 'Quitéria', 'Rurik', 'Serena', 'Tibério', 'Ursa', 'Valdo', 'Wanda', 'Ximena', 'Yara', 'Zeno',
];
const LAST = [
  'Pedra-Alta', 'Vento-Norte', 'do Cais', 'Sete-Chaves', 'Corvo', 'da Ponte', 'Meia-Lua', 'Ferreira', 'Lanterna', 'Sem-Terra', 'das Brasas',
  'Mão-de-Ferro', 'Rocha', 'Folhanova', 'do Inverno', 'Passo-Leve',
];
export const pick = <T,>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)];
export const randomName = (): string => `${pick(FIRST)} ${pick(LAST)}`;

export const STORY_SPARKS = [
  'Uma vila onde ninguém sonha há um ano',
  'O último dragão trabalha em uma lavanderia',
  'Uma expedição ao fundo do mar encontra um elevador',
  'O vilão morreu e deixou tudo para você no testamento',
  'Um circo chega à cidade uma vez por século, e chegou cedo demais',
  'Todos os relógios do reino param quando você entra na sala',
];
