import crypto from 'node:crypto';
import type { CampaignSummaryInfo, PlayMode, StoryTemplate } from '@rpg/shared';
import { STORY_GENRES } from '@rpg/shared';
import type { GameDatabase } from '../db/database.js';
import { seedQuests } from '../play/quests.js';
import type { StoryStore } from './storyStore.js';

/** Cria uma mesa pronta para jogar a partir de uma história da biblioteca. */
export function startStory(
  db: GameDatabase,
  store: StoryStore,
  story: StoryTemplate,
  mode: PlayMode,
  /** Jogo solo não espera o grupo: a história começa assim que a ficha fica pronta. */
  solo = false
): CampaignSummaryInfo {
  const genre = STORY_GENRES.find((g) => g.id === story.genre)?.label ?? 'Fantasia';
  const campaign = db.createCampaign({
    title: story.title,
    theme: `${genre}, ${story.tone.toLowerCase()}`,
    publicBriefing: story.premise,
    contentLimits: story.contentLimits,
  });

  db.updateCampaignMeta(campaign.id, {
    playMode: mode,
    visualStyle: story.visualStyle,
    phase: solo ? 'active' : 'char_creation',
    currentScene: story.openingScene,
    atmosphere: story.tone,
    suggestedActions: story.suggestedActions,
    sceneImagePrompt: story.imagePrompt || undefined,
    sceneImageUrl: story.coverImageUrl,
  });

  seedQuests(db, campaign.id, story.objectives);
  db.updateCampaignSecrets(campaign.id, { worldBible: story.worldBible });

  if (story.mapNodes.length > 0) {
    const map = db.getWorldMap(campaign.id);
    db.saveWorldMap(campaign.id, {
      ...map,
      nodes: story.mapNodes,
      routes: story.mapNodes.slice(1).map((n) => ({ from: story.mapNodes[0].id, to: n.id })),
      partyNodeId: story.mapNodes[0].id,
    });
  }

  for (const npc of story.characters) {
    db.saveNPC({
      id: crypto.randomUUID(),
      campaignId: campaign.id,
      name: npc.name,
      role: npc.role,
      publicSummary: npc.summary,
      knows: npc.knows ?? [],
      wants: npc.wants ?? [],
      hiddenAgenda: npc.hiddenAgenda ?? '',
      relationship: 0,
      attitude: npc.attitude ?? 'indiferente',
      status: 'alive',
    });
  }

  if (story.openingNarration) {
    db.addEvent({
      campaignId: campaign.id,
      type: 'narration',
      visibility: 'public',
      actorName: 'Mestre',
      content: story.openingNarration,
    });
  }

  store.link(campaign.id, {
    storyId: story.id,
    coverScene: story.coverScene,
    coverImageUrl: story.coverImageUrl,
  });
  return db.getCampaignById(campaign.id)!;
}
