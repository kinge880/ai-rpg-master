import { describe, expect, it } from 'vitest';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { AIOrchestrator } from '../server/src/ai/orchestrator.js';
import { compileGMContext } from '../server/src/memory/contextCompiler.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import type { AIMessage } from '../server/src/ai/types.js';

type Reply = { text?: string; tools?: Array<[string, Record<string, unknown>]> };
const NAMES = ['Kael', 'Lyra', 'Bram', 'Nix'];

function table(reply: (messages: AIMessage[], call: number) => Reply) {
  const db = new GameDatabase(':memory:');
  const world = new WorldManager(db);
  const ai = new AIOrchestrator(db, world);
  const camp = db.createCampaign({ title: 'Mesa' });
  world.advancePhase(camp.id, 'active');
  const ids = Object.fromEntries(
    NAMES.map((name) => {
      const p = db.joinPlayer(camp.id, `J-${name}`);
      db.saveCharacter(
        createCharacterFromInput({
          campaignId: camp.id, playerId: p.id, name, archetypeId: 'vanguard', race: 'Anão',
          backstory: `Procura a irmã de ${name}.`, personality: 'Teimoso.', appearance: 'Barba ruiva.',
        })
      );
      return [name, p.id];
    })
  );
  const prompts: AIMessage[][] = [];
  ai.registerCustomProvider('mock', {
    name: 'fake',
    async generate(req) {
      const usage = { inputTokens: 1, outputTokens: 1 };
      if (req.toolChoice && req.toolChoice !== 'direct_scene') return { ...usage, text: '', toolCalls: [{ id: 'l', name: req.toolChoice, arguments: { changes: [] } }] };
      if (/array JSON de 3 strings|RESUMIDOR/.test(req.messages[0]?.content)) return { ...usage, text: '[]', toolCalls: [] };
      prompts.push([...req.messages]);
      const r = reply(req.messages, prompts.length);
      return { ...usage, text: r.text ?? '', toolCalls: (r.tools ?? []).map(([name, args], i) => ({ id: `t${i}`, name, arguments: args })) };
    },
  });
  const act = (name: string, content: string, secret = false) =>
    db.addEvent({
      campaignId: camp.id, type: 'player_action', actorName: name, content,
      visibility: secret ? 'private' : 'public', targetPlayerId: secret ? ids[name] : undefined,
    });
  const seenBy = (name: string) =>
    world.getPublicStateForPlayer(camp.id, ids[name])!.events.map((e) => e.content).join('\n');
  const danger = () => db.getCampaignSecrets(camp.id).narrativePlan.approachingDanger!;
  return { db, world, ai, camp, ids, act, prompts, seenBy, danger };
}

const isSecret = (m: AIMessage[]) => m.some((x) => x.content.includes('SOMENTE a ação secreta'));
const everyone = 'Kael, Lyra, Bram e Nix avançam, e a porta range.';

describe('Contexto do Mestre', () => {
  it('inclui quem são os personagens, o perigo e as consequências pendentes', () => {
    const t = table(() => ({ text: everyone }));
    t.world.updateNarrativePlan(t.camp.id, {
      approachingDanger: { title: 'A Maré Negra', description: 'O porto afunda.', progress: 1, maxProgress: 4, preventionClues: ['Sino rachado'] },
      pendingConsequences: ['O guarda humilhado quer vingança'],
    });
    const system = compileGMContext(t.db, t.camp.id, undefined, { audience: { mode: 'public' } }).messages[0].content;
    for (const s of ['Procura a irmã de Kael', 'Teimoso', 'Barba ruiva', 'FOR +3', 'A Maré Negra (1/4)', 'Sino rachado', 'quer vingança']) {
      expect(system).toContain(s);
    }
  });

  it('registros de ficha não empurram a história recente para fora', () => {
    const t = table(() => ({ text: everyone }));
    for (let i = 0; i < 14; i++) {
      t.db.addEvent({ campaignId: t.camp.id, type: 'narration', visibility: 'public', actorName: 'Mestre', content: `CENA-${i}. ${'x'.repeat(900)}` });
      t.db.addEvent({ campaignId: t.camp.id, type: 'state_change', visibility: 'public', content: `HP ${i}` });
    }
    const { messages } = compileGMContext(t.db, t.camp.id, undefined, { audience: { mode: 'public' } });
    expect(messages.filter((m) => m.role === 'assistant')).toHaveLength(14);
  });
});

