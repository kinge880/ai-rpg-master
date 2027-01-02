import React, { useState } from 'react';
import { ImagePlus, Plus, Sparkles, Trash2, Upload } from 'lucide-react';
import {
  ARCHETYPES, archetypesFor, readRoles, COVER_SCENES, STORY_GENRES, STORY_LENGTHS, VISUAL_STYLES,
  type CoverScene, type StoryHero, type StoryNpc, type StoryTemplate,
} from '@rpg/shared';
import { api, ApiError, asHost, errorText, hostFetch, storage } from '../lib/api';
import { STORY_SPARKS } from '../lib/names';
import { earn } from '../lib/profile';
import { Link, useRouter } from '../lib/router';
import { Notice } from '../lib/ui';
import { useRequest } from '../lib/useRequest';
import { CoverArt } from '../story/CoverArt';

type Draft = Omit<StoryTemplate, 'id' | 'source' | 'updatedAt'>;
const DRAFT_KEY = 'rpg_story_draft';

const EMPTY: Draft = {
  title: '', tagline: '', genre: 'fantasia', tone: '', tags: [], length: 'media', coverScene: 'castelo', premise: '', contentLimits: '',
  openingScene: '', openingNarration: '', imagePrompt: '', objectives: [], suggestedActions: [], characters: [], heroes: [], questions: [],
  mapNodes: [], worldBible: '',
};

const SCENE_LABEL: Record<CoverScene, string> = {
  farol: 'Farol', castelo: 'Castelo', estacao: 'Estação espacial', sertao: 'Sertão', cidade: 'Cidade à noite', baile: 'Baile', mata: 'Mata', trem: 'Trem',
  masmorra: 'Masmorra', escola: 'Escola de magia', loja: 'Loja na madrugada', mar: 'Mar e navio', neve: 'Neve', deserto: 'Deserto',
};

const Field: React.FC<{ id: string; label: string; hint?: string; children: React.ReactNode }> = ({ id, label, hint, children }) => (
  <div>
    <label htmlFor={id} className="field-label">{label}</label>
    {children}
    {hint && <p className="field-hint">{hint}</p>}
  </div>
);

const Group: React.FC<{ title: string; text: string; children: React.ReactNode }> = ({ title, text, children }) => (
  <section className="grid gap-x-12 gap-y-5 border-t border-line pt-8 lg:grid-cols-[15rem_1fr]">
    <div>
      <h2 className="text-2xl">{title}</h2>
      <p className="mt-1 text-sm text-slate-400">{text}</p>
    </div>
    <div className="space-y-5">{children}</div>
  </section>
);

const lines = (value: string) => value.split('\n');

const records = <T,>(list: T[]): T[] => (Array.isArray(list) ? list.filter((x) => x && typeof x === 'object') : []);
const words = (list: string[]): string[] => (Array.isArray(list) ? list.filter((x) => typeof x === 'string') : []);

/** Arquivo mexido à mão ou rascunho antigo: um item torto derrubaria o editor toda vez que ele abrisse. */
const tidy = (d: Draft): Draft => ({
  ...d,
  genre: STORY_GENRES.some((g) => g.id === d.genre) ? d.genre : EMPTY.genre,
  length: STORY_LENGTHS.some((l) => l.id === d.length) ? d.length : EMPTY.length,
  coverScene: COVER_SCENES.includes(d.coverScene) ? d.coverScene : EMPTY.coverScene,
  characters: records(d.characters),
  heroes: records(d.heroes),
  questions: records(d.questions),
  mapNodes: records(d.mapNodes),
  tags: words(d.tags),
  objectives: words(d.objectives),
  suggestedActions: words(d.suggestedActions),
  roles: readRoles(d.roles),
});

/** Só aceita campos conhecidos e do tipo certo; o servidor confere de novo ao salvar. */
const importStory = (raw: unknown): Draft => {
  const source = raw as Record<string, unknown> | null;
  if (!source || typeof source.title !== 'string' || typeof source.premise !== 'string') throw new Error('formato');
  const known = Object.entries({ ...EMPTY, visualStyle: '' }).filter(([k, v]) => typeof source[k] === typeof v && Array.isArray(source[k]) === Array.isArray(v));
  return tidy({ ...EMPTY, ...Object.fromEntries(known.map(([k]) => [k, source[k]])), roles: readRoles(source.roles) });
};

const DRAFT_NOTE = 'Aventura importada. Confira os segredos e a primeira cena antes de salvar.';

