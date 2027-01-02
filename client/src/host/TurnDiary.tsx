import React from 'react';
import type { TurnOutcome, TurnTrace, TurnTraceStep } from '@rpg/shared';

const OUTCOME: Record<TurnOutcome, { label: string; why: string; tone: string }> = {
  published: { label: 'Publicada', why: 'Passou na conferência de primeira.', tone: 'text-slate-200' },
  rewritten: { label: 'Reescrita', why: 'A primeira versão tinha um erro e o Mestre escreveu de novo.', tone: 'text-lamp' },
  trimmed: { label: 'Cortada', why: 'Saíram só as frases erradas.', tone: 'text-lamp' },
  replaced: { label: 'Trocada', why: 'O erro continuou, então saiu só o resultado oficial.', tone: 'text-ember' },
  failed: { label: 'Falhou', why: 'A IA não respondeu.', tone: 'text-ember' },
};
const STAGE: Record<TurnTraceStep['stage'], string> = {
  direcao: 'Mestre aplica as regras', roteiro: 'Mestre decide a cena', arbitro: 'Julga as ações', lembranca: 'Lê as lembranças', narracao: 'Narrador escreve', reescrita: 'Nova versão', conferencia: 'Confere a ficha', avaliacao: 'Avaliação', bastidores: 'Arruma os bastidores, depois da cena',
};
const seconds = (ms: number) => `${(ms / 1000).toFixed(1).replace('.', ',')} s`;

/** O caminho de cada cena: o que o jogador pediu, o que o servidor fez e por que o texto saiu como saiu. */
export const TurnDiary: React.FC<{ turns: TurnTrace[] }> = ({ turns }) => (
  <section>
    <h2 className="text-3xl">Como cada cena foi feita</h2>
    <ul className="mt-3 divide-y divide-line border-y border-line">
      {turns.map((t) => {
        const o = OUTCOME[t.outcome];
        return (
          <li key={t.turnId}>
            <details className="group">
              <summary className="flex min-h-14 cursor-pointer flex-wrap items-center gap-x-4 gap-y-1 py-3">
                <span className={`w-24 font-semibold ${o.tone}`}>{o.label}</span>
                <span className="min-w-0 flex-1 basis-56 truncate text-slate-300">{t.actions.join(' / ') || 'O Mestre continuou a história'}</span>
                <span className="text-sm text-slate-400">{new Date(t.startedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}, {seconds(t.ms)}</span>
              </summary>
              <div className="space-y-4 pb-5 text-sm">
                <p className="text-slate-300">{o.why} {t.isolated ? 'Quem escreveu não conhecia os segredos.' : 'Não havia segredos para proteger.'}</p>
                {t.tools.length > 0 && (
                  <ul className="space-y-1">
                    {t.tools.map((tool, i) => <li key={i} className={tool.committed ? 'text-slate-200' : 'text-ember'}>{tool.committed ? 'Registrado' : 'Recusado'}: {tool.output}</li>)}
                  </ul>
                )}
                <ol className="space-y-2">
                  {t.steps.map((s, i) => (
                    <li key={i}>
                      <span className="text-slate-400">{STAGE[s.stage]}{s.ms > 0 ? `, ${seconds(s.ms)}` : ''}</span>
                      {s.error && <span className="ml-2 text-ember">{s.error}</span>}
                      {s.notes?.map((n) => <p key={n} className="mt-0.5 max-w-[75ch] text-slate-200">{n}</p>)}
                    </li>
                  ))}
                </ol>
                {t.reveals.length > 0 && <p className="text-violet-300">Revelado nesta cena: {t.reveals.join('; ')}</p>}
              </div>
            </details>
          </li>
        );
      })}
    </ul>
  </section>
);
