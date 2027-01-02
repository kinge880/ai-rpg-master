import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ImageProviderName } from '@rpg/shared';

export interface ImageGenConfig {
  imageProvider: ImageProviderName;
  comfyuiUrl: string;
  comfyuiCheckpoint: string;
}

export interface SceneImageOptions {
  style?: string;
  /** Mesma chave, mesma semente: o lugar mantém composição parecida entre cenas. */
  seedKey?: string;
  /** Conferido quando chega a vez na fila, para não gastar GPU com cena que já passou. */
  isCurrent?: () => boolean;
}

/** As imagens saem em fila: um pedido sem resposta prenderia todas as seguintes. */
const COMFY_ANSWER_MS = 15_000;

const DEFAULT_STYLE = 'fantasy digital painting, cinematic lighting';

function seedFrom(key?: string): number {
  return key
    ? (crypto.createHash('sha256').update(key).digest().readUInt32BE(0) % 999998) + 1
    : crypto.randomInt(1, 999999);
}

export class ImageGenerator {
  private queue: Promise<unknown> = Promise.resolve();
  private mediaDir: string;

  constructor(mediaDir = path.join(process.cwd(), 'data', 'media')) {
    this.mediaDir = mediaDir;
    fs.mkdirSync(this.mediaDir, { recursive: true });
  }

  public getMediaDir(): string {
    return this.mediaDir;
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
      const checkpoints = data?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0] ?? [];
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
        : `${prompt}. ${opts.style ?? DEFAULT_STYLE}, wide shot, detailed, no text, no watermark`;
    const seed = seedFrom(opts.seedKey);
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
        try {
          return await this.runComfyTxt2Img(
            `${prompt}. ${opts.style ?? DEFAULT_STYLE}, cinematic wide angle, detailed environment`,
            768,
            448,
            cfg,
            seedFrom(opts.seedKey),
            undefined,
            opts.isCurrent
          );
        } catch {
          return opts.isCurrent?.() === false ? undefined : this.fetchPollinationsScene(prompt, opts);
        }
      }
      return this.fetchPollinationsScene(prompt, opts);
    });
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
    opts: Pick<SceneImageOptions, 'style'> = {}
  ): Promise<string | undefined> {
    return this.enqueue(async () => {
      if (cfg.imageProvider === 'off') return undefined;
      if (cfg.imageProvider === 'comfyui') {
        try {
          return await this.runComfyTxt2Img(
            `${prompt}, fully clothed, character portrait, ${opts.style ?? DEFAULT_STYLE}, clear lighting`,
            640,
            768,
            cfg,
            seedFrom()
          );
        } catch {
          return this.buildPollinationsUrl(prompt, 512, 640, 'portrait', opts);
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
      const url = await this.runComfyTxt2Img('a lantern on a wooden table', 512, 512, cfg, 1, 240_000);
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

  private async runComfyTxt2Img(
    positivePrompt: string,
    width: number,
    height: number,
    cfg: ImageGenConfig,
    seed: number,
    limitMs = 60_000,
    isCurrent?: () => boolean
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

    const isTurbo = /turbo|lightning/i.test(ckpt);
    const workflow = {
      '3': {
        class_type: 'KSampler',
        inputs: {
          seed,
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
      '6': {
        class_type: 'CLIPTextEncode',
        inputs: { text: positivePrompt, clip: ['4', 1] },
      },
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

    // Até 60s: a primeira carga na VRAM leva de 15 a 25s. Consulta curta para não somar atraso à cena.
    const deadline = Date.now() + limitMs;
    let filename = '';
    let subfolder = '';
    let type = 'output';

    while (Date.now() < deadline && isCurrent?.() !== false) {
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
