import { Ability, AttributeKey, Intensity, InventoryItem, NPCAttitude } from './types.js';

export const ATTRIBUTE_KEYS: AttributeKey[] = ['FOR', 'DES', 'CON', 'INT', 'SAB', 'CAR'];

export const POINT_BUY_TOTAL = 84;
export const ATTR_SCORE_MIN = 3;
export const ATTR_SCORE_MAX = 18;
/** Teto de um atributo ao longo da campanha, com os pontos de nível. */
export const ATTR_SCORE_CAP = 20;
export const ATTRIBUTE_POINTS_PER_LEVEL = 2;

export function scoreToModifier(score: number): number {
  return Math.floor((score - 10) / 2);
}

export const ATTRIBUTE_LABELS: Record<AttributeKey, { name: string; short: string; desc: string }> = {
  FOR: {
    name: 'Força',
    short: 'FOR',
    desc: 'Ataques corpo a corpo, dano físico, escalar, nadar e carregar peso.',
  },
  DES: {
    name: 'Destreza',
    short: 'DES',
    desc: 'Defesa de Reflexos, ataques à distância, iniciativa, furtividade e acrobacia.',
  },
  CON: {
    name: 'Constituição',
    short: 'CON',
    desc: 'Pontos de Vida (PV), Defesa de Fortitude, resistência a venenos e fôlego.',
  },
  INT: {
    name: 'Inteligência',
    short: 'INT',
    desc: 'Perícias extras, conhecimento, mecanismos, investigação e tecnologia.',
  },
  SAB: {
    name: 'Sabedoria',
    short: 'SAB',
    desc: 'Defesa de Vontade, percepção, tratar ferimentos, concentração e sobrevivência.',
  },
  CAR: {
    name: 'Carisma',
    short: 'CAR',
    desc: 'Persuasão, intimidação, dissimulação e obter informações.',
  },
};

export const PROFICIENCY_BONUS = 2;

export const DIFFICULTY_CLASSES = {
  easy: { label: 'Fácil', dc: 10 },
  normal: { label: 'Normal', dc: 13 },
  hard: { label: 'Difícil', dc: 16 },
  heroic: { label: 'Heroico', dc: 19 },
} as const;

export interface ConditionRule {
  name: string;
  effect: string;
  attackPenalty: number;
  defensePenalty: number;
  passiveBaseOverride?: number;
  losesDexToReflex?: boolean;
  cannotAttack?: boolean;
  /** Não faz nada por conta própria. */
  cannotAct?: boolean;
}

export const CONDITION_RULES: Record<string, ConditionRule> = {
  Abalado: {
    name: 'Abalado',
    effect: '-2 no acerto e em todas as defesas',
    attackPenalty: -2,
    defensePenalty: -2,
  },
  Amedrontado: {
    name: 'Amedrontado',
    effect: 'Foge por 1d6 rodadas (-2 acerto/defesas)',
    attackPenalty: -2,
    defensePenalty: -2,
  },
  Caído: {
    name: 'Caído',
    effect: 'Defesa passiva 5, sem bônus de DES, -2 no acerto',
    attackPenalty: -2,
    defensePenalty: 0,
    passiveBaseOverride: 5,
    losesDexToReflex: true,
  },
  Atordoado: {
    name: 'Atordoado',
    effect: 'Defesa passiva 5, sem DES, não pode atacar',
    attackPenalty: 0,
    defensePenalty: 0,
    passiveBaseOverride: 5,
    losesDexToReflex: true,
    cannotAct: true,
    cannotAttack: true,
  },
  Pânico: {
    name: 'Pânico',
    effect: 'Foge por 1d6 minutos ou fica em defesa total',
    attackPenalty: -4,
    defensePenalty: -2,
    cannotAttack: true,
  },
  Paralisado: {
    name: 'Paralisado',
    effect: 'Defesa passiva 0, sem ações, sem DES',
    attackPenalty: 0,
    defensePenalty: 0,
    passiveBaseOverride: 0,
    losesDexToReflex: true,
    cannotAct: true,
    cannotAttack: true,
  },
  Inconsciente: {
    name: 'Inconsciente',
    effect: '0 PV ou menos: Defesa passiva 5, sem DES, sem ações',
    attackPenalty: 0,
    defensePenalty: 0,
    passiveBaseOverride: 5,
    losesDexToReflex: true,
    cannotAct: true,
    cannotAttack: true,
  },
  Sangrando: {
    name: 'Sangrando',
    effect: 'Perde 1 PV/rodada até Tratar Ferimentos (CD 15)',
    attackPenalty: 0,
    defensePenalty: 0,
  },
  Morto: {
    name: 'Morto',
    effect: 'Abaixo do limite negativo de Constituição',
    attackPenalty: 0,
    defensePenalty: 0,
    passiveBaseOverride: 0,
    losesDexToReflex: true,
    cannotAct: true,
    cannotAttack: true,
  },
};

