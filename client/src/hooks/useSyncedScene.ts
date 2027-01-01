import { useEffect, useRef, useState } from 'react';
import { voiceNarration, type CampaignPublicState, type GameEvent } from '@rpg/shared';
import { audioManager, type PreparedVoice } from '../audio/audioManager';
import { preloadImage } from '../lib/images';

/** O servidor já entrega a cena pronta; este prazo só cobre o carregamento no aparelho. */
const IMAGE_WAIT_MS = 1500;
const VOICE_WAIT_MS = 2500;
const HEARD_KEY = 'rpg_heard_opening';

const isNarration = (e: GameEvent) => e.type === 'narration' || e.type === 'npc_dialogue';
const latestNarration = (state: CampaignPublicState) => [...state.events].reverse().find(isNarration);
const within = (task: Promise<unknown>, ms: number) => Promise.race([task, new Promise((r) => setTimeout(r, ms))]);

function firstTimeHearing(id: string): boolean {
  try {
    if (localStorage.getItem(HEARD_KEY) === id) return false;
    localStorage.setItem(HEARD_KEY, id);
  } catch {
    // sem armazenamento, a abertura pode repetir
  }
  return true;
}

/**
 * Segura a mesa na cena anterior até texto, imagem e voz da nova estarem prontos, e troca tudo de uma vez.
 * `preparing` fica true nesse intervalo.
 */
export function useSyncedScene(live: CampaignPublicState | null): { state: CampaignPublicState | null; preparing: boolean } {
  const [shown, setShown] = useState(live);
  const [preparing, setPreparing] = useState(false);
  const latest = useRef(live);
  const shownRef = useRef(live);
  const job = useRef<{ narrationId: string; voice?: PreparedVoice }>();
  latest.current = live;

  const show = (state: CampaignPublicState | null) => {
    shownRef.current = state;
    setShown(state);
  };

  useEffect(() => {
    const before = shownRef.current;
    const narration = live ? latestNarration(live) : undefined;

    if (!live || before?.campaign.id !== live.campaign.id || !before) {
      job.current?.voice?.discard();
      job.current = undefined;
      setPreparing(false);
      audioManager.stop();
      show(live);
      return;
    }
    // Sem narração nova. Se a cena foi desfeita, a anterior volta a ser a última e não deve ser lida de novo.
    if (!narration || before.events.some((e) => e.id === narration.id)) {
      job.current?.voice?.discard();
      job.current = undefined;
      setPreparing(false);
      const { speakingId } = audioManager.getState();
      if (speakingId && before.events.some((e) => e.id === speakingId) && !live.events.some((e) => e.id === speakingId)) audioManager.stop();
      show(live);
      return;
    }
    if (job.current?.narrationId === narration.id) return;

    job.current?.voice?.discard();
    const voice = voiceNarration.enabled && audioManager.getState().active ? audioManager.prepare(narration, { campaignId: live.campaign.id }) : undefined;
    const mine = { narrationId: narration.id, voice };
    job.current = mine;
    setPreparing(true);
    const image = live.campaign.sceneImageUrl;
    void Promise.all([
      image && image !== before.campaign.sceneImageUrl ? within(preloadImage(image), IMAGE_WAIT_MS) : undefined,
      voice ? within(voice.ready, VOICE_WAIT_MS) : undefined,
    ]).then(() => {
      if (job.current !== mine) return;
      job.current = undefined;
      setPreparing(false);
      show(latest.current);
      // O som pode ter sido desligado enquanto a cena carregava.
      if (voice && audioManager.getState().active) voice.play({ dropIfLate: true });
      else {
        voice?.discard();
        audioManager.stop();
      }
    });
  }, [live]);

  // A abertura da história já existe quando o jogador chega: toca uma vez, assim que houver som.
  const opening = shown?.events.filter(isNarration);
  const openingEvent = opening?.length === 1 ? opening[0] : undefined;
  useEffect(() => {
    if (!voiceNarration.enabled || !openingEvent || !shown) return;
    const playOpening = () => {
      const { active, status } = audioManager.getState();
      if (!active || status !== 'idle' || !firstTimeHearing(openingEvent.id)) return;
      audioManager.prepare(openingEvent, { campaignId: shown.campaign.id }).play();
    };
    playOpening();
    return audioManager.subscribe(playOpening);
  }, [openingEvent?.id]);

  useEffect(
    () => () => {
      job.current?.voice?.discard();
      job.current = undefined;
      audioManager.stop();
    },
    []
  );

  return { state: shown, preparing };
}
