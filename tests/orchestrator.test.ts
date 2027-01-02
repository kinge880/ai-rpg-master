import { describe, expect, it, vi } from 'vitest';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { AIOrchestrator, extractSuggestedActionsFromText } from '../server/src/ai/orchestrator.js';
import { RotatingNvidiaProvider } from '../server/src/ai/providers/nvidia.js';
import type { AIMessage, AIProvider } from '../server/src/ai/types.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';

describe('Orquestrador de IA e Continuidade Cross-Provider', () => {
  it('executa tool calls do MockGMProvider e registra uso de tokens', async () => {
    const db = new GameDatabase(':memory:');
    const world = new WorldManager(db);
    const ai = new AIOrchestrator(db, world);

    const campaign = db.createCampaign({ title: 'Teste IA', theme: 'Mistério' });
    world.advancePhase(campaign.id, 'active');

    const p1 = db.joinPlayer(campaign.id, 'Bruno');
    const char = createCharacterFromInput({
      campaignId: campaign.id,
      playerId: p1.id,
      name: 'Aventureiro',
      archetypeId: 'vanguard',
      race: 'Humano',
    });
    db.saveCharacter(char);

    db.addEvent({
      campaignId: campaign.id,
      type: 'player_action',
      visibility: 'public',
      actorName: 'Aventureiro',
      content: 'Entro na vila e observo a praça.',
    });

    const res = await ai.runGMTurn(campaign.id);
    expect(res.error).toBeUndefined();
    expect(res.toolsExecuted).toContain('update_narrative_plan');
    expect(res.toolsExecuted).toContain('upsert_npc');
    expect(res.toolsExecuted).toContain('update_world_map');
    expect(res.narrationEvent?.content.length).toBeGreaterThan(10);

    const xray = world.getAdminXRay(campaign.id)!;
    expect(xray.narrativePlan.hiddenThreats.length).toBeGreaterThan(0);
    expect(xray.npcs.some((n) => n.name.includes('Aldric'))).toBe(true);
    const { AccessContextFactory } = await import('../server/src/auth/accessContext.js');
    const sysCtx = AccessContextFactory.createSystem({ campaignId: campaign.id, serviceId: 'orchestrator-test' });
    expect(db.listAIUsageLogs(sysCtx, 10).length).toBeGreaterThan(0);

    db.close();
  });

  it('preserva 100% da memória estruturada ao trocar de provedor no meio da campanha', async () => {
    const db = new GameDatabase(':memory:');
    const world = new WorldManager(db);
    const ai = new AIOrchestrator(db, world);

    let capturedMessagesProviderB: AIMessage[] = [];

    const providerA: AIProvider = {
      name: 'provider-a',
      async generate({ messages }) {
        const last = messages[messages.length - 1];
        if (last.role === 'tool') {
          return { text: 'Cena 1 narrada pelo Provedor A.', toolCalls: [], inputTokens: 100, outputTokens: 20 };
        }
        return {
          text: '',
          toolCalls: [
            {
              id: 'tc-1',
              name: 'update_narrative_plan',
              arguments: {
                worldBible: 'Pacto das Cinzas',
                sceneLocation: 'Taverna da Lua',
                hiddenThreats: ['Assassino no sótão'],
              },
            },
            {
              id: 'tc-2',
              name: 'upsert_npc',
              arguments: {
                name: 'Mestre Corvo',
                role: 'Informante',
                publicSummary: 'Homem encapuzado',
                knows: ['A chave está no relógio'],
                wants: ['20 moedas de ouro'],
                hiddenAgenda: 'Trabalha para a Guilda Negra',
              },
            },
          ],
          inputTokens: 120,
          outputTokens: 40,
        };
      },
    };

    const providerB: AIProvider = {
      name: 'provider-b',
      async generate({ messages }) {
        if (capturedMessagesProviderB.length === 0) {
          capturedMessagesProviderB = messages;
        }
        return {
          text: 'O Provedor B continua perfeitamente a partir do Mestre Corvo.',
          toolCalls: [],
          inputTokens: 150,
          outputTokens: 25,
        };
      },
    };

    ai.registerCustomProvider('openai', providerA);
    ai.registerCustomProvider('gemini', providerB);

    const campaign = db.createCampaign({ title: 'Continuidade' });
    world.advancePhase(campaign.id, 'active');

    // Turn 1 with Provider A (openai)
    db.updateAIConfig({ defaultProvider: 'openai' });
    const turn1 = await ai.runGMTurn(campaign.id);
    expect(turn1.narrationEvent?.content).toContain('Provedor A');

    // Switch provider mid-campaign to Provider B (gemini)
    db.updateAIConfig({ defaultProvider: 'gemini' });
    const turn2 = await ai.runGMTurn(campaign.id, 'O grupo pergunta sobre a chave.');
    expect(turn2.narrationEvent?.content).toContain('Provedor B');

    // Verify Provider B received all structured memory created by Provider A
    const sysPrompt = capturedMessagesProviderB.find((m) => m.role === 'system')?.content || '';
    expect(sysPrompt).toContain('Pacto das Cinzas');
    expect(sysPrompt).toContain('Assassino no sótão');
    expect(sysPrompt).toContain('Mestre Corvo');
    expect(sysPrompt).toContain('A chave está no relógio');
    expect(sysPrompt).toContain('Trabalha para a Guilda Negra');

    db.close();
  });

  it('com todas as chaves de castigo, a nova tentativa pede só às duas que esperam há mais tempo', async () => {
    const db = new GameDatabase(':memory:');
    for (let i = 1; i <= 5; i++) db.addKeyToPool('nvidia', `Chave ${i}`, `chave-${i}`);
    const nim = new RotatingNvidiaProvider(db);
    const originalFetch = globalThis.fetch;
    const fetched = vi.fn(async () => new Response('rate limited', { status: 429 }));
    globalThis.fetch = fetched as unknown as typeof fetch;
    try {
      const ask = () => nim.generate({ model: 'nvidia/x', messages: [{ role: 'user', content: 'Olá' }] });
      await expect(ask()).rejects.toThrow('(429)');
      expect(fetched).toHaveBeenCalledTimes(5);
      await expect(ask()).rejects.toThrow('(429)');
      expect(fetched).toHaveBeenCalledTimes(7);
    } finally {
      globalThis.fetch = originalFetch;
      db.close();
    }
  });

  it('rotaciona até 6 chaves NVIDIA NIM com cooldown em 429 e desativação em 401', async () => {
    const db = new GameDatabase(':memory:');
    db.addKeyToPool('nvidia', 'Chave 1', 'nvapi-key-1');
    db.addKeyToPool('nvidia', 'Chave 2', 'nvapi-key-2');
    db.addKeyToPool('nvidia', 'Chave 3', 'nvapi-key-3');

    const nim = new RotatingNvidiaProvider(db);
    const usedAuths: string[] = [];

    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (_url, init) => {
      const auth = (init?.headers as Record<string, string>)?.Authorization || '';
      usedAuths.push(auth);
      // Key 1 returns 429 Rate Limit -> should cooldown and failover to Key 2
      if (auth.includes('nvapi-key-1')) {
        return new Response('rate limited', { status: 429 });
      }
      // Key 2 returns 401 Unauthorized -> should deactivate and failover to Key 3
      if (auth.includes('nvapi-key-2')) {
        return new Response('invalid key', { status: 401 });
      }
      // Key 3 succeeds
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Narrado via NVIDIA NIM Chave 3!' } }],
          usage: { prompt_tokens: 50, completion_tokens: 15 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    try {
      const res = await nim.generate({
        model: 'nvidia/nemotron-3-super-120b-a12b',
        messages: [{ role: 'user', content: 'Olá Mestre' }],
      });

      expect(res.text).toBe('Narrado via NVIDIA NIM Chave 3!');
      expect(usedAuths).toEqual([
        'Bearer nvapi-key-1',
        'Bearer nvapi-key-2',
        'Bearer nvapi-key-3',
      ]);

      const pool = db.listPublicKeyPool('nvidia');
      expect(pool.find((k) => k.label === 'Chave 1')?.cooldownUntil).toBeTruthy();
      expect(pool.find((k) => k.label === 'Chave 2')?.active).toBe(false);
      expect(pool.find((k) => k.label === 'Chave 3')?.totalRequests).toBe(1);
    } finally {
      globalThis.fetch = originalFetch;
      db.close();
    }
  });

  it('extrai até 3 sugestões numeradas do final da narração quando update_scene não foi chamado', () => {
    const narration = `A porta se abre com um rangido metálico.\n\nO que você faz?\n1. Examinar os símbolos na parede\n2. Chamar pelo guarda desaparecido\n3. Descer a escada em silêncio`;
    const extracted = extractSuggestedActionsFromText(narration);
    expect(extracted).toEqual([
      'Examinar os símbolos na parede',
      'Chamar pelo guarda desaparecido',
      'Descer a escada em silêncio',
    ]);
  });
});
