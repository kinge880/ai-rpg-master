import React, { useState } from 'react';
import type { Ability, Character, CombatState, InventoryItem, ItemUse, TacticalMapView } from '@rpg/shared';
import { abilityEffect, abilityReach, canReach, characterSpeed, itemUse, planApproach, weaponReach } from '@rpg/shared';
import { FlaskConical, Footprints, HeartPulse, Shield, Sparkles, Swords, X, Zap } from 'lucide-react';
import { ENEMY_STATUS } from '../components/TacticalMap';

interface ActionCardsProps {
  me: Character;
  combat: CombatState;
  map: TacticalMapView;
  onAct: (text: string) => void;
  onMove: (x: number, y: number) => void;
  /** Gasta a vez em defesa total. */
  onDefend: () => void;
}

interface Card {
  key: string;
  title: string;
  icon: typeof Swords;
  /** Dano ou efeito. */
  gain: string;
  cost?: number;
  /** Alcance, ou o que impede. */
  note: string;
  blocked?: boolean;
  act: () => void;
}

const USE_WORDS: Partial<Record<ItemUse['what'], string>> = { hp: 'Vida', pe: 'Energia', xp: 'Experiência', gold: 'Dinheiro' };
const useLabel = (u: ItemUse) => `${u.change === 'gain' ? 'Dá' : 'Tira'} ${u.name ?? USE_WORDS[u.what] ?? 'um efeito'}`;

const squares = (n: number) => (n === 1 ? '1 casa' : `${n} casas`);

/**
 * O que a ficha permite fazer agora, com custo, dano e alcance. Um toque declara a ação.
 * É um atalho: a caixa de texto continua embaixo para qualquer outra ideia.
 */
