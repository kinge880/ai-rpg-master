import React, { useState } from 'react';
import type {
  Character,
  CombatState,
  DiceRollRequest,
  DiceRollResult,
  GameEvent,
  PublicNPC,
  TacticalMapState,
  WorldMapState,
} from '@rpg/shared';
import { ARCHETYPES } from '@rpg/shared';
import {
  ArrowLeft,
  BookOpen,
  Compass,
  Dices,
  EyeOff,
  Flame,
  Maximize2,
  ScrollText,
  Shield,
  Smartphone,
} from 'lucide-react';
import { CinematicSceneView } from '../components/CinematicSceneView';
import { CharacterSheet } from '../components/CharacterSheet';
import { DiceTray } from '../components/DiceTray';
import { WorldMap } from '../components/WorldMap';
import { TacticalMap } from '../components/TacticalMap';
import { CampaignJournal } from '../components/CampaignJournal';

interface VisualPrototypeProps {
  onNavigate: (path: string) => void;
}

const DEMO_CHARACTERS: Character[] = [
  {
    id: 'demo-1',
    campaignId: 'demo',
    playerId: 'p1',
    name: 'Kaelen Montalvo',
    archetype: ARCHETYPES[0].name,
    race: 'Humano',
    appearance: 'Cicatriz no queixo, capa escura manchada de chuva.',
    backstory: 'Ex-guarda da fronteira em busca do irmão desaparecido.',
    personality: 'Protetor e direto.',
    level: 2,
    xp: 65,
    hpCurrent: 19,
    hpMax: 24,
    peCurrent: 5,
    peMax: 8,
    armorBonus: 4,
    defense: 16,
    defenses: { fortitude: 13, reflexos: 16, vontade: 11 },
    stance: 'normal',
    deathThreshold: -8,
    attributes: { FOR: 3, DES: 2, CON: 3, INT: 0, SAB: 1, CAR: 2 },
    attributeScores: { FOR: 17, DES: 14, CON: 16, INT: 10, SAB: 13, CAR: 14 },
    proficientSkills: ['briga', 'escalar', 'resistencia', 'iniciativa'],
    abilities: ARCHETYPES[0].abilities,
    inventory: ARCHETYPES[0].startingInventory,
    conditions: ['Focado'],
    gold: 42,
    avatarColor: '#c94a4a',
  },
  {
    id: 'demo-2',
    campaignId: 'demo',
    playerId: 'p2',
    name: 'Lyra Sombra-Fina',
    archetype: ARCHETYPES[1].name,
    race: 'Meia-Elfa',
    appearance: 'Capuz verde-musgo e adagas gêmeas na cintura.',
    backstory: 'Ex-mensageira de guilda que interceptou uma carta proibida.',
    personality: 'Irônica e observadora.',
    level: 2,
    xp: 65,
    hpCurrent: 14,
    hpMax: 16,
    peCurrent: 7,
    peMax: 9,
    armorBonus: 3,
    defense: 17,
    defenses: { fortitude: 11, reflexos: 17, vontade: 12 },
    stance: 'normal',
    deathThreshold: -6,
    attributes: { FOR: 0, DES: 4, CON: 1, INT: 2, SAB: 2, CAR: 3 },
    attributeScores: { FOR: 10, DES: 18, CON: 12, INT: 14, SAB: 14, CAR: 16 },
    proficientSkills: ['furtividade', 'acrobacia', 'mecanismos', 'percepcao'],
    abilities: ARCHETYPES[1].abilities,
    inventory: ARCHETYPES[1].startingInventory,
    conditions: [],
    gold: 68,
    avatarColor: '#34a87a',
  },
  {
    id: 'demo-3',
    campaignId: 'demo',
    playerId: 'p3',
    name: 'Theron Cinza-Estrela',
    archetype: ARCHETYPES[2].name,
    race: 'Elfo',
    appearance: 'Olhos prateados e manto com runas luminosas.',
    backstory: 'Estudioso das ruínas anteriores à Grande Névoa.',
    personality: 'Curioso e cauteloso.',
    level: 2,
    xp: 65,
    hpCurrent: 11,
    hpMax: 14,
    peCurrent: 11,
    peMax: 15,
    armorBonus: 1,
    defense: 13,
    defenses: { fortitude: 11, reflexos: 13, vontade: 13 },
    stance: 'normal',
    deathThreshold: -6,
    attributes: { FOR: -1, DES: 2, CON: 1, INT: 4, SAB: 3, CAR: 3 },
    attributeScores: { FOR: 8, DES: 14, CON: 12, INT: 18, SAB: 16, CAR: 16 },
    proficientSkills: ['concentracao', 'conhecimento', 'investigacao', 'percepcao'],
    abilities: ARCHETYPES[2].abilities,
    inventory: ARCHETYPES[2].startingInventory,
    conditions: [],
    gold: 30,
    avatarColor: '#6d7df2',
  },
  {
    id: 'demo-4',
    campaignId: 'demo',
    playerId: 'p4',
    name: 'Aria Alvorada',
    archetype: ARCHETYPES[3].name,
    race: 'Anã',
    appearance: 'Tranças presas com anéis de bronze e amuleto solar.',
    backstory: 'Clériga itinerante enviada para investigar o silêncio da vila.',
    personality: 'Empática e firme.',
    level: 2,
    xp: 65,
    hpCurrent: 18,
    hpMax: 20,
    peCurrent: 9,
    peMax: 12,
    armorBonus: 3,
    defense: 14,
    defenses: { fortitude: 12, reflexos: 14, vontade: 13 },
    stance: 'normal',
    deathThreshold: -7,
    attributes: { FOR: 1, DES: 1, CON: 2, INT: 1, SAB: 3, CAR: 2 },
    attributeScores: { FOR: 13, DES: 12, CON: 15, INT: 12, SAB: 17, CAR: 15 },
    proficientSkills: ['tratar_ferimentos', 'persuasao', 'percepcao', 'concentracao'],
    abilities: ARCHETYPES[3].abilities,
    inventory: ARCHETYPES[3].startingInventory,
    conditions: [],
    gold: 55,
    avatarColor: '#d4a853',
  },
];

