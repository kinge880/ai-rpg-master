import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

export const GEMINI_VOICES = [
  { id: 'Charon', label: 'Charon (Grave · Narrador de Mistério & Fantasia Sombria)' },
  { id: 'Orus', label: 'Orus (Madura · Contador de Livros & Crônicas Antigas)' },
  { id: 'Fenrir', label: 'Fenrir (Dramática · Narrador Épico de Aventura)' },
  { id: 'Enceladus', label: 'Enceladus (Sussurrada · Suspense & Terror)' },
  { id: 'Aoede', label: 'Aoede (Feminina · Contadora de Histórias Expressiva)' },
] as const;

export const PT_BR_VOICES = [
  { id: 'en-US-AndrewMultilingualNeural', label: 'Andrew Multilíngue (Mais Humana · Narrador)' },
  { id: 'pt-BR-AntonioNeural', label: 'Antônio (Masculina · PT-BR Padrão)' },
  { id: 'pt-BR-FranciscaNeural', label: 'Francisca (Feminina · PT-BR Expressiva)' },
] as const;

export const VOICE_STYLES: Record<string, { label: string; prompt: string }> = {
  mystery: {
    label: 'Mistério & Suspense',
    prompt:
      'Narre em português do Brasil como um mestre de RPG de mesa e narrador profissional de audiolivros de mistério e fantasia sombria. Use voz grave, pausas dramáticas naturais para criar suspense, entonação teatral e atuação expressiva nos diálogos. Leia apenas o texto abaixo:',
  },
  audiobook: {
    label: 'Audiolivro Clássico',
    prompt:
      'Narre em português do Brasil como um narrador caloroso e envolvente de contos e livros de fantasia clássica, com ritmo cadenciado, respiração natural e emoção genuína. Leia apenas o texto abaixo:',
  },
  epic: {
    label: 'Aventura Épica',
    prompt:
      'Narre em português do Brasil como um narrador épico de cinema e RPG de mesa, com intensidade dramática, ritmo firme e presença marcante. Leia apenas o texto abaixo:',
  },
  dark_whisper: {
    label: 'Sussurro Sombrio',
    prompt:
      'Narre em português do Brasil em tom baixo, misterioso e sombrio, com sussurros sutis e suspense crescente, como uma história contada à luz de velas. Leia apenas o texto abaixo:',
  },
};

/**
 * Remove markdown formatting and collapse whitespace so the TTS reads naturally.
 */
export function sanitizeTextForSpeech(text: string): string {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[•▪►▸◆◈✦✧🎲⚔️🛡️🔊]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1400);
}

/**
 * Envolve PCM linear (16-bit) em um header RIFF/WAVE padrão de 44 bytes.
 */
export function pcmToWav(
  pcmBuffer: Buffer,
  sampleRate = 24000,
  channels = 1,
  bitsPerSample = 16
): Buffer {
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // Subchunk1Size (PCM)
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcmBuffer.length, 40);

  return Buffer.concat([header, pcmBuffer]);
}

export class VoiceGenerator {
  private ttsDir: string;

  constructor(mediaRootDir: string = path.join(process.cwd(), 'data', 'media')) {
    this.ttsDir = path.join(mediaRootDir, 'tts');
    fs.mkdirSync(this.ttsDir, { recursive: true });
  }