export const ActionCards: React.FC<ActionCardsProps> = ({ me, combat, map, onAct, onMove, onDefend }) => {
  const [picked, setPicked] = useState<string>();
  const [asking, setAsking] = useState<{ title: string; reach: number }>();
  const self = map.tokens.find((t) => t.kind === 'player' && t.id === `char-${me.id}`);
  if (!self) return null;

  const left = Math.max(0, characterSpeed(me) - (combat.moved?.[self.id] ?? 0));
  const weapons = me.inventory.filter((i) => i.type === 'weapon' && i.damageDice).sort((a, b) => Number(b.equipped ?? false) - Number(a.equipped ?? false));
  const held = weapons.find((w) => w.equipped);
  const planFor = (id: string, reach: number) => planApproach(map, self.id, id, reach, left)!;
  const foes = map.tokens
    .filter((t) => t.kind === 'enemy' && t.status !== 'down')
    .map((t) => ({ ...t, path: planFor(t.id, weaponReach(held)) }))
    .sort((a, b) => Number(a.path.status === 'far') - Number(b.path.status === 'far') || a.path.cost - b.path.cost);
  const target = foes.find((t) => t.id === picked) ?? foes[0];
  const friends = map.tokens.filter((t) => t.kind === 'player');

  const strike = (reach: number): Pick<Card, 'note' | 'blocked'> => {
    const plan = planFor(target.id, reach);
    if (plan.status === 'far') return { note: 'Longe demais', blocked: true };
    return { note: plan.status === 'move' ? `Anda ${squares(plan.cost)}` : reach > 1 ? `Alcança ${squares(reach)}` : 'Ao lado' };
  };
  const wounded = friends.filter((t) => (t.hpCurrent ?? 1) < (t.hpMax ?? 1));
  const healing = (title: string, icon: typeof Swords, gain: string, cost?: number): Card => {
    const near = wounded.filter((t) => canReach(map, self, t, 1));
    return {
      key: title,
      title,
      icon,
      gain,
      cost,
      note: wounded.length === 0 ? 'Ninguém ferido' : near.length === 0 ? 'Chegue ao lado' : near.length === 1 ? (near[0].id === self.id ? 'Em você' : `Em ${near[0].name}`) : 'Escolha quem',
      blocked: near.length === 0,
      act: () => (near.length === 1 ? onAct(`Uso ${title} em ${near[0].name}`) : setAsking({ title, reach: 1 })),
    };
  };
  const fromAbility = (ab: Ability): Card => {
    const base = { key: ab.id, title: ab.name, cost: ab.costPE };
    const effect = abilityEffect(ab);
    const use = (on?: string) => () => onAct(`Uso ${ab.name}${on ? ` ${on}` : ''}`);
    if (ab.damageDice && target) return { ...base, icon: Sparkles, gain: `${ab.damageDice} de dano`, ...strike(abilityReach(ab, held)), act: use(`contra ${target.name}`) };
    if (!effect) return { ...base, icon: Sparkles, gain: '', note: 'O Mestre decide', act: use() };
    if (effect.kind === 'heal') return healing(ab.name, HeartPulse, effect.note, ab.costPE);
    if (effect.kind === 'guard') {
      const pick = effect.reach > 0 && friends.length > 1;
      return { ...base, icon: Shield, gain: effect.note, note: pick ? 'Escolha quem' : effect.quick ? 'Sem gastar a vez' : 'Em você', act: pick ? () => setAsking({ title: ab.name, reach: effect.reach }) : use() };
    }
    if (effect.kind === 'fear') {
      const near = foes.filter((t) => canReach(map, self, t, effect.reach)).length;
      return { ...base, icon: Zap, gain: effect.note, note: near ? `${near} no alcance` : 'Ninguém perto', blocked: near === 0, act: use() };
    }
    if (effect.kind === 'expose') {
      const seen = Boolean(target && canReach(map, self, target, effect.reach));
      return { ...base, icon: Sparkles, gain: effect.note, note: seen ? 'Sem gastar a vez' : 'Fora de vista', blocked: !seen, act: use(`contra ${target?.name}`) };
    }
    return { ...base, icon: Footprints, gain: effect.note, note: 'Sem gastar a vez', act: use() };
  };

  const fromItem = (i: InventoryItem): Card[] => {
    const use = itemUse(i);
    if (!use) return [];
    const left = i.quantity > 1 ? `, tem ${i.quantity}` : '';
    if (use.what === 'hp' && use.change === 'gain') return [healing(i.name, FlaskConical, `Cura${left}`)];
    return [{ key: i.id, title: i.name, icon: FlaskConical, gain: `${useLabel(use)}${left}`, note: 'Em você', act: () => onAct(`Uso ${i.name}`) }];
  };

  const advance = target?.path.status === 'far' && target.path.cost > 0 ? target.path : undefined;
  const offers: Card[] = [
    ...(advance ? [{ key: 'andar', title: 'Aproximar', icon: Footprints, gain: `Rumo a ${target.name}`, note: `Anda ${squares(advance.cost)}`, act: () => onMove(advance.x, advance.y) }] : []),
    ...(target
      ? weapons.map((w) => ({ key: w.id, title: w.name, icon: Swords, gain: `${w.damageDice} de dano`, ...strike(weaponReach(w)), act: () => onAct(`Ataco ${target.name} com ${w.name}`) }))
      : []),
    ...(target && weapons.length === 0 ? [{ key: 'punhos', title: 'Punhos', icon: Swords, gain: '1d4 de dano', ...strike(1), act: () => onAct(`Ataco ${target.name}`) }] : []),
    ...me.abilities.map(fromAbility),
    ...me.inventory.flatMap(fromItem),
    { key: 'defesa', title: 'Defesa total', icon: Shield, gain: '+4 na defesa', note: 'Gasta a vez', act: onDefend },
  ];
  const cards = offers.map((c) => (c.cost !== undefined && c.cost > me.peCurrent ? { ...c, blocked: true, note: 'Sem energia' } : c));

  if (asking) {
    return (
      <div role="group" aria-label={`${asking.title} em quem?`} className="rounded-xl bg-raised p-3 flat:w-full">
        <div className="flex items-center justify-between">
          <p className="text-sm text-slate-300">{asking.title} em quem?</p>
          <button type="button" onClick={() => setAsking(undefined)} aria-label="Voltar às cartas" className="-mt-2 -mr-2 grid size-11 place-items-center rounded-lg text-slate-400 hover:text-white"><X className="size-4" /></button>
        </div>
        <div className="flex flex-wrap gap-2">
          {friends.filter((t) => canReach(map, self, t, asking.reach)).map((t) => (
            <button key={t.id} type="button" onClick={() => { setAsking(undefined); onAct(`Uso ${asking.title} em ${t.name}`); }} className="btn btn-quiet">
              {t.id === self.id ? 'Você' : t.name} <span className="font-normal text-slate-400">{t.hpCurrent}/{t.hpMax}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2 flat:w-full">
      {foes.length > 1 && (
        <div role="group" aria-label="Alvo" className="rail -mx-3 scroll-px-3 !gap-1.5 px-3 !pb-0 sm:mx-0 sm:px-0">
          {foes.map((t) => (
            <button key={t.id} type="button" aria-pressed={t.id === target.id} onClick={() => setPicked(t.id)} className="chip min-h-11">
              {t.name}{t.status && <span className="font-normal opacity-75">{t.path.status === 'far' ? 'Longe' : ENEMY_STATUS[t.status]}</span>}
            </button>
          ))}
        </div>
      )}
      <div role="group" aria-label={target ? `Ações contra ${target.name}` : 'Ações'} className="rail -mx-3 scroll-px-3 !gap-2 px-3 !pb-0 sm:mx-0 sm:px-0">
        {cards.map(({ key, title, icon: Icon, gain, cost, note, blocked, act }) => (
          <button
            key={key}
            type="button"
            disabled={blocked}
            onClick={act}
            className="relative flex w-40 flex-col rounded-xl border border-line bg-raised px-3 py-2.5 text-left enabled:hover:border-lamp disabled:opacity-50 short:w-44 short:py-1.5"
          >
            <span className="flex w-full items-start gap-2">
              <Icon className="mt-0.5 size-4 shrink-0 text-lamp" aria-hidden="true" />
              <span className="line-clamp-3 min-w-0 flex-1 flat:line-clamp-1 text-sm leading-tight font-semibold">{title}</span>
            </span>
            <span className="mt-auto pt-1.5 text-sm leading-snug text-slate-200">{gain}</span>
            <span className="flex w-full items-baseline justify-between gap-1 text-sm leading-snug">
              <span className={blocked ? 'text-ember' : 'text-slate-400'}>{note}</span>
              {cost !== undefined && <span className="shrink-0 text-sm font-semibold text-sky-300">{cost}<span className="sr-only"> de energia</span><Zap className="mb-0.5 ml-0.5 inline size-3 fill-current" aria-hidden="true" /></span>}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};