const DEMO_WORLD_MAP: WorldMapState = {
  title: 'Vale de Valenmoor',
  theme: 'Fantasia Sombria',
  partyNodeId: 'vila',
  nodes: [
    { id: 'taverna', name: 'Estalagem Brasa Fria', type: 'camp', x: 160, y: 500, discovered: true, description: 'Ponto de encontro inicial na estrada sul.' },
    { id: 'floresta', name: 'Bosque dos Sussurros', type: 'forest', x: 330, y: 390, discovered: true, description: 'Pinheiros altos onde a neblina nunca se dissipa.' },
    { id: 'vila', name: 'Vila de Cinza-Bruma', type: 'village', x: 510, y: 340, discovered: true, description: 'Vila silenciosa com portas marcadas com sal.' },
    { id: 'capela', name: 'Capela da Vigília', type: 'ruins', x: 660, y: 240, discovered: true, description: 'Antiga capela cujo sino toca sozinho à meia-noite.' },
    { id: 'ponte', name: 'Ponte de Pedra Negra', type: 'landmark', x: 470, y: 170, discovered: true, description: 'Travessia sobre o rio gelado rumo às montanhas.' },
    { id: 'catacumbas', name: 'Catacumbas do Poço', type: 'dungeon', x: 780, y: 420, discovered: false, description: 'Área oculta.' },
    { id: 'torre', name: 'Torre Quebrada', type: 'mountain', x: 820, y: 140, discovered: false, description: 'Área oculta.' },
  ],
  routes: [
    { from: 'taverna', to: 'floresta', dangerLevel: 'safe' },
    { from: 'floresta', to: 'vila', dangerLevel: 'moderate' },
    { from: 'vila', to: 'capela', dangerLevel: 'moderate' },
    { from: 'vila', to: 'ponte', dangerLevel: 'safe' },
    { from: 'vila', to: 'catacumbas', dangerLevel: 'deadly' },
    { from: 'capela', to: 'torre', dangerLevel: 'deadly' },
  ],
};

