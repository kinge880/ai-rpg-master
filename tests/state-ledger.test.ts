import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { AIOrchestrator } from '../server/src/ai/orchestrator.js';
import { LEDGER_TOOL } from '../server/src/ai/stateLedger.js';
import { executeGMTool } from '../server/src/ai/tools.js';
import { RotatingNvidiaProvider } from '../server/src/ai/providers/nvidia.js';
import type { AIMessage } from '../server/src/ai/types.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';

type Step = { text?: string; tools?: Array<[string, Record<string, unknown>]> };

/** Mesa com Kael (20 PV, 15 PO) e Lyra; a IA devolve `story` e a conferência devolve `reports`, em ordem. */
function table(story: Step[], reports: unknown[][] = []) {
  const db = new GameDatabase(':memory:');
  const world = new WorldManager(db);
  const ai = new AIOrchestrator(db, world);
  const camp = db.createCampaign({ title: 'Mesa' });
  world.advancePhase(camp.id, 'active');
  for (const name of ['Kael', 'Lyra']) {
    const p = db.joinPlayer(camp.id, `J-${name}`);
    db.saveCharacter(
      createCharacterFromInput({ campaignId: camp.id, playerId: p.id, name, archetypeId: 'vanguard', race: 'Humano' })
    );
  }
  const prompts: AIMessage[][] = [];
  let s = 0;
  let r = 0;
  ai.registerCustomProvider('mock', {
    name: 'fake',
    async generate(req) {
      const base = { inputTokens: 1, outputTokens: 1 };
      if (req.toolChoice === LEDGER_TOOL.name) {
        const changes = reports[Math.min(r++, reports.length - 1)] ?? [];
        return { ...base, text: '', toolCalls: [{ id: `l${r}`, name: LEDGER_TOOL.name, arguments: { changes } }] };
      }
      if (/array JSON de 3 strings/.test(req.messages[0]?.content)) return { ...base, text: '[]', toolCalls: [] };
      prompts.push([...req.messages]);
      const step = story[Math.min(s++, story.length - 1)];
      return {
        ...base,
        text: step.text ?? '',
        toolCalls: (step.tools ?? []).map(([name, args], i) => ({ id: `t${s}-${i}`, name, arguments: args })),
      };
    },
  });
  const act = (content: string) =>
    db.addEvent({ campaignId: camp.id, type: 'player_action', visibility: 'public', actorName: 'Kael', content });
  const sheet = (name = 'Kael') => world.findCharacter(camp.id, name)!;
  const play = async (action = 'Avanço com cuidado.') => {
    act(action);
    return (await ai.runGMTurn(camp.id)).narrationEvent?.content ?? '';
  };
  const has = (item: string, name = 'Kael') =>
    sheet(name).inventory.filter((i) => i.name === item).reduce((n, i) => n + i.quantity, 0);
  return { db, world, ai, camp, sheet, play, has, prompts };
}

const tool = (t: ReturnType<typeof table>, name: string, args: Record<string, unknown>) =>
  executeGMTool(t.db, t.world, t.camp.id, name, args);

