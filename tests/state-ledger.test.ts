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
      if (req.toolChoice === 'read_memories' || req.toolChoice === 'judge_actions' || req.toolChoice === 'update_backstage') return { ...base, text: '', toolCalls: [] };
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

  it('o golpe que o jogador rolou e a poção que bebeu não valem de novo quando o Mestre os narra', async () => {
    const t = table(
      [{ text: 'Kael fere o Troll no flanco e bebe a poção, respirando melhor.' }],
      [[
        { kind: 'damage', character: 'Troll', severity: 'severe', evidence: 'fere o Troll no flanco' },
        { kind: 'item_loss', character: 'Kael', item: 'poção', evidence: 'bebe a poção' },
        { kind: 'heal', character: 'Kael', evidence: 'respirando melhor' },
      ]]
    );
    t.db.saveCharacter({ ...t.sheet(), hpCurrent: 5, inventory: [...t.sheet().inventory, { id: 'p', name: 'Poção de Cura', type: 'consumable', quantity: 2, description: '' }] });
    const had = t.has('Poção de Cura');
    t.world.startCombat({ campaignId: t.camp.id, mapTitle: 'Ponte', enemies: [{ name: 'Troll', hp: 90, defense: 1 }] });
    let hit;
    for (let i = 0; i < 20 && !hit?.hit; i++) hit = t.world.resolveCombatAttack({ campaignId: t.camp.id, attackerName: 'Kael', targetName: 'Troll' });
    if (!hit?.hit) {
      const map = t.db.getTacticalMap(t.camp.id)!;
      const troll = map.tokens.find((x) => x.name === 'Troll')!;
      t.db.saveTacticalMap(t.camp.id, { ...map, tokens: map.tokens.map((x) => (x.name === 'Kael' ? { ...x, x: troll.x - 1, y: troll.y } : x)) });
      for (let i = 0; i < 40 && !hit?.hit; i++) hit = t.world.resolveCombatAttack({ campaignId: t.camp.id, attackerName: 'Kael', targetName: 'Troll' });
    }
    expect(t.world.useItem({ campaignId: t.camp.id, characterName: 'Kael', itemName: 'Poção de Cura' }).ok).toBe(true);
    const troll = () => t.db.getTacticalMap(t.camp.id)!.tokens.find((x) => x.name === 'Troll')!.hpCurrent;
    const [hpBefore, kael] = [troll(), t.sheet().hpCurrent];
    await t.play('Ataquei e bebi a poção');
    expect(troll()).toBe(hpBefore);
    expect(t.has('Poção de Cura')).toBe(had - 1);
    expect(t.sheet().hpCurrent).toBe(kael);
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
    const told = await t.play();
    expect(told).toMatch(/^Kael não (?:comprou|tem dinheiro)/);
    expect(told).not.toContain('leva o Martelo');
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

  it('formato obrigatório vai no pedido, e some se o modelo o recusar', async () => {
    const db = new GameDatabase(':memory:');
    db.addKeyToPool('nvidia', 'chave-teste', 'nvapi-teste');
    const bodies: Array<Record<string, any>> = [];
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      return bodies.at(-1)!.response_format ? new Response('unsupported', { status: 400 }) : new Response(JSON.stringify({ choices: [{ message: { content: '{"nota":3}' } }] }));
    });
    const res = await new RotatingNvidiaProvider(db).generate({ model: 'juiz', messages: [], schema: { type: 'object' }, maxTokens: 500 });
    expect(res.text).toBe('{"nota":3}');
    expect(bodies[0]).toMatchObject({ max_tokens: 500, response_format: { type: 'json_schema', json_schema: { schema: { type: 'object' } } }, chat_template_kwargs: { enable_thinking: false } });
    expect(bodies[1].chat_template_kwargs).toBeUndefined();
  });
});

