import React, { useState } from 'react';
import { Feather, HelpCircle, KeyRound, Play, Zap } from 'lucide-react';
import { STORY_GENRES, type PublicStory, type RoomStoryInfo } from '@rpg/shared';
import { api, ApiError } from '../lib/api';
import { joinedRoomCodes } from '../lib/rooms';
import { useProfile } from '../lib/profile';
import { Link } from '../lib/router';
import { Notice, Rail } from '../lib/ui';
import { useRequest } from '../lib/useRequest';
import { CoverArt, sceneForTheme } from '../story/CoverArt';
import { JoinDialog } from '../story/JoinDialog';
import { QuickGame } from '../story/QuickGame';
import { genreLabel, StoryCard } from '../story/StoryCard';

/** Uma história diferente em destaque por dia, igual para todos na mesa. */
const featuredOfTheDay = (stories: PublicStory[]): PublicStory => stories[Math.floor(Date.now() / 86_400_000) % stories.length];

export const loadJoinedRooms = async (): Promise<RoomStoryInfo[]> => {
  const rooms = await Promise.all(
    joinedRoomCodes().map((code) => api<RoomStoryInfo>(`/api/rooms/${code}/story`).catch((err) => {
      // Mesa apagada some da lista; servidor fora do ar é erro, não lista vazia.
      if (err instanceof ApiError && err.status === 404) return undefined;
      throw err;
    }))
  );
  return rooms.filter((r) => r !== undefined);
};

export const RoomTile: React.FC<{ room: RoomStoryInfo; className?: string }> = ({ room, className = '' }) => (
  <Link to={`/play/${room.roomCode}`} className={`group flex items-center gap-4 rounded-xl border border-line bg-panel p-3 pr-5 hover:bg-raised ${className}`}>
    <CoverArt
      scene={room.story?.coverScene ?? sceneForTheme(room.theme)}
      imageUrl={room.story?.coverImageUrl}
      className="h-20 w-16 shrink-0 rounded-lg"
    />
    <span className="min-w-0 flex-1">
      <span className="line-clamp-2 font-display text-xl leading-tight font-semibold">{room.title}</span>
      <span className="mt-1 block text-sm text-slate-400">
        {room.mode === 'story' ? 'Modo história' : 'Modo RPG'}, sala {room.roomCode}
      </span>
    </span>
    <Play className="size-5 shrink-0 text-lamp" aria-hidden="true" />
  </Link>
);

const Section: React.FC<{ title: string; to?: string; children: React.ReactNode }> = ({ title, to, children }) => (
  <section className="mt-10 sm:mt-14">
    <div className="mb-5 flex items-baseline justify-between gap-4">
      <h2 className="text-3xl">{title}</h2>
      {to && <Link to={to} className="-my-3 shrink-0 py-3 text-sm font-semibold text-lamp hover:text-lamp-soft">Ver todas</Link>}
    </div>
    {children}
  </section>
);

