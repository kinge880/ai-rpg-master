import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { voiceNarration } from '@rpg/shared';
import { createAppServer } from '../server/src/index.js';
import { cleanNarrationText } from '../server/src/media/voiceGenerator.js';

describe('Narração por Voz (TTS)', () => {
  const shipped = voiceNarration.enabled;
  beforeAll(() => void (voiceNarration.enabled = true));
  afterAll(() => void (voiceNarration.enabled = shipped));

  it('remove marcações markdown e caracteres especiais do texto antes de narrar', () => {
    const raw = '## **Capítulo I**\nVocê vê *runas* brilhando `azul` na [porta](https://x.y) 🎲.';
    const clean = cleanNarrationText(raw);
    expect(clean).toBe('Capítulo I\nVocê vê runas brilhando azul na porta .');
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
