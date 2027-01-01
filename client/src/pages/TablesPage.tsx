import React, { useState } from 'react';
import { KeyRound, MonitorPlay } from 'lucide-react';
import { forgetRoom } from '../lib/rooms';
import { Link } from '../lib/router';
import { Notice } from '../lib/ui';
import { useRequest } from '../lib/useRequest';
import { JoinDialog } from '../story/JoinDialog';
import { loadJoinedRooms, RoomTile } from './HomePage';

export const TablesPage: React.FC = () => {
  const rooms = useRequest('joined', loadJoinedRooms);
  const [joining, setJoining] = useState(false);
  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
      <h1 className="text-4xl sm:text-5xl">Minhas mesas</h1>
      <p className="mt-2 text-slate-300">As histórias em que você já entrou neste aparelho.</p>
      <ul className="mt-8 grid gap-4 md:grid-cols-2">
        {rooms.data?.map((room) => (
          <li key={room.roomCode}>
            <RoomTile room={room} />
            <button
              type="button"
              onClick={() => {
                if (!window.confirm(`Tirar "${room.title}" desta lista? Para voltar ao mesmo personagem você vai precisar deste aparelho; depois de tirar, entrar de novo cria outro jogador.`)) return;
                forgetRoom(room.roomCode);
                rooms.reload();
              }}
              className="mt-1 min-h-11 px-2 text-sm text-slate-400 hover:text-slate-100"
            >
              Tirar da lista
            </button>
          </li>
        ))}
      </ul>
      {rooms.error && <Notice tone="error">{rooms.error} <button type="button" onClick={rooms.reload} className="ml-2 font-semibold underline">Tentar de novo</button></Notice>}
      {rooms.data?.length === 0 && (
        <div className="rounded-2xl border border-line bg-panel p-8">
          <h2 className="text-2xl">Nenhuma história em andamento</h2>
          <p className="mt-2 text-slate-300">Comece uma sozinho agora, ou entre na mesa de um amigo com o código da sala.</p>
          <Link to="/explorar" className="btn btn-primary mt-5">Escolher uma história</Link>
        </div>
      )}
      <div className="mt-8 flex flex-wrap gap-3">
        <button type="button" onClick={() => setJoining(true)} className="btn btn-quiet"><KeyRound className="size-4" /> Entrar com código</button>
        <Link to="/admin" className="btn btn-quiet"><MonitorPlay className="size-4" /> Mesas que eu conduzo</Link>
      </div>
      {joining && <JoinDialog onClose={() => setJoining(false)} />}
    </div>
  );
};
