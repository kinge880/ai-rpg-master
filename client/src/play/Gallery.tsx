import React, { useState } from 'react';
import type { GalleryScene } from '@rpg/shared';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api } from '../lib/api';
import { Dialog, Notice } from '../lib/ui';
import { useRequest } from '../lib/useRequest';

const caption = (scene: GalleryScene) => scene.chapter ?? (scene.heroes.length ? scene.heroes.join(', ') : 'Cena');

/** As imagens da aventura, da mais nova para a mais antiga. `current`: muda quando uma imagem nova chega. */
export const Gallery: React.FC<{ roomCode: string; current?: string }> = ({ roomCode, current }) => {
  const { data, error, loading, reload } = useRequest(`${roomCode}|${current ?? ''}`, () => api<GalleryScene[]>(`/api/rooms/${encodeURIComponent(roomCode)}/galeria`));
  const [openId, setOpenId] = useState<string>();
  /** Um arquivo apagado do PC não deixa um quadro vazio. */
  const [broken, setBroken] = useState<string[]>([]);
  if (error) return <Notice tone="error">{error} <button type="button" onClick={reload} className="btn btn-ghost">Tentar de novo</button></Notice>;
  if (loading && !data) return <p role="status" className="text-slate-300">Buscando as imagens…</p>;

  const scenes = [...(data ?? [])].reverse().filter((s) => !broken.includes(s.image));
  const at = scenes.findIndex((s) => s.id === openId);
  const open = scenes[at];
  if (scenes.length === 0) return <p className="text-slate-300">As imagens das cenas ficam guardadas aqui, conforme a história anda.</p>;
  return (
    <>
      <ul className="grid grid-cols-2 gap-3">
        {scenes.map((s) => (
          <li key={s.id}>
            <button type="button" onClick={() => setOpenId(s.id)} className="block w-full text-left">
              <img src={s.image} alt={s.text.slice(0, 120)} loading="lazy" onError={() => setBroken((b) => [...b, s.image])} className="aspect-[4/3] w-full rounded-lg bg-raised object-cover" />
              <span className="mt-1 block truncate text-sm text-slate-300">{caption(s)}</span>
            </button>
          </li>
        ))}
      </ul>
      {open && (
        <Dialog title={caption(open)} onClose={() => setOpenId(undefined)}>
          <img src={open.image} alt="" className="w-full rounded-lg bg-raised" />
          <div className="mt-2 flex items-center justify-between">
            <button type="button" disabled={at === scenes.length - 1} onClick={() => setOpenId(scenes[at + 1].id)} className="btn btn-ghost px-3"><ChevronLeft className="size-5" /> Antes</button>
            <span className="text-sm text-slate-400">{scenes.length - at} de {scenes.length}</span>
            <button type="button" disabled={at === 0} onClick={() => setOpenId(scenes[at - 1].id)} className="btn btn-ghost px-3">Depois <ChevronRight className="size-5" /></button>
          </div>
          <p className="mt-3 font-story whitespace-pre-line text-slate-200">{open.text}</p>
        </Dialog>
      )}
    </>
  );
};
