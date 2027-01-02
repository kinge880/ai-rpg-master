import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import type { GameDatabase } from '../db/database.js';

/** Transforma textos em vetores. Textos de sentido próximo ficam perto um do outro. */
export type Embed = (texts: string[]) => Promise<Float32Array[]>;
/** Uma cena parecida com a fala. `sure`: destaca-se tanto das outras cenas que vale mesmo sem nenhuma palavra em comum. */
export interface Meant {
  id: string;
  sure: boolean;
}

/**
 * Quantos desvios acima da média da própria campanha uma cena precisa estar para se destacar.
 * Medido com o e5-base em 48 perguntas e 10 ações comuns: acima de 3,5 nenhuma cena errada passou.
 */
const STANDS_OUT = 3.5;
/** Com poucas cenas a média não diz nada. */
const MIN_SCENES = 30;
/** Espera máxima: a cena não atrasa por causa da busca. */
const WAIT_MS = 500;
const BATCH = 4;
const SCHEMA = 'CREATE TABLE IF NOT EXISTS vectors (campaign_id TEXT NOT NULL, event_id TEXT NOT NULL, vector BLOB NOT NULL, PRIMARY KEY (campaign_id, event_id))';

/**
 * Busca por sentido, no próprio computador. Os vetores ficam em um arquivo à parte, que pode ser apagado: refaz-se sozinho.
 * Sem o modelo instalado, ou se ele falhar, o jogo segue com a busca por palavras.
 */
export class MeaningIndex {
  private readonly store: DatabaseSync;
  private readonly indexing = new Map<string, Promise<void>>();
  private closed = false;

  constructor(
    private readonly db: GameDatabase,
    private readonly embed: Embed,
    file = ':memory:'
  ) {
    this.store = new DatabaseSync(file);
    this.store.exec(SCHEMA);
  }

  /** As cenas mais próximas de cada fala, da mais parecida à menos. Vazio quando não dá tempo. */
  public async nearest(campaignId: string, phrases: string[]): Promise<Map<string, Meant[]>> {
    const wanted = [...new Set(phrases.filter((p) => p.trim()))];
    let over: NodeJS.Timeout | undefined;
    try {
      const vectors = wanted.length ? await Promise.race([this.embed(wanted.map((p) => `query: ${p}`)), new Promise<undefined>((r) => (over = setTimeout(() => r(undefined), WAIT_MS)))]) : [];
      if (!vectors || this.closed) return new Map();
      const scenes = this.read(campaignId);
      return new Map(wanted.map((p, i) => [p, rank(vectors[i], scenes)]));
    } catch (err) {
      console.warn('[Memória] Busca por sentido falhou nesta cena:', err instanceof Error ? err.message : err);
      return new Map();
    } finally {
      clearTimeout(over);
      void this.index(campaignId);
    }
  }

  /** Lê as cenas que ainda não têm vetor e esquece as que foram desfeitas. */
  public index(campaignId: string): Promise<void> {
    const running = this.indexing.get(campaignId);
    if (running) return running;
    const job = this.fill(campaignId)
      .catch((err) => console.warn('[Memória] A leitura das cenas ficou para depois:', err instanceof Error ? err.message : err))
      .finally(() => this.indexing.delete(campaignId));
    this.indexing.set(campaignId, job);
    return job;
  }

  /** A mesa foi apagada ou recomeçou. */
  public forget(campaignId: string): void {
    this.store.prepare('DELETE FROM vectors WHERE campaign_id = ?').run(campaignId);
  }

  public close(): void {
    this.closed = true;
    this.store.close();
  }

  private async fill(campaignId: string): Promise<void> {
    if (this.closed) return;
    const scenes = this.db.listScenesToRemember(campaignId);
    const alive = new Set(scenes.map((s) => s.id));
    const known = new Set(this.read(campaignId).map((v) => v.id));
    const drop = this.store.prepare('DELETE FROM vectors WHERE campaign_id = ? AND event_id = ?');
    for (const id of known) if (!alive.has(id)) drop.run(campaignId, id);
    const missing = scenes.filter((s) => !known.has(s.id));
    for (let i = 0; i < missing.length; i += BATCH) {
      const part = missing.slice(i, i + BATCH);
      const vectors = await this.embed(part.map((s) => `passage: ${s.content}`));
      if (this.closed) return;
      const add = this.store.prepare('INSERT OR REPLACE INTO vectors (campaign_id, event_id, vector) VALUES (?, ?, ?)');
      // A mesa pode ter sido apagada, ou a cena desfeita, enquanto o modelo lia.
      const still = new Set(this.db.getEventsByIds(campaignId, part.map((s) => s.id)).map((e) => e.id));
      part.forEach((s, j) => still.has(s.id) && add.run(campaignId, s.id, new Uint8Array(vectors[j].buffer, vectors[j].byteOffset, vectors[j].byteLength)));
    }
  }

  private read(campaignId: string): Array<{ id: string; vector: Float32Array }> {
    const rows = this.store.prepare('SELECT event_id, vector FROM vectors WHERE campaign_id = ?').all(campaignId) as Array<{ event_id: string; vector: Uint8Array }>;
    // A cópia alinha os bytes, o que o Float32Array exige.
    return rows.map((r) => ({ id: r.event_id, vector: new Float32Array(new Uint8Array(r.vector).buffer) }));
  }
}

function rank(asked: Float32Array, scenes: Array<{ id: string; vector: Float32Array }>): Meant[] {
  const near = scenes.map((s) => ({ id: s.id, score: s.vector.reduce((sum, x, i) => sum + x * asked[i], 0) }));
  const mean = near.reduce((a, n) => a + n.score, 0) / (near.length || 1);
  const spread = Math.sqrt(near.reduce((a, n) => a + (n.score - mean) ** 2, 0) / (near.length || 1));
  return near.sort((a, b) => b.score - a.score).map((n) => ({ id: n.id, sure: near.length >= MIN_SCENES && spread > 0 && (n.score - mean) / spread >= STANDS_OUT }));
}

/** Carrega o modelo que INSTALAR_MEMORIA.bat deixou na pasta. Sem ele, devolve undefined. */
export async function loadEmbedder(dir: string): Promise<Embed | undefined> {
  if (!fs.existsSync(path.join(dir, 'modelo', 'pronto.txt'))) return undefined;
  const { pipeline, env } = await import(pathToFileURL(createRequire(path.join(dir, 'package.json')).resolve('@huggingface/transformers')).href);
  env.allowRemoteModels = false;
  env.localModelPath = dir;
  // Poucos núcleos: a placa de vídeo, o jogo e os navegadores dividem o mesmo computador.
  const extract = await pipeline('feature-extraction', 'modelo', { dtype: 'q8', session_options: { intraOpNumThreads: 4 } });
  return async (texts) => {
    const out = await extract(texts, { pooling: 'mean', normalize: true });
    const size = out.dims.at(-1) as number;
    return texts.map((_, i) => Float32Array.from(out.data.slice(i * size, (i + 1) * size)));
  };
}
