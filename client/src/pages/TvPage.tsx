import React, { useEffect, useRef, useState } from 'react';
import type { CampaignPublicState, RoomStoryInfo } from '@rpg/shared';
import { Dices, Heart, Maximize, Volume2, VolumeX, WifiOff } from 'lucide-react';
import { Portrait } from '../components/Portrait';
import { TacticalMap } from '../components/TacticalMap';
import { useGameSocket } from '../hooks/useGameSocket';
import { useSyncedScene } from '../hooks/useSyncedScene';
import { useTableSound } from '../hooks/useTableSound';
import { useVoiceNarrator } from '../hooks/useVoiceNarrator';
import { api } from '../lib/api';
import { useRouter } from '../lib/router';
import { Notice } from '../lib/ui';
import { useRequest } from '../lib/useRequest';
import { draftFor } from '../play/Chronicle';
import { ComfortPause } from '../play/ComfortPause';
import { CoverArt, sceneForTheme } from '../story/CoverArt';

/** Entrada da TV: só o código, digitado com o controle remoto. */
const TvCode: React.FC<{ failed?: string }> = ({ failed }) => {
  const { navigate } = useRouter();
  const [code, setCode] = useState('');
  return (
    <div className="grid min-h-dvh place-items-center px-6">
      <form className="w-full max-w-md text-center" onSubmit={(e) => { e.preventDefault(); if (code.trim()) navigate(`/tv/${code.trim()}`); }}>
        <h1 className="text-5xl">Tela da mesa</h1>
        <label htmlFor="tv-code" className="mt-4 block text-lg text-slate-300">Digite o código da sala. Ele aparece no painel do anfitrião.</label>
        <input id="tv-code" autoFocus maxLength={6} autoComplete="off" autoCapitalize="characters" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} className="field mt-6 text-center font-display !text-5xl tracking-[0.3em] uppercase" />
        {failed && <div className="mt-4"><Notice tone="error">{failed}</Notice></div>}
        <button type="submit" disabled={!code.trim()} className="btn btn-primary mt-6 w-full !text-lg">Abrir na TV</button>
      </form>
    </div>
  );
};

