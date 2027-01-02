import type { CampaignPhase, MapNode, NPCAttitude, PlayMode, StoryRoles } from './types.js';

export const STORY_GENRES = [
  { id: 'fantasia', label: 'Fantasia' },
  { id: 'misterio', label: 'Mistério' },
  { id: 'terror', label: 'Terror' },
  { id: 'ficcao', label: 'Ficção científica' },
  { id: 'aventura', label: 'Aventura' },
  { id: 'romance', label: 'Romance e intriga' },
  { id: 'folclore', label: 'Folclore brasileiro' },
] as const;
export type StoryGenre = (typeof STORY_GENRES)[number]['id'];

export const COVER_SCENES = [
  'farol',
  'castelo',
  'estacao',
  'sertao',
  'cidade',
  'baile',
  'mata',
  'trem',
  'masmorra',
  'mar',
  'neve',
  'deserto',
  'escola',
  'loja',
] as const;
export type CoverScene = (typeof COVER_SCENES)[number];

export const STORY_LENGTHS = [
  { id: 'curta', label: 'Uma sessão' },
  { id: 'media', label: 'Algumas sessões' },
  { id: 'longa', label: 'Campanha longa' },
] as const;
export type StoryLength = (typeof STORY_LENGTHS)[number]['id'];

export interface StoryNpc {
  name: string;
  role: string;
  /** O que qualquer pessoa vê ao encontrar o personagem. */
  summary: string;
  /** Primeira fala, usada na página da história. */
  line?: string;
  attitude?: NPCAttitude;
  /** Somente o Mestre e quem edita a história. */
  knows?: string[];
  wants?: string[];
  hiddenAgenda?: string;
}

export interface StoryHero {
  name: string;
  race: string;
  archetypeId: string;
  hook: string;
  appearance: string;
  backstory: string;
}

export interface StoryQuestion {
  id: string;
  prompt: string;
  placeholder?: string;
}

export interface StoryTemplate {
  id: string;
  source: 'catalogo' | 'criada';
  title: string;
  tagline: string;
  genre: StoryGenre;
  tone: string;
  tags: string[];
  length: StoryLength;
  coverScene: CoverScene;
  coverImageUrl?: string;
  /** Id de VISUAL_STYLES ou descrição livre; vazio deduz do tema. */
  visualStyle?: string;
  premise: string;
  contentLimits: string;
  openingScene: string;
  openingNarration: string;
  imagePrompt: string;
  objectives: string[];
  suggestedActions: string[];
  characters: StoryNpc[];
  heroes: StoryHero[];
  /** Nomes das classes nesta história. */
  roles?: StoryRoles;
  questions: StoryQuestion[];
  mapNodes: MapNode[];
  /** Somente o Mestre e quem edita a história. */
  worldBible: string;
  updatedAt: string;
}

export type PublicStoryNpc = Omit<StoryNpc, 'knows' | 'wants' | 'hiddenAgenda'>;

/** O que qualquer jogador pode ver: nenhum segredo do Mestre. */
export interface PublicStory
  extends Omit<StoryTemplate, 'worldBible' | 'characters' | 'mapNodes' | 'imagePrompt'> {
  characters: PublicStoryNpc[];
}

export interface RoomStoryInfo {
  campaignId: string;
  roomCode: string;
  title: string;
  theme: string;
  phase: CampaignPhase;
  premise: string;
  mode: PlayMode;
  story?: PublicStory;
}

export interface CampaignStoryLink {
  storyId: string;
  coverScene: CoverScene;
  coverImageUrl?: string;
}

/** Uma imagem da aventura e a cena para a qual foi pintada. */
export interface GalleryScene {
  id: string;
  image: string;
  text: string;
  /** Quem agiu para a cena acontecer. */
  heroes: string[];
  chapter?: string;
  createdAt: string;
}
