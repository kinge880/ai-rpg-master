import { autoPlayed } from '../play/autoTurn.js';
import type { AIProviderName, GameEvent } from '@rpg/shared';
import { GameDatabase } from '../db/database.js';
import { WorldManager } from '../world/worldManager.js';
import { buildStructuredGMContextWithTelemetry } from './memory.js';
import type { MemoryAudience } from '../memory/memoryEngine.js';
import { analyzeIntent, analyzeTurnDirectives, parseFallHeightMeters } from './intentAnalyzer.js';
import { evaluateGMResponse, type EvaluationResult } from './responseEvaluator.js';
import { SUMMARIZER_SYSTEM_PROMPT } from './prompts.js';
import { AnthropicProvider } from './providers/anthropic.js';
import { GeminiProvider } from './providers/gemini.js';
import { MockGMProvider } from './providers/mock.js';
import { RotatingNvidiaProvider } from './providers/nvidia.js';
import { OpenAIProvider } from './providers/openai.js';
import { GM_TOOLS, executeGMTool, type ToolExecutionRecord } from './tools.js';
import {
  LEDGER_TOOL,
  applyNarratedChanges,
  buildLedgerMessages,
  parseLedgerNews,
  parseLedgerResponse,
  registeredSinceLastScene,
  type LedgerReport,
} from './stateLedger.js';
import type { AIMessage, AIProvider } from './types.js';
import { factsFor, recordWorldNews, type WorldNews } from '../world/worldFacts.js';
import type { ImageGenerator } from '../media/imageGenerator.js';
import { VoiceGenerator } from '../media/voiceGenerator.js';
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

/** Só organizam os bastidores: a narração que vem junto com elas não depende da resposta. */
const BACKSTAGE_TOOLS = new Set([
  'update_scene',
  'update_narrative_plan',
  'update_world_map',
  'upsert_npc',
  'log_journal',
]);

/** Não existem no modo história. */
const DICE_TOOLS = new Set([
  'request_roll',
  'resolve_attack',
  'start_combat',
  'update_tactical_map',
  'end_combat',
]);

const FIRST_SCENE = `[PRIMEIRA CENA DO GRUPO]: Além de responder às ações, apresente cada personagem com um traço visível da aparência e ligue a história de pelo menos um deles ao que está acontecendo. Não conte segredos da história de ninguém e não decida nada por eles.`;

export interface GMTurnResult {
  narrationEvent?: GameEvent;
  toolsExecuted: string[];
  error?: string;
}

export class AIOrchestrator {
  private customProviders = new Map<string, AIProvider>();
  private nvidiaProvider: RotatingNvidiaProvider;
  public readonly voiceGen: VoiceGenerator;
  /** Há alguém na mesa com o som ligado? Sem ouvintes, a cena não espera nem gasta voz. */
  private hasListeners: (campaignId: string) => boolean = () => false;
  private lastConsistencyReports = new Map<string, EvaluationResult>();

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

  public setAudioListeners(hasListeners: (campaignId: string) => boolean): void {
    this.hasListeners = hasListeners;
  }

  public getLastConsistencyReport(campaignId: string): EvaluationResult | undefined {
    return this.lastConsistencyReports.get(campaignId);
  }

