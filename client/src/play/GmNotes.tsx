import React, { useState } from 'react';
import type { GmNote } from '@rpg/shared';
import { Trash2 } from 'lucide-react';

/** Pedidos permanentes da mesa. Diferente das anotações pessoais, estes o Mestre lê em toda cena. */
export const GmNotes: React.FC<{ notes: GmNote[]; onSave: (text: string) => void; onDelete: (id: string) => void }> = ({ notes, onSave, onDelete }) => {
  const [text, setText] = useState('');
  return (
    <section>
      <h3 className="text-xl">Lembretes ao Mestre</h3>
      <p className="mt-1 text-sm text-slate-300">O Mestre segue isto em todas as cenas, e todos na mesa veem.</p>
      {notes.length > 0 && (
        <ul className="mt-3 divide-y divide-line border-y border-line">
          {notes.map((n) => (
            <li key={n.id} className="flex items-center gap-3 py-2">
              <span className="min-w-0 flex-1">{n.text}<span className="block text-sm text-slate-400">{n.author}</span></span>
              <button type="button" aria-label={`Apagar lembrete: ${n.text}`} onClick={() => onDelete(n.id)} className="btn btn-ghost size-11 shrink-0 px-0"><Trash2 className="size-4" /></button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          onSave(text);
          setText('');
        }}
      >
        <input aria-label="Novo lembrete" maxLength={300} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ex.: cenas curtas, com humor" className="field min-w-0" />
        <button type="submit" disabled={!text.trim()} className="btn btn-quiet shrink-0">Fixar</button>
      </form>
    </section>
  );
};
