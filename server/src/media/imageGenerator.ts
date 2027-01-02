import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ImageProviderName } from '@rpg/shared';
import { lookIn } from './portraitPrompt.js';

export interface ImageGenConfig {
  imageProvider: ImageProviderName;
  comfyuiUrl: string;
  comfyuiCheckpoint: string;
}

/** Um retrato já desenhado e como a pessoa é chamada no pedido. */
export interface SceneReference {
  url: string;
  who: string;
}

/** De onde saiu um retrato: a aparência escrita na ficha e a descrição usada no desenho. */
export interface PortraitOrigin {
  appearance: string;
  look: string;
}

/** Cena de duas pessoas em pedidos separados: o quadro inteiro, sem gente, e cada pessoa em uma metade. */
export interface ScenePair {
  whole: string;
  people: [string, string];
}

export interface SceneImageOptions {
  style?: string;
  /** O mesmo pedido em poucas palavras, para os checkpoints que leem em blocos de 75 fichas. */
  brief?: string;
  /** Para os mesmos checkpoints, que com dois descritos no mesmo pedido desenham um só. */
  pair?: ScenePair;
  /** Retratos de quem está na cena. Só os modelos que aceitam imagem de referência usam. */
  references?: SceneReference[];
  /** Conferido quando chega a vez na fila, para não gastar GPU com cena que já passou. */
  isCurrent?: () => boolean;
}

/** As imagens saem em fila: um pedido sem resposta prenderia todas as seguintes. */
const COMFY_ANSWER_MS = 15_000;
/** O primeiro desenho depois de ligar ou de trocar de modelo já levou mais de 100 s. */
const COLD_MS = 240_000;

const DEFAULT_STYLE = 'fantasy digital painting, cinematic lighting';

/** A semente muda a cada imagem. Presa ao lugar, ela repetia a mesma pose e o mesmo enquadramento em todas as cenas dali. */
const newSeed = () => crypto.randomInt(1, 999_999);

/** FLUX.2 klein lê frases longas, separa pessoas e aceita retratos como referência. */
const isKlein = (model: string) => /flux.?2.*klein/i.test(model);
const MAX_REFERENCES = 2;
/** Referência pequena basta para rosto e roupa, e cada ponto dela custa tempo de placa. */
const REFERENCE_MEGAPIXELS = 0.1;

export class ImageGenerator {
  private queue: Promise<unknown> = Promise.resolve();
  private mediaDir: string;
  /** O modelo que já desenhou nesta execução. O primeiro desenho espera o modelo sair do disco. */
  private loaded?: string;

  constructor(mediaDir = path.join(process.cwd(), 'data', 'media')) {
    this.mediaDir = mediaDir;
    fs.mkdirSync(this.mediaDir, { recursive: true });
  }

  public getMediaDir(): string {
    return this.mediaDir;
  }

  private originFile(url: string): string {
    return path.join(this.mediaDir, `${path.basename(url)}.json`);
  }

  /** Com que descrição este retrato foi desenhado. As cenas usam a mesma. */
  public portraitOrigin(url: string): PortraitOrigin | undefined {
    try {
      return JSON.parse(fs.readFileSync(this.originFile(url), 'utf8')) as PortraitOrigin;
    } catch {
      return undefined;
    }
  }

