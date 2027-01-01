import { useEffect } from 'react';
import type { CampaignPublicState } from '@rpg/shared';
import { pickAmbience } from '@rpg/shared';
import { audioManager } from '../audio/audioManager';

/** Som ambiente da cena na tela e a regra de um aparelho só: com a TV tocando, este fica quieto. */
export function useTableSound(state: CampaignPublicState | null, isTv = false, quiet = false): void {
  const place = state && !quiet ? pickAmbience(state.campaign.currentScene, state.campaign.atmosphere, Boolean(state.combat?.active)).join() : '';
  const onTv = !isTv && Boolean(state?.tv?.sound);
  useEffect(() => audioManager.setElsewhere(onTv), [onTv]);
  useEffect(() => audioManager.setAmbience((place ? place.split(',') : []) as Parameters<typeof audioManager.setAmbience>[0]), [place]);
  useEffect(
    () => () => {
      audioManager.setElsewhere(false);
      audioManager.setAmbience([]);
    },
    []
  );
}