export const HomePage: React.FC = () => {
  const library = useRequest('library', () => api<PublicStory[]>('/api/library'));
  const rooms = useRequest('joined', loadJoinedRooms);
  const stories = library.data ?? [];
  const { favorites } = useProfile();
  const loved = favorites.flatMap((id) => stories.find((s) => s.id === id) ?? []);
  const [open, setOpen] = useState<'rapido' | 'codigo'>();
  const featured = stories.length > 0 ? featuredOfTheDay(stories.filter((s) => s.source === 'catalogo')) : undefined;
  const mine = stories.filter((s) => s.source === 'criada');
  const short = stories.filter((s) => s.length === 'curta' && s.id !== featured?.id);
  const long = stories.filter((s) => s.length !== 'curta' && s.id !== featured?.id);

  const voices = stories.flatMap((story) => {
    const character = story.characters.find((c) => c.line);
    return character ? [{ story, character }] : [];
  });

  return (
    <>
      {featured ? (
        <section className="relative isolate flex min-h-[28rem] items-end overflow-hidden lg:min-h-[38rem]">
          <CoverArt scene={featured.coverScene} imageUrl={featured.coverImageUrl} alive className="absolute inset-y-0 right-0 -z-10 h-full w-full lg:w-[68%]" />
          <div className="absolute inset-0 -z-10 bg-gradient-to-t from-night via-night/60 to-transparent lg:via-night/10 lg:via-40%" />
          <div className="absolute inset-y-0 left-[32%] -z-10 hidden w-[30%] bg-gradient-to-r from-night to-transparent lg:block" />
          <div className="mx-auto w-full max-w-7xl px-4 pb-8 sm:px-6 lg:pb-12">
            <p className="text-sm font-semibold text-lamp-soft">História de hoje</p>
            <h1 className="mt-2 max-w-3xl text-5xl leading-[0.95] text-white sm:text-7xl">{featured.title}</h1>
            <p className="mt-4 max-w-xl font-story text-lg text-slate-100">{featured.tagline}</p>
            <div className="mt-7 flex flex-wrap gap-3">
              <Link to={`/historia/${featured.id}`} className="btn btn-primary px-6 text-base">
                <Play className="size-5 fill-current" /> Conhecer e jogar
              </Link>
              <Link to="/criar" className="btn border border-white/40 bg-night/50 px-6 text-base text-white hover:bg-night/80">
                <Feather className="size-5" /> Criar a minha
              </Link>
            </div>
          </div>
        </section>
      ) : (
        <div className="h-[28rem] bg-panel" aria-busy={library.loading} />
      )}

      <div className="mx-auto max-w-7xl px-4 pb-20 sm:px-6">
        {library.error && (
          <div className="mt-8">
            <Notice tone="error">
              {library.error} <button type="button" onClick={library.reload} className="ml-2 font-semibold underline">Tentar de novo</button>
            </Notice>
          </div>
        )}

        <div className="mt-6 grid grid-cols-3 gap-2 sm:gap-4">
          <button type="button" onClick={() => setOpen('rapido')} className="shortcut"><Zap className="size-6 text-lamp" /> Jogo rápido</button>
          <button type="button" onClick={() => setOpen('codigo')} className="shortcut"><KeyRound className="size-6 text-lamp" /> Entrar na mesa</button>
          <Link to="/como-jogar" className="shortcut"><HelpCircle className="size-6 text-lamp" /> Como jogar</Link>
        </div>
        {open === 'rapido' && <QuickGame onClose={() => setOpen(undefined)} />}
        {open === 'codigo' && <JoinDialog onClose={() => setOpen(undefined)} />}

        {rooms.data && rooms.data.length > 0 && (
          <Section title="Continue de onde parou" to="/mesas">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {rooms.data.slice(0, 3).map((room) => <RoomTile key={room.roomCode} room={room} />)}
            </div>
          </Section>
        )}

        {loved.length > 0 && (
          <Section title="Suas favoritas" to="/explorar?favoritas=1">
            <Rail label="Suas favoritas">{loved.map((s) => <StoryCard key={s.id} story={s} className="w-40 sm:w-52" />)}</Rail>
          </Section>
        )}

        {mine.length > 0 && (
          <Section title="Escritas por você">
            <Rail label="Escritas por você">{mine.map((s) => <StoryCard key={s.id} story={s} className="w-40 sm:w-52" />)}</Rail>
          </Section>
        )}

        {short.length > 0 && (
          <Section title="Para terminar hoje à noite" to="/explorar?duracao=curta">
            <Rail label="Para terminar hoje à noite">{short.map((s) => <StoryCard key={s.id} story={s} className="w-40 sm:w-52" />)}</Rail>
          </Section>
        )}

        {voices.length > 0 && (
          <Section title="Gente que você vai conhecer">
            <Rail label="Gente que você vai conhecer">
              {voices.map(({ story, character }) => (
                <Link key={story.id} to={`/historia/${story.id}`} className="group relative isolate flex h-72 w-64 shrink-0 flex-col justify-end overflow-hidden rounded-xl p-5 sm:w-72">
                  <CoverArt scene={story.coverScene} imageUrl={story.coverImageUrl} className="cover-fade absolute inset-0 -z-10 size-full opacity-60 transition-transform duration-500 group-hover:scale-105" />
                  <span className="font-story text-lg leading-snug text-white italic">“{character.line}”</span>
                  <span className="mt-3 font-display text-xl leading-tight font-semibold text-lamp-soft">{character.name}</span>
                  <span className="text-sm text-slate-300">{character.role}, em {story.title}</span>
                </Link>
              ))}
            </Rail>
          </Section>
        )}

        {long.length > 0 && (
          <Section title="Para muitas noites">
            <Rail label="Para muitas noites">{long.map((s) => <StoryCard key={s.id} story={s} className="w-40 sm:w-52" />)}</Rail>
          </Section>
        )}

        <Section title="Escolha pelo clima">
          <div className="flex flex-wrap gap-2.5">
            {STORY_GENRES.map((g) => (
              <Link key={g.id} to={`/explorar?genero=${g.id}`} className="chip min-h-11 px-5">{genreLabel(g.id)}</Link>
            ))}
          </div>
        </Section>
      </div>
    </>
  );
};
