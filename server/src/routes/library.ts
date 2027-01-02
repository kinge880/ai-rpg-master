import type { FastifyInstance } from 'fastify';
import { STORY_GENRES, type PlayMode, type RoomStoryInfo, type StoryRoles, type StoryTemplate } from '@rpg/shared';
import type { AIOrchestrator } from '../ai/orchestrator.js';
import type { GameDatabase } from '../db/database.js';
import type { ImageGenerator } from '../media/imageGenerator.js';
import { illustrateScene } from '../media/sceneIllustrator.js';
import type { RoomManager } from '../rooms/roomManager.js';
import { startStory } from '../library/startStory.js';
import { coverFromDataUrl, coverToDataUrl } from '../library/coverFile.js';
import { inventRoles } from '../library/storyRoles.js';
import { readAdventure } from '../library/readAdventure.js';
import { BackupError, exportBackup, restoreBackup } from '../play/campaignBackup.js';
import { campaignGallery } from '../library/gallery.js';
import { renderBook } from '../library/book.js';
import { draftStory, MAX_SOURCE, type DraftRequest } from '../library/storyDraft.js';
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

  /** Pedidos em andamento, por história: quem começa a jogar logo depois de salvar espera o mesmo pedido. */
  const naming = new Map<string, Promise<StoryRoles | undefined>>();
  const nameRoles = (story: StoryTemplate): Promise<StoryRoles | undefined> => {
    if (story.roles || story.source === 'catalogo') return Promise.resolve(story.roles);
    const key = JSON.stringify([story.id, story.genre, story.tone, story.premise]);
    const running = naming.get(key);
    if (running) return running;
    const genre = STORY_GENRES.find((g) => g.id === story.genre)?.label ?? story.genre;
    const asked = inventRoles(db, ai, { title: story.title, theme: `${genre}, ${story.tone}`, premise: story.premise, heroes: story.heroes })
      .then((roles) => {
        if (roles) store.saveRoles(story, roles);
        return roles;
      })
      .finally(() => naming.delete(key));
    naming.set(key, asked);
    return asked;
  };
  const nameSoon = (story: StoryTemplate): StoryTemplate => {
    nameRoles(story).catch((err) => console.warn('[Classes da história]', message(err)));
    return story;
  };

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

  // O livro traz só o que todos da mesa viram, como a tela da TV: o código da sala basta.
  fastify.get('/api/rooms/:code/livro.pdf', async (req, reply) => {
    const campaign = db.getCampaignByRoomCode((req.params as { code: string }).code);
    if (!campaign) return reply.code(404).send({ error: 'Sala não encontrada' });
    const cover = store.getLink(campaign.id)?.coverImageUrl;
    const pdf = await renderBook(db, campaign.id, { mediaDir: imageGen?.getMediaDir(), coverUrl: cover });
    const name = campaign.title.normalize('NFD').replace(/[^\w ]/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'historia';
    return reply.type('application/pdf').header('Content-Disposition', `attachment; filename="${name}.pdf"`).send(pdf);
  });

  fastify.get('/api/rooms/:code/galeria', async (req, reply) => {
    const campaign = db.getCampaignByRoomCode((req.params as { code: string }).code);
    return campaign ? campaignGallery(db, campaign.id) : reply.code(404).send({ error: 'Sala não encontrada' });
  });

  // PDF chega cru: em base64 um livro de aventura ficaria um terço maior.
  fastify.addContentTypeParser('application/pdf', { parseAs: 'buffer', bodyLimit: 40 * 1024 * 1024 }, (_req, body, done) => done(null, body));
  fastify.post('/api/admin/library/import', { bodyLimit: 40 * 1024 * 1024 }, async (req, reply) => {
    let source: string;
    try {
      source = await readAdventure(req.body);
    } catch (err) {
      return reply.code(400).send({ error: message(err) });
    }
    try {
      const draft = await draftStory(db, ai, { source: source.slice(0, MAX_SOURCE) });
      return { ...draft, cut: source.length > MAX_SOURCE };
    } catch (err) {
      return reply.code(502).send({ error: message(err) });
    }
  });

  fastify.get('/api/admin/library/:id/export', async (req, reply) => {
    const story = store.get((req.params as { id: string }).id);
    if (!story) return reply.code(404).send(NOT_FOUND);
    return { ...story, coverImageUrl: undefined, coverImageData: coverToDataUrl(story.coverImageUrl, imageGen?.getMediaDir()) };
  });

  fastify.post('/api/admin/library/cover-file', { bodyLimit: 16 * 1024 * 1024 }, async (req, reply) => {
    const url = imageGen && coverFromDataUrl(String((req.body as { data?: string } | undefined)?.data ?? ''), imageGen.getMediaDir());
    return url ? { url } : reply.code(400).send({ error: 'A capa deste arquivo não é uma imagem válida.' });
  });

  fastify.get('/api/admin/campaigns/:id/backup', async (req, reply) => {
    const { id } = req.params as { id: string };
    const campaign = db.getCampaignById(id);
    if (!campaign) return reply.code(404).send({ error: 'Campanha não encontrada' });
    reply.header('Content-Disposition', `attachment; filename="rpg-backup-${campaign.roomCode}.json"`);
    return exportBackup(db, id, store.getLink(id));
  });

  fastify.post('/api/admin/campaigns/restore', { bodyLimit: 64 * 1024 * 1024 }, async (req, reply) => {
    try {
      const { campaign, storyLink } = restoreBackup(db, req.body);
      if (storyLink) store.link(campaign.id, storyLink);
      return campaign;
    } catch (err) {
      if (err instanceof BackupError) return reply.code(400).send({ error: err.message });
      throw err;
    }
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
      return reply.code(201).send(nameSoon(store.create(req.body)));
    } catch (err) {
      return reply.code(400).send({ error: message(err) });
    }
  });

  fastify.put('/api/admin/library/:id', async (req, reply) => {
    try {
      const story = store.update((req.params as { id: string }).id, req.body);
      return story ? nameSoon(story) : reply.code(404).send({ error: 'Só histórias criadas por você podem ser editadas.' });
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
    const campaign = startStory(db, store, { ...story, roles: await nameRoles(story) }, mode, body.solo === true);

    if (!story.coverImageUrl && story.imagePrompt && imageGen) {
      illustrateScene(
        db,
        imageGen,
        campaign.id,
        async () => ({ prompt: story.imagePrompt, seedKey: campaign.id }),
        () => rooms.broadcastStateSync(campaign.id)
      ).catch(() => {});
    }
    return reply.code(201).send(campaign);
  });
}