  public clearCampaignState(campaignId: string): void {
    this.lastConsistencyReports.delete(campaignId);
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
    timeoutMs = 25000
  ): Promise<ReturnType<AIProvider['generate']>> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      const request = new AbortController();
      let timer: NodeJS.Timeout | undefined;
      try {
        return await Promise.race([
          provider.generate({ ...req, signal: request.signal }),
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
        if (!isTransient || attempt === 1) throw err;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr;
  }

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

  /**
   * Resolve a rodada: cada ação secreta vira um turno privado do seu autor e as demais,
   * um turno público que não conhece os segredos. `secretPlayerId` continua um turno privado (ex.: após um teste).
   */
  public async runGMTurn(campaignId: string, promptHint?: string, secretPlayerId?: string): Promise<GMTurnResult> {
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
      const result = await this.runTurnFor(
        campaignId,
        { mode: 'public' },
        publicActions,
        hints.length ? hints.join('\n') : undefined
      );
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
    };
  }

  private async runTurnFor(
    campaignId: string,
    audience: MemoryAudience,
    roundActions: GameEvent[],
    promptHint?: string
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
    const compiled = buildStructuredGMContextWithTelemetry(this.db, campaignId, this.wiki, {
      audience,
    });
    const messages: AIMessage[] = compiled.messages;
    const retrieval = compiled.retrieval;

    const camp = this.db.getCampaignById(campaignId);
    const storyMode = camp?.playMode === 'story';
    const directives = analyzeTurnDirectives({
      recentActions: roundActions,
      characters: this.db.listCharacters(campaignId),
      currentScene: camp?.currentScene || '',
    }).filter((d) => !storyMode || !/`request_roll`|`resolve_attack`|ECONOMIA DE AÇÕES/.test(d));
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
      messages.push({
        role: 'user',
        content: `[SEM AÇÃO DECLARADA]: ${silent.join(', ')}. Não invente o que fazem, dizem ou decidem. O mundo pode envolvê-los, e a palavra volta para eles.`,
      });
    }
    if (audience.mode === 'public' && roundActions.length > 0 && compiled.messages.filter((m) => m.role === 'assistant').length <= 1) {
      messages.push({ role: 'user', content: FIRST_SCENE });
    }
    if (directives.length > 0) {
      messages.push({
        role: 'user',
        content: `[DIRETRIZES DO VERIFICADOR DE COERÊNCIA & REGRAS]:\n${directives.join('\n')}`,
      });
    }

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

    // Turno secreto não pode alterar o que todos veem: cena, diário, mapa e fase
    const turnTools = GM_TOOLS.filter(
      (t) =>
        !(audience.mode === 'private' && PUBLIC_ONLY_TOOLS.has(t.name)) &&
        !(storyMode && DICE_TOOLS.has(t.name))
    );

    for (let step = 0; step < 4; step++) {
      const started = Date.now();
      try {
        const res = await this.generateWithTimeout(
          provider,
          {
            model,
            messages,
            tools: turnTools,
            temperature: 0.85,
          },
          25000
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

        this.db.logAIUsage({
          campaignId,
          provider: providerName,
          model,
          role: 'master',
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          latencyMs: Date.now() - started,
        });

        if (res.toolCalls.length > 0) {
          messages.push({
            role: 'assistant',
            content: res.text || '',
            toolCalls: res.toolCalls,
            raw: res.raw,
          });

          if (res.text.trim()) draftNarration = res.text;
          const failedBefore = failedTools.length;
          for (const tc of res.toolCalls) {
            // Pagamento recusado neste turno: o item não pode entrar "de graça" em uma chamada separada.
            const unpaid =
              tc.name === 'update_character' &&
              Boolean(tc.arguments?.addItem) &&
              toolExecutions.some(
                (t) =>
                  !t.committed &&
                  /insuficiente para gastar/i.test(t.output) &&
                  this.world.findCharacter(campaignId, String(t.args?.characterName || ''))?.id ===
                    this.world.findCharacter(campaignId, String(tc.arguments?.characterName || ''))?.id
              );
            const execResult = (PUBLIC_ONLY_TOOLS.has(tc.name) || DICE_TOOLS.has(tc.name)) && !turnTools.some((t) => t.name === tc.name)
              ? { output: `Operação rejeitada: ${tc.name} não está disponível neste turno.`, stateChanged: false, failed: true }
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
          if (!complete) continue;
        }

        finalNarration = res.text;
        break;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.db.logAIUsage({
          campaignId,
          provider: providerName,
          model,
          role: 'master',
          inputTokens: 0,
          outputTokens: 0,
          latencyMs: Date.now() - started,
          error: message,
        });
        return {
          toolsExecuted,
          error: message,
        };
      }
    }

    // As ferramentas já mudaram a mesa: o turno não pode terminar em silêncio
    if (!finalNarration.trim() && toolExecutions.length > 0) {
      try {
        const closing = await this.generateWithTimeout(
          provider,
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

    // Enforcement determinístico no servidor para perigo físico real (queda) por ator exato
    if (providerName !== 'mock') {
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
          if (!this.customProviders.has(providerName)) {
            try {
              messages.push({ role: 'assistant', content: finalNarration });
              messages.push({
                role: 'user',
                content: `[RESULTADO OFICIAL DO SERVIDOR (resolve_hazard executado para ${actorChar.name})]: ${hazRes.output}\nReescreva a narração incorporando este resultado exato (dano e condição aplicados na ficha), sem linguagem técnica.`,
              });
              const rewriteRes = await this.generateWithTimeout(
                provider,
                { model, messages, historyTools: turnTools, temperature: 0.4 },
                20000
              );
              if (rewriteRes.text.trim()) {
                finalNarration = stripInternalMetaTags(rewriteRes.text);
              }
            } catch {
              // Fallback: mantém resultado oficial registrado
            }
          }
        }
      }
    }

    const neutralNarration = () => {
      const officialSummary = toolOutputs.filter(Boolean).slice(-3).join(' ');
      return officialSummary
        ? `${officialSummary}\n\nO mundo reage exatamente ao que foi validado pela cena. O que vocês fazem agora?`
        : `A cena em ${camp?.currentScene || 'sua jornada'} permanece sob tensão enquanto o grupo avalia o próximo passo. O que vocês fazem agora?`;
    };

    // Conferência da ficha: nenhum dano, morte, pagamento ou item narrado é publicado sem registro no servidor
    const ledgerEnabled =
      camp?.phase === 'active' && (providerName !== 'mock' || this.customProviders.has(providerName));
    const ledger: LedgerReport = { status: 'ok', applied: [], mismatches: [] };
    const factOwner = audience.mode === 'private' ? audience.targetPlayerId : undefined;
    let news: WorldNews | undefined;
    const before = registeredSinceLastScene(this.db, campaignId, factOwner).filter((r) => !toolOutputs.some((o) => o.includes(r.output)));
    const reconcile = async (narration: string): Promise<string> => {
      if (!ledgerEnabled || !narration.trim() || this.db.listCharacters(campaignId).length === 0) return narration;
      let current = narration;
      for (let pass = 0; pass < 2; pass++) {
        const fastModel = cfg.fastModel || model;
        const started = Date.now();
        let changes: ReturnType<typeof parseLedgerResponse>;
        let leaks: string[] = [];
        const playerActions = roundActions.map((e) => `${e.actorName || 'Jogador'}: ${e.content}`);
        const facts = factsFor(this.db.getWorldFacts(campaignId), factOwner).filter((f) => f.status === 'open').slice(-20);
        try {
          const res = await this.generateWithTimeout(
            provider,
            {
              model: fastModel,
              messages: buildLedgerMessages({
                narration: current,
                playerActions,
                characters: this.db.listCharacters(campaignId),
                executions: [...before, ...toolExecutions],
                facts,
              }),
              tools: [LEDGER_TOOL],
              toolChoice: LEDGER_TOOL.name,
              temperature: 0,
            },
            12000
          );
          this.db.logAIUsage({
            campaignId,
            provider: providerName,
            model: fastModel,
            role: 'fast',
            inputTokens: res.inputTokens,
            outputTokens: res.outputTokens,
            latencyMs: Date.now() - started,
          });
          changes = parseLedgerResponse(res);
          ({ news, leaks } = parseLedgerNews(res, { narration: current, playerActions, facts, npcs: this.db.listNPCs(campaignId) }));
        } catch (err) {
          this.db.logAIUsage({
            campaignId,
            provider: providerName,
            model: fastModel,
            role: 'fast',
            inputTokens: 0,
            outputTokens: 0,
            latencyMs: Date.now() - started,
            error: `Conferência da ficha: ${err instanceof Error ? err.message : String(err)}`,
          });
          changes = undefined;
        }
        if (!changes) {
          ledger.status = 'unavailable';
          return current;
        }
        const outcome = await applyNarratedChanges({
          db: this.db,
          world: this.world,
          campaignId,
          narration: current,
          changes,
          executions: [...before, ...toolExecutions],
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
        const wrong = pass === 0 ? [...outcome.mismatches, ...leaks] : outcome.mismatches;
        if (wrong.length === 0) return current;
        if (pass === 1) break;
        try {
          const rewrite = await this.generateWithTimeout(
            provider,
            {
              model,
              messages: [
                ...messages,
                { role: 'assistant', content: current },
                {
                  role: 'user',
                  content: `[FICHA OFICIAL DO SERVIDOR]\nA narração afirmou fatos que não aconteceram:\n- ${wrong.join('\n- ')}${
                    ledger.applied.length ? `\nRegistrado na ficha:\n- ${ledger.applied.join('\n- ')}` : ''
                  }\nReescreva a narração inteira respeitando exatamente esses resultados, sem linguagem técnica e sem acrescentar novos ferimentos, pagamentos ou itens.`,
                },
              ],
              historyTools: turnTools,
              temperature: 0.4,
            },
            20000
          );
          const text = stripInternalMetaTags(rewrite.text);
          if (!text && outcome.mismatches.length === 0) return current;
          if (!text) break;
          current = text;
        } catch {
          if (outcome.mismatches.length === 0) return current;
          break;
        }
      }
      news = undefined;
      return neutralNarration();
    };
    const isPrivateDelivery = audience.mode === 'private' && Boolean(audience.targetPlayerId);

    // Voz e imagem começam enquanto a ficha e a coerência são conferidas. Segredos nunca geram voz nem imagem.
    const delivery = new SceneDelivery(
      this.db,
      this.voiceGen,
      isPrivateDelivery ? undefined : this.imageGen,
      campaignId,
      turnStarted,
      !isPrivateDelivery && this.hasListeners(campaignId),
      providerName === 'mock' ? undefined : { provider, model: cfg.fastModel || model }
    );
    delivery.stage(finalNarration);
    finalNarration = await reconcile(finalNarration);

    // Avaliador determinístico independente (Narrative-State Consistency) antes de publicar
    if (finalNarration.trim() && (providerName !== 'mock' || this.customProviders.has(providerName))) {
      const secrets = this.db.getCampaignSecrets(campaignId);
      const npcs = this.db.listNPCs(campaignId);
      const combat = this.db.getCombat(campaignId);
      const secretStrings = [
        ...(secrets.narrativePlan?.hiddenThreats ?? []),
        ...(secrets.narrativePlan?.npcLies ?? []),
        ...(secrets.worldBible ? [secrets.worldBible] : []),
        ...npcs.map((n) => n.hiddenAgenda).filter(Boolean),
      ];

      const declaredActions = this.db
        .listStoryEvents(campaignId, 40)
        .filter((e) => e.type === 'player_action' && (e.visibility === 'public' || e.targetPlayerId === audience.targetPlayerId))
        .map((e) => e.content);

      const recentForRolls = this.db.listStoryEvents(campaignId, 40);
      const sinceNarration = recentForRolls.slice(recentForRolls.map((e) => e.type).lastIndexOf('narration') + 1);
      const rolledAttacks = sinceNarration.filter((e) => e.metadata?.attack || e.metadata?.ability).map((e) => String(e.metadata?.ability ?? e.metadata?.reason ?? ''));
      let evalResult = evaluateGMResponse({
        narrationText: finalNarration,
        toolsExecuted,
        toolExecutions,
        failedTools,
        directives,
        characters: this.db.listCharacters(campaignId),
        npcs,
        secretStrings,
        recentEvents: roundActions,
        retrievedEvents: retrieval?.historicalEvents,
        retrievedMemories: retrieval?.memories,
        hasPrivateAction: audience.mode === 'private',
        combatActive: storyMode || Boolean(combat?.active),
        declaredActions,
        rolledAttacks,
        freeCharacters: autoPlayed(this.db, campaignId).map((c) => c.name),
        roundActors: roundActions.map((e) => e.actorName || '').filter(Boolean),
      });

      if (!evalResult.passed) {
        try {
          messages.push({ role: 'assistant', content: finalNarration });
          messages.push({
            role: 'user',
            content: `[AVALIADOR AUTOMÁTICO BLOQUEOU A RESPOSTA]:\n- ${evalResult.violations.join('\n- ')}\nReescreva apenas a narração respeitando rigorosamente o estado oficial do servidor, os fatos históricos recuperados e as falhas/sucessos das ferramentas já executadas. NÃO invente rolagens, NÃO escreva nomes de ferramentas no texto (como request_roll), NÃO invente itens, dano ou sucessos.`,
          });
          // Regeneração corretiva SEM tools para impedir mutações duplicadas (Etapa 6)
          const retryRes = await this.generateWithTimeout(
            provider,
            {
              model,
              messages,
              historyTools: turnTools,
              temperature: 0.4,
            },
            20000
          );
          if (retryRes.text.trim()) {
            finalNarration = await reconcile(stripInternalMetaTags(retryRes.text));
            evalResult = evaluateGMResponse({
              narrationText: finalNarration,
              toolsExecuted,
              toolExecutions,
              failedTools,
              directives,
              characters: this.db.listCharacters(campaignId),
              npcs,
              secretStrings,
              recentEvents: roundActions,
              retrievedEvents: retrieval?.historicalEvents,
              retrievedMemories: retrieval?.memories,
              hasPrivateAction: audience.mode === 'private',
              combatActive: storyMode || Boolean(combat?.active),
        declaredActions,
        rolledAttacks,
        freeCharacters: autoPlayed(this.db, campaignId).map((c) => c.name),
        roundActors: roundActions.map((e) => e.actorName || '').filter(Boolean),
            });
          }
        } catch {
          // Keep evaluation report logged
        }
      }
      if (!evalResult.passed && evalResult.criticalFailure) {
        finalNarration = neutralNarration();
        news = undefined;
        evalResult = { ...evalResult, blockedAndReplaced: true };
      }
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
        } else if (providerName !== 'mock') {
          // Não segura a cena: se demorar mais que voz e imagem, as opções aparecem em seguida.
          void (async () => {
              try {
                const fastModel = cfg.fastModel || model;
                const sugRes = await provider.generate({
                  model: fastModel,
                  temperature: 0.4,
                  signal: AbortSignal.timeout(20_000),
                  messages: [
                    {
                      role: 'system',
                      content:
                        'Gere exatamente 3 opções curtas (máximo 65 caracteres cada) do que os jogadores podem fazer AGORA com base na narração abaixo. Responda APENAS com um array JSON de 3 strings em português.',
                    },
                    { role: 'user', content: cleanNarration.slice(-900) },
                  ],
                });
                const match = sugRes.text.match(/\[[\s\S]*\]/);
                if (match) {
                  const parsed = JSON.parse(match[0]);
                  if (Array.isArray(parsed) && parsed.length > 0) {
                    if (!delivery.isCurrent()) return;
                    this.db.updateCampaignMeta(campaignId, {
                      suggestedActions: parsed.map(String).slice(0, 3),
                    });
                    if (delivery.published) this.onMediaReady?.(campaignId);
                  }
                }
              } catch {
                // Non-fatal
              }
            })();
        }
      }
      }
    }

    const ready = cleanNarration ? await delivery.wait() : undefined;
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
        },
      });
    }

    if (narrationEvent && news) recordWorldNews(this.db, campaignId, news, factOwner);

    // No mesmo passo do texto, para a mesma sincronização levar tudo. O que não ficou pronto entra depois.
    if (narrationEvent) delivery.publish(narrationEvent.id, () => this.onMediaReady?.(campaignId));
    else delivery.cancel();

    if (this.wiki) {
      try {
        this.wiki.syncCampaign(this.db, campaignId);
      } catch {
        // Non-fatal: SQLite already persisted official state
      }
    }

    // Resume em segundo plano quando 12 ou mais eventos públicos ainda não foram resumidos
    if (!isPrivateDelivery && this.db.countPublicEventsSinceSummary(campaignId) >= 12) {
      this.summarizeRecentEvents(campaignId).catch(() => {});
    }

    return { narrationEvent, toolsExecuted };
  }

  public async summarizeRecentEvents(campaignId: string): Promise<void> {
    const cfg = this.db.getInternalAIConfig();
    const { provider, providerName } = this.resolveProvider();
    const model = cfg.fastModel || cfg.masterModel || 'gemini-3.5-flash-lite';
    const recent = this.db.listStoryEvents(campaignId, 30).filter((e) => e.visibility === 'public');
    if (recent.length < 4) return;

    const started = Date.now();
    try {
      const res = await provider.generate({
        model,
        messages: [
          { role: 'system', content: SUMMARIZER_SYSTEM_PROMPT },
          {
            role: 'user',
            content: recent.map((e) => `[${e.actorName || e.type}]: ${e.content}`).join('\n'),
          },
        ],
        temperature: 0.3,
        signal: AbortSignal.timeout(60_000),
      });

      this.db.logAIUsage({
        campaignId,
        provider: providerName,
        model,
        role: 'fast',
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        latencyMs: Date.now() - started,
      });

      // A mesa pode ter trocado de história ou voltado a rodada enquanto o resumo era escrito.
      const still = this.db.listStoryEvents(campaignId, 200).some((e) => e.id === recent[recent.length - 1].id);
      if (res.text.trim() && still) {
        this.db.addMemorySummary(campaignId, res.text.trim(), recent[recent.length - 1]?.id);
      }
    } catch {
      // Non-critical background task
    }
  }
}