describe('Conferência entre narração e ficha', () => {
  it('dano narrado sem ferramenta reduz o PV', async () => {
    const text = 'O goblin crava a adaga no ombro de Kael. O que você faz?';
    const t = table([{ text }], [[{ kind: 'damage', character: 'Kael', severity: 'moderate', evidence: 'crava a adaga no ombro de Kael' }]]);
    expect(await t.play()).toBe(text);
    expect(t.sheet().hpCurrent).toBeLessThan(20);
    expect(t.sheet().hpCurrent).toBeGreaterThanOrEqual(8);
  });

  it('dano com número narrado usa o número', async () => {
    const t = table([{ text: 'Kael perdeu 5 PV com o golpe.' }], [[{ kind: 'damage', character: 'Kael', amount: '5', evidence: 'perdeu 5 PV' }]]);
    await t.play();
    expect(t.sheet().hpCurrent).toBe(15);
  });

  it('compra narrada desconta o dinheiro e entrega o item', async () => {
    const t = table(
      [{ text: 'Você entrega 10 moedas ao ferreiro e recebe um Sabre reluzente.' }],
      [[{ kind: 'purchase', character: 'Kael', item: 'Sabre', amount: 10, evidence: 'entrega 10 moedas ao ferreiro' }]]
    );
    await t.play('Compro o sabre por 10 moedas');
    expect(t.sheet().gold).toBe(5);
    expect(t.sheet().inventory.find((i) => i.name === 'Sabre')).toMatchObject({ type: 'weapon', damageDice: '1d8' });
  });

  it('compra sem saldo não muda a ficha e a narração é refeita', async () => {
    const t = table(
      [{ text: 'Kael paga 100 moedas e leva o Martelo.' }, { text: 'O ferreiro balança a cabeça: falta dinheiro.' }],
      [[{ kind: 'purchase', character: 'Kael', item: 'Martelo', amount: 100, evidence: 'paga 100 moedas' }], []]
    );
    expect(await t.play()).toBe('O ferreiro balança a cabeça: falta dinheiro.');
    expect(t.sheet().gold).toBe(15);
    expect(t.has('Martelo')).toBe(0);
  });

  it('se a IA insiste na compra recusada, publica só o resultado oficial', async () => {
    const t = table(
      [{ text: 'Kael paga 100 moedas e leva o Martelo.' }],
      [[{ kind: 'purchase', character: 'Kael', item: 'Martelo', amount: 100, evidence: 'paga 100 moedas' }]]
    );
    expect(await t.play()).not.toContain('Martelo');
    expect(t.sheet().gold).toBe(15);
  });

  it('morte narrada fere de verdade, mas só vale se o PV confirmar', async () => {
    const t = table(
      [{ text: 'A lâmina atravessa o peito. Kael morre nos braços de Lyra.' }, { text: 'Kael cai de joelhos, gravemente ferido.' }],
      [[{ kind: 'death', character: 'Kael', evidence: 'Kael morre nos braços de Lyra' }], []]
    );
    expect(await t.play()).toBe('Kael cai de joelhos, gravemente ferido.');
    expect(t.sheet().hpCurrent).toBeLessThan(20);
    expect(t.sheet().conditions).not.toContain('Morto');
    expect(t.prompts.at(-1)!.at(-1)!.content).toContain('NÃO morreu');
  });

  it('morte narrada com PV no fim mata e fica registrada', async () => {
    const t = table([{ text: 'Kael morre.' }], [[{ kind: 'death', character: 'Kael', evidence: 'Kael morre' }]]);
    const k = t.sheet();
    t.db.saveCharacter({ ...k, hpCurrent: k.deathThreshold + 1, conditions: ['Inconsciente'] });
    expect(await t.play()).toBe('Kael morre.');
    expect(t.sheet().conditions).toContain('Morto');
    expect(t.db.listEvents(t.camp.id).some((e) => e.content.includes('Kael MORREU'))).toBe(true);
  });

  it('não cobra duas vezes o que a ferramenta já registrou', async () => {
    const t = table(
      [
        { tools: [['update_character', { characterName: 'Kael', hpDelta: -4 }], ['trade', { characterName: 'Kael', action: 'buy', itemName: 'Poção de Cura', gold: 5 }]] },
        { text: 'O golpe fere Kael, que paga 5 moedas pela poção.' },
      ],
      [[
        { kind: 'damage', character: 'Kael', severity: 'severe', evidence: 'O golpe fere Kael' },
        { kind: 'gold_spend', character: 'Kael', amount: 5, evidence: 'paga 5 moedas pela poção' },
        { kind: 'item_gain', character: 'Kael', item: 'Poção', evidence: 'paga 5 moedas pela poção' },
      ]]
    );
    await t.play();
    expect(t.sheet().hpCurrent).toBe(16);
    expect(t.sheet().gold).toBe(10);
    expect(t.has('Poção')).toBe(0);
    expect(t.has('Poção de Cura')).toBe(1);
  });

  it('ignora mudança que não está no texto narrado', async () => {
    const t = table([{ text: 'A sala está em silêncio.' }], [[{ kind: 'damage', character: 'Kael', amount: 9, evidence: 'o teto desaba sobre Kael' }]]);
    await t.play();
    expect(t.sheet().hpCurrent).toBe(20);
  });

  it('publica a narração e avisa quando a conferência não responde', async () => {
    const t = table([{ text: 'A sala está em silêncio.' }], [null as never]);
    t.ai.registerCustomProvider('mock', {
      name: 'mudo',
      generate: async () => ({ text: 'A sala está em silêncio.', toolCalls: [], inputTokens: 1, outputTokens: 1 }),
    });
    expect(await t.play()).toBe('A sala está em silêncio.');
    expect(t.ai.getLastConsistencyReport(t.camp.id)?.ledger?.status).toBe('unavailable');
  });

  it('ataque que errou não fere, mesmo que a narração diga o contrário', async () => {
    const t = table(
      [{ tools: [['resolve_attack', { attackerName: 'Orc', targetName: 'Kael' }]] }, { text: 'O machado rasga o braço de Kael.' }, { text: 'O machado passa raspando por Kael.' }],
      [[{ kind: 'damage', character: 'Kael', severity: 'moderate', evidence: 'rasga o braço de Kael' }], []]
    );
    const k = t.sheet();
    t.world.startCombat({ campaignId: t.camp.id, mapTitle: 'Pátio', enemies: [{ name: 'Orc', hp: 20, defense: 12 }] });
    const spy = vi.spyOn(t.world, 'resolveCombatAttack').mockReturnValue({ ok: true, hit: false, summary: 'Orc atacou Kael: ERROU.' });
    expect(await t.play()).toBe('O machado passa raspando por Kael.');
    spy.mockRestore();
    expect(t.sheet().hpCurrent).toBe(k.hpCurrent);
  });
});

