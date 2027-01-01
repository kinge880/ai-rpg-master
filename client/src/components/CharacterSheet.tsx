import React, { useState } from 'react';
import type { Character, CombatStance } from '@rpg/shared';
import { ATTRIBUTE_KEYS, ATTRIBUTE_LABELS, CONDITION_RULES, SKILLS } from '@rpg/shared';
import { Backpack, Coins, Heart, Shield, Sparkles, Swords, Zap } from 'lucide-react';

interface CharacterSheetProps {
  character: Character;
  onChangeStance?: (stance: CombatStance) => void;
}

export const CharacterSheet: React.FC<CharacterSheetProps> = ({ character, onChangeStance }) => {
  const [subTab, setSubTab] = useState<'skills' | 'abilities' | 'inventory'>('skills');

  const hpPct = Math.max(0, Math.min(100, (character.hpCurrent / character.hpMax) * 100));
  const pePct = Math.max(0, Math.min(100, (character.peCurrent / character.peMax) * 100));
  const xpNext = character.level * 100;
  const initials = character.name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="space-y-4 pb-6">
      {/* Hero Header Card (D&D Beyond Mobile Aesthetic) */}
      <div className="rounded-2xl bg-gradient-to-br from-[#192031] via-[#131722] to-[#0e111a] border border-[#d4a853]/35 p-4 shadow-xl">
        <div className="flex items-center gap-3.5">
          {character.portraitUrl ? (
            <img
              src={character.portraitUrl}
              alt={character.name}
              className="w-16 h-16 rounded-2xl object-cover border-2 border-[#d4a853]/70 shadow-lg shrink-0"
            />
          ) : (
            <div
              className="w-16 h-16 rounded-2xl flex items-center justify-center font-display text-xl font-bold text-white border-2 border-[#d4a853]/70 shadow-inner shrink-0"
              style={{ backgroundColor: character.avatarColor || '#3b4254' }}
            >
              {initials || 'PJ'}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-lg font-bold text-[#f3d48b] truncate">{character.name}</h2>
            <p className="text-xs text-slate-300">
              {character.race} · {character.archetype} · <span className="text-[#d4a853] font-semibold">Nível {character.level}</span>
            </p>
            <div className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-400">
              <span>XP {character.xp}/{xpNext}</span>
              <span>·</span>
              <span className="inline-flex items-center gap-1 text-amber-300 font-medium">
                <Coins className="w-3 h-3" /> {character.gold} PO
              </span>
            </div>
          </div>

          {/* 3 Defenses (D20 SF) */}
          <div className="grid grid-cols-3 gap-1 shrink-0">
            <div className="flex flex-col items-center justify-center bg-[#0b0d12]/80 border border-emerald-500/35 rounded-lg px-2 py-1.5">
              <span className="font-display text-sm font-bold leading-none text-emerald-300">
                {character.defenses?.fortitude ?? 10 + (character.attributes.CON ?? 0)}
              </span>
              <span className="text-[8px] uppercase tracking-wider text-slate-400 mt-0.5">FORT</span>
            </div>
            <div className="flex flex-col items-center justify-center bg-[#0b0d12]/80 border border-[#d4a853]/50 rounded-lg px-2 py-1.5">
              <span className="font-display text-sm font-bold leading-none text-[#f3d48b]">
                {character.defenses?.reflexos ?? character.defense}
              </span>
              <span className="text-[8px] uppercase tracking-wider text-slate-400 mt-0.5">REFL</span>
            </div>
            <div className="flex flex-col items-center justify-center bg-[#0b0d12]/80 border border-purple-500/35 rounded-lg px-2 py-1.5">
              <span className="font-display text-sm font-bold leading-none text-purple-300">
                {character.defenses?.vontade ?? 10 + (character.attributes.SAB ?? 0)}
              </span>
              <span className="text-[8px] uppercase tracking-wider text-slate-400 mt-0.5">VONT</span>
            </div>
          </div>
        </div>

        {/* Combat Stance Switcher */}
        {onChangeStance && (
          <div className="grid grid-cols-3 gap-1 bg-[#0b0d12]/80 p-1 rounded-xl border border-slate-800 mt-3">
            {[
              { id: 'normal', label: 'Normal' },
              { id: 'defensive', label: 'Defensiva (-4/+2)' },
              { id: 'total_defense', label: 'Defesa Total (+4)' },
            ].map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => onChangeStance(st.id as CombatStance)}
                className={`py-1 rounded-lg text-[10px] font-semibold transition ${
                  (character.stance || 'normal') === st.id
                    ? 'bg-[#d4a853] text-[#0b0d12]'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>
        )}

        {/* HP & PE Bars */}
        <div className="grid grid-cols-2 gap-3 mt-4">
          <div className="bg-[#0b0d12]/70 rounded-xl p-2.5 border border-rose-500/25">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="flex items-center gap-1 font-semibold text-rose-300">
                <Heart className="w-3.5 h-3.5 fill-rose-500/40" /> Vida (HP)
              </span>
              <span className="font-bold text-white">
                {character.hpCurrent}/{character.hpMax}
              </span>
            </div>
            <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-rose-600 to-rose-400 transition-all duration-300"
                style={{ width: `${hpPct}%` }}
              />
            </div>
          </div>

          <div className="bg-[#0b0d12]/70 rounded-xl p-2.5 border border-sky-500/25">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="flex items-center gap-1 font-semibold text-sky-300">
                <Zap className="w-3.5 h-3.5 fill-sky-400/40" /> Energia (PE)
              </span>
              <span className="font-bold text-white">
                {character.peCurrent}/{character.peMax}
              </span>
            </div>
            <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-sky-600 to-cyan-400 transition-all duration-300"
                style={{ width: `${pePct}%` }}
              />
            </div>
          </div>
        </div>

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
                  className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-rose-950/70 border border-rose-500/40 text-rose-200"
                >
                  {cond}
                  {rule ? ` (${rule.effect})` : ''}
                </span>
              );
            })}
          </div>
        )}
      </div>

      {/* 6 Attributes Grid */}
      <div className="grid grid-cols-3 gap-2.5">
        {ATTRIBUTE_KEYS.map((key) => {
          const val = character.attributes[key] ?? 0;
          const baseScore = character.attributeScores?.[key];
          const label = ATTRIBUTE_LABELS[key];
          return (
            <div
              key={key}
              className="rounded-xl bg-[#131722] border border-slate-700/70 hover:border-[#d4a853]/50 p-2.5 text-center transition"
            >
              <div className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
                {label.name}
              </div>
              <div className="font-display text-2xl font-bold text-[#f3d48b] my-0.5">
                {val >= 0 ? `+${val}` : val}
              </div>
              <div className="text-[10px] font-semibold text-[#d4a853]/80">
                {key} {baseScore !== undefined ? `· ${baseScore}` : ''}
              </div>
            </div>
          );
        })}
      </div>

      {/* Internal Tabs */}
      <div className="grid grid-cols-3 gap-1 bg-[#131722] p-1 rounded-xl border border-slate-800">
        <button
          onClick={() => setSubTab('skills')}
          className={`py-2 rounded-lg text-xs font-semibold transition ${
            subTab === 'skills' ? 'bg-[#d4a853] text-[#0b0d12]' : 'text-slate-400 hover:text-white'
          }`}
        >
          Perícias
        </button>
        <button
          onClick={() => setSubTab('abilities')}
          className={`py-2 rounded-lg text-xs font-semibold transition ${
            subTab === 'abilities' ? 'bg-[#d4a853] text-[#0b0d12]' : 'text-slate-400 hover:text-white'
          }`}
        >
          Habilidades
        </button>
        <button
          onClick={() => setSubTab('inventory')}
          className={`py-2 rounded-lg text-xs font-semibold transition ${
            subTab === 'inventory' ? 'bg-[#d4a853] text-[#0b0d12]' : 'text-slate-400 hover:text-white'
          }`}
        >
          Inventário
        </button>
      </div>

      {subTab === 'skills' && (
        <div className="rounded-xl bg-[#131722] border border-slate-800 divide-y divide-slate-800/80">
          {SKILLS.map((sk) => {
            const prof = character.proficientSkills.includes(sk.id);
            const mod = (character.attributes[sk.attribute] ?? 0) + (prof ? 2 : 0);
            return (
              <div key={sk.id} className="flex items-center justify-between px-3.5 py-2.5 text-sm">
                <div className="flex items-center gap-2.5">
                  <span
                    className={`w-2.5 h-2.5 rounded-full border ${
                      prof ? 'bg-[#d4a853] border-[#f3d48b]' : 'border-slate-600'
                    }`}
                  />
                  <span className={prof ? 'text-white font-medium' : 'text-slate-400'}>{sk.name}</span>
                  <span className="text-[10px] text-slate-500 uppercase">{sk.attribute}</span>
                </div>
                <span className={`font-bold ${prof ? 'text-[#f3d48b]' : 'text-slate-300'}`}>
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
            <div key={ab.id} className="rounded-xl bg-[#131722] border border-slate-700/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#d4a853]" />
                  <h4 className="font-semibold text-white text-sm">{ab.name}</h4>
                </div>
                <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-400/30">
                  {ab.costPE} PE
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-1.5 leading-relaxed">{ab.description}</p>
              {ab.damageDice && (
                <div className="mt-2 inline-flex items-center gap-1 text-[11px] text-rose-300 font-medium">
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
              className="rounded-xl bg-[#131722] border border-slate-800 p-3 flex items-start justify-between gap-3"
            >
              <div className="flex items-start gap-2.5">
                <Backpack className="w-4 h-4 text-[#d4a853] mt-0.5 shrink-0" />
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-white">{item.name}</span>
                    {item.equipped && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                        Equipado
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">{item.description}</p>
                </div>
              </div>
              <span className="text-xs font-bold text-slate-300 shrink-0">x{item.quantity}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
