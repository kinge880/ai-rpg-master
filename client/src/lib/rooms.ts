import type { CampaignSummaryInfo, PlayMode } from '@rpg/shared';
import { api, storage } from './api';

const NAME_KEY = 'rpg_player_name';
export const getPlayerName = (): string => storage.read(NAME_KEY);

interface JoinResponse {
  campaignId: string;
  roomCode: string;
  playerToken: string;
}

export async function joinRoom(roomCode: string, name: string): Promise<string> {
  const code = roomCode.trim().toUpperCase();
  const data = await api<JoinResponse>(`/api/rooms/${encodeURIComponent(code)}/join`, {
    method: 'POST',
    body: { name: name.trim(), existingToken: storage.read(`rpg_token_${code}`) || undefined },
  });
  storage.write(NAME_KEY, name.trim());
  storage.write(`rpg_token_${code}`, data.playerToken);
  storage.write(`rpg_campaign_${code}`, data.campaignId);
  return code;
}

export const startStory = (storyId: string, mode: PlayMode, solo: boolean): Promise<CampaignSummaryInfo> =>
  api(`/api/admin/library/${encodeURIComponent(storyId)}/start`, { method: 'POST', body: { mode, solo } });

/** Códigos das salas em que este aparelho já entrou. */
export const joinedRoomCodes = (): string[] => {
  try {
    return Object.keys(localStorage)
      .filter((k) => k.startsWith('rpg_token_'))
      .map((k) => k.slice('rpg_token_'.length));
  } catch {
    return [];
  }
};

export const forgetRoom = (code: string): void => {
  localStorage.removeItem(`rpg_token_${code}`);
  localStorage.removeItem(`rpg_campaign_${code}`);
};