describe('Ferramentas da ficha', () => {
  it('aceita número enviado como texto', async () => {
    const t = table([{}]);
    const res = await tool(t, 'update_character', { characterName: 'Kael', hpDelta: '-5', goldDelta: '−10' });
    expect(res.failed).toBeFalsy();
    expect(t.sheet()).toMatchObject({ hpCurrent: 15, gold: 5 });
  });

  it.each([
    ['campo desconhecido', 'update_character', { characterName: 'Kael', damage: 5 }],
    ['valor que não é número', 'update_character', { characterName: 'Kael', hpDelta: 'muito' }],
    ['nada a mudar', 'update_character', { characterName: 'Kael' }],
    ['alvo inexistente', 'resolve_hazard', { characterName: 'Kaelen Martelo', hazardType: 'trap', reason: 'Lâmina' }],
  ])('recusa com erro: %s', async (_label, name, args) => {
    const t = table([{}]);
    expect((await tool(t, name, args)).failed).toBe(true);
    expect(t.sheet().hpCurrent).toBe(20);
    expect(t.db.listEvents(t.camp.id)).toHaveLength(0);
  });

  it('item não entra de graça depois de um pagamento recusado', async () => {
    const t = table([
      { tools: [['update_character', { characterName: 'Kael', goldDelta: -999 }], ['update_character', { characterName: 'Kael', addItem: { name: 'Martelo' } }]] },
      { text: 'O ferreiro recusa.' },
    ]);
    await t.play();
    expect(t.has('Martelo')).toBe(0);
  });

  it('compra, venda e entrega são tudo ou nada', async () => {
    const t = table([{}]);
    expect((await tool(t, 'trade', { characterName: 'Kael', action: 'buy', itemName: 'Machado', gold: 70 })).failed).toBe(true);
    expect((await tool(t, 'trade', { characterName: 'Kael', action: 'give', itemName: 'Espada Longa', gold: 99, recipientName: 'Lyra' })).failed).toBe(true);
    expect([t.sheet().gold, t.has('Machado'), t.has('Espada Longa')]).toEqual([15, 0, 1]);

    await tool(t, 'trade', { characterName: 'Kael', action: 'give', itemName: 'Espada Longa', gold: 5, recipientName: 'Lyra' });
    expect([t.sheet().gold, t.sheet('Lyra').gold, t.has('Espada Longa'), t.has('Espada Longa', 'Lyra')]).toEqual([10, 20, 0, 2]);

    await tool(t, 'trade', { characterName: 'Lyra', action: 'sell', itemName: 'Espada Longa', gold: 15 });
    expect([t.sheet('Lyra').gold, t.has('Espada Longa', 'Lyra')]).toEqual([35, 1]);
  });

  it('trocar de arma muda o dano usado no ataque', async () => {
    const t = table([{}]);
    await tool(t, 'update_character', { characterName: 'Kael', addItem: { name: 'Machado' } });
    const equipped = () => t.sheet().inventory.filter((i) => i.type === 'weapon' && i.equipped).map((i) => i.name);
    expect(equipped()).toEqual(['Espada Longa']);
    await tool(t, 'update_character', { characterName: 'Kael', equipItemName: 'machado' });
    expect(equipped()).toEqual(['Machado']);
  });

  it('condição "morto" leva o PV ao limite e cura comum não ressuscita', async () => {
    const t = table([{}]);
    await tool(t, 'update_character', { characterName: 'Kael', addCondition: 'morto' });
    expect(t.sheet().hpCurrent).toBe(t.sheet().deathThreshold);
    expect(t.sheet().conditions).toContain('Morto');
    expect((await tool(t, 'update_character', { characterName: 'Kael', hpDelta: 10 })).failed).toBe(true);
  });
});