  public async synthesizeGemini(params: {
    text: string;
    apiKey: string;
    voiceName?: string;
    style?: string;
  }): Promise<{ audioUrl: string; cached: boolean; bytes: number; engine: 'gemini' }> {
    const cleanText = sanitizeTextForSpeech(params.text);
    if (!cleanText) throw new Error('Texto vazio para narração.');

    const voiceName = GEMINI_VOICES.some((v) => v.id === params.voiceName)
      ? params.voiceName!
      : 'Charon';
    const styleKey = params.style && VOICE_STYLES[params.style] ? params.style : 'mystery';
    const styleInstruction = VOICE_STYLES[styleKey].prompt;

    const hash = crypto
      .createHash('sha256')
      .update(`gemini|${voiceName}|${styleKey}|${cleanText}`)
      .digest('hex')
      .slice(0, 20);

    const filename = `${hash}.wav`;
    const filePath = path.join(this.ttsDir, filename);

    if (fs.existsSync(filePath)) {
      const stat = fs.statSync(filePath);
      if (stat.size > 1024) {
        return { audioUrl: `/media/tts/${filename}`, cached: true, bytes: stat.size, engine: 'gemini' };
      }
    }

    const modelsToTry = [
      'gemini-3.8-flash-lite-tts',
      'gemini-2.5-flash-preview-tts',
      'gemini-3.8-flash-tts',
    ];

    let lastErr = 'Gemini TTS indisponível';
    for (const model of modelsToTry) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(params.apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  parts: [{ text: `${styleInstruction}\n\n"${cleanText}"` }],
                },
              ],
              generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName },
                  },
                },
              },
            }),
          }
        );

        if (!res.ok) {
          const errText = await res.text();
          lastErr = `${model} (${res.status}): ${errText.slice(0, 180)}`;
          continue;
        }

        const data = (await res.json()) as {
          candidates?: Array<{
            content?: {
              parts?: Array<{
                inlineData?: { mimeType?: string; data?: string };
              }>;
            };
          }>;
        };

        const inline = data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
        if (!inline?.data) {
          lastErr = `${model}: resposta sem áudio inlineData`;
          continue;
        }

        const rawBuf = Buffer.from(inline.data, 'base64');
        const mime = (inline.mimeType || '').toLowerCase();
        const rateMatch = mime.match(/rate=(\d+)/);
        const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;

        const wavBuf =
          mime.includes('wav') || rawBuf.subarray(0, 4).toString('ascii') === 'RIFF'
            ? rawBuf
            : pcmToWav(rawBuf, sampleRate, 1, 16);

        fs.writeFileSync(filePath, wavBuf);
        return {
          audioUrl: `/media/tts/${filename}`,
          cached: false,
          bytes: wavBuf.length,
          engine: 'gemini',
        };
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    throw new Error(lastErr);
  }

  public async synthesize(params: {
    text: string;
    voiceName?: string;
    rate?: string;
    style?: string;
  }): Promise<{ audioUrl: string; cached: boolean; bytes: number; engine: 'edge' }> {
    const cleanText = sanitizeTextForSpeech(params.text);
    if (!cleanText) {
      throw new Error('Texto vazio para narração.');
    }

    const voiceName = params.voiceName || 'en-US-AndrewMultilingualNeural';
    const isDramatic = params.style === 'mystery' || params.style === 'dark_whisper';
    const rate = params.rate && params.rate !== '+0%' ? params.rate : isDramatic ? '-6%' : '+0%';
    const pitch = isDramatic ? '-5Hz' : '+0Hz';

    const hash = crypto
      .createHash('sha256')
      .update(`edge|${voiceName}|${rate}|${pitch}|${cleanText}`)
      .digest('hex')
      .slice(0, 20);

    const filename = `${hash}.mp3`;
    const filePath = path.join(this.ttsDir, filename);

    if (fs.existsSync(filePath)) {
      const stat = fs.statSync(filePath);
      if (stat.size > 512) {
        return {
          audioUrl: `/media/tts/${filename}`,
          cached: true,
          bytes: stat.size,
          engine: 'edge',
        };
      }
    }

    const tts = new MsEdgeTTS();
    await tts.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);

    const { audioStream } = tts.toStream(cleanText, { rate, pitch });
    const chunks: Buffer[] = [];

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timeout ao gerar áudio Edge TTS'));
      }, 15000);

      audioStream.on('data', (chunk: Buffer) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      audioStream.on('end', () => {
        clearTimeout(timer);
        resolve();
      });
      audioStream.on('error', (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const buffer = Buffer.concat(chunks);
    if (buffer.length < 256) {
      throw new Error('Áudio retornado pelo Edge TTS está vazio.');
    }

    fs.writeFileSync(filePath, buffer);
    return {
      audioUrl: `/media/tts/${filename}`,
      cached: false,
      bytes: buffer.length,
      engine: 'edge',
    };
  }
}
