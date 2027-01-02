import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ARCHETYPES,
  COVER_SCENES,
  STORY_GENRES,
  STORY_LENGTHS,
  defaultRoles,
  readRoles,
  type CampaignStoryLink,
  type MapNode,
  type MapNodeType,
  type NPCAttitude,
  type PublicStory,
  type StoryRoles,
  type StoryTemplate,
} from '@rpg/shared';
import { STORY_CATALOG } from './catalog.js';

interface LibraryFile {
  stories: StoryTemplate[];
  links: Record<string, CampaignStoryLink>;
}

const MAP_TYPES: MapNodeType[] = ['city', 'village', 'dungeon', 'forest', 'mountain', 'ruins', 'camp', 'landmark'];
const ATTITUDES: NPCAttitude[] = ['hostil', 'inamavel', 'indiferente', 'amigavel', 'prestativo'];

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const texts = (v: unknown, count: number, max: number): string[] =>
  list(v)
    .map((item) => text(item, max))
    .filter(Boolean)
    .slice(0, count);
const coord = (v: unknown, fallback: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.max(60, Math.min(max - 60, v))) : fallback;

/** Aceita dados do editor ou da IA e devolve uma história completa e com tamanhos limitados. */
export function normalizeStory(
  raw: unknown,
  identity: { id: string; source: StoryTemplate['source'] }
): StoryTemplate {
  const r = record(raw);
  const title = text(r.title, 90);
  if (!title) throw new Error('Dê um título à história.');
  const premise = text(r.premise, 1200);
  if (!premise) throw new Error('Escreva a premissa: é o que os jogadores leem antes de começar.');

  const ids = new Set<string>();
  const mapNodes: MapNode[] = list(r.mapNodes)
    .slice(0, 12)
    .map((item, i) => {
      const n = record(item);
      const asked = text(n.id, 40);
      const id = asked && !ids.has(asked) ? asked : `local-${i + 1}`;
      ids.add(id);
      return {
        id,
        name: text(n.name, 60),
        type: MAP_TYPES.includes(n.type as MapNodeType) ? (n.type as MapNodeType) : 'landmark',
        x: coord(n.x, 220 + (i % 4) * 190, 1000),
        y: coord(n.y, 200 + Math.floor(i / 4) * 170, 700),
        discovered: i === 0 || n.discovered === true,
        description: text(n.description, 300),
      };
    })
    .filter((n) => n.name);

  return {
    id: identity.id,
    source: identity.source,
    title,
    premise,
    tagline: text(r.tagline, 160),
    genre: STORY_GENRES.find((g) => g.id === r.genre)?.id ?? 'fantasia',
    tone: text(r.tone, 80) || 'Envolvente',
    tags: texts(r.tags, 5, 24),
    length: STORY_LENGTHS.find((l) => l.id === r.length)?.id ?? 'media',
    coverScene: COVER_SCENES.find((c) => c === r.coverScene) ?? 'castelo',
    coverImageUrl: /^(\/media\/|https:\/\/)/.test(text(r.coverImageUrl, 2000)) ? text(r.coverImageUrl, 2000) : undefined,
    visualStyle: text(r.visualStyle, 200) || undefined,
    contentLimits: text(r.contentLimits, 400),
    openingScene: text(r.openingScene, 100) || 'Capítulo I',
    openingNarration: text(r.openingNarration, 3000),
    imagePrompt: text(r.imagePrompt, 600),
    objectives: texts(r.objectives, 5, 160),
    suggestedActions: texts(r.suggestedActions, 3, 140),
    characters: list(r.characters)
      .slice(0, 8)
      .map((item) => {
        const c = record(item);
        return {
          name: text(c.name, 60),
          role: text(c.role, 80),
          summary: text(c.summary, 300),
          line: text(c.line, 240) || undefined,
          attitude: ATTITUDES.find((a) => a === c.attitude),
          knows: texts(c.knows, 5, 240),
          wants: texts(c.wants, 5, 240),
          hiddenAgenda: text(c.hiddenAgenda, 400),
        };
      })
      .filter((c) => c.name),
    heroes: list(r.heroes)
      .slice(0, 4)
      .map((item) => {
        const h = record(item);
        return {
          name: text(h.name, 60),
          race: text(h.race, 40) || 'Humano',
          archetypeId: ARCHETYPES.find((a) => a.id === h.archetypeId)?.id ?? ARCHETYPES[0].id,
          hook: text(h.hook, 160),
          appearance: text(h.appearance, 300),
          backstory: text(h.backstory, 500),
        };
      })
      .filter((h) => h.name),
    roles: readRoles(r.roles),
    questions: list(r.questions)
      .slice(0, 4)
      .map((item, i) => {
        const q = typeof item === 'string' ? { prompt: item } : record(item);
        return {
          id: `p${i + 1}`,
          prompt: text(q.prompt, 200),
          placeholder: text((q as Record<string, unknown>).placeholder, 120) || undefined,
        };
      })
      .filter((q) => q.prompt),
    mapNodes,
    worldBible: text(r.worldBible, 6000),
    updatedAt: new Date().toISOString(),
  };
}

