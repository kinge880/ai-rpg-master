import type { GameDatabase } from '../db/database.js';
import type { ImageGenerator } from '../media/imageGenerator.js';
import { buildScenePrompt, renderScene, visibleCondition } from '../media/sceneIllustrator.js';
import type { NarrationJob, VoiceGenerator } from '../media/voiceGenerator.js';
import type { AIProvider } from './types.js';

/** Da ação do jogador à cena na tela. A margem final cobre o envio e o carregamento no aparelho. */
const SCENE_BUDGET_MS = 5500;
/** Se o texto sozinho gastou o prazo, voz e imagem ainda ganham este tempo para chegar junto. */
const MIN_GRACE_MS = 1200;

type SceneImage = { url: string; prompt: string } | undefined;

/** Pedido de voz da narração, com os personagens que podem falar e o clima da cena. */
export function narrationRequest(db: GameDatabase, campaignId: string, text: string) {
  const cfg = db.getInternalAIConfig();
  if (cfg.voiceProvider !== 'gemini' && cfg.voiceProvider !== 'edge') return undefined;
  const camp = db.getCampaignById(campaignId);
  return {
    text,
    provider: cfg.voiceProvider,
    geminiKey: cfg.geminiKey,
    style: cfg.voiceStyle,
    voiceName: cfg.voiceName,
    rate: cfg.voiceRate,
    theme: `${camp?.theme ?? ''} ${camp?.atmosphere ?? ''}`,
    speakers: [
      ...db.listNPCs(campaignId).map((n) => ({ name: n.name, about: `${n.role} ${n.publicSummary}` })),
      ...db.listCharacters(campaignId).map((c) => ({ name: c.name, about: `${c.race} ${c.archetype} ${c.appearance ?? ''}` })),
    ],
    mood: { combat: Boolean(db.getCombat(campaignId)?.active), tension: camp?.tensionLevel },
  };
}

/**
 * Entrega de uma cena: produz voz e imagem ao mesmo tempo e segura o texto até ficarem prontas ou o prazo acabar.
 * `stage` pode ser chamado de novo se a conferência mudar a narração; só o que mudou é refeito.
 */
export class SceneDelivery {
  public published = false;
  private narration = '';
  private looks = '';
  private voice?: NarrationJob;
  private image?: Promise<SceneImage>;
  private renderedImage: SceneImage;
  private version = 0;
  private readonly marks: Record<string, number> = {};
  private expectedNarrationId: string | undefined;

  constructor(
    private db: GameDatabase,
    private voiceGen: VoiceGenerator,
    private imageGen: ImageGenerator | undefined,
    private campaignId: string,
    private startedAt: number,
    private withVoice: boolean,
    private llm?: { provider: AIProvider; model: string }
  ) {
    this.expectedNarrationId = db.getLatestPublicNarrationId(campaignId) ?? undefined;
  }

  /** false depois que outra narração pública tomou o lugar desta. */
  public isCurrent(): boolean {
    return (this.db.getLatestPublicNarrationId(this.campaignId) ?? undefined) === this.expectedNarrationId;
  }

  public stage(narration: string): void {
    const text = narration.trim();
    if (!text) return;
    const changed = text !== this.narration;
    const looks = this.db.listCharacters(this.campaignId).map((c) => visibleCondition(c)).join('|');
    if (changed) {
      this.narration = text;
      this.mark('texto');
      this.startVoice(text);
    }
    // Quem caiu durante a conferência precisa aparecer caído na imagem.
    if (changed || looks !== this.looks) {
      this.looks = looks;
      this.startImage(text);
    }
  }

  private mark(name: string): void {
    this.marks[name] = Date.now() - this.startedAt;
  }

  private startVoice(text: string): void {
    this.voice?.cancel();
    this.voice = undefined;
    const request = this.withVoice ? narrationRequest(this.db, this.campaignId, text) : undefined;
    if (!request) return;
    try {
      const job = this.voiceGen.start(request);
      this.voice = job;
      void job.firstAudio.then((ok) => ok && this.voice === job && this.mark('voz'));
    } catch {
      // Texto sem nada para falar
    }
  }

  private startImage(text: string): void {
    if (!this.imageGen || this.db.getInternalAIConfig().imageProvider === 'off') return;
    const version = ++this.version;
    this.renderedImage = undefined;
    this.image = renderScene(
      this.db,
      this.imageGen,
      this.campaignId,
      () => buildScenePrompt(this.db, this.campaignId, text, this.llm),
      () => version === this.version && this.isCurrent()
    )
      .then((image) => {
        if (image && version === this.version) {
          this.renderedImage = image;
          this.mark('imagem');
        }
        return image;
      })
      .catch((err) => {
        console.warn('[Imagem] Falha ao ilustrar a cena:', err);
        return undefined;
      });
  }

  /** Espera o que estiver em produção, sem passar do prazo da cena. */
  public async wait(): Promise<{ audioUrl?: string }> {
    const pending = [this.voice?.firstAudio, this.image].filter(Boolean);
    let speaks: boolean | undefined;
    void this.voice?.firstAudio.then((ok) => (speaks = ok));
    if (pending.length > 0) {
      let timer: NodeJS.Timeout | undefined;
      const left = Math.max(SCENE_BUDGET_MS - (Date.now() - this.startedAt), MIN_GRACE_MS);
      await Promise.race([
        Promise.allSettled(pending),
        new Promise<void>((resolve) => (timer = setTimeout(resolve, left))),
      ]);
      clearTimeout(timer);
    }
    // Voz ainda a caminho também segue com a cena: o aparelho continua do ponto em que ela estiver.
    return { audioUrl: speaks === false ? undefined : this.voice?.url };
  }

  /** Publica a imagem junto com a narração recém-gravada, ou assim que ela ficar pronta. */
  public publish(narrationId: string, onLateImage: () => void): void {
    this.published = true;
    const save = (image: SceneImage) => {
      if (!image || !this.isCurrent()) return false;
      this.db.updateCampaignMeta(this.campaignId, { sceneImageUrl: image.url, sceneImagePrompt: image.prompt });
      return true;
    };
    if (this.db.getLatestPublicNarrationId(this.campaignId) === narrationId) this.expectedNarrationId = narrationId;
    if (this.renderedImage) save(this.renderedImage);
    else void this.image?.then((image) => save(image) && onLateImage());

    this.mark('publicada');
    if (this.voice || this.image) {
      const report = Object.entries(this.marks).map(([k, ms]) => `${k} ${(ms / 1000).toFixed(1)}s`);
      console.log(`[Cena] ${report.join(' · ')}`);
    }
  }

  public cancel(): void {
    this.version++;
    this.voice?.cancel();
  }
}