const INITIAL_TACTICAL: TacticalMapState = {
  title: 'Pátio da Capela da Vigília',
  width: 10,
  height: 8,
  tiles: [
    ['wall', 'wall', 'wall', 'wall', 'wall', 'wall', 'wall', 'wall', 'wall', 'wall'],
    ['wall', 'floor', 'floor', 'floor', 'floor', 'floor', 'water', 'water', 'floor', 'wall'],
    ['wall', 'floor', 'pillar', 'floor', 'floor', 'floor', 'water', 'floor', 'floor', 'wall'],
    ['wall', 'floor', 'floor', 'floor', 'floor', 'floor', 'floor', 'floor', 'floor', 'wall'],
    ['wall', 'floor', 'floor', 'floor', 'pillar', 'floor', 'floor', 'pillar', 'floor', 'wall'],
    ['wall', 'floor', 'floor', 'floor', 'floor', 'floor', 'floor', 'floor', 'floor', 'wall'],
    ['wall', 'floor', 'floor', 'hazard', 'floor', 'floor', 'floor', 'floor', 'floor', 'wall'],
    ['wall', 'wall', 'wall', 'wall', 'door', 'door', 'wall', 'wall', 'wall', 'wall'],
  ],
  tokens: [
    { id: 't1', name: 'Kaelen', kind: 'player', x: 2, y: 5, hpCurrent: 19, hpMax: 24, defense: 14, color: '#c94a4a', avatarInitials: 'KM', characterId: 'demo-1' },
    { id: 't2', name: 'Lyra', kind: 'player', x: 3, y: 4, hpCurrent: 14, hpMax: 16, defense: 15, color: '#34a87a', avatarInitials: 'LS', characterId: 'demo-2' },
    { id: 't3', name: 'Theron', kind: 'player', x: 1, y: 4, hpCurrent: 11, hpMax: 14, defense: 12, color: '#6d7df2', avatarInitials: 'TC', characterId: 'demo-3' },
    { id: 't4', name: 'Aria', kind: 'player', x: 2, y: 6, hpCurrent: 18, hpMax: 20, defense: 12, color: '#d4a853', avatarInitials: 'AA', characterId: 'demo-4' },
    { id: 'e1', name: 'Batedor Sombrio', kind: 'enemy', x: 6, y: 3, hpCurrent: 12, hpMax: 16, defense: 13, color: '#dc2626', avatarInitials: 'BS' },
    { id: 'e2', name: 'Cão Espectral', kind: 'enemy', x: 7, y: 5, hpCurrent: 10, hpMax: 10, defense: 12, color: '#b91c1c', avatarInitials: 'CE' },
  ],
};

const DEMO_COMBAT: CombatState = {
  id: 'c-demo',
  campaignId: 'demo',
  active: true,
  round: 2,
  currentTurnIndex: 0,
  initiativeOrder: [
    { tokenId: 't1', name: 'Kaelen', kind: 'player', initiative: 19, playerId: 'p1', characterId: 'demo-1' },
    { tokenId: 'e1', name: 'Batedor Sombrio', kind: 'enemy', initiative: 16 },
    { tokenId: 't2', name: 'Lyra', kind: 'player', initiative: 14, playerId: 'p2', characterId: 'demo-2' },
    { tokenId: 'e2', name: 'Cão Espectral', kind: 'enemy', initiative: 11 },
    { tokenId: 't4', name: 'Aria', kind: 'player', initiative: 9, playerId: 'p4', characterId: 'demo-4' },
    { tokenId: 't3', name: 'Theron', kind: 'player', initiative: 7, playerId: 'p3', characterId: 'demo-3' },
  ],
};