/** O peso de uma condição que a história inventou e o livro de regras não traz. */
const STORY_CONDITION: Record<Intensity, Omit<ConditionRule, 'name'>> = {
  minor: { effect: 'Sem penalidade, mas a história cobra', attackPenalty: 0, defensePenalty: 0 },
  moderate: { effect: '-2 no acerto e em todas as defesas', attackPenalty: -2, defensePenalty: -2 },
  severe: { effect: '-4 no acerto e em todas as defesas', attackPenalty: -4, defensePenalty: -4 },
  deadly: { effect: 'Não consegue agir', attackPenalty: 0, defensePenalty: 0, passiveBaseOverride: 5, losesDexToReflex: true, cannotAttack: true, cannotAct: true },
};

/** A regra de qualquer condição: a do livro, ou a que corresponde ao peso dado na história. */
export const conditionRule = (c: { conditionLevels?: Record<string, Intensity> }, name: string): ConditionRule =>
  CONDITION_RULES[name] ?? { name, ...STORY_CONDITION[c.conditionLevels?.[name] ?? 'minor'] };

export const activeConditions = (c: { conditions?: string[]; conditionLevels?: Record<string, Intensity> }): ConditionRule[] =>
  (c.conditions ?? []).map((name) => conditionRule(c, name));

export const NPC_ATTITUDE_SCALE: Record<
  NPCAttitude,
  { label: string; persuasionMod: number; desc: string }
> = {
  hostil: { label: 'Hostil', persuasionMod: -10, desc: 'Assume riscos para ferir ou atacar.' },
  inamavel: { label: 'Inamável', persuasionMod: -5, desc: 'Deseja mal, mas não desvia de seus afazeres.' },
  indiferente: { label: 'Indiferente', persuasionMod: -2, desc: 'Não considera ameaça nem aliado.' },
  amigavel: { label: 'Amigável', persuasionMod: 0, desc: 'Deseja bem, mas não arrisca a vida.' },
  prestativo: { label: 'Prestativo', persuasionMod: 2, desc: 'Assume riscos para ajudar o grupo.' },
};

export interface SkillDefinition {
  id: string;
  name: string;
  attribute: AttributeKey;
  desc: string;
}

