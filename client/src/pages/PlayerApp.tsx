import React, { useEffect, useState } from 'react';
import type { RoomStoryInfo } from '@rpg/shared';
import { api, storage } from '../lib/api';
import { forgetRoom } from '../lib/rooms';
import { trackPlay } from '../lib/profile';
import { Link, useRouter } from '../lib/router';
import { Notice } from '../lib/ui';
import { useRequest } from '../lib/useRequest';
import { useGameSocket } from '../hooks/useGameSocket';
import { PlayerSetup } from '../play/PlayerSetup';
import { PlayTable } from '../play/PlayTable';
import { CoverArt, sceneForTheme } from '../story/CoverArt';
import { JoinForm } from '../story/JoinDialog';

/** Quem vem do endereço comum para o seguro traz a própria chave depois do #. Ela é guardada e some da barra. */
function adoptKey(code: string): string {
  const key = new URLSearchParams(window.location.hash.slice(1)).get('chave');
  if (key) {
    storage.write(`rpg_token_${code}`, key);
    window.history.replaceState(window.history.state, '', window.location.pathname);
  }
  return storage.read(`rpg_token_${code}`);
}

export const PlayerApp: React.FC<{ roomCode: string }> = ({ roomCode }) => {
  const code = roomCode.toUpperCase();
  const { navigate } = useRouter();
  const [token, setToken] = useState(() => adoptKey(code));
  const room = useRequest(`room:${code}`, () => api<RoomStoryInfo>(`/api/rooms/${encodeURIComponent(code)}/story`));
  const game = useGameSocket({ campaignId: room.data?.campaignId, playerToken: token || undefined });

  const [newHero, setNewHero] = useState(false);
  const heroId = game.state?.myCharacter?.id;
  useEffect(() => setNewHero(false), [heroId]);

  useEffect(() => {
    if (game.state) trackPlay(game.state);
  }, [game.state]);

  if (room.error) {
    return (
      <div className="mx-auto max-w-md px-5 py-20">
        <h1 className="text-4xl">Não encontramos a sala {code}</h1>
        <div className="mt-4"><Notice tone="error">{room.error}</Notice></div>
        <div className="mt-5 flex gap-3">
          <button type="button" onClick={room.reload} className="btn btn-primary">Tentar de novo</button>
          <Link to="/" className="btn btn-quiet">Ir para o início</Link>
        </div>
      </div>
    );
  }
  if (!room.data) return <div className="grid min-h-dvh place-items-center text-slate-400" role="status">Abrindo a mesa…</div>;

  const cover = room.data.story?.coverScene ?? sceneForTheme(room.data.theme);

  if (!token) {
    return (
      <div className="grid min-h-dvh md:grid-cols-2">
        <CoverArt scene={cover} imageUrl={room.data.story?.coverImageUrl} className="h-56 w-full md:h-full" />
        <div className="flex flex-col justify-center px-6 py-10 md:px-14">
          <h1 className="text-4xl leading-none sm:text-5xl">{room.data.title}</h1>
          <p className="mt-4 max-w-[50ch] font-story text-slate-200">{room.data.premise}</p>
          <div className="mt-8 max-w-sm"><JoinForm roomCode={code} onJoined={() => setToken(storage.read(`rpg_token_${code}`))} /></div>
        </div>
      </div>
    );
  }

  if (game.closed) {
    return (
      <div className="mx-auto max-w-md px-5 py-20">
        <h1 className="text-4xl">Esta mesa foi encerrada</h1>
        <p className="mt-4 text-slate-300">{game.closed}</p>
        <Link to="/" className="btn btn-primary mt-5">Ir para o início</Link>
      </div>
    );
  }

  if (game.lost) {
    return (
      <div className="mx-auto max-w-md px-5 py-20">
        <h1 className="text-4xl">Não achamos o seu lugar nesta mesa</h1>
        <p className="mt-4 text-slate-300">A chave guardada neste aparelho não vale mais. Entre de novo com o seu nome para ganhar outro lugar.</p>
        <button type="button" onClick={() => { forgetRoom(code); setToken(''); }} className="btn btn-primary mt-5">Entrar de novo</button>
      </div>
    );
  }

  if (!game.state) {
    return (
      <div className="grid min-h-dvh place-items-center px-6 text-center" role="status">
        <div>
          <p className="font-display text-2xl font-semibold">Acendendo a lamparina…</p>
          {game.errorMsg && <p className="mt-2 text-ember">{game.errorMsg}</p>}
        </div>
      </div>
    );
  }

  const leave = () => navigate('/mesas');
  if (!game.state.myCharacter || newHero) {
    return (
      <PlayerSetup
        campaign={game.state.campaign}
        room={room.data}
        taken={game.state.characters.map((c) => c.name)}
        error={game.errorMsg}
        onCreate={game.createCharacter}
        onLeave={newHero ? () => setNewHero(false) : leave}
      />
    );
  }
  return (
    <PlayTable
      state={game.state}
      cover={cover}
      connected={game.connected}
      gmTyping={game.gmTyping}
      draft={game.draft}
      lastRoll={game.lastRoll}
      errorMsg={game.errorMsg}
      returned={game.returned}
      actions={game}
      onLeave={leave}
      onNewHero={() => setNewHero(true)}
    />
  );
};
