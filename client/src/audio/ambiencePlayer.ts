import type { AmbientSound } from '@rpg/shared';

const FADE_SECONDS = 2;
/** O MP3 guarda um respiro mudo nas pontas; o laço pula esse trecho. */
const EDGE_SECONDS = 0.06;

interface Layer {
  gain: GainNode;
  source?: AudioBufferSourceNode;
}

/** Sons de fundo em laço, com entrada e saída suaves. */
export class AmbiencePlayer {
  private layers = new Map<AmbientSound, Layer>();
  private files = new Map<AmbientSound, Promise<AudioBuffer>>();

  constructor(private readonly ctx: AudioContext) {}

  play(sounds: AmbientSound[], volume: number): void {
    for (const [sound, layer] of this.layers) {
      if (sounds.includes(sound)) continue;
      this.layers.delete(sound);
      this.fade(layer, 0);
      layer.source?.stop(this.ctx.currentTime + FADE_SECONDS);
    }
    for (const sound of sounds) {
      const playing = this.layers.get(sound);
      if (playing) this.fade(playing, volume);
      else void this.start(sound, volume);
    }
  }

  private fade(layer: Layer, to: number): void {
    layer.gain.gain.setTargetAtTime(to, this.ctx.currentTime, FADE_SECONDS / 4);
  }

  private async start(sound: AmbientSound, volume: number): Promise<void> {
    const layer: Layer = { gain: this.ctx.createGain() };
    layer.gain.gain.value = 0;
    layer.gain.connect(this.ctx.destination);
    this.layers.set(sound, layer);
    this.fade(layer, volume);
    try {
      let file = this.files.get(sound);
      if (!file) {
        file = fetch(`/sons/${sound}.mp3`)
          .then((r) => r.arrayBuffer())
          .then((data) => this.ctx.decodeAudioData(data));
        this.files.set(sound, file);
      }
      const buffer = await file;
      // O lugar pode ter mudado enquanto o arquivo carregava.
      if (this.layers.get(sound) !== layer) return;
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.loopStart = EDGE_SECONDS;
      source.loopEnd = buffer.duration - EDGE_SECONDS;
      source.connect(layer.gain);
      source.start(0, EDGE_SECONDS);
      layer.source = source;
    } catch {
      // Sem o arquivo a cena segue em silêncio, e a próxima troca tenta de novo.
      this.files.delete(sound);
      if (this.layers.get(sound) === layer) this.layers.delete(sound);
    }
  }
}
