import { autoPlayed } from '../play/autoTurn.js';
import type { AIProviderName, GameEvent, SceneDraft, WorldFact } from '@rpg/shared';
import { GameDatabase } from '../db/database.js';
import { WorldManager } from '../world/worldManager.js';
import type { MeaningIndex } from '../memory/meaning.js';
import { buildStructuredGMContextWithTelemetry } from './memory.js';
import type { MemoryAudience } from '../memory/memoryEngine.js';
import crypto from 'node:crypto';
import type { TurnOutcome, TurnTrace, TurnTraceStep } from '@rpg/shared';
import { analyzeIntent, analyzeTurnDirectives, parseFallHeightMeters, readIntents } from './intentAnalyzer.js';
import { findByName, isMoney, normalizeText } from '../engine/transactions.js';
import { absentIn, afterScene, isStalled, mentions, MOVES, nodeAhead, nodeAt, placeAfter, placesKnown, type Whereabouts, readTrips, readWhereabouts, journey, stayBehind, tells as namesPlace, type Journey, same as samePlace, tripFields, tripsIn, whereLines } from '../world/whereabouts.js';
import { readChange } from '../engine/consequences.js';
import { ANY_FOE, ARBITER_TOOL, buildArbiterMessages, effectsOfRuling, parseRulings, OFFER_TOOL, buildOfferMessages, type OfferReplies, parseCertain, parseOffers, parseSeekers, MEMORY_TOOL, buildMemoryMessages, parseMemories, type Memories, TARGET_TOOL, buildTargetMessages, parseTargets, untypedBlows, withCreatures, withTargets, type Ruling } from './arbiter.js';
import { factsIn, isGrounded, type SceneFacts } from './sceneFacts.js';
import { evaluateGMResponse, trimNarration, type EvaluationResult } from './responseEvaluator.js';
import { CHAPTER_SYSTEM_PROMPT, NARRATOR_SYSTEM_PROMPT, SUMMARIZER_SYSTEM_PROMPT, buildGMSystemPrompt } from './prompts.js';
import { isOldPrice, isTold, PRICE_RESTS, readTold, toldChecks, toldFields, owedFields, owedPrices, readOwed, type PriceShown, readTries, storyTries, toldLines, tryFields, type StoryOutcome } from './storyWeight.js';
import { BRIEF_TOOL, briefTool, dropStale, dealOff, dropDeeds, dropMinds, dropPhantomBlows, keepEarned, sheetTalk, instructionsIn, inWords, repeatedSentences, rulesIn, DIRECT_NOW, DIRECT_STORY, withPrices, SCRIPT_MISSING, withholdOutcomes, dropAbsent, briefFromDraft, briefLines, readBrief, sanitizeBrief, type SceneBrief } from './sceneBrief.js';
import { contentStems, contentWords } from './lexicon.js';
import { dropSentences, sentences, collectSecrets, findLeaks } from './secrets.js';
import { applyPathAnswer, rememberChapter, unwrittenChapter, pathBrief, pathQuestion, plotInView, promiseDue, pullsBack, pathSchema, sceneHappened } from '../world/storyPath.js';
import { deniedIn, BACKSTAGE_TOOLS, BACKSTAGE_TOOL_NAME, backstageTool, backstageCalls, backstageMessages } from './backstage.js';
import { CONDITION_RULES, abilityEffect, activeConditions, isCompanion, squaresBetween } from '@rpg/shared';
import { AnthropicProvider } from './providers/anthropic.js';
import { GeminiProvider } from './providers/gemini.js';
import { MockGMProvider } from './providers/mock.js';
import { RotatingNvidiaProvider } from './providers/nvidia.js';
import { OpenAIProvider } from './providers/openai.js';
import { GM_TOOLS, executeGMTool, sceneVersion, type ToolExecutionRecord } from './tools.js';
import {
  LEDGER_TOOL,
  LEDGER_TOOL_WITH_OPTIONS,
  parseOptions,
  applyNarratedChanges,
  auditViolations,
  buildLedgerMessages,
  parseLedgerNews,
  parseSceneFacts,
  parseSceneAudit,
  parseSearchTerms,
  type SceneAudit,
  parseLedgerResponse,
  parseUndone,
  parseUntold,
  lossesInLastScene,
  registeredEver,
  registeredSinceLastScene,
  type LedgerReport,
  sinceScene,
} from './stateLedger.js';
import type { AIGenerateResult, AIMessage, AIProvider, AIToolCall } from './types.js';
import { ANSWER_FIELD, answers as answersIn, neverSeen, settleAnswers } from '../memory/record.js';
import { addWorldFact, alike, closeFacts, recordPrice, dropRetold, factsAtStake, factsFor, recordWorldNews, type WorldNews } from '../world/worldFacts.js';
import type { ImageGenerator } from '../media/imageGenerator.js';
import { VoiceGenerator } from '../media/voiceGenerator.js';
import { LiveScene, wholeSentences } from './liveScene.js';
import { SceneDelivery } from './sceneDelivery.js';
import type { WikiEngine } from '../wiki/wikiEngine.js';

export function stripInternalMetaTags(text: string): string {
  return String(text || '')
    .replace(/^(?:\[(?:P[ÚU]BLICO|PRIVADO[^\]]*|APENAS MESTRE|SUSSURRO DO MESTRE)\]\s*)+/i, '')
    .trim();
}