describe('Limites e modo de jogo', () => {
  it('limites de conteúdo e premissa chegam ao Mestre', () => {
    const t = table(() => ({}));
    t.db.updateCampaignMeta(t.camp.id, { contentLimits: 'Sem aranhas', publicBriefing: 'O farol apagou.' });
    const system = compileGMContext(t.db, t.camp.id, undefined, { audience: { mode: 'public' } }).messages[0].content;
    expect(system).toContain('Sem aranhas');
    expect(system).toContain('O farol apagou.');
  });

  it('modo história não oferece nem executa dados e combate, mas registra a ficha', async () => {
    const t = table((_m, call) =>
      call === 1
        ? { tools: [['request_roll', { targetCharacterName: 'Kael', reason: 'Atacar', dc: 13 }], ['start_combat', { mapTitle: 'x', enemies: [] }], ['update_character', { characterName: 'Kael', hpDelta: -3 }]] }
        : { text: 'Kael vence a luta, ferido.' }
    );
    expect(t.db.getCampaignById(t.camp.id)!.playMode).toBe('rpg');
    t.db.updateCampaignMeta(t.camp.id, { playMode: 'story' });
    t.act('Kael', 'Ataco o guarda');
    expect((await t.ai.runGMTurn(t.camp.id)).narrationEvent?.content).toBe('Kael vence a luta, ferido.');
    expect(t.db.listPendingDiceRequests(t.camp.id)).toHaveLength(0);
    expect(t.db.getCombat(t.camp.id)).toBeUndefined();
    expect(t.world.findCharacter(t.camp.id, 'Kael')!.hpCurrent).toBe(17);
    const sent = t.prompts[0].map((m) => m.content).join('\n');
    expect(sent).toContain('MODO HISTÓRIA');
    expect(sent).not.toContain('COMBATE HOSTIL DETECTADO');
    expect(t.db.deleteCampaign(t.camp.id)).toBe(true);
  });
});

