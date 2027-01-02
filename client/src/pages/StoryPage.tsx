import React, { useState } from 'react';
import { BookOpenText, Dices, Download, Pencil, Play, Trash2, User, Users } from 'lucide-react';
import { archetypesFor, STORY_LENGTHS, type PlayMode, type PublicStory, type StoryTemplate } from '@rpg/shared';
import { api, asHost, errorText } from '../lib/api';
import { getPlayerName, joinRoom, startStory } from '../lib/rooms';
import { Link, useRouter } from '../lib/router';
import { Choice, Dialog, NotFound, Notice } from '../lib/ui';
import { useRequest } from '../lib/useRequest';
import { CoverArt } from '../story/CoverArt';
import { FavoriteButton } from '../story/FavoriteButton';
import { genreLabel } from '../story/StoryCard';

const StartDialog: React.FC<{ story: PublicStory; onClose: () => void }> = ({ story, onClose }) => {
  const { navigate } = useRouter();
  const [mode, setMode] = useState<PlayMode>('rpg');
  const [solo, setSolo] = useState(true);
  const [name, setName] = useState(getPlayerName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const start = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const campaign = await asHost(() => startStory(story.id, mode, solo));
      if (!campaign) return;
      if (solo) navigate(`/play/${await joinRoom(campaign.roomCode, name)}`);
      else navigate(`/admin?mesa=${campaign.id}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title={`Jogar ${story.title}`} onClose={onClose}>
      <form onSubmit={start} className="space-y-6">
        <fieldset className="space-y-2.5">
          <legend className="field-label">Como você quer jogar?</legend>
          <Choice name="mode" checked={mode === 'rpg'} onSelect={() => setMode('rpg')} icon={<Dices className="size-5" />} title="Como RPG" text="Dados decidem os riscos. Tem testes, combate por turnos e evolução." />
          <Choice name="mode" checked={mode === 'story'} onSelect={() => setMode('story')} icon={<BookOpenText className="size-5" />} title="Como história" text="Sem dados. Suas escolhas têm preço, e você também pode escrever trechos da história." />
        </fieldset>
        <fieldset className="grid gap-2.5 sm:grid-cols-2">
          <legend className="field-label">Com quem?</legend>
          <Choice name="party" checked={solo} onSelect={() => setSolo(true)} icon={<User className="size-5" />} title="Só eu" text="Começa agora, neste aparelho." />
          <Choice name="party" checked={!solo} onSelect={() => setSolo(false)} icon={<Users className="size-5" />} title="Com amigos" text="Até 4 pessoas, por QR Code." />
        </fieldset>
        {solo && (
          <div>
            <label htmlFor="start-name" className="field-label">Seu nome</label>
            <input id="start-name" required maxLength={40} autoComplete="nickname" value={name} onChange={(e) => setName(e.target.value)} className="field" />
          </div>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        <div className="sticky bottom-0 -mx-6 -mb-6 border-t border-line bg-panel px-6 py-4">
          <button type="submit" disabled={busy} className="btn btn-primary min-h-12 w-full text-base">
            {busy ? 'Preparando a mesa…' : solo ? 'Escolher meu personagem' : 'Abrir a mesa'}
          </button>
        </div>
      </form>
    </Dialog>
  );
};

/** Arquivo para mandar a um amigo, que importa em Criar. Leva a capa e os segredos, por isso só o anfitrião baixa. */
const exportStory = async (story: PublicStory) => {
  const full = await asHost(() => api<StoryTemplate>(`/api/admin/library/${story.id}/export`)).catch(() => undefined);
  if (!full) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(full, null, 2)], { type: 'application/json' }));
  link.download = `${story.id}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
};

export const StoryPage: React.FC<{ id: string }> = ({ id }) => {
  const { navigate } = useRouter();
  const { data: story, error, loading } = useRequest(`story:${id}`, () => api<PublicStory>(`/api/library/${encodeURIComponent(id)}`));
  const [starting, setStarting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string>();

  if (loading) return <div className="h-[30rem] bg-panel" aria-busy="true" />;
  if (!story) {
    return <NotFound title="Não achamos esta história" text={error ?? 'Ela pode ter sido excluída.'} />;
  }

  return (
    <article>
      <header className="relative isolate flex min-h-[30rem] items-end overflow-hidden">
        <CoverArt scene={story.coverScene} imageUrl={story.coverImageUrl} alive className="absolute inset-y-0 right-0 -z-10 h-full w-full lg:w-[68%]" />
        <div className="absolute inset-0 -z-10 bg-gradient-to-t from-night via-night/60 to-transparent lg:via-night/10 lg:via-40%" />
        <div className="absolute inset-y-0 left-[32%] -z-10 hidden w-[30%] bg-gradient-to-r from-night to-transparent lg:block" />
        <div className="mx-auto w-full max-w-6xl px-4 pb-10 sm:px-6">
          <h1 className="max-w-3xl text-5xl leading-[0.95] text-white sm:text-7xl">{story.title}</h1>
          <p className="mt-4 max-w-2xl font-story text-lg text-slate-100">{story.tagline}</p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => setStarting(true)} className="btn btn-primary px-7 text-base">
              <Play className="size-5 fill-current" /> Jogar
            </button>
            <FavoriteButton id={story.id} title={story.title} />
            {story.source === 'criada' && (
              <>
                <button type="button" onClick={() => void exportStory(story)} className="btn btn-quiet"><Download className="size-4" /> Baixar</button>
                <Link to={`/criar/${story.id}`} className="btn btn-quiet"><Pencil className="size-4" /> Editar</Link>
                <button type="button" onClick={() => setDeleting(true)} className="btn btn-danger bg-night/60"><Trash2 className="size-4" /> Excluir</button>
              </>
            )}
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-6xl gap-x-16 gap-y-12 px-4 pt-6 pb-20 sm:px-6 lg:grid-cols-[1fr_20rem]">
        <div className="space-y-14">
          <p className="max-w-[62ch] font-story text-lg leading-relaxed text-slate-200">{story.premise}</p>

          {story.characters.length > 0 && (
            <section>
              <h2 className="text-3xl">Quem você vai encontrar</h2>
              <ul className="mt-5 divide-y divide-line border-y border-line">
                {story.characters.map((c) => (
                  <li key={c.name} className="grid gap-x-8 gap-y-2 py-5 sm:grid-cols-[13rem_1fr]">
                    <div>
                      <h3 className="text-xl leading-tight">{c.name}</h3>
                      <p className="text-sm text-slate-400">{c.role}</p>
                    </div>
                    <div>
                      {c.line && <p className="font-story text-slate-100 italic">“{c.line}”</p>}
                      <p className="mt-1.5 text-sm text-slate-300">{c.summary}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {story.heroes.length > 0 && (
            <section>
              <h2 className="text-3xl">Quem você pode ser</h2>
              <p className="mt-1 text-slate-300">Escolha um destes ao começar, ou crie o seu do zero.</p>
              <ul className="mt-5 grid gap-4 sm:grid-cols-3">
                {story.heroes.map((h) => {
                  const arch = archetypesFor(story.roles).find((a) => a.id === h.archetypeId);
                  return (
                    <li key={h.name} className="rounded-xl bg-panel p-5">
                      <h3 className="text-xl leading-tight">{h.name}</h3>
                      <p className="mt-0.5 text-sm text-slate-400">{h.race}, {arch?.name}</p>
                      <p className="mt-3 text-sm text-slate-200">{h.hook}</p>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>

        <aside>
          <dl className="space-y-5 border-t border-line pt-5 text-sm lg:sticky lg:top-24">
            {[
              ['Gênero', genreLabel(story.genre)],
              ['Tom', story.tone],
              ['Duração', STORY_LENGTHS.find((l) => l.id === story.length)?.label],
              ['Assuntos', story.tags.join(', ')],
              ['Cuidados', story.contentLimits],
            ].filter(([, v]) => v).map(([k, v]) => (
              <div key={k}>
                <dt className="text-slate-400">{k}</dt>
                <dd className="mt-0.5 text-base text-slate-100">{v}</dd>
              </div>
            ))}
          </dl>
        </aside>
      </div>

      {starting && <StartDialog story={story} onClose={() => setStarting(false)} />}
      {deleting && (
        <Dialog title="Excluir esta história?" onClose={() => setDeleting(false)}>
          <p className="text-slate-300">“{story.title}” sai da biblioteca e não pode ser recuperada. Mesas que já começaram continuam funcionando.</p>
          {deleteError && <div className="mt-4"><Notice tone="error">{deleteError}</Notice></div>}
          <button
            type="button"
            className="btn btn-danger mt-5 w-full"
            onClick={async () => {
              try {
                const ok = await asHost(() => api(`/api/admin/library/${story.id}`, { method: 'DELETE' }));
                if (ok) navigate('/explorar', { replace: true });
              } catch (err) {
                setDeleteError(errorText(err));
              }
            }}
          >
            Excluir história
          </button>
        </Dialog>
      )}
    </article>
  );
};