const INITIAL_EVENTS: GameEvent[] = [
  {
    id: 'ev1',
    campaignId: 'demo',
    type: 'narration',
    visibility: 'public',
    actorName: 'Mestre',
    content:
      'A neblina envolve a praça de Cinza-Bruma como um sudário. Todas as janelas estão trancadas por dentro, exceto a do casarão do prefeito Aldric, onde uma vela treme.\n\nNo centro da praça, o poço antigo exala um frio antinatural — e vocês ouvem o som distante de correntes arrastando na pedra.',
    createdAt: new Date(Date.now() - 240000).toISOString(),
  },
  {
    id: 'ev2',
    campaignId: 'demo',
    type: 'player_action',
    visibility: 'public',
    actorName: 'Kaelen Montalvo',
    content: 'Saco minha espada e me aproximo da beirada do poço para olhar lá dentro.',
    createdAt: new Date(Date.now() - 180000).toISOString(),
  },
  {
    id: 'ev3',
    campaignId: 'demo',
    type: 'whisper',
    visibility: 'private',
    targetPlayerId: 'p1',
    actorName: 'Mestre (Sussurro)',
    content:
      'Apenas você reconhece o brasão entalhado na pedra do poço: é o mesmo símbolo da guarda desaparecida do seu irmão.',
    createdAt: new Date(Date.now() - 120000).toISOString(),
  },
  {
    id: 'ev4',
    campaignId: 'demo',
    type: 'roll_result',
    visibility: 'public',
    actorName: 'Kaelen Montalvo',
    content: 'Kaelen rolou D20 para "Percepção na escuridão do poço": 17 (Natural 14)',
    metadata: {
      playerId: 'p1',
      playerName: 'Bruno',
      characterName: 'Kaelen Montalvo',
      reason: 'Percepção na escuridão do poço',
      die: 'd20',
      rolls: [14],
      natural: 14,
      attributeMod: 1,
      proficiencyMod: 2,
      total: 17,
      dc: 13,
      degree: 'success',
    },
    createdAt: new Date(Date.now() - 60000).toISOString(),
  },
];

const DEMO_NPCS: PublicNPC[] = [
  {
    id: 'n1',
    name: 'Aldric, o Prefeito',
    role: 'Autoridade Local',
    publicSummary: 'Homem pálido com olheiras profundas que aperta um rosário de prata.',
    relationship: -1,
    status: 'alive',
  },
  {
    id: 'n2',
    name: 'Velha Maren',
    role: 'Herbalista',
    publicSummary: 'Senhora que pendura feixes de sal e ervas secas na soleira da porta.',
    relationship: 2,
    status: 'alive',
  },
];