export const SKILLS: SkillDefinition[] = [
  { id: 'acrobacia', name: 'Acrobacia', attribute: 'DES', desc: 'Equilíbrio, cambalhotas e reduzir dano de queda.' },
  { id: 'concentracao', name: 'Concentração', attribute: 'SAB', desc: 'Manter foco sob pressão e canalizar poderes/magias.' },
  { id: 'conhecimento', name: 'Conhecimento', attribute: 'INT', desc: 'História, arcanismo, táticas e ciência.' },
  { id: 'dissimulacao', name: 'Dissimulação', attribute: 'CAR', desc: 'Mentir, disfarçar, falsificar e fintar em combate.' },
  { id: 'escalar', name: 'Escalar', attribute: 'FOR', desc: 'Subir muros, penhascos e superfícies íngremes.' },
  { id: 'furtividade', name: 'Furtividade', attribute: 'DES', desc: 'Esconder-se, mover sem barulho e furtar.' },
  { id: 'iniciativa', name: 'Iniciativa', attribute: 'DES', desc: 'Agir primeiro no combate e evitar fintas.' },
  { id: 'mecanismos', name: 'Mecanismos', attribute: 'INT', desc: 'Abrir fechaduras, desarmar armadilhas e reparos.' },
  { id: 'montar', name: 'Montar', attribute: 'DES', desc: 'Cavalgar, controlar montarias e lutar montado.' },
  { id: 'nadar', name: 'Nadar', attribute: 'FOR', desc: 'Atravessar rios, águas agitadas e mergulhar.' },
  { id: 'obter_informacoes', name: 'Obter Informações', attribute: 'CAR', desc: 'Descobrir rumores, contatos e segredos locais.' },
  { id: 'percepcao', name: 'Percepção', attribute: 'SAB', desc: 'Notar emboscadas, armadilhas, pistas e mentiras.' },
  { id: 'persuasao', name: 'Persuasão', attribute: 'CAR', desc: 'Convencer, pechinchar, mudar atitude e intimidar.' },
  { id: 'resistencia', name: 'Resistência', attribute: 'CON', desc: 'Suportar marchas, prender fôlego e clima extremo.' },
  { id: 'saltar', name: 'Saltar', attribute: 'FOR', desc: 'Pular obstáculos, fendas e amortecer saltos.' },
  { id: 'sobrevivencia', name: 'Sobrevivência', attribute: 'SAB', desc: 'Rastrear, caçar, orientar-se e acampar.' },
  { id: 'tratar_ferimentos', name: 'Tratar Ferimentos', attribute: 'SAB', desc: 'Primeiros socorros (CD 15 estanca sangramento) e cura.' },
  { id: 'investigacao', name: 'Investigação', attribute: 'INT', desc: 'Analisar cenas de crime, documentos e enigmas.' },
  { id: 'briga', name: 'Briga & Armas', attribute: 'FOR', desc: 'Combate corpo a corpo, agarrar e armas pesadas.' },
];

export interface ArchetypeTemplate {
  id: string;
  name: string;
  tagline: string;
  baseHp: number;
  basePe: number;
  armorBonus: number;
  suggestedScores: Record<AttributeKey, number>; // Soma exata = 84
  suggestedAttributes: Record<AttributeKey, number>;
  defaultSkills: string[];
  abilities: Ability[];
  startingInventory: InventoryItem[];
  color: string;
}