  /**
   * Serializa todas as gerações (concorrência = 1) para proteger os 12 GB de VRAM da RTX 3060
   * mesmo quando 4 jogadores criam personagens ao mesmo tempo.
   */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => {});
    return next;
  }

  public async listComfyCheckpoints(comfyuiUrl: string): Promise<{ online: boolean; checkpoints: string[] }> {
    const base = comfyuiUrl.replace(/\/+$/, '');
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${base}/object_info/CheckpointLoaderSimple`, {
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!res.ok) return { online: false, checkpoints: [] };
      const data = (await res.json()) as {
        CheckpointLoaderSimple?: {
          input?: { required?: { ckpt_name?: [string[]] } };
        };
      };
      const unets = (await fetch(`${base}/object_info/UNETLoader`, { signal: AbortSignal.timeout(3000) })
        .then((r) => r.json())
        .catch(() => ({}))) as { UNETLoader?: { input?: { required?: { unet_name?: [string[]] } } } };
      const checkpoints = [
        ...(data?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0] ?? []),
        ...(unets.UNETLoader?.input?.required?.unet_name?.[0] ?? []).filter(isKlein),
      ];
      return { online: true, checkpoints };
    } catch {
      return { online: false, checkpoints: [] };
    }
  }

  public buildPollinationsUrl(
    prompt: string,
    width: number,
    height: number,
    kind: 'scene' | 'portrait' = 'scene',
    opts: SceneImageOptions = {}
  ): string {
    const styled =
      kind === 'portrait'
        ? `${prompt}, ${opts.style ?? DEFAULT_STYLE}, detailed character illustration, clear lighting, clean background, no text, no watermark`
        : `${prompt}. ${opts.style ?? DEFAULT_STYLE}, detailed, no text, no watermark`;
    const seed = newSeed();
    return `https://image.pollinations.ai/prompt/${encodeURIComponent(styled)}?width=${width}&height=${height}&model=flux&nologo=true&enhance=false&seed=${seed}`;
  }

  public async generateSceneImage(
    prompt: string,
    cfg: ImageGenConfig,
    opts: SceneImageOptions = {}
  ): Promise<string | undefined> {
    return this.enqueue(async () => {
      if (cfg.imageProvider === 'off' || opts.isCurrent?.() === false) return undefined;
      if (cfg.imageProvider === 'comfyui') {
        const style = `${opts.style ?? DEFAULT_STYLE}, modest clothing`;
        const pair = opts.pair && { whole: `${opts.pair.whole}. ${style}`, people: opts.pair.people.map((p) => `${p}. ${style}`) as ScenePair['people'] };
        try {
          return await this.runComfyTxt2Img(
            `${isKlein(cfg.comfyuiCheckpoint) ? prompt : opts.brief ?? prompt}. ${style}`,
            768,
            448,
            cfg,
            { isCurrent: opts.isCurrent, references: opts.references, pair }
          );
        } catch (err) {
          if (opts.isCurrent?.() !== false) this.localFailed('a cena', err);
          return undefined;
        }
      }
      return this.fetchPollinationsScene(prompt, opts);
    });
  }

  /** Quem escolheu o gerador local não pediu para mandar nada a um site: sem ele, a mesa fica sem a imagem. */
  private localFailed(what: string, err: unknown): void {
    console.warn(`[Imagem] O ComfyUI não entregou ${what}, que fica sem imagem. Nada foi enviado para fora:`, err instanceof Error ? err.message : err);
  }

  /**
   * O Pollinations só desenha quando a URL é aberta. Baixar aqui faz a imagem chegar pronta ao jogador,
   * em vez de começar a ser gerada depois que o texto já apareceu. Sem imagem, a cena anterior permanece.
   */
  private async fetchPollinationsScene(prompt: string, opts: SceneImageOptions): Promise<string | undefined> {
    const key = process.env.POLLINATIONS_API_KEY;
    const publicUrl = this.buildPollinationsUrl(prompt, 768, 512, 'scene', opts);
    const url = key ? publicUrl.replace('https://image.pollinations.ai/prompt/', 'https://gen.pollinations.ai/image/') : publicUrl;
    try {
      const request = () =>
        fetch(url, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(25_000) });
      let res = await request();
      // Sem chave, o serviço libera uma imagem por vez e informa quando aceita a próxima.
      const wait = Number(res.headers.get('retry-after'));
      if ((res.status === 402 || res.status === 429) && wait > 0 && wait <= 45) {
        await new Promise((r) => setTimeout(r, (wait + 1) * 1000));
        if (opts.isCurrent?.() === false) return undefined;
        res = await request();
      }
      const type = res.headers.get('content-type') ?? '';
      if (!res.ok || !type.startsWith('image/')) throw new Error(`resposta ${res.status} ${type}`);
      const ext = type.includes('png') ? 'png' : type.includes('webp') ? 'webp' : 'jpg';
      const name = `${crypto.randomUUID()}.${ext}`;
      fs.writeFileSync(path.join(this.mediaDir, name), Buffer.from(await res.arrayBuffer()));
      return `/media/${name}`;
    } catch (err) {
      console.warn('[Imagem] Pollinations não entregou a cena:', err instanceof Error ? err.message : err);
      return undefined;
    }
  }

  public async generateCharacterPortrait(
    prompt: string,
    cfg: ImageGenConfig,
    opts: Pick<SceneImageOptions, 'style'> & { appearance?: string } = {}
  ): Promise<string | undefined> {
    return this.enqueue(async () => {
      if (cfg.imageProvider === 'off') return undefined;
      if (cfg.imageProvider === 'comfyui') {
        try {
          const url = await this.runComfyTxt2Img(
            `${prompt}, fully clothed, ${opts.style ?? DEFAULT_STYLE}, clear lighting`,
            640,
            768,
            cfg
          );
          if (opts.appearance !== undefined) {
            const origin: PortraitOrigin = { appearance: opts.appearance, look: lookIn(prompt) };
            fs.writeFileSync(this.originFile(url), JSON.stringify(origin));
          }
          return url;
        } catch (err) {
          this.localFailed('o retrato', err);
          return undefined;
        }
      }
      return this.buildPollinationsUrl(prompt, 512, 640, 'portrait', opts);
    });
  }

  /**
   * A primeira imagem depois de ligar o ComfyUI levou mais de 100 s, porque o modelo ainda vai do disco para a placa.
   * Uma imagem pequena no início faz essa espera acontecer antes da primeira cena.
   */
  public async warmUpComfy(cfg: ImageGenConfig): Promise<void> {
    const started = Date.now();
    while (!(await this.listComfyCheckpoints(cfg.comfyuiUrl)).online) {
      if (Date.now() - started > 180_000) return console.warn('[Imagem] O ComfyUI não abriu em 3 minutos.');
      await new Promise((r) => setTimeout(r, 2000));
    }
    try {
      const url = await this.runComfyTxt2Img('a lantern on a wooden table', 512, 512, cfg, { limitMs: COLD_MS });
      fs.rmSync(path.join(this.mediaDir, path.basename(url)), { force: true });
      console.log(`[Imagem] ComfyUI pronto em ${Math.round((Date.now() - started) / 1000)}s.`);
    } catch (err) {
      console.warn('[Imagem] O ComfyUI não aqueceu:', err instanceof Error ? err.message : err);
    }
  }

  /** Sem isto, pedidos de cenas que já passaram continuam ocupando a placa de vídeo. */
  private async cancelComfy(base: string, id: string): Promise<void> {
    const post = (path: string, body: object) =>
      fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(3000) });
    try {
      await post('/queue', { delete: [id] });
      const queue = (await (await fetch(`${base}/queue`, { signal: AbortSignal.timeout(3000) })).json()) as { queue_running?: unknown[][] };
      // Só interrompe o desenho em curso se for o nosso: a pessoa pode estar usando o ComfyUI para outra coisa.
      if (queue.queue_running?.some((job) => job.includes(id))) await post('/interrupt', { prompt_id: id });
    } catch {
      // Um ComfyUI que não responde não tem o que cancelar.
    }
  }

  private checkpointWorkflow(ckpt: string, positivePrompt: string, width: number, height: number, pair?: ScenePair): object {
    const isTurbo = /turbo|lightning/i.test(ckpt);
    const half = width / 2;
    const encode = (text: string) => ({ class_type: 'CLIPTextEncode', inputs: { text, clip: ['4', 1] } });
    /** O quadro inteiro pesa um pouco menos que as metades: dá um só lugar à cena sem apagar ninguém. */
    const positive = pair
      ? {
          whole: encode(pair.whole),
          left: encode(pair.people[0]),
          right: encode(pair.people[1]),
          around: { class_type: 'ConditioningSetAreaStrength', inputs: { conditioning: ['whole', 0], strength: 0.8 } },
          onLeft: { class_type: 'ConditioningSetArea', inputs: { conditioning: ['left', 0], width: half, height, x: 0, y: 0, strength: 1 } },
          onRight: { class_type: 'ConditioningSetArea', inputs: { conditioning: ['right', 0], width: half, height, x: half, y: 0, strength: 1 } },
          both: { class_type: 'ConditioningCombine', inputs: { conditioning_1: ['onLeft', 0], conditioning_2: ['onRight', 0] } },
          '6': { class_type: 'ConditioningCombine', inputs: { conditioning_1: ['around', 0], conditioning_2: ['both', 0] } },
        }
      : { '6': encode(positivePrompt) };
    return {
      '3': {
        class_type: 'KSampler',
        inputs: {
          seed: newSeed(),
          steps: isTurbo ? 4 : 20,
          cfg: isTurbo ? 1.8 : 7,
          sampler_name: isTurbo ? 'dpmpp_sde' : 'euler',
          scheduler: isTurbo ? 'karras' : 'normal',
          denoise: 1,
          model: ['4', 0],
          positive: ['6', 0],
          negative: ['7', 0],
          latent_image: ['5', 0],
        },
      },
      '4': {
        class_type: 'CheckpointLoaderSimple',
        inputs: { ckpt_name: ckpt },
      },
      '5': {
        class_type: 'EmptyLatentImage',
        inputs: { width, height, batch_size: 1 },
      },
      ...positive,
      '7': {
        class_type: 'CLIPTextEncode',
        inputs: {
          text: 'nudity, nsfw, bare breasts, cleavage, bare midriff, lingerie, bikini armor, text, watermark, signature, blurry, deformed, low quality, modern UI',
          clip: ['4', 1],
        },
      },
      '8': {
        class_type: 'VAEDecode',
        inputs: { samples: ['3', 0], vae: ['4', 2] },
      },
      '9': {
        class_type: 'SaveImage',
        inputs: { filename_prefix: 'rpg_master', images: ['8', 0] },
      },
    };
  }

  /** O codificador de texto e o VAE já instalados para o klein. O codificador menor deixa tudo na placa ao mesmo tempo. */
  private async kleinParts(base: string): Promise<{ clip: string; vae: string }> {
    const options = async (node: string, field: string): Promise<string[]> => {
      const res = await fetch(`${base}/object_info/${node}`, { signal: AbortSignal.timeout(COMFY_ANSWER_MS) });
      const info = (await res.json()) as Record<string, { input?: { required?: Record<string, [string[]]> } }>;
      return info[node]?.input?.required?.[field]?.[0] ?? [];
    };
    const [clips, vaes] = await Promise.all([options('CLIPLoader', 'clip_name'), options('VAELoader', 'vae_name')]);
    const encoders = clips.filter((n) => /qwen.?3.?4b/i.test(n));
    const clip = encoders.find((n) => /fp4|fp8/i.test(n)) ?? encoders[0];
    const vae = vaes.find((n) => /flux.?2.*vae/i.test(n));
    if (!clip || !vae) throw new Error('Faltam no ComfyUI o codificador qwen_3_4b ou o flux2-vae do FLUX.2 klein.');
    return { clip, vae };
  }

  /** Manda o retrato ao ComfyUI, que pode estar em outra máquina. */
  private async uploadReference(base: string, url: string): Promise<string | undefined> {
    const name = path.basename(url);
    const file = path.join(this.mediaDir, name);
    if (!fs.existsSync(file)) return undefined;
    const form = new FormData();
    form.append('image', new Blob([new Uint8Array(fs.readFileSync(file))]), `rpg_${name}`);
    form.append('overwrite', 'true');
    const res = await fetch(`${base}/upload/image`, { method: 'POST', body: form, signal: AbortSignal.timeout(COMFY_ANSWER_MS) });
    return res.ok ? ((await res.json()) as { name: string }).name : undefined;
  }

  private async kleinWorkflow(base: string, unet: string, prompt: string, width: number, height: number, references: SceneReference[]): Promise<object> {
    const { clip, vae } = await this.kleinParts(base);
    const sent = (await Promise.all(references.slice(0, MAX_REFERENCES).map(async (r) => ({ ...r, file: await this.uploadReference(base, r.url).catch(() => undefined) })))).filter((r) => r.file);
    const guide = sent.map((r, i) => `Image ${i + 1} shows only the face, hair and clothes of ${r.who}.`).join(' ');
    const nodes: Record<string, { class_type: string; inputs: Record<string, unknown> }> = {
      unet: { class_type: 'UNETLoader', inputs: { unet_name: unet, weight_dtype: 'default' } },
      clip: { class_type: 'CLIPLoader', inputs: { clip_name: clip, type: 'flux2', device: 'default' } },
      vae: { class_type: 'VAELoader', inputs: { vae_name: vae } },
      text: { class_type: 'CLIPTextEncode', inputs: { text: guide ? `${guide} Draw a new scene, with a new pose and a new background: ${prompt}` : prompt, clip: ['clip', 0] } },
      blank: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['text', 0] } },
      noise: { class_type: 'RandomNoise', inputs: { noise_seed: newSeed() } },
      sampler: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
      steps: { class_type: 'Flux2Scheduler', inputs: { steps: 4, width, height } },
      size: { class_type: 'EmptyFlux2LatentImage', inputs: { width, height, batch_size: 1 } },
    };
    let positive: [string, number] = ['text', 0];
    let negative: [string, number] = ['blank', 0];
    sent.forEach((r, i) => {
      nodes[`load${i}`] = { class_type: 'LoadImage', inputs: { image: r.file } };
      nodes[`small${i}`] = { class_type: 'ImageScaleToTotalPixels', inputs: { image: [`load${i}`, 0], upscale_method: 'area', megapixels: REFERENCE_MEGAPIXELS, resolution_steps: 16 } };
      nodes[`code${i}`] = { class_type: 'VAEEncode', inputs: { pixels: [`small${i}`, 0], vae: ['vae', 0] } };
      nodes[`yes${i}`] = { class_type: 'ReferenceLatent', inputs: { conditioning: positive, latent: [`code${i}`, 0] } };
      nodes[`no${i}`] = { class_type: 'ReferenceLatent', inputs: { conditioning: negative, latent: [`code${i}`, 0] } };
      positive = [`yes${i}`, 0];
      negative = [`no${i}`, 0];
    });
    return {
      ...nodes,
      guide: { class_type: 'CFGGuider', inputs: { cfg: 1, model: ['unet', 0], positive, negative } },
      draw: { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['noise', 0], guider: ['guide', 0], sampler: ['sampler', 0], sigmas: ['steps', 0], latent_image: ['size', 0] } },
      '8': { class_type: 'VAEDecode', inputs: { samples: ['draw', 0], vae: ['vae', 0] } },
      '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'rpg_master', images: ['8', 0] } },
    };
  }

  private async runComfyTxt2Img(
    positivePrompt: string,
    width: number,
    height: number,
    cfg: ImageGenConfig,
    { limitMs, isCurrent, references, pair }: { limitMs?: number; isCurrent?: () => boolean; references?: SceneReference[]; pair?: ScenePair } = {}
  ): Promise<string> {
    const base = cfg.comfyuiUrl.replace(/\/+$/, '');
    let ckpt = cfg.comfyuiCheckpoint;
    if (!ckpt) {
      const info = await this.listComfyCheckpoints(base);
      if (!info.online || info.checkpoints.length === 0) {
        throw new Error('ComfyUI offline ou sem checkpoints.');
      }
      ckpt = info.checkpoints[0];
    }

    const workflow = isKlein(ckpt)
      ? await this.kleinWorkflow(base, ckpt, positivePrompt, width, height, references ?? [])
      : this.checkpointWorkflow(ckpt, positivePrompt, width, height, pair);

    const queueRes = await fetch(`${base}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow }),
      signal: AbortSignal.timeout(COMFY_ANSWER_MS),
    });
    if (!queueRes.ok) {
      throw new Error(`ComfyUI prompt failed: ${queueRes.status}`);
    }
    const { prompt_id } = (await queueRes.json()) as { prompt_id: string };

    // Consulta curta para não somar atraso à cena. Cortar a primeira carga no meio faria a cena seguinte começar do zero.
    const cold = this.loaded !== ckpt;
    const deadline = Date.now() + (limitMs ?? (cold ? COLD_MS : 60_000));
    let filename = '';
    let subfolder = '';
    let type = 'output';

    while (Date.now() < deadline && (cold || isCurrent?.() !== false)) {
      await new Promise((r) => setTimeout(r, 200));
      const histRes = await fetch(`${base}/history/${encodeURIComponent(prompt_id)}`, { signal: AbortSignal.timeout(COMFY_ANSWER_MS) });
      if (!histRes.ok) continue;
      const histData = (await histRes.json()) as Record<
        string,
        {
          outputs?: Record<string, { images?: Array<{ filename: string; subfolder: string; type: string }> }>;
        }
      >;
      const entry = histData[prompt_id];
      const img = entry?.outputs?.['9']?.images?.[0];
      if (img) {
        filename = img.filename;
        subfolder = img.subfolder;
        type = img.type;
        break;
      }
    }

    this.loaded = filename ? ckpt : undefined;
    if (!filename) {
      await this.cancelComfy(base, prompt_id);
      throw new Error('ComfyUI não entregou a imagem a tempo, ou a cena já passou.');
    }

    const viewUrl = `${base}/view?filename=${encodeURIComponent(filename)}&subfolder=${encodeURIComponent(subfolder)}&type=${encodeURIComponent(type)}`;
    const imgRes = await fetch(viewUrl, { signal: AbortSignal.timeout(COMFY_ANSWER_MS) });
    if (!imgRes.ok) {
      throw new Error('Falha ao baixar imagem gerada pelo ComfyUI.');
    }
    const buffer = Buffer.from(await imgRes.arrayBuffer());
    const localName = `${crypto.randomUUID()}.png`;
    fs.writeFileSync(path.join(this.mediaDir, localName), buffer);
    return `/media/${localName}`;
  }
}
