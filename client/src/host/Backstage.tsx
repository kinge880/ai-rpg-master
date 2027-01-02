import React from 'react';
import type { AdminXRayState } from '@rpg/shared';
import { TurnDiary } from './TurnDiary';

const Secrets: React.FC<{ title: string; items: string[] }> = ({ title, items }) =>
  items.length === 0 ? null : (
    <section>
      <h3 className="text-xl">{title}</h3>
      <ul className="mt-2 list-disc space-y-1.5 pl-5 text-slate-200 marker:text-violet-400">{items.map((t) => <li key={t}>{t}</li>)}</ul>
    </section>
  );

/** O que o Mestre sabe e os jogadores não. */
export const Backstage: React.FC<{ xray: AdminXRayState }> = ({ xray }) => {
  const plan = xray.narrativePlan;
  const danger = plan.approachingDanger;
  return (
    <div className="grid gap-x-14 gap-y-10 lg:grid-cols-2">
      <div className="space-y-8">
        <section>
          <h2 className="text-3xl">A verdade da história</h2>
          <p className="mt-3 max-w-[65ch] font-story leading-relaxed whitespace-pre-line text-slate-200">{xray.worldBible || 'O Mestre ainda está criando os segredos deste mundo.'}</p>
        </section>
        {danger && (
          <section className="rounded-xl bg-panel p-5">
            <h3 className="text-xl">Perigo se aproximando: {danger.title}</h3>
            <p className="mt-1 text-slate-300">{danger.description}</p>
            <div role="img" aria-label={`${danger.progress} de ${danger.maxProgress}`} className="mt-4 flex gap-1.5">
              {Array.from({ length: danger.maxProgress }, (_, i) => <span key={i} className={`h-2.5 flex-1 rounded-full ${i < danger.progress ? 'bg-ember' : 'bg-line'}`} />)}
            </div>
            {danger.preventionClues.length > 0 && <p className="mt-3 text-sm text-slate-400">Pistas para evitar: {danger.preventionClues.join('; ')}</p>}
          </section>
        )}
        {plan.path?.chapter && (
          <section>
            <h3 className="text-xl">Capítulo {plan.path.chapter.number}: {plan.path.chapter.title}</h3>
            <p className="mt-1 text-slate-300">{plan.path.chapter.goal}</p>
            <ol className="mt-3 list-decimal space-y-3 pl-5 text-slate-200 marker:text-violet-400">
              {plan.path.chapter.milestones.map((m) => (
                <li key={m.id}>
                  <p>{m.change}{m.status !== 'open' && <span className="text-sm text-slate-400"> ({m.status === 'done' ? 'aconteceu' : 'deixado de lado'})</span>}</p>
                  <ul className="mt-1 space-y-0.5 text-sm text-slate-400">{m.steps.map((s) => <li key={s.id}>{s.status === 'done' ? 'Feito: ' : s.status === 'skipped' ? 'Sem efeito: ' : 'Falta: '}{s.text}</li>)}</ul>
                </li>
              ))}
            </ol>
          </section>
        )}
        <Secrets title="Ameaças ocultas" items={plan.hiddenThreats} />
        <Secrets title="Mentiras em jogo" items={plan.npcLies} />
        <Secrets title="Mistérios abertos" items={plan.openMysteries} />
        <Secrets title="Consequências pendentes" items={plan.pendingConsequences} />
      </div>
      <section>
        <h2 className="text-3xl">Personagens</h2>
        {xray.npcs.length === 0 && <p className="mt-3 text-slate-300">Nenhum personagem criado ainda.</p>}
        <ul className="mt-3 divide-y divide-line">
          {xray.npcs.map((npc) => (
            <li key={npc.id} className="space-y-1.5 py-5">
              <h3 className="text-xl leading-tight">{npc.name}</h3>
              <p className="text-sm text-slate-400">{npc.role}</p>
              {npc.knows.length > 0 && <p><span className="text-slate-400">Sabe: </span>{npc.knows.join('; ')}</p>}
              {npc.wants.length > 0 && <p><span className="text-slate-400">Quer: </span>{npc.wants.join('; ')}</p>}
              {npc.hiddenAgenda && <p className="text-violet-300"><span className="text-violet-400">Esconde: </span>{npc.hiddenAgenda}</p>}
            </li>
          ))}
        </ul>
      </section>
      {xray.turns && xray.turns.length > 0 && <div className="lg:col-span-2"><TurnDiary turns={xray.turns} /></div>}
    </div>
  );
};
