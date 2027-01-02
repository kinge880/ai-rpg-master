import React, { useState } from 'react';
import { archetypesFor, isCompanion, type CampaignPublicState } from '@rpg/shared';
import { UserPlus } from 'lucide-react';

interface CompanionProps {
  state: CampaignPublicState;
  onAdd: (name: string, archetypeId: string) => void;
  onRemove: () => void;
}

/** Aliado guiado pela IA, para quem joga sozinho ou para um grupo pequeno. */
export const Companion: React.FC<CompanionProps> = ({ state, onAdd, onRemove }) => {
  const archetypes = archetypesFor(state.campaign.roles);
  const [step, setStep] = useState<'closed' | 'add' | 'leave'>('closed');
  const [name, setName] = useState('');
  const [role, setRole] = useState(archetypes.find((a) => a.name !== state.myCharacter?.archetype)?.id ?? archetypes[0].id);
  const ally = state.characters.find((c) => isCompanion(c.playerId));
  const fighting = Boolean(state.combat?.active);

  if (ally) {
    return step === 'leave' ? (
      <div className="rounded-xl bg-raised p-4">
        <p className="text-sm">{ally.name} vai embora com a própria ficha e não volta.</p>
        <div className="mt-3 flex gap-2">
          <button type="button" onClick={() => { setStep('closed'); onRemove(); }} className="btn btn-danger flex-1">Despedir</button>
          <button type="button" onClick={() => setStep('closed')} className="btn btn-quiet flex-1">Manter</button>
        </div>
      </div>
    ) : (
      <button type="button" disabled={fighting} onClick={() => setStep('leave')} className="btn btn-ghost w-full">Despedir {ally.name}</button>
    );
  }
  if (step !== 'add') {
    return (
      <button type="button" disabled={fighting || state.campaign.phase === 'finished'} onClick={() => setStep('add')} className="btn btn-quiet w-full"><UserPlus className="size-5" /> Chamar um companheiro</button>
    );
  }
  return (
    <form
      className="space-y-4 rounded-xl bg-raised p-4"
      onSubmit={(e) => {
        e.preventDefault();
        onAdd(name, role);
        setStep('closed');
        setName('');
      }}
    >
      <p className="text-sm text-slate-300">A IA cuida dele: ajuda nas lutas e dá apoio, mas quem decide o rumo é você.</p>
      <div>
        <label htmlFor="ally-name" className="field-label">Nome</label>
        <input id="ally-name" required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="Lia" className="field" />
      </div>
      <div>
        <label htmlFor="ally-role" className="field-label">O que ele faz</label>
        <select id="ally-role" value={role} onChange={(e) => setRole(e.target.value)} className="field">
          {archetypes.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <p className="field-hint">{archetypes.find((a) => a.id === role)?.tagline}</p>
      </div>
      <div className="flex gap-2">
        <button type="submit" disabled={!name.trim()} className="btn btn-primary flex-1">Chamar</button>
        <button type="button" onClick={() => setStep('closed')} className="btn btn-quiet flex-1">Cancelar</button>
      </div>
    </form>
  );
};