export function extractSuggestedActionsFromText(text: string): string[] {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const candidates: string[] = [];
  for (const line of lines.slice(-8)) {
    const m = line.match(/^(?:\d+[.)]|[-•*])\s+(.+)$/);
    if (m) {
      const cleaned = m[1].replace(/\*\*/g, '').replace(/^["']|["']$/g, '').trim();
      if (cleaned.length >= 6 && cleaned.length <= 95) {
        candidates.push(cleaned);
      }
    }
  }
  return candidates.slice(0, 3);
}

const PUBLIC_ONLY_TOOLS = new Set(['update_scene', 'update_quest', 'log_journal', 'update_world_map', 'advance_campaign_phase', 'rest']);

/** Não contam um resultado que a cena deva narrar: são plano, organização ou recado secreto. */
const UNTOLD_TOOLS = new Set([...BACKSTAGE_TOOLS, 'send_whisper', 'advance_campaign_phase']);

/** Recusa por pedido malfeito do Mestre, não porque o mundo impediu: a cena não deve contar como fracasso de alguém. */
const isClerical = (output: string) => /não é uma condição|não é item\. Conte|^Nada mudou na ficha|não está disponível neste turno|aparece na tela dos jogadores/.test(output);

/** Ferramentas que já tratam do corpo, do bolso ou da mochila de alguém, ou deixam isso para um dado. */
const SHEET_TOOLS = new Set(['apply_consequences', 'update_character', 'resolve_hazard', 'resolve_attack', 'trade', 'consume_item', 'request_roll', 'rest']);

/** Houve dado, luta ou ferimento. */
const settlesAttack = (t: ToolExecutionRecord) =>
  ['request_roll', 'resolve_attack', 'start_combat', 'use_ability'].includes(t.toolName) || (Array.isArray(t.args?.effects) && (t.args.effects as Array<Record<string, unknown>>).some((e) => e?.what === 'hp' && e.change === 'lose'));

/** Mudam o que o jogador vê na ficha ou no mapa: a cena precisa dar a razão. */
const SHEET_CHANGES = new Set(['apply_consequences', 'update_character', 'resolve_hazard', 'trade', 'consume_item', 'resolve_attack', 'start_combat']);

/** O que estas ferramentas escrevem aparece na tela dos jogadores sem passar pelo narrador. */
const SHOWN_FIELDS: Record<string, string[]> = {
  update_scene: ['currentScene', 'atmosphere'],
  log_journal: ['entry'],
  update_quest: ['title', 'description'],
  request_roll: ['reason'],
  upsert_npc: ['publicSummary'],
  start_combat: ['mapTitle'],
  send_whisper: ['message'],
};

/** Identifica com que instruções uma resposta foi escrita. Muda sozinha quando o texto delas muda. */
export const CONTEXT_VERSION = crypto
  .createHash('sha256')
  .update(buildGMSystemPrompt('active', 'rpg', true) + NARRATOR_SYSTEM_PROMPT + JSON.stringify([GM_TOOLS, briefTool([]), LEDGER_TOOL_WITH_OPTIONS, backstageTool(false)]))
  .digest('hex')
  .slice(0, 10);

/** Na NVIDIA a demora varia muito de um pedido para outro: se passar disto, um segundo sai por outra chave e vale o que chegar antes. */
/** A direção também não: em 82 casos medidos com os dois pedidos, o primeiro venceu todos. */
/** A conferência não entra aqui: ela sai depois da cena, e pedi-la em dobro só gastaria a cota do árbitro. */
const HEDGE_MS: Partial<Record<TurnTraceStep['stage'], number>> = { arbitro: 4500, narracao: 2500, roteiro: 3500 };
/** O Mestre que passa disto na NVIDIA não volta a tempo: a cena segue com o roteiro curto, ou só com as ações e os registros. */
const DIRECTION_LIMIT_MS = 8500;
/** O narrador que passa disto parou no meio: vale o que ele já escreveu, ou o roteiro. */
const WRITER_LIMIT_MS = 9000;
/** Passado disto, a cena sai e a ficha é acertada logo depois. */
const LEDGER_LIMIT_MS = 3500;
/** Com o texto já na tela, esperar mais só adia os botões: a mesma conferência continua e acerta a ficha em seguida. */
const LIVE_LEDGER_LIMIT_MS = 50;
/** Quanto as opções esperam pela conferência. */
const OPTIONS_LIMIT_MS = 4000;
/** A conferência que passa disto travou: outra tentativa responde antes. */
const LEDGER_ANSWER_MS = 12_000;
/** O árbitro completa o que o Mestre esqueceu. Depois disto, a mesa vale mais que ele. */
const ARBITER_LIMIT_MS = 4500;
/** Quanto a cena pronta ainda espera por quem lê a oferta. Depois disso ela sai, e a cobrança vem em seguida. */
const OFFER_GRACE_MS = 300;
/** Espera antes de insistir com um provedor que acabou de recusar. */
const BUSY_MS = 4000;
/** Sem saber contra quem é o golpe, vale esperar um pouco mais pelo árbitro do que deixar o ataque sem dano. */
const LATE_ARBITER_MS = 3000;
/**
 * A NVIDIA conta pedidos por minuto: quando todas as chaves recusam, uma vaga abre em segundos. A cena espera por ela em vez de cair,
 * e o árbitro tenta de novo por conta própria, sem segurar a cena.
 */
const ROOM_MS: Partial<Record<TurnTraceStep['stage'], number[]>> = { direcao: [1500, 3000, 6000, 10000], narracao: [700, 1500, 3000, 6000], arbitro: [1500, 5000], lembranca: [5000], bastidores: [12000, 25000] };
/** Quanto a cena espera por quem lê as lembranças, depois de tudo o mais estar pronto. */
const MEMORY_GRACE_MS = 400;
/** Esperas entre as releituras da oferta: as chaves costumam voltar antes do minuto de descanso. */
const RETRY_OFFER_MS = [BUSY_MS, 11000, 20000];
/** Cobrança do que o próprio jogador ofereceu, e não uma que o Mestre decidiu. */
const offerCause = (hero: string) => `Pagamento de ${hero}`;
/** Pedido da mesa para mudar de assunto: encerra até uma luta em andamento. */
export const SCENE_CUT = '[CORTE DE CENA]';
/** Não existem no modo história. */
const DICE_TOOLS = new Set([
  'request_roll',
  'resolve_attack',
  'start_combat',
  'update_tactical_map',
  'end_combat',
]);

/** Dados rolados pelos jogadores depois da última narração: a cena pode contar o resultado deles. */
function diceSinceLastScene(db: GameDatabase, campaignId: string): string[] {
  const events = db.listStoryEvents(campaignId, 40);
  return sinceScene(events, events.map((e) => e.type).lastIndexOf('narration')).filter((e) => e.type === 'roll_result').map((e) => e.content);
}

/** Quem ainda luta: o texto não pode derrubar quem tem vida nem levantar quem caiu. */
function standing(db: GameDatabase, campaignId: string): string[] {
  if (!db.getCombat(campaignId)?.active) return [];
  const foes = (db.getTacticalMap(campaignId)?.tokens ?? []).filter((t) => !t.characterId);
  return foes.map((t) => `${t.name} ${t.hpCurrent <= 0 ? 'está caído, fora da luta' : t.hpCurrent < t.hpMax ? 'está ferido e NÃO caiu: segue vivo, de pé e lutando' : 'está de pé, sem ferimento'}`);
}

const WON = ['success', 'critical_success', 'partial_success'];
const rollsSince = (db: GameDatabase, campaignId: string, playerId?: string): GameEvent[] => {
  const events = db.listStoryEvents(campaignId, 60).filter((e) => e.visibility === 'public' || e.targetPlayerId === playerId);
  return sinceScene(events, events.map((e) => e.type).lastIndexOf('narration'));
};
/** O que dados e lutas já decidiram desde a última cena, sem margem para outra leitura. */
function decidedSinceLastScene(db: GameDatabase, campaignId: string, playerId?: string): { lines: string[]; fightOver: boolean; winners: string[]; feats: string[]; tries: Array<{ actor: string; text: string }> } {
  const events = rollsSince(db, campaignId, playerId);
  const rolls = events.filter((e) => e.type === 'roll_result' && e.metadata?.degree);
  const fights = events.filter((e) => e.metadata?.card === 'fight');
  const word = (degree: unknown) => (degree === 'partial_success' ? 'CONSEGUIU, mas com um custo' : WON.includes(String(degree)) ? 'CONSEGUIU' : 'NÃO CONSEGUIU');
  return {
    lines: [
      ...rolls.map((e) => `${e.actorName} ${word(e.metadata!.degree)}: ${String(e.metadata!.reason ?? 'o que tentou')}`),
      ...fights.map((e) => `A luta ACABOU: ${[e.content, ...String(e.metadata!.detail ?? '').split('\n')].filter(Boolean).join('; ')}. Ninguém mais ataca nem se prepara para atacar.`),
    ],
    fightOver: fights.length > 0 && !db.getCombat(campaignId)?.active,
    tries: rolls.map((e) => ({ actor: e.actorName ?? '', text: String(e.metadata!.reason ?? '') })),
    // Conseguiu algo que não foi um golpe: derrubar o lustre, cortar a ponte.
    feats: rolls.filter((e) => WON.includes(String(e.metadata!.degree)) && !e.metadata!.attack).map((e) => e.actorName ?? ''),
    winners: rolls.filter((e) => WON.includes(String(e.metadata!.degree))).map((e) => e.actorName ?? ''),
  };
}

const factOwnerOf = (audience: MemoryAudience): string | undefined => (audience.mode === 'private' ? audience.targetPlayerId : undefined);
/** Vida que alguém perde. */
const isHarm = (e: Record<string, unknown>) => e?.what === 'hp' && e.change === 'lose';
/** Condição que alguém passa a ter, e dinheiro ou objeto que sai de alguém. */
/** Começo do aviso de que a vez é do inimigo: nessa cena, ele age. */
export const ENEMY_TURN = '[VEZ DO INIMIGO]';
const ORDINALS = ['primeir', 'segund', 'terceir', 'quart', 'quint', 'sext'];
/** "Dois guardas", "3 guardas": quantos são. */
const CARDINALS = ['um', 'dois', 'tres', 'quatro', 'cinco', 'seis'];
const counted = (word: string): number => (Number(word) >= 2 && Number(word) <= CARDINALS.length ? Number(word) : CARDINALS.indexOf(word === 'duas' ? 'dois' : word) + 1);
/** Arma ou armadura. */
const isGear = (i: { type?: string }) => i.type === 'weapon' || i.type === 'armor';
/** Energia que alguém gasta. */
const isEffort = (e: Record<string, unknown>) => e?.what === 'pe' && e.change === 'lose';
const isAfflict = (e: Record<string, unknown>) => e?.what === 'condition' && e.change === 'gain';
/** Vida e experiência que alguém ganha. */
const isBoost = (e: Record<string, unknown>) => (e?.what === 'hp' || e?.what === 'xp') && e.change === 'gain';
const saysAmount = (speech: string, amount: number) => amount > 0 && normalizeText(speech).split(' ').some((w) => w && (Number(w) || counted(w)) === amount);
const isLoss = (e: Record<string, unknown>) => (e?.what === 'gold' || e?.what === 'item') && e.change === 'lose';

/** Este pedido já tirou o objeto da ficha de alguém. */
const movesItem = (t: ToolExecutionRecord, item: string) => {
  const same = (name: unknown) => findByName([{ name: item }], String(name ?? '')).status === 'found';
  const effects = Array.isArray(t.args?.effects) ? (t.args.effects as Array<Record<string, unknown>>) : [];
  return effects.some((e) => e?.what === 'item' && isLoss(e) && same(e.name)) || same(t.args?.removeItemName) || (['consume_item', 'trade'].includes(t.toolName) && same(t.args?.itemName));
};

/** Dinheiro ou objeto que alguém recebe. */
const isGain = (e: Record<string, unknown>) => (e?.what === 'gold' || e?.what === 'item') && e.change === 'gain';

const FIRST_SCENE = `[PRIMEIRA CENA DO GRUPO]: Além de responder às ações, apresente cada personagem com um traço visível da aparência e ligue a história de pelo menos um deles ao que está acontecendo. Não conte segredos da história de ninguém e não decida nada por eles.`;

export interface GMTurnResult {
  narrationEvent?: GameEvent;
  toolsExecuted: string[];
  error?: string;
  /** Trechos contados que decidiam pelo herói de outra pessoa: saíram da história, e quem contou precisa saber. */
  refused?: Array<{ event: GameEvent; hero: string }>;
}

export class AIOrchestrator {
  private customProviders = new Map<string, AIProvider>();
  private nvidiaProvider: RotatingNvidiaProvider;
  public readonly voiceGen: VoiceGenerator;
  /** Há alguém na mesa com o som ligado? Sem ouvintes, a cena não espera nem gasta voz. */
  private hasListeners: (campaignId: string) => boolean = () => false;
  private onDraft: (campaignId: string, draft: SceneDraft | null) => void = () => {};
  private backstage = new Map<string, Promise<void>>();
  /** Cobrança da cena anterior que ainda espera a leitura da oferta. */
  private payments = new Map<string, Promise<void>>();
  /** O acerto da ficha de cada cena, na ordem delas. */
  private settlements = new Map<string, Promise<boolean>>();
  private latestTurn = new Map<string, string>();
  private lastConsistencyReports = new Map<string, EvaluationResult>();

  private meaning?: MeaningIndex;

  constructor(
    private db: GameDatabase,
    private world: WorldManager,
    private imageGen?: ImageGenerator,
    private onMediaReady?: (campaignId: string) => void,
    private wiki?: WikiEngine,
    voiceGen?: VoiceGenerator
  ) {
    this.nvidiaProvider = new RotatingNvidiaProvider(db);
    this.voiceGen = voiceGen ?? new VoiceGenerator(imageGen?.getMediaDir());
  }

  /** A busca por sentido é opcional e chega depois de o servidor abrir. */
  public useMeaning(index: MeaningIndex | undefined): void {
    this.meaning = index;
  }

  public setAudioListeners(hasListeners: (campaignId: string) => boolean): void {
    this.hasListeners = hasListeners;
  }

  /** Recebe a cena enquanto ela é escrita. `after` é a narração que a mesa tem na tela; null tira o rascunho. */
  public setDraftListener(onDraft: (campaignId: string, draft: SceneDraft | null) => void): void {
    this.onDraft = onDraft;
  }

  public getLastConsistencyReport(campaignId: string): EvaluationResult | undefined {
    return this.lastConsistencyReports.get(campaignId);
  }

  public clearCampaignState(campaignId: string): void {
    this.lastConsistencyReports.delete(campaignId);
    this.backstage.delete(campaignId);
    this.payments.delete(campaignId);
    this.settlements.delete(campaignId);
    this.latestTurn.delete(campaignId);
    this.meaning?.forget(campaignId);
  }

  public async warmup(): Promise<{ ok: boolean; latencyMs: number; provider: string; error?: string }> {
    const started = Date.now();
    try {
      const cfg = this.db.getInternalAIConfig();
      const { provider, providerName } = this.resolveProvider();
      await this.generateWithTimeout(
        provider,
        {
          model: cfg.fastModel || cfg.masterModel || 'gemini-3.5-flash-lite',
          messages: [{ role: 'user', content: 'Responda apenas OK.' }],
          temperature: 0,
        },
        15000
      );
      return { ok: true, latencyMs: Date.now() - started, provider: providerName };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        provider: 'unknown',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async generateWithTimeout(
    provider: AIProvider,
    req: Parameters<AIProvider['generate']>[0],
    timeoutMs = 25000,
    hedgeMs?: number,
    attempts = 2,
    /** Recebe qual pedido respondeu, quando um segundo saiu porque o primeiro demorava. */
    race?: (winner: 'primeiro' | 'segundo') => void,
    /** Conferido na hora: com o provedor cheio, o segundo pedido tiraria a vaga de outra cena. */
    mayHedge: () => boolean = () => true
  ): Promise<ReturnType<AIProvider['generate']>> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const request = new AbortController();
      let timer: NodeJS.Timeout | undefined;
      let hedge: NodeJS.Timeout | undefined;
      // Com texto ao vivo, quem começou a escrever primeiro fica: os outros pedidos contariam outra cena.
      const writers: AbortController[] = [];
      let lead: AbortController | undefined;
      const send = () => {
        if (!req.onText) return provider.generate({ ...req, signal: request.signal });
        const own = new AbortController();
        writers.push(own);
        return provider.generate({
          ...req,
          signal: AbortSignal.any([request.signal, own.signal]),
          onText: (soFar) => {
            if (!lead) {
              lead = own;
              clearTimeout(hedge);
              writers.filter((w) => w !== own).forEach((w) => w.abort());
            }
            if (lead === own && !request.signal.aborted) req.onText!(soFar);
          },
        });
      };
      const first = send();
      let doubled = false;
      const answer = hedgeMs
        ? Promise.any([
            first,
            new Promise<Awaited<typeof first>>((resolve, reject) => {
              hedge = setTimeout(() => {
                if (!mayHedge()) return;
                doubled = true;
                send().then((res) => (race?.('segundo'), resolve(res)), reject);
              }, hedgeMs);
              first.then(() => doubled && race?.('primeiro'), () => undefined);
              // Uma recusa rápida é erro de verdade: não há por que esperar o segundo pedido.
              first.catch((err) => {
                clearTimeout(hedge);
                if (!doubled) reject(err);
              });
            }),
          ]).catch((err) => {
            // O pedido que cancelamos não explica a falha; o que estava escrevendo, sim.
            throw err instanceof AggregateError ? (err.errors.find((e) => (e as Error)?.name !== 'AbortError') ?? err.errors[0]) : err;
          })
        : first;
      try {
        return await Promise.race([
          answer,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(new Error(`Timeout da IA após ${timeoutMs}ms`));
              // Sem cancelar, o pedido vencido seguiria gastando cota junto com o novo.
              request.abort();
            }, timeoutMs);
          }),
        ]);
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        const isTransient = /timeout|429|503|econnreset|fetch failed/i.test(msg);
        // Na NVIDIA, todas as chaves já recusaram este pedido: insistir na hora só gasta a cota de quem vem depois.
        const exhausted = provider.name === 'nvidia' && /\(429\)/.test(msg);
        if (!isTransient || exhausted || attempt === attempts - 1) throw err;
      } finally {
        clearTimeout(timer);
        clearTimeout(hedge);
        // O pedido que perdeu a corrida não precisa terminar.
        if (hedgeMs) request.abort();
      }
    }
    throw lastErr;
  }

  /** Metade das chaves descansando de uma recusa quer dizer provedor cheio. */
  private hasRoom(): boolean {
    const keys = this.db.listKeyPool('nvidia').filter((k) => k.active);
    const resting = keys.filter((k) => k.cooldownUntil && new Date(k.cooldownUntil).getTime() > Date.now());
    return resting.length * 2 < Math.max(1, keys.length);
  }

  /** Cenas, de qualquer mesa, à espera de uma vaga no provedor. */
  private scenesWaiting = 0;

  public registerCustomProvider(name: string, provider: AIProvider): void {
    this.customProviders.set(name, provider);
  }

  public resolveProvider(providerOverride?: AIProviderName): { provider: AIProvider; providerName: string } {
    const cfg = this.db.getInternalAIConfig();
    const chosen = providerOverride ?? cfg.defaultProvider;

    if (this.customProviders.has(chosen)) {
      return { provider: this.customProviders.get(chosen)!, providerName: chosen };
    }

    switch (chosen) {
      case 'nvidia':
        return { provider: this.nvidiaProvider, providerName: 'nvidia' };
      case 'openai':
        if (!cfg.openaiKey && cfg.openaiBaseUrl.includes('api.openai.com')) {
          throw new Error('Chave de API da OpenAI não configurada. Cole sua chave em /admin → Provedores & Custos.');
        }
        return { provider: new OpenAIProvider(cfg.openaiKey || 'local', cfg.openaiBaseUrl), providerName: 'openai' };
      case 'gemini':
        if (!cfg.geminiKey) {
          throw new Error('Chave de API do Google Gemini não configurada. Cole sua chave em /admin → Provedores & Custos (ou no arquivo .env).');
        }
        return { provider: new GeminiProvider(cfg.geminiKey), providerName: 'gemini' };
      case 'anthropic':
        if (!cfg.anthropicKey) {
          throw new Error('Chave de API do Claude (Anthropic) não configurada. Cole sua chave em /admin → Provedores & Custos.');
        }
        return { provider: new AnthropicProvider(cfg.anthropicKey), providerName: 'anthropic' };
      case 'mock':
      default:
        return { provider: new MockGMProvider(), providerName: 'mock' };
    }
  }

  /** Espera o Mestre terminar de arrumar os bastidores da última cena. Nenhuma jogada precisa disto. */
  public async backstageDone(campaignId: string): Promise<void> {
    await this.backstage.get(campaignId);
  }

  /**
   * Resolve a rodada: cada ação secreta vira um turno privado do seu autor e as demais,
   * um turno público que não conhece os segredos. `secretPlayerId` continua um turno privado (ex.: após um teste).
   */
  public async runGMTurn(campaignId: string, promptHint?: string, secretPlayerId?: string): Promise<GMTurnResult> {
    this.world.closeWonFight(campaignId);
    const recent = this.db.listStoryEvents(campaignId, 200);
    const lastIndex = (match: (e: GameEvent) => boolean) => {
      for (let i = recent.length - 1; i >= 0; i--) if (match(recent[i])) return i;
      return -1;
    };
    const secretActionsOf = (playerId: string) =>
      recent
        .slice(lastIndex((e) => e.targetPlayerId === playerId && e.metadata?.deliveryChannel === 'player_private') + 1)
        .filter((e) => e.type === 'player_action' && e.visibility === 'private' && e.targetPlayerId === playerId);
    const secretTurn = (playerId: string, hint: string) => {
      const actions = secretActionsOf(playerId);
      const name = this.db.getCharacterByPlayerId(campaignId, playerId)?.name ?? actions.at(-1)?.actorName;
      return this.world.withSecretTurn(campaignId, playerId, () =>
        this.runTurnFor(
          campaignId,
          { mode: 'private', targetPlayerId: playerId, targetCharacterName: name },
          actions,
          hint
        )
      );
    };
    if (secretPlayerId) return secretTurn(secretPlayerId, promptHint ?? 'Continue a cena secreta deste jogador.');

    const results: GMTurnResult[] = [];
    const secretPlayers = new Set(
      recent
        .filter((e) => e.type === 'player_action' && e.visibility === 'private' && e.targetPlayerId)
        .map((e) => e.targetPlayerId!)
        .filter((id) => secretActionsOf(id).length > 0)
    );
    for (const playerId of secretPlayers) {
      results.push(
        await secretTurn(
          playerId,
          'Resolva SOMENTE a ação secreta deste jogador e fale apenas com ele. Os demais não sabem de nada.'
        )
      );
    }

    const publicActions = recent
      .slice(lastIndex((e) => e.type === 'narration') + 1)
      .filter((e) => e.type === 'player_action' && e.visibility === 'public');
    if (publicActions.length > 0 || secretPlayers.size === 0) {
      const phase = this.db.getCampaignById(campaignId)?.phase;
      const danger = this.db.getCampaignSecrets(campaignId).narrativePlan.approachingDanger;
      const arrived = phase === 'active' && Boolean(danger && !danger.triggered && danger.progress >= danger.maxProgress);
      const rumor = this.world.pendingRumor(campaignId);
      const rumorHint = rumor?.hint;
      const hints = [
        promptHint,
        secretPlayers.size > 0
          ? `Resolvido à parte, não mencione nem insinue nada sobre: ${[...secretPlayers]
              .map((id) => this.db.getCharacterByPlayerId(campaignId, id)?.name)
              .filter(Boolean)
              .join(', ')}.`
          : undefined,
        arrived
          ? `[O PERIGO CHEGOU] "${danger!.title}" acontece AGORA, nesta cena: ${danger!.description} Mostre o impacto e deixe uma saída para o grupo reagir.`
          : undefined,
        arrived || phase !== 'active' ? undefined : rumorHint,
      ].filter(Boolean);
      const play = (actions: GameEvent[]) =>
        this.runTurnFor(
          campaignId,
          { mode: 'public' },
          actions,
          hints.length ? hints.join('\n') : undefined,
          // O que o servidor mandou contar agora deixou de ser segredo.
          [...(arrived ? [danger!.title, danger!.description] : []), ...(!arrived && phase === 'active' && rumorHint ? [rumorHint] : [])]
        );
      let result = await play(publicActions);
      const refused = result.refused ?? [];
      if (refused.length > 0) {
        for (const r of refused) this.db.deleteEvent(campaignId, r.event.id);
        const left = publicActions.filter((e) => !refused.some((r) => r.event.id === e.id));
        // Os outros agiram de verdade e não perdem a vez. Sem ninguém mais, não há cena.
        if (left.length > 0) result = await play(left);
      }
      if (refused.length > 0) result = { ...result, refused };
      results.push(result);
      if (phase === 'active' && publicActions.length > 0 && result.narrationEvent) {
        if (rumor && !arrived) this.world.rumorTold(campaignId, rumor.title);
        this.world.advanceDangerClock(campaignId, arrived);
      }
    }
    return {
      narrationEvent: results.at(-1)?.narrationEvent ?? results.find((r) => r.narrationEvent)?.narrationEvent,
      toolsExecuted: results.flatMap((r) => r.toolsExecuted),
      error: results.find((r) => r.error)?.error,
      refused: results.flatMap((r) => r.refused ?? []),
    };
  }

  private async runTurnFor(
    campaignId: string,
    audience: MemoryAudience,
    roundActions: GameEvent[],
    promptHint?: string,
    released: string[] = []
  ): Promise<GMTurnResult> {
    const turnStarted = Date.now();
    const cfg = this.db.getInternalAIConfig();
    let provider: AIProvider;
    let providerName: string;
    try {
      const resolved = this.resolveProvider();
      provider = resolved.provider;
      providerName = resolved.providerName;
    } catch (err) {
      return {
        toolsExecuted: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
    const model = cfg.masterModel || 'gemini-3.5-flash-lite';
    const camp = this.db.getCampaignById(campaignId);
    const realAI = providerName !== 'mock' || this.customProviders.has(providerName);
    const secretsNow = () => collectSecrets({ ...this.db.getCampaignSecrets(campaignId), npcs: this.db.listNPCs(campaignId) });
    const secretsBefore = realAI ? secretsNow() : [];
    /** Quando há segredos, quem os conhece dirige e quem escreve a cena não os recebe. */
    let direct = camp?.phase === 'active' && secretsBefore.length > 0;
    const compiled = buildStructuredGMContextWithTelemetry(this.db, campaignId, this.wiki, {
      audience,
      direct,
      meant: this.meaning && !this.db.getCombat(campaignId)?.active ? await this.meaning.nearest(campaignId, roundActions.map((e) => e.content)) : undefined,
    });
    const messages: AIMessage[] = compiled.messages;
    const narratorMessages: AIMessage[] = compiled.narrator;
    const retrieval = compiled.retrieval;

    const trace: TurnTrace = {
      turnId: crypto.randomUUID(),
      campaignId,
      startedAt: new Date(turnStarted).toISOString(),
      ms: 0,
      audience: audience.mode,
      provider: `${providerName} · ${model}`,
      contextVersion: CONTEXT_VERSION,
      isolated: direct,
      actions: roundActions.map((e) => `${e.actorName || 'Jogador'}: ${e.content}`),
      intents: [],
      directives: [],
      tools: [],
      steps: [],
      reveals: [],
      outcome: 'published',
      violations: [],
    };
    this.latestTurn.set(campaignId, trace.turnId);
    /** Já começou outra jogada: o que aparece na tela agora é assunto dela. */
    const isLatest = () => this.latestTurn.get(campaignId) === trace.turnId;
    const closeTrace = (outcome: TurnOutcome, eventId?: string) => {
      trace.outcome = outcome;
      trace.ms = Date.now() - turnStarted;
      trace.tools = toolExecutions.map((t) => ({ name: t.toolName, args: t.args, committed: t.committed, output: t.output }));
      if (eventId) trace.eventId = eventId;
      if (realAI) {
        const s = (ms = 0) => `${(ms / 1000).toFixed(1)}s`;
        console.log(`[Mestre] ${s(trace.ms)} no total · ${trace.firstTextMs ? `primeira frase na tela em ${s(trace.firstTextMs)} · ` : ''}${trace.steps.filter((t) => t.model).map((t) => `${t.stage} ${s(t.ms)} a partir de ${s(t.at)}${t.outputTokens ? ` (${t.outputTokens} tokens)` : ''}`).join(' · ')}`);
      }
      try {
        this.db.saveTurnTrace(campaignId, trace);
      } catch {
        // O registro nunca derruba a cena.
      }
    };
    /** Pede ao modelo e, se o provedor está sem vaga, espera por uma. O que arruma a mesa depois da cena cede a vez a quem está escrevendo uma. */
    const ask = async (stage: TurnTraceStep['stage'], req: Parameters<AIProvider['generate']>[0], timeoutMs: number, attempts = 2): Promise<AIGenerateResult> => {
      if (providerName !== 'nvidia') return askOnce(stage, req, timeoutMs, attempts);
      if (stage === 'conferencia' || stage === 'bastidores' || stage === 'lembranca') for (let i = 0; i < 40 && this.scenesWaiting > 0; i++) await new Promise((r) => setTimeout(r, 500).unref());
      // A leitura da oferta já tem as suas próprias tentativas.
      const waits = req.toolChoice === OFFER_TOOL.name ? [] : ROOM_MS[stage] ?? [];
      for (let i = 0; ; i++) {
        try {
          return await askOnce(stage, req, timeoutMs, attempts);
        } catch (err) {
          // Com outra cena já publicada, os bastidores dela leem esta também.
          if (i >= waits.length || !/\(429\)/.test(err instanceof Error ? err.message : String(err)) || (stage === 'bastidores' && !isLatest())) throw err;
        }
        const scene = stage !== 'arbitro' && stage !== 'lembranca' && stage !== 'bastidores';
        if (scene) this.scenesWaiting += 1;
        await new Promise((r) => setTimeout(r, waits[i]));
        if (scene) this.scenesWaiting -= 1;
      }
    };
    /** Um pedido só, medido e registrado. Toda ida à IA deste turno passa por aqui. */
    const askOnce = async (stage: TurnTraceStep['stage'], req: Parameters<AIProvider['generate']>[0], timeoutMs: number, attempts = 2) => {
      const started = Date.now();
      const role = stage === 'conferencia' || stage === 'arbitro' || stage === 'lembranca' ? ('fast' as const) : ('master' as const);
      const usage = { campaignId, provider: providerName, model: req.model, role };
      let winner: 'primeiro' | 'segundo' | undefined;
      try {
        const res = await this.generateWithTimeout(provider, req, timeoutMs, providerName === 'nvidia' ? HEDGE_MS[stage] : undefined, attempts, (w) => (winner ??= w), () => this.hasRoom());
        const ms = Date.now() - started;
        this.db.logAIUsage({ ...usage, inputTokens: res.inputTokens, outputTokens: res.outputTokens, latencyMs: ms });
        trace.steps.push({ stage, at: started - turnStarted, ms, model: req.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens, ...(winner ? { notes: [`Demorou, e um segundo pedido saiu. Respondeu o ${winner}.`] } : {}), ...(res.text.trim() ? { text: res.text.trim().slice(0, 4000) } : (role === 'fast' || stage === 'bastidores' || stage === 'direcao') && res.toolCalls.length ? { text: JSON.stringify(res.toolCalls.map((t) => t.arguments)).slice(0, 4000) } : {}) });
        return res;
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        this.db.logAIUsage({ ...usage, inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - started, error: stage === 'conferencia' ? `Conferência da ficha: ${error}` : error });
        trace.steps.push({ stage, at: started - turnStarted, ms: Date.now() - started, model: req.model, error });
        throw err;
      }
    };

    const storyMode = camp?.playMode === 'story';
    // Leitura por palavras: só vale de reserva, quando a IA que confere a cena não responde.
    const directives = analyzeTurnDirectives({
      recentActions: roundActions,
      characters: this.db.listCharacters(campaignId),
      currentScene: camp?.currentScene || '',
    }).filter((d) => !storyMode || !/`request_roll`|`resolve_attack`|ECONOMIA DE AÇÕES/.test(d));
    // Quem agiu e foi ignorado na cena anterior é atendido primeiro.
    const owed = this.unanswered(campaignId, audience);
    if (owed.length > 0) {
      const content = `[FICOU SEM RESPOSTA NA CENA ANTERIOR · resolva primeiro]:\n${owed.map((o) => `- ${o}`).join('\n')}`;
      messages.push({ role: 'user', content });
      narratorMessages.push({ role: 'user', content });
    }
    if (roundActions.length > 1) {
      messages.push({
        role: 'user',
        content: `[AÇÕES DESTA RODADA · responda a TODAS, citando cada personagem pelo nome]:\n${roundActions
          .map((e) => `- ${e.actorName || 'Jogador'}: ${e.content}`)
          .join('\n')}`,
      });
    }
    // Como na mesa: quem ficou calado não vira marionete, e a primeira cena apresenta o grupo.
    const characters = this.db.listCharacters(campaignId);
    const silent = characters.filter((c) => !roundActions.some((e) => e.actorName === c.name)).map((c) => c.name);
    if (audience.mode === 'public' && roundActions.length > 0 && silent.length > 0 && !this.db.getCombat(campaignId)?.active) {
      const content = `[SEM AÇÃO DECLARADA]: ${silent.join(', ')}. Não invente o que fazem, dizem ou decidem. O mundo pode envolvê-los, e a palavra volta para eles.`;
      messages.push({ role: 'user', content });
      narratorMessages.push({ role: 'user', content });
    }
    if (audience.mode === 'public' && roundActions.length > 0 && compiled.messages.filter((m) => m.role === 'assistant').length <= 1) {
      messages.push({ role: 'user', content: FIRST_SCENE });
    }
    // Quem chama por um morto precisa encontrar a ausência dele, não o NPC de sempre.
    const called = normalizeText(roundActions.map((e) => e.content).join(' ')).split(' ');
    const dead = this.db.listNPCs(campaignId).filter((n) => n.status === 'dead' && normalizeText(n.name).split(' ').some((w) => w.length > 2 && called.includes(w))).map((n) => n.name);
    if (dead.length > 0) {
      const content = `[JÁ MORREU]: ${dead.join(', ')}. Não fala, não age e não está no lugar de costume. Mostre quem ou o que ficou no lugar e como as pessoas reagem à pergunta.`;
      messages.push({ role: 'user', content });
      narratorMessages.push({ role: 'user', content });
    }
    if (compiled.record.length > 0) messages.push({ role: 'user', content: compiled.record.join('\n') });
    if (promptHint) {
      messages.push({ role: 'user', content: promptHint });
    }

    const toolsExecuted: string[] = [];
    const toolExecutions: ToolExecutionRecord[] = [];
    const toolOutputs: string[] = [];
    const failedTools: Array<{ tool: string; output: string }> = [];
    let updatedSuggestionsInTurn = false;
    let finalNarration = '';
    let draftNarration = '';
    let recordedActualInputTokens = false;
    let brief: SceneBrief | undefined;
    const known = [...compiled.known, ...released];

    // Turno secreto não pode alterar o que todos veem: cena, diário, mapa e fase
    /** Plano, mapa, NPCs e sugestões saem da frente da cena: são arrumados depois que ela já está na tela. */
    const tidyLater = camp?.phase === 'active' && realAI;
    const turnTools = GM_TOOLS.filter(
      (t) =>
        !(tidyLater && BACKSTAGE_TOOLS.has(t.name)) &&
        !(audience.mode === 'private' && PUBLIC_ONLY_TOOLS.has(t.name)) &&
        !(storyMode && DICE_TOOLS.has(t.name))
    );

    const heroName = (name: string) => this.world.findCharacter(campaignId, name)?.name ?? name;
    const heroOf = (name: unknown) => this.world.findCharacter(campaignId, String(name || ''))?.id;
    const effectsOf = (args: Record<string, unknown> | undefined) => (Array.isArray(args?.effects) ? (args.effects as Array<Record<string, unknown>>) : []);
    /** Quem receberia um item com este pedido, seja qual for a ferramenta. */
    const receivesItem = (args?: Record<string, unknown>): string | undefined =>
      heroOf(args?.addItem ? args.characterName : effectsOf(args).find((e) => e?.what === 'item' && e.change === 'gain')?.who);
    const sameHero = (args: Record<string, unknown> | undefined, id: string) => [args?.characterName, args?.buyerName, ...effectsOf(args).map((e) => e?.who)].some((n) => n && heroOf(n) === id);

    const entryKey = (e: Record<string, unknown>) => [heroOf(e.who) ?? e.who, e.what, e.change, Number(e.amount ?? 1), normalizeText(String(e.name ?? ''))].join('|');

    const ledgerEnabled = camp?.phase === 'active' && realAI;
    // Trecho contado pelo jogador é fato, não tentativa: o árbitro não tem o que julgar.
    const written = storyMode ? roundActions.filter((e) => isTold(e.content)) : [];
    if (written.length > 0) messages.push({ role: 'user', content: toldLines(written) });
    const tries = storyMode && audience.mode === 'public' ? storyTries(roundActions.filter((e) => !written.includes(e) && heroOf(e.actorName)).map((e) => heroName(e.actorName!)), this.db.listStoryEvents(campaignId, 200)) : [];
    let outcomes: StoryOutcome[] = [];
    const toldAsked = written.length > 0 && audience.mode === 'public'
      ? toldChecks(written, (e) => this.db.listCharacters(campaignId).filter((c) => c.id !== heroOf(e.actorName) && !isCompanion(c.playerId)).map((c) => c.name))
      : [];
    const folk = [...this.db.listCharacters(campaignId), ...this.db.listNPCs(campaignId)].map((p) => p.name).join(' ');
    const scenesBefore = storyMode ? this.db.listStoryEvents(campaignId, 200).filter((e) => e.type === 'narration' && e.visibility === 'public') : [];
    const openPrices = storyMode && audience.mode === 'public'
      ? owedPrices(factsFor(this.db.getWorldFacts(campaignId)), roundActions.filter((e) => heroOf(e.actorName)).map((e) => heroName(e.actorName!)), roundActions.map((e) => e.content).join(' '), this.db.getCampaignSecrets(campaignId).narrativePlan.path?.threads ?? {}, folk, scenesBefore.slice(-PRICE_RESTS).flatMap((e) => (Array.isArray(e.metadata?.weighed) ? e.metadata.weighed.map(String) : [])))
      : [];
    let owedShown: PriceShown[] = [];
    const declared = roundActions.filter((e) => !written.includes(e)).map((e) => ({ actor: e.actorName || '', text: e.content }));
    // Julga as ações enquanto o Mestre dirige: não acrescenta espera.
    let seekers: string[] | undefined;
    let certain: string[] = [];
    /** Objetos que só existem na lembrança de cada um. */
    const unreal = new Map<string, string>();
    /** O que cada um disse que já tinha, e o que as falas desta rodada deixam para ser lembrado. */
    let recalled: Memories = { had: new Map(), recalls: new Set(), making: new Set(), asks: new Set(), notes: [] };
    /** O que a cena deve a quem perguntou sobre o passado. */
    let owedAnswers: Array<{ who: string; line: string; adds: string[] }> = [];
    /** Quem, nesta rodada, disse que paga. */
    const spenders = new Set<string>();
    /** Inimigos que ainda lutam. */
    const foesUp = () => (this.db.getCombat(campaignId)?.active ? this.db.getTacticalMap(campaignId)?.tokens ?? [] : []).filter((x) => !x.characterId && x.hpCurrent > 0);
    const foesBefore = this.db.getCombat(campaignId)?.doubtful ? [] : foesUp().map((f) => f.name);
    const fightBefore = this.db.getCombat(campaignId)?.id;
    /** Quem já lutava antes desta cena, ou age nela por decisão do Mestre: uma leitura isolada não o transforma em objeto. */
    const creatures = () => [...foesBefore, ...(foeInScript ? [foeInScript] : [])];
    /** O árbitro leu este alvo como um objeto: arrombar não é lutar. */
    const isThing = (name: unknown, rulings: Ruling[] | undefined) => {
      const words = [...contentStems(String(name ?? ''))];
      return words.length > 0 && !creatures().some((c) => normalizeText(c) === normalizeText(String(name))) && !this.db.listNPCs(campaignId).some((n) => normalizeText(n.name) === normalizeText(String(name))) && Boolean(rulings?.some((r) => r.thing && !r.attacks && words.every((w) => contentStems(`${r.opposed} ${/obstáculo/.test(r.opposed ?? '') ? roundActions.filter((e) => heroOf(e.actorName) === heroOf(r.character)).map((e) => e.content).join(' ') : ''}`).has(w))));
    };
    /** A luta que corria era contra um objeto, e foi desfeita. */
    let mistaken = false;
    if (roundActions.length > 0) this.world.clearStrikers(campaignId);
    /** O que o Mestre disse que cada um enfrenta: true quando é uma coisa. */
    const against = new Map<string | undefined, boolean>();
    let foeInScript: string | undefined;
    let spoke = () => {};
    const masterSpoke = new Promise<void>((r) => (spoke = r));
    /** Lê e tira dos pedidos o campo que só serve para isto. */
    const readAgainst = (calls: AIToolCall[]) => {
      const fits = calls.filter((c) => c.arguments && ['request_roll', 'resolve_attack', 'start_combat'].includes(c.name));
      const attackers = roundActions.map((e) => heroOf(e.actorName)).filter(Boolean);
      // O pedido de cada um vale mais que o da luta inteira, e o do próprio golpe mais que o de outro teste.
      const weight = (c: AIToolCall) => ['start_combat', 'request_roll', 'resolve_attack'].indexOf(c.name);
      for (const c of fits.sort((a, b) => weight(a) - weight(b))) {
        const { against: said, ...rest } = c.arguments!;
        c.arguments = rest;
        if (said !== 'objeto_ou_construcao' && said !== 'ser_vivo_ou_criatura') continue;
        // Um teste pode ser de outra coisa que a pessoa faz, como passar sem ser vista: alguém vivo ali não é quem ela golpeia.
        if (c.name === 'request_roll' && said === 'ser_vivo_ou_criatura') continue;
        for (const id of c.name === 'start_combat' ? attackers : [heroOf(rest.targetCharacterName ?? rest.attackerName)]) if (id) against.set(id, said === 'objeto_ou_construcao');
      }
    };
    const judging: Promise<Ruling[] | undefined> =
      ledgerEnabled && declared.length > 0
        ? ask('arbitro', {
            model: cfg.fastModel || model,
            messages: buildArbiterMessages(declared, this.db.listCharacters(campaignId), camp?.currentScene || '', this.db.listNPCs(campaignId), foesUp().map((f) => f.name)),
            tools: [ARBITER_TOOL],
            toolChoice: ARBITER_TOOL.name,
            temperature: 0,
          }, 20000)
            .then(async (answer) => {
              const unsure = untypedBlows(answer, declared);
              if (unsure.length === 0) return withCreatures(answer, declared, creatures());
              // O Mestre, que está decidindo a cena, costuma dizer contra o que é. Só sem isso vale outro pedido.
              await Promise.race([masterSpoke, new Promise<void>((r) => setTimeout(r, 12000).unref())]);
              const types = new Map(unsure.flatMap((a): Array<[string, boolean]> => (against.has(heroOf(a.actor)) ? [[a.actor, against.get(heroOf(a.actor))!]] : [])));
              const open = unsure.filter((a) => !types.has(a.actor));
              if (open.length > 0) {
                const typed = parseTargets(await askOnce('arbitro', { model: cfg.fastModel || model, messages: buildTargetMessages(open), tools: [TARGET_TOOL], toolChoice: TARGET_TOOL.name, temperature: 0 }, 4000, 1).catch(() => undefined), open);
                // Ninguém soube dizer, e o roteiro não mostra inimigo: um teste se resolve em uma rolagem, e uma luta contra uma porta prende a mesa.
                for (const a of open) types.set(a.actor, typed.get(a.actor) ?? (foesUp().length === 0 && !foeInScript));
              }
              return withCreatures(withTargets(answer, types), declared, creatures());
            })
            .then((res) => {
              const rulings = parseRulings(res, declared, this.db.listCharacters(campaignId));
              for (const r of rulings ?? []) if (r.goldSpent > 0) spenders.add(heroName(r.character));
              if (!storyMode) for (const r of rulings ?? []) if (r.attacks) this.world.markStriker(campaignId, r.character);
              // Uma luta aberta contra um objeto, enquanto o árbitro não respondia, prenderia a mesa em turnos com uma porta.
              const foes = foesUp();
              if (foes.length > 0 && foes.every((f) => isThing(f.name, rulings))) {
                this.world.dropFight(campaignId);
                mistaken = true;
              }
              if (rulings) certain = parseCertain(res, declared, this.db.listCharacters(campaignId), this.db.listNPCs(campaignId));
              if (rulings) seekers = parseSeekers(res, this.db.listCharacters(campaignId));
              return rulings;
            })
            .catch(() => undefined)
        : Promise.resolve(undefined);
    // No meio da luta ninguém faz confissões: a cena não gasta um pedido com isso.
    const memoryRequest = { model: cfg.fastModel || model, messages: buildMemoryMessages(declared, camp?.currentScene || ''), tools: [MEMORY_TOOL], toolChoice: MEMORY_TOOL.name, temperature: 0 };
    /** Sem vaga antes da cena, a leitura fica para depois dela: o que o jogador contou ainda vira fato. */
    let unread = false;
    /** A leitura das lembranças já chegou. */
    let heardPast = false;
    const recalling: Promise<void> =
      ledgerEnabled && declared.length > 0 && !this.db.getCombat(campaignId)?.active
        ? askOnce('lembranca', { ...memoryRequest, maxKeys: 2 }, 15000, 1)
            .then((res) => void ([recalled, heardPast] = [parseMemories(res, declared, this.db.listCharacters(campaignId)), true]))
            .catch(() => void (unread = true))
        : Promise.resolve();
    const recall = (ms: number) => Promise.race([recalling, new Promise<void>((r) => setTimeout(r, ms).unref())]);

    /** A conversa antes das ferramentas: é dela que os bastidores partem. */
    const opening = [...messages];
    const dangerSeen = this.db.getCampaignSecrets(campaignId).narrativePlan.approachingDanger;

    const directed = direct;
    /** Onde cada um está quando a cena começa, e de quem os jogadores falaram: quem ficou longe ainda pode responder de lá. */
    const where = readWhereabouts(this.db, campaignId);
    const spokenNow = contentStems(roundActions.map((e) => e.content).join(' '));
    const heroWords = contentStems(this.db.listCharacters(campaignId).map((c) => c.name).join(' '));
    const called_ = Object.keys(where.away).filter((n) => [...contentStems(n)].some((w) => spokenNow.has(w) && !heroWords.has(w)));
    const ruleNames = turnTools.map((t) => t.name);
    const decided = decidedSinceLastScene(this.db, campaignId, factOwnerOf(audience));
    // Em luta, a distância é do mapa tático.
    const trips = audience.mode === 'public' && !this.db.getCombat(campaignId)?.active
      ? tripsIn(where, placesKnown(where, this.db.getWorldMap(campaignId)), [...new Set(roundActions.map((e) => e.actorName ?? ''))].filter((n) => heroOf(n)).map((who) => ({ who, text: roundActions.filter((e) => e.actorName === who).map((e) => e.content).join(' ') })), decided.tries.filter((t) => heroOf(t.actor)).map((t) => ({ who: heroName(t.actor), text: t.text })))
      : [];
    const sceneTool = briefTool(ruleNames, audience.mode === 'public' ? placesKnown(where, this.db.getWorldMap(campaignId)) : [where.place].filter(Boolean), { ...toldFields(toldAsked), ...(compiled.record.length > 0 ? ANSWER_FIELD : {}), ...owedFields(openPrices), ...tryFields(tries) }, tripFields(trips, where.place, this.db.listNPCs(campaignId).filter((n) => n.status !== 'dead').map((n) => n.name).slice(0, 12)));
    /** O próximo lugar da história só aparece para quem ainda segue a história dele. */
    const aheadFits = () => {
      const next = nodeAhead(this.db.getWorldMap(campaignId));
      return !next || plotInView(this.db.getCampaignSecrets(campaignId).narrativePlan)(`${next.name} ${next.description ?? ''}`);
    };
    if (directed) messages.push({ role: 'user', content: [...(decided.lines.length ? [`[JÁ DECIDIDO · a cena parte daqui, e a_rules registra o que isto muda na ficha]:\n${decided.lines.map((l) => `- ${l}`).join('\n')}`] : []), ...(audience.mode === 'public' ? [whereLines(where, this.db.getWorldMap(campaignId), called_, aheadFits())] : []), storyMode ? DIRECT_STORY : DIRECT_NOW].join('\n\n') });
    /** O que saiu do bolso ou da mochila na cena anterior, para reconhecer a mesma cobrança voltando. */
    let paidBefore: string[] = [];
    let gainedBefore: Array<Record<string, unknown>> = [];
    /** Quem se feriu há pouco: a mesma dor citada de novo não é outra ferida. */
    let soreBefore: unknown[] = [];
    const readBefore = () => {
      const changed = directed ? lossesInLastScene(this.db, campaignId, factOwnerOf(audience)).flatMap((t) => effectsOf(t.args)) : [];
      paidBefore = changed.filter(isLoss).map(entryKey);
      gainedBefore = changed.filter(isGain);
      soreBefore = changed.filter(isHarm).map((e) => heroOf(e.who));
    };
    readBefore();
    const sameThing = (x: unknown, y: unknown) => findByName([{ name: String(x ?? '') }], String(y ?? '')).status === 'found' || findByName([{ name: String(y ?? '') }], String(x ?? '')).status === 'found';
    /** Falar de algo que já tinha não faz aparecer outro, e o que foi comprado há pouco não se compra de novo sem um novo pagamento. */
    const claimed = (who: unknown, thing: unknown) => {
      const words = contentStems(String(thing ?? ''));
      return [...contentStems(recalled.had.get(heroName(String(who ?? ''))) ?? '')].some((w) => words.has(w));
    };
    /** Um colega falou do próprio objeto sem o entregar: perguntar quem está com a poção não dá outra a ninguém. */
    const matesOwn = (rulings: Ruling[] | undefined, who: unknown, thing: unknown) =>
      Boolean(rulings) &&
      // A entrega que o árbitro leu já leva o objeto de um para o outro.
      (rulings!.some((r) => r.itemLost && heroOf(r.itemTo) !== undefined && heroOf(r.itemTo) === heroOf(who) && sameThing(r.itemLost, thing)) ||
        (characters.some((c) => c.id !== heroOf(who) && claimed(c.name, thing) && !rulings!.some((r) => heroOf(r.character) === c.id && r.itemLost)) &&
          characters.some((c) => inPack(c.name, thing))));
    /** O Mestre disse que a fala trata de algo sem registro, e a história também nunca o mostrou: dizer que tem não faz aparecer. Achar agora, procurando, faz. */
    const madeUp = (script: SceneBrief | undefined, who: unknown, thing: unknown) => {
      const hero = heroName(String(who ?? ''));
      const roots = contentStems(String(thing ?? ''));
      const shares = (s: string | undefined) => [...contentStems(s ?? '')].some((w) => roots.has(w));
      if (shares(unreal.get(hero))) return true;
      if ((seekers?.includes(hero) && !recalled.recalls.has(hero)) || recalled.making.has(hero)) return false;
      return Boolean(script?.answers?.some((a) => a.basis === 'nao_esta_registrado' && heroOf(a.who) === heroOf(who) && shares(a.about))) && !inPack(who, thing) && !everOwned(who, thing) && neverSeen(this.db, campaignId, String(thing), true);
    };
    const boughtBefore = (who: unknown, thing: unknown) => !spenders.has(heroName(String(who ?? ''))) && gainedBefore.some((g) => heroOf(g.who) === heroOf(who) && sameThing(g.name, thing));

    /** Este objeto já foi desta pessoa em algum momento da história. */
    const everOwned = (who: unknown, thing: unknown) => registeredEver(this.db, campaignId, factOwnerOf(audience)).flatMap((t) => effectsOf(t.args)).some((e) => (isGain(e) || isLoss(e)) && e.what === 'item' && heroOf(e.who) === heroOf(who) && sameThing(e.name, thing));
    const inPack = (who: unknown, thing: unknown) => (this.db.listCharacters(campaignId).find((c) => c.id === heroOf(who))?.inventory ?? []).find((i) => sameThing(i.name, thing));
    /** Foi comprado há muitas cenas, e ninguém disse que paga outro. Poção se compra de novo; a mesma corda, não. */
    const ownedBefore = (who: unknown, thing: unknown) => !spenders.has(heroName(String(who ?? ''))) && inPack(who, thing)?.type !== 'consumable' && everOwned(who, thing);

    /** Quem já foi ferido pelo dado ou pelo combate desde a última cena: o Mestre só conta, não fere de novo. */
    const hurtBefore = new Set(registeredSinceLastScene(this.db, campaignId, factOwnerOf(audience)).flatMap((t) => [...effectsOf(t.args).filter(isHarm).map((e) => heroOf(e.who)), t.toolName === 'resolve_attack' ? heroOf(t.args.targetName) : undefined]).filter(Boolean));
    /** Golpes já resolvidos desde a última cena. */
    const struck = registeredSinceLastScene(this.db, campaignId, factOwnerOf(audience)).filter((t) => t.toolName === 'resolve_attack');
    const fightAtStart = Boolean(this.db.getCombat(campaignId)?.active) || decided.fightOver || struck.length > 0;
    /** Houve luta nesta cena, mesmo que ela já tenha acabado: só o combate tira vida, e o texto pode contar o fim. */
    const fought = () => (fightAtStart && !mistaken) || Boolean(this.db.getCombat(campaignId)?.active) || toolExecutions.some((t) => t.toolName === 'resolve_attack' && t.committed);
    /** O Mestre decidiu que a oferta desta cena não foi aceita. */
    let noDeal = false;
    let deal = '';
    /** Pagamentos que esperam a resposta de quem recebeu a oferta. */
    const held: Array<{ hero: string; args: Record<string, unknown>; sure?: boolean }> = [];
    const offers = (r: Ruling | undefined) => Boolean(r && (r.goldSpent > 0 || r.offersItem));
    /** O jogador ofereceu, o Mestre não disse se foi aceito, e há como pagar. Sem saldo, a recusa já é certa. */
    const waitsReply = (r: Ruling | undefined) => directed && offers(r) && (this.world.findCharacter(campaignId, r!.character)?.gold ?? 0) >= r!.goldSpent;
    /** Quem age nesta cena: falou, rolou, golpeou ou é conduzido pela IA. */
    const acting = new Set([...roundActions.map((e) => e.actorName), ...decided.tries.map((t) => t.actor), ...struck.map((t) => String(t.args.attackerName)), ...autoPlayed(this.db, campaignId).map((c) => c.name)].map((n) => heroOf(n)).filter(Boolean));
    const idle = (who: unknown) => audience.mode === 'public' && roundActions.length > 0 && heroOf(who) !== undefined && !acting.has(heroOf(who));
    const openDice = () => this.db.listPendingDiceRequests(campaignId).filter((d) => !d.resolved);
    /** O que dá certo sem dado, para a cena contar como feito. */
    const sure: string[] = [];
    /** "O segundo guarda" é o segundo da fila, contando os que já caíram. */
    const nthFoe = (said: string): string | undefined => {
      const words = normalizeText(said).replace(/([a-z])(\d)/g, '$1 $2').split(' ');
      const row = (this.db.getCombat(campaignId)?.active ? this.db.getTacticalMap(campaignId)?.tokens ?? [] : []).filter((x) => !x.characterId);
      for (let i = 0; i + 1 < words.length; i++) {
        // "Segundo guarda" e "guarda 2" são o mesmo.
        const numbered = Number(words[i + 1]) > 0;
        const nth = numbered ? Number(words[i + 1]) - 1 : ORDINALS.indexOf(words[i].replace(/[oa]$/, ''));
        const kind = contentStems(words[numbered ? i : i + 1]);
        const foe = nth < 0 ? undefined : row.filter((f) => [...kind].some((w) => contentStems(f.name).has(w)))[nth];
        if (foe && foe.hpCurrent > 0) return foe.name;
      }
      return undefined;
    };
    /** Quem o ataque procura, entre os inimigos de pé: pelo nome, pelo número, ou o mais próximo de quem ataca. */
    const aim = (target: unknown, attacker?: unknown): unknown => {
      const aimed = String(target ?? '');
      const up = foesUp();
      if (up.length === 0 || heroOf(aimed) || findByName(up, aimed).status === 'found') return target;
      // Outra pessoa da história, pelo nome certo, não é o inimigo. "Guarda mais hostil" é.
      // Nem quem o jogador não citou: "a ameaça mais próxima" é quem está na luta.
      const spoken = contentStems(roundActions.filter((e) => heroOf(e.actorName) === heroOf(attacker)).map((e) => e.content).join(' '));
      const uncited = heroOf(attacker) !== undefined && spoken.size > 0 && ![...contentStems(aimed)].some((w) => spoken.has(w));
      const other = !uncited && this.db.listNPCs(campaignId).some((n) => normalizeText(n.name) === normalizeText(aimed)) && ![...contentStems(aimed)].some((w) => up.some((f) => contentStems(f.name).has(w)));
      if (other) return target;
      const tokens = this.db.getTacticalMap(campaignId)?.tokens ?? [];
      const alike = (list: typeof up) => list.filter((f) => [...contentStems(aimed)].some((w) => contentStems(f.name).has(w)));
      const counted = nthFoe(aimed);
      if (counted) return counted;
      const me = tokens.find((x) => x.characterId && x.characterId === heroOf(attacker));
      const far = (f: (typeof up)[number]) => (me ? Math.max(Math.abs(f.x - me.x), Math.abs(f.y - me.y)) : 0);
      return [...(alike(up).length ? alike(up) : up)].sort((a, b) => far(a) - far(b))[0].name;
    };
    const speechOf = (who: unknown) => roundActions.filter((e) => heroOf(e.actorName) !== undefined && heroOf(e.actorName) === heroOf(who)).map((e) => e.content).join(' ');
    /** Sem o árbitro, a leitura por palavras ainda reconhece um ataque. */
    const hostile = (who: string) => directives.some((d) => d.startsWith('[COMBATE HOSTIL') && d.includes(`(${who})`));
    /** O jogador falou dessa pessoa ou criatura. */
    const cited = (who: unknown, name: unknown) => [...contentStems(String(name ?? ''))].some((w) => contentStems(speechOf(who)).has(w));
    /** Quem escolhe a magia é o jogador. Se ele citou uma, as outras ficam guardadas; e a da cena anterior não é gasta de novo sem ele falar dela. Cura sem nome continua valendo. */
    const notCast = (who: unknown, ability: unknown): boolean => {
      const sheet = this.db.listCharacters(campaignId).find((c) => c.id === heroOf(who))?.abilities ?? [];
      const own = findByName(sheet, String(ability ?? ''));
      if (own.status !== 'found') return false;
      // Quem não disse nada nesta cena não conjurou nada, seja a vez de um inimigo ou a de um colega.
      if (!speechOf(who)) return !autoPlayed(this.db, campaignId).some((c) => c.id === heroOf(who));
      // "Mísseis Mágicos" e "Escudo Mágico" dividem uma palavra: foi chamada a que a fala diz por mais inteiro.
      const said = contentStems(speechOf(who));
      const share = (n: string) => [...contentStems(n)].filter((w) => said.has(w)).length / Math.max(1, contentStems(n).size);
      const best = Math.max(...sheet.map((a) => share(a.name)));
      if (best > 0) return share(own.entry.name) < best;
      const before = this.db.listTurnTraces(campaignId, 3).flatMap((t) => t.tools).some((t) => t.committed && t.name === 'use_ability' && heroOf(t.args.characterName) === heroOf(who) && normalizeText(String(t.args.abilityName ?? '')) === normalizeText(own.entry.name));
      if (abilityEffect(own.entry)?.kind === 'heal') return false;
      // Sem o nome, a fala ainda pode pedir o que a magia faz. Se não fala nem disso, foi o Mestre quem escolheu.
      return before || ![...contentStems(own.entry.description ?? '')].some((w) => said.has(w));
    };
    /** As magias da ficha que a fala chama pelo nome inteiro. */
    const calledByName = (who: unknown) => {
      const said = contentStems(speechOf(who));
      return (this.db.listCharacters(campaignId).find((c) => c.id === heroOf(who))?.abilities ?? []).filter((a) => contentStems(a.name).size > 0 && [...contentStems(a.name)].every((x) => said.has(x)));
    };
    /** A magia de que o jogador falou, mesmo por um pedaço do nome. Só vale com outro sinal de que ela foi usada. */
    const hintedAbility = (who: unknown) => {
      const said = contentStems(speechOf(who));
      const ranked = (this.db.listCharacters(campaignId).find((c) => c.id === heroOf(who))?.abilities ?? []).map((a) => ({ a, share: [...contentStems(a.name)].filter((x) => said.has(x)).length / Math.max(1, contentStems(a.name).size) })).filter((x) => x.share > 0).sort((x, y) => y.share - x.share);
      return ranked.length > 0 && ranked[0].share > (ranked[1]?.share ?? 0) ? ranked[0].a : undefined;
    };
    /** Heróis de quem o Mestre quis cobrar a energia de uma magia. O pedido dele só diz que ela foi usada: o preço é o da ficha. */
    const charging = new Set<string>();
    /** O gasto de energia que é de uma magia, e não de um esforço à parte ou de algo que outro fez a ele. */
    const spellCost = (who: unknown, cause: string, by?: unknown): boolean => {
      const id = heroOf(who);
      if (!id || (by && heroOf(by) !== id && !/^(?:o )?ambiente$/i.test(String(by).trim()))) return false;
      if (hintedAbility(who) || calledByName(who).length > 0) {
        charging.add(id);
        return true;
      }
      // Sem o jogador agir, nada novo foi gasto: a magia da cena anterior já foi cobrada quando ele a usou.
      return !speechOf(who) || Boolean(this.db.listCharacters(campaignId).find((c) => c.id === id)?.abilities.some((a) => normalizeText(cause).includes(normalizeText(a.name))));
    };
    /** Uma fala lança a magia uma vez: a que já saiu, ou que um dado pedido ainda vai lançar, está paga. Vale mesmo que a luta tenha acabado ou que o dado tenha errado. */
    const alreadyCast = (who: string, ability: { name: string }) => {
      const id = heroOf(who);
      const mine = (name: unknown) => findByName([ability], String(name ?? '')).status === 'found';
      const events = this.db.listStoryEvents(campaignId, 200);
      const spoke = events.findIndex((e) => e.id === roundActions.filter((a) => heroOf(a.actorName) === id).at(-1)?.id);
      return (spoke >= 0 && events.slice(spoke + 1).some((e) => heroOf(e.actorName) === id && e.metadata?.ability && mine(e.metadata.ability))) || openDice().some((d) => heroOf(d.targetCharacterName) === id && d.attack?.abilityName && mine(d.attack.abilityName));
    };
    /** O único lugar que cobra e aplica uma magia usada fora de um golpe, dentro ou fora de uma luta: uma vez só, pelo preço da ficha. A de ferir, na luta, é do golpe. */
    const castCalled = async (read: Ruling[] | undefined, done: ToolExecutionRecord[]): Promise<ToolExecutionRecord[]> => {
      const out: ToolExecutionRecord[] = [];
      for (const name of new Set(roundActions.map((e) => e.actorName ?? ''))) {
        const id = heroOf(name);
        if (!id) continue;
        const struckNow = fought() || done.some((t) => t.toolName === 'resolve_attack' && heroOf(t.args.attackerName) === id);
        const acted = read ? read.some((r) => heroOf(r.character) === id) : !/\?\s*$/.test(speechOf(name)) && (charging.has(id) || hostile(name) || openDice().some((d) => heroOf(d.targetCharacterName) === id));
        if (!acted) continue;
        const full = calledByName(name);
        const hinted = charging.has(id) ? hintedAbility(name) : undefined;
        for (const ability of full.length > 0 ? full : hinted ? [hinted] : []) {
          if ((ability.damageDice && struckNow) || alreadyCast(name, ability)) continue;
          if (done.some((t) => t.toolName === 'use_ability' && heroOf(t.args.characterName) === id && findByName([ability], String(t.args.abilityName ?? '')).status === 'found')) continue;
          const args = { characterName: heroName(name), abilityName: ability.name };
          const res = await executeGMTool(this.db, this.world, campaignId, 'use_ability', args);
          out.push({ toolName: 'use_ability', args, authorized: !res.failed, executed: true, committed: !res.failed, output: res.output });
        }
      }
      return out;
    };
    const knownNpc = (name: unknown) => this.db.listNPCs(campaignId).some((n) => normalizeText(n.name) === normalizeText(String(name ?? '')));
    /** A criatura que o próprio Mestre pôs agindo nesta cena: quem não é herói, conhecido nem o cenário. Sem alvo dito, quem só conversa não é a ameaça. */
    const sceneFoe = (script: SceneBrief | undefined, like?: unknown): string | undefined => {
      const wanted = contentStems(String(like ?? ''));
      const acting = [...(script?.causes ?? []), ...(script?.npcs ?? []).map((n) => n.name)].filter((n) => n && !heroOf(n) && !knownNpc(n) && !/^(?:o )?(?:mundo|ambiente|grupo|dado)$/i.test(n.trim()));
      const talking = contentStems((script?.npcs ?? []).filter((n) => n.says).map((n) => n.name).join(' '));
      return acting.find((n) => (wanted.size > 0 ? [...contentStems(n)].some((w) => wanted.has(w)) : ![...contentStems(n)].some((w) => talking.has(w))));
    };
    /** Quem recebe o golpe. Fora de luta: quem o jogador citou ou, se ele não disse, a ameaça da cena. undefined quando não há ninguém a atacar. */
    const prey = (target: unknown, attacker: unknown, script: SceneBrief | undefined): unknown => {
      if (foesUp().length > 0) return nthFoe(speechOf(attacker)) ?? aim(target, attacker);
      // A luta acabou agora: um golpe atrasado não abre outra contra quem já caiu. Reforço, só se o Mestre o trouxer.
      if (fought()) return undefined;
      const vague = contentStems(ANY_FOE);
      const named = [...contentStems(String(target ?? ''))].filter((w) => !vague.has(w)).join(' ');
      const said = contentStems(speechOf(attacker));
      const foe = named && named.split(' ').some((w) => said.has(w)) ? sceneFoe(script, target) ?? target : sceneFoe(script);
      return foe && muster(foe, attacker, script);
    };
    /** O golpe que abre a luta traz todos os inimigos numerados de que a mesa ou o roteiro falam: sem a fila inteira, "o segundo guarda" viraria o primeiro. */
    const muster = (target: unknown, attacker: unknown, script: SceneBrief | undefined): unknown => {
      const base = String(target ?? '').replace(/\s*\d+$/, '').split(' ').filter((w) => !ORDINALS.includes(normalizeText(w).replace(/[oa]$/, ''))).join(' ').trim();
      const kind = contentStems(base);
      if (this.db.getCombat(campaignId)?.active || kind.size === 0 || knownNpc(base)) return target;
      const spoken = [...roundActions.map((e) => e.content), ...(script?.causes ?? []), ...(script?.npcs ?? []).map((n) => n.name), ...(script?.beats ?? []), String(target)].map((s) => normalizeText(s).replace(/([a-z])(\d)/g, '$1 $2').split(' '));
      const count = Math.max(1, ...spoken.flatMap((words) => words.map((w, i) => (kind.has([...contentStems(words[i + 1] ?? '')][0]) ? Math.max(ORDINALS.indexOf(w.replace(/[oa]$/, '')) + 1, counted(w)) : kind.has([...contentStems(w)][0]) && Number(words[i + 1]) <= ORDINALS.length ? Number(words[i + 1]) : 0))));
      if (count < 2) return target;
      const name = base[0].toUpperCase() + base.slice(1);
      const enemies = Array.from({ length: count }, (_, i) => ({ name: `${name} ${i + 1}`, hp: 12, defense: 12 }));
      const args = { mapTitle: camp?.currentScene || 'Arena de Combate', enemies };
      const { combat } = this.world.startCombat({ campaignId, ...args });
      toolExecutions.push({ toolName: 'start_combat', args, authorized: true, executed: true, committed: true, output: `Combate iniciado! Ordem de iniciativa: ${combat.initiativeOrder.map((e) => `${e.name} (${e.initiative})`).join(', ')}` });
      toolsExecuted.push('start_combat');
      return nthFoe(speechOf(attacker)) ?? aim(target, attacker);
    };
    /** O jogador atacou e o Mestre quis um dado, mas ninguém deu nome ao inimigo: vale a palavra do jogador. Vale quando o árbitro confirma que é um ataque a alguém ou, se ele não respondeu, pela própria fala. */
    const threat = async (attacker: string): Promise<string | undefined> => {
      const read = await Promise.race([judging, new Promise<undefined>((r) => setTimeout(() => r(undefined), LATE_ARBITER_MS).unref())]);
      const ruling = read?.find((r) => heroOf(r.character) === heroOf(attacker));
      const word = (read ? ruling?.attacks && !ruling.thing : hostile(attacker)) ? readIntents(speechOf(attacker)).find((i) => i.action === 'attack' && i.modality === 'done')?.target : undefined;
      return word && word.length > 3 && !ORDINALS.includes(normalizeText(word).replace(/[oa]$/, '')) ? word[0].toUpperCase() + word.slice(1) : undefined;
    };
    const judgment = () => Promise.race([judging, new Promise<undefined>((r) => setTimeout(() => r(undefined), Math.min(2500, Math.max(500, ARBITER_LIMIT_MS - (Date.now() - turnStarted)))).unref())]);
    /**
     * Acerta o pedido do Mestre com o que o servidor já sabe, antes de executar: golpe é do combate, pagamento é o que o
     * jogador disse e dado é para o que pode falhar. Devolve undefined quando não sobra nada a fazer.
     */
    const settleRequest = async (name: string, args: Record<string, unknown>, all: AIToolCall[]): Promise<{ name: string; args: Record<string, unknown> } | undefined> => {
      if (!directed || storyMode) return { name, args };
      const fight = this.db.getCombat(campaignId)?.active ? this.db.getTacticalMap(campaignId)?.tokens.filter((t) => t.hpCurrent > 0) ?? [] : undefined;
      const rulingOf = (rulings: Ruling[] | undefined, who: unknown) => rulings?.find((r) => heroOf(r.character) !== undefined && heroOf(r.character) === heroOf(who));
      const played = autoPlayed(this.db, campaignId).map((c) => c.id);
      const heroCalled = heroOf(args.targetCharacterName ?? args.attackerName);
      const current = this.db.getCombat(campaignId);
      const turnOf = fight && current ? current.initiativeOrder[current.currentTurnIndex] : undefined;
      // Na vez do inimigo, o golpe é o ataque dele. Um teste para o herói se esquivar seria outro caminho para a mesma coisa.
      if (name === 'request_roll' && turnOf?.kind === 'enemy' && heroCalled && !roundActions.some((e) => heroOf(e.actorName) === heroCalled)) {
        const struckNow = all.some((c) => c.name === 'resolve_attack') || toolExecutions.some((t) => t.toolName === 'resolve_attack');
        return struckNow || audience.mode !== 'public' ? undefined : { name: 'resolve_attack', args: { attackerName: turnOf.name, targetName: heroName(String(args.targetCharacterName)) } };
      }
      // Os dados já responderam e ninguém declarou nada novo: a palavra volta para a mesa antes de outro dado.
      if ((name === 'request_roll' || name === 'resolve_attack') && roundActions.length === 0 && decided.tries.length + struck.length > 0 && heroCalled && !played.includes(heroCalled)) return undefined;
      // O jogador decide o que o personagem faz. Quem não agiu só rola para resistir a algo que o machucaria.
      // Cena em que ninguém declarou nada, no meio da luta: também não é hora de o herói agir.
      if ((name === 'resolve_attack' || (name === 'request_roll' && fight)) && roundActions.length === 0 && heroCalled && !played.includes(heroCalled)) return undefined;
      // Inimigo golpeia na vez dele. Fora dela, atacaria duas vezes seguidas.
      if (name === 'resolve_attack' && !heroCalled && fight && !promptHint?.includes(ENEMY_TURN) && turnOf?.kind === 'player' && turnOf.name !== args.attackerName) return undefined;
      // Quem ataca anda com o próprio golpe, e quem não agiu fica onde está: o Mestre não gasta o movimento do herói.
      if (name === 'update_tactical_map' && fight && heroOf(args.tokenName) && !played.includes(heroOf(args.tokenName)!)) {
        const mover = heroOf(args.tokenName);
        const attacks = all.some((c) => c.name === 'resolve_attack' && heroOf(c.arguments?.attackerName) === mover) || (await judgment())?.some((r) => r.attacks && heroOf(r.character) === mover);
        if (attacks || !roundActions.some((e) => heroOf(e.actorName) === mover)) return args.advanceTurn ? { name, args: { advanceTurn: true } } : undefined;
      }
      /** O que se empunha ou se veste não acaba com o uso: só sai da ficha se o jogador disse que o larga. Perder no dado passa pelo preço do dado. */
      const keepsGear = async (who: unknown, item: unknown) => {
        const owned = findByName(this.db.listCharacters(campaignId).find((c) => c.id === heroOf(who))?.inventory ?? [], String(item ?? ''));
        return owned.status === 'found' && isGear(owned.entry) && (owned.entry.equipped || fought() || cited(who, owned.entry.name)) && !rulingOf(await judgment(), who)?.itemLost;
      };
      const script = readBrief(all.find((c) => c.name === BRIEF_TOOL.name)?.arguments);
      // Um conhecido que ninguém citou, e que nem está na cena, não entra na luta no lugar da ameaça.
      if (name === 'start_combat' && Array.isArray(args.enemies) && roundActions.length > 0) {
        const present = contentStems([...(script?.causes ?? []), ...(script?.beats ?? []), ...(script?.npcs ?? []).map((n) => n.name), ...roundActions.map((e) => e.content)].join(' '));
        const foes = (args.enemies as Array<{ name?: string }>).filter((e) => e);
        const real = foes.filter((e) => !knownNpc(e.name) || [...contentStems(String(e.name))].some((w) => present.has(w)));
        const read = await judgment();
        // Sem o árbitro, uma luta que o Mestre disse ser contra uma coisa não abre.
        const allThings = !read && against.size > 0 && [...against.values()].every(Boolean);
        const alive = allThings ? foes.filter((e) => knownNpc(e.name)) : foes.filter((e) => !isThing(e.name, read));
        if (alive.length < foes.length) return alive.length > 0 ? settleRequest(name, { ...args, enemies: alive }, all) : undefined;
        const other = real.length === 0 ? sceneFoe(script) : undefined;
        if (real.length < foes.length && (real.length > 0 || other)) return { name, args: { ...args, enemies: real.length > 0 ? real : [{ ...foes[0], name: other }] } };
      }
      if (name === 'use_ability' && heroOf(args.characterName)) {
        const id = heroOf(args.characterName);
        if (notCast(args.characterName, args.abilityName)) return undefined;
        const own = findByName(this.db.listCharacters(campaignId).find((c) => c.id === id)?.abilities ?? [], String(args.abilityName ?? ''));
        // Usada uma vez, cobrada uma vez. A magia de ferir é cobrada no golpe dela.
        if (own.status === 'found' && toolExecutions.some((t) => t.committed && t.toolName === 'use_ability' && heroOf(t.args.characterName) === id && findByName([own.entry], String(t.args.abilityName ?? '')).status === 'found')) return undefined;
        if (own.status === 'found' && own.entry.damageDice && [...all.filter((c) => c.name === 'resolve_attack').map((c) => c.arguments ?? {}), ...toolExecutions.filter((t) => t.toolName === 'resolve_attack').map((t) => t.args)].some((x) => heroOf(x.attackerName) === id)) return undefined;
      }
      const added = name === 'update_character' ? (args.addItem as { name?: string } | string | undefined) : undefined;
      if (added && madeUp(readBrief(all.find((c) => c.name === BRIEF_TOOL.name)?.arguments), args.characterName, typeof added === 'string' ? added : added.name)) {
        const { addItem: _made, ...rest } = args;
        return Object.keys(rest).some((k) => k !== 'characterName' && k !== 'reason' && k !== 'cause') ? settleRequest(name, rest, all) : undefined;
      }
      if (name === 'update_character' && Number(args.peDelta) < 0 && spellCost(args.characterName, String(args.reason ?? args.cause ?? ''))) {
        const { peDelta: _paid, ...rest } = args;
        return settleRequest(name, rest, all);
      }
      // O golpe leva a magia que o jogador chamou, e é ele quem a cobra.
      if (name === 'resolve_attack' && heroCalled) {
        const spell = calledByName(args.attackerName).find((a) => a.damageDice);
        if (spell && normalizeText(String(args.abilityName ?? '')) !== normalizeText(spell.name)) args = { ...args, abilityName: spell.name };
        // Nem o golpe gasta uma magia que o jogador não chamou.
        else if (!spell && args.abilityName && notCast(args.attackerName, args.abilityName)) args = { ...args, abilityName: undefined };
      }
      if (name === 'resolve_attack' && idle(args.attackerName)) return undefined;
      if (name === 'request_roll' && idle(args.targetCharacterName) && (fight || !args.failHarm)) return undefined;
      // Com inimigo de pé, a missão ainda não acabou.
      if (name === 'update_quest' && args.action === 'complete' && fight?.some((t) => !t.characterId)) return undefined;
      // Descansar é decisão do grupo.
      if (name === 'rest' && (roundActions.length === 0 || fought())) return undefined;
      // No mapa, o Mestre move peças. Vida de inimigo só muda por golpe ou consequência.
      if (name === 'update_tactical_map' && args.hpDelta !== undefined) {
        const { hpDelta: _lost, ...rest } = args;
        return rest.x !== undefined || rest.y !== undefined || rest.advanceTurn ? { name, args: rest } : undefined;
      }
      // Com inimigo de pé, a luta só acaba se ele desistiu dela. Um corte pedido pela mesa vale sempre.
      if (name === 'end_combat' && !promptHint?.startsWith(SCENE_CUT) && fight?.some((t) => !t.characterId) && !['fuga', 'rendicao', 'acordo'].includes(String(args.how))) return undefined;
      // Inimigo inteiro não desiste porque alguém errou um golpe: é preciso feri-lo, derrubar um deles ou convencê-lo.
      if (name === 'end_combat' && !promptHint?.startsWith(SCENE_CUT) && (struck.length > 0 || roundActions.length > 0) && decided.feats.length === 0) {
        const enemies = (this.db.getTacticalMap(campaignId)?.tokens ?? []).filter((t) => !t.characterId);
        const read = await judgment();
        // O árbitro não devolve nada sobre quem só falou.
        const talked = roundActions.some((e) => !(read ? rulingOf(read, e.actorName)?.attacks : hostile(e.actorName ?? '')));
        if (enemies.length > 0 && enemies.every((t) => t.hpCurrent >= t.hpMax) && !talked) return undefined;
      }
      // Quem acabou de rolar já tem a resposta: outro dado só depois que o jogador fizer algo novo.
      if ((name === 'request_roll' || name === 'resolve_attack') && decided.tries.some((t) => heroOf(t.actor) !== undefined && heroOf(t.actor) === heroOf(args.targetCharacterName ?? args.attackerName))) return undefined;
      if (name === 'resolve_attack' && heroCalled) {
        if (!fight && fought()) return undefined;
        const r = rulingOf(await judgment(), args.attackerName);
        // Arrombar não é lutar: coisa não tem vez nem vida.
        // Sem o árbitro, vale o que o próprio Mestre disse que é o alvo.
        if (!r && !fight && against.get(heroCalled) && !knownNpc(args.targetName)) return { name: 'request_roll', args: { targetCharacterName: heroName(String(args.attackerName)), reason: `Vencer ${args.targetName || 'o obstáculo'}`.slice(0, 80), attribute: 'FOR', dc: 13 } };
        if (r?.thing && !this.db.listNPCs(campaignId).some((n) => normalizeText(n.name) === normalizeText(String(args.targetName)))) return { name: 'request_roll', args: { targetCharacterName: r.character, reason: `Vencer ${args.targetName || 'o obstáculo'}`.slice(0, 80), attribute: r.attribute, dc: r.dc } };
        // Fora de luta, um conhecido que o jogador nem citou não vira inimigo: vale a ameaça da cena. Sem nenhuma, o dado decide.
        if (!fight && speechOf(args.attackerName) && !cited(args.attackerName, args.targetName) && knownNpc(args.targetName)) {
          const foe = prey(ANY_FOE, args.attackerName, script) ?? (audience.mode === 'public' ? await threat(String(args.attackerName)) : undefined);
          if (foe) return { name, args: { ...args, targetName: foe } };
          return { name: 'request_roll', args: { targetCharacterName: heroName(String(args.attackerName)), reason: 'Ataque', dc: r?.dc ?? 13, attribute: r?.attribute } };
        }
        const asked = nthFoe(speechOf(args.attackerName));
        if (asked) return { name, args: { ...args, targetName: asked } };
        // O nome que o Mestre escreveu não é de ninguém na luta: vale quem o jogador disse.
        const known = findByName(foesUp(), String(args.targetName ?? '')).status !== 'missing' || !r?.attacks || r.attacks === ANY_FOE;
        const aimedAt = known ? args.targetName : r!.attacks;
        return { name, args: { ...args, targetName: fight || audience.mode !== 'public' ? aim(aimedAt, args.attackerName) : muster(aimedAt, args.attackerName, script) } };
      }
      if (name === 'request_roll') {
        const rulingsRead = await judgment();
        const r = rulingOf(rulingsRead, args.targetCharacterName);
        const struckFoe = r?.attacks && audience.mode === 'public' ? prey(r.attacks, r.character, script) ?? (await threat(r.character)) : undefined;
        if (struckFoe) return { name: 'resolve_attack', args: { attackerName: r!.character, targetName: struckFoe } };
        const who = heroName(String(args.targetCharacterName ?? ''));
        // Um ataque vai para o combate e nunca fere quem ataca.
        const attacking = !r && hostile(who) && !against.get(heroOf(who));
        if (attacking) {
          this.world.markStriker(campaignId, who);
          const foe = audience.mode === 'public' ? prey(foesUp().length > 0 ? speechOf(who) : ANY_FOE, who, script) ?? (await threat(who)) : undefined;
          if (foe) return { name: 'resolve_attack', args: { attackerName: who, targetName: foe } };
        }
        // Ficar parado, falar ou pensar não é arriscado por si: um risco leve que o árbitro não confirmou seria inventado.
        // Não achar ou não entender algo não machuca ninguém, e na luta só o golpe machuca. No resto, falhar custa pouco, a menos que a ação já fosse perigosa.
        const idleTalk = !r && args.failHarm === 'minor';
        // Convencer, mentir ou negociar não corta ninguém: se a conversa vira briga, é o combate que fere.
        const onlyTalk = !r?.harm && !r?.fallMeters && (args.attribute === 'CAR' || (r?.goldSpent ?? 0) > 0);
        const failHarm = !args.failHarm || attacking || onlyTalk || idleTalk || fought() || (r && !r.harm && seekers?.includes(who)) ? undefined : r && !r.harm ? 'minor' : args.failHarm;
        const onFailure = onlyTalk && Array.isArray(args.onFailure) ? (args.onFailure as Array<Record<string, unknown>>).filter((e) => !isHarm(e)) : args.onFailure;
        if (!certain.includes(who)) return { name, args: { ...args, failHarm, onFailure } };
        sure.push(...roundActions.filter((e) => e.actorName === who).map((e) => `${who} consegue, sem dificuldade: ${e.content}`));
        return undefined;
      }
      if (name === 'apply_consequences' && Array.isArray(args.effects)) {
        // O mesmo sentido para todas as regras daqui em diante. "Continua com as adagas" não muda nada.
        // "Espada Longa (cravada no guarda)" é a mesma espada: o estado do objeto não faz parte do nome.
        const plain = (e: Record<string, unknown>) => (e.what === 'item' && /\S\s*\(.*\)\s*$/.test(String(e.name ?? '')) ? { name: String(e.name).replace(/\s*\(.*\)\s*$/, '') } : {});
        const real = effectsOf(args).flatMap((e) => (e && readChange(e) ? [{ ...e, change: readChange(e), ...plain(e) }] : []));
        if (real.length === 0 && args.effects.length > 0) return undefined;
        args = { ...args, effects: real };
      }
      if (name !== 'apply_consequences' || !effectsOf(args).some((e) => isHarm(e) || isEffort(e) || isAfflict(e) || isLoss(e) || isGain(e) || isBoost(e))) return { name, args };
      // A cobrança da cena anterior pode estar a caminho: sem esperar por ela, o mesmo pagamento sairia duas vezes.
      if (effectsOf(args).some(isLoss) && this.payments.has(campaignId)) await Promise.race([this.payments.get(campaignId), new Promise<void>((r) => setTimeout(r, 3000).unref())]);
      // Ela também pode ter terminado depois que esta cena começou.
      readBefore();
      const saidBy = (id: string | undefined) => contentStems(roundActions.filter((e) => heroOf(e.actorName) === id).map((e) => e.content).join(' '));
      const speaksOf = (id: string | undefined, thing: unknown) => [...contentStems(String(thing ?? ''))].some((w) => saidBy(id).has(w));
      /** Tudo o que já mudou de mãos neste turno e logo antes dele. */
      /** A última cena recusou este pagamento, que nunca saiu do bolso. */
      const neverPaid = (this.db.listStoryEvents(campaignId, 60).filter((x) => x.type === 'narration').at(-1)?.metadata?.unpaid ?? []) as Array<{ hero: string; amount: number }>;
      const moved = [...registeredSinceLastScene(this.db, campaignId, factOwnerOf(audience)), ...toolExecutions.filter((t) => t.committed)].flatMap((t) => effectsOf(t.args));
      const charged = effectsOf(args).some((e) => e?.what === 'gold' && e.change === 'lose');
      // "Teodoro escorrega", com a vida saindo de Brida: a causa diz quem foi.
      const named = this.db.listCharacters(campaignId).filter((c) => normalizeText(String(args.cause ?? '')).split(' ').includes(normalizeText(c.name).split(' ')[0]));
      const rulings = effectsOf(args).some((e) => isHarm(e) || isAfflict(e) || isLoss(e) || (isGain(e) && (e.what === 'gold' || e.what === 'item'))) ? await judgment() : undefined;
      const strikes = (by: unknown) => all.some((c) => c.name === 'resolve_attack' && normalizeText(String(c.arguments?.attackerName ?? '')) === normalizeText(String(by))) || toolExecutions.some((t) => t.toolName === 'resolve_attack' && normalizeText(String(t.args.attackerName)) === normalizeText(String(by)));
      /** Está trocando golpes nesta cena: o que fere esta pessoa ou criatura é o dado do ataque, seja qual for a causa escrita. */
      const same = (a: unknown, b: unknown) => normalizeText(String(a ?? '')) === normalizeText(String(b ?? '')) || (heroOf(a) !== undefined && heroOf(a) === heroOf(b));
      const place = (e: Record<string, unknown>) => Number(e.fallMeters) > 0 || /^(?:o )?ambiente$/i.test(String(e.by ?? '').trim());
      const trading = (who: unknown) =>
        Boolean(rulings?.some((r) => r.attacks && (same(r.character, who) || same(r.attacks, who)))) ||
        [...struck.map((t) => t.args), ...toolExecutions.filter((t) => t.toolName === 'resolve_attack').map((t) => t.args), ...all.filter((c) => c.name === 'resolve_attack').map((c) => c.arguments ?? {})].some((a) => same(a.attackerName, who) || same(a.targetName, who));
      /** O resultado desta pessoa é de um dado: o preço de falhar foi combinado quando ele abriu, e quem passou não paga nada. */
      const byDice = (id: string) => {
        if (decided.tries.some((t) => heroOf(t.actor) === id)) return true;
        const name = this.db.listCharacters(campaignId).find((c) => c.id === id)!.name;
        if (openDice().some((d) => heroOf(d.targetCharacterName) === id)) return true;
        if (certain.includes(name)) return false;
        const r = rulingOf(rulings, name);
        if (!fight && r?.canFail && r.fallMeters) return true;
        return all.some((c) => c.name === 'request_roll' && heroOf(c.arguments?.targetCharacterName) === id) || Boolean(!fight && r && (r.attacks || (r.opposed && !r.harm && !r.fallMeters && !r.goldSpent && !r.itemLost)));
      };
      /** A oferta foi recusada e não há leitura da cena a caminho que diga o contrário. */
      const turnedDown = noDeal && !rulings?.some((r) => waitsReply(r));
      /** Quem levou um golpe desde a última cena. */
      const wasHit = (id: string) => hurtBefore.has(id) || toolExecutions.some((t) => t.toolName === 'resolve_attack' && t.committed && heroOf(t.args.targetName) === id && /ACERTO/.test(t.output));
      let blow: { attackerName: string; targetName: string } | undefined;
      // A compra da cena anterior voltando: o mesmo objeto, sem ninguém falar dele agora.
      const goods = effectsOf(args).filter((e) => isGain(e) && e.what === 'item' && heroOf(e.who));
      // Ou com alguém falando só do que já comprou: esconder a corda não é pagar por ela outra vez.
      if (goods.length > 0 && !fought()) await recall(Math.min(1500, Math.max(MEMORY_GRACE_MS, ARBITER_LIMIT_MS - (Date.now() - turnStarted))));
      if (charged && goods.length > 0 && goods.every((g) => claimed(g.who, g.name) || boughtBefore(g.who, g.name) || (rulings && ownedBefore(g.who, g.name)))) {
        // Buscar o que já era seu e estava guardado em outro lugar devolve o objeto, sem pagar outra vez.
        const back = goods.filter((g) => everOwned(g.who, g.name) && !inPack(g.who, g.name));
        return back.length > 0 ? settleRequest(name, { ...args, effects: back }, all) : undefined;
      }
      const kept = new Set<unknown>();
      for (const e of effectsOf(args)) if (isLoss(e) && e.what === 'item' && !((heroOf(e.to) || knownNpc(e.to)) && cited(e.who, e.name)) && (await keepsGear(e.who, e.name))) kept.add(e);
      const effects = effectsOf(args).filter((e) => !kept.has(e)).flatMap((given) => {
        // Moeda é dinheiro, mesmo anotada como objeto.
        let e = given?.what === 'item' && isMoney(String(given.name ?? '')) ? { ...given, what: 'gold', amount: Number(given.amount ?? given.quantity) || 1 } : given;
        if (isHarm(e) && !fought() && named.length === 1 && heroOf(e.who) && named[0].id !== heroOf(e.who) && heroOf(e.by) !== named[0].id) e = { ...e, who: named[0].name };
        const hero = heroOf(e?.who);
        if (isGain(e) && hero) {
          if (e.what === 'item' && claimed(e.who, e.name) && (inPack(e.who, e.name) || !everOwned(e.who, e.name))) return [];
          if (e.what === 'item' && !charged && madeUp(readBrief(all.find((c) => c.name === BRIEF_TOOL.name)?.arguments), e.who, e.name)) return [];
          if (e.what === 'item' && !charged && matesOwn(rulings, e.who, e.name) && !moved.some((m) => isLoss(m) && m.what === 'item' && sameThing(m.name, e.name)) && !effectsOf(args).some((m) => isLoss(m) && m.what === 'item' && sameThing(m.name, e.name))) return [];
          // Quem está golpeando não guarda nada: o que se quebra ou aparece na luta só vai para a mochila quando alguém o pega.
          const striking = rulings ? rulingOf(rulings, e.who)?.strikes : hostile(heroName(String(e.who)));
          const standing = Boolean(fight?.some((t) => !t.characterId)) && decided.feats.length === 0;
          const given = effectsOf(args).some((m) => isLoss(m) && m.what === 'item' && sameThing(m.name, e.name));
          if (e.what === 'item' && !charged && !given && !cited(e.who, e.name) && (striking || standing)) return [];
          // A arma que o colega está usando não aparece também com quem não falou dela.
          if (e.what === 'item' && !charged && !given && !cited(e.who, e.name) && this.db.listCharacters(campaignId).some((c) => c.id !== hero && cited(c.name, e.name) && c.inventory.some((i) => isGear(i) && sameThing(i.name, e.name)))) return [];
          // Recusou a troca: também não entrega o que venderia.
          if (turnedDown && charged) return [];
          // Devolver o que não chegou a sair do bolso seria dar dinheiro.
          const offer = e.what === 'gold' ? rulingOf(rulings, e.who)?.goldSpent ?? 0 : 0;
          if (offer > 0 && Number(e.amount) <= offer && !moved.some((m) => isLoss(m) && m.what === 'gold' && heroOf(m.who) === hero)) return [];
          // Nem o colega recebe o que foi oferecido e recusado: esse dinheiro nunca mudou de mãos.
          const onTable = e.what === 'gold' && roundActions.length > 0 && !moved.some((m) => isLoss(m) && m.what === 'gold');
          if (onTable && (rulings ? rulings.some((r) => r.goldSpent > 0 && r.goldSpent === Number(e.amount)) : noDeal)) return [];
          // Nem volta ao bolso o que nunca saiu: a oferta que a cena anterior recusou.
          if (e.what === 'gold' && !moved.some((m) => isLoss(m) && m.what === 'gold' && heroOf(m.who) === hero) && neverPaid.some((p) => heroOf(p.hero) === hero && p.amount === Number(e.amount))) return [];
          // O outro lado de uma entrega que já valeu.
          if (moved.some((m) => isLoss(m) && m.what === e.what && heroOf(m.to) === hero && (e.what === 'gold' || sameThing(m.name, e.name)))) return [];
          // Moedas pagas a alguém do mundo não caem no bolso de um colega de quem ninguém falou.
          if (e.what === 'gold' && [...all.flatMap((c) => effectsOf(c.arguments)), ...moved].some((m) => m?.what === 'gold' && m.change === 'lose' && heroOf(m.who) && heroOf(m.who) !== hero && Number(m.amount) === Number(e.amount) && !speaksOf(heroOf(m.who), heroName(String(e.who))))) return [];
          // Usar o que já é seu, ou receber outra vez a mesma coisa, não faz aparecer uma segunda.
          const pack = this.db.listCharacters(campaignId).find((c) => c.id === hero)?.inventory ?? [];
          if (e.what === 'item' && !charged && pack.some((i) => i.type !== 'consumable' && normalizeText(i.name) === normalizeText(String(e.name ?? '')))) return [];
          // A compra de antes voltando junto de outra: ninguém falou dela agora.
          if (e.what === 'item' && charged && !speaksOf(hero, e.name) && gainedBefore.some((g) => heroOf(g.who) === hero && sameThing(g.name, e.name))) return [];
          const own = e.what === 'item' && !charged ? findByName(pack, String(e.name ?? '')) : undefined;
          if (own?.status === 'found' && own.entry.type !== 'consumable' && ((isGear(own.entry) && fought()) || speaksOf(hero, own.entry.name) || gainedBefore.some((g) => heroOf(g.who) === hero && sameThing(g.name, e.name)))) return [];
        }
        if (isLoss(e) && hero && e.to) {
          const to = heroOf(e.to);
          if (to && moved.some((m) => isGain(m) && m.what === e.what && heroOf(m.who) === to && (e.what === 'gold' ? Number(m.amount) === Number(e.amount) : sameThing(m.name, e.name)))) e = { ...e, to: undefined };
          if (to && e.what === 'gold' && saidBy(hero).size > 0 && !speaksOf(hero, heroName(String(e.to)))) e = { ...e, to: undefined };
        }
        // A experiência da luta é o servidor quem dá. E ninguém se cura sem que alguém tenha feito algo.
        if (isBoost(e) && fought() && (e.what === 'xp' || roundActions.length === 0)) return [];
        // Experiência vem de um feito, não de uma compra ou conversa.
        if (isBoost(e) && e.what === 'xp' && decided.winners.length === 0) {
          trace.steps.push({ stage: 'avaliacao', ms: 0, notes: [`Experiência não dada a ${String(e.who)}: ninguém conseguiu nada no dado.`] });
          return [];
        }
        if (isEffort(e) && hero && spellCost(e.who, `${args.cause ?? ''} ${e.name ?? ''}`, e.by)) return [];
        // Na luta, golpe comum não cansa.
        if (isEffort(e) && hero && fought()) return [];
        if (isAfflict(e) && hero) {
          const r = rulingOf(rulings, e.who);
          const hurtNow = effectsOf(args).some((x) => isHarm(x) && heroOf(x.who) === hero);
          const official = Object.keys(CONDITION_RULES).some((c) => normalizeText(c) === normalizeText(String(e.name ?? '')));
          // Nome fora das regras só vale se algo de perigoso aconteceu com a pessoa.
          if (byDice(hero) || (fought() && !wasHit(hero) && !place(e)) || (rulings && !official && !hurtNow && !r?.harm && !r?.fallMeters)) return [];
        }
        if (isHarm(e)) {
          // Na luta, inimigo só perde vida pelo golpe, ou por algo que um jogador conseguiu no dado sem golpear.
          if (!hero && fought() && decided.feats.length === 0) {
            const target = findByName(fight ?? [], String(e.who ?? ''));
            if (place(e) && target.status === 'found') return [];
          }
          if (hero && (hurtBefore.has(hero) || heroOf(e.by) === hero)) return [];
          const fell = Number(e.fallMeters) > 0;
          if (!fell && place(e) && trading(e.who)) return [];
          if (hero && byDice(hero)) return [];
          // Bater em uma porta também é do dado: o golpe não cobra vida de quem o dá.
          if (hero && !fell && !fought() && (rulings ? rulingOf(rulings, e.who)?.strikes : hostile(heroName(String(e.who))))) return [];
          if (hero && !fought()) {
            const r = rulingOf(rulings, e.who);
            // A ação não era perigosa: um susto do lugar custa pouco. Perigo de verdade passa por um dado.
            const safe = r ? !r.harm && !r.fallMeters : Boolean(rulings) && roundActions.some((x) => heroOf(x.actorName) === hero);
            if ((safe || !rulings) && soreBefore.includes(hero)) return [];
            // Um ataque de alguém do mundo passa pelo combate, não por um aviso do Mestre.
            if (safe && !place(e)) return [];
            if (safe) return [{ ...e, amount: Math.min(Number(e.amount) || 2, 2), intensity: undefined, fallMeters: undefined }];
          }
          if (place(e) || (!fight && !fought() && !trading(e.who))) return [e];
          if (!fight) return [];
          const striker = findByName(fight, String(e.by ?? ''));
          const target = findByName(fight, String(e.who ?? ''));
          if (striker.status === 'found' && target.status === 'found' && !strikes(e.by)) blow ??= { attackerName: striker.entry.name, targetName: target.entry.name };
          return [];
        }
        // Ninguém fica sem um objeto de que não falou, a não ser que um dado tenha decidido isso.
        if (isLoss(e) && hero && e.what === 'item' && roundActions.length > 0 && !roundActions.some((x) => cited(x.actorName, e.name)) && !decided.tries.some((t) => heroOf(t.actor) === hero) && !rulingOf(rulings, e.who)?.itemLost) return [];
        if (isLoss(e) && hero && turnedDown && (e.what === 'gold' || rulingOf(rulings, e.who)?.offersItem)) return [];
        if (e?.what === 'gold' && e.change === 'lose' && hero) {
          const said = rulingOf(rulings, e.who)?.goldSpent ?? 0;
          // Quem pagou foi outra pessoa: o colega não paga junto.
          if (said === 0 && rulings?.some((r) => r.goldSpent > 0)) return [];
          // O mesmo valor de há pouco, sem ninguém dizer que paga agora, é a cobrança antiga voltando.
          if (said === 0 && paidBefore.includes(entryKey(e))) return [];
          // Sem o árbitro, as falas ainda dizem quem ofereceu este valor.
          const offers = (id: string | undefined) => roundActions.some((x) => heroOf(x.actorName) === id && saysAmount(x.content, Number(e.amount)));
          if (!rulings && !offers(hero) && this.db.listCharacters(campaignId).some((c) => c.id !== hero && offers(c.id))) return [];
          if (said === 0) return [e];
          // O jogador disse quanto paga: o valor é esse, uma vez só.
          return [...toolExecutions.filter((t) => t.committed), ...held].some((t) => effectsOf(t.args).some((x) => x?.what === 'gold' && x.change === 'lose' && heroOf(x.who) === hero)) ? [] : [{ ...e, amount: said }];
        }
        return [e];
      });
      // O que o herói nem pode pagar não espera resposta: as regras recusam já, e o narrador fica sabendo.
      const affords = (c: { id: string; gold: number }) => effects.reduce((sum, e) => sum + (e.what === 'gold' && isLoss(e) && heroOf(e.who) === c.id ? Number(e.amount) || 0 : 0), 0) <= c.gold;
      const payer = this.db.listCharacters(campaignId).find((c) => effects.some((e) => isLoss(e) && heroOf(e.who) === c.id && !heroOf(e.to)) && (waitsReply(rulingOf(rulings, c.name)) || (!rulings && speechOf(c.name) && affords(c))));
      if (payer) {
        const mine = (e: Record<string, unknown>) => (isLoss(e) && heroOf(e.who) === payer.id) || (charged && isGain(e));
        held.push({ hero: payer.name, args: { cause: rulings ? offerCause(payer.name) : args.cause, effects: effects.filter(mine) }, sure: !rulings });
        const rest = effects.filter((e) => !mine(e));
        return rest.length > 0 ? { name, args: { ...args, effects: rest } } : undefined;
      }
      if (effects.length > 0) return { name, args: { ...args, effects } };
      // O golpe deduzido passa pelas mesmas regras de um golpe pedido: quem não agiu não ataca.
      return blow && settleRequest('resolve_attack', blow, all);
    };

    const hurried = directed && providerName === 'nvidia';
    let retried = false;
    for (let step = 0; step < 4; step++) {
      try {
        const res = await ask(
          'direcao',
          {
            model,
            messages,
            tools: directed ? [...turnTools.map(sceneVersion), sceneTool] : turnTools,
            ...(directed ? { toolChoice: BRIEF_TOOL.name } : {}),
            temperature: 0.85,
          },
          hurried ? DIRECTION_LIMIT_MS : 25000,
          hurried ? 1 : 2
        );

        if (!recordedActualInputTokens && res.inputTokens > 0 && compiled.telemetry) {
          recordedActualInputTokens = true;
          compiled.telemetry.actualInputTokens = res.inputTokens;
          try {
            this.db.saveMemoryTelemetry(compiled.telemetry);
          } catch {
            // Non-fatal
          }
        }

        // Antes de qualquer mudança na ficha: a cena nasceria do que não podia ser contado.
        const refused = readTold(res.toolCalls.find((t) => t.name === BRIEF_TOOL.name)?.arguments, toldAsked);
        if (refused.length > 0) {
          closeTrace('failed');
          return { toolsExecuted: [], refused };
        }

        const nested = res.toolCalls.filter((t) => t.name === BRIEF_TOOL.name).flatMap((t) => rulesIn(t, ruleNames));
        if (res.toolCalls.length > 0) {
          const calls = [...res.toolCalls, ...nested];
          messages.push({
            role: 'assistant',
            content: res.text || '',
            toolCalls: calls,
            raw: nested.length > 0 ? undefined : res.raw,
          });

          if (res.text.trim()) draftNarration = res.text;
          const failedBefore = failedTools.length;
          readAgainst(calls);
          foeInScript = sceneFoe(readBrief(calls.find((t) => t.name === BRIEF_TOOL.name)?.arguments));
          spoke();
          noDeal = calls.some((t) => t.name === BRIEF_TOOL.name && dealOff(t.arguments));
          deal = String(calls.find((t) => t.name === BRIEF_TOOL.name && t.arguments?.deal)?.arguments?.deal ?? '');
          // O roteiro fica por último: ele fala do que as outras ferramentas acabaram de resolver.
          // E a luta abre primeiro: os golpes do mesmo pedido já encontram os inimigos na fila.
          const place = (c: AIToolCall) => (c.name === BRIEF_TOOL.name ? 1 : c.name === 'start_combat' ? -1 : 0);
          for (const asIs of [...calls].sort((a, b) => place(a) - place(b))) {
            const fit = await settleRequest(asIs.name, asIs.arguments ?? {}, calls);
            if (!fit) {
              messages.push({ role: 'tool', toolCallId: asIs.id, toolName: asIs.name, content: 'Nada mudou na ficha: isto já estava resolvido.' });
              continue;
            }
            const tc = { ...asIs, name: fit.name, arguments: fit.args };
            if (tc.name === BRIEF_TOOL.name) {
              const script = readBrief(tc.arguments);
              if (script) {
                owedShown = readOwed(tc.arguments, openPrices, folk, (f) => [...roundActions, ...scenesBefore.filter((e) => e.createdAt > f.createdAt)].map((e) => e.content).join('\n'));
                const facts = factsFor(this.db.getWorldFacts(campaignId));
                outcomes = readTries(tc.arguments, tries, certain, (who, price) => {
                  const old = isOldPrice(facts, who, price, folk, scenesBefore.map((e) => e.createdAt), owedShown.filter((o) => o.over).map((o) => o.factId));
                  return !old || (old === 'aberto' && owedShown.length === 0);
                });
                brief = withPrices(script, [...owedShown.map((o) => ({ who: o.who, price: o.shows })), ...outcomes]);
              }
              messages.push({ role: 'tool', toolCallId: tc.id, toolName: tc.name, content: brief ? 'Roteiro entregue.' : 'Roteiro vazio: preencha beats e hook.' });
              continue;
            }
            const spoiler = this.spoiler(tc.name, tc.arguments, realAI ? [...secretsBefore, ...secretsNow()] : [], tc.name === 'send_whisper' ? [...known, ...(readBrief(calls.find((t) => t.name === BRIEF_TOOL.name)?.arguments)?.reveals ?? [])] : known);
            // Pagamento recusado neste turno: o item não pode entrar "de graça" em uma chamada separada.
            const payer = receivesItem(tc.arguments);
            const unpaid = payer !== undefined && toolExecutions.some((t) => !t.committed && /insuficiente para gastar/i.test(t.output) && sameHero(t.args, payer));
            const asked = JSON.stringify([tc.name, tc.arguments]);
            // O mesmo pagamento, item ou condição, da mesma pessoa, já gravado desde a última cena: cobrar de novo seria em dobro.
            const entries = effectsOf(tc.arguments).filter((e) => e?.what !== 'hp' && e?.what !== 'pe').map(entryKey);
            const already = [...registeredSinceLastScene(this.db, campaignId, audience.mode === 'private' ? audience.targetPlayerId : undefined), ...toolExecutions]
              .filter((t) => t.committed)
              .flatMap((t) => effectsOf(t.args).map(entryKey));
            const repeated =
              tc.name === 'apply_consequences' &&
              (toolExecutions.some((t) => t.committed && JSON.stringify([t.toolName, t.args]) === asked) || (entries.length > 0 && entries.length === effectsOf(tc.arguments).length && entries.every((k) => already.includes(k))));
            // Cobrança igual à da cena anterior: só vale se alguém de fato pagou de novo agora.
            const losses = tc.name === 'apply_consequences' ? effectsOf(tc.arguments).filter(isLoss) : [];
            const echoed = losses.length > 0 && losses.every((e) => paidBefore.includes(entryKey(e)));
            const again = echoed ? await Promise.race([judging, new Promise<undefined>((r) => setTimeout(() => r(undefined), 3000).unref())]) : undefined;
            const stale = echoed && !losses.every((e) => again?.some((r) => heroOf(r.character) === heroOf(e.who) && (e.what === 'gold' ? r.goldSpent > 0 : Boolean(r.itemLost))));
            const execResult = ((audience.mode === 'private' && PUBLIC_ONLY_TOOLS.has(tc.name)) || (storyMode && DICE_TOOLS.has(tc.name)))
              ? { output: `Operação rejeitada: ${tc.name} não está disponível neste turno.`, stateChanged: false, failed: true }
              : spoiler
              ? { output: `Operação rejeitada: "${spoiler}" aparece na tela dos jogadores e conta um segredo. Refaça só com o que eles percebem.`, stateChanged: false, failed: true }
              : repeated || stale
              ? { output: 'Nada mudou na ficha: esta consequência já foi registrada.', stateChanged: false, failed: true }
              : unpaid
              ? {
                  output: 'Operação rejeitada: o pagamento foi recusado por saldo insuficiente, então o item não foi entregue.',
                  stateChanged: false,
                  failed: true,
                }
              : await executeGMTool(this.db, this.world, campaignId, tc.name, tc.arguments);
            const isUnauthorized =
              Boolean(execResult.failed) &&
              /rejeitada|não encontrado|não possui|insuficiente|bloqueada|excede/i.test(execResult.output);
            toolExecutions.push({
              toolName: tc.name,
              args: tc.arguments,
              authorized: !isUnauthorized,
              executed: true,
              committed: !execResult.failed,
              output: execResult.output,
            });
            if (
              tc.name === 'update_scene' &&
              Array.isArray(tc.arguments?.suggestedActions) &&
              tc.arguments.suggestedActions.length > 0
            ) {
              updatedSuggestionsInTurn = true;
            }
            if (!execResult.failed) {
              toolsExecuted.push(tc.name);
              toolOutputs.push(execResult.output);
            } else {
              failedTools.push({ tool: tc.name, output: execResult.output });
            }
            messages.push({
              role: 'tool',
              toolCallId: tc.id,
              toolName: tc.name,
              content: execResult.output,
            });
          }

          // A cena já veio completa com ferramentas de bastidor: outra ida ao modelo só atrasaria o jogador.
          const complete =
            stripInternalMetaTags(res.text).length >= 200 &&
            failedTools.length === failedBefore &&
            res.toolCalls.every((t) => BACKSTAGE_TOOLS.has(t.name));
          if (direct) break;
          if (!complete) continue;
        }

        finalNarration = res.text;
        break;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // O provedor caiu de repente: vale pedir mais uma vez. Recusa por excesso de pedidos já esperou por vaga.
        if (hurried && !retried && !/^Timeout da IA|\(4\d\d\)|Nenhuma chave/.test(message) && Date.now() - turnStarted < DIRECTION_LIMIT_MS) {
          retried = true;
          continue;
        }
        // Demorar não é falhar: as ações, os dados e o árbitro ainda contam uma cena.
        if (hurried && /^Timeout da IA/.test(message)) break;
        closeTrace('failed');
        return {
          toolsExecuted,
          error: message,
        };
      }
    }

    spoke();

    // Na vez do inimigo, o golpe dele não depende de o Mestre lembrar da ferramenta. Fugir ou se render encerra a luta antes.
    if (directed && !storyMode && audience.mode === 'public' && promptHint?.includes(ENEMY_TURN)) {
      const combat = this.db.getCombat(campaignId);
      const tokens = () => (this.db.getTacticalMap(campaignId)?.tokens ?? []).filter((t) => t.hpCurrent > 0);
      const queue = combat?.active ? combat.initiativeOrder.slice(combat.currentTurnIndex) : [];
      const end = queue.findIndex((e) => e.kind !== 'enemy');
      for (const entry of (end < 0 ? queue : queue.slice(0, end)).slice(0, 4)) {
        const foe = tokens().find((t) => t.id === entry.tokenId);
        const heroes = tokens().filter((t) => t.characterId);
        if (!foe || heroes.length === 0 || this.db.getCombat(campaignId)?.struckIn?.[foe.id] === combat!.round) continue;
        if (foe.conditions?.some((c) => CONDITION_RULES[c]?.cannotAct || CONDITION_RULES[c]?.cannotAttack)) continue;
        // O alvo é quem o Mestre pôs na cena com ele; sem isso, quem está mais perto.
        const plans = [...(brief?.beats ?? []).map((t, i) => `${brief?.causes?.[i] ?? ''} ${t}`), ...(brief?.npcs ?? []).map((n) => `${n.name} ${n.reaction}`)].filter((p) => [...contentStems(foe.name)].every((w) => contentStems(p).has(w)));
        const aimed = heroes.find((h) => plans.some((p) => normalizeText(p).split(' ').includes(normalizeText(h.name).split(' ')[0])));
        const target = aimed ?? [...heroes].sort((x, y) => squaresBetween(foe, x) - squaresBetween(foe, y))[0];
        const args = { attackerName: foe.name, targetName: target.name };
        const done = await executeGMTool(this.db, this.world, campaignId, 'resolve_attack', args);
        if (done.failed) continue;
        trace.steps.push({ stage: 'avaliacao', ms: 0, notes: [`O servidor atacou por ${foe.name}: o Mestre não pediu o golpe.`] });
        toolExecutions.push({ toolName: 'resolve_attack', args, authorized: true, executed: true, committed: true, output: done.output });
        toolsExecuted.push('resolve_attack');
        toolOutputs.push(done.output);
      }
    }

    // O plano pode ter nascido neste mesmo turno: a partir daí, o texto também precisa vir de quem não o leu.
    const secrets = realAI && camp?.phase === 'active' ? [...secretsBefore, ...secretsNow().filter((n) => !secretsBefore.some((s) => s.text === n.text))] : [];
    if (secrets.length > 0) direct = true;
    trace.isolated = direct;
    const told = (list: ToolExecutionRecord[], committed: boolean) =>
      list.filter((t) => t.committed === committed && !UNTOLD_TOOLS.has(t.toolName) && !isClerical(t.output)).map((t) => t.output);
    /** O que enviar a quem escreve a cena. No modo dirigido, nunca inclui a conversa do Mestre com os segredos. */
    let script: AIMessage[] = [];
    const writer = () => (direct ? [...narratorMessages, ...script] : messages);

    // As ferramentas já mudaram a mesa: o turno não pode terminar em silêncio
    if (!direct && !finalNarration.trim() && toolExecutions.length > 0) {
      try {
        const closing = await ask(
          'narracao',
          {
            model,
            messages: [...messages, { role: 'user', content: 'Narre agora o resultado final da cena, sem chamar ferramentas.' }],
            historyTools: turnTools,
            temperature: 0.7,
          },
          20000
        );
        finalNarration = closing.text;
      } catch {
        // usa o rascunho abaixo
      }
      if (!finalNarration.trim()) finalNarration = draftNarration;
    }

    finalNarration = stripInternalMetaTags(finalNarration);

    /** Sem o árbitro, o servidor ainda garante o mais evidente: uma queda com altura escrita machuca. */
    const enforceFall = async (): Promise<string[]> => {
      const happened: string[] = [];
      const charsList = this.db.listCharacters(campaignId);
      for (const act of roundActions) {
        const analyzed = analyzeIntent(act.content, camp?.currentScene || '');
        if (!analyzed.hasPhysicalRisk) continue;
        const heightMeters = parseFallHeightMeters(act.content);
        if (heightMeters === null || heightMeters < 3) continue; // Nunca inventa altura nem aplica dano < 3m

        const actorChar = charsList.find(
          (c) => c.name.toLowerCase() === (act.actorName || '').toLowerCase()
        );
        if (!actorChar) continue;

        const alreadyHandledForActor = toolExecutions.some(
          (t) =>
            t.committed &&
            ((t.toolName === 'resolve_hazard' &&
              String(t.args?.characterName || '').toLowerCase() === actorChar.name.toLowerCase()) ||
              (t.toolName === 'apply_consequences' && sameHero(t.args, actorChar.id)) ||
              (t.toolName === 'request_roll' &&
                String(t.args?.targetCharacterName || '').toLowerCase() === actorChar.name.toLowerCase()))
        );
        if (alreadyHandledForActor) continue;

        const boundedHeight = Math.min(60, heightMeters);
        const hazArgs = {
          characterName: actorChar.name,
          hazardType: 'fall',
          heightMeters: boundedHeight,
          reason: act.content.slice(0, 120),
        };
        const hazRes = await executeGMTool(this.db, this.world, campaignId, 'resolve_hazard', hazArgs);
        toolExecutions.push({
          toolName: 'resolve_hazard',
          args: hazArgs,
          authorized: !hazRes.failed,
          executed: true,
          committed: !hazRes.failed,
          output: hazRes.output,
        });
        if (!hazRes.failed) {
          toolsExecuted.push('resolve_hazard');
          toolOutputs.push(hazRes.output);
          happened.push(hazRes.output);
        }
      }
      return happened;
    };

    // Sem roteiro não há cena: ele é pedido de novo, já com o resultado das ferramentas à vista.
    let scripted = '';
    if (directed && !brief && !/"beats"/.test(finalNarration + draftNarration) && Math.max(finalNarration.trim().length, draftNarration.trim().length) < 80) {
      try {
        const res = await ask('roteiro', { model, messages: [...messages, { role: 'user', content: SCRIPT_MISSING }], tools: [BRIEF_TOOL], toolChoice: BRIEF_TOOL.name, temperature: 0.7 }, hurried ? 8000 : 15000, hurried ? 1 : 2);
        brief = readBrief(res.toolCalls.find((t) => t.name === BRIEF_TOOL.name)?.arguments);
        scripted = res.text;
      } catch {
        // Ficam as ações declaradas e os resultados oficiais.
      }
    }
    // O árbitro só completa o que o Mestre deixou passar: se ele atrasar muito mais que o Mestre, a mesa não espera.
    let giveUp: NodeJS.Timeout | undefined;
    const spentSoFar = Date.now() - turnStarted;
    const patience = Math.min(Math.max(1000, spentSoFar / 2), Math.max(300, ARBITER_LIMIT_MS - spentSoFar));
    const rulings = await Promise.race([judging, new Promise<undefined>((r) => (giveUp = setTimeout(() => r(undefined), patience)))]);
    clearTimeout(giveUp);
    for (const r of rulings ?? []) {
      const id = heroOf(r.character);
      if (!waitsReply(r) || held.some((h) => h.hero === heroName(r.character))) continue;
      if (toolExecutions.some((t) => t.committed && effectsOf(t.args).some((e) => isLoss(e) && heroOf(e.who) === id)) || this.db.listPendingDiceRequests(campaignId).some((d) => !d.resolved && heroOf(d.targetCharacterName) === id)) continue;
      for (const effects of effectsOfRuling(r)) held.push({ hero: heroName(r.character), args: { cause: offerCause(heroName(r.character)), effects } });
    }
    // Sem o árbitro, a perda esperava uma resposta. Ele chegou e diz que ninguém recebeu oferta: a pessoa largou o objeto, e pronto.
    for (const r of rulings ?? []) {
      if (!r.itemLost || offers(r)) continue;
      held.splice(0, held.length, ...held.filter((h) => h.hero !== heroName(r.character) || !effectsOf(h.args).some((e) => e.what === 'item' && isLoss(e))));
    }
    const offered = (rulings ?? []).filter(offers);
    if (offered.length > 0 && directed) trace.steps.push({ stage: 'avaliacao', ms: 0, notes: [`Oferta de ${offered.map((r) => r.character).join(', ')}. Resposta no roteiro: ${deal || 'nenhuma'}.`] });
    const inFight = foesUp().length > 0;
    /** Quem atacou sem que o roteiro mostre criatura alguma: a luta abre contra quem o jogador disse. */
    const menaces = new Map<string, string>();
    /** O inimigo caiu antes deste golpe. */
    const tooLate = directed && !inFight && fought();
    if (directed && ledgerEnabled && !inFight && !tooLate && audience.mode === 'public')
      for (const n of new Set((rulings ? rulings.filter((r) => r.attacks).map((r) => r.character) : roundActions.map((e) => e.actorName ?? '').filter((x) => heroOf(x) && hostile(x) && !against.get(heroOf(x)))))) {
        const foe = await threat(n);
        if (foe) menaces.set(n, String(muster(foe, n, brief)));
      }
    // O árbitro falhou: quem atacou ainda recebe o dado, pela própria fala.
    const acts: Ruling[] = rulings
      ? rulings.map((r) => ({
          ...r,
          ...(held.some((h) => h.hero === heroName(r.character)) ? { goldSpent: 0, itemLost: undefined } : {}),
          ...(r.attacks && !inFight ? { attacks: String(prey(r.attacks, r.character, brief) ?? menaces.get(r.character) ?? ANY_FOE) } : {}),
        }))
      : directed && ledgerEnabled
        ? [...new Set(roundActions.map((e) => e.actorName ?? ''))].filter((n) => heroOf(n) && hostile(n) && !against.get(heroOf(n))).map((n) => ({ character: n, goldSpent: 0, attacks: inFight ? speechOf(n) : String(prey(ANY_FOE, n, brief) ?? menaces.get(n) ?? ANY_FOE), dc: 13 }))
        : [];
    if (tooLate) {
      for (const a of acts.filter((a) => a.attacks)) sure.push(`O golpe de ${heroName(a.character)} não encontra mais ninguém de pé`);
      acts.splice(0, acts.length, ...acts.filter((a) => !a.attacks));
    }
    if (!rulings && !storyMode) for (const a of acts) this.world.markStriker(campaignId, a.character);
    const judged = acts.length ? await this.applyRulings(campaignId, acts, { storyMode, secret: audience.mode === 'private', executions: toolExecutions, noDeal, aim: (target, attacker) => nthFoe(speechOf(attacker)) ?? aim(target, attacker), spell: (who) => calledByName(who).find((a) => a.damageDice)?.name }) : [];
    // A magia que o jogador chamou pelo nome acontece, mesmo que o Mestre a tenha esquecido.
    if (directed && ledgerEnabled && !storyMode) judged.push(...(await castCalled(rulings, [...toolExecutions, ...judged])));
    for (const entry of judged) {
      toolExecutions.push(entry);
      if (entry.committed) {
        toolsExecuted.push(entry.toolName);
        toolOutputs.push(entry.output);
      } else failedTools.push({ tool: entry.toolName, output: entry.output });
    }
    const opened = this.db.getCombat(campaignId);
    if (opened?.active && opened.id !== fightBefore && !rulings && !foeInScript && declared.length > 0 && ![...against.values()].includes(false)) this.db.saveCombat(campaignId, { ...opened, doubtful: true });
    /** Com narrador à parte isto já entra no roteiro; com a cena já escrita, ela precisa ser refeita. */
    let untold = direct ? [] : judged.filter((e) => e.committed).map((e) => e.output);
    if (!rulings && realAI) {
      const fallen = await enforceFall();
      if (!direct) untold = fallen;
    }

    const isPrivateDelivery = audience.mode === 'private' && Boolean(audience.targetPlayerId);

    // Voz e imagem começam enquanto a ficha e a coerência são conferidas. Segredos nunca geram voz nem imagem.
    const delivery = new SceneDelivery(
      this.db,
      this.voiceGen,
      isPrivateDelivery ? undefined : this.imageGen,
      campaignId,
      turnStarted,
      !isPrivateDelivery && this.hasListeners(campaignId),
      // O modelo do Mestre descreve a imagem: na NVIDIA ele foi mais rápido que o modelo leve e não falhou nem respondeu em português.
      providerName === 'mock' ? undefined : { provider, model }
    );

    let replies: Promise<OfferReplies | undefined> | undefined;
    /** Sem árbitro, foi o Mestre quem decidiu cobrar: só uma recusa lida no texto o desmente. */
    const chargeSure = async (since?: string) => {
      const open = held.splice(0);
      held.push(...open.filter((h) => h.sure));
      await charge({ refused: [], gets: {}, tooBig: [] }, since);
      held.push(...open.filter((h) => !h.sure));
    };
    const readOffers = (scene: string): Promise<OfferReplies | undefined> => {
      const offered = [...new Set(held.map((h) => h.hero))].map((p) => ({ actor: p, text: roundActions.filter((e) => e.actorName === p).map((e) => e.content).join(' ') }));
      return ask('arbitro', {
        model: cfg.fastModel || model,
        messages: buildOfferMessages(offered, scene),
        tools: [OFFER_TOOL],
        toolChoice: OFFER_TOOL.name,
        temperature: 0,
      }, 6000, 2).then((res) => parseOffers(res, characters, offered)).catch(() => undefined);
    };
    /** O que já tinha acontecido quando o texto foi escrito. */
    let scriptedUpTo: Set<string> | undefined;
    /** Dados e golpes que caíram na mesa enquanto o texto era escrito: a próxima cena conta. */
    const untoldNow = () =>
      (scriptedUpTo ? this.db.listStoryEvents(campaignId, 200) : [])
        .filter((e) => !scriptedUpTo!.has(e.id) && (e.type === 'roll_result' || e.metadata?.card === 'fight' || (e.metadata?.registered && !toolExecutions.some((t) => t.output.includes(e.content)))))
        .map((e) => e.id);
    const unmet = new Set<string>();
    /** Fica com a cena: na próxima, ninguém "devolve" o que nunca saiu. */
    const unpaid: Array<{ hero: string; amount: number }> = [];
    /** Cobra o que foi aceito e entrega o que foi comprado. Sem resposta nenhuma, quem decide é a conferência, pelo texto. */
    const charge = async (answer: OfferReplies, since?: string) => {
      // Uma cena posterior já pode ter cobrado: a leitura atrasada não cobra de novo.
      const events = since ? this.db.listStoryEvents(campaignId, 60) : [];
      // O que o jogador ofereceu de novo depois é outra compra, com a sua própria cobrança.
      const paidLater = events
        .slice(events.findIndex((e) => e.id === since) + 1)
        .flatMap((e) => effectsOf((e.metadata?.registered as { args?: Record<string, unknown> } | undefined)?.args ?? {}).filter((x) => !e.content.startsWith(`${offerCause(heroName(String(x.who)))}:`)));
      for (const h of held.splice(0)) {
        if (answer.refused.includes(h.hero)) {
          unmet.add(h.hero);
          for (const e of effectsOf(h.args)) if (isLoss(e) && e.what === 'gold') unpaid.push({ hero: h.hero, amount: Number(e.amount) });
          const scene = since && this.db.listStoryEvents(campaignId, 60).find((e) => e.id === since);
          if (scene) this.db.updateEventMetadata(campaignId, scene.id, { ...scene.metadata, unpaid });
          continue;
        }
        const committed = [...paidLater, ...toolExecutions.filter((t) => t.committed).flatMap((t) => effectsOf(t.args).length ? effectsOf(t.args) : t.toolName === 'update_character' && Number(t.args.goldDelta) < 0 ? [{ who: t.args.characterName, what: 'gold', change: 'lose' }] : t.toolName === 'trade' ? [{ who: t.args.characterName, what: t.args.itemName && t.args.action !== 'buy' ? 'item' : 'gold', change: 'lose' }] : [])];
        if (effectsOf(h.args).some((e) => isLoss(e) && committed.some((c) => isLoss(c) && c.what === e.what && heroOf(c.who) === heroOf(h.hero)))) continue;
        const bought = answer.gets[h.hero];
        const given = bought && !isMoney(bought) && ![...effectsOf(h.args), ...committed].some((e) => isGain(e) && e.what === 'item' && heroOf(e.who) === heroOf(h.hero));
        const fits = effectsOf(h.args).filter((e) => !(answer.tooBig.includes(h.hero) && isGain(e) && e.what === 'item'));
        const args = given ? { ...h.args, effects: [...fits, { who: h.hero, what: 'item', change: 'gain', name: bought, nature: 'coisa_que_se_guarda' }] } : { ...h.args, effects: fits };
        const done = await executeGMTool(this.db, this.world, campaignId, 'apply_consequences', args);
        toolExecutions.push({ toolName: 'apply_consequences', args, authorized: !done.failed, executed: true, committed: !done.failed, output: done.output });
        if (done.failed) failedTools.push({ tool: 'apply_consequences', output: done.output });
        else {
          toolsExecuted.push('apply_consequences');
          toolOutputs.push(done.output);
        }
      }
      if (unmet.size > 0 && answer.refused.length > 0) trace.steps.push({ stage: 'avaliacao', ms: 0, notes: [`Oferta não aceita, nada cobrado: ${[...unmet].join(', ')}.`] });
    };
    /** O dado desta pessoa já decidiu, ou ainda vai decidir, o que a ação custa. */
    const spared = (hero: string) => decided.tries.some((t) => heroOf(t.actor) === heroOf(hero)) || openDice().some((d) => heroOf(d.targetCharacterName) === heroOf(hero));
    // Quem só falou nem entra na lista do árbitro, e isso também é seguro.
    const mild = (hero: string) => {
      const mine = (rulings ?? []).filter((r) => heroOf(r.character) === heroOf(hero));
      return Boolean(rulings) && roundActions.some((e) => heroOf(e.actorName) === heroOf(hero)) && mine.every((r) => !r.harm && !r.fallMeters);
    };

    /** Quem ficou em outro lugar e ninguém chamou: não aparece no texto. */
    let absent: string[] = [];
    const withoutAbsent = (text: string): string => {
      const bad = absentIn(text, absent, characters.map((c) => c.name), placesKnown(where, this.db.getWorldMap(campaignId)));
      if (bad.length === 0) return text;
      const cut = trimNarration(text, bad);
      if (cut) return cut;
      // O texto era quase todo sobre quem não está ali: o roteiro já limpo conta a cena.
      const script = brief ? [...brief.beats, brief.hook].filter(Boolean).join(' ') : '';
      return contentStems(script).size >= 5 ? script : dropSentences(text, bad) || text;
    };
    if (direct) {
      // O que depende de um dado, ou foi recusado, não aconteceu: o narrador nem fica sabendo que estava previsto.
      const pending = this.db.listPendingDiceRequests(campaignId).filter((d) => !d.resolved && (audience.mode === 'public' || d.targetCharacterName === roundActions[0]?.actorName));
      const waiting = [...new Set(pending.map((d) => heroName(d.targetCharacterName)))];
      const concerns = (t: ToolExecutionRecord, id: string) => sameHero(t.args, id);
      const refusedTo = this.db
        .listCharacters(campaignId)
        .filter((c) => toolExecutions.some((t) => !t.committed && SHEET_TOOLS.has(t.toolName) && !isClerical(t.output) && concerns(t, c.id)) && !toolExecutions.some((t) => t.committed && concerns(t, c.id)))
        .map((c) => c.name);
      const shownBefore = this.db
        .listStoryEvents(campaignId, 60)
        .filter((e) => e.type === 'narration' || (audience.mode === 'private' && e.targetPlayerId === audience.targetPlayerId && e.metadata?.deliveryChannel === 'player_private'))
        .slice(-3)
        .map((e) => e.content);
      const drafted = brief ?? briefFromDraft(scripted || ([finalNarration, draftNarration].find((d) => d.trim().length >= (directed ? 80 : 1)) ?? ''), roundActions.map((e) => `${e.actorName || 'Alguém'} tenta: ${e.content}`));
      scriptedUpTo = new Set(this.db.listStoryEvents(campaignId, 200).map((e) => e.id));
      const official = decidedSinceLastScene(this.db, campaignId, factOwnerOf(audience));
      // Um segredo só sai para quem o procurou nesta rodada, acertou um dado ou já falava dele.
      const earned = (finder: string, secret: string) => {
        const by = finder ? heroName(finder) : undefined;
        const mine = roundActions.filter((e) => !by || e.actorName === by);
        if (official.winners.some((w) => !by || w === by)) return true;
        if (mine.length === 0) return false;
        const names = contentStems([...this.db.listNPCs(campaignId).map((n) => n.name), ...characters.map((c) => c.name)].join(' '));
        const heroNames = contentStems(characters.map((c) => c.name).join(' '));
        const about = contentStems(mine.map((e) => e.content).join(' '));
        // Quem pagou pela resposta também a mereceu.
        // Mas só a resposta do que perguntou: o nome de quem procurava já basta.
        if (by !== undefined && spenders.has(by)) return [...contentStems(secret)].some((w) => about.has(w) && !heroNames.has(w));
        return !seekers || mine.some((e) => seekers!.includes(e.actorName ?? '')) || [...contentStems(secret)].some((w) => about.has(w) && !names.has(w));
      };
      const sought = (by: string) => Boolean(seekers?.includes(heroName(by))) || official.winners.includes(heroName(by));
      const merited = keepEarned(drafted, earned, secrets, sought);
      // Luta encerrada: o que o roteiro previa do inimigo foi escrito antes de saber o fim.
      const settled = official.fightOver ? { ...merited, hook: '', npcs: [] } : merited;
      const foes = (this.db.getTacticalMap(campaignId)?.tokens ?? []).filter((t) => !t.characterId).map((t) => t.name);
      const fighters = [...struck, ...toolExecutions.filter((t) => t.toolName === 'resolve_attack' && t.committed)].flatMap((t) => [String(t.args.attackerName), String(t.args.targetName)]);
      /** Quem trocou golpes já resolvidos: o que aconteceu com ele é o registro que diz, não o que o Mestre previu. */
      const blows = foes.filter((f) => fighters.some((n) => normalizeText(n) === normalizeText(f)));
      const minds = this.db.listNPCs(campaignId).flatMap((n) => (n.knows ?? []).map((text) => ({ from: 'agenda' as const, npc: n.name, text })));
      /** Atacado e nunca acertado: dito como fato, porque só "errou" ainda virava ferimento no texto. */
      /** O que só existe na lembrança do jogador: quem escreve a cena precisa saber que ninguém a confirma. */
      const stranger = brief?.npcs[0]?.name ?? 'Quem está por perto';
      const imagined = (): Array<{ of: string; line: string }> => [
        ...[...recalled.had].filter(([hero, thing]) => recalled.recalls.has(hero) && !recalled.making.has(hero) && neverSeen(this.db, campaignId, thing)).map(([hero, thing]) => (unreal.set(hero, thing), { of: thing, line: `${hero} não tem ${thing} nenhum, e isso nunca apareceu na história: a mão está vazia. ${stranger} estranha e diz que não sabe do que se trata` })),
        ...compiled.unheard.map((name) => ({ of: name, line: `Ninguém na história conhece ${name}, e nada do que foi dito sobre esse nome aconteceu. ${stranger} diz que nunca ouviu falar` })),
      ];
      const unhurt = () => {
        const swings = [...struck, ...toolExecutions.filter((t) => t.toolName === 'resolve_attack' && t.committed)].filter((t) => /ACERTO|ERROU/.test(t.output));
        return characters.filter((c) => swings.some((t) => heroOf(t.args.targetName) === c.id) && !swings.some((t) => heroOf(t.args.targetName) === c.id && /ACERTO/.test(t.output))).map((c) => `Nenhum golpe toca ${c.name}, que termina a cena sem ferimento novo`);
      };
      const quiet = fought() ? foes.filter((f) => !blows.includes(f)) : [];
      const plan = sanitizeBrief(dropStale(dropDeeds(withholdOutcomes(dropPhantomBlows(dropMinds(settled, minds, [...known, ...shownBefore]), quiet, characters.map((c) => c.name)), [...waiting, ...refusedTo]), characters.filter((c) => idle(c.name)).map((c) => c.name), blows), shownBefore, characters.map((c) => c.name)), secrets, known);
      // O lugar e quem está nele, decididos junto com a cena. Com um dado aberto, ninguém chegou a lugar nenhum ainda.
      const map = this.db.getWorldMap(campaignId);
      const open = waiting.length > 0;
      const going = audience.mode === 'public' ? placeAfter(where, placesKnown(where, map), brief?.place, brief?.newPlace) : where.place;
      const choices = placesKnown(where, map);
      const safe = findLeaks(going, secrets, known).length > 0 && !nodeAt(map, going) ? where.place : going;
      const heroBeats = (hero: string, script: SceneBrief | undefined = brief) => (script?.beats ?? []).filter((_, i) => heroOf(script?.causes?.[i]) === heroOf(hero)).join(' ');
      const route: Journey = audience.mode === 'public'
        ? journey(where, {
            chosen: safe,
            known: choices,
            trips,
            answers: readTrips(trips, brief?.goes),
            steps: (rulings ?? []).map((r) => ({ who: heroName(r.character), goes: r.goes, seeks: r.seeks, strikes: r.strikes, acts: r.acts })),
            speeches: [...new Set(roundActions.map((e) => e.actorName ?? ''))].map((n) => ({ who: heroOf(n) ? heroName(n) : n, text: roundActions.filter((e) => (e.actorName ?? '') === n).map((e) => e.content).join(' ') })),
            rolling: pending.map((d) => ({ who: heroName(d.targetCharacterName), reason: d.reason })),
          })
        : { place: where.place, arrived: [], misled: [] };
      const place = route.place;
      const reached = !samePlace(place, where.place);
      // O Mestre trocou a ação por um passeio: o que o jogador escreveu é o que acontece.
      const swapped = roundActions.filter((e) => route.misled.includes(heroName(e.actorName ?? '')) && (samePlace(safe, where.place) ? false : true)).filter((e) => { const did = contentStems(heroBeats(e.actorName ?? '')); return trips.some((t) => t.who === heroName(e.actorName ?? '')) || ![...contentStems(e.content)].some((w) => did.has(w)); });
      const npcNames = [...new Set([...this.db.listNPCs(campaignId).map((n) => n.name), ...where.here, ...Object.keys(where.away)])].map((name) => ({ name }));
      const asNpc = (said: string) => {
        const hit = findByName(npcNames, said);
        return hit.status === 'found' ? [hit.entry.name] : [];
      };
      const everTold = this.db.listStoryEvents(campaignId, 200).filter((e) => e.type === 'narration').map((e) => e.content);
      /** Quem está longe não "passa a andar junto": primeiro precisa chegar. Mudar alguém de lugar pede um fato desta cena: o que o jogador disse, ou um acontecimento novo com o nome da pessoa. O que já se leu antes é lembrança. */
      const happened = [...roundActions.map((e) => e.content), ...(brief?.beats ?? []), ...(brief?.npcs ?? []).map((n) => `${n.name}: ${n.reaction}`)];
      const moves = (brief?.moves ?? []).flatMap((m) => asNpc(m.name).filter((name) => {
        const line = happened.find((h) => isGrounded(m.proof, h));
        return line && [...contentStems(name)].some((w) => contentStems(line).has(w)) && repeatedSentences(m.proof, everTold).length === 0 && !(m.does === MOVES[0] && name in where.away);
      }).map((name) => ({ ...m, name })));
      // Voltaram a um lugar conhecido falando de alguém que está nesta cena: foi até essa pessoa que eles foram, mesmo que o lugar dela esteja anotado com outro nome.
      if (reached && choices.includes(place)) {
        for (const name of called_) if ((brief?.npcs ?? []).some((n) => asNpc(n.name).includes(name))) moves.push({ name, does: MOVES[1], proof: '' });
      }
      const met = (brief?.npcs ?? []).flatMap((n) => asNpc(n.name));
      const lately = everTold.at(-1) ?? '';
      const behind = reached
        ? stayBehind(where.place, place, {
            before: (brief?.hereBefore ?? []).flatMap(asNpc),
            met,
            // Se o Mestre escreveu a cena no lugar de partida, quem ele pôs nela estava lá.
            seen: [...(samePlace(place, safe) ? [] : met), ...npcNames.map((n) => n.name).filter((n) => lately && mentions(lately, n, choices))],
            people: this.db.listNPCs(campaignId).filter((n) => n.status !== 'dead').map((n) => ({ name: n.name, home: `${n.location ?? ''} ${n.role ?? ''}` })),
          })
        : [];
      const waitsDice = open && !reached;
      const stands: Whereabouts = audience.mode === 'public' && !waitsDice
        ? afterScene(where, place, { moves, met, behind, apart: brief?.apart?.flatMap((a) => (heroOf(a.who) ? [{ who: heroName(a.who), where: a.where }] : [])), heroes: characters.map((c) => c.name) })
        : where;
      absent = audience.mode === 'public' ? Object.keys(stands.away).filter((n) => !called_.includes(n) && !heroOf(n)) : [];
      const tries = waiting.map((name) => `${name}${roundActions.filter((e) => e.actorName === name).map((e) => `: ${e.content}`).join(' ')} (${pending.filter((d) => heroName(d.targetCharacterName) === name).map((d) => d.reason).join('; ')})`);
      if (swapped.length > 0) {
        const gone = swapped.map((e) => heroOf(e.actorName));
        const kept = plan.brief.beats.map((text, i) => ({ text, cause: plan.brief.causes?.[i] ?? '' })).filter((x) => !gone.includes(heroOf(x.cause)));
        plan.brief = { ...plan.brief, beats: [...swapped.map((e) => `${e.actorName}: ${e.content}`), ...kept.map((x) => x.text)], causes: [...swapped.map((e) => e.actorName ?? ''), ...kept.map((x) => x.cause)], hook: '' };
        trace.steps.push({ stage: 'avaliacao', ms: 0, notes: [`O roteiro trocou a ação de ${swapped.map((e) => e.actorName).join(', ')}: vale a fala do jogador.`] });
      }
      // Chegaram, e o roteiro continuou no lugar de partida: a cena passa a ser a da chegada, para o texto e o registro dizerem o mesmo.
      const astray = !reached || (samePlace(place, safe) && !open) ? [] : route.arrived.filter((n) => !namesPlace(heroBeats(n, open ? plan.brief : brief), place, where.place));
      if (astray.length > 0) {
        const others = plan.brief.beats.map((text, i) => ({ text, cause: plan.brief.causes?.[i] ?? '' })).filter((x) => heroOf(x.cause) && !astray.some((n) => heroOf(n) === heroOf(x.cause)));
        const arrival = `${astray.join(' e ')} ${astray.length > 1 ? 'chegam' : 'chega'} a outro lugar: ${place}${stands.here.length > 0 ? `. Ali ${stands.here.length > 1 ? 'estão' : 'está'} ${stands.here.join(' e ')}` : ''}`;
        // Com a cena já no lugar certo, só falta contar a chegada; o que o dado decide fica para depois.
        plan.brief = samePlace(place, safe)
          ? { ...plan.brief, beats: [arrival, ...plan.brief.beats], causes: [astray[0], ...(plan.brief.causes ?? [])] }
          : {
              ...plan.brief,
              beats: [...(open ? [] : astray.map((n) => `${n}: ${speechOf(n)}`)), arrival, ...others.map((x) => x.text)],
              causes: [...(open ? [] : astray), astray[0], ...others.map((x) => x.cause)],
              npcs: plan.brief.npcs.filter((n) => stands.here.some((h) => asNpc(n.name).includes(h))),
              hook: '',
            };
        trace.steps.push({ stage: 'avaliacao', ms: 0, notes: [`O roteiro ficou no lugar de partida: a cena passa a ser a chegada de ${astray.join(', ')} a ${place}.`] });
      }
      // Uma linha só para conferir destino, chegada e quem ficou.
      if (trips.length > 0 || reached || route.heading) trace.steps.push({ stage: 'avaliacao', ms: 0, notes: [...trips.map((t) => `Aonde ${t.who} foi: ${brief?.goes?.[t.key] || 'sem resposta do Mestre'}${route.misled.includes(t.who) ? ', mas o árbitro leu outra ação' : ''}.`), `Lugar: ${where.place} -> ${place}${route.heading ? `, à espera do dado para ${route.heading}` : ''}. Ali: ${stands.here.join(', ') || 'ninguém'}. Longe: ${Object.entries(stands.away).map(([n, at]) => `${n} em ${at}`).join(', ') || 'ninguém'}.`] });
      brief = dropAbsent(plan.brief, absent, characters.map((c) => c.name), placesKnown(where, map));
      if (audience.mode === 'public' && !waitsDice && (waiting.length === 0 || reached) && roundActions.length + decided.tries.length > 0) {
        const newcomer = stands.here.some((n) => !where.here.includes(n) && !(n in where.away));
        // O que já foi revelado e volta não abre nada.
        const toldBefore = new Set(this.db.listTurnTraces(campaignId, 8).flatMap((t) => t.reveals).map(normalizeText));
        const changed = toolExecutions.some((t) => t.committed && (['start_combat', 'end_combat', 'update_quest', 'resolve_attack'].includes(t.toolName) || effectsOf(t.args).some((e) => isGain(e) || isLoss(e))));
        let still = reached || newcomer || changed || fought() || brief.reveals.some((r) => !toldBefore.has(normalizeText(r))) ? 0 : where.still + 1;
        // Avisado, o Mestre ainda deixou tudo igual, e não há ninguém com quem conversar: o caminho da própria história se abre, e o grupo decide se segue.
        const next = nodeAhead(map);
        const opens = next && aheadFits() && still > 0 && isStalled(where) && stands.here.length === 0 ? [`Uma passagem se abre, e do outro lado está ${next.name}${next.description ? `: ${next.description}` : ''}`, `Uma passagem se abre para ${next.name}`].find((s) => findLeaks(s, secrets, known).length === 0) : undefined;
        if (opens) {
          brief = { ...brief, beats: [...brief.beats, opens], causes: [...(brief.causes ?? []), 'mundo'], hook: '' };
          this.world.updateWorldMap({ campaignId, addOrUpdateNodes: [{ ...next!, discovered: true }] });
          still = 0;
          trace.steps.push({ stage: 'avaliacao', ms: 0, notes: [`História parada há ${where.still} cenas: abriu-se o caminho para ${next!.name}.`] });
        }
        if (reached) {
          const node = nodeAt(map, place);
          if (node) this.world.updateWorldMap({ campaignId, addOrUpdateNodes: [{ ...node, discovered: true }], partyNodeId: node.id });
        }
        if (place && place !== this.db.getCampaignById(campaignId)?.currentScene) this.db.updateCampaignMeta(campaignId, { currentScene: place });
        this.db.saveWhereabouts(campaignId, { ...stands, still });
      } else if (audience.mode === 'public' && waitsDice) {
        // O dado segura o passo, mas o caminho que se abriu não se perde.
        this.db.saveWhereabouts(campaignId, { ...where, heading: route.heading });
      }
      if (audience.mode === 'public' && roundActions.length > 0 && !this.db.getCombat(campaignId)?.active) {
        // O grupo largou um caminho: o mundo não o traz de volta por conta própria.
        const { narrativePlan } = this.db.getCampaignSecrets(campaignId);
        const ahead = nodeAhead(map);
        const scene_ = { actions: roundActions.map((e) => e.content), place, names: [...characters.map((c) => c.name), ...this.db.listNPCs(campaignId).map((n) => n.name)], ...(ahead ? { ahead: `${ahead.name} ${ahead.description ?? ''}` } : {}) };
        const pulls = (text: string) => pullsBack(narrativePlan, text, scene_);
        const kept = brief.beats.map((text, i) => ({ text, cause: brief!.causes?.[i] ?? '' })).filter((b) => heroOf(b.cause) || !pulls(b.text));
        const dropped = [...brief.beats.filter((b) => !kept.some((k) => k.text === b)), ...(pulls(brief.hook) ? [brief.hook] : [])];
        if (dropped.length > 0) {
          brief = { ...brief, ...(kept.length > 0 ? { beats: kept.map((k) => k.text), causes: kept.map((k) => k.cause) } : {}), ...(pulls(brief.hook) ? { hook: '' } : {}) };
          trace.steps.push({ stage: 'avaliacao', ms: 0, notes: dropped.map((d) => `Puxava o grupo para o que ele largou: ${d}`) });
        }
        // Só um aviso não trazia a promessa de volta. O que está no roteiro, quem escreve conta.
        const due = waiting.length === 0 ? promiseDue(this.db, campaignId, [...brief.beats, brief.hook, ...brief.npcs.flatMap((n) => [n.reaction, n.says ?? ''])].join(' '), stands.here) : undefined;
        if (due && findLeaks(due, secrets, known).length === 0) {
          brief = { ...brief, beats: [...brief.beats, due], causes: [...(brief.causes ?? brief.beats.map(() => '')), 'mundo'] };
          trace.steps.push({ stage: 'avaliacao', ms: 0, notes: [`Promessa esquecida no roteiro: ${due}`] });
        }
      }
      await recall(MEMORY_GRACE_MS);
      // A lembrança inventada entra no roteiro como acontecimento: só como aviso, quem escreve a confirmava. O que o Mestre escreveu tratando-a como verdade sai.
      const deny = (myths: Array<{ of: string; line: string }>) => {
        if (myths.length === 0) return;
        const folk = contentStems([...this.db.listNPCs(campaignId).map((n) => n.name), ...characters.map((c) => c.name)].join(' '));
        const roots = new Set(myths.flatMap((m) => [...contentStems(m.of)]).filter((w) => !folk.has(w)));
        const cites = (s = '') => [...contentStems(s)].some((w) => roots.has(w));
        brief = { ...brief!, beats: [...myths.map((m) => m.line), ...brief!.beats.filter((b) => !cites(b))], npcs: brief!.npcs.map((n) => ({ ...n, ...(cites(n.reaction) ? { reaction: 'estranha o que ouviu' } : {}), ...(cites(n.says) ? { says: '' } : {}) })), ...(cites(brief!.hook) ? { hook: '' } : {}) };
      };
      deny(imagined());
      // A resposta sobre o passado também entra como acontecimento, e o servidor confere se ela chegou ao texto.
      const past = settleAnswers({
        answers: (brief.answers ?? []).map((a) => ({ ...a, who: heroName(a.who) })),
        asks: recalled.asks,
        unread: !heardPast,
        speeches: [...new Set(roundActions.map((e) => e.actorName ?? ''))].filter((n) => heroOf(n) && !waiting.includes(n) && !unreal.has(n)).map((who) => ({ who, text: declared.filter((d) => d.actor === who).map((d) => d.text).join(' ') })).filter((s) => s.text),
        facts: factsFor(this.db.getWorldFacts(campaignId), factOwnerOf(audience)),
        known: [...known, ...compiled.record],
        characters,
        people: [...characters.map((c) => c.name), ...this.db.listNPCs(campaignId).map((n) => n.name)],
      });
      owedAnswers = past.told.filter((a) => findLeaks(a.line, secrets, known).length === 0);
      const planned = [...brief.beats, ...brief.npcs.map((n) => n.says ?? '')].join(' ');
      const lines = owedAnswers.filter((a) => !answersIn(planned, a.adds)).map((a) => a.line);
      for (const b of past.blank) {
        // O que a pessoa afirma, fora das perguntas, é que pode ser uma lembrança inventada.
        const stated = contentStems(speechOf(b.who).replace(/[^.!?…:;]*\?/g, ''));
        const claims = [...contentStems(b.about)].some((w) => stated.has(w)) && !recalled.making.has(b.who) && !inPack(b.who, b.about) && neverSeen(this.db, campaignId, b.about, true);
        if (!claims && !recalled.asks.has(b.who) && !/\?/.test(speechOf(b.who))) continue;
        if (claims) unreal.set(b.who, b.about);
        if (claims) deny([{ of: b.about, line: `${b.who} não tem nem conhece ${b.about} de verdade: isso nunca apareceu na história. ${stranger} estranha e diz que não sabe do que se trata` }]);
        else lines.push(`${b.who} procura na memória e não encontra: não sabe a resposta`);
      }
      if (lines.length > 0) brief = { ...brief, beats: [...lines, ...brief.beats] };
      if (past.told.length + past.blank.length > 0) trace.steps.push({ stage: 'avaliacao', ms: 0, notes: [...past.told.map((a) => `Resposta do passado: ${a.line}`), ...past.blank.map((b) => `Sem registro para ${b.who}: ${b.about}`)] });
      known.push(...brief.reveals);
      trace.reveals = brief.reveals;
      if (plan.removed.length > 0) trace.steps.push({ stage: 'avaliacao', ms: 0, notes: plan.removed.map((r) => `Roteiro contava um segredo: ${r}`) });
      script = [{ role: 'user', content: briefLines(brief, [...official.lines, ...held.flatMap((h) => effectsOf(h.args).filter(isLoss).map((e) => `${h.hero} oferece ${e.what === 'gold' ? `${e.amount} moedas` : e.name}${noDeal ? `. A outra pessoa não pega nada: tudo continua na mão de ${h.hero}` : `. Se a outra pessoa não aceitar, isso continua na mão de ${h.hero}. Se aceitar e foi por uma resposta, a resposta aparece na cena`}`)), ...(noDeal && held.length === 0 ? (rulings ?? []).filter((r) => r.goldSpent > 0 || r.offersItem).map((r) => heroName(r.character)) : []).map((n) => `As moedas de ${n} continuam com ${n}`), ...sure, ...unhurt(), ...standing(this.db, campaignId), ...registeredSinceLastScene(this.db, campaignId, audience.mode === 'private' ? audience.targetPlayerId : undefined).map((r) => r.output), ...told(toolExecutions, true)].filter((o, i, all) => all.indexOf(o) === i), told(toolExecutions, false), audience.mode === 'public' && roundActions.length > 0 ? silent : [], tries, diceSinceLastScene(this.db, campaignId).length > 0, blows.length > 0 && waiting.length === 0) }];
      shownBefore.push(...instructionsIn(script[0].content));
      // O registro de um golpe é para o Mestre saber, não para a mesa ler.
      shownBefore.push(...rollsSince(this.db, campaignId, factOwnerOf(audience)).filter((e) => e.metadata?.attack).map((e) => e.content), ...[...struck, ...toolExecutions.filter((t) => t.toolName === 'resolve_attack' && t.committed)].map((t) => inWords(t.output)));
      // A imagem parte do que foi decidido: esperar o texto só a atrasaria.
      delivery.sketch([...brief.beats, ...brief.npcs.map((n) => `${n.name}: ${n.reaction}`), ...tries, brief.hook].filter(Boolean).join('\n'));
      const after = this.db.getLatestPublicNarrationId(campaignId) ?? undefined;
      const live = cfg.liveText && audience.mode === 'public' && realAI
        ? new LiveScene(
            {
              secrets,
              known,
              shownBefore,
              characters: characters.filter((c) => !autoPlayed(this.db, campaignId).some((a) => a.name === c.name)),
              declared: this.db.listStoryEvents(campaignId, 40).filter((e) => e.type === 'player_action' && e.visibility === 'public').map((e) => e.content),
              silent: roundActions.length > 0 && !this.db.getCombat(campaignId)?.active ? silent : [],
              absent,
              places: placesKnown(where, map),
            },
            (text) => {
              if (!isLatest()) return;
              trace.firstTextMs ??= Date.now() - turnStarted;
              this.onDraft(campaignId, { text, after });
            }
          )
        : undefined;
      let soFarWritten = '';
      const write = () =>
        ask('narracao', { model, messages: writer(), temperature: 0.85, ...(live ? { onText: (soFar: string) => live.push(stripInternalMetaTags((soFarWritten = soFar))) } : {}) }, hurried ? WRITER_LIMIT_MS : 25000, hurried ? 1 : 2);
      try {
        const began = Date.now();
        // Uma recusa rápida do provedor merece outra tentativa; uma demora, não.
        const res = await write().catch((err) => {
          if (!hurried || soFarWritten || Date.now() - began > 3000) throw err;
          return write();
        });
        finalNarration = stripInternalMetaTags(res.text);
        live?.finish(finalNarration);
      } catch {
        // O que a mesa já leu continua valendo, até a última frase inteira.
        finalNarration = wholeSentences(stripInternalMetaTags(soFarWritten)).trim();
        if (finalNarration.length < 80) finalNarration = '';
        else live?.finish(finalNarration);
      }
      // Vale o que a mesa leu, não o que o roteiro previa.
      replies = held.length > 0 && finalNarration.trim() ? readOffers(finalNarration) : undefined;
      if (replies) {
        let over: NodeJS.Timeout | undefined;
        const answer = await (audience.mode === 'private' ? replies : Promise.race([replies.then((a) => a ?? null), new Promise<undefined>((r) => (over = setTimeout(() => r(undefined), OFFER_GRACE_MS)))]));
        clearTimeout(over);
        if (answer) await charge(answer);
        else if (answer === null && providerName !== 'nvidia') await chargeSure();
        else trace.steps.push({ stage: 'avaliacao', ms: 0, notes: ['A leitura da oferta não chegou a tempo: a cena sai sem cobrar, e a ficha é acertada em seguida.'] });
      }
      // Antes de qualquer outro corte: sem a frase que diz o nome, a fala seguinte ficaria solta e pareceria de outra pessoa.
      finalNarration = withoutAbsent(finalNarration);
      // Frase que voltou de uma cena anterior sai, desde que ninguém que agiu fique sem resposta.
      const fresh = trimNarration(finalNarration, repeatedSentences(finalNarration, shownBefore));
      const answered = (t: string) => roundActions.filter((e) => e.actorName && normalizeText(t).includes(normalizeText(e.actorName).split(' ')[0])).length;
      if (fresh && answered(fresh) === answered(finalNarration)) finalNarration = fresh;
      // Número de ficha é da ficha.
      finalNarration = trimNarration(finalNarration, sheetTalk(finalNarration)) ?? finalNarration;
      // Quem perguntou sai da cena com a resposta, mesmo que o narrador a tenha esquecido.
      const missing = finalNarration.trim() ? owedAnswers.filter((a) => !answersIn(finalNarration, a.adds)) : [];
      if (missing.length > 0) finalNarration = `${finalNarration.trimEnd()}\n\n${missing.map((a) => a.line).join(' ')}`;
      // Sem narrador, o roteiro já limpo ainda conta a cena.
      if (!finalNarration.trim()) finalNarration = [...brief.beats, ...brief.npcs.map((n) => `${n.name}: ${n.reaction}`), brief.hook].filter(Boolean).join('\n\n');
      trace.intents = brief.intents.map((i) => ({ ...i, action: i.action ?? '', modality: i.modality ?? 'done' }));
    }

    /** Último recurso: só o que a ficha mostra que mudou, em palavras da mesa. Resposta de ferramenta nunca vira cena. */
    const neutralNarration = () => {
      const refusals = [...failedTools.map((f) => f.output), ...ledger.mismatches];
      const lines = this.db.listCharacters(campaignId).flatMap((now) => {
        const old = characters.find((c) => c.id === now.id);
        if (!old) return [];
        const gone = (a: string[], b: string[]) => a.filter((x) => !b.includes(x));
        const items = [old, now].map((c) => c.inventory.map((i) => i.name));
        const got = gone(items[1], items[0]);
        const lost = gone(items[0], items[1]);
        const felt = gone(now.conditions, old.conditions);
        return [
          ...(now.hpCurrent < old.hpCurrent ? [`${now.name} sai ferido disso.`] : now.hpCurrent > old.hpCurrent ? [`${now.name} recupera as forças.`] : []),
          ...(now.gold < old.gold ? [`${now.name} entrega ${old.gold - now.gold} PO.`] : now.gold > old.gold ? [`${now.name} recebe ${now.gold - old.gold} PO.`] : []),
          ...(got.length ? [`${now.name} agora leva: ${got.join(', ')}.`] : []),
          ...(lost.length ? [`${now.name} fica sem: ${lost.join(', ')}.`] : []),
          ...(now.gold === old.gold && refusals.some((r) => r.includes(now.name) && /insuficiente|não (?:comprou|tem dinheiro)/i.test(r)) ? [`${now.name} não tem dinheiro para isso, e nada muda de mãos.`] : []),
          ...(felt.length ? [`${now.name} está: ${felt.join(', ')}.`] : []),
        ];
      });
      const open = [...new Set(openDice().map((d) => heroName(d.targetCharacterName)))];
      if (decidedSinceLastScene(this.db, campaignId, factOwner).fightOver) {
        const down = (this.db.getTacticalMap(campaignId)?.tokens ?? []).filter((t) => !t.characterId && t.hpCurrent <= 0).map((t) => t.name);
        lines.unshift(`${down.length ? `${down.join(' e ')} ${down.length > 1 ? 'caem' : 'cai'} e não se ${down.length > 1 ? 'levantam' : 'levanta'} mais. ` : ''}A luta acabou.`);
      }
      if (open.length > 0) return [...lines, `Tudo para por um instante. O próximo movimento de ${open.join(' e ')} decide o que acontece.`].join(' ');
      return `${lines.length ? lines.join(' ') : `A cena em ${camp?.currentScene || 'sua jornada'} permanece sob tensão enquanto o grupo avalia o próximo passo.`}\n\nO que vocês fazem agora?`;
    };

    // Conferência da ficha: nenhum dano, morte, pagamento ou item narrado é publicado sem registro no servidor
    const free = autoPlayed(this.db, campaignId).map((c) => c.name);
    const declaredActions = this.db
      .listStoryEvents(campaignId, 40)
      .filter((e) => e.type === 'player_action' && (e.visibility === 'public' || e.targetPlayerId === audience.targetPlayerId))
      .map((e) => e.content);
    let audit: SceneAudit | undefined;
    /** Quem agiu, o que usou e o que foi decidido sem dado, na última versão lida. */
    let sceneFacts: SceneFacts | undefined;
    const ledger: LedgerReport = { status: 'ok', applied: [], mismatches: [] };
    const factOwner = factOwnerOf(audience);
    const still = [
      ...this.db.listNPCs(campaignId).filter((n) => n.status === 'dead').map((n) => `${n.name} (morto)`),
      ...this.db.listCharacters(campaignId).flatMap((c) => {
        const stuck = activeConditions(c).filter((x) => x.cannotAct).map((x) => x.name);
        if (stuck.length > 0) return [`${c.name} (${stuck.join(', ')})`];
        return audience.mode === 'public' && roundActions.length > 0 && !this.db.getCombat(campaignId)?.active && silent.includes(c.name) ? [`${c.name} (não declarou nada)`] : [];
      }),
    ];
    const before = registeredSinceLastScene(this.db, campaignId, factOwner).filter((r) => !toolOutputs.some((o) => o.includes(r.output)));
    const rewriteRequest = (current: string, wrong: string[]) => ({
      model,
      messages: [
        ...writer(),
        { role: 'assistant' as const, content: current },
        {
          role: 'user' as const,
          content: `[CONFERÊNCIA DO SERVIDOR]\nA narração tem problemas:\n- ${wrong.join('\n- ')}${
            ledger.applied.length ? `\nRegistrado na ficha:\n- ${ledger.applied.join('\n- ')}` : ''
          }\nReescreva a narração inteira respeitando exatamente esses resultados, sem linguagem técnica e sem acrescentar novos ferimentos, pagamentos ou itens.`,
        },
      ],
      ...(direct ? {} : { historyTools: turnTools }),
      temperature: 0.4,
    });
    /** A cena mandou rolar, mas ninguém abriu a rolagem: sem isto o jogador fica sem botão para apertar. */
    const openRolls = async (facts: SceneFacts | undefined): Promise<void> => {
      for (const roll of storyMode ? [] : facts?.rolls ?? []) {
        const id = heroOf(roll.character);
        if (!id || certain.includes(heroName(roll.character)) || this.db.listPendingDiceRequests(campaignId).some((d) => !d.resolved && heroOf(d.targetCharacterName) === id)) continue;
        const args = { targetCharacterName: roll.character, reason: roll.reason, attribute: roll.attribute, dc: roll.dc };
        const opened = await executeGMTool(this.db, this.world, campaignId, 'request_roll', args);
        if (opened.failed) continue;
        toolExecutions.push({ toolName: 'request_roll', args, authorized: true, executed: true, committed: true, output: opened.output });
        toolsExecuted.push('request_roll');
        toolOutputs.push(opened.output);
      }
    };
    const ledgerRequest = (current: string, facts: ReturnType<typeof factsFor>) => ({
      model: cfg.fastModel || model,
      messages: buildLedgerMessages({
        narration: current,
        playerActions: roundActions.map((e) => `${e.actorName || 'Jogador'}: ${e.content}`),
        characters: this.db.listCharacters(campaignId),
        executions: [...before, ...toolExecutions],
        facts,
        rolls: diceSinceLastScene(this.db, campaignId),
        still,
        waiting: openDice().map((d) => `${heroName(d.targetCharacterName)} (${d.reason})`),
      }),
      tools: [wantsOptions && openDice().length === 0 ? LEDGER_TOOL_WITH_OPTIONS : LEDGER_TOOL],
      toolChoice: LEDGER_TOOL.name,
      temperature: 0,
    });
    const paidAlready = (hero: string, amount: number | undefined) =>
      unmet.has(hero) ||
      (paidBefore.some((k) => k.startsWith(`${heroOf(hero)}|gold|lose|${amount ?? ''}`)) && Boolean(seekers) && !spenders.has(hero));
    const inUse = (hero: string, item: string) => (cited(hero, item) || this.db.listCharacters(campaignId).some((c) => c.id === heroOf(hero) && c.inventory.some((i) => i.equipped && i.name === item))) && !(rulings ?? []).some((r) => heroOf(r.character) === heroOf(hero) && r.itemLost);
    const notNew = (hero: string, item: string) => madeUp(undefined, hero, item) || matesOwn(rulings, hero, item) || (claimed(hero, item) && (Boolean(inPack(hero, item)) || !everOwned(hero, item))) || (Boolean(seekers) && (boughtBefore(hero, item) || (Boolean(inPack(hero, item)) && ownedBefore(hero, item))));
    /** As opções para os celulares vêm com a conferência do texto mais recente. */
    let optionsRead: Promise<string[] | undefined> | undefined;
    const showOptions = (options: string[] | undefined): boolean => {
      // Uma cena nova, ou um dado aberto, tem as próprias opções.
      if (!options?.length || !isLatest() || !delivery.isCurrent() || openDice().length > 0) return false;
      const safe = options.filter((x) => findLeaks(x, [...secrets, ...secretsNow()], [...known, finalNarration]).length === 0 && absentIn(x, absent, []).length === 0);
      if (safe.length === 0) return false;
      this.db.updateCampaignMeta(campaignId, { suggestedActions: safe });
      return true;
    };
    /** A conferência que passou do prazo da cena e ainda está respondendo. */
    let reading: { answer: Promise<AIGenerateResult>; listed: ToolExecutionRecord[] } | undefined;
    /** O que a cena mostra recusado volta para quem pagou. */
    const giveBack = async (res: AIGenerateResult, listed: ToolExecutionRecord[], scene: string) => {
      for (const back of parseUndone(res, listed, scene)) {
        const effects = effectsOf(back.args).filter((e) => isLoss(e) && !e.to).map((e) => ({ ...e, change: 'gain' }));
        if (!toolExecutions.includes(back) || back.toolName !== 'apply_consequences' || effects.length === 0 || effects.length !== effectsOf(back.args).length) continue;
        const undo = await executeGMTool(this.db, this.world, campaignId, 'apply_consequences', { cause: 'Recusado e devolvido', effects });
        if (!undo.failed) back.committed = false;
      }
    };
    /** A conferência não respondeu a tempo e a cena já saiu: o que ela contou ainda precisa chegar à ficha. */
    const settleLate = async (scene: string, stands: () => boolean, fight: boolean): Promise<boolean> => {
      const begun = await reading?.answer.catch(() => undefined);
      const listed = begun ? reading!.listed : [...before, ...toolExecutions];
      if (!begun && providerName === 'nvidia') await new Promise((r) => setTimeout(r, BUSY_MS));
      const res = begun ?? (await ask('conferencia', ledgerRequest(scene, []), 20000, 1));
      if (!begun && wantsOptions && stands()) showOptions(parseOptions(res));
      const changes = parseLedgerResponse(res);
      if (!changes || !stands()) return false;
      await giveBack(res, listed, scene);
      // O árbitro que se atrasou ainda sabe quanto o jogador disse que pagava.
      const spoken = rulings ?? (await judging.catch(() => undefined));
      const late = await applyNarratedChanges({ db: this.db, world: this.world, campaignId, narration: scene, changes, executions: [...before, ...toolExecutions], paidBefore: paidAlready, fight, late: true, spared, mild, notNew, inUse, offered: (hero) => spoken?.find((r) => heroOf(r.character) === heroOf(hero))?.goldSpent });
      toolExecutions.push(...late.applied);
      if (isLatest()) await openRolls(parseSceneFacts(res, scene));
      return true;
    };
    // O acerto tardio sairia como aviso para a mesa inteira: numa cena secreta, a conferência espera o que for preciso.
    const ledgerPatience: [number, number] = audience.mode === 'private' ? [8000, 2] : [LEDGER_LIMIT_MS, 1];
    const reconcile = async (narration: string): Promise<string> => {
      if (!ledgerEnabled || !narration.trim() || this.db.listCharacters(campaignId).length === 0) return narration;
      let current = narration;
      let denied: string[] = [];
      // A conferência já não respondeu neste turno: insistir só faria a mesa esperar de novo.
      if (ledger.status === 'unavailable') return narration;
      for (let pass = 0; pass < 2; pass++) {
        let changes: ReturnType<typeof parseLedgerResponse>;
        let leaks: string[] = [];
        let unseen: string[] = [];
        const listed = [...before, ...toolExecutions];
        const playerActions = roundActions.map((e) => `${e.actorName || 'Jogador'}: ${e.content}`);
        const facts = factsFor(this.db.getWorldFacts(campaignId), factOwner).filter((f) => f.status === 'open').slice(-20);
        try {
          let res: AIGenerateResult;
          if (audience.mode === 'private') res = await ask('conferencia', ledgerRequest(current, facts), ...ledgerPatience);
          else {
            const answer = ask('conferencia', ledgerRequest(current, facts), LEDGER_ANSWER_MS, 1);
            optionsRead = answer.then(parseOptions, () => []);
            let over: NodeJS.Timeout | undefined;
            const first = await Promise.race([answer, new Promise<undefined>((r) => (over = setTimeout(() => r(undefined), trace.firstTextMs ? LIVE_LEDGER_LIMIT_MS : LEDGER_LIMIT_MS)))]).finally(() => clearTimeout(over));
            if (!first) {
              reading = { answer, listed };
              answer.catch(() => {});
              trace.steps.push({ stage: 'avaliacao', ms: 0, notes: ['A conferência passou do prazo: a cena saiu, e a ficha é acertada em seguida.'] });
              throw new Error('prazo da conferência');
            }
            res = first;
          }
          changes = parseLedgerResponse(res);
          await giveBack(res, listed, current);
          unseen = parseUntold(res, listed).filter((t) => toolExecutions.includes(t) && SHEET_CHANGES.has(t.toolName)).map((t) => t.output);
          ({ leaks } = parseLedgerNews(res, { narration: current, playerActions, facts, npcs: this.db.listNPCs(campaignId) }));
          sceneFacts = parseSceneFacts(res, current);
          audit = parseSceneAudit(res, {
            narration: current,
            // Depois do dado, a resposta devida é a quem rolou.
            actions: roundActions.length ? roundActions.map((e) => ({ actor: e.actorName || 'Jogador', text: e.content })) : decided.tries,
            characters: this.db.listCharacters(campaignId).filter((c) => !free.includes(c.name)).map((c) => c.name),
            declared: declaredActions,
          });
        } catch {
          changes = undefined;
        }
        if (!changes) {
          ledger.status = 'unavailable';
          sceneFacts = undefined;
          return current;
        }
        // O que só o dado vai decidir não entra na ficha, mesmo que o texto tenha se adiantado.
        const ahead = (sceneFacts?.early ?? []).filter((e) => openDice().some((d) => heroOf(d.targetCharacterName) === heroOf(e.character)));
        changes = changes.filter((c) => !ahead.some((e) => sentences(current).some((s) => isGrounded(e.evidence, s) && isGrounded(c.evidence, s))));
        await openRolls(sceneFacts);
        const outcome = await applyNarratedChanges({
          db: this.db,
          world: this.world,
          campaignId,
          narration: current,
          changes,
          executions: [...before, ...toolExecutions],
          paidBefore: paidAlready,
          fight: fought(),
          spared,
          mild,
          notNew,
          inUse,
        });
        for (const record of outcome.applied) {
          toolExecutions.push(record);
          if (record.committed) {
            toolsExecuted.push(record.toolName);
            toolOutputs.push(record.output);
            ledger.applied.push(record.output);
          } else {
            failedTools.push({ tool: record.toolName, output: record.output });
          }
        }
        ledger.mismatches.push(...outcome.mismatches);
        // Um NPC que sabe demais pede outra redação, mas sozinho nunca derruba a cena inteira.
        const wrong = pass === 0 ? [...[...new Set([...untold, ...unseen])].map((u) => `Resultado oficial que a cena precisa contar: ${u}`), ...outcome.mismatches, ...leaks, ...auditViolations(audit)] : outcome.mismatches;
        if (wrong.length > 0) trace.steps.push({ stage: 'avaliacao', ms: 0, notes: wrong });
        if (wrong.length === 0) return current;
        denied = outcome.denied;
        untold = [];
        if (pass === 1) break;
        try {
          const rewrite = await ask('reescrita', rewriteRequest(current, wrong), 20000);
          const text = stripInternalMetaTags(rewrite.text);
          if (!text && outcome.mismatches.length === 0) return current;
          if (!text) break;
          current = text;
        } catch {
          if (outcome.mismatches.length === 0) return current;
          break;
        }
      }
      // Antes de trocar a cena inteira, tira só o que o servidor desmentiu.
      const bad = sentences(current).filter((s) => denied.some((d) => isGrounded(d, s)));
      return trimNarration(current, bad) ?? neutralNarration();
    };
    delivery.stage(finalNarration);
    /** Opções curtas para os celulares, lidas só do texto da cena. Falhar aqui não atrapalha nada. */
    const suggest = async (scene: string): Promise<string[]> => {
      try {
        const res = await provider.generate({
          model: cfg.fastModel || model,
          temperature: 0.4,
          signal: AbortSignal.timeout(20_000),
          messages: [
            {
              role: 'system',
              content:
                'Gere exatamente 3 opções curtas (máximo 65 caracteres cada) do que os jogadores podem fazer AGORA com base na narração abaixo. Responda APENAS com um array JSON de 3 strings em português.',
            },
            { role: 'user', content: scene.slice(-900) },
          ],
        });
        const parsed: unknown = JSON.parse(res.text.match(/\[[\s\S]*\]/)?.[0] ?? '[]');
        return Array.isArray(parsed) ? parsed.map(String).slice(0, 3) : [];
      } catch {
        return [];
      }
    };
    const wantsOptions = !isPrivateDelivery && cfg.showSuggestedActions && providerName !== 'mock' && !updatedSuggestionsInTurn;
    finalNarration = withoutAbsent(finalNarration);
    finalNarration = await reconcile(finalNarration);

    // Avaliador independente: nada é publicado sem passar pela política de publicação
    let outcome: TurnOutcome = trace.steps.some((st) => st.stage === 'reescrita') ? 'rewritten' : 'published';
    let ignored: string[] = [];
    if (finalNarration.trim() && realAI) {
      const combat = this.db.getCombat(campaignId);
      const recentForRolls = this.db.listStoryEvents(campaignId, 40);
      const sinceNarration = recentForRolls.slice(recentForRolls.map((e) => e.type).lastIndexOf('narration') + 1);
      const rolledAttacks = sinceNarration.filter((e) => e.metadata?.attack || e.metadata?.ability).map((e) => String(e.metadata?.ability ?? e.metadata?.reason ?? ''));
      const evaluate = (narrationText: string) =>
        evaluateGMResponse({
          narrationText,
          toolsExecuted,
          toolExecutions: toolExecutions.filter((t) => !isClerical(t.output)),
          failedTools: failedTools.filter((t) => !isClerical(t.output)),
          // O árbitro leu a fala: golpear uma porta não exige combate.
          directives: rulings ? directives.filter((d) => !d.startsWith('[COMBATE HOSTIL') || rulings.some((r) => r.attacks && d.includes(`(${r.character})`))) : directives,
          characters: this.db.listCharacters(campaignId),
          npcs: this.db.listNPCs(campaignId),
          standing: foesUp().map((f) => f.name),
          secrets,
          knownFacts: known,
          recentEvents: roundActions,
          retrievedEvents: retrieval?.historicalEvents,
          retrievedMemories: retrieval?.memories,
          hasPrivateAction: audience.mode === 'private',
          combatActive: storyMode || fought(),
          declaredActions,
          rolledAttacks,
          waitingCharacters: openDice().map((d) => heroName(d.targetCharacterName)),
          freeCharacters: free,
          facts: sceneFacts && factsIn(sceneFacts, narrationText),
          silentCharacters: audience.mode === 'public' && roundActions.length > 0 && !combat?.active ? silent : [],
          roundActors: (roundActions.length ? roundActions.map((e) => e.actorName || '') : decided.tries.map((t) => t.actor)).filter(Boolean),
        });
      let evalResult = evaluate(finalNarration);
      const note = () => trace.steps.push({ stage: 'avaliacao', ms: 0, notes: evalResult.violations });

      // Se o único problema é alguém agindo sem o jogador mandar, tirar a frase basta: reescrever gastaria outra ida à IA.
      // Quando a frase é justamente a que conta a ação de alguém, só uma nova redação resolve.
      const cut = evalResult.passed ? undefined : trimNarration(finalNarration, evalResult.badSentences);
      const actorsNamed = roundActions.every((e) => !e.actorName || normalizeText(cut ?? '').includes(normalizeText(e.actorName.split(' ')[0])));
      const quick = cut && actorsNamed ? evaluate(cut) : undefined;
      if (cut && quick?.passed) {
        note();
        finalNarration = cut;
        evalResult = quick;
        outcome = 'trimmed';
      }

      if (!evalResult.passed) {
        note();
        try {
          // Regeneração corretiva SEM tools para impedir mutações duplicadas
          const retryRes = await ask(
            'reescrita',
            {
              model,
              messages: [
                ...writer(),
                { role: 'assistant', content: finalNarration },
                {
                  role: 'user',
                  content: `[AVALIADOR AUTOMÁTICO BLOQUEOU A RESPOSTA]:\n- ${evalResult.violations.join('\n- ')}\nReescreva apenas a narração respeitando rigorosamente o estado oficial do servidor, os fatos históricos recuperados e as falhas/sucessos das ferramentas já executadas. NÃO invente rolagens, NÃO escreva nomes de ferramentas no texto (como request_roll), NÃO invente itens, dano ou sucessos.`,
                },
              ],
              ...(direct ? {} : { historyTools: turnTools }),
              temperature: 0.4,
            },
            20000
          );
          const text = stripInternalMetaTags(retryRes.text);
          if (text) {
            finalNarration = await reconcile(text);
            evalResult = evaluate(finalNarration);
            outcome = 'rewritten';
            if (!evalResult.passed) note();
          }
        } catch {
          // Sem reescrita, a política abaixo decide o que fazer com o texto original.
        }
      }
      if (evalResult.criticalFailure) {
        // Primeiro tenta salvar a cena tirando só as frases erradas; se o resto ainda reprova, vale o resultado oficial.
        const trimmed = trimNarration(finalNarration, evalResult.badSentences);
        const again = trimmed ? evaluate(trimmed) : undefined;
        if (trimmed && again && !again.criticalFailure) {
          finalNarration = trimmed;
          evalResult = again;
          outcome = 'trimmed';
        } else {
          // O roteiro já passou pelas mesmas portas: conta a cena sem o que o narrador acrescentou.
          const plain = brief ? [...brief.beats, ...brief.npcs.map((n) => `${n.name}: ${n.reaction}`)].join('\n\n') : '';
          const safe = plain && evaluate(plain);
          finalNarration = safe && !safe.criticalFailure ? plain : neutralNarration();
          evalResult = { ...evalResult, blockedAndReplaced: true };
          outcome = 'replaced';
        }
      } else {
        // O avaliador semântico também pode apontar quem ficou marionete com palavras que o servidor não conhece.
        const trimmed = trimNarration(finalNarration, audit?.agency.map((a) => a.sentence));
        if (trimmed && audit!.narration === finalNarration) {
          finalNarration = trimmed;
          outcome = 'trimmed';
        }
      }
      ignored = outcome === 'replaced' ? [] : [...new Set([...(evalResult.ignored ?? []), ...(audit?.narration === finalNarration ? audit.unanswered : [])])];
      trace.violations = evalResult.violations;
      trace.directives = sceneFacts ? [] : directives;
      this.lastConsistencyReports.set(campaignId, ledgerEnabled ? { ...evalResult, ledger } : evalResult);
    }

    const cleanNarration = stripInternalMetaTags(finalNarration);

    if (cleanNarration) {
      delivery.stage(cleanNarration);

      // 1. Sugestões (não sobrescreve sugestões públicas em turno privado)
      const hasPendingRolls = this.db.listPendingDiceRequests(campaignId).some((r) => !r.resolved);
      if (!isPrivateDelivery) {
        if (!cfg.showSuggestedActions || hasPendingRolls) {
          this.db.updateCampaignMeta(campaignId, { suggestedActions: [] });
        } else if (!updatedSuggestionsInTurn) {
        const extracted = extractSuggestedActionsFromText(cleanNarration);
        if (extracted.length >= 2) {
          this.db.updateCampaignMeta(campaignId, { suggestedActions: extracted });
        } else if (wantsOptions) {
          // Não segura a cena: se demorar mais que voz e imagem, as opções aparecem em seguida.
          const read = outcome === 'replaced' ? undefined : optionsRead;
          // A conferência foi recusada: outro pedido agora também seria, e a releitura dela traz as opções.
          // Quem já leu a cena não espera uma conferência lenta: com vaga no provedor, as opções vêm de um pedido pequeno.
          let wait: NodeJS.Timeout | undefined;
          const slow = new Promise<undefined>((r) => (wait = setTimeout(() => (providerName !== 'nvidia' || this.hasRoom()) && r(undefined), OPTIONS_LIMIT_MS).unref()));
          void Promise.race([read ?? Promise.resolve(undefined), slow]).finally(() => clearTimeout(wait)).then((options) => options?.length || (options && providerName === 'nvidia') ? options : suggest(cleanNarration)).then((options) => {
            try {
              if (showOptions(options) && delivery.published) this.onMediaReady?.(campaignId);
            } catch {
              // O servidor fechou no meio do caminho.
            }
          });
        }
      }
      }
    }

    /** O preço que as conferências tiraram do roteiro não aconteceu. */
    const shownOutcomes = (): StoryOutcome[] => outcomes.map(({ price, ...o }) => ({ ...o, ...(price && brief?.beats.some((b) => alike(b, price)) ? { price } : {}) }));
    const textReady = Date.now();
    const ready = cleanNarration ? await delivery.wait() : undefined;
    if (Date.now() - textReady > 50) trace.steps.push({ stage: 'avaliacao', at: textReady - turnStarted, ms: Date.now() - textReady, notes: ['O texto estava pronto e esperou a imagem ou a voz.'] });
    let narrationEvent: GameEvent | undefined;
    if (cleanNarration) {
      narrationEvent = this.db.addEvent({
        campaignId,
        type: isPrivateDelivery ? 'whisper' : 'narration',
        visibility: isPrivateDelivery ? 'private' : 'public',
        targetPlayerId: isPrivateDelivery ? audience.targetPlayerId : undefined,
        actorName: 'Mestre',
        content: cleanNarration,
        metadata: {
          ...(ready?.audioUrl ? { audioUrl: ready.audioUrl } : {}),
          deliveryChannel: isPrivateDelivery ? 'player_private' : 'public',
          ...(unreal.size + compiled.unheard.length > 0 ? { imagined: [...unreal.values(), ...compiled.unheard] } : {}),
          ...(unpaid.length ? { unpaid } : {}),
          ...(shownOutcomes().length ? { outcomes: shownOutcomes() } : {}),
          ...(owedShown.length ? { weighed: owedShown.map((o) => o.factId) } : {}),
          ...(untoldNow().length ? { untold: untoldNow() } : {}),
          ...(ignored.length ? { unanswered: roundActions.filter((e) => ignored.includes(e.actorName ?? '')).map((e) => `${e.actorName}: ${e.content}`.slice(0, 400)) } : {}),
        },
      });
    }

    // O preço que a cena mostrou fica guardado com os fatos do mundo; o que ela mostrou resolvido se encerra.
    let newPrices: WorldFact[] = [];
    if (narrationEvent && !isPrivateDelivery && outcome !== 'replaced') {
      closeFacts(this.db, campaignId, owedShown.filter((o) => o.over && brief?.beats.some((b) => alike(b, o.shows))).map((o) => o.factId));
      newPrices = shownOutcomes().flatMap((o) => (o.price && !isOldPrice(factsFor(this.db.getWorldFacts(campaignId)), o.who, o.price, folk, []) ? recordPrice(this.db, campaignId, o.who, o.price) ?? [] : []));
    }

    // O que todos descobriram nesta cena deixa de ser segredo nas próximas.
    if (narrationEvent && !isPrivateDelivery && trace.reveals.length > 0 && outcome !== 'replaced') {
      const clues = this.db.getCampaignSecrets(campaignId).narrativePlan.discoveredClues;
      const fresh = trace.reveals.filter((r) => !clues.includes(r));
      if (fresh.length > 0) this.world.updateNarrativePlan(campaignId, { discoveredClues: [...clues, ...fresh].slice(-20) });
    }
    closeTrace(narrationEvent ? outcome : 'failed', narrationEvent?.id);

    // No mesmo passo do texto, para a mesma sincronização levar tudo. O que não ficou pronto entra depois.
    if (narrationEvent) delivery.publish(narrationEvent.id, () => this.onMediaReady?.(campaignId));
    else delivery.cancel();

    if (narrationEvent && tidyLater && outcome !== 'replaced') {
      const scene = narrationEvent;
      // A rodada pode ter sido desfeita, ou a mesa trocado de história, enquanto a IA respondia.
      const stands = () => this.db.listStoryEvents(campaignId, 60).some((e) => e.id === scene.id);
      const inFight = fought();
      // A cobrança não espera os bastidores da cena anterior.
      const paying = (async () => {
        let answer = held.length > 0 ? await replies : undefined;
        // O árbitro não chegou a tempo da cena, mas ainda diz quem ofereceu o quê.
        const missed = rulings || !directed || audience.mode !== 'public' ? [] : ((await judging) ?? []).filter((r) => waitsReply(r) && !held.some((h) => h.hero === heroName(r.character)) && !unmet.has(heroName(r.character)));
        for (const r of missed) {
          const hero = heroName(r.character);
          const paid = toolExecutions.some((t) => t.committed && effectsOf(t.args).some((e) => isLoss(e) && heroOf(e.who) === heroOf(hero)));
          if (paid || openDice().some((d) => heroOf(d.targetCharacterName) === heroOf(hero))) continue;
          for (const effects of effectsOfRuling(r)) held.push({ hero, args: { cause: offerCause(hero), effects } });
        }
        if (missed.length > 0 && held.length > 0) answer = await readOffers(cleanNarration);
        if (!answer || !stands()) return;
        await charge(answer, scene.id);
        this.onMediaReady?.(campaignId);
      })().catch(() => {});
      this.payments.set(campaignId, paying);
      void paying.then(() => this.payments.get(campaignId) === paying && this.payments.delete(campaignId));
      const insist = async (wait: number) => {
        if (held.length === 0 || providerName !== 'nvidia' || !stands()) return;
        await new Promise((r) => setTimeout(r, wait));
        const again = await readOffers(cleanNarration);
        if (!again || !stands()) return;
        await charge(again, scene.id);
        this.onMediaReady?.(campaignId);
      };
      // O provedor recusou a leitura da oferta: novas tentativas, com calma e fora da fila dos bastidores.
      // Se ninguém conseguiu ler, não se cobra: a conferência ainda registra o pagamento que o texto mostrar.
      const collecting = paying
        .then(async () => {
          for (const wait of RETRY_OFFER_MS) await insist(wait);
          if (providerName !== 'nvidia' && stands()) await chargeSure(scene.id);
        })
        .catch(() => {});
      // A ficha não espera os bastidores das cenas anteriores, só o acerto delas: atrás daquela fila, ela chegava um minuto depois.
      const settling = (this.settlements.get(campaignId) ?? Promise.resolve(false))
        .then(() => paying)
        // O árbitro que chegou depois da cena ainda diz o que a pessoa largou ou entregou.
        .then(async () => {
          if (rulings || !directed || audience.mode !== 'public') return;
          const late = ((await judging) ?? []).filter((r) => r.itemLost && !r.offersItem && !r.attacks && inPack(r.character, r.itemLost) && !toolExecutions.some((t) => t.committed && movesItem(t, r.itemLost!)));
          if (!stands()) return;
          const done = await this.applyRulings(campaignId, late.map((r) => ({ character: r.character, goldSpent: 0, itemLost: r.itemLost, itemTo: r.itemTo, dc: r.dc })), { storyMode, secret: false, executions: toolExecutions, noDeal: false, aim });
          if (!storyMode) done.push(...(await castCalled((await judging) ?? undefined, toolExecutions)).filter((t) => t.committed));
          toolExecutions.push(...done);
          if (done.length > 0) this.onMediaReady?.(campaignId);
        })
        .then(() => (ledger.status === 'unavailable' && audience.mode !== 'private' ? settleLate(cleanNarration, stands, inFight) : false))
        .then((done) => {
          if (done) this.onMediaReady?.(campaignId);
          return done;
        })
        .catch(() => false);
      this.settlements.set(campaignId, settling);
      void settling.then(() => this.settlements.get(campaignId) === settling && this.settlements.delete(campaignId));
      const run = async () => {
        // Os bastidores contam com a ficha já acertada.
        if (await settling) changed = true;
        // O que o jogador disse já está dito: não depende de a IA dos bastidores se lembrar de anotar.
        await recalling;
        if (unread && stands()) {
          const late = await ask('lembranca', memoryRequest, 15000).then((res) => parseMemories(res, declared, this.db.listCharacters(campaignId))).catch(() => undefined);
          if (late) recalled = { ...recalled, notes: late.notes };
        }
        const justSaid: WorldFact[] = [];
        if (stands())
          for (const n of recalled.notes.filter((n) => !openDice().some((d) => heroOf(d.targetCharacterName) === heroOf(n.who)) && !unreal.has(n.who)))
            justSaid.push(...[addWorldFact(this.db, campaignId, { kind: 'note', text: n.text, people: [n.who], playerId: factOwner }) ?? []].flat());
        const facts = factsAtStake(factsFor(this.db.getWorldFacts(campaignId), factOwner).filter((f) => ![...justSaid, ...newPrices].some((n) => n.id === f.id)), [cleanNarration, ...roundActions.map((e) => e.content)].join(' '));
        // O caminho da história anda com o que o servidor sabe, mesmo que a IA dos bastidores não responda.
        const mode = storyMode ? 'story' : 'rpg';
        const onPath = audience.mode === 'public' && !isPrivateDelivery && this.db.getCampaignById(campaignId)?.phase === 'active';
        // O que o provedor recusou nas cenas anteriores se lê agora, no mesmo pedido.
        const missed = onPath ? this.db.getEventsByIds(campaignId, this.db.getCampaignSecrets(campaignId).narrativePlan.path?.unread ?? []).filter((e) => e.id !== scene.id) : [];
        const actions = roundActions.map((e) => e.content);
        const unwritten = [...missed.map((e) => e.content), cleanNarration].join('\n');
        if (onPath && stands()) sceneHappened(this.db, campaignId, { id: scene.id, narration: cleanNarration, actions });
        const question = onPath ? pathQuestion(this.db, campaignId, unwritten) : undefined;
        const res = await ask(
          'bastidores',
          {
            model,
            messages: backstageMessages(opening, { narration: cleanNarration, results: told(toolExecutions, true), facts, spoken: justSaid.map((n) => n.text), where: isPrivateDelivery ? undefined : readWhereabouts(this.db, campaignId), path: question && pathBrief(this.db, campaignId, question, mode, { actions, missed }) }),
            tools: [backstageTool(isPrivateDelivery, facts.flatMap((f, i) => (f.kind === 'promise' && f.status === 'open' ? [i + 1] : [])).slice(-6), question && pathSchema(question), justSaid.length)],
            toolChoice: BACKSTAGE_TOOL_NAME,
            temperature: 0.7,
          },
          30000
        );
        if (!stands()) return;
        const { news } = parseLedgerNews(res, { narration: unwritten, playerActions: roundActions.map((e) => `${e.actorName || 'Jogador'}: ${e.content}`), facts, npcs: this.db.listNPCs(campaignId), since: (f) => this.db.listStoryEvents(campaignId, 200).filter((e) => e.type === 'narration' && e.visibility === 'public' && e.createdAt > f.createdAt).map((e) => e.content).join('\n'), heroes: this.db.listCharacters(campaignId).map((c) => c.name) });
        // Quem escreve aqui conhece os segredos, e isto chega às telas: só passa o que a mesa já pode saber.
        const hidden = [...secrets, ...secretsNow()];
        // O que foi pago nesta cena não é dívida, mesmo que o texto ainda fale no preço.
        const paid = toolExecutions.filter((t) => t.committed).flatMap((t) => effectsOf(t.args)).filter((e) => isLoss(e) && e.what === 'gold').map((e) => Number(e.amount));
        const settledNow = (f: { kind: string; text: string }) => f.kind === 'debt' && normalizeText(f.text).split(' ').some((w) => paid.includes(Number(w) || counted(w)));
        // O que o próprio jogador disse à mesa não é segredo para ela, mesmo que o plano já fale disso.
        const tableKnows = [...known, unwritten, ...roundActions.map((e) => e.content)];
        // O que a história desmentiu não fica guardado, nem como fala nem reescrito como fato.
        const denied = [...deniedIn(res)].flatMap((i) => justSaid[i] ?? []);
        if (denied.length > 0) this.db.saveWorldFacts(campaignId, this.db.getWorldFacts(campaignId).filter((f) => !denied.some((d) => d.id === f.id)));
        const untrue = (f: { text: string; evidence: string }) =>
          denied.some((d) => alike(d.text, f.text, 0.6) || isGrounded(f.evidence, d.text)) || [...unreal.values()].some((thing) => contentStems(thing).size > 0 && [...contentStems(thing)].every((w) => contentStems(f.text).has(w)));
        const kept = news.facts.filter((f) => !settledNow(f) && !untrue(f) && !newPrices.some((p) => alike(p.text, f.text)) && findLeaks(f.text, hidden, tableKnows).length === 0);
        // A quitação não vira dívida nova, mas a dívida que ela encerra acabou.
        const quits = news.facts.filter(settledNow).flatMap((f) => [f.replaces ?? []].flat()).filter((id) => facts.some((f) => f.id === id && (f.kind === 'debt' || normalizeText(f.text).split(' ').some((w) => paid.includes(Number(w) || counted(w)))) && f.kind !== 'promise' && f.kind !== 'death' && !f.pinned && !f.edited));
        recordWorldNews(this.db, campaignId, { settled: [...news.settled, ...quits], facts: kept }, factOwner);
        dropRetold(this.db, campaignId, justSaid.map((n) => n.id), kept);
        const numberOf = (id: string) => facts.findIndex((f) => f.id === id) + 1;
        trace.steps.push({ stage: 'bastidores', ms: 0, notes: [...facts.map((f, i) => `${i + 1}. ${f.text}`), ...justSaid.map((n) => `Dito agora${denied.includes(n) ? ', negado pela história e não guardado' : ''}: ${n.text}`), ...news.facts.map((f) => `${kept.includes(f) ? 'Anotado' : settledNow(f) ? 'Quitação, só encerra' : untrue(f) ? 'Recusado, a história negou' : 'Recusado'}, troca ${[f.replaces ?? []].flat().map(numberOf).join(', ') || 'nenhum'}: ${f.text}`), ...(news.settled.length + quits.length ? [`Encerrados: ${[...news.settled, ...quits].map(numberOf).join(', ')}`] : [])] });
        const secretWords = new Set(contentWords(hidden.map((h) => h.text).join(' ')));
        const searchTerms = parseSearchTerms(res, cleanNarration)?.split(' ').filter((w) => !secretWords.has(w)).join(' ');
        if (searchTerms) {
          const now = this.db.listStoryEvents(campaignId, 60).find((e) => e.id === scene.id);
          this.db.updateEventMetadata(campaignId, scene.id, { ...(now?.metadata ?? scene.metadata), searchTerms });
        }
        for (const [name, args] of backstageCalls(res, isPrivateDelivery)) {
          const danger = args.approachingDanger as { title?: string; progress?: number } | undefined;
          const clock = this.db.getCampaignSecrets(campaignId).narrativePlan.approachingDanger;
          // O relógio andou enquanto a IA respondia: vale o passo que ela pediu, não o número que ela viu.
          if (danger && typeof danger.progress === 'number' && dangerSeen && clock && normalizeText(clock.title) === normalizeText(danger.title ?? clock.title)) {
            danger.progress = clock.progress + Math.max(0, danger.progress - dangerSeen.progress);
          }
          if (name === 'update_scene') {
            // Com outra jogada em andamento, o lugar é dela. As opções já saíram com o texto.
            if (!isLatest() || !delivery.isCurrent()) continue;
            delete args.suggestedActions;
            // O lugar já foi decidido junto com a cena. Aqui ele seria escrito de memória, por cima.
            if (direct && brief) delete args.currentScene;
          }
          // Quem já tem lugar no registro não muda por aqui.
          if (name === 'upsert_npc' && direct) {
            const w = readWhereabouts(this.db, campaignId);
            const at = findByName([...w.here, ...Object.keys(w.away)].map((n) => ({ name: n })), String(args.name ?? ''));
            if (at.status === 'found') args.location = w.away[at.entry.name] ?? w.place;
          }
          const spoiler = this.spoiler(name, args, [...secrets, ...secretsNow()], known);
          const done = spoiler
            ? { output: `Operação rejeitada: "${spoiler}" conta um segredo.`, failed: true }
            : await executeGMTool(this.db, this.world, campaignId, name, args);
          changed ||= !done.failed;
          toolExecutions.push({ toolName: name, args, authorized: !done.failed, executed: !spoiler, committed: !done.failed, output: done.output });
        }
        const told_ = res.toolCalls.find((t) => t.name === BACKSTAGE_TOOL_NAME)?.arguments;
        const closing = Boolean(question && told_) && applyPathAnswer(this.db, this.world, campaignId, told_!, { question: question!, narration: cleanNarration, results: told(toolExecutions, true), actions, mode, isSecret: (text) => findLeaks(text, hidden, [...known, cleanNarration]).length > 0 });
        if (closing) {
          changed = true;
          void this.summarizeChapter(campaignId).catch(() => {});
        }
      };
      const { ms: spent } = trace;
      let changed = false;
      const before = this.backstage.get(campaignId) ?? Promise.resolve();
      const job: Promise<void> = before
        .then(run)
        .catch((err) => console.warn('[Mestre] Bastidores ficaram para a próxima cena:', err instanceof Error ? err.message : err))
        .then(() => collecting)
        .then(() => {
          trace.ms = spent;
          trace.tools = toolExecutions.map((t) => ({ name: t.toolName, args: t.args, committed: t.committed, output: t.output }));
          if (stands()) {
            this.db.saveTurnTrace(campaignId, trace);
            if (changed) this.onMediaReady?.(campaignId);
          }
        })
        // O servidor fechou no meio do caminho.
        .catch(() => {})
        .finally(() => this.backstage.get(campaignId) === job && this.backstage.delete(campaignId));
      this.backstage.set(campaignId, job);
    }

    if (this.wiki) {
      try {
        this.wiki.syncCampaign(this.db, campaignId);
      } catch {
        // Non-fatal: SQLite already persisted official state
      }
    }

    // Resume em segundo plano quando 12 ou mais eventos públicos ainda não foram resumidos
    if (!isPrivateDelivery && this.db.countPublicEventsSinceSummary(campaignId) >= 12) {
      // Um capítulo que o provedor não deixou resumir na hora tenta de novo aqui, no lugar do resumo comum.
      (unwrittenChapter(this.db, campaignId) ? this.summarizeChapter(campaignId).then((done) => (done ? undefined : this.summarizeRecentEvents(campaignId))) : this.summarizeRecentEvents(campaignId)).catch(() => {});
    }

    return { narrationEvent, toolsExecuted };
  }

  /** Registra o que a ação causa e o Mestre não registrou. Ação com resistência vira pedido de dado, e a cena para antes do resultado. */
  private async applyRulings(campaignId: string, rulings: Ruling[], turn: { storyMode: boolean; secret: boolean; executions: ToolExecutionRecord[]; noDeal: boolean; aim: (target: unknown, attacker?: unknown) => unknown; /** A magia de ferir que a fala chamou. */ spell?: (who: string) => string | undefined }): Promise<ToolExecutionRecord[]> {
    const inCombat = Boolean(this.db.getCombat(campaignId)?.active);
    const dice = diceSinceLastScene(this.db, campaignId);
    const out: ToolExecutionRecord[] = [];
    for (const r of rulings) {
      // O Mestre já cuidou desta pessoa neste turno, ou ela ainda vai rolar: o julgamento dele vale mais. Um ataque só está cuidado se houve dado, luta ou ferimento.
      const done = turn.executions.some((t) => t.committed && (r.attacks ? settlesAttack(t) : SHEET_TOOLS.has(t.toolName)) && this.mentionsHero(campaignId, t.args, r.character));
      // Uma condição, um ferimento ou a arma guardada não tira da ficha o que a pessoa largou: isso só está cuidado se algum pedido tirou o item.
      const dropped = done && r.itemLost && !r.attacks && !r.offersItem && !turn.executions.some((t) => t.committed && movesItem(t, r.itemLost!));
      if (done && !dropped) continue;
      // O dado decide o que ela tenta, não o que já largou.
      const discards = Boolean(r.itemLost) && !r.itemTo && !r.offersItem && !r.attacks && !turn.executions.some((t) => t.committed && movesItem(t, r.itemLost!));
      const waiting = this.db.listPendingDiceRequests(campaignId).some((d) => !d.resolved && d.targetCharacterName === r.character);
      if (waiting && !discards) continue;
      const effects = dropped || waiting ? effectsOfRuling({ character: r.character, goldSpent: 0, itemLost: r.itemLost, itemTo: r.itemTo, dc: r.dc }) : effectsOfRuling(turn.noDeal ? { ...r, goldSpent: 0, itemLost: r.offersItem ? undefined : r.itemLost } : r);
      // Em luta, o risco de quem enfrenta alguém é do combate, não do árbitro.
      if (r.attacks && !r.fallMeters) effects.splice(0);
      // O que ele larga no meio da luta vai embora mesmo assim.
      else if (inCombat && r.opposed && !r.fallMeters) effects.splice(0, effects.length, ...effects.filter((group) => group.every((e) => e.what !== 'hp')));
      const rolled = dice.some((d) => d.includes(r.character));
      // Cair é o risco de quem pode falhar, não um preço certo: o dado vem antes do tombo.
      if (r.canFail && r.fallMeters && !dropped && !waiting && !inCombat && !turn.storyMode) {
        if (rolled) continue;
        const args = { targetCharacterName: r.character, reason: 'Não cair', attribute: r.attribute ?? 'DES', dc: r.dc, onFailure: effects.flat().filter((e) => e.what === 'hp') };
        const res = await executeGMTool(this.db, this.world, campaignId, 'request_roll', args);
        out.push({ toolName: 'request_roll', args, authorized: !res.failed, executed: true, committed: !res.failed, output: res.output });
        effects.splice(0, effects.length, ...effects.filter((group) => group.every((e) => e.what !== 'hp')));
        if (effects.length === 0) continue;
      }
      const contested = !waiting && (Boolean(r.attacks) || (Boolean(r.opposed) && effects.length === 0 && !inCombat)) && !turn.storyMode && !rolled;
      if (!contested && effects.length === 0) continue;
      const calls: Array<[string, Record<string, unknown>]> = contested
        ? r.attacks && !turn.secret && (r.attacks !== ANY_FOE || inCombat)
          ? [['resolve_attack', { attackerName: r.character, targetName: turn.aim(r.attacks, r.character), ...(turn.spell?.(r.character) ? { abilityName: turn.spell(r.character) } : {}) }]]
          : [['request_roll', { targetCharacterName: r.character, reason: (r.attacks ? (r.attacks === ANY_FOE ? 'Ataque' : `Ataque contra ${r.attacks}`) : /^(?:coisa|obstáculo)$/i.test(r.opposed ?? '') ? 'Vencer o obstáculo' : `Resistência de ${r.opposed}`).slice(0, 80), attribute: r.attribute, dc: r.dc }]]
        : effects.map((group) => ['apply_consequences', { cause: `Ação de ${r.character}`, effects: group }]);
      for (const [toolName, args] of calls) {
        const res = await executeGMTool(this.db, this.world, campaignId, toolName, args);
        if (res.failed || res.stateChanged) out.push({ toolName, args, authorized: !res.failed, executed: true, committed: !res.failed, output: res.output });
      }
    }
    return out;
  }

  /** O Mestre chama "Brida" quem a ficha chama de "Brida Corvo": comparar texto cobraria a mesma coisa duas vezes. */
  private mentionsHero(campaignId: string, args: Record<string, unknown> | undefined, hero: string): boolean {
    const names = (v: unknown): string[] => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(names) : []);
    return names(args).some((n) => n.length <= 60 && this.world.findCharacter(campaignId, n)?.name === hero);
  }

  /** Ações que a última cena desta audiência deixou sem resposta. */
  private unanswered(campaignId: string, audience: MemoryAudience): string[] {
    const last = this.db
      .listStoryEvents(campaignId, 60)
      .filter((e) => (audience.mode === 'private' ? e.targetPlayerId === audience.targetPlayerId && e.metadata?.deliveryChannel === 'player_private' : e.type === 'narration'))
      .at(-1);
    return Array.isArray(last?.metadata?.unanswered) ? last.metadata.unanswered.map(String) : [];
  }

  /** Texto que a ferramenta mostraria aos jogadores e que conta um segredo ainda não liberado. */
  private spoiler(tool: string, args: Record<string, unknown> | undefined, secrets: ReturnType<typeof collectSecrets>, known: string[]): string | undefined {
    const shown = [...(SHOWN_FIELDS[tool] ?? []).map((f) => args?.[f]), ...(tool === 'update_scene' && Array.isArray(args?.suggestedActions) ? args.suggestedActions : [])];
    for (const value of shown) {
      if (typeof value !== 'string') continue;
      const leak = findLeaks(value, secrets, known)[0];
      if (leak) return leak.sentence;
    }
    return undefined;
  }

  public async summarizeRecentEvents(campaignId: string): Promise<void> {
    // Tudo o que veio depois do último resumo: com muitos dados e avisos no meio, uma janela fixa deixava cenas sem resumo nenhum.
    const { last, recent } = this.unsummarized(campaignId);
    if (recent.length < 4) return;
    const summary = await this.writeSummary(
      campaignId,
      SUMMARIZER_SYSTEM_PROMPT,
      `${last ? `ATÉ AQUI, só para você entender quem é quem. Não repita:\n${last.summary}\n\nEVENTOS A RESUMIR:\n` : ''}${eventLines(recent)}`
    );
    const upTo = recent[recent.length - 1].id;
    // A mesa pode ter trocado de história ou voltado a rodada enquanto o resumo era escrito.
    if (summary && this.db.listStoryEvents(campaignId, 200).some((e) => e.id === upTo)) this.db.addMemorySummary(campaignId, summary, upTo);
  }

  /** O capítulo encerrado vira uma lembrança só, feita dos resumos dele e das cenas que ainda não tinham resumo. */
  public async summarizeChapter(campaignId: string): Promise<boolean> {
    const chapter = unwrittenChapter(this.db, campaignId);
    if (!chapter) return false;
    const parts = this.db.listMemorySummaries(campaignId, 200).filter((s) => s.createdAt >= chapter.since && s.createdAt <= chapter.endedAt);
    const scenes = this.unsummarized(campaignId).recent.filter((e) => e.createdAt >= chapter.since && e.createdAt <= chapter.endedAt);
    const text = [...parts.map((s) => s.summary), eventLines(scenes)].filter(Boolean).join('\n');
    if (!text) return false;
    const summary = await this.writeSummary(campaignId, CHAPTER_SYSTEM_PROMPT, `CAPÍTULO: ${chapter.title}\n\n${text}`);
    return Boolean(summary) && rememberChapter(this.db, campaignId, chapter.endedAt, summary!);
  }

  /** Os eventos públicos que o último resumo não leu. O que aconteceu enquanto ele era escrito não está nele. */
  private unsummarized(campaignId: string) {
    const last = this.db.listMemorySummaries(campaignId, 1)[0];
    const story = this.db.listStoryEvents(campaignId, 200);
    const read = story.findIndex((e) => e.id === last?.upToEventId);
    return { last, recent: story.slice(read + 1).filter((e) => e.visibility === 'public' && (read >= 0 || !last || e.createdAt > last.createdAt)).slice(-60) };
  }

  /** Sem resposta do provedor, fica para a próxima. */
  private async writeSummary(campaignId: string, system: string, content: string): Promise<string | undefined> {
    const cfg = this.db.getInternalAIConfig();
    const { provider, providerName } = this.resolveProvider();
    const model = cfg.fastModel || cfg.masterModel || 'gemini-3.5-flash-lite';
    const started = Date.now();
    try {
      const res = await provider.generate({ model, messages: [{ role: 'system', content: system }, { role: 'user', content }], temperature: 0.3, signal: AbortSignal.timeout(60_000) });
      this.db.logAIUsage({ campaignId, provider: providerName, model, role: 'fast', inputTokens: res.inputTokens, outputTokens: res.outputTokens, latencyMs: Date.now() - started });
      return res.text.trim() || undefined;
    } catch {
      return undefined;
    }
  }
}

const eventLines = (events: GameEvent[]): string => events.map((e) => `[${e.actorName || e.type}]: ${e.content}`).join('\n');