export const VisualPrototype: React.FC<VisualPrototypeProps> = ({ onNavigate }) => {
  const [viewMode, setViewMode] = useState<'mobile' | 'full' | 'xray'>('mobile');
  const [tab, setTab] = useState<'adventure' | 'sheet' | 'map' | 'dice' | 'journal'>('adventure');
  const [mapMode, setMapMode] = useState<'world' | 'tactical'>('tactical');
  const [charIdx, setCharIdx] = useState(0);
  const [events, setEvents] = useState<GameEvent[]>(INITIAL_EVENTS);
  const [tacticalMap, setTacticalMap] = useState<TacticalMapState>(INITIAL_TACTICAL);
  const [lastRoll, setLastRoll] = useState<DiceRollResult | null>(null);
  const [pendingRolls, setPendingRolls] = useState<DiceRollRequest[]>([
    {
      id: 'req-demo',
      campaignId: 'demo',
      targetPlayerId: 'p1',
      targetCharacterName: 'Kaelen Montalvo',
      reason: 'Atletismo para segurar a grade enferrujada antes que ceda',
      attribute: 'FOR',
      skill: 'atletismo',
      dc: 13,
      die: 'd20',
      resolved: false,
    },
  ]);

  const activeChar = DEMO_CHARACTERS[charIdx];

  const handleDemoRoll = (payload: { requestId?: string; die?: any; attribute?: any; reason?: string }) => {
    const die = payload.die || 'd20';
    const sides = Number(die.slice(1));
    const natural = Math.floor(Math.random() * sides) + 1;
    const mod = payload.attribute ? activeChar.attributes[payload.attribute as keyof typeof activeChar.attributes] : payload.requestId ? 3 : 0;
    const prof = payload.requestId ? 2 : 0;
    const total = natural + mod + prof;
    const dc = payload.requestId ? 13 : undefined;
    const degree =
      dc !== undefined
        ? natural === 20
          ? 'critical_success'
          : total >= dc
          ? 'success'
          : total >= dc - 3
          ? 'partial_success'
          : 'failure'
        : undefined;

    const result: DiceRollResult = {
      requestId: payload.requestId,
      playerId: activeChar.playerId,
      playerName: 'Demo',
      characterName: activeChar.name,
      reason: payload.reason || 'Atletismo na grade enferrujada',
      die,
      rolls: [natural],
      natural,
      attributeMod: mod,
      proficiencyMod: prof,
      total,
      dc,
      degree,
    };

    setLastRoll(result);
    if (payload.requestId) {
      setPendingRolls([]);
    }
    setEvents((prev) => [
      ...prev,
      {
        id: `roll-${Date.now()}`,
        campaignId: 'demo',
        type: 'roll_result',
        visibility: 'public',
        actorName: activeChar.name,
        content: `${activeChar.name} rolou ${die.toUpperCase()}: ${total}`,
        metadata: result as unknown as Record<string, unknown>,
        createdAt: new Date().toISOString(),
      },
    ]);
  };

  const handleDemoMove = (x: number, y: number) => {
    const tile = tacticalMap.tiles[y]?.[x];
    if (!tile || tile === 'wall' || tile === 'pillar') return;
    if (tacticalMap.tokens.some((t) => t.x === x && t.y === y)) return;
    setTacticalMap((prev) => ({
      ...prev,
      tokens: prev.tokens.map((t) => (t.id === 't1' ? { ...t, x, y } : t)),
    }));
  };

  return (
    <div className="min-h-screen bg-[#07090d] text-[#f3efe6] flex flex-col">
      {/* Top Prototype Bar */}
      <div className="bg-[#111520] border-b border-[#d4a853]/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            onClick={() => onNavigate('/')}
            className="p-2 rounded-lg bg-[#1c2233] hover:bg-[#252d42] text-slate-300"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <div className="font-display text-sm font-bold text-[#f3d48b]">
              Protótipo Visual Interativo — As Crônicas de Valenmoor
            </div>
            <div className="text-[11px] text-slate-400">
              Explore todas as telas reais: Ficha, Dados 3D/SVG, Mapa em Pergaminho, Combate Tático e Raio-X
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setViewMode('mobile')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
              viewMode === 'mobile' ? 'bg-[#d4a853] text-[#0b0d12]' : 'bg-[#1c2233] text-slate-300'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" /> Celular (390px)
          </button>
          <button
            onClick={() => setViewMode('full')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
              viewMode === 'full' ? 'bg-[#d4a853] text-[#0b0d12]' : 'bg-[#1c2233] text-slate-300'
            }`}
          >
            <Maximize2 className="w-3.5 h-3.5" /> Tela Cheia
          </button>
          <button
            onClick={() => setViewMode('xray')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
              viewMode === 'xray' ? 'bg-purple-500 text-white' : 'bg-[#1c2233] text-purple-300'
            }`}
          >
            <EyeOff className="w-3.5 h-3.5" /> Raio-X do Mestre
          </button>
        </div>
      </div>

      {viewMode === 'xray' ? (
        <div className="max-w-4xl w-full mx-auto p-6 space-y-4">
          <div className="rounded-2xl bg-[#131722] border border-purple-500/40 p-5 space-y-3">
            <h2 className="font-display text-lg text-purple-300 flex items-center gap-2">
              <EyeOff className="w-5 h-5" /> Visão Secreta do Mestre (Invisível aos Jogadores)
            </h2>
            <p className="text-sm text-slate-300">
              <strong>Iniciativa Narrativa na Vila de Cinza-Bruma:</strong>
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl bg-[#0b0d12] border border-slate-800 p-3.5 space-y-1">
                <div className="font-bold text-rose-300">Ameaças Ocultas</div>
                <p className="text-slate-300">• Criatura Devoradora de Névoa escondida sob o poço central.</p>
                <p className="text-slate-300">• Batedor Sombrio vigia o grupo do telhado da capela.</p>
              </div>
              <div className="rounded-xl bg-[#0b0d12] border border-slate-800 p-3.5 space-y-1">
                <div className="font-bold text-amber-300">Mentiras & Agendas de NPCs</div>
                <p className="text-slate-300">• Prefeito Aldric mente dizendo que os moradores viajaram.</p>
                <p className="text-slate-300">• Ele fez um pacto para proteger a própria família.</p>
              </div>
            </div>
            <div className="rounded-xl bg-rose-950/30 border border-rose-500/30 p-3.5 text-xs">
              <div className="font-bold text-rose-200">Relógio de Perigo: O Badalar da Meia-Noite (2/4)</div>
              <p className="text-slate-300 mt-1">
                Se o grupo não selar o poço ou desmascarar Aldric antes do 4º badalar, o cerco começa.
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 flex justify-center p-3 md:p-6">
          <div
            className={`bg-[#0b0d12] flex flex-col overflow-hidden ${
              viewMode === 'mobile'
                ? 'w-[390px] h-[780px] rounded-[36px] border-[6px] border-[#252b3b] shadow-[0_0_60px_rgba(0,0,0,0.9)]'
                : 'w-full max-w-2xl min-h-[760px] rounded-2xl border border-slate-800'
            }`}
          >
            {/* App Header */}
            <header className="bg-[#0b0d12] border-b border-[#d4a853]/25 px-4 py-2.5 flex items-center justify-between shrink-0">
              <div className="min-w-0">
                <div className="font-display text-sm font-bold text-[#f3d48b] truncate">
                  As Crônicas de Valenmoor
                </div>
                <div className="text-[11px] text-slate-400 truncate">
                  Vila de Cinza-Bruma · Praça do Poço
                </div>
              </div>
              <div className="flex items-center gap-0.5">
                {[1, 2, 3, 4, 5].map((l) => (
                  <Flame key={l} className={`w-3.5 h-3.5 ${l <= 3 ? 'text-amber-400 fill-amber-500/40' : 'text-slate-700'}`} />
                ))}
              </div>
            </header>

            {/* Character Switcher Pill (Prototype Only) */}
            {tab === 'sheet' && (
              <div className="px-3 pt-2 flex gap-1.5 overflow-x-auto shrink-0">
                {DEMO_CHARACTERS.map((c, idx) => (
                  <button
                    key={c.id}
                    onClick={() => setCharIdx(idx)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold shrink-0 border ${
                      idx === charIdx
                        ? 'bg-[#d4a853] text-[#0b0d12] border-[#d4a853]'
                        : 'bg-[#131722] text-slate-300 border-slate-700'
                    }`}
                  >
                    {c.name.split(' ')[0]}
                  </button>
                ))}
              </div>
            )}

            {/* Main Scroll Area */}
            <div className={`flex-1 overflow-y-auto ${tab === 'adventure' ? '' : 'px-3.5 pt-3 pb-4'}`}>
              {tab === 'adventure' && (
                <CinematicSceneView
                  sceneTitle="CAPÍTULO II · O ARCO DE PEDRA"
                  sceneImageUrl="https://image.pollinations.ai/prompt/lone%20fantasy%20traveler%20with%20glowing%20lantern%20approaching%20ancient%20stone%20archway%20with%20blue%20runes%20in%20dark%20misty%20forest%2C%20dark%20fantasy%20oil%20painting?width=768&height=512&nologo=true&seed=42"
                  events={events}
                  suggestedActions={[
                    'Tocar as runas brilhantes com o amuleto',
                    'Procurar pegadas ou sinais de perigo ao redor',
                    'Sacar a lanterna e examinar as inscrições',
                  ]}
                  pendingRolls={pendingRolls}
                  onNavigateTab={(t) => setTab(t)}
                  onSendAction={(txt) =>
                    setEvents((prev) => [
                      ...prev,
                      {
                        id: `act-${Date.now()}`,
                        campaignId: 'demo',
                        type: 'player_action',
                        visibility: 'public',
                        actorName: activeChar.name,
                        content: txt,
                        createdAt: new Date().toISOString(),
                      },
                    ])
                  }
                  onQuickRoll={(req) => {
                    if (req) handleDemoRoll({ requestId: req.id });
                    setTab('dice');
                  }}
                />
              )}
              {tab === 'sheet' && <CharacterSheet character={activeChar} />}
              {tab === 'map' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-1 bg-[#131722] p-1 rounded-xl border border-slate-800">
                    <button
                      onClick={() => setMapMode('world')}
                      className={`py-2 rounded-lg text-xs font-semibold ${
                        mapMode === 'world' ? 'bg-[#d4a853] text-[#0b0d12]' : 'text-slate-400'
                      }`}
                    >
                      Mapa da Campanha
                    </button>
                    <button
                      onClick={() => setMapMode('tactical')}
                      className={`py-2 rounded-lg text-xs font-semibold ${
                        mapMode === 'tactical' ? 'bg-[#d4a853] text-[#0b0d12]' : 'text-slate-400'
                      }`}
                    >
                      Combate Tático
                    </button>
                  </div>
                  {mapMode === 'world' ? (
                    <WorldMap worldMap={DEMO_WORLD_MAP} />
                  ) : (
                    <TacticalMap
                      tacticalMap={tacticalMap}
                      combat={DEMO_COMBAT}
                      myPlayerId="p1"
                      onMoveToken={handleDemoMove}
                    />
                  )}
                </div>
              )}
              {tab === 'dice' && (
                <DiceTray
                  pendingRolls={pendingRolls}
                  lastRoll={lastRoll}
                  onRoll={handleDemoRoll}
                />
              )}
              {tab === 'journal' && (
                <CampaignJournal
                  objectives={[
                    'Descobrir o paradeiro dos moradores de Cinza-Bruma',
                    'Investigar o símbolo da guarda no poço central',
                  ]}
                  journal={[
                    {
                      id: 'j1',
                      campaignId: 'demo',
                      type: 'journal',
                      visibility: 'public',
                      content: 'O grupo atravessou o Bosque dos Sussurros e alcançou a Vila de Cinza-Bruma.',
                      createdAt: new Date(Date.now() - 600000).toISOString(),
                    },
                  ]}
                  npcs={DEMO_NPCS}
                />
              )}
            </div>

            {/* Bottom Tabs */}
            <div className="bg-[#0b0d12] border-t border-slate-800 shrink-0">
              <nav className="grid grid-cols-5 py-1.5 px-1">
                {[
                  { id: 'adventure', label: 'Aventura', icon: ScrollText },
                  { id: 'sheet', label: 'Ficha', icon: Shield },
                  { id: 'map', label: 'Mapa', icon: Compass },
                  { id: 'dice', label: 'Dados', icon: Dices },
                  { id: 'journal', label: 'Diário', icon: BookOpen },
                ].map((item) => {
                  const Icon = item.icon;
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => setTab(item.id as typeof tab)}
                      className={`flex flex-col items-center justify-center py-1 rounded-lg ${
                        active ? 'text-[#f3d48b]' : 'text-slate-500'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span className="text-[10px] mt-0.5">{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