/** Uma história baixada daqui volta inteira, com a capa; texto e PDF são adaptados pela IA. */
const readFile = async (file: File): Promise<{ draft: Draft; note: string } | undefined> => {
  if (/\.json$/i.test(file.name)) {
    let raw: Record<string, unknown>;
    let draft: Draft;
    try {
      raw = JSON.parse(await file.text());
      draft = importStory(raw);
    } catch {
      throw new Error('Este arquivo não é uma história baixada daqui.');
    }
    const data = raw.coverImageData;
    const cover = typeof data === 'string' ? await asHost(() => api<{ url: string }>('/api/admin/library/cover-file', { method: 'POST', body: { data } })).catch(() => undefined) : undefined;
    return { draft: { ...draft, coverImageUrl: cover?.url }, note: 'História importada. Confira e salve para colocar na sua biblioteca.' };
  }
  const pdf = /\.pdf$/i.test(file.name);
  const body = pdf ? file : JSON.stringify({ text: await file.text() });
  const res = await asHost(async () => {
    const r = await hostFetch('/api/admin/library/import', { method: 'POST', body, headers: { 'Content-Type': pdf ? 'application/pdf' : 'application/json' } });
    const json = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError(json.error || 'Não foi possível ler este arquivo.', r.status);
    return json as { story: StoryTemplate; generatedBy: string; cut: boolean };
  });
  if (!res) return undefined;
  const note = res.generatedBy === 'offline' ? 'Nenhuma IA está configurada, então o texto foi para os segredos do Mestre, até o limite de 6.000 letras. Complete os outros campos.' : DRAFT_NOTE;
  return { draft: res.story, note: res.cut ? `${note} O arquivo é muito longo, então o final ficou de fora.` : note };
};

