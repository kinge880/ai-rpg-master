import type { GameEvent } from '@rpg/shared';
import type { GameDatabase } from '../db/database.js';

export type Row = Record<string, string | number | null>;

interface Snapshot {
  tables: Record<Table, Row[]>;
  campaign: Row;
  lastEventRow: number;
}

/**
 * Tudo que uma rodada pode mudar. Jogadores e consumo de IA ficam de fora de propósito.
 * Cada SQL é fixo e preso à campanha. Uma coluna nova no banco faz a escrita falhar em vez de sumir calada.
 */
export const statements = (sql: GameDatabase['db']) => ({
  campaign_secrets: {
    read: sql.prepare('SELECT * FROM campaign_secrets WHERE campaign_id = ?'),
    clear: sql.prepare('DELETE FROM campaign_secrets WHERE campaign_id = ?'),
    write: sql.prepare('INSERT INTO campaign_secrets (campaign_id, world_bible, narrative_plan_json) VALUES (:campaign_id, :world_bible, :narrative_plan_json)'),
  },
  characters: {
    read: sql.prepare('SELECT * FROM characters WHERE campaign_id = ? ORDER BY rowid'),
    clear: sql.prepare('DELETE FROM characters WHERE campaign_id = ?'),
    write: sql.prepare('INSERT INTO characters (id, campaign_id, player_id, data_json) VALUES (:id, :campaign_id, :player_id, :data_json)'),
  },
  entities: {
    read: sql.prepare('SELECT * FROM entities WHERE campaign_id = ?'),
    clear: sql.prepare('DELETE FROM entities WHERE campaign_id = ?'),
    write: sql.prepare('INSERT INTO entities (id, campaign_id, data_json) VALUES (:id, :campaign_id, :data_json)'),
  },
  world_maps: {
    read: sql.prepare('SELECT * FROM world_maps WHERE campaign_id = ?'),
    clear: sql.prepare('DELETE FROM world_maps WHERE campaign_id = ?'),
    write: sql.prepare('INSERT INTO world_maps (campaign_id, data_json) VALUES (:campaign_id, :data_json)'),
  },
  tactical_maps: {
    read: sql.prepare('SELECT * FROM tactical_maps WHERE campaign_id = ?'),
    clear: sql.prepare('DELETE FROM tactical_maps WHERE campaign_id = ?'),
    write: sql.prepare('INSERT INTO tactical_maps (campaign_id, data_json) VALUES (:campaign_id, :data_json)'),
  },
  combats: {
    read: sql.prepare('SELECT * FROM combats WHERE campaign_id = ?'),
    clear: sql.prepare('DELETE FROM combats WHERE campaign_id = ?'),
    write: sql.prepare('INSERT INTO combats (campaign_id, data_json) VALUES (:campaign_id, :data_json)'),
  },
  dice_requests: {
    read: sql.prepare('SELECT * FROM dice_requests WHERE campaign_id = ?'),
    clear: sql.prepare('DELETE FROM dice_requests WHERE campaign_id = ?'),
    write: sql.prepare('INSERT INTO dice_requests (id, campaign_id, data_json, resolved) VALUES (:id, :campaign_id, :data_json, :resolved)'),
  },
  memory_summaries: {
    read: sql.prepare('SELECT * FROM memory_summaries WHERE campaign_id = ?'),
    clear: sql.prepare('DELETE FROM memory_summaries WHERE campaign_id = ?'),
    write: sql.prepare('INSERT INTO memory_summaries (id, campaign_id, summary, up_to_event_id, created_at) VALUES (:id, :campaign_id, :summary, :up_to_event_id, :created_at)'),
  },
  campaign_memories: {
    read: sql.prepare('SELECT * FROM campaign_memories WHERE campaign_id = ? ORDER BY rowid'),
    clear: sql.prepare('DELETE FROM campaign_memories WHERE campaign_id = ?'),
    write: sql.prepare('INSERT INTO campaign_memories (id, campaign_id, memory_type, subject, predicate, object, aliases, content, status, source_event_ids_json, visibility, known_by_json, recipient_principal_type, recipient_principal_id, importance, confidence, valid_from, valid_to, supersedes_id, created_at) VALUES (:id, :campaign_id, :memory_type, :subject, :predicate, :object, :aliases, :content, :status, :source_event_ids_json, :visibility, :known_by_json, :recipient_principal_type, :recipient_principal_id, :importance, :confidence, :valid_from, :valid_to, :supersedes_id, :created_at)'),
  },
  campaign_settings: {
    read: sql.prepare('SELECT * FROM campaign_settings WHERE campaign_id = ?'),
    clear: sql.prepare('DELETE FROM campaign_settings WHERE campaign_id = ?'),
    write: sql.prepare('INSERT INTO campaign_settings (campaign_id, data_json) VALUES (:campaign_id, :data_json)'),
  },
});
export type Table = keyof ReturnType<typeof statements>;