describe('Rodada em grupo', () => {
  it('pede resposta a todas as ações e refaz o texto que ignora alguém', async () => {
    const t = table((_m, call) => ({ text: call === 1 ? 'Kael e Lyra avançam.' : everyone }));
    NAMES.forEach((n) => t.act(n, `${n} examina a porta`));
    const res = await t.ai.runGMTurn(t.camp.id);
    expect(res.narrationEvent?.content).toBe(everyone);
    const first = t.prompts[0].map((m) => m.content).join('\n');
    for (const n of NAMES) expect(first).toContain(`- ${n}: ${n} examina a porta`);
    expect(t.prompts[1].at(-1)!.content).toContain('Bram, Nix');
  });

  it.each([['antes', true], ['depois', false]])('ação secreta %s das públicas: cada um recebe só o que é seu', async (_l, first) => {
    const t = table((m) =>
      isSecret(m)
        ? m.at(-1)!.role === 'tool'
          ? { text: 'Você guarda a Chave Lunar sem ser vista.' }
          : { tools: [['update_character', { characterName: 'Lyra', addItem: { name: 'Chave Lunar' } }], ['log_journal', { entry: 'Lyra roubou a chave' }]] }
        : { text: 'Kael empurra a porta e vê o salão vazio.' }
    );
    if (first) t.act('Lyra', 'Roubo a Chave Lunar em segredo', true);
    t.act('Kael', 'Abro a porta');
    if (!first) t.act('Lyra', 'Roubo a Chave Lunar em segredo', true);

    const res = await t.ai.runGMTurn(t.camp.id);
    expect(res.narrationEvent).toMatchObject({ type: 'narration', visibility: 'public' });
    expect(t.seenBy('Lyra')).toContain('Você guarda a Chave Lunar');
    expect(t.seenBy('Kael')).toContain('salão vazio');
    expect(t.seenBy('Kael')).not.toMatch(/Chave Lunar|roubou/);
    expect(t.world.findCharacter(t.camp.id, 'Lyra')!.inventory.some((i) => i.name === 'Chave Lunar')).toBe(true);
    const publicPrompt = t.prompts.find((m) => !isSecret(m))!.slice(1).map((m) => m.content).join('\n');
    expect(publicPrompt).not.toContain('Chave Lunar');

    // A ação já resolvida não volta na rodada seguinte
    const before = t.prompts.length;
    t.act('Kael', 'Entro no salão');
    await t.ai.runGMTurn(t.camp.id);
    expect(t.prompts.slice(before).some(isSecret)).toBe(false);
  });

  it('teste pedido em ação secreta fica entre o Mestre e o jogador', async () => {
    const t = table((m) =>
      m.at(-1)!.role === 'tool' ? { text: 'Prenda a respiração.' } : { tools: [['request_roll', { targetCharacterName: 'Lyra', reason: 'Furtar a chave', dc: 13 }]] }
    );
    t.act('Lyra', 'Roubo a chave em segredo', true);
    await t.ai.runGMTurn(t.camp.id);
    const req = t.db.listPendingDiceRequests(t.camp.id)[0];
    expect(req.isPrivate).toBe(true);
    t.world.executePlayerRoll({ campaignId: t.camp.id, playerId: t.ids.Lyra, requestId: req.id });
    expect(t.seenBy('Lyra')).toContain('Furtar a chave');
    expect(t.seenBy('Kael')).not.toContain('Furtar a chave');

    const next = await t.ai.runGMTurn(t.camp.id, 'Lyra passou no teste.', t.ids.Lyra);
    expect(next.narrationEvent).toMatchObject({ type: 'whisper', targetPlayerId: t.ids.Lyra });
  });
});

describe('Narração e ritmo', () => {
  it('não perde o texto escrito junto com as ferramentas', async () => {
    const t = table((_m, call) => (call === 1 ? { text: 'O teto desaba.', tools: [['update_character', { characterName: 'Kael', hpDelta: -3 }]] } : { text: '' }));
    t.act('Kael', 'Entro');
    expect((await t.ai.runGMTurn(t.camp.id)).narrationEvent?.content).toBe('O teto desaba.');
  });

  it('o perigo avança com as rodadas, acontece e só acontece uma vez', async () => {
    const t = table(() => ({ text: 'Kael segue em frente.' }));
    t.world.updateNarrativePlan(t.camp.id, {
      approachingDanger: { title: 'A Maré Negra', description: 'O porto afunda.', progress: 0, maxProgress: 2, preventionClues: [] },
    });
    const progress: number[] = [];
    for (let i = 0; i < 6; i++) {
      t.act('Kael', `Sigo ${i}`);
      await t.ai.runGMTurn(t.camp.id);
      progress.push(t.danger().progress);
    }
    expect(progress).toEqual([0, 1, 1, 2, 2, 2]);
    const arrivals = t.prompts.filter((m) => !m[0].content.startsWith('Você é o NARRADOR') && !m.at(-1)!.content.startsWith('[ROTEIRO]')).map((m) => m.some((x) => x.content.includes('[O PERIGO CHEGOU]')));
    expect(arrivals).toEqual([false, false, false, false, true, false]);
    expect(t.danger().triggered).toBe(true);
  });

  it('o Mestre não zera o relógio do mesmo perigo, mas pode criar outro', () => {
    const t = table(() => ({}));
    const plan = (title: string, progress: number) =>
      t.world.updateNarrativePlan(t.camp.id, { approachingDanger: { title, description: '', progress, maxProgress: 4, preventionClues: [] } });
    plan('Maré', 3);
    plan('maré', 0);
    expect(t.danger().progress).toBe(2);
    plan('Incêndio', 0);
    expect(t.danger()).toMatchObject({ title: 'Incêndio', progress: 0, triggered: false });
  });
});
