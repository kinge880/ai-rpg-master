import React, { useState } from 'react';
import type { MapNode, WorldMapState } from '@rpg/shared';
import { Compass, MapPin } from 'lucide-react';

interface WorldMapProps {
  worldMap: WorldMapState;
}

const NODE_EMOJI: Record<MapNode['type'], string> = {
  city: '🏰',
  village: '🏘️',
  dungeon: '💀',
  forest: '🌲',
  mountain: '⛰️',
  ruins: '🏛️',
  camp: '⛺',
  landmark: '📍',
};

export const WorldMap: React.FC<WorldMapProps> = ({ worldMap }) => {
  const [selectedNode, setSelectedNode] = useState<MapNode | null>(
    worldMap.nodes.find((n) => n.id === worldMap.partyNodeId) ?? worldMap.nodes[0] ?? null
  );

  return (
    <div className="space-y-3 pb-4">
      {/* Parchment Cartographic Frame */}
      <div className="relative rounded-2xl overflow-hidden border-2 border-[#b79452]/70 shadow-2xl bg-[#dfd0ad]">
        <div className="bg-gradient-to-r from-[#2c2113] via-[#3a2b18] to-[#2c2113] px-4 py-2 flex items-center justify-between border-b border-[#b79452]/50">
          <div className="flex items-center gap-2">
            <Compass className="w-4 h-4 text-[#f3d48b]" />
            <span className="font-display text-sm font-bold text-[#f3d48b]">{worldMap.title}</span>
          </div>
          <span className="text-[10px] uppercase tracking-widest text-[#d4be8d]">
            {worldMap.nodes.filter((n) => n.discovered).length}/{worldMap.nodes.length} Descobertos
          </span>
        </div>

        <svg viewBox="0 0 1000 700" className="w-full h-auto block select-none">
          <defs>
            <radialGradient id="parchmentBg" cx="50%" cy="50%" r="70%">
              <stop offset="0%" stopColor="#efe2c4" />
              <stop offset="70%" stopColor="#dfd0ad" />
              <stop offset="100%" stopColor="#c2a773" />
            </radialGradient>
            <filter id="fogBlur">
              <feGaussianBlur stdDeviation="10" />
            </filter>
          </defs>

          {/* Parchment Base */}
          <rect width="1000" height="700" fill="url(#parchmentBg)" />

          {/* Decorative Cartographic Grid & Border */}
          <rect
            x="18"
            y="18"
            width="964"
            height="664"
            fill="none"
            stroke="#6e532b"
            strokeWidth="3"
            opacity="0.55"
          />
          <rect
            x="26"
            y="26"
            width="948"
            height="648"
            fill="none"
            stroke="#6e532b"
            strokeWidth="1"
            strokeDasharray="6 4"
            opacity="0.45"
          />

          {/* Subtle Terrain Contours */}
          <path
            d="M 80 560 Q 250 480 420 530 T 880 490"
            fill="none"
            stroke="#8b6f42"
            strokeWidth="2"
            opacity="0.25"
          />
          <path
            d="M 120 180 Q 340 240 520 150 T 900 220"
            fill="none"
            stroke="#5b7c8a"
            strokeWidth="4"
            opacity="0.22"
          />

          {/* Compass Rose */}
          <g transform="translate(900, 100)" opacity="0.7">
            <circle cx="0" cy="0" r="34" fill="none" stroke="#5a4120" strokeWidth="1.5" />
            <polygon points="0,-38 7,-7 0,-12 -7,-7" fill="#7a2e22" />
            <polygon points="0,38 7,7 0,12 -7,7" fill="#5a4120" />
            <polygon points="-38,0 -7,-7 -12,0 -7,7" fill="#5a4120" />
            <polygon points="38,0 7,-7 12,0 7,7" fill="#5a4120" />
            <text x="0" y="-44" textAnchor="middle" fontSize="14" fontWeight="bold" fill="#4a3316" fontFamily="Cinzel">
              N
            </text>
          </g>

          {/* Routes */}
          {worldMap.routes.map((route, idx) => {
            const fromNode = worldMap.nodes.find((n) => n.id === route.from);
            const toNode = worldMap.nodes.find((n) => n.id === route.to);
            if (!fromNode || !toNode) return null;
            const strokeColor =
              route.dangerLevel === 'deadly'
                ? '#8f2424'
                : route.dangerLevel === 'moderate'
                ? '#9a6518'
                : '#5a4628';
            return (
              <line
                key={`${route.from}-${route.to}-${idx}`}
                x1={fromNode.x}
                y1={fromNode.y}
                x2={toNode.x}
                y2={toNode.y}
                stroke={strokeColor}
                strokeWidth="3.5"
                strokeDasharray="10 7"
                opacity="0.75"
              />
            );
          })}

          {/* Nodes */}
          {worldMap.nodes.map((node) => {
            const isPartyHere = node.id === worldMap.partyNodeId;
            const isSelected = selectedNode?.id === node.id;

            if (!node.discovered) {
              return (
                <g
                  key={node.id}
                  transform={`translate(${node.x}, ${node.y})`}
                  onClick={() => setSelectedNode(node)}
                  className="cursor-pointer"
                >
                  <circle cx="0" cy="0" r="46" fill="#2d3340" opacity="0.55" filter="url(#fogBlur)" />
                  <circle cx="0" cy="0" r="22" fill="#3b362d" stroke="#7a6a4f" strokeWidth="2" strokeDasharray="4 3" />
                  <text x="0" y="6" textAnchor="middle" fontSize="18" fill="#dfd0ad" fontWeight="bold">
                    ?
                  </text>
                  <text
                    x="0"
                    y="38"
                    textAnchor="middle"
                    fontSize="13"
                    fontWeight="600"
                    fill="#5a4a35"
                  >
                    Desconhecido
                  </text>
                </g>
              );
            }

            return (
              <g
                key={node.id}
                transform={`translate(${node.x}, ${node.y})`}
                onClick={() => setSelectedNode(node)}
                className="cursor-pointer"
              >
                {isPartyHere && (
                  <circle
                    cx="0"
                    cy="0"
                    r="34"
                    fill="none"
                    stroke="#b52b2b"
                    strokeWidth="3.5"
                    strokeDasharray="6 4"
                  />
                )}
                <circle
                  cx="0"
                  cy="0"
                  r="24"
                  fill={isSelected ? '#3a2a14' : '#f7ecd3'}
                  stroke={isPartyHere ? '#b52b2b' : '#5a4120'}
                  strokeWidth={isSelected ? '4' : '2.5'}
                />
                <text x="0" y="8" textAnchor="middle" fontSize="22">
                  {NODE_EMOJI[node.type] || '📍'}
                </text>
                <rect
                  x="-76"
                  y="30"
                  width="152"
                  height="24"
                  rx="6"
                  fill="#2c2113"
                  opacity="0.88"
                />
                <text
                  x="0"
                  y="46"
                  textAnchor="middle"
                  fontSize="13"
                  fontWeight="700"
                  fill="#f4e6c8"
                  fontFamily="Inter, sans-serif"
                >
                  {node.name.length > 20 ? `${node.name.slice(0, 18)}…` : node.name}
                </text>
                {isPartyHere && (
                  <g transform="translate(18, -24)">
                    <circle cx="0" cy="0" r="11" fill="#b52b2b" stroke="#fff" strokeWidth="2" />
                    <text x="0" y="4" textAnchor="middle" fontSize="11" fill="#fff" fontWeight="bold">
                      ★
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      {/* Selected Node Details */}
      {selectedNode && (
        <div className="rounded-xl bg-[#131722] border border-[#d4a853]/35 p-3.5 flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-[#1d2333] flex items-center justify-center text-xl shrink-0">
            {selectedNode.discovered ? NODE_EMOJI[selectedNode.type] : '🌫️'}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h4 className="font-display text-sm font-bold text-[#f3d48b]">{selectedNode.name}</h4>
              {selectedNode.id === worldMap.partyNodeId && (
                <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/40">
                  <MapPin className="w-3 h-3" /> Grupo Aqui
                </span>
              )}
            </div>
            <p className="text-xs text-slate-300 mt-1 leading-relaxed">{selectedNode.description}</p>
          </div>
        </div>
      )}
    </div>
  );
};
