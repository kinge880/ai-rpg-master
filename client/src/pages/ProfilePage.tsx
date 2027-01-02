import React, { useState } from 'react';
import { ARCHETYPES } from '@rpg/shared';
import { Award, HelpCircle, Lock, MonitorPlay, Plus, Trash2 } from 'lucide-react';
import { CharacterCreator } from '../components/CharacterCreator';
import { Portrait } from '../components/Portrait';
import { ACHIEVEMENTS, DICE, removeHero, saveHero, setDice, useProfile } from '../lib/profile';
import { Link } from '../lib/router';
import { Die } from '../play/RollStage';

export const ProfilePage: React.FC = () => {
  const profile = useProfile();
  const [creating, setCreating] = useState(false);
  const count = ACHIEVEMENTS.filter((a) => profile.earned[a.id]).length;

  if (creating) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
        <h1 className="text-4xl">Novo herói</h1>
        <button type="button" onClick={() => setCreating(false)} className="btn btn-ghost -ml-4">Voltar ao perfil</button>
        <div className="mt-4">
          <CharacterCreator
            submitLabel="Guardar herói"
            onCreate={(hero) => {
              saveHero(hero);
              setCreating(false);
              window.scrollTo(0, 0);
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-14 px-4 py-10 sm:px-6">
      <section>
        <h1 className="text-4xl sm:text-5xl">Seus heróis</h1>
        <p className="mt-2 text-slate-300">Quem você cria fica guardado aqui e pode entrar em outra história, começando do nível 1.</p>
        <ul className="mt-6 grid gap-3 md:grid-cols-2">
          {profile.heroes.map((h) => (
            <li key={h.name} className="flex items-center gap-4 rounded-xl bg-panel p-4">
              <Portrait name={h.name} url={h.portraitUrl} className="size-16 shrink-0 rounded-lg text-2xl" />
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-xl leading-tight">{h.name}</h2>
                <p className="text-sm text-slate-300">{h.race}, {h.role ?? ARCHETYPES.find((a) => a.id === h.archetypeId)?.name}</p>
                {h.lastStory && <p className="truncate text-sm text-slate-400">Nível {h.level ?? 1} em {h.lastStory}</p>}
              </div>
              <button type="button" aria-label={`Apagar ${h.name}`} onClick={() => window.confirm(`Apagar ${h.name} da sua lista? As mesas em andamento não mudam.`) && removeHero(h.name)} className="btn btn-ghost size-11 px-0"><Trash2 className="size-4" /></button>
            </li>
          ))}
          <li>
            <button type="button" onClick={() => { setCreating(true); window.scrollTo(0, 0); }} className="flex min-h-24 w-full items-center gap-3 rounded-xl border border-dashed border-slate-600 p-4 text-left font-semibold hover:border-lamp"><Plus className="size-5 text-lamp" /> Criar um herói</button>
          </li>
        </ul>
      </section>

      <section>
        <h2 className="text-3xl">Seu dado</h2>
        <p className="mt-1 text-slate-300">Conquistas liberam novas cores. A sorte é a mesma.</p>
        <div role="group" aria-label="Cor do dado" className="mt-5 grid grid-cols-3 gap-3 sm:grid-cols-6">
          {DICE.map((d) => {
            const locked = d.needs && !profile.earned[d.needs];
            return (
              <button key={d.id} type="button" disabled={Boolean(locked)} aria-pressed={profile.dice === d.id} onClick={() => setDice(d.id)} className="flex flex-col items-center rounded-xl border border-line p-3 text-center text-sm aria-pressed:border-lamp aria-pressed:bg-raised">
                <Die die="d20" value="20" skin={d.id} className={`size-14 ${locked ? 'opacity-35' : ''}`} />
                <span className="mt-2 font-semibold">{d.name}</span>
                {locked && <span className="mt-0.5 text-xs text-slate-400"><Lock className="mr-1 inline size-3" aria-hidden="true" />{ACHIEVEMENTS.find((a) => a.id === d.needs)?.title}</span>}
              </button>
            );
          })}
        </div>
      </section>

      <section>
        <h2 className="text-3xl">Conquistas</h2>
        <p className="mt-1 text-slate-300">{count} de {ACHIEVEMENTS.length}</p>
        <ul className="mt-4 grid gap-x-10 sm:grid-cols-2">
          {ACHIEVEMENTS.map((a) => {
            const at = profile.earned[a.id];
            return (
              <li key={a.id} className="flex items-center gap-4 border-b border-line py-3.5">
                <Award className={`size-7 shrink-0 ${at ? 'text-lamp' : 'text-slate-600'}`} aria-hidden="true" />
                <div>
                  <h3 className={`text-xl leading-tight ${at ? '' : 'text-slate-400'}`}>{a.title}<span className="sr-only">{at ? ', conquistada' : ', ainda não'}</span></h3>
                  <p className="text-sm text-slate-400">{a.text}</p>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <div className="flex flex-wrap gap-3">
        <Link to="/como-jogar" className="btn btn-quiet"><HelpCircle className="size-4" /> Como jogar</Link>
        <Link to="/admin" className="btn btn-quiet"><MonitorPlay className="size-4" /> Painel do anfitrião</Link>
      </div>
    </div>
  );
};
