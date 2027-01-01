import { randomUUID } from 'node:crypto';
import { COVER_SCENES, type CampaignStoryLink, type CampaignSummaryInfo } from '@rpg/shared';
import type { GameDatabase } from '../db/database.js';
import { statements, type Row, type Table } from './turnHistory.js';

const FORMAT = 2;

export interface CampaignBackup {
  format: number;
  exportedAt: string;
  campaign: Row;
  players: Row[];
  events: Row[];
  tables: Record<Table, Row[]>;
  storyLink?: CampaignStoryLink;
}

/** O arquivo veio de fora e não serve. A mensagem vai direto para a tela. */
export class BackupError extends Error {}

/** As linhas da mesa como estão no banco, para voltar sem perder ajustes, memórias nem eventos antigos. */
export function exportBackup(db: GameDatabase, campaignId: string, storyLink?: CampaignStoryLink): CampaignBackup {
  const sql = db.db;
  const all = statements(sql);
  return {
    format: FORMAT,
    exportedAt: new Date().toISOString(),
    campaign: sql.prepare('SELECT * FROM campaigns WHERE id = ?').get(campaignId) as Row,
    players: sql.prepare('SELECT * FROM players WHERE campaign_id = ? ORDER BY rowid').all(campaignId) as Row[],
    events: sql.prepare('SELECT * FROM events WHERE campaign_id = ? ORDER BY rowid').all(campaignId) as Row[],
    tables: Object.fromEntries((Object.keys(all) as Table[]).map((t) => [t, all[t].read.all(campaignId)])) as Record<Table, Row[]>,
    storyLink,
  };
}

const isRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((v) => v === null || typeof v === 'string' || typeof v === 'number');

/** Coluna com JSON quebrado só estouraria depois, no meio da partida. */
const checkRows = (rows: unknown): Row[] => {
  if (!Array.isArray(rows) || !rows.every(isRow)) throw new BackupError('Este arquivo de backup está danificado.');
  for (const row of rows) {
    for (const [column, value] of Object.entries(row)) {
      if (!column.endsWith('_json') || value === null) continue;
      try {
        if (JSON.parse(String(value)) === null && column === 'data_json') throw new Error('vazio');
      } catch {
        throw new BackupError('Este arquivo de backup está danificado.');
      }
    }
  }
  return rows;
};

/**
 * Abre o backup como uma mesa nova. Nunca escreve por cima: se a original ainda existe, as duas ficam.
 * O código da sala é mantido quando está livre, e assim os celulares de antes voltam a entrar sozinhos.
 */
export function restoreBackup(db: GameDatabase, input: unknown): { campaign: CampaignSummaryInfo; storyLink?: CampaignStoryLink } {
  const file = input as Partial<CampaignBackup> | null;
  if (!file || typeof file !== 'object' || !isRow(file.campaign) || typeof file.campaign.id !== 'string' || !file.campaign.id) {
    throw new BackupError('Este arquivo não é um backup de mesa.');
  }
  if (file.format !== FORMAT || !file.tables) {
    throw new BackupError('Este backup é de uma versão antiga, que não guardava a mesa inteira, e não pode ser aberto.');
  }

  const sql = db.db;
  const id = randomUUID();
  const oldId = file.campaign.id;
  const moved = (rows: unknown): Row[] =>
    checkRows(rows ?? []).map((row) => ({
      ...Object.fromEntries(Object.entries(row).map(([k, v]) => [k, k.endsWith('_json') && typeof v === 'string' ? v.replaceAll(oldId, id) : v])),
      campaign_id: id,
    }));

  const campaign = { ...checkRows([file.campaign])[0], id };
  const taken = db.getCampaignByRoomCode(String(file.campaign.room_code ?? ''));
  const valid = /^[A-Z0-9]{4,8}$/.test(String(file.campaign.room_code ?? ''));
  const players = moved(file.players);
  const events = moved(file.events);
  const all = statements(sql);
  const tables = (Object.keys(all) as Table[]).map((t) => [t, moved(file.tables![t])] as const);

  try {
    db.runInTransaction(id, () => {
      sql.exec('PRAGMA defer_foreign_keys = ON');
      sql
        .prepare(
          `INSERT INTO campaigns (id, room_code, title, theme, phase, current_scene, atmosphere, objectives_json, tension_level, scene_image_url, scene_image_prompt, suggested_actions_json, created_at, public_briefing, content_limits, campaign_generation, lifecycle_state)
           VALUES (:id, :room_code, :title, :theme, :phase, :current_scene, :atmosphere, :objectives_json, :tension_level, :scene_image_url, :scene_image_prompt, :suggested_actions_json, :created_at, :public_briefing, :content_limits, 1, 'active')`
        )
        .run({
          ...Object.fromEntries(Object.entries(campaign).filter(([k]) => k !== 'campaign_generation' && k !== 'lifecycle_state')),
          room_code: valid && !taken ? String(file.campaign!.room_code) : db.generateRoomCode(),
        });
      const addPlayer = sql.prepare('INSERT INTO players (id, campaign_id, name, session_token, online, created_at, ready) VALUES (:id, :campaign_id, :name, :session_token, :online, :created_at, :ready)');
      for (const row of players) addPlayer.run({ ...row, online: 0 });
      const addEvent = sql.prepare('INSERT INTO events (id, campaign_id, type, visibility, target_player_id, actor_name, content, metadata_json, created_at) VALUES (:id, :campaign_id, :type, :visibility, :target_player_id, :actor_name, :content, :metadata_json, :created_at)');
      for (const row of events) addEvent.run(row);
      for (const [t, rows] of tables) for (const row of rows) all[t].write.run(row);
    });
  } catch (err) {
    console.error('[Backup]', err);
    throw new BackupError('Este arquivo de backup está danificado. Nada foi alterado.');
  }
  const link = file.storyLink;
  const storyLink = typeof link?.storyId === 'string'
    ? { storyId: link.storyId, coverScene: COVER_SCENES.find((c) => c === link.coverScene) ?? 'castelo', ...(typeof link.coverImageUrl === 'string' ? { coverImageUrl: link.coverImageUrl } : {}) }
    : undefined;
  return { campaign: db.getCampaignById(id)!, storyLink };
}