describe('Dados malformados do Mestre', () => {
  it('teste com dado, dificuldade e atributo escritos de outro jeito continua rolável', async () => {
    const t = table([{ text: 'x' }]);
    await tool(t, 'request_roll', { targetCharacterName: 'Kael', reason: 'Pular', die: '1D20', dc: 'difícil', attribute: 'Destreza' });
    const [req] = t.db.listPendingDiceRequests(t.camp.id);
    expect(req).toMatchObject({ die: 'd20', dc: 13, attribute: 'DES' });
    expect(t.world.executePlayerRoll({ campaignId: t.camp.id, playerId: req.targetPlayerId, requestId: req.id }).result.total).toBeGreaterThan(-5);
  });

  it('inimigo com números em texto luta com os números certos', async () => {
    const t = table([{ text: 'x' }]);
    await tool(t, 'start_combat', { mapTitle: 'Ponte', enemies: [{ name: 'Orc', hp: '20', defense: '13', attackBonus: '+4', damageDice: 6 }, null, 'Lobo'] });
    const orc = t.db.getTacticalMap(t.camp.id)!.tokens.find((x) => x.name === 'Orc')!;
    expect(orc).toMatchObject({ hpMax: 20, defense: 13, attackBonus: 4, damageDice: '1d6+1' });
  });

  it('mapa aceita só lugares e rotas que existem e não esconde o que já foi descoberto', async () => {
    const t = table([{ text: 'x' }]);
    await tool(t, 'update_world_map', { addOrUpdateNodes: [{ id: 'vila', name: 'Vila', type: 'povoado', discovered: true }, null, { name: 'Torre Alta', x: '9000', y: 1, discovered: false }], addRoutes: [{ from: 'vila', to: 'Torre Alta' }, { from: 'vila', to: 'nada' }], partyNodeId: 'nada' });
    await tool(t, 'update_world_map', { addOrUpdateNodes: [{ id: 'vila', name: 'Vila', discovered: false }], partyNodeId: 'Torre Alta' });
    const map = t.db.getWorldMap(t.camp.id);
    const torre = map.nodes.find((n) => n.name === 'Torre Alta')!;
    expect(map.nodes.find((n) => n.id === 'vila')).toMatchObject({ type: 'landmark', discovered: true });
    expect(torre).toMatchObject({ x: 940, y: 60, discovered: true });
    expect(map.routes.filter((r) => r.from === 'vila')).toEqual([{ from: 'vila', to: torre.id }]);
    expect(map.partyNodeId).toBe(torre.id);
  });

  it('plano secreto em formato errado não quebra as rodadas seguintes', async () => {
    const t = table([{ text: 'A noite cai sobre a vila.' }]);
    await tool(t, 'update_narrative_plan', { hiddenThreats: 'um espião', openMysteries: { a: 1 }, approachingDanger: 'A enchente' });
    expect(t.db.getCampaignSecrets(t.camp.id).narrativePlan).toMatchObject({ hiddenThreats: ['um espião'], openMysteries: [], approachingDanger: { title: 'A enchente', preventionClues: [] } });
    expect(await t.play()).toBe('A noite cai sobre a vila.');
  });

  it('nome com parênteses e desmaiado não impede a cena', async () => {
    const t = table([{ text: 'O vento sopra na ponte vazia.' }]);
    t.db.saveCharacter({ ...t.sheet('Lyra'), name: 'Ly(ra', conditions: ['Inconsciente'], hpCurrent: 0 });
    expect(await t.play()).toBe('O vento sopra na ponte vazia.');
  });

  it('herói criado no meio da luta ganha lugar no mapa e na ordem', async () => {
    const t = table([{ text: 'x' }]);
    await tool(t, 'start_combat', { mapTitle: 'Ponte', enemies: [{ name: 'Orc', hp: 20, defense: 13 }] });
    const before = t.db.getCombat(t.camp.id)!;
    const hero = { ...t.sheet('Lyra'), id: 'novato', playerId: 'outro', name: 'Novato' };
    t.world.joinCombat(t.camp.id, hero);
    t.world.joinCombat(t.camp.id, hero);
    const after = t.db.getCombat(t.camp.id)!;
    expect(after.initiativeOrder.slice(0, -1)).toEqual(before.initiativeOrder);
    expect(after.initiativeOrder.at(-1)).toMatchObject({ characterId: 'novato', playerId: 'outro' });
    const tokens = t.db.getTacticalMap(t.camp.id)!.tokens;
    expect(new Set(tokens.map((k) => `${k.x},${k.y}`)).size).toBe(tokens.length);
  });

  it('depois de trocar de história, a busca acha as memórias novas e não os eventos antigos', () => {
    const t = table([{ text: 'x' }]);
    const event = (content: string, createdAt: string) => t.db.addEvent({ campaignId: t.camp.id, type: 'narration', visibility: 'public', content, createdAt });
    event('O dragão antigo dorme na caverna.', '2026-01-01T00:00:00.000Z');
    t.db.clearStory(t.camp.id, '2026-06-01T00:00:00.000Z');
    event('O dragão novo voa sobre o mar.', '2026-07-01T00:00:00.000Z');
    t.db.addCampaignMemory({ campaignId: t.camp.id, memoryType: 'semantic', subject: 'dragão', predicate: 'vive', object: 'mar', aliases: '', content: 'O dragão vive no mar.', status: 'confirmed', sourceEventIds: [], visibility: 'public', knownBy: [], importance: 1, confidence: 1 } as Parameters<typeof t.db.addCampaignMemory>[0]);
    expect(t.db.searchEventsFts(t.camp.id, 'dragao').map((e) => e.content)).toEqual(['O dragão novo voa sobre o mar.']);
    expect(t.db.searchCampaignMemoriesFts(t.camp.id, 'dragao')).toHaveLength(1);
  });
});