export const ARCHETYPES: ArchetypeTemplate[] = [
  {
    id: 'vanguard',
    name: 'Guerreiro de Vanguarda',
    tagline: 'Linha de frente implacável, mestre em combate e proteção.',
    baseHp: 14,
    basePe: 6,
    armorBonus: 4,
    // 17 + 14 + 16 + 10 + 13 + 14 = 84
    suggestedScores: { FOR: 17, DES: 14, CON: 16, INT: 10, SAB: 13, CAR: 14 },
    suggestedAttributes: { FOR: 3, DES: 2, CON: 3, INT: 0, SAB: 1, CAR: 2 },
    defaultSkills: ['briga', 'escalar', 'resistencia', 'iniciativa'],
    color: '#c94a4a',
    abilities: [
      {
        id: 'ab-golpe-brutal',
        name: 'Golpe Devastador',
        costPE: 2,
        attribute: 'FOR',
        damageDice: '1d10',
        description: 'Ataque poderoso que causa +1d6 de dano extra e pode derrubar o alvo.',
      },
      {
        id: 'ab-postura-defensiva',
        name: 'Muralha de Aço',
        costPE: 2,
        attribute: 'CON',
        description: 'Ganha +3 em Reflexos e Fortitude até o próximo turno ou intercepta golpe em aliado.',
      },
      {
        id: 'ab-grito-guerra',
        name: 'Grito de Guerra',
        costPE: 3,
        attribute: 'CAR',
        description: 'Inimigos próximos testam Vontade ou ficam Abalados/Amedrontados por 1d4 rodadas.',
      },
    ],
    startingInventory: [
      {
        id: 'it-espada',
        name: 'Espada Longa',
        type: 'weapon',
        quantity: 1,
        equipped: true,
        damageDice: '1d8+1',
        critRange: 19,
        critMultiplier: 2,
        damageType: 'C',
        range: '1,5m',
        description: 'Lâmina equilibrada de aço temperado (19-20/x2).',
      },
      {
        id: 'it-cota',
        name: 'Armadura de Anéis',
        type: 'armor',
        quantity: 1,
        equipped: true,
        defenseBonus: 4,
        description: 'Anéis metálicos sobre couro macio (+4 Reflexos).',
      },
      {
        id: 'it-pocao-1',
        name: 'Poção de Cura Menor',
        type: 'consumable',
        quantity: 1,
        description: 'Recupera 25% a 50% dos PV ou 1d8+2 pontos de vida.',
      },
    ],
  },
  {
    id: 'infiltrator',
    name: 'Ladino Infiltrador',
    tagline: 'Ágil, furtivo e letal nos pontos fracos do inimigo.',
    baseHp: 12,
    basePe: 8,
    armorBonus: 3,
    // 10 + 18 + 12 + 14 + 14 + 16 = 84
    suggestedScores: { FOR: 10, DES: 18, CON: 12, INT: 14, SAB: 14, CAR: 16 },
    suggestedAttributes: { FOR: 0, DES: 4, CON: 1, INT: 2, SAB: 2, CAR: 3 },
    defaultSkills: ['furtividade', 'acrobacia', 'mecanismos', 'percepcao'],
    color: '#34a87a',
    abilities: [
      {
        id: 'ab-ataque-furtivo',
        name: 'Audácia em Combate',
        costPE: 2,
        attribute: 'DES',
        damageDice: '1d8',
        description: 'Contra alvo surpreendido, caído ou flanqueado, causa +1d6 de dano extra.',
      },
      {
        id: 'ab-passos-sombra',
        name: 'Passo Fantasma',
        costPE: 2,
        attribute: 'DES',
        description: 'Move-se silenciosamente sem provocar ataques de oportunidade.',
      },
      {
        id: 'ab-olho-clinico',
        name: 'Olho Clínico',
        costPE: 1,
        attribute: 'INT',
        description: 'Identifica armadilhas, fechaduras ou pontos fracos de um inimigo.',
      },
    ],
    startingInventory: [
      {
        id: 'it-adagas',
        name: 'Adagas Gêmeas',
        type: 'weapon',
        quantity: 2,
        equipped: true,
        damageDice: '1d4',
        critRange: 19,
        critMultiplier: 2,
        damageType: 'P',
        range: '1,5m / 9m',
        description: 'Leves e arremessáveis (19-20/x2).',
      },
      {
        id: 'it-couro',
        name: 'Couro Trabalhado',
        type: 'armor',
        quantity: 1,
        equipped: true,
        defenseBonus: 3,
        description: 'Silenciosa e flexível (+3 Reflexos).',
      },
      {
        id: 'it-gazua',
        name: 'Ferramentas de Segurança',
        type: 'misc',
        quantity: 1,
        description: 'Necessárias para Mecanismos: abrir fechaduras e armadilhas.',
      },
    ],
  },
  {
    id: 'mystic',
    name: 'Arcanista Místico',
    tagline: 'Manipulador de energias arcanas, segredos e poder elemental.',
    baseHp: 10,
    basePe: 12,
    armorBonus: 1,
    // 8 + 14 + 12 + 18 + 16 + 16 = 84
    suggestedScores: { FOR: 8, DES: 14, CON: 12, INT: 18, SAB: 16, CAR: 16 },
    suggestedAttributes: { FOR: -1, DES: 2, CON: 1, INT: 4, SAB: 3, CAR: 3 },
    defaultSkills: ['concentracao', 'conhecimento', 'investigacao', 'percepcao'],
    color: '#6d7df2',
    abilities: [
      {
        id: 'ab-raio-arcano',
        name: 'Mísseis Mágicos',
        costPE: 2,
        attribute: 'INT',
        damageDice: '1d6+1',
        description: 'Projétil de energia pura que ignora a Defesa de Reflexos do alvo.',
      },
      {
        id: 'ab-escudo-etereo',
        name: 'Escudo Mágico',
        costPE: 2,
        attribute: 'SAB',
        description: 'Disco arcano que concede +4 na Defesa de Reflexos por 1d6 rodadas.',
      },
      {
        id: 'ab-leitura-aura',
        name: 'Premonição & Telepatia',
        costPE: 1,
        attribute: 'SAB',
        description: 'Usa Concentração para sentir perigos imediatos ou auras mágicas.',
      },
    ],
    startingInventory: [
      {
        id: 'it-cajado',
        name: 'Cajado Foco',
        type: 'weapon',
        quantity: 1,
        equipped: true,
        damageDice: '1d6',
        critRange: 20,
        critMultiplier: 2,
        damageType: 'E',
        range: '1,5m',
        description: 'Canaliza energia arcana (20/x2).',
      },
      {
        id: 'it-manto',
        name: 'Manto Rúnico',
        type: 'armor',
        quantity: 1,
        equipped: true,
        defenseBonus: 1,
        description: 'Tecido leve com runas protetoras (+1 Reflexos).',
      },
      {
        id: 'it-grimorio',
        name: 'Grimório de Talentos',
        type: 'misc',
        quantity: 1,
        description: 'Anotações de magias e fórmulas místicas.',
      },
    ],
  },
  {
    id: 'guardian',
    name: 'Guardião & Médico',
    tagline: 'Elo espiritual do grupo: estanca sangramentos, cura e guia aliados.',
    baseHp: 13,
    basePe: 10,
    armorBonus: 3,
    // 13 + 12 + 15 + 12 + 17 + 15 = 84
    suggestedScores: { FOR: 13, DES: 12, CON: 15, INT: 12, SAB: 17, CAR: 15 },
    suggestedAttributes: { FOR: 1, DES: 1, CON: 2, INT: 1, SAB: 3, CAR: 2 },
    defaultSkills: ['tratar_ferimentos', 'persuasao', 'percepcao', 'concentracao'],
    color: '#d4a853',
    abilities: [
      {
        id: 'ab-toque-restaurador',
        name: 'Curar Ferimentos Leves',
        costPE: 2,
        attribute: 'SAB',
        description: 'Restaura 25% dos PV do alvo (ou 1d8 + SAB) e estabiliza aliados sangrando.',
      },
      {
        id: 'ab-bencao-guia',
        name: 'Áurea de Defesa',
        costPE: 2,
        attribute: 'CAR',
        description: 'Concede +5 em todas as Defesas (Fortitude, Reflexos, Vontade) por 1d6 rodadas.',
      },
      {
        id: 'ab-chama-verdade',
        name: 'Chama da Verdade',
        costPE: 2,
        attribute: 'SAB',
        damageDice: '1d8',
        description: 'Energia radiante que fere inimigos e ilumina áreas sombrias.',
      },
    ],
    startingInventory: [
      {
        id: 'it-maca',
        name: 'Maça Cerimonial',
        type: 'weapon',
        quantity: 1,
        equipped: true,
        damageDice: '1d8',
        critRange: 20,
        critMultiplier: 2,
        damageType: 'E',
        range: '1,5m',
        description: 'Arma robusta de esmagamento (20/x2).',
      },
      {
        id: 'it-brigandina',
        name: 'Couro Trabalhado Reforçado',
        type: 'armor',
        quantity: 1,
        equipped: true,
        defenseBonus: 3,
        description: 'Couro resistente (+3 Reflexos).',
      },
      {
        id: 'it-kit-socorro',
        name: 'Kit de Primeiros Socorros',
        type: 'misc',
        quantity: 1,
        description: 'Concede +2 em Tratar Ferimentos para estancar sangramento (CD 15).',
      },
    ],
  },
];

