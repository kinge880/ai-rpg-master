import { useSyncExternalStore } from 'react';
import type { AttributeKey, CampaignPublicState } from '@rpg/shared';
import { storage } from './api';

/** Tudo do perfil fica neste aparelho: não há conta nem servidor externo. */
export interface SavedHero {
  name: string;
  race: string;
  archetypeId: string;
  /** Como a classe se chamava na última história. */
  role?: string;
  appearance?: string;
  backstory?: string;
  portraitUrl?: string;
  attributeScores?: Record<AttributeKey, number>;
  proficientSkills?: string[];
  /** Maior nível já alcançado e onde jogou por último. */
  level?: number;
  lastStory?: string;
}

interface Profile {
  favorites: string[];
  heroes: SavedHero[];
  /** Conquista e quando foi ganha. */
  earned: Record<string, string>;
  rooms: string[];
  questsDone: string[];
  dice: string;
}

const KEY = 'rpg_profile';
const EMPTY: Profile = { favorites: [], heroes: [], earned: {}, rooms: [], questsDone: [], dice: 'lamparina' };
const listeners = new Set<() => void>();

const load = (): Profile => {
  try {
    return { ...EMPTY, ...(JSON.parse(storage.read(KEY) || '{}') as Partial<Profile>) };
  } catch {
    return EMPTY;
  }
};
let profile = load();

export const getProfile = (): Profile => profile;
function update(patch: Partial<Profile>): void {
  profile = { ...profile, ...patch };
  storage.write(KEY, JSON.stringify(profile));
  listeners.forEach((l) => l());
}
window.addEventListener('storage', (e) => {
  if (e.key !== KEY) return;
  profile = load();
  listeners.forEach((l) => l());
});

export const useProfile = (): Profile =>
  useSyncExternalStore((l) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  }, getProfile);

export const toggleFavorite = (id: string): void =>
  update({ favorites: profile.favorites.includes(id) ? profile.favorites.filter((f) => f !== id) : [id, ...profile.favorites] });

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export const saveHero = (hero: SavedHero): void => {
  const before = profile.heroes.find((h) => sameName(h.name, hero.name));
  update({ heroes: [{ ...before, ...hero }, ...profile.heroes.filter((h) => h !== before)].slice(0, 30) });
};
export const removeHero = (name: string): void => update({ heroes: profile.heroes.filter((h) => h.name !== name) });
export const setDice = (dice: string): void => update({ dice });

export const ACHIEVEMENTS = [
  { id: 'primeiro-passo', title: 'Primeiro passo', text: 'Faça sua primeira ação em uma história.' },
  { id: 'vinte', title: 'Vinte natural', text: 'Tire 20 no d20.' },
  { id: 'um', title: 'Acontece', text: 'Tire 1 no d20 e sobreviva para contar.' },
  { id: 'missao', title: 'Palavra cumprida', text: 'Conclua uma missão.' },
  { id: 'cinco-missoes', title: 'Gente de confiança', text: 'Conclua 5 missões.' },
  { id: 'nivel-2', title: 'Mais forte que ontem', text: 'Chegue ao nível 2.' },
  { id: 'nivel-5', title: 'Nome conhecido', text: 'Chegue ao nível 5.' },
  { id: 'ouro', title: 'Bolso pesado', text: 'Junte 100 PO.' },
  { id: 'amigo', title: 'Amizade de verdade', text: 'Conquiste a lealdade de alguém.' },
  { id: 'inimigo', title: 'Fiz um inimigo', text: 'Deixe alguém hostil a você.' },
  { id: 'explorador', title: 'Fora do mapa', text: 'Descubra 4 lugares na mesma história.' },
  { id: 'grupo', title: 'Ninguém solta a mão', text: 'Jogue com mais alguém.' },
  { id: 'tres-historias', title: 'Muitas vidas', text: 'Jogue 3 histórias diferentes.' },
  { id: 'fim', title: 'Até a última página', text: 'Chegue ao fim de uma história.' },
  { id: 'autor', title: 'Quem conta é você', text: 'Salve uma história sua.' },
] as const;
export type AchievementId = (typeof ACHIEVEMENTS)[number]['id'];
export const ACHIEVEMENT_EVENT = 'rpg:achievement';

