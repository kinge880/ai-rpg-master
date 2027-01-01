import React, { useState } from 'react';
import type { WorldFact } from '@rpg/shared';
import { WORLD_FACT_LABELS } from '@rpg/shared';
import { Pencil, Pin, Trash2 } from 'lucide-react';

interface WorldFactsProps {
  facts: WorldFact[];
  onEdit: (id: string, change: { text?: string; pinned?: boolean; status?: 'open' | 'closed' }) => void;
  onDelete: (id: string) => void;
}

const LASTING = ['death', 'secret', 'rumor'];
const whoKnows = (f: WorldFact) =>
  f.playerId ? 'Só você sabe' : f.knownBy ? (f.knownBy.length ? `Sabem: ${f.knownBy.join(', ')}` : 'Só o grupo sabe') : '';

const Fact: React.FC<{ fact: WorldFact } & Omit<WorldFactsProps, 'facts'>> = ({ fact, onEdit, onDelete }) => {
  const [text, setText] = useState<string>();
  const closed = fact.status === 'closed';
  return (
    <li className="py-4 first:pt-0">
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <p className="text-sm text-lamp-soft">{WORLD_FACT_LABELS[fact.kind]}{closed && ', encerrada'}</p>
          {text === undefined && <p className={`mt-0.5 ${closed ? 'text-slate-400' : 'text-slate-100'}`}>{fact.text}</p>}
        </div>
        <button type="button" aria-pressed={Boolean(fact.pinned)} aria-label={`Fixar: ${fact.text}`} title="O Mestre nunca esquece o que está fixado" onClick={() => onEdit(fact.id, { pinned: !fact.pinned })} className="grid size-11 shrink-0 place-items-center rounded-lg text-slate-400 hover:text-white aria-pressed:text-lamp"><Pin className={`size-4 ${fact.pinned ? 'fill-current' : ''}`} /></button>
      </div>
      {text !== undefined ? (
        <form onSubmit={(e) => { e.preventDefault(); if (text.trim()) onEdit(fact.id, { text }); setText(undefined); }}>
          <textarea autoFocus aria-label="Corrigir o que aconteceu" rows={3} maxLength={240} value={text} onChange={(e) => setText(e.target.value)} className="field" />
          <div className="mt-2 flex gap-2">
            <button type="submit" className="btn btn-primary px-4">Salvar</button>
            <button type="button" onClick={() => setText(undefined)} className="btn btn-ghost px-3">Cancelar</button>
          </div>
        </form>
      ) : (
        <>
          {whoKnows(fact) && <p className="mt-1 text-sm text-slate-400">{whoKnows(fact)}</p>}
          <div className="-ml-3 mt-1 flex flex-wrap">
            <button type="button" onClick={() => setText(fact.text)} className="btn btn-ghost px-3"><Pencil className="size-4" /> Corrigir</button>
            {!LASTING.includes(fact.kind) && <button type="button" onClick={() => onEdit(fact.id, { status: closed ? 'open' : 'closed' })} className="btn btn-ghost px-3">{closed ? 'Reabrir' : 'Encerrar'}</button>}
            <button type="button" aria-label={`Apagar: ${fact.text}`} onClick={() => window.confirm('Apagar? O Mestre deixa de contar com isto.') && onDelete(fact.id)} className="btn btn-ghost size-11 px-0 text-slate-400"><Trash2 className="size-4" /></button>
          </div>
        </>
      )}
    </li>
  );
};

/** O que o mundo leva adiante. Se o Mestre entendeu errado, o grupo corrige aqui. */
export const WorldFacts: React.FC<WorldFactsProps> = ({ facts, ...act }) => {
  const order = [...facts].reverse().sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || Number(a.status === 'closed') - Number(b.status === 'closed'));
  if (facts.length === 0) return <p className="text-slate-300">Promessas, dívidas, alianças e mortes aparecem aqui conforme a história anda.</p>;
  return (
    <>
      <p className="mb-4 text-sm text-slate-300">O Mestre segue esta lista. Corrija o que estiver errado e fixe o que não pode ser esquecido.</p>
      <ul className="divide-y divide-line">{order.map((f) => <Fact key={f.id} fact={f} {...act} />)}</ul>
    </>
  );
};
