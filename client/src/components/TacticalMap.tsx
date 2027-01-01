import React from 'react';
import type { CombatState, EnemyHealthStatus, TacticalMapView, TacticalTileType } from '@rpg/shared';

interface TacticalMapProps {
  tacticalMap?: TacticalMapView;
  combat?: CombatState;
  myPlayerId?: string;
  onMoveToken?: (x: number, y: number) => void;
}

export const ENEMY_STATUS: Record<EnemyHealthStatus, string> = {
  healthy: 'Inteiro',
  wounded: 'Ferido',
  critical: 'Quase caindo',
  down: 'Caído',
};

const TILE: Record<TacticalTileType, { label: string; className: string }> = {
  floor: { label: 'chão', className: 'bg-raised' },
  wall: { label: 'parede', className: 'bg-slate-800/60' },
  pillar: { label: 'pilar', className: 'bg-slate-600' },
  water: { label: 'água', className: 'bg-sky-900' },
  hazard: { label: 'perigo', className: 'bg-rose-900' },
  door: { label: 'porta', className: 'bg-amber-900' },
};

export const TacticalMap: React.FC<TacticalMapProps> = ({ tacticalMap, combat, myPlayerId, onMoveToken }) => {
  if (!tacticalMap) return null;
  const turn = combat?.active ? combat.initiativeOrder[combat.currentTurnIndex] : undefined;
  const myTurn = Boolean(turn?.playerId && turn.playerId === myPlayerId);

  return (
    <section>
      <h3 className="text-xl">{tacticalMap.title}</h3>
      <p className="mt-1 text-sm text-slate-300">
        {myTurn ? 'Sua vez. Toque em uma casa para se mover.' : turn ? `Vez de ${turn.name}.` : ''}
      </p>
      <div className="mt-3 grid gap-0.5" style={{ gridTemplateColumns: `repeat(${tacticalMap.width}, minmax(0, 1fr))` }}>
        {tacticalMap.tiles.map((row, y) =>
          row.map((tile, x) => {
            const token = tacticalMap.tokens.find((t) => t.x === x && t.y === y && t.status !== 'down');
            return (
              <button
                key={`${x}-${y}`}
                type="button"
                disabled={!myTurn || !onMoveToken || Boolean(token) || tile === 'wall' || tile === 'pillar'}
                onClick={() => onMoveToken?.(x, y)}
                aria-label={token ? token.name : `${tile === 'wall' || tile === 'pillar' ? '' : 'Mover para '}${TILE[tile].label}, coluna ${x + 1}, linha ${y + 1}`}
                className={`grid aspect-square place-items-center rounded-sm enabled:hover:outline-2 enabled:hover:outline-lamp ${TILE[tile].className}`}
              >
                {token && (
                  <span
                    className={`grid size-[88%] place-items-center rounded-full text-xs font-bold text-white ${turn?.tokenId === token.id ? 'outline-2 outline-offset-1 outline-lamp' : ''}`}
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
      <ul className="mt-3 divide-y divide-line">
        {tacticalMap.tokens.map((t) => (
          <li key={t.id} className="flex items-center gap-3 py-2.5 text-sm">
            <span className="size-3 shrink-0 rounded-full" style={{ background: t.color }} />
            <span className="min-w-0 flex-1 truncate font-semibold">{t.name}</span>
            <span className="text-slate-300">{t.hpCurrent !== undefined ? `Vida ${t.hpCurrent}/${t.hpMax}` : t.status && ENEMY_STATUS[t.status]}</span>
          </li>
        ))}
      </ul>
    </section>
  );
};