export function earn(ids: AchievementId[]): void {
  const fresh = ids.filter((id) => !profile.earned[id]);
  if (fresh.length === 0) return;
  const now = new Date().toISOString();
  update({ earned: { ...profile.earned, ...Object.fromEntries(fresh.map((id) => [id, now])) } });
  for (const id of fresh) window.dispatchEvent(new CustomEvent(ACHIEVEMENT_EVENT, { detail: id }));
}

/** Confere o que o jogador alcançou a cada novidade da mesa. */
export function trackPlay(state: CampaignPublicState): void {
  const me = state.myCharacter;
  if (!me) return;
  const room = state.campaign.roomCode;
  if (!profile.rooms.includes(room)) update({ rooms: [...profile.rooms, room] });
  const done = (state.quests ?? []).filter((q) => q.status === 'done').map((q) => q.id);
  if (done.some((id) => !profile.questsDone.includes(id))) update({ questsDone: [...new Set([...profile.questsDone, ...done])] });

  const saved = profile.heroes.find((h) => sameName(h.name, me.name));
  if (saved && (me.level > (saved.level ?? 1) || saved.lastStory !== state.campaign.title || (me.portraitUrl && me.portraitUrl !== saved.portraitUrl))) {
    saveHero({ ...saved, level: Math.max(me.level, saved.level ?? 1), lastStory: state.campaign.title, role: me.archetype, portraitUrl: me.portraitUrl ?? saved.portraitUrl });
  }

  const names = [me.name, state.players.find((p) => p.id === state.myPlayerId)?.name];
  const d20 = state.events
    .filter((e) => e.type === 'roll_result' && names.includes(e.actorName) && e.metadata?.die === 'd20')
    .map((e) => e.metadata?.natural);
  const checks: Array<[AchievementId, boolean]> = [
    ['primeiro-passo', state.events.some((e) => e.type === 'player_action' && e.actorName === me.name)],
    ['vinte', d20.includes(20)],
    ['um', d20.includes(1) && me.hpCurrent > 0],
    ['fim', state.campaign.phase === 'finished'],
    ['missao', profile.questsDone.length >= 1],
    ['cinco-missoes', profile.questsDone.length >= 5],
    ['nivel-2', me.level >= 2],
    ['nivel-5', me.level >= 5],
    ['ouro', me.gold >= 100],
    ['amigo', state.publicNpcs.some((n) => n.relationship >= 4)],
    ['inimigo', state.publicNpcs.some((n) => n.relationship <= -3)],
    ['explorador', (state.worldMap?.nodes.filter((n) => n.discovered).length ?? 0) >= 4],
    ['grupo', state.characters.length >= 2],
    ['tres-historias', profile.rooms.length >= 3],
  ];
  earn(checks.filter(([, ok]) => ok).map(([id]) => id));
}

export const DICE: Array<{ id: string; name: string; fill: string; edge: string; line: string; ink: string; needs?: AchievementId }> = [
  { id: 'lamparina', name: 'Lamparina', fill: '#ffb84d', edge: '#ffdca3', line: '#c77f1c', ink: '#0a1618' },
  { id: 'osso', name: 'Osso', fill: '#f3eadb', edge: '#ffffff', line: '#b9a98a', ink: '#1d2a2c', needs: 'primeiro-passo' },
  { id: 'brasa', name: 'Brasa', fill: '#ff7a5c', edge: '#ffc2b2', line: '#a93a20', ink: '#2a0d06', needs: 'vinte' },
  { id: 'abismo', name: 'Abismo', fill: '#4c3a8c', edge: '#b9a5ff', line: '#8a74d8', ink: '#ffffff', needs: 'um' },
  { id: 'jade', name: 'Jade', fill: '#4fb58a', edge: '#b9f0d6', line: '#1f7553', ink: '#06231a', needs: 'missao' },
  { id: 'mare', name: 'Maré', fill: '#4aa3c7', edge: '#bfe9fa', line: '#1c6685', ink: '#04202c', needs: 'nivel-2' },
];
export const diceSkin = (id: string) => DICE.find((d) => d.id === id) ?? DICE[0];
