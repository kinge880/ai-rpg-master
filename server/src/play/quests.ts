import crypto from 'node:crypto';
import type { Quest, QuestReward } from '@rpg/shared';
import type { GameDatabase } from '../db/database.js';
import { findByName } from '../engine/transactions.js';
import type { WorldManager } from '../world/worldManager.js';

const DEFAULT_XP = 50;
const MAX_XP = 150;
const MAX_GOLD = 200;
const MAX_ACTIVE = 6;

export interface QuestChange {
  action: 'start' | 'complete' | 'fail';
  title: string;
  description?: string;
  reward?: QuestReward;
}

export function rewardFromArgs(args: Record<string, unknown>): QuestReward {
  const amount = (v: unknown, max: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n > 0 ? Math.min(max, n) : undefined;
  };
  const item = String(args.rewardItem ?? '').trim().slice(0, 80);
  return { xp: amount(args.rewardXp, MAX_XP), gold: amount(args.rewardGold, MAX_GOLD), ...(item ? { item } : {}) };
}

export const describeReward = (r: QuestReward): string =>
  [r.xp ? `${r.xp} XP` : '', r.gold ? `${r.gold} PO` : '', r.item ?? ''].filter(Boolean).join(', ');

function save(db: GameDatabase, campaignId: string, quests: Quest[]): void {
  db.saveQuests(campaignId, quests);
  db.updateCampaignMeta(campaignId, { objectives: quests.filter((q) => q.status === 'active').map((q) => q.title) });
}

/** As missões que já vêm com a história entram em silêncio, sem aviso na crônica. */
export function seedQuests(db: GameDatabase, campaignId: string, titles: string[]): void {
  save(
    db,
    campaignId,
    titles.map((title) => ({ id: crypto.randomUUID(), title, status: 'active', reward: { xp: DEFAULT_XP }, createdAt: new Date().toISOString() }))
  );
}

/** Abre, conclui ou encerra uma missão. A recompensa passa pela ficha de cada personagem do grupo. */
export function changeQuest(
  db: GameDatabase,
  world: WorldManager,
  campaignId: string,
  change: QuestChange
): { ok: boolean; summary: string; quest?: Quest } {
  const quests = db.getQuests(campaignId);
  const active = quests.filter((q) => q.status === 'active');
  const title = change.title.trim().slice(0, 120);
  if (!title) return { ok: false, summary: 'Operação rejeitada: a missão precisa de um título.' };
  const found = findByName(active.map((quest) => ({ name: quest.title, quest })), title);

  if (change.action === 'start') {
    if (quests.some((q) => q.title.toLowerCase() === title.toLowerCase()) || found.status === 'found') {
      return { ok: false, summary: `Operação rejeitada: a missão "${title}" já existe.` };
    }
    if (active.length >= MAX_ACTIVE) {
      return { ok: false, summary: `Operação rejeitada: o grupo já tem ${MAX_ACTIVE} missões abertas. Conclua ou encerre uma antes.` };
    }
    const quest: Quest = {
      id: crypto.randomUUID(),
      title,
      ...(change.description?.trim() ? { description: change.description.trim().slice(0, 300) } : {}),
      status: 'active',
      reward: { ...change.reward, xp: change.reward?.xp ?? DEFAULT_XP },
      createdAt: new Date().toISOString(),
    };
    save(db, campaignId, [...quests, quest]);
    announce(db, campaignId, quest, `Nova missão: ${quest.title}`);
    return { ok: true, quest, summary: `Missão aberta: "${quest.title}".` };
  }

  if (found.status !== 'found') {
    return {
      ok: false,
      summary: `Operação rejeitada: não há missão aberta chamada "${title}". Abertas: ${active.map((q) => q.title).join(' | ') || 'nenhuma'}.`,
    };
  }
  const done = change.action === 'complete';
  // Com inimigo de pé, o que a missão pedia ainda pode dar errado.
  if (done && db.getCombat(campaignId)?.active && db.getTacticalMap(campaignId)?.tokens.some((t) => !t.characterId && t.hpCurrent > 0)) {
    return { ok: false, summary: `Operação rejeitada: a missão "${found.entry.quest.title}" só termina depois da luta.` };
  }
  const reward: QuestReward = { ...found.entry.quest.reward };
  for (const key of ['xp', 'gold', 'item'] as const) if (change.reward?.[key]) Object.assign(reward, { [key]: change.reward[key] });
  const quest: Quest = { ...found.entry.quest, reward, status: done ? 'done' : 'failed', endedAt: new Date().toISOString() };

  // O que o grupo já carrega, como o selo que foi buscar, não aparece outra vez como prêmio.
  const carried = Boolean(reward.item) && db.listCharacters(campaignId).some((c) => findByName(c.inventory, reward.item!).status === 'found');
  db.runInTransaction(campaignId, () => {
    save(db, campaignId, quests.map((q) => (q.id === quest.id ? quest : q)));
    announce(db, campaignId, quest, done ? `Missão concluída: ${quest.title}` : `Missão perdida: ${quest.title}`);
    if (!done) return;
    for (const character of db.listCharacters(campaignId)) {
      if (character.conditions.includes('Morto')) continue;
      world.updateCharacterState({
        campaignId,
        characterName: character.name,
        xpDelta: reward.xp,
        goldDelta: reward.gold,
        ...(reward.item && !carried ? { addItem: { name: reward.item, type: 'misc' as const } } : {}),
      });
    }
  });
  return {
    ok: true,
    quest,
    summary: done
      ? `Missão concluída: "${quest.title}". Cada personagem recebeu ${describeReward(reward)}, já registrado na ficha.`
      : `Missão encerrada sem recompensa: "${quest.title}".`,
  };
}

function announce(db: GameDatabase, campaignId: string, quest: Quest, content: string): void {
  db.addEvent({
    campaignId,
    type: 'state_change',
    visibility: 'public',
    content,
    metadata: { card: `quest_${quest.status}`, ...(quest.description ? { detail: quest.description } : {}), reward: describeReward(quest.reward) },
  });
}
