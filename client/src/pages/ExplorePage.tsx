import React from 'react';
import { Feather, Heart, Search } from 'lucide-react';
import { STORY_GENRES, STORY_LENGTHS, type PublicStory } from '@rpg/shared';
import { api } from '../lib/api';
import { useProfile } from '../lib/profile';
import { Link, useRouter } from '../lib/router';
import { Notice } from '../lib/ui';
import { useRequest } from '../lib/useRequest';
import { genreLabel, StoryCard } from '../story/StoryCard';

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export const ExplorePage: React.FC = () => {
  const { query, navigate } = useRouter();
  const library = useRequest('library', () => api<PublicStory[]>('/api/library'));
  const genre = query.get('genero');
  const length = query.get('duracao');
  const search = query.get('busca') ?? '';
  const onlyFavorites = query.get('favoritas') === '1';
  const { favorites } = useProfile();

  const setFilter = (key: string, value: string | null) => {
    const next = new URLSearchParams(query);
    if (value) next.set(key, value);
    else next.delete(key);
    const qs = next.toString();
    navigate(qs ? `/explorar?${qs}` : '/explorar', { replace: true });
  };

  const needle = plain(search.trim());
  const results = (library.data ?? []).filter(
    (s) =>
      (!genre || s.genre === genre) &&
      (!onlyFavorites || favorites.includes(s.id)) &&
      (!length || s.length === length) &&
      (!needle ||
        plain([s.title, s.tagline, s.premise, s.tone, genreLabel(s.genre), ...s.tags, ...s.characters.map((c) => c.name)].join(' ')).includes(needle))
  );

  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
      <h1 className="text-4xl sm:text-5xl">Explorar histórias</h1>
      <div className="relative mt-6 max-w-xl">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-slate-400" aria-hidden="true" />
        <input
          type="search"
          aria-label="Buscar histórias"
          value={search}
          onChange={(e) => setFilter('busca', e.target.value)}
          placeholder="Título, personagem ou assunto"
          className="field pl-11"
        />
      </div>

      <div role="group" aria-label="Gênero" className="rail rail-bleed mt-5 !gap-2">
        <button type="button" aria-pressed={!genre} onClick={() => setFilter('genero', null)} className="chip">Todos</button>
        {STORY_GENRES.map((g) => (
          <button key={g.id} type="button" aria-pressed={genre === g.id} onClick={() => setFilter('genero', genre === g.id ? null : g.id)} className="chip">{g.label}</button>
        ))}
      </div>
      <div role="group" aria-label="Duração" className="rail rail-bleed mt-2 !gap-2">
        <button type="button" aria-pressed={onlyFavorites} onClick={() => setFilter('favoritas', onlyFavorites ? null : '1')} className="chip"><Heart className="size-4" /> Favoritas</button>
        {STORY_LENGTHS.map((l) => (
          <button key={l.id} type="button" aria-pressed={length === l.id} onClick={() => setFilter('duracao', length === l.id ? null : l.id)} className="chip">{l.label}</button>
        ))}
      </div>

      {library.error && <div className="mt-8"><Notice tone="error">{library.error}</Notice></div>}
      {library.data && (
        <p className="mt-8 text-sm text-slate-400" aria-live="polite">
          {results.length === 1 ? '1 história' : `${results.length} histórias`}
        </p>
      )}
      <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-9 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {results.map((s) => <StoryCard key={s.id} story={s} />)}
      </div>
      {library.data && results.length === 0 && onlyFavorites && <p className="text-slate-300">{favorites.length > 0 ? 'Nenhuma favorita combina com estes filtros.' : 'Toque no coração de uma história para guardá-la aqui.'}</p>}
      {library.data && results.length === 0 && !onlyFavorites && (
        <div className="rounded-2xl border border-line bg-panel p-8">
          <h2 className="text-2xl">Essa história ainda não foi escrita</h2>
          <p className="mt-2 text-slate-300">Conte a ideia em uma frase e a IA prepara o resto com você.</p>
          <Link to={`/criar${search ? `?ideia=${encodeURIComponent(search)}` : ''}`} className="btn btn-primary mt-5">
            <Feather className="size-4" /> Criar esta história
          </Link>
        </div>
      )}
    </div>
  );
};