/** Habilidades que cada arquétipo aprende ao subir de nível, na ordem em que são oferecidas. */
export const LEVEL_ABILITIES: Record<string, Ability[]> = {
  'Guerreiro de Vanguarda': [
    { id: 'ab-investida-pesada', name: 'Investida Pesada', costPE: 2, attribute: 'FOR', damageDice: '1d10+1', description: 'Avança e acerta o alvo com o peso do corpo inteiro.' },
    { id: 'ab-escudo-do-grupo', name: 'Escudo do Grupo', costPE: 2, attribute: 'CON', description: 'Protege um aliado próximo: +3 em Reflexos por 1d4 rodadas.' },
    { id: 'ab-passo-firme', name: 'Passo Firme', costPE: 1, attribute: 'DES', description: 'Anda de novo no mesmo turno, sem gastar a ação.' },
    { id: 'ab-golpe-giratorio', name: 'Golpe Giratório', costPE: 3, attribute: 'FOR', damageDice: '2d8', description: 'Um arco largo, com toda a força, que causa dano alto.' },
    { id: 'ab-vontade-de-ferro', name: 'Vontade de Ferro', costPE: 1, attribute: 'CON', description: '+5 em Vontade e +2 em Fortitude por 1d6 rodadas, sem gastar a ação.' },
    { id: 'ab-olhar-de-ferro', name: 'Olhar de Ferro', costPE: 2, attribute: 'CAR', description: 'Inimigos a poucos passos ficam Abalados por 2 rodadas.' },
  ],
  'Ladino Infiltrador': [
    { id: 'ab-finta', name: 'Finta', costPE: 1, attribute: 'DES', description: 'Engana um inimigo ao lado: a defesa dele cai 4, sem gastar a ação.' },
    { id: 'ab-lamina-certeira', name: 'Lâmina Certeira', costPE: 2, attribute: 'DES', damageDice: '1d10+1', description: 'Um golpe só, no ponto exato.' },
    { id: 'ab-cortina-de-fumaca', name: 'Cortina de Fumaça', costPE: 2, attribute: 'INT', description: 'Esconde você ou um aliado: +3 em Reflexos por 1d4 rodadas.' },
    { id: 'ab-esquiva-felina', name: 'Esquiva Felina', costPE: 1, attribute: 'DES', description: '+4 em Reflexos até a próxima vez, sem gastar a ação.' },
    { id: 'ab-chuva-de-laminas', name: 'Chuva de Lâminas', costPE: 3, attribute: 'DES', damageDice: '2d8', description: 'Vários golpes no mesmo alvo antes que ele reaja.' },
    { id: 'ab-ameaca-sussurrada', name: 'Ameaça Sussurrada', costPE: 2, attribute: 'CAR', description: 'Inimigos a poucos passos ficam Abalados por 1d4 rodadas.' },
  ],
  'Arcanista Místico': [
    { id: 'ab-raio-congelante', name: 'Raio Congelante', costPE: 2, attribute: 'INT', damageDice: '1d10+1', description: 'Um feixe de frio que fere a distância.' },
    { id: 'ab-passo-dimensional', name: 'Passo Dimensional', costPE: 1, attribute: 'INT', description: 'Some e reaparece: anda de novo no mesmo turno, sem gastar a ação.' },
    { id: 'ab-marca-arcana', name: 'Marca Arcana', costPE: 1, attribute: 'INT', description: 'Marca um alvo a distância: a defesa dele cai 3, sem gastar a ação.' },
    { id: 'ab-veu-de-nevoa', name: 'Véu de Névoa', costPE: 2, attribute: 'SAB', description: 'Envolve você ou um aliado: +4 em Reflexos por 1d4 rodadas.' },
    { id: 'ab-bola-de-fogo', name: 'Bola de Fogo', costPE: 4, attribute: 'INT', damageDice: '3d6', description: 'Uma explosão de chamas no alvo. Cara e devastadora.' },
    { id: 'ab-voz-do-abismo', name: 'Voz do Abismo', costPE: 3, attribute: 'CAR', description: 'Inimigos próximos ficam Abalados por 1d4 rodadas.' },
  ],
  'Guardião & Médico': [
    { id: 'ab-cura-a-distancia', name: 'Cura à Distância', costPE: 3, attribute: 'SAB', description: 'Cura um aliado sem precisar chegar ao lado dele.' },
    { id: 'ab-lanca-de-luz', name: 'Lança de Luz', costPE: 2, attribute: 'SAB', damageDice: '1d10+1', description: 'Um raio de luz que fere a distância.' },
    { id: 'ab-palavra-de-coragem', name: 'Palavra de Coragem', costPE: 1, attribute: 'CAR', description: 'Você ou um aliado: +5 em Vontade e +2 em Fortitude por 1d6 rodadas, sem gastar a ação.' },
    { id: 'ab-julgamento-severo', name: 'Julgamento Severo', costPE: 3, attribute: 'CAR', description: 'Inimigos próximos ficam Abalados por 1d4 rodadas.' },
    { id: 'ab-olhar-da-alma', name: 'Olhar da Alma', costPE: 1, attribute: 'SAB', description: 'Revela a fraqueza de um alvo: a defesa dele cai 3, sem gastar a ação.' },
    { id: 'ab-ira-sagrada', name: 'Ira Sagrada', costPE: 4, attribute: 'SAB', damageDice: '3d6', description: 'Uma coluna de luz sobre o alvo.' },
  ],
};

