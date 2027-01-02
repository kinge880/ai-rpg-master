export type AttributeKey = 'FOR' | 'DES' | 'CON' | 'INT' | 'SAB' | 'CAR';

export type CampaignPhase = 'session_zero' | 'char_creation' | 'active' | 'paused' | 'finished';

export type DieType = 'd4' | 'd6' | 'd8' | 'd10' | 'd12' | 'd20';

export type RollDegree =
  | 'critical_success'
  | 'success'
  | 'partial_success'
  | 'failure';

export type CombatStance = 'normal' | 'defensive' | 'total_defense';

export type NPCAttitude = 'hostil' | 'inamavel' | 'indiferente' | 'amigavel' | 'prestativo';

export interface Defenses {
  fortitude: number;
  reflexos: number;
  vontade: number;
}

/** Quanto pesa uma consequência quando ninguém disse um número. O servidor transforma em dado. */
export type Intensity = 'minor' | 'moderate' | 'severe' | 'deadly';

/** Tudo o que uma ficha guarda e que o jogo pode mudar. A lista é curta porque a ficha é finita; as causas não são. */
export type Stat = 'hp' | 'pe' | 'xp' | 'gold' | 'item' | 'condition' | 'ability' | 'equipped' | 'stance';

/** Uma mudança de ficha, sem dizer de onde veio. */
export interface Effect {
  /** Quem ganha ou perde. */
  who: string;
  what: Stat;
  change: 'gain' | 'lose';
  /** Valor exato ou quantidade de itens. Sem ele, o servidor sorteia pela intensidade. */
  amount?: number;
  intensity?: Intensity;
  /** Nome do item, da condição, da habilidade, da arma equipada ou da postura. */
  name?: string;
  item?: Partial<InventoryItem>;
  ability?: Partial<Ability>;
  /** O que `who` perde vai para esta ficha. */
  to?: string;
  /** Em dano: quem golpeou, ou "ambiente". */
  by?: string;
  /** Queda: a regra do jogo dá um dado a cada 3 metros. */
  fallMeters?: number;
  /** Passou no teste de reação: metade do dano. */
  resisted?: boolean;
  reduction?: number;
  avoidProne?: boolean;
  /** Dano que não abre ferida nova, como o próprio sangramento. */
  bloodless?: boolean;
  /** Troca o texto do registro. */
  label?: string;
}

/** O que acontece com quem recebe um item usado. */
export type ItemUse = Pick<Effect, 'what' | 'change' | 'intensity' | 'amount' | 'name'>;

export interface Ability {
  id: string;
  name: string;
  costPE: number;
  description: string;
  damageDice?: string;
  attribute?: AttributeKey;
  /** Ganha durante a história, fora do catálogo do jogo. */
  custom?: boolean;
}

export interface InventoryItem {
  id: string;
  name: string;
  type: 'weapon' | 'armor' | 'consumable' | 'quest' | 'misc';
  quantity: number;
  equipped?: boolean;
  description: string;
  damageDice?: string;
  defenseBonus?: number;
  fortitudeBonus?: number;
  critRange?: number; // e.g., 20 or 19
  critMultiplier?: number; // e.g., 2 or 3
  damageType?: 'C' | 'P' | 'E' | 'M';
  range?: string;
  /** Casas por turno com esta armadura no corpo. */
  speed?: number;
  /** O que o item faz quando é usado. */
  use?: ItemUse;
}