/** Texto longo rola sozinho, no ritmo de leitura, porque ninguém tem como rolar a TV do sofá. */
const TvStory: React.FC<{ id?: string; text: string; growing?: boolean }> = ({ id, text, growing }) => {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.scrollTop = 0;
    const extra = el.scrollHeight - el.clientHeight;
    if (extra <= 0) return;
    const seconds = (text.length / 14) * (extra / el.scrollHeight) + 4;
    let frame = 0;
    let start = 0;
    const step = (now: number) => {
      start ||= now;
      const t = (now - start) / 1000 - 7;
      if (t > 0) el.scrollTop = Math.min(extra, (extra * t) / seconds);
      if (t < seconds) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [id, text]);
  // Enquanto o texto cresce, a letra não muda de tamanho.
  const size = text.length < 260 && !growing ? 'text-[clamp(1.5rem,2.1vw,2.6rem)]' : text.length < 700 ? 'text-[clamp(1.25rem,1.65vw,2.1rem)]' : 'text-[clamp(1.1rem,1.4vw,1.8rem)]';
  return (
    <div ref={box} className="min-h-0 flex-1 overflow-hidden">
      <p className={`font-story leading-relaxed whitespace-pre-line ${size}`}>{text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#{1,4} /gm, '')}</p>
    </div>
  );
};

/** O que acabou de acontecer na mesa, em uma linha. */
const TvNow: React.FC<{ state: CampaignPublicState; typing: boolean }> = ({ state, typing }) => {
  const since = state.events.slice(state.events.map((e) => e.type).lastIndexOf('narration') + 1);
  const last = [...since].reverse().find((e) => ['player_action', 'roll_result', 'table_talk'].includes(e.type));
  const waiting = state.awaitedNames ?? [];
  if (!last && !typing && waiting.length === 0) return null;
  const total = last?.type === 'roll_result' ? last.metadata?.total : undefined;
  return (
    <div role="status" className="mt-4 flex items-center gap-4 rounded-xl bg-panel px-5 py-3 justify-end text-[clamp(1rem,1.25vw,1.5rem)]">
      {total !== undefined && <span className="font-display text-[clamp(2rem,3vw,3.5rem)] leading-none font-semibold text-lamp">{String(total)}</span>}
      <span className="line-clamp-2 min-w-0 flex-1">
        {last && (last.type === 'roll_result' ? last.content : <><strong className="text-lamp-soft">{last.actorName}</strong> {last.content}</>)}
      </span>
      {waiting.length > 0 ? (
        <span className="flex shrink-0 items-center gap-2 text-lamp"><Dices className="size-6" /> Falta o dado de {waiting.join(', ')}</span>
      ) : typing ? (
        <span className="flex shrink-0 items-center gap-2 text-slate-300 italic"><span className="lamp-glow size-3 rounded-full bg-lamp" /> O Mestre está escrevendo</span>
      ) : null}
    </div>
  );
};

const TvTable: React.FC<{ room: RoomStoryInfo; code: string }> = ({ room, code }) => {
  const game = useGameSocket({ campaignId: room.campaignId, tvRoom: code });
  const scene = useSyncedScene(game.state);
  const voice = useVoiceNarrator();
  const [chosen, setChosen] = useState(false);
  const qr = useRequest(`qr:${code}`, () => api<{ joinUrl: string; qrDataUrl: string }>(`/api/rooms/${encodeURIComponent(code)}/qrcode`));
  useTableSound(chosen ? scene.state : null, true, game.state?.comfortPause);

  // Mantém a TV acesa durante a partida, quando o navegador permite.
  useEffect(() => {
    const nav = navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<unknown> } };
    const keep = () => void (document.visibilityState === 'visible' && nav.wakeLock?.request('screen').catch(() => {}));
    keep();
    document.addEventListener('visibilitychange', keep);
    return () => document.removeEventListener('visibilitychange', keep);
  }, [chosen]);

  const state = scene.state ?? game.state;
  if (!state) return <div className="grid min-h-dvh place-items-center font-display text-3xl" role="status">{game.errorMsg ?? 'Acendendo a lamparina…'}</div>;

  const cover = room.story?.coverScene ?? sceneForTheme(room.theme);
  const begin = (sound: boolean) => {
    voice.setEnabled(sound);
    setChosen(true);
    void document.documentElement.requestFullscreen?.().catch(() => {});
  };
  if (!chosen) {
    return (
      <div className="relative grid min-h-dvh place-items-center overflow-hidden px-6 text-center">
        <CoverArt scene={cover} imageUrl={room.story?.coverImageUrl} className="absolute inset-0 size-full opacity-35" />
        <div className="relative max-w-2xl">
          <h1 className="text-[clamp(2.5rem,5vw,5rem)] leading-none">{state.campaign.title}</h1>
          <p className="mt-5 text-xl text-slate-200">Com o som na TV, os celulares da mesa ficam em silêncio.</p>
          <div className="mt-8 flex flex-wrap justify-center gap-4">
            <button type="button" autoFocus onClick={() => begin(true)} className="btn btn-primary min-h-16 px-8 !text-xl"><Volume2 className="size-6" /> Com som</button>
            <button type="button" onClick={() => begin(false)} className="btn btn-quiet min-h-16 px-8 !text-xl"><VolumeX className="size-6" /> Só imagem</button>
          </div>
        </div>
      </div>
    );
  }

  if (game.state?.comfortPause) return <ComfortPause />;

  const writing = draftFor(game.draft, state.events);
  const narration = [...state.events].reverse().find((e) => e.type === 'narration');
  const fight = state.combat?.active ? state.combat : undefined;
  const turn = fight?.initiativeOrder[fight.currentTurnIndex];
  const next = fight ? [1, 2, 3].map((n) => fight.initiativeOrder[(fight.currentTurnIndex + n) % fight.initiativeOrder.length]).filter((e, i, all) => e.tokenId !== turn?.tokenId && all.findIndex((o) => o.tokenId === e.tokenId) === i) : [];
  const tight = Boolean(fight) || state.characters.length > 5;
  const image = state.campaign.sceneImageUrl;

  return (
    <div className="grid h-dvh grid-cols-[minmax(0,1fr)_clamp(18rem,28vw,34rem)] gap-[2vw] overflow-hidden p-[2vw]">
      <main className="flex min-h-0 flex-col">
        <div className="relative h-[46%] shrink-0 overflow-hidden rounded-2xl bg-raised">
          <CoverArt scene={cover} className="absolute inset-0 size-full" />
          {image && <img key={image} src={image} alt="" className="absolute inset-0 size-full object-cover" />}
          <h1 className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-night to-transparent px-6 pt-16 pb-4 text-[clamp(1.75rem,2.8vw,3.25rem)] leading-tight">{state.campaign.currentScene}</h1>
        </div>
        <div className="mt-[1.5vw] flex min-h-0 flex-1 flex-col">
          <TvStory id={writing ? 'rascunho' : narration?.id} growing={Boolean(writing)} text={writing ?? narration?.content ?? (state.campaign.phase === 'active' ? 'O Mestre espera o primeiro movimento.' : 'A história começa quando o anfitrião der a largada.')} />
          <TvNow state={state} typing={game.gmTyping || scene.preparing} />
        </div>
      </main>

      <aside className="flex min-h-0 flex-col gap-[1.2vw]">
        {fight && (
          <section>
            <p className="mb-2 flex items-baseline justify-between font-display text-[clamp(1.25rem,1.7vw,2rem)] font-semibold"><span>Vez de {turn?.name}</span><span className="text-ember">Rodada {fight.round}</span></p>
            <TacticalMap tacticalMap={state.tacticalMap} combat={fight} boardOnly />
            {next.length > 0 && <p className="mt-2 truncate text-[clamp(0.9rem,1vw,1.2rem)] text-slate-300">Depois: {next.map((e) => e.name).join(', ')}</p>}
          </section>
        )}
        <ul className={`grid min-h-0 flex-1 content-start gap-[0.7vw] overflow-hidden p-0.5 ${tight ? 'grid-cols-2' : ''}`} aria-label="Grupo">
          {state.characters.map((c) => (
            <li key={c.id} className={`flex min-w-0 items-center rounded-xl bg-panel ${tight ? 'gap-2.5 p-2.5' : 'gap-4 p-3'} ${turn?.characterId === c.id || (turn && turn.playerId === c.playerId) ? 'outline-2 outline-lamp' : ''}`}>
              <Portrait name={c.name} url={c.portraitUrl} color={c.avatarColor} className={`${tight ? 'size-10 text-base' : 'size-[clamp(3rem,4.5vw,5.5rem)] text-2xl'} rounded-lg`} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[clamp(1rem,1.3vw,1.6rem)] font-semibold">{c.name}</p>
                <div className="mt-1 flex items-center gap-2 text-[clamp(0.9rem,1vw,1.2rem)] tabular-nums">
                  <Heart className="size-4 shrink-0 fill-current text-ember" aria-hidden="true" />
                  <span className="h-2 flex-1 overflow-hidden rounded-full bg-line"><span className="block h-full rounded-full bg-ember" style={{ width: `${Math.max(0, Math.min(100, (c.hpCurrent / c.hpMax) * 100))}%` }} /></span>
                  <span>{c.hpCurrent}/{c.hpMax}</span>
                </div>
                {c.conditions.length > 0 && <p className="mt-1 truncate text-sm text-rose-300">{c.conditions.join(', ')}</p>}
              </div>
            </li>
          ))}
        </ul>
        <footer className="flex items-center gap-4">
          {qr.data && !fight && <img src={qr.data.qrDataUrl} alt={`QR Code para entrar na sala ${code}`} className="w-[clamp(6rem,9vw,11rem)] rounded-lg" />}
          <div className="min-w-0 flex-1">
            <p className="text-[clamp(0.9rem,1vw,1.2rem)] text-slate-300">{fight ? 'Sala' : 'Entre pelo celular'}</p>
            <p className="font-display text-[clamp(1.5rem,2.4vw,3rem)] leading-none font-semibold tracking-[0.15em] text-lamp">{code}</p>
          </div>
          {!game.connected && <WifiOff className="size-6 text-ember" aria-label="Reconectando" />}
          <button type="button" aria-label={voice.enabled ? 'Silenciar a TV' : 'Ligar o som da TV'} onClick={() => voice.setEnabled(!voice.enabled)} className="grid size-12 place-items-center rounded-lg text-slate-400 hover:text-white">{voice.enabled ? <Volume2 className="size-6 text-lamp" /> : <VolumeX className="size-6" />}</button>
          <button type="button" aria-label="Tela cheia" onClick={() => void document.documentElement.requestFullscreen?.().catch(() => {})} className="grid size-12 place-items-center rounded-lg text-slate-400 hover:text-white"><Maximize className="size-6" /></button>
        </footer>
      </aside>
    </div>
  );
};

const TvRoom: React.FC<{ code: string }> = ({ code }) => {
  const room = useRequest(`room:${code}`, () => api<RoomStoryInfo>(`/api/rooms/${encodeURIComponent(code)}/story`));
  if (room.error) return <TvCode failed={`Sala ${code}: ${room.error}`} />;
  return room.data ? <TvTable room={room.data} code={code} /> : <div className="grid min-h-dvh place-items-center text-slate-400" role="status">Abrindo a mesa…</div>;
};

/** A mesa na TV: cena, mapa, grupo e código de entrada. Só assiste e nunca recebe segredo de ninguém. */
export const TvPage: React.FC<{ roomCode?: string }> = ({ roomCode }) => (roomCode ? <TvRoom code={roomCode.toUpperCase()} /> : <TvCode />);
