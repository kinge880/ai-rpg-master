import React from 'react';
import type { Character, CombatState, EnemyHealthStatus, Scenery, TacticalMapView, TacticalTileType } from '@rpg/shared';
import { SCENERY, characterSpeed, reachable } from '@rpg/shared';
import { Anchor, Armchair, Columns2, Cpu, DoorOpen, Flame, Mountain, ShoppingCart, TreePine, Waves, type LucideIcon } from 'lucide-react';

interface TacticalMapProps {
  tacticalMap?: TacticalMapView;
  combat?: CombatState;
  me?: Character;
  onMoveToken?: (x: number, y: number) => void;
  /** Só o tabuleiro, para a TV. */
  boardOnly?: boolean;
}

export const ENEMY_STATUS: Record<EnemyHealthStatus, string> = {
  healthy: 'Inteiro',
  wounded: 'Ferido',
  critical: 'Quase caindo',
  down: 'Caído',
};

const LABEL: Record<TacticalTileType, string> = { floor: 'chão', wall: 'parede', pillar: 'pilar', water: 'água', hazard: 'perigo', door: 'porta' };

/** Chão, parede e obstáculo de cada lugar. Água, perigo e porta têm a mesma cor em todos. */
const LOOK: Record<Scenery, { floor: string; wall: string; pillar: string; icon: LucideIcon }> = {
  masmorra: { floor: '#2b3040', wall: '#171a24', pillar: '#4a5268', icon: Columns2 },
  floresta: { floor: '#25392b', wall: '#12211a', pillar: '#2f5a3a', icon: TreePine },
  taverna: { floor: '#40301f', wall: '#21180f', pillar: '#6a4a29', icon: Armchair },
  caverna: { floor: '#35302d', wall: '#191614', pillar: '#57504a', icon: Mountain },
  rua: { floor: '#373a3f', wall: '#1c1e23', pillar: '#5d5140', icon: ShoppingCart },
  navio: { floor: '#46372a', wall: '#14283a', pillar: '#6e5233', icon: Anchor },
  instalacao: { floor: '#26363d', wall: '#111b20', pillar: '#3f5c68', icon: Cpu },
};
const SHARED: Partial<Record<TacticalTileType, { color: string; icon: LucideIcon }>> = {
  water: { color: '#1d4e6b', icon: Waves },
  hazard: { color: '#7a2c22', icon: Flame },
  door: { color: '#6b4a1e', icon: DoorOpen },
};

export const TacticalMap: React.FC<TacticalMapProps> = ({ tacticalMap, combat, me, onMoveToken, boardOnly }) => {
  if (!tacticalMap) return null;
  const turn = combat?.active ? combat.initiativeOrder[combat.currentTurnIndex] : undefined;
  const mine = me && tacticalMap.tokens.find((t) => t.id === `char-${me.id}`);
  const myTurn = Boolean(mine && turn?.tokenId === mine.id);
  const scenery = tacticalMap.scenery ?? 'masmorra';
  const look = LOOK[scenery];
  const nameOf = (tile: TacticalTileType) => SCENERY[scenery].names[tile] ?? LABEL[tile];
  const left = me && mine ? Math.max(0, characterSpeed(me) - (combat?.moved?.[mine.id] ?? 0)) : 0;
  const open = myTurn && mine && onMoveToken ? reachable(tacticalMap, mine, left) : new Map<string, number>();
  const shown = new Set(tacticalMap.tiles.flat());

  return (
    <section>
      {!boardOnly && <h3 className="text-xl">{tacticalMap.title}</h3>}
      {!boardOnly && <p className="mt-1 text-sm text-slate-300">
        {myTurn ? (left > 0 ? `Sua vez. Você ainda anda ${left === 1 ? '1 casa' : `${left} casas`}: toque em uma casa acesa.` : 'Sua vez. Você já andou tudo neste turno.') : turn ? `Vez de ${turn.name}.` : ''}
      </p>}
      <div className="mt-3 grid gap-0.5" style={{ gridTemplateColumns: `repeat(${tacticalMap.width}, minmax(0, 1fr))` }}>
        {tacticalMap.tiles.map((row, y) =>
          row.map((tile, x) => {
            const token = tacticalMap.tokens.find((t) => t.x === x && t.y === y && t.status !== 'down');
            const cost = open.get(`${x},${y}`);
            const free = Boolean(cost) && !token;
            const Icon = tile === 'pillar' ? look.icon : SHARED[tile]?.icon;
            return (
              <button
                key={`${x}-${y}`}
                type="button"
                disabled={!free}
                onClick={() => onMoveToken?.(x, y)}
                aria-label={token ? token.name : `${free ? 'Mover para ' : ''}${nameOf(tile)}, coluna ${x + 1}, linha ${y + 1}`}
                style={{ background: SHARED[tile]?.color ?? look[tile as 'floor' | 'wall' | 'pillar'] }}
                className={`relative grid aspect-square place-items-center rounded-sm ${free ? 'ring-1 ring-lamp/70 ring-inset hover:ring-2 hover:ring-lamp' : ''}`}
              >
                {free && <span className="absolute inset-0 rounded-sm bg-lamp/20" />}
                {!token && Icon && <Icon className="size-3/5 text-white/50" aria-hidden="true" />}
                {token && (
                  <span
                    className={`relative grid size-[88%] place-items-center rounded-full ${boardOnly ? 'text-[clamp(0.9rem,1.2vw,1.5rem)]' : 'text-xs'} font-bold text-white ${turn?.tokenId === token.id ? 'outline-2 outline-offset-1 outline-lamp' : ''}`}
                    style={{ background: token.color }}
                  >
                    {token.avatarInitials}
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
      {!boardOnly && <><ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-400">
        {shown.has('pillar') && <li className="flex items-center gap-1.5"><look.icon className="size-4" aria-hidden="true" /> {nameOf('pillar')}: bloqueia</li>}
        {shown.has('water') && <li className="flex items-center gap-1.5"><Waves className="size-4" aria-hidden="true" /> {nameOf('water')}: custa 2</li>}
        {shown.has('hazard') && <li className="flex items-center gap-1.5"><Flame className="size-4" aria-hidden="true" /> {nameOf('hazard')}: machuca quem para ali</li>}
      </ul>
      <ul className="mt-3 divide-y divide-line">
        {tacticalMap.tokens.map((t) => (
          <li key={t.id} className="flex items-center gap-3 py-2.5 text-sm">
            <span className="size-3 shrink-0 rounded-full" style={{ background: t.color }} />
            <span className="min-w-0 flex-1 truncate"><span className="font-semibold">{t.name}</span>{t.affected?.length ? <span className="text-sky-300"> {t.affected.join(', ')}</span> : null}</span>
            <span className="text-slate-300">{t.hpCurrent !== undefined ? `Vida ${t.hpCurrent}/${t.hpMax}` : t.status && ENEMY_STATUS[t.status]}</span>
          </li>
        ))}
      </ul></>}
    </section>
  );
};
