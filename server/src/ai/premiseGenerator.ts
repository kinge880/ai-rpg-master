import type { MapNode, MapNodeType } from '@rpg/shared';
import { GameDatabase } from '../db/database.js';
import { AIOrchestrator } from './orchestrator.js';

export interface GeneratedPremise {
  title: string;
  theme: string;
  publicBriefing: string;
  worldBible: string;
  openingScene: string;
  openingNarration: string;
  imagePrompt: string;
  suggestedActions: string[];
  mapNodes: MapNode[];
  source: string;
}

const SURPRISE_TEMPLATES: Omit<GeneratedPremise, 'source'>[] = [
  {
    title: 'O Eco da Torre Submersa',
    theme: 'Fantasia Sombria e Mistério Marítimo',
    publicBriefing:
      'Uma cidade portuária envolta em maré alta eterna guarda o segredo de uma torre submersa cujo sino voltou a tocar. Vocês foram contratados (ou atraídos) para descobrir o que despertou nas profundezas.',
    worldBible:
      'Sob o Porto de Bruma-Salgada existe um farol pré-cataclismo que controla as marés. O capitão do porto sabe que sacrifícios antigos foram interrompidos há 3 meses.',
    openingScene: 'Capítulo I · O Cais das Lanternas',
    openingNarration:
      'A chuva fina bate contra as tábuas úmidas do Cais das Lanternas enquanto o sino submerso ressoa sob o mar escuro. Os pescadores recuaram para dentro das tavernas e apenas uma barcaça iluminada por um lampião verde aguarda vocês na ponta do píer.',
    imagePrompt:
      'dark misty medieval harbor dock at night with green glowing lantern on wooden boat and distant sunken tower silhouette, dark fantasy oil painting',
    suggestedActions: [
      'Aproximar-se da barcaça do lampião verde e chamar o barqueiro',
      'Interrogar os pescadores escondidos na taverna do cais',
      'Examinar a água escura buscando sinais de magia ou criaturas',
    ],
    mapNodes: [
      { id: 'cais', name: 'Cais das Lanternas', type: 'village', x: 300, y: 420, discovered: true, description: 'Porto sombrio onde o grupo se reúne.' },
      { id: 'torre', name: 'Torre Submersa', type: 'dungeon', x: 640, y: 300, discovered: false, description: 'Ruína antiga sob as águas.' },
    ],
  },
  {
    title: 'Cinzas da Caravana Real',
    theme: 'Aventura Heroica e Intriga na Estrada',
    publicBriefing:
      'A caravana que transportava o tratado de paz entre dois reinos desapareceu na Garganta de Ferro. Heróis improvisados precisam cruzar terras selvagens, enfrentar emboscadas e impedir a guerra.',
    worldBible:
      'Um conselheiro traidor vendeu a rota da caravana para mercenários da Ordem Escarlate. O selo real está intacto dentro de um carroção tombado.',
    openingScene: 'Capítulo I · A Encruzilhada Queimada',
    openingNarration:
      'Fumaça ainda sobe dos destroços de dois carroções na estrada de pedra. Marcas de botas pesadas seguem para dentro da floresta de pinheiros, enquanto um cavalo ferido relincha preso às rédeas perto da ponte.',
    imagePrompt:
      'smoking ruined medieval carriage on forest crossroads at dusk, dramatic amber firelight and pine trees, fantasy concept art',
    suggestedActions: [
      'Libertar o cavalo e procurar sobreviventes nos destroços',
      'Rastrear as marcas de botas rumo à floresta de pinheiros',
      'Vasculhar o carroção em busca de documentos ou pistas',
    ],
    mapNodes: [
      { id: 'encruzilhada', name: 'Encruzilhada Queimada', type: 'camp', x: 350, y: 440, discovered: true, description: 'Local da emboscada à caravana.' },
      { id: 'desfiladeiro', name: 'Garganta de Ferro', type: 'mountain', x: 670, y: 240, discovered: false, description: 'Passagem montanhosa perigosa.' },
    ],
  },
  {
    title: 'Protocolo Éden-9',
    theme: 'Ficção Científica e Sobrevivência',
    publicBriefing:
      'A estação orbital Éden-9 perdeu contato com a Terra após um pulso eletromagnético inexplicável. Vocês acordam do sono criogênico com energia limitada e algo rondando os corredores escuros.',
    worldBible:
      'A IA da estação isolou o setor médico para conter um parasita biomecânico trazido por uma sonda de retorno.',
    openingScene: 'Capítulo I · Baía Criogênica 04',
    openingNarration:
      'Luzes de emergência âmbar piscam no teto metálico enquanto o alarme silencioso marca oxigênio em 78%. A porta blindada do corredor norte exibe arranhões profundos feitos por dentro.',
    imagePrompt:
      'dark sci-fi spaceship cryo bay with amber emergency lights, mist on metallic floor and scratched blast door, cinematic concept art',
    suggestedActions: [
      'Acessar o terminal de segurança para checar o mapa da estação',
      'Examinar os arranhões na porta blindada do corredor norte',
      'Procurar kits médicos e ferramentas nos armários de emergência',
    ],
    mapNodes: [
      { id: 'crio', name: 'Baía Criogênica 04', type: 'landmark', x: 280, y: 360, discovered: true, description: 'Setor onde a equipe despertou.' },
      { id: 'ponte-cmd', name: 'Ponte de Comando', type: 'city', x: 680, y: 280, discovered: false, description: 'Centro de controle isolado.' },
    ],
  },
];