describe('Sangramento e turnos', () => {
  it('sangra a cada rodada até morrer, e quem caiu perde a vez', () => {
    const t = table([{}]);
    t.world.startCombat({ campaignId: t.camp.id, mapTitle: 'Pátio', enemies: [{ name: 'Orc', hp: 20, defense: 12 }] });
    t.world.updateCharacterState({ campaignId: t.camp.id, characterName: 'Kael', hpDelta: -20 });
    const threshold = t.sheet().deathThreshold;
    const turns: string[] = [];
    for (let i = 0; i < 2 * (Math.abs(threshold) + 2); i++) {
      const c = t.world.nextCombatTurn(t.camp.id)!;
      turns.push(c.initiativeOrder[c.currentTurnIndex].name);
    }
    expect(turns).not.toContain('Kael');
    expect(t.sheet()).toMatchObject({ hpCurrent: threshold });
    expect(t.sheet().conditions).toContain('Morto');
  });
});

describe('Provedor NVIDIA com ferramenta obrigatória', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('recua para auto sem punir a chave quando o modelo não aceita', async () => {
    const db = new GameDatabase(':memory:');
    db.addKeyToPool('nvidia', 'chave-teste', 'nvapi-teste');
    const choices: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      const { tool_choice } = JSON.parse(init.body);
      choices.push(tool_choice);
      return tool_choice === 'auto'
        ? new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }))
        : new Response('tool_choice not supported', { status: 400 });
    });
    const res = await new RotatingNvidiaProvider(db).generate({ model: 'm', messages: [], tools: [LEDGER_TOOL], toolChoice: LEDGER_TOOL.name });
    expect(res.text).toBe('ok');
    expect(choices).toEqual([{ type: 'function', function: { name: LEDGER_TOOL.name } }, 'auto']);
    expect(db.listKeyPool('nvidia')[0].cooldownUntil).toBeFalsy();
  });
});
