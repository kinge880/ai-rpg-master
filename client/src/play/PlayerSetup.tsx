import React, { useState } from 'react';
import { ARCHETYPES, type CampaignSummaryInfo, type RoomStoryInfo, type StoryHero } from '@rpg/shared';
import { ArrowLeft, UserPlus } from 'lucide-react';
import { CharacterCreator } from '../components/CharacterCreator';
import { CoverArt, sceneForTheme } from '../story/CoverArt';

type CharacterPayload = Parameters<React.ComponentProps<typeof CharacterCreator>['onCreate']>[0];

interface PlayerSetupProps {
  campaign: CampaignSummaryInfo;
  room?: RoomStoryInfo;
  onCreate: (payload: CharacterPayload) => void;
  onLeave: () => void;
}

/** Primeiro contato com a mesa: escolher um herói pronto leva dois toques; criar do zero continua completo. */
export const PlayerSetup: React.FC<PlayerSetupProps> = ({ campaign, room, onCreate, onLeave }) => {
  const heroes = room?.story?.heroes ?? [];
  const questions = room?.story?.questions ?? [];
  const [hero, setHero] = useState<StoryHero>();
  const [custom, setCustom] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [sent, setSent] = useState(false);

  // As respostas entram no passado do personagem, que o Mestre recebe.
  const withAnswers = (backstory = '') =>
    [backstory, ...questions.filter((q) => answers[q.id]?.trim()).map((q) => `${q.prompt} ${answers[q.id].trim()}`)].filter(Boolean).join('\n');
  const create = (payload: CharacterPayload) => {
    setSent(true);
    onCreate({ ...payload, backstory: withAnswers(payload.backstory) || undefined });
  };

  const questionFields = questions.length > 0 && (
    <fieldset className="space-y-5">
      <legend className="mb-1 font-display text-2xl font-semibold">A história quer saber</legend>
      <p className="text-sm text-slate-400">O Mestre usa suas respostas. Pode deixar em branco.</p>
      {questions.map((q) => (
        <div key={q.id}>
          <label htmlFor={`q-${q.id}`} className="field-label">{q.prompt}</label>
          <input id={`q-${q.id}`} maxLength={200} value={answers[q.id] ?? ''} placeholder={q.placeholder} onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))} className="field" />
        </div>
      ))}
    </fieldset>
  );

  const choosing = !hero && !custom && heroes.length > 0;
  return (
    <div className="min-h-dvh pb-16">
      <header className="relative isolate overflow-hidden">
        <CoverArt scene={room?.story?.coverScene ?? sceneForTheme(campaign.theme)} imageUrl={room?.story?.coverImageUrl} className="absolute inset-0 -z-10 size-full" />
        <div className="absolute inset-0 -z-10 bg-gradient-to-t from-night via-night/75 to-night/30" />
        <div className="mx-auto max-w-3xl px-5 pt-4 pb-8">
          <button type="button" onClick={onLeave} className="btn btn-ghost -ml-4"><ArrowLeft className="size-4" /> Sair</button>
          <h1 className="mt-16 text-4xl leading-none sm:text-5xl">{campaign.title}</h1>
          {campaign.publicBriefing && <p className="mt-3 max-w-[60ch] font-story text-slate-200">{campaign.publicBriefing}</p>}
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-8 px-5">
        {choosing && (
          <>
            <h2 className="text-3xl">Quem é você?</h2>
            <ul className="space-y-3">
              {heroes.map((h) => (
                <li key={h.name}>
                  <button type="button" onClick={() => setHero(h)} className="w-full rounded-xl border border-line bg-panel p-5 text-left hover:border-lamp">
                    <span className="font-display text-2xl leading-tight font-semibold">{h.name}</span>
                    <span className="mt-0.5 block text-sm text-slate-400">{h.race}, {ARCHETYPES.find((a) => a.id === h.archetypeId)?.name}</span>
                    <span className="mt-2 block text-slate-200">{h.hook}</span>
                  </button>
                </li>
              ))}
              <li>
                <button type="button" onClick={() => setCustom(true)} className="flex w-full items-center gap-3 rounded-xl border border-dashed border-slate-600 p-5 text-left font-semibold hover:border-lamp">
                  <UserPlus className="size-5 text-lamp" /> Criar meu próprio personagem
                </button>
              </li>
            </ul>
          </>
        )}

        {hero && (
          <form
            className="space-y-8"
            onSubmit={(e) => {
              e.preventDefault();
              const arch = ARCHETYPES.find((a) => a.id === hero.archetypeId) ?? ARCHETYPES[0];
              create({
                name: hero.name,
                race: hero.race,
                archetypeId: arch.id,
                appearance: hero.appearance,
                backstory: hero.backstory,
                attributeScores: { ...arch.suggestedScores },
                proficientSkills: arch.defaultSkills,
              });
            }}
          >
            <div>
              <h2 className="text-3xl">{hero.name}</h2>
              <p className="mt-2 max-w-[60ch] font-story text-slate-200">{hero.backstory}</p>
              <button type="button" onClick={() => setHero(undefined)} className="btn btn-ghost -ml-4 mt-1">Escolher outro</button>
            </div>
            {questionFields}
            <button type="submit" disabled={sent} className="btn btn-primary min-h-14 w-full text-lg">{sent ? 'Entrando…' : 'Começar a história'}</button>
          </form>
        )}

        {(custom || (!hero && heroes.length === 0)) && (
          <>
            <div>
              <h2 className="text-3xl">Seu personagem</h2>
              {heroes.length > 0 && <button type="button" onClick={() => setCustom(false)} className="btn btn-ghost -ml-4">Ver os heróis prontos</button>}
            </div>
            {questionFields}
            <CharacterCreator campaignSummary={campaign} onCreate={create} />
          </>
        )}
      </main>
    </div>
  );
};
