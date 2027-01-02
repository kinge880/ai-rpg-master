import type { GalleryScene } from '@rpg/shared';
import type { GameDatabase } from '../db/database.js';
import { MAX_EVENTS } from './book.js';

/** As imagens que a mesa já viu, cada uma com a cena dela. Como o livro, só leva o que foi público. */
export function campaignGallery(db: GameDatabase, campaignId: string): GalleryScene[] {
  const images = new Map<string, string>();
  const titles = new Map<string, string>();
  for (const m of db.listBookMarks(campaignId)) {
    if (m.image) images.set(m.eventId, m.image);
    if (m.title) titles.set(m.eventId, m.title);
  }
  const scenes: GalleryScene[] = [];
  let heroes = new Set<string>();
  // O título marca o evento que fecha um capítulo: ele vale para a cena seguinte.
  let chapter = titles.get('');
  for (const e of db.listEvents(campaignId, MAX_EVENTS)) {
    if (e.visibility === 'public') {
      if (e.type === 'player_action' && e.actorName) heroes.add(e.actorName);
      if (e.type === 'narration' && e.content.trim()) {
        const image = images.get(e.id);
        // A mesma imagem em cenas seguidas é uma só: fica a cena para a qual ela foi pintada.
        if (image && image !== scenes.at(-1)?.image) scenes.push({ id: e.id, image, text: e.content, heroes: [...heroes], createdAt: e.createdAt, ...(chapter ? { chapter } : {}) });
        heroes = new Set();
      }
    }
    chapter = titles.get(e.id) ?? chapter;
  }
  return scenes;
}
