import React, { useEffect, useRef, useState } from 'react';
import { archetypesFor, type CampaignSummaryInfo, type RoomStoryInfo, type StoryHero } from '@rpg/shared';
import { ArrowLeft, UserPlus } from 'lucide-react';
import { CharacterCreator } from '../components/CharacterCreator';
import { Portrait } from '../components/Portrait';
import { saveHero, useProfile, type SavedHero } from '../lib/profile';
import { Notice } from '../lib/ui';
import { CoverArt, sceneForTheme } from '../story/CoverArt';

type CharacterPayload = Parameters<React.ComponentProps<typeof CharacterCreator>['onCreate']>[0];

interface PlayerSetupProps {
  campaign: CampaignSummaryInfo;
  room?: RoomStoryInfo;
  /** Nomes que já têm dono nesta mesa. */
  taken: string[];
  error?: string | null;
  onCreate: (payload: CharacterPayload) => void;
  onLeave: () => void;
}

/** Primeiro contato com a mesa: escolher um herói pronto leva dois toques; criar do zero continua completo. */
export const PlayerSetup: React.FC<PlayerSetupProps> = ({ campaign, room, taken, error, onCreate, onLeave }) => {
  const archetypes = archetypesFor(campaign.roles);
  const free = (h: { name: string }) => !taken.some((n) => n.toLowerCase() === h.name.toLowerCase());
  const ready = (room?.story?.heroes ?? []).filter(free);
  const mine = useProfile().heroes.filter(free);
  const questions = room?.story?.questions ?? [];
  const [hero, setHero] = useState<StoryHero | SavedHero>();
  const [custom, setCustom] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [sent, setSent] = useState(false);
  useEffect(() => {
    if (error) setSent(false);
  }, [error]);

  // Ao trocar de etapa, a tela volta ao começo dela em vez de cair no meio do formulário.
  const top = useRef<HTMLElement>(null);
  const step = custom ? 'criar' : hero?.name;
  const lastStep = useRef(step);
  useEffect(() => {
    if (lastStep.current === step) return;
    lastStep.current = step;
    top.current?.scrollIntoView();
  }, [step]);

  // As respostas entram no passado do personagem, que o Mestre recebe.
  const withAnswers = (backstory = '') =>
    [backstory, ...questions.filter((q) => answers[q.id]?.trim()).map((q) => `${q.prompt} ${answers[q.id].trim()}`)].filter(Boolean).join('\n');
  const create = (payload: CharacterPayload) => {
    setSent(true);
    // Só quem o jogador criou vai para a lista dele; herói pronto pertence à história.
    if (custom) saveHero({ ...payload, role: archetypes.find((a) => a.id === payload.archetypeId)?.name });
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

  const choosing = !hero && !custom && (ready.length > 0 || mine.length > 0);
  return (
    <div className="min-h-dvh pb-16">
      <header className="relative isolate overflow-hidden">
        <CoverArt scene={room?.story?.coverScene ?? sceneForTheme(campaign.theme)} imageUrl={room?.story?.coverImageUrl} className="absolute inset-0 -z-10 size-full" />
        <div className="absolute inset-0 -z-10 bg-gradient-to-t from-night via-night/75 to-night/30" />
        <div className="mx-auto max-w-3xl px-5 pt-[calc(1rem+var(--safe-top))] pb-8">
          <button type="button" onClick={onLeave} className="btn btn-ghost -ml-4"><ArrowLeft className="size-4" /> Sair</button>
          <h1 className="mt-8 text-4xl sm:mt-16 leading-none sm:text-5xl">{campaign.title}</h1>
          {campaign.publicBriefing && <p className="mt-3 max-w-[60ch] font-story text-slate-200">{campaign.publicBriefing}</p>}
        </div>
      </header>

      <main ref={top} className="mx-auto max-w-3xl scroll-mt-6 space-y-8 px-5">
        {error && <Notice tone="error">{error}</Notice>}
        {choosing && (
          <>
            <h2 className="text-3xl">Quem é você?</h2>
            <ul className="space-y-3">
              {ready.map((h) => (
                <li key={h.name}>
                  <button type="button" onClick={() => setHero(h)} className="w-full rounded-xl border border-line bg-panel p-5 text-left hover:border-lamp">
                    <span className="font-display text-2xl leading-tight font-semibold">{h.name}</span>
                    <span className="mt-0.5 block text-sm text-slate-400">{h.race}, {archetypes.find((a) => a.id === h.archetypeId)?.name}</span>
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
            {mine.length > 0 && (
              <section>
                <h2 className="text-2xl">Seus heróis</h2>
                <ul className="mt-3 space-y-2">
                  {mine.map((h) => (
                    <li key={h.name}>
                      <button type="button" onClick={() => setHero(h)} className="flex w-full items-center gap-4 rounded-xl border border-line bg-panel p-3 text-left hover:border-lamp">
                        <Portrait name={h.name} url={h.portraitUrl} className="size-14 shrink-0 rounded-lg text-xl" />
                        <span><span className="block font-display text-xl leading-tight font-semibold">{h.name}</span><span className="text-sm text-slate-400">{h.race}, {archetypes.find((a) => a.id === h.archetypeId)?.name}</span></span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}

        {hero && (
          <form
            className="space-y-8"
            onSubmit={(e) => {
              e.preventDefault();
              const arch = archetypes.find((a) => a.id === hero.archetypeId) ?? archetypes[0];
              create({
                name: hero.name,
                race: hero.race,
                archetypeId: arch.id,
                appearance: hero.appearance,
                backstory: hero.backstory,
                attributeScores: ('attributeScores' in hero && hero.attributeScores) || { ...arch.suggestedScores },
                proficientSkills: ('proficientSkills' in hero && hero.proficientSkills) || arch.defaultSkills,
                portraitUrl: 'portraitUrl' in hero ? hero.portraitUrl : undefined,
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

        {(custom || (!hero && ready.length === 0 && mine.length === 0)) && (
          <>
            <div>
              <h2 className="text-3xl">Seu personagem</h2>
              {(ready.length > 0 || mine.length > 0) && <button type="button" onClick={() => setCustom(false)} className="btn btn-ghost -ml-4">Escolher da lista</button>}
            </div>
            <CharacterCreator campaignSummary={campaign} onCreate={create}>{questionFields}</CharacterCreator>
          </>
        )}
      </main>
    </div>
  );
};
