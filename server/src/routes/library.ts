import type { FastifyInstance } from 'fastify';
import type { PlayMode, RoomStoryInfo } from '@rpg/shared';
import type { AIOrchestrator } from '../ai/orchestrator.js';
import type { GameDatabase } from '../db/database.js';
import type { ImageGenerator } from '../media/imageGenerator.js';
import type { RoomManager } from '../rooms/roomManager.js';
import { startStory } from '../library/startStory.js';
import { draftStory, type DraftRequest } from '../library/storyDraft.js';
import { toPublicStory, type StoryStore } from '../library/storyStore.js';

const NOT_FOUND = { error: 'História não encontrada.' };
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Rotas em /api/library são públicas e nunca devolvem segredos do Mestre.
 * Rotas em /api/admin passam pela checagem de anfitrião registrada em routes/api.ts.
 */
export function registerLibraryRoutes(
  fastify: FastifyInstance,
  deps: {
    db: GameDatabase;
    store: StoryStore;
    rooms: RoomManager;
    ai?: AIOrchestrator;
    imageGen?: ImageGenerator;
  }
): void {
  const { db, store, rooms, ai, imageGen } = deps;

  fastify.get('/api/library', async () => store.list().map(toPublicStory));

  fastify.get('/api/library/:id', async (req, reply) => {
    const story = store.get((req.params as { id: string }).id);
    return story ? toPublicStory(story) : reply.code(404).send(NOT_FOUND);
  });

  fastify.get('/api/rooms/:code/story', async (req, reply) => {
    const campaign = db.getCampaignByRoomCode((req.params as { code: string }).code);
    if (!campaign) return reply.code(404).send({ error: 'Sala não encontrada' });
    const link = store.getLink(campaign.id);
    const story = link && store.get(link.storyId);
    const info: RoomStoryInfo = {
      campaignId: campaign.id,
      roomCode: campaign.roomCode,
      title: campaign.title,
      theme: campaign.theme,
      phase: campaign.phase,
      premise: campaign.publicBriefing ?? '',
      mode: campaign.playMode ?? 'rpg',
      story: story ? toPublicStory(story) : undefined,
    };
    return info;
  });

  fastify.get('/api/admin/library/links', async () => store.listLinks());

  fastify.post('/api/admin/library/draft', async (req, reply) => {
    try {
      return await draftStory(db, ai, (req.body || {}) as DraftRequest);
    } catch (err) {
      return reply.code(502).send({ error: message(err) });
    }
  });

  fastify.get('/api/admin/library/:id', async (req, reply) => {
    const story = store.get((req.params as { id: string }).id);
    return story ?? reply.code(404).send(NOT_FOUND);
  });

  fastify.post('/api/admin/library', async (req, reply) => {
    try {
      return reply.code(201).send(store.create(req.body));
    } catch (err) {
      return reply.code(400).send({ error: message(err) });
    }
  });

  fastify.put('/api/admin/library/:id', async (req, reply) => {
    try {
      const story = store.update((req.params as { id: string }).id, req.body);
      return story ?? reply.code(404).send({ error: 'Só histórias criadas por você podem ser editadas.' });
    } catch (err) {
      return reply.code(400).send({ error: message(err) });
    }
  });

  fastify.delete('/api/admin/library/:id', async (req, reply) => {
    const removed = store.remove((req.params as { id: string }).id);
    return removed ? { ok: true } : reply.code(404).send({ error: 'Só histórias criadas por você podem ser excluídas.' });
  });

  fastify.post('/api/admin/library/cover', async (req, reply) => {
    const prompt = String((req.body as { prompt?: string } | undefined)?.prompt ?? '').trim();
    if (!prompt) return reply.code(400).send({ error: 'Descreva a imagem da capa.' });
    const cfg = db.getInternalAIConfig();
    if (!imageGen || cfg.imageProvider === 'off') {
      return reply.code(409).send({ error: 'A geração de imagens está desligada nas configurações.' });
    }
    const url = await imageGen.generateSceneImage(prompt, cfg);
    return url ? { url } : reply.code(502).send({ error: 'Não foi possível gerar a capa agora.' });
  });

  fastify.post('/api/admin/library/:id/start', async (req, reply) => {
    const story = store.get((req.params as { id: string }).id);
    if (!story) return reply.code(404).send(NOT_FOUND);
    const body = (req.body || {}) as { mode?: string; solo?: boolean };
    const mode: PlayMode = body.mode === 'story' ? 'story' : 'rpg';
    const campaign = startStory(db, store, story, mode, body.solo === true);

    if (!story.coverImageUrl && story.imagePrompt && imageGen) {
      const cfg = db.getInternalAIConfig();
      if (cfg.imageProvider !== 'off') {
        imageGen
          .generateSceneImage(story.imagePrompt, cfg)
          .then((url) => {
            // A mesa pode já ter avançado de cena enquanto a imagem era gerada.
            if (!url || db.getCampaignById(campaign.id)?.sceneImageUrl) return;
            db.updateCampaignMeta(campaign.id, { sceneImageUrl: url });
            rooms.broadcastStateSync(campaign.id);
          })
          .catch(() => {});
      }
    }
    return reply.code(201).send(campaign);
  });
}
