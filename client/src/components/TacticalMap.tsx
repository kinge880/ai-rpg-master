import React from 'react';
import type { CombatState, TacticalMapState, TacticalTileType } from '@rpg/shared';
import { Shield, Swords } from 'lucide-react';

interface TacticalMapProps {
  tacticalMap?: TacticalMapState;
  combat?: CombatState;
  myPlayerId?: string;
  onMoveToken?: (x: number, y: number) => void;
}

const TILE_STYLES: Record<TacticalTileType, string> = {
  floor: 'bg-[#212736] border-[#2e364a] hover:border-[#d4a853]/60',
  wall: 'bg-[#0b0d13] border-[#161a24] shadow-inner',
  pillar: 'bg-[#171b26] border-slate-600/60',
  water: 'bg-sky-950/80 border-sky-700/40',
  hazard: 'bg-rose-950/70 border-rose-700/50',
  door: 'bg-amber-950/70 border-amber-600/50',
};

export const TacticalMap: React.FC<TacticalMapProps> = ({
  tacticalMap,
  combat,
  myPlayerId,
  onMoveToken,
}) => {
  if (!tacticalMap) {
    return (
      <div className="rounded-2xl bg-[#131722] border border-slate-800 p-8 text-center text-slate-400">
        <Swords className="w-10 h-10 text-[#d4a853]/60 mx-auto mb-3" />
        <p className="font-display text-base text-[#f3d48b]">Nenhum Combate Tático Ativo</p>
        <p className="text-xs mt-1">
          Quando o grupo entrar em combate, o grid tático aparecerá automaticamente aqui.
        </p>
      </div>
    );
  }

  const activeEntry = combat?.active ? combat.initiativeOrder[combat.currentTurnIndex] : undefined;
  const isMyTurn = Boolean(activeEntry?.playerId && activeEntry.playerId === myPlayerId);

  return (
    <div className="space-y-3 pb-4">
      {/* Initiative Bar */}
      {combat && (
        <div className="rounded-xl bg-[#131722] border border-[#d4a853]/30 p-3">
          <div className="flex items-center justify-between text-xs mb-2">
            <span className="font-display font-bold text-[#f3d48b]">
              {tacticalMap.title} · Rodada {combat.round}
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                isMyTurn
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/50 animate-pulse'
                  : 'bg-slate-800 text-slate-300'
              }`}
            >
              {isMyTurn ? 'SEU TURNO!' : `Turno: ${activeEntry?.name || '-'}`}
            </span>
          </div>
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {combat.initiativeOrder.map((entry, idx) => {
              const active = combat.active && idx === combat.currentTurnIndex;
              return (
                <div
                  key={entry.tokenId}
                  className={`shrink-0 px-2.5 py-1.5 rounded-lg border text-xs flex items-center gap-1.5 ${
                    active
                      ? 'bg-[#d4a853]/20 border-[#d4a853] text-[#f3d48b] font-bold'
                      : 'bg-[#0b0d12] border-slate-800 text-slate-400'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      entry.kind === 'enemy' ? 'bg-rose-500' : 'bg-sky-400'
                    }`}
                  />
                  <span>{entry.name}</span>
                  <span className="text-[10px] opacity-70">({entry.initiative})</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Dungeon Grid */}
      <div className="rounded-2xl bg-[#0b0d12] border-2 border-[#343c52] p-2.5 shadow-2xl overflow-x-auto">
        <div
          className="grid gap-1 mx-auto"
          style={{
            gridTemplateColumns: `repeat(${tacticalMap.width}, minmax(30px, 1fr))`,
            maxWidth: `${tacticalMap.width * 44}px`,
          }}
        >
          {tacticalMap.tiles.map((row, y) =>
            row.map((tile, x) => {
              const token = tacticalMap.tokens.find((t) => t.x === x && t.y === y && t.hpCurrent > 0);
              const isActiveToken = token && activeEntry?.tokenId === token.id;

              return (
                <button
                  key={`${x}-${y}`}
                  type="button"
                  onClick={() => onMoveToken?.(x, y)}
                  className={`aspect-square rounded border relative flex items-center justify-center transition ${TILE_STYLES[tile]}`}
                  title={`${x},${y} (${tile})`}
                >
                  {tile === 'pillar' && (
                    <div className="w-3/5 h-3/5 rounded-full bg-slate-600/50 border border-slate-400/30" />
                  )}

                  {token && (
                    <div
                      className={`w-[86%] h-[86%] rounded-full flex flex-col items-center justify-center text-[10px] font-bold text-white shadow-md relative ${
                        isActiveToken ? 'ring-2 ring-[#f3d48b] ring-offset-1 ring-offset-[#0b0d12]' : ''
                      }`}
                      style={{ backgroundColor: token.color }}
                    >
                      <span className="leading-none">{token.avatarInitials}</span>
                      <div className="absolute -bottom-1 left-1 right-1 h-1 rounded-full bg-black/80 overflow-hidden">
                        <div
                          className={`h-full ${token.kind === 'enemy' ? 'bg-rose-400' : 'bg-emerald-400'}`}
                          style={{ width: `${Math.max(0, (token.hpCurrent / token.hpMax) * 100)}%` }}
                        />
                      </div>
                    </div>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Token Legend */}
      <div className="grid grid-cols-2 gap-2">
        {tacticalMap.tokens.map((t) => (
          <div
            key={t.id}
            className="rounded-lg bg-[#131722] border border-slate-800 px-3 py-2 flex items-center justify-between text-xs"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: t.color }} />
              <span className="truncate text-slate-200 font-medium">{t.name}</span>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-slate-400 shrink-0">
              <span>{t.hpCurrent}/{t.hpMax} HP</span>
              <span className="inline-flex items-center gap-0.5">
                <Shield className="w-3 h-3 text-[#d4a853]" /> {t.defense}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
