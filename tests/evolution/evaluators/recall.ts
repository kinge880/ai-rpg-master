import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface Recall {
  size: number;
  k: number;
  /** Parte das perguntas em que a lembrança certa voltou entre as k primeiras. */
  recall: number;
  /** Parte do que voltou que era lembrança de verdade, e não acontecimento sem importância. */
  precision: number;
  missed: string[];
  /** Segredos de outro jogador que apareceram na busca. Precisa ser sempre vazio. */
  leaked: string[];
  ms: number;
}

const PLACES = ['estrada velha', 'ponte de madeira', 'moinho', 'campo de centeio', 'riacho', 'celeiro', 'mata rala', 'cerca quebrada', 'praça', 'porto', 'colina', 'adega vazia', 'capela em ruínas'];
const THINGS = ['um corvo mudo', 'um cão sem dono', 'pegadas antigas', 'um carroceiro calado', 'moedas sem valor', 'uma carta rasgada sem nada escrito', 'um guarda cansado', 'um barqueiro dormindo', 'uma criança com frio'];

/** Espalha as lembranças no começo de uma campanha longa e pergunta por elas no fim. */
export async function measureRecall(root: string, memories: Array<{ id: string; texto: string; perguntas: string[] }>, size: number, k = 8, embed?: (texts: string[]) => Promise<Float32Array[]>): Promise<Recall> {
  const at = (f: string) => import(/* @vite-ignore */ pathToFileURL(path.join(root, 'server/dist', f)).href);
  const { GameDatabase } = await at('db/database.js');
  const { retrieveCampaignMemory } = await at('memory/memoryEngine.js');
  const db = new GameDatabase(':memory:');
  const id = db.createCampaign({ title: 'Longa' }).id;
  const mine = db.joinPlayer(id, 'Ana').id;
  const other = db.joinPlayer(id, 'Mariana').id;
  const add = (content: string, extra = {}) => db.addEvent({ campaignId: id, type: 'narration', visibility: 'public', actorName: 'Mestre', content, ...extra });
  const where = new Map<string, string>();
  const every = Math.max(1, Math.floor((size * 0.6) / memories.length));
  const recent = new Set<string>();
  for (let i = 0; i < size; i++) {
    const m = memories[i / every];
    if (m) {
      where.set(m.id, add(m.texto).id);
      // O mesmo assunto, contado em segredo a outra pessoa, disputa a vaga.
      add(`SEGREDO ALHEIO: ${m.texto}`, { type: 'whisper', visibility: 'private', targetPlayerId: other });
    }
    const e = add(`Dia ${i + 1}. O grupo passa por ${PLACES[i % PLACES.length]} e encontra ${THINGS[(i * 5) % THINGS.length]}. Nada muda.`);
    if (i >= size - 14) recent.add(e.id);
  }
  const { MeaningIndex } = await at('memory/meaning.js');
  const meaning = embed ? new MeaningIndex(db, embed) : undefined;
  await meaning?.index(id);
  const wanted = new Set(where.values());
  const started = performance.now();
  const missed: string[] = [];
  const leaked: string[] = [];
  let hits = 0;
  let asked = 0;
  let useful = 0;
  let returned = 0;
  for (const m of memories) {
    for (const q of m.perguntas) {
      asked += 1;
      const got = retrieveCampaignMemory(db, id, q, recent, k, { mode: 'private', targetPlayerId: mine, targetCharacterName: 'Ana' }, [q], await meaning?.nearest(id, [q])).historicalEvents;
      returned += got.length;
      useful += got.filter((e: any) => wanted.has(e.id)).length;
      leaked.push(...got.filter((e: any) => e.targetPlayerId === other).map((e: any) => e.content));
      if (got.some((e: any) => e.id === where.get(m.id))) hits += 1;
      else missed.push(q);
    }
  }
  const ms = Math.round(performance.now() - started);
  db.close();
  return { size, k, recall: hits / asked, precision: returned ? useful / returned : 0, missed, leaked, ms };
}
