import React from 'react';
import type { CampaignPublicState } from '@rpg/shared';
import { Portrait } from '../components/Portrait';

const Bar: React.FC<{ value: number; max: number; tone: string; label: string }> = ({ value, max, tone, label }) => (
  <div className="flex items-center gap-3 text-sm">
    <span className="w-14 text-slate-400">{label}</span>
    <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-line"><span className={`block h-full rounded-full ${tone}`} style={{ width: `${Math.max(0, Math.min(100, (value / Math.max(1, max)) * 100))}%` }} /></span>
    <span className="w-12 text-right tabular-nums">{value}/{max}</span>
  </div>
);

export const PartyPanel: React.FC<{ state: CampaignPublicState }> = ({ state }) => (
  <section>
    <h2 className="text-2xl">Jogadores</h2>
    {state.players.length === 0 && <p className="mt-2 text-slate-300">Ninguém entrou ainda. Mostre o QR Code para o grupo.</p>}
    <ul className="mt-2 divide-y divide-line">
      {state.players.map((p) => {
        const c = state.characters.find((ch) => ch.playerId === p.id);
        return (
          <li key={p.id} className="space-y-2 py-4">
            <div className="flex items-center gap-3">
              <Portrait name={c?.name ?? p.name} url={c?.portraitUrl} color={c?.avatarColor} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{c?.name ?? p.name}</p>
                <p className="truncate text-sm text-slate-400">{c ? `${p.name}, ${c.archetype}, ${c.gold} PO` : 'Escolhendo personagem'}</p>
              </div>
              <span className={`text-sm ${p.online ? 'text-emerald-400' : 'text-slate-500'}`}>{p.online ? 'Na mesa' : 'Ausente'}</span>
            </div>
            {c && (
              <>
                <Bar label="Vida" value={c.hpCurrent} max={c.hpMax} tone="bg-ember" />
                <Bar label="Energia" value={c.peCurrent} max={c.peMax} tone="bg-sky-400" />
                {c.conditions.length > 0 && <p className="text-sm text-ember">{c.conditions.join(', ')}</p>}
              </>
            )}
          </li>
        );
      })}
    </ul>
  </section>
);