export interface Character {
  id: string;
  campaignId: string;
  playerId: string;
  name: string;
  archetype: string;
  race: string;
  appearance: string;
  backstory: string;
  personality: string;
  level: number;
  xp: number;
  hpCurrent: number;
  hpMax: number;
  peCurrent: number;
  peMax: number;
  armorBonus: number;
  defense: number; // Reflexos (compatibilidade)
  defenses: Defenses;
  stance: CombatStance;
  deathThreshold: number;
  attributes: Record<AttributeKey, number>; // Modificadores (-4 a +10)
  attributeScores: Record<AttributeKey, number>; // Pontos base (3 a 18, soma 84)
  proficientSkills: string[];
  abilities: Ability[];
  inventory: InventoryItem[];
  conditions: string[];
  /** Peso das condições próprias da história, que não estão no livro de regras. */
  conditionLevels?: Record<string, Intensity>;
  effects?: TimedEffect[];
  gold: number;
  avatarColor: string;
  portraitUrl?: string;
  /** Pontos ganhos ao subir de nível e ainda não gastos em atributos. */
  attributePoints?: number;
  /** Habilidades novas a escolher, uma por nível ganho. */
  abilityPicks?: number;
}

export interface Player {
  id: string;
  campaignId: string;
  name: string;
  online: boolean;
  ready?: boolean;
  characterId?: string;
}

export interface ThemeVoteState {
  id: string;
  initiatedByPlayerId: string;
  initiatedByName: string;
  approvals: string[];
  rejections: string[];
  status: 'voting' | 'approved_pending_input';
  /** O grupo decide encerrar a história, e não trocar por outra. */
  purpose?: 'ending';
}

/** Fim da campanha. O destino é do jogador: ele pode reescrever o do próprio personagem. */
export interface StoryEnding {
  text: string;
  fates: Array<{ characterId: string; name: string; text: string; edited?: boolean }>;
  endedAt: string;
}

/** Quem autorizou a IA a jogar por si na ausência, e por quem ela está jogando agora. */
export interface AbsenceState {
  allowed: string[];
  active: string[];
}

const COMPANION_PREFIX = 'companion:';
export const newCompanionId = (id: string) => `${COMPANION_PREFIX}${id}`;
/** Aliado guiado pela IA: tem ficha como os outros, mas ninguém na cadeira dele. */
export const isCompanion = (playerId?: string) => Boolean(playerId?.startsWith(COMPANION_PREFIX));

export interface NPCEntity {
  id: string;
  campaignId: string;
  name: string;
  role: string;
  publicSummary: string;
  knows: string[];
  wants: string[];
  hiddenAgenda: string;
  relationship: number; // -5 to +5
  attitude?: NPCAttitude;
  location?: string;
  status: 'alive' | 'dead' | 'missing' | 'unknown';
  portraitUrl?: string;
}

export type WorldFactKind = 'promise' | 'debt' | 'death' | 'alliance' | 'enemy' | 'secret' | 'rumor' | 'note';
export const WORLD_FACT_LABELS: Record<WorldFactKind, string> = {
  promise: 'Promessa', debt: 'Dívida', death: 'Morte', alliance: 'Aliança', enemy: 'Inimizade', secret: 'Segredo', rumor: 'Boato', note: 'Anotação',
};

/** Algo que aconteceu e que o mundo leva adiante. O grupo pode corrigir, fixar ou apagar. */
export interface WorldFact {
  id: string;
  kind: WorldFactKind;
  text: string;
  people: string[];
  /** NPCs que presenciaram ou souberam. Ausente quando é notícia pública. */
  knownBy?: string[];
  status: 'open' | 'closed';
  pinned?: boolean;
  /** O grupo corrigiu o texto. */
  edited?: boolean;
  /** Quando deixou de valer. */
  closedAt?: string;
  /** O que uma tentativa custou no modo história. Vale até alguém resolver. */
  price?: boolean;
  /** Só este jogador sabe. */
  playerId?: string;
  createdAt: string;
}

/** O nome do que foi guardado, como a mesa e o Mestre leem. */
export const factLabel = (f: Pick<WorldFact, 'kind' | 'price'>): string => (f.price ? 'Preço' : WORLD_FACT_LABELS[f.kind]);

export interface PublicNPC {
  id: string;
  name: string;
  role: string;
  publicSummary: string;
  relationship: number;
  attitude?: NPCAttitude;
  location?: string;
  status: 'alive' | 'dead' | 'missing' | 'unknown';
  portraitUrl?: string;
}

