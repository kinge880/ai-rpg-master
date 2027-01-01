import React, { useState } from 'react';
import type { Character, CombatStance } from '@rpg/shared';
import { ATTRIBUTE_KEYS, ATTRIBUTE_LABELS, CONDITION_RULES, SKILLS } from '@rpg/shared';
import { Backpack, Coins, Sparkles, Swords } from 'lucide-react';
import { Portrait } from './Portrait';

interface CharacterSheetProps {
  character: Character;
  onChangeStance?: (stance: CombatStance) => void;
  /** Leva item ou habilidade para a caixa de ação da história. */
  onUse?: (name: string) => void;
}

export const CharacterSheet: React.FC<CharacterSheetProps> = ({ character, onChangeStance, onUse }) => {
  const [subTab, setSubTab] = useState<'skills' | 'abilities' | 'inventory'>('inventory');

  const hpPct = Math.max(0, Math.min(100, (character.hpCurrent / character.hpMax) * 100));
  const pePct = Math.max(0, Math.min(100, (character.peCurrent / character.peMax) * 100));
  const xpNext = character.level * 100;

  return (
    <div className="space-y-4 pb-6">
      <div>
        <div className="flex items-center gap-4">
          <Portrait name={character.name} url={character.portraitUrl} color={character.avatarColor} className="size-20 rounded-xl text-3xl" />
          <div className="min-w-0 flex-1">
            <h3 className="text-2xl leading-tight">{character.name}</h3>
            <p className="text-sm text-slate-300">{character.race}, {character.archetype}</p>
            <p className="mt-1 flex flex-wrap items-center gap-x-3 text-sm text-slate-300">
              <span>Nível {character.level}</span>
              <span>{character.xp}/{xpNext} XP</span>
              <span className="inline-flex items-center gap-1 font-semibold text-lamp"><Coins className="size-3.5" /> {character.gold} PO</span>
            </p>
          </div>
        </div>

        <dl className="mt-5 grid grid-cols-2 gap-4">
          {[
            { label: 'Vida', value: character.hpCurrent, max: character.hpMax, pct: hpPct, tone: 'bg-ember' },
            { label: 'Energia', value: character.peCurrent, max: character.peMax, pct: pePct, tone: 'bg-sky-400' },
          ].map((bar) => (
            <div key={bar.label}>
              <div className="flex items-baseline justify-between text-sm">
                <dt className="text-slate-300">{bar.label}</dt>
                <dd className="font-semibold tabular-nums">{bar.value}/{bar.max}</dd>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-line"><div className={`h-full rounded-full ${bar.tone}`} style={{ width: `${bar.pct}%` }} /></div>
            </div>
          ))}
        </dl>

        <dl className="mt-5 flex justify-between gap-2 text-sm">
          {[
            ['Fortitude', character.defenses?.fortitude ?? 10 + (character.attributes.CON ?? 0)],
            ['Reflexos', character.defenses?.reflexos ?? character.defense],
            ['Vontade', character.defenses?.vontade ?? 10 + (character.attributes.SAB ?? 0)],
          ].map(([label, value]) => (
            <div key={label} className="flex items-baseline gap-2"><dt className="text-slate-400">{label}</dt><dd className="font-display text-xl font-semibold">{value}</dd></div>
          ))}
        </dl>

        {onChangeStance && (
          <fieldset className="mt-5">
            <legend className="text-sm text-slate-300">Postura no combate</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {[
                { id: 'normal', label: 'Normal' },
                { id: 'defensive', label: 'Defensiva, -4 e +2' },
                { id: 'total_defense', label: 'Defesa total, +4' },
              ].map((st) => (
                <button key={st.id} type="button" aria-pressed={(character.stance || 'normal') === st.id} onClick={() => onChangeStance(st.id as CombatStance)} className="chip">
                  {st.label}
                </button>
              ))}
            </div>
          </fieldset>
        )}

        {character.hpCurrent <= 0 && (
          <div role="status" className="mt-3 rounded-xl border border-rose-500/60 bg-rose-950/80 px-3 py-2 text-xs font-semibold text-rose-100">
            {character.conditions.includes('Morto')
              ? `${character.name} morreu.`
              : `${character.name} está inconsciente e morre ao chegar a ${character.deathThreshold} PV.${
                  character.conditions.includes('Sangrando') ? ' Perde 1 PV por rodada até ser socorrido.' : ''
                }`}
          </div>
        )}

        {character.conditions.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mt-3">
            {character.conditions.map((cond) => {
              const rule = CONDITION_RULES[cond];
              return (
                <span
                  key={cond}
                  title={rule?.effect}
                  className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-rose-950/70 border border-rose-500/40 text-rose-200"
                >
                  {cond}
                  {rule ? ` (${rule.effect})` : ''}
                </span>
              );
            })}
          </div>
        )}
      </div>

      <dl className="grid grid-cols-6 rounded-xl bg-panel py-3">
        {ATTRIBUTE_KEYS.map((key) => {
          const val = character.attributes[key] ?? 0;
          return (
            <div key={key} className="flex flex-col-reverse items-center" title={`${ATTRIBUTE_LABELS[key].name}${character.attributeScores?.[key] !== undefined ? ` ${character.attributeScores[key]}` : ''}`}>
              <dt className="text-xs text-slate-400"><span aria-hidden="true">{key}</span><span className="sr-only">{ATTRIBUTE_LABELS[key].name}</span></dt>
              <dd className="font-display text-2xl leading-tight font-semibold">{val >= 0 ? `+${val}` : val}</dd>
            </div>
          );
        })}
      </dl>

      <div className="grid grid-cols-3 border-b border-line">
        {([['inventory', 'Itens'], ['abilities', 'Habilidades'], ['skills', 'Perícias']] as const).map(([id, label]) => (
          <button key={id} type="button" aria-pressed={subTab === id} onClick={() => setSubTab(id)} className="-mb-px min-h-11 border-b-2 border-transparent text-sm font-semibold text-slate-400 hover:text-white aria-pressed:border-lamp aria-pressed:text-slate-100">
            {label}
          </button>
        ))}
      </div>

      {subTab === 'skills' && (
        <div className="rounded-xl bg-panel border border-slate-800 divide-y divide-slate-800/80">
          {SKILLS.map((sk) => {
            const prof = character.proficientSkills.includes(sk.id);
            const mod = (character.attributes[sk.attribute] ?? 0) + (prof ? 2 : 0);
            return (
              <div key={sk.id} className="flex items-center justify-between px-3.5 py-2.5 text-sm">
                <div className="flex items-center gap-2.5">
                  <span
                    className={`w-2.5 h-2.5 rounded-full border ${
                      prof ? 'bg-lamp border-lamp-soft' : 'border-slate-600'
                    }`}
                  />
                  <span className={prof ? 'text-white font-medium' : 'text-slate-400'}>{sk.name}</span>
                  <span className="text-xs text-slate-500 uppercase">{sk.attribute}</span>
                </div>
                <span className={`font-bold ${prof ? 'text-lamp-soft' : 'text-slate-300'}`}>
                  {mod >= 0 ? `+${mod}` : mod}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {subTab === 'abilities' && (
        <div className="space-y-2.5">
          {character.abilities.map((ab) => (
            <div key={ab.id} className="rounded-xl bg-panel border border-slate-700/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-lamp" />
                  <h4 className="font-semibold text-white text-sm">{ab.name}</h4>
                </div>
                <span className="text-xs font-bold px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-400/30">
                  {ab.costPE} PE
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-1.5 leading-relaxed">{ab.description}</p>
              {onUse && (
                <button type="button" disabled={character.peCurrent < ab.costPE} onClick={() => onUse(ab.name)} className="btn btn-quiet mt-3">
                  {character.peCurrent < ab.costPE ? 'Sem energia' : 'Usar'}
                </button>
              )}
              {ab.damageDice && (
                <div className="mt-2 inline-flex items-center gap-1 text-xs text-rose-300 font-medium">
                  <Swords className="w-3 h-3" /> Dano: {ab.damageDice}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {subTab === 'inventory' && (
        <div className="space-y-2">
          {character.inventory.map((item) => (
            <div
              key={item.id}
              className="rounded-xl bg-panel border border-slate-800 p-3 flex items-start justify-between gap-3"
            >
              <div className="flex items-start gap-2.5">
                <Backpack className="w-4 h-4 text-lamp mt-0.5 shrink-0" />
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-white">{item.name}</span>
                    {item.equipped && (
                      <span className="text-xs px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                        Equipado
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">{item.description}</p>
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-2">
                <span className="text-sm font-semibold text-slate-300">×{item.quantity}</span>
                {onUse && item.type !== 'armor' && (
                  <button type="button" onClick={() => onUse(item.name)} className="btn btn-quiet px-3">Usar</button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
