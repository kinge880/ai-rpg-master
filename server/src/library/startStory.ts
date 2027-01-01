import crypto from 'node:crypto';
import type { CampaignSummaryInfo, PlayMode, StoryTemplate } from '@rpg/shared';
import { STORY_GENRES } from '@rpg/shared';
import type { GameDatabase } from '../db/database.js';
import type { StoryStore } from './storyStore.js';

const STORY_MODE_RULE =
  'MODO HISTÓRIA: esta mesa joga sem dados. Não peça testes, não inicie combate por turnos e resolva riscos pelas escolhas e consequências narrativas. Continue registrando na ficha itens, dinheiro e ferimentos.';

/** Cria uma mesa pronta para jogar a partir de uma história da biblioteca. */
export function startStory(
  db: GameDatabase,
  store: StoryStore,
  story: StoryTemplate,
  mode: PlayMode
): CampaignSummaryInfo {
  const genre = STORY_GENRES.find((g) => g.id === story.genre)?.label ?? 'Fantasia';
  const campaign = db.createCampaign({
    title: story.title,
    theme: `${genre}, ${story.tone.toLowerCase()}`,
    publicBriefing: story.premise,
    contentLimits: story.contentLimits,
  });

  db.updateCampaignMeta(campaign.id, {
    phase: 'char_creation',
    currentScene: story.openingScene,
    atmosphere: story.tone,
    objectives: story.objectives,
    suggestedActions: story.suggestedActions,
    sceneImagePrompt: story.imagePrompt || undefined,
    sceneImageUrl: story.coverImageUrl,
  });

  const bible = [
    mode === 'story' ? STORY_MODE_RULE : '',
    story.contentLimits ? `LIMITES DE CONTEÚDO DA MESA (respeite sempre): ${story.contentLimits}` : '',
    story.worldBible,
  ]
    .filter(Boolean)
    .join('\n\n');
  db.updateCampaignSecrets(campaign.id, { worldBible: bible });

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
    mode,
    coverScene: story.coverScene,
    coverImageUrl: story.coverImageUrl,
  });
  return db.getCampaignById(campaign.id)!;
}