export interface NarrativeDanger {
  title: string;
  description: string;
  progress: number;
  maxProgress: number;
  preventionClues: string[];
  /** Rodadas do grupo desde o último avanço do relógio. */
  roundsSinceAdvance?: number;
  /** O perigo já se concretizou na história. */
  triggered?: boolean;
  /** Avançou longe do grupo e a notícia ainda não chegou. */
  rumor?: boolean;
}

export type StoryStepKind = 'lugar' | 'pessoa' | 'item' | 'luta' | 'missao' | 'cena';

export interface StoryStep {
  id: string;
  kind: StoryStepKind;
  /** Nome do lugar, pessoa, item ou missão. Vazio quando só a cena pode mostrar. */
  target: string;
  text: string;
  status: 'open' | 'done' | 'skipped';
  /** A frase da história que mostrou o passo. */
  proof?: string;
}

export interface StoryMilestone {
  id: string;
  /** O que passa a ser verdade na história. */
  change: string;
  steps: StoryStep[];
  status: 'open' | 'done' | 'skipped';
}

export interface StoryChapter {
  number: number;
  title: string;
  goal: string;
  milestones: StoryMilestone[];
  since: string;
}

/** O caminho da história, escrito pela IA e conferido pelo servidor. */
export interface StoryPath {
  chapter?: StoryChapter;
  past: Array<{ number: number; title: string; changes: string[]; since: string; endedAt: string; /** O que a mesa viveu nele. A primeira frase vale sozinha. */ summary?: string }>;
  /** Cenas jogadas fora de luta, e em qual delas o último passo foi dado. */
  scenes: number;
  lastStep: number;
  /** Quanto o grupo se afastou do capítulo: sobe a cada cena que não serve a passo nenhum. */
  away?: number;
  /** O capítulo que o grupo largou. Enquanto existir, o Mestre só vê do enredo o que combina com o capítulo atual. */
  shelved?: string;
  /** Cenas que os bastidores ainda não leram, porque o provedor recusou o pedido. */
  unread?: string[];
  /** O fio esquecido que o Mestre está vendo, e desde que cena. */
  reminder?: { text: string; since: number };
  /** Cada fio solto e a última cena que tocou nele. */
  threads: Record<string, number>;
}

export interface NarrativePlan {
  sceneLocation: string;
  hiddenThreats: string[];
  npcLies: string[];
  approachingDanger?: NarrativeDanger;
  /** Ameaças que o grupo deixou para trás sem resolver. Seguem avançando, mais devagar. */
  distantThreats?: NarrativeDanger[];
  pendingConsequences: string[];
  openMysteries: string[];
  discoveredClues: string[];
  path?: StoryPath;
}

export type MapNodeType =
  | 'city'
  | 'village'
  | 'dungeon'
  | 'forest'
  | 'mountain'
  | 'ruins'
  | 'camp'
  | 'landmark';

export interface MapNode {
  id: string;
  name: string;
  type: MapNodeType;
  x: number; // 0-1000
  y: number; // 0-700
  discovered: boolean;
  description: string;
}

export interface MapRoute {
  from: string;
  to: string;
  dangerLevel?: 'safe' | 'moderate' | 'deadly';
}

export interface WorldMapState {
  title: string;
  theme: string;
  nodes: MapNode[];
  routes: MapRoute[];
  partyNodeId?: string;
}

export type Scenery = 'masmorra' | 'floresta' | 'taverna' | 'caverna' | 'rua' | 'navio' | 'instalacao';

/** Bônus ou penalidade com prazo. Vale até a rodada indicada e some com o fim do combate. */
export interface TimedEffect {
  name: string;
  untilRound: number;
  fortitude?: number;
  reflexos?: number;
  vontade?: number;
  attack?: number;
}

export type TacticalTileType = 'floor' | 'wall' | 'water' | 'hazard' | 'pillar' | 'door';