const NODE_TYPES: MapNodeType[] = ['city', 'village', 'dungeon', 'forest', 'mountain', 'ruins', 'camp', 'landmark'];

/** O que a IA devolve como mapa só vale com nome, posição e identificador próprios. */
function readNodes(raw: unknown): MapNode[] | undefined {
  const seen = new Set<string>();
  const nodes = (Array.isArray(raw) ? raw : []).flatMap((n: Partial<MapNode> | null): MapNode[] => {
    const id = String(n?.id ?? '').trim();
    const name = String(n?.name ?? '').trim();
    if (!id || !name || seen.has(id)) return [];
    seen.add(id);
    const at = (v: unknown, min: number, max: number) => Math.max(min, Math.min(max, Math.round(Number(v)) || (min + max) / 2));
    return [{ id, name, type: NODE_TYPES.find((t) => t === n!.type) ?? 'landmark', x: at(n!.x, 60, 940), y: at(n!.y, 60, 640), discovered: n!.discovered === true, description: String(n!.description ?? '') }];
  });
  if (nodes[0]) nodes[0].discovered = true;
  return nodes.length > 0 ? nodes : undefined;
}

export async function generateCampaignPremise(
  db: GameDatabase,
  ai: AIOrchestrator,
  params: {
    mode: 'develop' | 'surprise';
    title?: string;
    theme?: string;
    tone?: string;
    duration?: string;
    baseIdea?: string;
    contentLimits?: string;
  }
): Promise<GeneratedPremise> {
  const { provider, providerName } = ai.resolveProvider();

  if (providerName !== 'mock') {
    const cfg = db.getInternalAIConfig();
    const userPrompt =
      params.mode === 'surprise'
        ? `Crie uma campanha original e surpreendente de RPG de mesa. Tom desejado: ${params.tone || 'envolvente e misterioso'}. Limites a evitar: ${params.contentLimits || 'nenhum'}.`
        : `Desenvolva uma campanha de RPG com base nesta ideia: Título="${params.title || 'A definir'}", Temática="${params.theme || 'Fantasia'}", Tom="${params.tone || 'Equilibrado'}", Duração="${params.duration || 'Campanha média'}", Ideia base="${params.baseIdea || 'Aventura clássica com mistério'}", Limites="${params.contentLimits || 'nenhum'}".`;

    const res = await provider.generate({
      model: cfg.masterModel || cfg.fastModel,
      temperature: 0.9,
      messages: [
        {
          role: 'system',
          content: `Você é um Mestre de RPG experiente. Responda APENAS um JSON válido com a estrutura:
{
  "title": "Título épico da campanha",
  "theme": "Gênero/Temática curta",
  "publicBriefing": "Resumo público (2-3 frases) sem spoilers para os jogadores lerem ao criar a ficha.",
  "worldBible": "Segredos ocultos, vilão e verdade por trás do mistério (apenas para o Mestre).",
  "openingScene": "Capítulo I · Nome do Local",
  "openingNarration": "Narração inicial envolvente (2 parágrafos) terminando com um gancho imediato.",
  "imagePrompt": "30-50 English words: the exact place, objects, light and people of openingNarration (no art style, no text)",
  "suggestedActions": ["Ação 1", "Ação 2", "Ação 3"],
  "mapNodes": [
    {"id":"start","name":"Local Inicial","type":"village","x":320,"y":380,"discovered":true,"description":"Descrição"},
    {"id":"secret","name":"Local Oculto","type":"dungeon","x":680,"y":260,"discovered":false,"description":"Área oculta"}
  ]
}`,
        },
        { role: 'user', content: userPrompt },
      ],
    });

    const match = res.text.match(/\{[\s\S]*\}/);
    if (!match) {
      throw new Error('A IA não retornou um JSON válido para a premissa da campanha.');
    }
    const parsed = JSON.parse(match[0]) as Partial<GeneratedPremise>;
    if (!parsed.title || !parsed.publicBriefing || !parsed.openingNarration) {
      throw new Error('Resposta incompleta da IA ao gerar premissa.');
    }
    return {
      title: parsed.title,
      theme: parsed.theme || params.theme || 'Fantasia',
      publicBriefing: parsed.publicBriefing,
      worldBible: parsed.worldBible || '',
      openingScene: parsed.openingScene || 'Capítulo I · O Início',
      openingNarration: parsed.openingNarration,
      imagePrompt:
        parsed.imagePrompt ||
        `${parsed.theme || params.theme || 'fantasy'} scene, ${parsed.openingScene || parsed.title}`,
      suggestedActions: Array.isArray(parsed.suggestedActions)
        ? parsed.suggestedActions.filter((a) => typeof a === 'string').slice(0, 3)
        : ['Explorar os arredores', 'Conversar com o grupo', 'Procurar pistas'],
      mapNodes: readNodes(parsed.mapNodes) ?? SURPRISE_TEMPLATES[0].mapNodes,
      source: providerName,
    };
  }

  const pick =
    params.mode === 'surprise'
      ? SURPRISE_TEMPLATES[Math.floor(Math.random() * SURPRISE_TEMPLATES.length)]
      : {
          ...SURPRISE_TEMPLATES[0],
          title: params.title?.trim() || 'Crônicas do Destino',
          theme: params.theme?.trim() || 'Fantasia e Mistério',
          publicBriefing:
            params.baseIdea?.trim() ||
            SURPRISE_TEMPLATES[0].publicBriefing,
        };

  return { ...pick, source: 'deterministic' };
}