/** Até três opções, do próprio arquétipo primeiro. Quem já aprendeu todas passa a escolher das outras. */
export function abilityOffers(c: { archetype: string; abilities: Ability[] }): Ability[] {
  const known = new Set(c.abilities.map((a) => a.name));
  const own = LEVEL_ABILITIES[c.archetype] ?? [];
  const others = Object.values(LEVEL_ABILITIES).flat().filter((a) => !own.includes(a));
  return [...own, ...others].filter((a) => !known.has(a.name)).slice(0, 3);
}

/** Estatísticas oficiais (mundo/regras/07) para que um item comprado ou encontrado funcione em combate. */
export interface EquipmentStats {
  type: 'weapon' | 'armor';
  damageDice?: string;
  critRange?: number;
  critMultiplier?: number;
  defenseBonus?: number;
  range?: string;
}

const weapon = (damageDice: string, critRange = 20, critMultiplier = 2, range = '1,5m'): EquipmentStats => ({
  type: 'weapon',
  damageDice,
  critRange,
  critMultiplier,
  range,
});
const armor = (defenseBonus: number): EquipmentStats => ({
  type: 'armor',
  defenseBonus,
});

export const EQUIPMENT_CATALOG: Record<string, EquipmentStats> = {
  'Couro Trabalhado': armor(3),
  'Armadura de Anéis': armor(4),
  'Armadura de Aço': armor(5),
  'Armadura de Talas': armor(6),
  'Armadura de Batalha': armor(8),
  'Adaga': weapon('1d4', 19, 2, '1,5m / 9m'),
  'Foice': weapon('2d4', 20, 4, '3m'),
  'Arco e Flechas de Guerra': weapon('1d8', 20, 3, '50m'),
  'Espada Gládios': weapon('1d6', 19, 3),
  'Espada Longa': weapon('1d8+1', 19, 2),
  'Espada Katana': weapon('1d10', 19, 2),
  'Espada Bastarda': weapon('1d10', 19, 2),
  'Espada Árabe': weapon('2d4', 18, 2),
  'Garras': weapon('2d4', 20, 3),
  'Lança': weapon('1d10', 20, 3, '3m / 9m'),
  'Cajado': weapon('1d6', 20, 2),
  'Maça': weapon('1d8', 20, 2),
  'Chicote': weapon('1d6', 20, 3, '4,5m'),
  'Sabre': weapon('1d8', 20, 3),
  'Machado': weapon('1d10', 20, 3),
  'Martelo': weapon('1d10', 20, 2),
  'Montante de Aço': weapon('2d8', 19, 2, '3m'),
};