export interface TacticalToken {
  id: string;
  name: string;
  kind: 'player' | 'enemy' | 'npc';
  x: number;
  y: number;
  hpCurrent: number;
  hpMax: number;
  defense: number;
  color: string;
  avatarInitials: string;
  characterId?: string;
  attackBonus?: number;
  damageDice?: string;
  conditions?: string[];
  /** Alcance do ataque em casas. Sem valor, luta corpo a corpo. */
  reach?: number;
  effects?: TimedEffect[];
}

export type EnemyHealthStatus = 'healthy' | 'wounded' | 'critical' | 'down';

/** O que a tela recebe de cada peça. Números de inimigos só chegam ao anfitrião. */
export interface TacticalTokenView {
  id: string;
  name: string;
  kind: TacticalToken['kind'];
  x: number;
  y: number;
  color: string;
  avatarInitials: string;
  /** Estado aparente, calculado pelo servidor ao enviar para a tela. */
  status?: EnemyHealthStatus;
  hpCurrent?: number;
  hpMax?: number;
  defense?: number;
  /** Nomes do que o afeta agora, como Abalado. */
  affected?: string[];
}

export interface TacticalMapView {
  title: string;
  scenery?: Scenery;
  width: number;
  height: number;
  tiles: TacticalTileType[][];
  tokens: TacticalTokenView[];
}

export interface TacticalMapState {
  title: string;
  scenery?: Scenery;
  width: number;
  height: number;
  tiles: TacticalTileType[][];
  tokens: TacticalToken[];
}

export interface CombatInitiativeEntry {
  tokenId: string;
  name: string;
  kind: 'player' | 'enemy' | 'npc';
  initiative: number;
  playerId?: string;
  characterId?: string;
}

export interface CombatState {
  id: string;
  campaignId: string;
  active: boolean;
  round: number;
  currentTurnIndex: number;
  initiativeOrder: CombatInitiativeEntry[];
  /** Casas já andadas por peça. Zera quando a vez dela termina. */
  moved?: Record<string, number>;
  /** Rodada em que cada inimigo já golpeou: um golpe por rodada, não importa em que cena. */
  struckIn?: Record<string, number>;
  /** Aberta sem ninguém ter lido se o alvo é gente ou coisa: a próxima leitura ainda pode desfazê-la. */
  doubtful?: boolean;
  /** Placar da luta por peça, para o resumo do fim. */
  tally?: Record<string, FightTally>;
}

export interface FightTally {
  damage: number;
  hits: number;
  healed: number;
  downed: string[];
}

export interface DiceRollRequest {
  id: string;
  campaignId: string;
  targetPlayerId: string;
  targetCharacterName: string;
  reason: string;
  attribute?: AttributeKey;
  skill?: string;
  dc: number;
  die: DieType;
  advantage?: boolean;
  disadvantage?: boolean;
  /** Teste de uma ação secreta: só o dono vê o pedido e o resultado. */
  isPrivate?: boolean;
  /** O dado é de um ataque. A defesa do alvo não vai para a tela. */
  attack?: { targetName: string; bonus: number; abilityName?: string };
  /** O que o Mestre pôs em jogo. O servidor aplica assim que o dado cai; o jogador não vê antes. */
  stakes?: { cause: string; success: Effect[]; failure: Effect[] };
  resolved: boolean;
}

export interface DiceRollResult {
  requestId?: string;
  playerId: string;
  playerName: string;
  characterName: string;
  reason: string;
  die: DieType;
  rolls: number[];
  natural: number;
  attributeMod: number;
  proficiencyMod: number;
  total: number;
  dc?: number;
  degree?: RollDegree;
  advantage?: boolean;
  disadvantage?: boolean;
  attack?: { targetName: string; hit: boolean; damage: number; defeated: boolean };
}

export type GameEventType =
  | 'narration'
  | 'npc_dialogue'
  | 'player_action'
  /** Combinação entre os jogadores. Não gasta a vez nem chama o Mestre. */
  | 'table_talk'
  | 'roll_result'
  | 'state_change'
  | 'whisper'
  | 'journal'
  | 'system';

