import { describe, expect, it } from 'vitest';
import { createAppServer } from '../server/src/index.js';
import { pcmToWav, sanitizeTextForSpeech } from '../server/src/media/voiceGenerator.js';

describe('Narração por Voz (TTS)', () => {
  it('remove marcações markdown e caracteres especiais do texto antes de narrar', () => {
    const raw = '## **Capítulo I**\nVocê vê *runas* brilhando `azul` na [porta](https://x.y) 🎲.';
    const clean = sanitizeTextForSpeech(raw);
    expect(clean).toBe('Capítulo I Você vê runas brilhando azul na porta .');
  });

  it('gera header RIFF/WAVE válido ao converter PCM para WAV', () => {
    const pcm = Buffer.alloc(100, 0x12);
    const wav = pcmToWav(pcm, 24000, 1, 16);
    expect(wav.length).toBe(144);
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(wav.readUInt32LE(24)).toBe(24000);
  });

  it('responde corretamente em /api/tts/speak nos modos browser e off e valida texto vazio', async () => {
    const app = await createAppServer({ dbPath: ':memory:', serveStatic: false });
    try {
      const emptyRes = await app.fastify.inject({
        method: 'POST',
        url: '/api/tts/speak',
        payload: { text: '   ' },
      });
      expect(emptyRes.statusCode).toBe(400);

      await app.fastify.inject({
        method: 'PUT',
        url: '/api/admin/config',
        payload: { voiceProvider: 'browser' },
      });
      const browserRes = await app.fastify.inject({
        method: 'POST',
        url: '/api/tts/speak',
        payload: { text: 'As tochas tremeluzem na masmorra.' },
      });
      expect(browserRes.statusCode).toBe(200);
      expect(browserRes.json()).toEqual({ ok: true, mode: 'browser' });

      await app.fastify.inject({
        method: 'PUT',
        url: '/api/admin/config',
        payload: { voiceProvider: 'off' },
      });
      const offRes = await app.fastify.inject({
        method: 'POST',
        url: '/api/tts/speak',
        payload: { text: 'As tochas tremeluzem na masmorra.' },
      });
      expect(offRes.statusCode).toBe(200);
      expect(offRes.json()).toEqual({ ok: false, mode: 'off' });
    } finally {
      await app.close();
    }
  });
});