/** Estilos de ilustração prontos. `campaign.visualStyle` aceita um destes ids ou uma descrição livre. */
export const VISUAL_STYLES: ReadonlyArray<{ id: string; label: string; prompt: string }> = [
  { id: 'fantasia', label: 'Fantasia pintada', prompt: 'fantasy digital painting, rich colors, cinematic lighting' },
  { id: 'dark-fantasy', label: 'Fantasia sombria', prompt: 'dark fantasy oil painting, moody dramatic lighting' },
  { id: 'scifi', label: 'Ficção científica', prompt: 'science fiction concept art, futuristic technology, cinematic lighting' },
  { id: 'cyberpunk', label: 'Cyberpunk', prompt: 'cyberpunk digital painting, neon lights, rainy futuristic city mood' },
  { id: 'realista', label: 'Realista', prompt: 'realistic cinematic film still, natural lighting, period-accurate details' },
  { id: 'anime', label: 'Anime', prompt: 'anime illustration, clean line art, expressive characters, vivid colors' },
  { id: 'quadrinhos', label: 'Quadrinhos', prompt: 'comic book illustration, bold ink lines, dynamic composition' },
  { id: 'aquarela', label: 'Aquarela', prompt: 'storybook watercolor illustration, soft light, delicate brushwork' },
];