export function toPublicStory(story: StoryTemplate): PublicStory {
  const { worldBible: _bible, mapNodes: _map, imagePrompt: _prompt, characters, ...rest } = story;
  return {
    ...rest,
    roles: story.roles ?? defaultRoles(story.genre),
    characters: characters.map(({ name, role, summary, line, attitude }) => ({ name, role, summary, line, attitude })),
  };
}

const sameWorld = (a: StoryTemplate, b: StoryTemplate): boolean => a.genre === b.genre && a.tone === b.tone && a.premise === b.premise;

/**
 * Histórias criadas pelo anfitrião e o vínculo mesa → história.
 * Fica num JSON ao lado do banco: apagar uma mesa não apaga a história, e vice-versa.
 */
export class StoryStore {
  private data: LibraryFile = { stories: [], links: {} };

  constructor(private readonly filePath?: string) {
    if (!filePath || !fs.existsSync(filePath)) return;
    // Um arquivo corrompido deve parar aqui: seguir em frente sobrescreveria as histórias do usuário.
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<LibraryFile>;
    this.data = { stories: parsed.stories ?? [], links: parsed.links ?? {} };
  }

  private commit(next: LibraryFile): void {
    if (this.filePath) {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
      fs.renameSync(tmp, this.filePath);
    }
    this.data = next;
  }

  list(): StoryTemplate[] {
    return [...this.data.stories, ...STORY_CATALOG];
  }

  get(id: string): StoryTemplate | undefined {
    return this.list().find((s) => s.id === id);
  }

  create(raw: unknown): StoryTemplate {
    const story = normalizeStory(raw, { id: crypto.randomUUID(), source: 'criada' });
    this.commit({ ...this.data, stories: [story, ...this.data.stories] });
    return story;
  }

  update(id: string, raw: unknown): StoryTemplate | undefined {
    const old = this.data.stories.find((s) => s.id === id);
    if (!old) return undefined;
    const edited = normalizeStory(raw, { id, source: 'criada' });
    // As classes foram nomeadas para a história como ela era: outro mundo pede outros nomes.
    const story = { ...edited, roles: sameWorld(old, edited) ? (edited.roles ?? old.roles) : undefined };
    this.commit({ ...this.data, stories: this.data.stories.map((s) => (s.id === id ? story : s)) });
    return story;
  }

  /** Guarda as classes nomeadas pela IA, se a história ainda é a mesma para a qual foram pedidas. */
  saveRoles(asked: StoryTemplate, roles: StoryRoles): void {
    const stories = this.data.stories.map((s) => (s.id === asked.id && sameWorld(s, asked) ? { ...s, roles } : s));
    this.commit({ ...this.data, stories });
  }

  remove(id: string): boolean {
    const stories = this.data.stories.filter((s) => s.id !== id);
    if (stories.length === this.data.stories.length) return false;
    this.commit({ ...this.data, stories });
    return true;
  }

  link(campaignId: string, link: CampaignStoryLink): void {
    this.commit({ ...this.data, links: { ...this.data.links, [campaignId]: link } });
  }

  getLink(campaignId: string): CampaignStoryLink | undefined {
    return this.data.links[campaignId];
  }

  listLinks(): Record<string, CampaignStoryLink> {
    return this.data.links;
  }
}