export type EventVisibility = 'public' | 'private' | 'gm_only';

export interface GameEvent {
  id: string;
  campaignId: string;
  type: GameEventType;
  visibility: EventVisibility;
  targetPlayerId?: string;
  actorName?: string;
  content: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

/** rpg: testes, dados e combate por turnos. story: tudo se resolve pela narrativa, e a ficha continua valendo. */
export type PlayMode = 'rpg' | 'story';

/** Uma classe vestida para a história. Só nomes: os números são sempre os do arquétipo. */
export interface StoryRole {
  name: string;
  tagline: string;
  /** As três iniciais e as seis de nível, na ordem do livro de regras. */
  abilities: string[];
  /** Os três itens iniciais, na ordem do livro de regras. */
  items: string[];
}
/** Por id de arquétipo. */
export type StoryRoles = Record<string, StoryRole>;

export interface CampaignSummaryInfo {
  id: string;
  roomCode: string;
  title: string;
  theme: string;
  phase: CampaignPhase;
  currentScene: string;
  atmosphere: string;
  objectives: string[];
  tensionLevel: number;
  publicBriefing?: string;
  contentLimits?: string;
  playMode?: PlayMode;
  /** Id de VISUAL_STYLES ou descrição livre. Vazio: deduzido do tema. */
  visualStyle?: string;
  /** Como as classes se chamam nesta história. Vazio: os nomes do livro de regras. */
  roles?: StoryRoles;
  sceneImageUrl?: string;
  sceneImagePrompt?: string;
  suggestedActions?: string[];
  createdAt: string;
}

export interface ExplorationRoundState {
  roundNumber: number;
  actedPlayerIds: string[];
  waitingForPlayerIds: string[];
  totalOnlinePlayers: number;
}

export interface QuestReward {
  xp?: number;
  gold?: number;
  item?: string;
}

export interface Quest {
  id: string;
  title: string;
  description?: string;
  status: 'active' | 'done' | 'failed';
  reward: QuestReward;
  createdAt: string;
  endedAt?: string;
}

/** Algo que o Mestre deve lembrar em todas as cenas, escrito por quem joga. */
export interface GmNote {
  id: string;
  text: string;
  author: string;
}

export interface CampaignPublicState {
  campaign: CampaignSummaryInfo;
  players: Player[];
  characters: Character[];
  myPlayerId: string;
  myCharacter?: Character;
  publicNpcs: PublicNPC[];
  worldMap: WorldMapState;
  tacticalMap?: TacticalMapView;
  combat?: CombatState;
  explorationRound?: ExplorationRoundState;
  pendingRolls: DiceRollRequest[];
  events: GameEvent[];
  journal: GameEvent[];
  themeVote?: ThemeVoteState;
  activeAIProvider?: AIProviderName;
  showSuggestedActions?: boolean;
  quests?: Quest[];
  gmNotes?: GmNote[];
  worldFacts?: WorldFact[];
  /** Alguém pediu para parar. Quem foi, ninguém sabe. */
  comfortPause?: boolean;
  ending?: StoryEnding;
  absence?: AbsenceState;
  /** A última rodada ainda pode ser desfeita ou respondida de novo. */
  canRevert?: boolean;
  /** A última cena falhou (IA fora do ar, por exemplo) e pode ser pedida de novo. */
  gmFailed?: boolean;
  /** Tela da TV aberta nesta mesa. Com som nela, os celulares ficam em silêncio. */
  tv?: { connected: boolean; sound: boolean };
  /** Quem ainda precisa rolar um dado à vista de todos. */
  awaitedNames?: string[];
}

export interface AdminXRayState {
  /** Últimas cenas do Mestre, da mais nova para a mais antiga, com o caminho de cada uma. */
  turns?: TurnTrace[];
  campaign: CampaignSummaryInfo;
  worldBible: string;
  narrativePlan: NarrativePlan;
  npcs: NPCEntity[];
  gmEvents: GameEvent[];
  summaries: { id: string; summary: string; createdAt: string }[];
  worldMap: WorldMapState;
  tacticalMap?: TacticalMapState;
  combat?: CombatState;
}

export type AIProviderName = 'nvidia' | 'anthropic' | 'gemini' | 'openai' | 'mock';
export type ImageProviderName = 'pollinations' | 'comfyui' | 'off';
export type VoiceProviderName = 'local' | 'gemini' | 'edge' | 'browser' | 'off';

/** Voz que roda no computador do anfitrião. "ausente" quer dizer que ainda não foi instalada. */
export interface LocalVoiceStatus {
  state: 'ausente' | 'desligada' | 'carregando' | 'pronta' | 'falhou';
  detail: string;
}

export interface AIKeyPoolItemPublic {
  id: string;
  provider: AIProviderName;
  label: string;
  keyMask: string;
  active: boolean;
  cooldownUntil?: string;
  totalRequests: number;
  totalErrors: number;
  lastError?: string;
  lastUsedAt?: string;
}

export interface AIConfigPublic {
  defaultProvider: AIProviderName;
  masterModel: string;
  fastModel: string;
  openaiBaseUrl?: string;
  nvidiaBaseUrl?: string;
  hasOpenAIKey: boolean;
  openAIKeyMask?: string;
  hasGeminiKey: boolean;
  geminiKeyMask?: string;
  hasAnthropicKey: boolean;
  /** A cena aparece enquanto é escrita, antes da conferência completa. */
  liveText?: boolean;
  anthropicKeyMask?: string;
  nvidiaKeyCount: number;
  imageProvider: ImageProviderName;
  comfyuiUrl: string;
  comfyuiCheckpoint: string;
  voiceProvider: VoiceProviderName;
  voiceName: string;
  voiceRate: string;
  voiceStyle?: string;
  showSuggestedActions?: boolean;
}

export interface AIUsageLog {
  id: string;
  campaignId: string;
  provider: string;
  model: string;
  role: 'master' | 'fast';
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  error?: string;
  createdAt: string;
}

/** Por que uma resposta do Mestre foi publicada, corrigida ou trocada. Só o anfitrião vê. */
export type TurnOutcome = 'published' | 'rewritten' | 'trimmed' | 'replaced' | 'failed';

export interface TurnTraceStep {
  /** direcao: o Mestre decide com os segredos e mexe nas fichas. roteiro: ao mesmo tempo, entrega a cena. narracao: o texto, sem eles. conferencia: a ficha. avaliacao: as regras de publicação. bastidores: depois de publicada, não segura a cena. */
  stage: 'direcao' | 'roteiro' | 'arbitro' | 'lembranca' | 'narracao' | 'reescrita' | 'conferencia' | 'avaliacao' | 'bastidores';
  ms: number;
  /** Quando a etapa começou, contando do início da cena. Etapas juntas têm começos parecidos. */
  at?: number;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  /** O que reprovou ou foi corrigido nesta etapa. */
  notes?: string[];
  text?: string;
  error?: string;
}

/** Cena ainda sendo escrita. Vale só enquanto `after` for a última narração na tela. */
export interface SceneDraft {
  text: string;
  after?: string;
}

export interface TurnTrace {
  /** Quando a primeira frase chegou à tela, desde a ação. */
  firstTextMs?: number;
  turnId: string;
  campaignId: string;
  startedAt: string;
  ms: number;
  audience: 'public' | 'private' | 'gm_only';
  provider: string;
  /** Muda quando o texto das instruções ou o formato do contexto muda. */
  contextVersion: string;
  /** O narrador recebeu um contexto sem segredos. */
  isolated: boolean;
  actions: string[];
  intents: Array<{ actor?: string; action: string; target?: string; modality: string; certainty?: number }>;
  directives: string[];
  tools: Array<{ name: string; args: Record<string, unknown>; committed: boolean; output: string }>;
  steps: TurnTraceStep[];
  reveals: string[];
  outcome: TurnOutcome;
  violations: string[];
  eventId?: string;
}