const IdeaStep: React.FC<{ initialIdea: string; onReady: (draft: Draft, note?: string) => void }> = ({ initialIdea, onReady }) => {
  const [idea, setIdea] = useState(initialIdea);
  const [genre, setGenre] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  return (
    <div className="mx-auto max-w-2xl px-4 py-12 sm:px-6 lg:py-20">
      <h1 className="text-5xl leading-none sm:text-6xl">Qual história você quer viver?</h1>
      <p className="mt-4 text-lg text-slate-300">Uma frase basta. A IA escreve a abertura, os personagens e os segredos, e você muda o que quiser antes de jogar.</p>
      <form
        className="mt-8 space-y-5"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(undefined);
          try {
            const res = await asHost(() =>
              api<{ story: StoryTemplate; generatedBy: string }>('/api/admin/library/draft', { method: 'POST', body: { idea, genre: genre || undefined } })
            );
            if (res) {
              onReady(
                res.story,
                res.generatedBy === 'offline'
                  ? 'Nenhuma IA está configurada, então só a sua ideia foi preenchida. Complete os campos ou configure um provedor no painel do anfitrião.'
                  : undefined
              );
            }
          } catch (err) {
            setError(errorText(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field id="idea" label="Sua ideia">
          <textarea id="idea" required rows={4} maxLength={1200} value={idea} onChange={(e) => setIdea(e.target.value)} placeholder="Uma cidade onde o nevoeiro apaga memórias, e alguém está vendendo as que sumiram" className="field font-story text-lg" />
        </Field>
        <div className="flex flex-wrap gap-2">
          {STORY_SPARKS.slice(0, 4).map((s) => <button key={s} type="button" onClick={() => setIdea(s)} className="chip !shrink py-2 text-left">{s}</button>)}
        </div>
        <Field id="idea-genre" label="Gênero">
          <select id="idea-genre" value={genre} onChange={(e) => setGenre(e.target.value)} className="field">
            <option value="">A IA escolhe</option>
            {STORY_GENRES.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
          </select>
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex flex-wrap gap-3">
          <button type="submit" disabled={busy} className="btn btn-primary px-6 text-base"><Sparkles className="size-5" /> {busy ? 'Escrevendo…' : 'Escrever com a IA'}</button>
          <button type="button" onClick={() => onReady({ ...EMPTY, premise: idea })} className="btn btn-ghost">Escrever eu mesmo</button>
          <label className="btn btn-ghost cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-lamp">
            <Upload className="size-4" /> Importar arquivo
            <input
              type="file"
              accept=".json,.pdf,.txt,.md"
              disabled={busy}
              className="sr-only"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                setBusy(true);
                setError(undefined);
                try {
                  const read = await readFile(file);
                  if (read) onReady(read.draft, read.note);
                } catch (err) {
                  setError(errorText(err));
                } finally {
                  setBusy(false);
                }
              }}
            />
          </label>
        </div>
        <p className="text-sm text-slate-400">Dá para importar uma história baixada daqui ou uma aventura em PDF ou texto.</p>
        {busy && <p role="status" className="text-sm text-slate-400">A IA está preparando personagens, lugares e segredos. Pode levar até um minuto, ou alguns em um arquivo longo.</p>}
      </form>
    </div>
  );
};

const Editor: React.FC<{ initial: Draft; storyId?: string; note?: string; onDiscard: () => void }> = ({ initial, storyId, note, onDiscard }) => {
  const { navigate } = useRouter();
  const [draft, setDraft] = useState<Draft>(initial);
  const [busy, setBusy] = useState<'save' | 'cover'>();
  const [error, setError] = useState<string>();

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((prev) => {
      // As classes foram nomeadas para outro mundo: ao salvar, o servidor pede novas.
      const next = { ...prev, [key]: value, ...(['genre', 'tone', 'premise'].includes(key) ? { roles: undefined } : {}) };
      if (!storyId) storage.write(DRAFT_KEY, JSON.stringify(next));
      return next;
    });
  };
  const patchNpc = (i: number, patch: Partial<StoryNpc>) => set('characters', draft.characters.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const patchHero = (i: number, patch: Partial<StoryHero>) => set('heroes', draft.heroes.map((h, j) => (j === i ? { ...h, ...patch } : h)));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('save');
    setError(undefined);
    try {
      const saved = await asHost(() =>
        api<StoryTemplate>(storyId ? `/api/admin/library/${storyId}` : '/api/admin/library', { method: storyId ? 'PUT' : 'POST', body: draft })
      );
      if (saved) {
        if (!storyId) localStorage.removeItem(DRAFT_KEY);
        earn(['autor']);
        navigate(`/historia/${saved.id}`);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(undefined);
    }
  };

  const generateCover = async () => {
    setBusy('cover');
    setError(undefined);
    try {
      const res = await asHost(() => api<{ url: string }>('/api/admin/library/cover', { method: 'POST', body: { prompt: draft.imagePrompt || draft.premise } }));
      if (res) set('coverImageUrl', res.url);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <form onSubmit={save} className="mx-auto max-w-5xl space-y-10 px-4 pt-10 pb-28 sm:px-6">
      <div>
        <h1 className="text-5xl">{storyId ? 'Editar história' : 'Sua história'}</h1>
        {note && <div className="mt-5"><Notice>{note}</Notice></div>}
      </div>

      <Group title="Capa e gancho" text="O que faz alguém querer jogar.">
        <div className="grid gap-5 sm:grid-cols-[11rem_1fr]">
          <div>
            <CoverArt scene={draft.coverScene} imageUrl={draft.coverImageUrl} className="aspect-[3/4] w-36 rounded-xl sm:w-full" />
            <button type="button" disabled={busy !== undefined || !(draft.imagePrompt || draft.premise)} onClick={generateCover} className="btn btn-quiet mt-3 w-full"><ImagePlus className="size-4" /> {busy === 'cover' ? 'Gerando…' : 'Capa com IA'}</button>
            {draft.coverImageUrl && <button type="button" onClick={() => set('coverImageUrl', undefined)} className="btn btn-ghost w-full">Usar capa desenhada</button>}
          </div>
          <div className="space-y-5">
            <Field id="title" label="Título"><input id="title" required maxLength={90} value={draft.title} onChange={(e) => set('title', e.target.value)} className="field" /></Field>
            <Field id="tagline" label="Gancho" hint="Uma frase, no cartão da história."><input id="tagline" maxLength={160} value={draft.tagline} onChange={(e) => set('tagline', e.target.value)} className="field" /></Field>
            <div className="grid gap-5 sm:grid-cols-2">
              <Field id="genre" label="Gênero"><select id="genre" value={draft.genre} onChange={(e) => set('genre', e.target.value as Draft['genre'])} className="field">{STORY_GENRES.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}</select></Field>
              <Field id="length" label="Duração"><select id="length" value={draft.length} onChange={(e) => set('length', e.target.value as Draft['length'])} className="field">{STORY_LENGTHS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}</select></Field>
              <Field id="tone" label="Tom"><input id="tone" maxLength={80} value={draft.tone} onChange={(e) => set('tone', e.target.value)} placeholder="Tenso, com humor seco" className="field" /></Field>
              <Field id="scene" label="Desenho da capa"><select id="scene" value={draft.coverScene} onChange={(e) => set('coverScene', e.target.value as CoverScene)} className="field">{COVER_SCENES.map((c) => <option key={c} value={c}>{SCENE_LABEL[c]}</option>)}</select></Field>
              <Field id="style" label="Estilo das ilustrações"><select id="style" value={draft.visualStyle ?? ''} onChange={(e) => set('visualStyle', e.target.value)} className="field"><option value="">Combina com o tema</option>{VISUAL_STYLES.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</select></Field>
            </div>
          </div>
        </div>
      </Group>

      <Group title="A história" text="O que os jogadores leem.">
        <Field id="premise" label="Premissa" hint="O que todos sabem antes de começar. Sem segredos."><textarea id="premise" required rows={4} maxLength={1200} value={draft.premise} onChange={(e) => set('premise', e.target.value)} className="field font-story" /></Field>
        <Field id="opening-scene" label="Nome da primeira cena"><input id="opening-scene" maxLength={100} value={draft.openingScene} onChange={(e) => set('openingScene', e.target.value)} placeholder="Capítulo I · O cais" className="field" /></Field>
        <Field id="opening" label="Primeira narração" hint="Comece no meio de algo acontecendo e termine com uma pergunta. Em branco, o Mestre improvisa."><textarea id="opening" rows={7} maxLength={3000} value={draft.openingNarration} onChange={(e) => set('openingNarration', e.target.value)} className="field font-story" /></Field>
        <Field id="actions" label="Primeiras ações sugeridas" hint="Até 3, uma por linha."><textarea id="actions" rows={3} value={draft.suggestedActions.join('\n')} onChange={(e) => set('suggestedActions', lines(e.target.value))} className="field" /></Field>
        <Field id="limits" label="Cuidados" hint="Assuntos que o Mestre deve evitar."><input id="limits" maxLength={400} value={draft.contentLimits} onChange={(e) => set('contentLimits', e.target.value)} className="field" /></Field>
      </Group>

      <Group title="Personagens do mundo" text="Cada um tem uma parte visível e um segredo que só o Mestre conhece.">
        {draft.characters.map((c, i) => (
          <fieldset key={i} className="space-y-4 rounded-xl bg-panel p-5">
            <legend className="sr-only">Personagem {i + 1}</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id={`npc-name-${i}`} label="Nome"><input id={`npc-name-${i}`} value={c.name} onChange={(e) => patchNpc(i, { name: e.target.value })} className="field" /></Field>
              <Field id={`npc-role-${i}`} label="Papel"><input id={`npc-role-${i}`} value={c.role} onChange={(e) => patchNpc(i, { role: e.target.value })} className="field" /></Field>
            </div>
            <Field id={`npc-summary-${i}`} label="O que todos veem"><input id={`npc-summary-${i}`} value={c.summary} onChange={(e) => patchNpc(i, { summary: e.target.value })} className="field" /></Field>
            <Field id={`npc-line-${i}`} label="Primeira fala"><input id={`npc-line-${i}`} value={c.line ?? ''} onChange={(e) => patchNpc(i, { line: e.target.value })} className="field font-story" /></Field>
            <Field id={`npc-secret-${i}`} label="Segredo" hint="Só o Mestre sabe."><textarea id={`npc-secret-${i}`} rows={2} value={c.hiddenAgenda ?? ''} onChange={(e) => patchNpc(i, { hiddenAgenda: e.target.value })} className="field" /></Field>
            <button type="button" onClick={() => set('characters', draft.characters.filter((_, j) => j !== i))} className="btn btn-danger"><Trash2 className="size-4" /> Remover</button>
          </fieldset>
        ))}
        {draft.characters.length < 8 && <button type="button" onClick={() => set('characters', [...draft.characters, { name: '', role: '', summary: '' }])} className="btn btn-quiet"><Plus className="size-4" /> Adicionar personagem</button>}
      </Group>

      <Group title="Heróis prontos" text="Para quem quer começar em um toque.">
        {draft.heroes.map((h, i) => (
          <fieldset key={i} className="space-y-4 rounded-xl bg-panel p-5">
            <legend className="sr-only">Herói {i + 1}</legend>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field id={`hero-name-${i}`} label="Nome"><input id={`hero-name-${i}`} value={h.name} onChange={(e) => patchHero(i, { name: e.target.value })} className="field" /></Field>
              <Field id={`hero-race-${i}`} label="Povo"><input id={`hero-race-${i}`} value={h.race} onChange={(e) => patchHero(i, { race: e.target.value })} className="field" /></Field>
              <Field id={`hero-arch-${i}`} label="Arquétipo"><select id={`hero-arch-${i}`} value={h.archetypeId} onChange={(e) => patchHero(i, { archetypeId: e.target.value })} className="field">{archetypesFor(draft.roles).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
            </div>
            <Field id={`hero-hook-${i}`} label="Em uma frase"><input id={`hero-hook-${i}`} value={h.hook} onChange={(e) => patchHero(i, { hook: e.target.value })} className="field" /></Field>
            <Field id={`hero-look-${i}`} label="Aparência"><input id={`hero-look-${i}`} value={h.appearance} onChange={(e) => patchHero(i, { appearance: e.target.value })} className="field" /></Field>
            <Field id={`hero-story-${i}`} label="Passado"><textarea id={`hero-story-${i}`} rows={2} value={h.backstory} onChange={(e) => patchHero(i, { backstory: e.target.value })} className="field" /></Field>
            <button type="button" onClick={() => set('heroes', draft.heroes.filter((_, j) => j !== i))} className="btn btn-danger"><Trash2 className="size-4" /> Remover</button>
          </fieldset>
        ))}
        {draft.heroes.length < 4 && <button type="button" onClick={() => set('heroes', [...draft.heroes, { name: '', race: 'Humano', archetypeId: ARCHETYPES[0].id, hook: '', appearance: '', backstory: '' }])} className="btn btn-quiet"><Plus className="size-4" /> Adicionar herói</button>}
      </Group>

      <Group title="Só para o Mestre" text="Os jogadores nunca veem esta parte.">
        <Field id="bible" label="A verdade da história" hint="O que está acontecendo de fato, o que é sempre verdade neste mundo e como pode terminar."><textarea id="bible" rows={8} maxLength={6000} value={draft.worldBible} onChange={(e) => set('worldBible', e.target.value)} className="field" /></Field>
        <Field id="questions" label="Perguntas aos jogadores" hint="Até 4, uma por linha. As respostas entram na história de cada um."><textarea id="questions" rows={3} value={draft.questions.map((q) => q.prompt).join('\n')} onChange={(e) => set('questions', lines(e.target.value).map((prompt, i) => ({ id: `p${i + 1}`, prompt })))} className="field" /></Field>
      </Group>

      <div className="fixed inset-x-0 bottom-[var(--bottom-nav)] z-20 border-t border-line bg-night md:bottom-0 md:pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-end gap-3 px-4 py-3 sm:px-6">
          {error && <p role="alert" className="mr-auto text-sm text-ember">{error}</p>}
          <button type="button" onClick={onDiscard} className="btn btn-ghost">{storyId ? 'Cancelar' : 'Recomeçar'}</button>
          <button type="submit" disabled={busy !== undefined} className="btn btn-primary px-6">{busy === 'save' ? 'Salvando…' : 'Salvar história'}</button>
        </div>
      </div>
    </form>
  );
};

const readSavedDraft = (): Draft | undefined => {
  try {
    const raw = storage.read(DRAFT_KEY);
    return raw ? tidy({ ...EMPTY, ...(JSON.parse(raw) as Partial<Draft>) }) : undefined;
  } catch {
    return undefined;
  }
};

export const StudioPage: React.FC<{ storyId?: string }> = ({ storyId }) => {
  const { query, navigate } = useRouter();
  const [draft, setDraft] = useState<{ value: Draft; note?: string } | undefined>(() => {
    const saved = storyId ? undefined : readSavedDraft();
    return saved && { value: saved, note: 'Este é o rascunho que você deixou aqui da última vez.' };
  });
  const existing = useRequest(`edit:${storyId ?? ''}`, async () =>
    storyId ? asHost(() => api<StoryTemplate>(`/api/admin/library/${storyId}`)) : undefined
  );

  if (storyId) {
    if (existing.loading) return <div className="h-96" aria-busy="true" />;
    if (!existing.data) {
      return (
        <div className="mx-auto max-w-xl px-4 py-20">
          <Notice tone="error">{existing.error ?? 'Só o anfitrião pode editar esta história.'}</Notice>
          <Link to={`/historia/${storyId}`} className="btn btn-quiet mt-4">Voltar à história</Link>
        </div>
      );
    }
    return <Editor key={storyId} storyId={storyId} initial={existing.data} onDiscard={() => navigate(`/historia/${storyId}`)} />;
  }
  if (!draft) return <IdeaStep initialIdea={query.get('ideia') ?? ''} onReady={(value, note) => {
    storage.write(DRAFT_KEY, JSON.stringify(value));
    setDraft({ value, note });
    window.scrollTo(0, 0);
  }} />;
  return (
    <Editor
      initial={draft.value}
      note={draft.note}
      onDiscard={() => {
        if (!window.confirm('Apagar este rascunho e começar outra história?')) return;
        localStorage.removeItem(DRAFT_KEY);
        setDraft(undefined);
        window.scrollTo(0, 0);
      }}
    />
  );
};
