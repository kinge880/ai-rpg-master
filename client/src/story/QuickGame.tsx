import React, { useState } from 'react';
import { Library, Sparkles } from 'lucide-react';
import { STORY_GENRES, type PublicStory, type StoryTemplate } from '@rpg/shared';
import { api, asHost, errorText } from '../lib/api';
import { pick, STORY_SPARKS } from '../lib/names';
import { getPlayerName, joinRoom, startStory } from '../lib/rooms';
import { useRouter } from '../lib/router';
import { Choice, Dialog, Notice } from '../lib/ui';

/** Do zero à mesa em um formulário: a IA escreve uma história nova ou sorteia uma pronta. */
export const QuickGame: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { navigate } = useRouter();
  const [fresh, setFresh] = useState(false);
  const [genre, setGenre] = useState('');
  const [name, setName] = useState(getPlayerName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const write = async (): Promise<string> => {
    const draft = await api<{ story: StoryTemplate; generatedBy: string }>('/api/admin/library/draft', {
      method: 'POST',
      body: { idea: pick(STORY_SPARKS), genre: genre || undefined },
    });
    if (draft.generatedBy === 'offline') throw new Error('Nenhuma IA está configurada para escrever agora. Escolha uma história pronta ou configure a IA no painel do anfitrião.');
    return (await api<StoryTemplate>('/api/admin/library', { method: 'POST', body: draft.story })).id;
  };
  const draw = async (): Promise<string> => {
    const all = await api<PublicStory[]>('/api/library');
    const match = all.filter((s) => !genre || s.genre === genre);
    return pick(match.length > 0 ? match : all).id;
  };

  return (
    <Dialog title="Jogo rápido" onClose={onClose}>
      <form
        className="space-y-5"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(undefined);
          try {
            const campaign = await asHost(async () => startStory(fresh ? await write() : await draw(), 'rpg', true));
            if (campaign) navigate(`/play/${await joinRoom(campaign.roomCode, name)}`);
          } catch (err) {
            setError(errorText(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset className="space-y-2.5">
          <legend className="sr-only">Que história?</legend>
          <Choice name="quick" checked={!fresh} onSelect={() => setFresh(false)} icon={<Library className="size-5" />} title="Sortear uma pronta" text="Começa na hora." />
          <Choice name="quick" checked={fresh} onSelect={() => setFresh(true)} icon={<Sparkles className="size-5" />} title="Uma que ninguém jogou" text="A IA escreve agora. Leva até um minuto." />
        </fieldset>
        <div>
          <label htmlFor="quick-genre" className="field-label">Clima</label>
          <select id="quick-genre" value={genre} onChange={(e) => setGenre(e.target.value)} className="field">
            <option value="">Me surpreenda</option>
            {STORY_GENRES.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="quick-name" className="field-label">Seu nome</label>
          <input id="quick-name" required maxLength={40} autoComplete="nickname" value={name} onChange={(e) => setName(e.target.value)} className="field" />
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        <button type="submit" disabled={busy} className="btn btn-primary min-h-12 w-full text-base">{busy ? (fresh ? 'Escrevendo a história…' : 'Abrindo…') : 'Jogar agora'}</button>
      </form>
    </Dialog>
  );
};