/**
 * Guarda como a mesa estava antes da última rodada, para desfazer ou pedir outra resposta sem deixar
 * dano, compra ou missão aplicados pela metade. Vive só na memória: reiniciar o servidor fecha a janela.
 */
export class TurnHistory {
  private readonly revertibleTurns = new Map<string, Snapshot>();

  constructor(private readonly db: GameDatabase) {}

  public begin(campaignId: string): void {
    const sql = this.db.db;
    const all = statements(sql);
    const tables = Object.fromEntries((Object.keys(all) as Table[]).map((t) => [t, all[t].read.all(campaignId)])) as Record<Table, Row[]>;
    this.revertibleTurns.set(campaignId, {
      tables,
      campaign: sql.prepare('SELECT id, title, theme, phase, current_scene, atmosphere, objectives_json, tension_level, scene_image_url, scene_image_prompt, suggested_actions_json FROM campaigns WHERE id = ?').get(campaignId) as Row,
      lastEventRow: Number((sql.prepare('SELECT MAX(rowid) AS n FROM events WHERE campaign_id = ?').get(campaignId) as Row).n ?? 0),
    });
  }

  public forget(campaignId: string): void {
    this.revertibleTurns.delete(campaignId);
  }

  /** Uma rodada que envolveu dado não volta atrás: senão bastaria repetir até o dado agradar. */
  public canRevert(campaignId: string): boolean {
    const turn = this.revertibleTurns.get(campaignId);
    if (!turn || this.db.getCombat(campaignId)?.active) return false;
    const known = new Set(turn.tables.dice_requests.map((r) => r.id));
    const requests = this.db.db.prepare('SELECT id FROM dice_requests WHERE campaign_id = ?').all(campaignId) as Row[];
    if (requests.some((r) => !known.has(r.id))) return false;
    const types = this.eventsSince(campaignId, turn).map((e) => e.type);
    return types.includes('narration') && !types.includes('roll_result');
  }

  /** Volta ao começo da rodada e devolve as ações que os jogadores tinham declarado nela. */
  public revert(campaignId: string): GameEvent[] {
    const turn = this.revertibleTurns.get(campaignId);
    if (!turn || !this.canRevert(campaignId)) return [];
    const sql = this.db.db;
    const actions = this.eventsSince(campaignId, turn).filter((e) => e.type === 'player_action');
    const notes = this.db.getGmNotes(campaignId);
    const absence = this.db.getAbsence(campaignId);
    const facts = new Map(this.db.getWorldFacts(campaignId).map((f) => [f.id, f]));

    this.db.runInTransaction(campaignId, () => {
      const all = statements(sql);
      const tables = Object.keys(all) as Table[];
      // As memórias apontam umas para as outras e os resumos apontam para eventos: a ordem importa.
      sql.prepare('UPDATE campaign_memories SET supersedes_id = NULL WHERE campaign_id = ?').run(campaignId);
      for (const t of tables) all[t].clear.run(campaignId);
      sql.prepare('DELETE FROM events WHERE campaign_id = ? AND rowid > ?').run(campaignId, turn.lastEventRow);
      for (const t of tables) for (const row of turn.tables[t]) all[t].write.run(row);
      sql
        .prepare('UPDATE campaigns SET title = :title, theme = :theme, phase = :phase, current_scene = :current_scene, atmosphere = :atmosphere, objectives_json = :objectives_json, tension_level = :tension_level, scene_image_url = :scene_image_url, scene_image_prompt = :scene_image_prompt, suggested_actions_json = :suggested_actions_json WHERE id = :id')
        .run(turn.campaign);
      // Uma nota fixada durante a rodada é vontade do jogador, não consequência dela.
      this.db.saveGmNotes(campaignId, notes);
      this.db.saveAbsence(campaignId, absence);
      this.db.saveWorldFacts(
        campaignId,
        this.db.getWorldFacts(campaignId).map((f) => {
          const now = facts.get(f.id);
          return now ? { ...f, pinned: now.pinned, ...(now.edited ? { text: now.text, edited: true } : {}) } : f;
        })
      );
    });
    this.revertibleTurns.delete(campaignId);
    return actions;
  }

  private eventsSince(campaignId: string, turn: Snapshot): GameEvent[] {
    const ids = new Set(
      (this.db.db.prepare('SELECT id FROM events WHERE campaign_id = ? AND rowid > ?').all(campaignId, turn.lastEventRow) as Row[]).map((r) => r.id)
    );
    return this.db.listEvents(campaignId, 200).filter((e) => ids.has(e.id));
  }
}
