import { afterEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import type { CampaignPublicState, DiceRollResult } from '@rpg/shared';
import { createAppServer, type AppServerInstance } from '../server/src/index.js';
import type { AIMessage } from '../server/src/ai/types.js';
import { findPuppetedCharacters } from '../server/src/ai/responseEvaluator.js';
import { needsRecap, publishRecap } from '../server/src/ai/recap.js';
import { executeGMTool } from '../server/src/ai/tools.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';

type Reply = { text?: string; tools?: Array<[string, Record<string, unknown>]> };
let app: AppServerInstance;
let sockets: Socket[] = [];

async function table(names: string[], reply: (m: AIMessage[], call: number) => Reply = () => ({ text: `${names.join(' e ')} veem a porta ranger.` })) {
  app = await createAppServer({ dbPath: ':memory:', serveStatic: false });
  app.db.updateAIConfig({ defaultProvider: 'mock', imageProvider: 'off' });
  const id = app.db.createCampaign({ title: 'Mesa' }).id;
  app.db.updateCampaignMeta(id, { phase: 'active' });
  const prompts: AIMessage[][] = [];
  app.ai.registerCustomProvider('mock', {
    name: 'falso',
    async generate(req) {
      const usage = { inputTokens: 1, outputTokens: 1 };
      if (req.toolChoice) return { ...usage, text: '', toolCalls: [{ id: 'l', name: req.toolChoice, arguments: { changes: [] } }] };
      if (/array JSON de 3 strings|RESUMIDOR/.test(req.messages[0].content)) return { ...usage, text: '[]', toolCalls: [] };
      prompts.push([...req.messages]);
      const r = reply(req.messages, prompts.length);
      return { ...usage, text: r.text ?? '', toolCalls: (r.tools ?? []).map(([name, args], i) => ({ id: `t${i}`, name, arguments: args })) };
    },
  });
  await app.fastify.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(app.fastify.server.address() as AddressInfo).port}`;
  const errors: string[] = [];
  const rolls: DiceRollResult[] = [];
  const states: CampaignPublicState[] = [];
  const seats = names.map((name, i) => {
    const player = app.db.joinPlayer(id, name);
    app.db.saveCharacter(createCharacterFromInput({ campaignId: id, playerId: player.id, name, race: 'Humano', archetypeId: 'guardian' }));
    return { player, connect: () => {
      const s = io(url, { auth: { campaignId: id, playerToken: player.sessionToken }, transports: ['websocket'] });
      s.on('error:message', (m) => errors.push(m));
      s.on('roll:resolved', (r) => i === 0 && rolls.push(r));
      s.on('state:sync', (st) => (states[i] = st));
      sockets.push(s);
      return s;
    } };
  });
  const until = async (ok: () => unknown) => {
    const end = Date.now() + 3000;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`não aconteceu: ${ok} | erros: ${errors.join(' | ')}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const connect = async () => {
    const s = seats.map((p) => p.connect());
    await until(() => seats.every((_, i) => states[i]));
    return s;
  };
  const events = (type: string) => app.db.listEvents(id, 200).filter((e) => e.type === type);
  const sheet = (name: string) => app.world.findCharacter(id, name)!;
  const pending = () => app.db.listPendingDiceRequests(id).filter((r) => !r.resolved);
  const fight = (order: string[], enemies: Array<{ name: string; hp: number; defense: number }>) => {
    const { combat } = app.world.startCombat({ campaignId: id, mapTitle: 'Pátio', enemies });
    app.db.saveCombat(id, { ...combat, currentTurnIndex: 0, initiativeOrder: order.map((n) => combat.initiativeOrder.find((e) => e.name === n)!) });
  };
  const turnOf = () => {
    const c = app.db.getCombat(id)!;
    return c.initiativeOrder[c.currentTurnIndex].name;
  };
  const asked = (i: number) => prompts[i].map((m) => m.content).join('\n');
  return { id, connect, until, events, sheet, pending, fight, turnOf, prompts, asked, errors, rolls, states, seats };
}

afterEach(async () => {
  for (const s of sockets) s.close();
  sockets = [];
  await app?.close();
});

describe('O personagem é do jogador', () => {
  const who = (text: string, declared: string[] = []) =>
    findPuppetedCharacters(text, ['Kael', 'Ana'].map((name) => ({ name })) as never, declared);

  it.each([
    'Kael ergue a mão e Kael diz: "Não vamos recuar daqui."',
    'Kael responde com firmeza: "Eu aceito o trato do duque."',
    '“Vamos entrar pela janela”, sussurra Ana.',
    'Kael decide poupar o guarda.',
    'Ana finalmente aceita a proposta.',
  ])('acusa fala ou decisão inventada: %s', (text) => expect(who(text)).toHaveLength(1));

  it.each([
    ['Borin diz a Kael: "Volte antes do sino."', []],
    ['Kael entra. Borin resmunga: "Feche a porta."', []],
    ['Kael empurra a porta e ela diz: "Quem está aí?"', []],
    ['Ana ouve alguém que pergunta: "Trouxe a chave?"', []],
    ['"Quem vem lá?", pergunta Borin. Kael sente o frio da pedra.', []],
    ['Kael diz: "Abram o portão!"', ['Digo: "Abram o portão!"']],
    ['Ana aceita a proposta.', ['Aceito a proposta dele']],
  ])('não acusa o que é legítimo: %s', (text, declared) => expect(who(text, declared as string[])).toEqual([]));

  it('o texto que fala pelo jogador é refeito, e quem não agiu não vira marionete', async () => {
    const t = await table(['Kael', 'Ana'], (_m, call) => ({
      text: call === 1 ? 'Kael abre a porta. Ana responde: "Eu vou na frente, sigam-me."' : 'Kael abre a porta e o vento apaga a tocha.',
    }));
    app.db.addEvent({ campaignId: t.id, type: 'player_action', visibility: 'public', actorName: 'Kael', content: 'Abro a porta' });
    expect((await app.ai.runGMTurn(t.id)).narrationEvent?.content).toBe('Kael abre a porta e o vento apaga a tocha.');
    expect(t.asked(0)).toContain('[SEM AÇÃO DECLARADA]: Ana.');
    expect(t.asked(0)).toContain('[PRIMEIRA CENA DO GRUPO]');
    expect(t.prompts[1].at(-1)!.content).toContain('falou ou decidiu por Ana');
  });
});

describe('Dados na mão do jogador', () => {
  it('habilidade de dano pede o dado, cobra a energia só na rolagem e fere o alvo', async () => {
    const t = await table(['Kael'], () => ({ text: 'Kael desfere o Golpe Devastador e o pátio treme.' }));
    app.db.saveCharacter({
      ...t.sheet('Kael'),
      attributes: { ...t.sheet('Kael').attributes, FOR: 30 },
      abilities: [{ id: 'ab', name: 'Golpe Devastador', costPE: 2, attribute: 'FOR', damageDice: '1d10', description: '' }],
    });
    const [kael] = await t.connect();
    t.fight(['Kael', 'Goblin'], [{ name: 'Goblin', hp: 500, defense: 12 }]);
    const pe = t.sheet('Kael').peCurrent;
    kael.emit('player:action', { text: 'Uso Golpe Devastador contra Goblin', actionId: 'h1' });
    await t.until(() => t.pending().length === 1);
    expect(t.pending()[0].reason).toBe('Golpe Devastador contra Goblin');
    expect(t.sheet('Kael').peCurrent).toBe(pe);
    expect(t.prompts).toHaveLength(0);

    kael.emit('player:roll_dice', { requestId: t.pending()[0].id });
    await t.until(() => t.rolls.length === 1 && t.events('narration').length >= 1);
    expect(t.sheet('Kael').peCurrent).toBe(pe - 2);
    expect(t.events('narration')[0].content).toContain('Golpe Devastador');
    const { hit, damage } = t.rolls[0].attack!;
    expect(app.db.getTacticalMap(t.id)!.tokens.find((x) => x.name === 'Goblin')!.hpCurrent).toBe(500 - damage);
    expect(hit).toBe(t.rolls[0].natural !== 1);
  });

  it('curar pelo cartão vale na hora com uma narração, e ação rápida não gasta a vez', async () => {
    const t = await table(['Kael', 'Ana'], () => ({ text: 'A luz fecha as feridas de Ana.' }));
    const [kael] = await t.connect();
    app.db.saveCharacter({ ...t.sheet('Ana'), hpCurrent: 3 });
    app.db.saveCharacter({ ...t.sheet('Kael'), abilities: [...t.sheet('Kael').abilities, { id: 'ab-olho-clinico', name: 'Olho Clínico', costPE: 1, description: '' }] });
    t.fight(['Kael', 'Ana', 'Goblin'], [{ name: 'Goblin', hp: 50, defense: 12 }]);
    const map = app.db.getTacticalMap(t.id)!;
    app.db.saveTacticalMap(t.id, { ...map, tiles: map.tiles.map((r) => r.map(() => 'floor' as const)) });

    kael.emit('player:action', { text: 'Uso Olho Clínico contra Goblin', actionId: 'q1' });
    await t.until(() => t.states[0].tacticalMap?.tokens.some((x) => x.affected?.length));
    expect(t.turnOf()).toBe('Kael');
    expect(t.prompts).toHaveLength(0);

    kael.emit('player:action', { text: 'Uso Curar Ferimentos Leves em Kael', actionId: 'q2' });
    await t.until(() => t.errors.some((e) => e.includes('vida cheia')));
    kael.emit('player:action', { text: 'Uso Curar Ferimentos Leves em Ana', actionId: 'q3' });
    await t.until(() => t.turnOf() === 'Ana' && t.events('narration').length === 1);
    expect(t.sheet('Ana').hpCurrent).toBeGreaterThan(3);
    expect(t.sheet('Kael').peCurrent).toBe(t.sheet('Kael').peMax - 3);
    expect(t.prompts).toHaveLength(1);
  });

  it('sem energia, a habilidade é recusada e nada muda', async () => {
    const t = await table(['Kael']);
    app.db.saveCharacter({ ...t.sheet('Kael'), peCurrent: 1, abilities: [{ id: 'ab', name: 'Golpe Devastador', costPE: 2, damageDice: '1d10', description: '' }] });
    t.fight(['Kael', 'Goblin'], [{ name: 'Goblin', hp: 20, defense: 5 }]);
    const res = app.world.resolveCombatAttack({ campaignId: t.id, attackerName: 'Kael', targetName: 'Goblin', abilityName: 'Golpe Devastador' });
    expect(res.ok).toBe(false);
    expect(t.sheet('Kael').peCurrent).toBe(1);
  });

  it('cena que falhou avisa a mesa e pode ser pedida de novo sem repetir a ação', async () => {
    const t = await table(['Kael'], (_m, call) => {
      if (call === 1) throw new Error('sem conexão');
      return { text: 'A porta range e se abre para o escuro.' };
    });
    const [kael] = await t.connect();
    kael.emit('player:action', { text: 'Abro a porta', actionId: 'f1' });
    await t.until(() => t.states[0].gmFailed);
    expect(t.events('narration')).toHaveLength(0);
    kael.emit('table:try_scene_again');
    await t.until(() => t.events('narration').length === 1 && t.states[0].gmFailed === false);
    expect(t.events('player_action')).toHaveLength(1);
  });

  it('quem propôs trocar de história pode desistir depois de aprovado', async () => {
    const t = await table(['Kael']);
    const [kael] = await t.connect();
    kael.emit('player:start_theme_vote');
    await t.until(() => t.states[0].themeVote?.status === 'approved_pending_input');
    kael.emit('player:vote_theme', { approve: false });
    await t.until(() => !t.states[0].themeVote);
  });

  it('atacar na própria vez pede o dado sem chamar o Mestre, e uma narração conta o golpe', async () => {
    const t = await table(['Kael', 'Ana'], () => ({ text: 'O aço canta no pátio.' }));
    const [kael] = await t.connect();
    t.fight(['Kael', 'Ana', 'Goblin'], [{ name: 'Goblin', hp: 500, defense: 12 }]);
    kael.emit('player:action', { text: 'Ataco Goblin com Espada', actionId: 'a1' });
    await t.until(() => t.pending().length === 1);
    expect(t.prompts).toHaveLength(0);
    expect(t.turnOf()).toBe('Kael');
    await t.until(() => t.states[0].pendingRolls.length === 1);
    expect(t.states[0].pendingRolls[0]).toMatchObject({ attack: { targetName: 'Goblin' } });
    expect(t.states[0].pendingRolls[0].dc).toBeUndefined();

    kael.emit('player:roll_dice', { requestId: t.pending()[0].id });
    await t.until(() => t.rolls.length === 1 && t.turnOf() === 'Ana' && t.events('narration').length === 1);
    const attack = t.rolls[0].attack!;
    const hp = app.db.getTacticalMap(t.id)!.tokens.find((x) => x.name === 'Goblin')!.hpCurrent;
    expect(hp).toBe(500 - attack.damage);
    expect(attack.hit).toBe(attack.damage > 0);
    expect(t.prompts).toHaveLength(1);
    expect(t.asked(0)).toContain('Kael rolou o próprio ataque');
    expect(t.events('roll_result')).toHaveLength(1);
  });

  it('o Mestre não repete um ataque já rolado, e inimigos continuam rolando no servidor', async () => {
    const t = await table(['Kael']);
    t.fight(['Kael', 'Goblin'], [{ name: 'Goblin', hp: 500, defense: 12 }]);
    const hit = (attackerName: string, targetName: string) => executeGMTool(app.db, app.world, t.id, 'resolve_attack', { attackerName, targetName });
    expect((await hit('Kael', 'Goblin')).failed).toBe(false);
    expect((await hit('Kael', 'Goblin')).failed).toBe(true);
    expect(t.pending()).toHaveLength(1);
    app.world.executePlayerRoll({ campaignId: t.id, playerId: t.seats[0].player.id, requestId: t.pending()[0].id });
    expect((await hit('Kael', 'Goblin')).output).toContain('já rolou');
    expect((await hit('Goblin', 'Kael')).output).toMatch(/ACERTO|ERROU/);
    app.db.addEvent({ campaignId: t.id, type: 'narration', visibility: 'public', content: 'O golpe cai.' });
    expect((await hit('Kael', 'Goblin')).failed).toBe(false);
  });

  it('ataque que abre o combate espera o dado antes de qualquer inimigo agir', async () => {
    const t = await table(['Kael'], (_m, call) =>
      call === 1 ? { tools: [['resolve_attack', { attackerName: 'Kael', targetName: 'Lobo', enemyMaxHp: 500 }]] } : { text: 'A lâmina parte.' });
    const [kael] = await t.connect();
    kael.emit('player:action', { text: 'Ataco o lobo', actionId: 'a1' });
    await t.until(() => t.events('narration').length === 1);
    await new Promise((r) => setTimeout(r, 80));
    expect(t.pending()).toHaveLength(1);
    expect(t.events('narration')).toHaveLength(1);
    kael.emit('player:roll_dice', { requestId: t.pending()[0].id });
    await t.until(() => t.turnOf() === 'Kael' && t.events('narration').length >= 2);
  });

  it('testes do grupo viram uma narração só, e dá para seguir sem quem sumiu', async () => {
    const t = await table(['Kael', 'Ana']);
    const [kael, ana] = await t.connect();
    const ask = (name: string) => app.world.createRollRequest({ campaignId: t.id, targetCharacterName: name, reason: 'Escalar', attribute: 'FOR', dc: 13 })!.id;
    const [a, b] = [ask('Kael'), ask('Ana')];
    kael.emit('player:roll_dice', { requestId: a });
    await t.until(() => t.pending().length === 1);
    kael.emit('player:action', { text: 'Subo mais', actionId: 'a1' });
    await t.until(() => t.errors.some((e) => e.includes('dado de Ana')));
    expect(t.prompts).toHaveLength(0);
    ana.emit('player:roll_dice', { requestId: b });
    await t.until(() => t.events('narration').length === 1);
    expect(t.prompts).toHaveLength(1);
    for (const n of ['Kael', 'Ana']) expect(t.asked(0)).toContain(`O jogador ${n} rolou`);

    const c = ask('Kael');
    ask('Ana');
    kael.emit('player:roll_dice', { requestId: c });
    await t.until(() => t.pending().length === 1);
    kael.emit('player:resolve_round');
    await t.until(() => t.events('narration').length === 2);
    expect(t.pending()).toHaveLength(0);
    expect(t.asked(1)).toContain('Ana não rolou a tempo');
  });

  it('o dado contra quem o colega já derrubou passa ao próximo inimigo, ou sai da frente se não sobrou nenhum', async () => {
    const t = await table(['Kael', 'Ana']);
    const [kael, ana] = await t.connect();
    const ask = (name: string) => {
      const req = app.world.createRollRequest({ campaignId: t.id, targetCharacterName: name, reason: 'Atacar Guarda A', attribute: 'FOR', dc: 10 })!;
      app.db.saveDiceRequest({ ...req, attack: { targetName: 'Guarda A' } });
      return req.id;
    };
    const fell = (name: string) => app.world.updateTacticalMapToken(t.id, name, { hpDelta: -900 });
    t.fight(['Kael', 'Ana', 'Guarda A', 'Guarda B'], [{ name: 'Guarda A', hp: 900, defense: 8 }, { name: 'Guarda B', hp: 900, defense: 8 }]);
    const [a, b] = [ask('Kael'), ask('Ana')];
    kael.emit('player:roll_dice', { requestId: a });
    await t.until(() => t.pending().length === 1);
    fell('Guarda A');
    ana.emit('player:roll_dice', { requestId: b });
    await t.until(() => t.events('narration').length >= 1);
    await t.until(() => t.rolls.length >= 2);
    expect(t.rolls.at(-1)!.attack?.targetName).toBe('Guarda B');

    const [c, d] = [ask('Kael'), ask('Ana')];
    const scenes = t.events('narration').length;
    app.db.saveCombat(t.id, { ...app.db.getCombat(t.id)!, currentTurnIndex: 0 });
    for (const id of [c, d]) app.db.saveDiceRequest({ ...app.db.listPendingDiceRequests(t.id).find((r) => r.id === id)!, attack: { targetName: 'Guarda B' } });
    kael.emit('player:roll_dice', { requestId: c });
    await t.until(() => t.pending().length === 1);
    fell('Guarda B');
    ana.emit('player:roll_dice', { requestId: d });
    await t.until(() => t.events('narration').length > scenes);
    expect(t.pending()).toHaveLength(0);
  });

  it('inimigos em sequência agem na mesma narração', async () => {
    const t = await table(['Kael']);
    const [kael] = await t.connect();
    const foes = ['Lobo', 'Urso', 'Corvo'];
    t.fight(['Kael', ...foes], foes.map((name) => ({ name, hp: 9, defense: 10 })));
    app.world.updateTacticalMapToken(t.id, 'Urso', { hpDelta: -9 });
    kael.emit('player:pass_turn');
    await t.until(() => t.turnOf() === 'Kael' && app.db.getCombat(t.id)!.round === 2);
    expect(t.events('narration')).toHaveLength(1);
    expect(t.asked(0)).toContain('nesta ordem: "Lobo", "Corvo"');
  });
});

describe('Entre uma cena e outra', () => {
  it('conversa do grupo não gasta a vez nem chama o Mestre, mas ele escuta', async () => {
    const t = await table(['Kael', 'Ana']);
    const [kael, ana] = await t.connect();
    kael.emit('player:table_talk', { text: 'Eu distraio, você abre o cofre?' });
    await t.until(() => t.states[1].events.some((e) => e.type === 'table_talk'));
    expect(t.states[0].explorationRound?.actedPlayerIds).toEqual([]);
    expect(t.prompts).toHaveLength(0);
    kael.emit('player:action', { text: 'Puxo conversa com o guarda', actionId: 'a1' });
    ana.emit('player:action', { text: 'Abro o cofre', actionId: 'a2' });
    await t.until(() => t.events('narration').length === 1);
    expect(t.asked(0)).toContain('[CONVERSA DO GRUPO · não é ação] Kael: Eu distraio');
  });

  it('descanso recupera, mas não em combate, nem sangrando, nem os mortos', async () => {
    const t = await table(['Kael', 'Ana']);
    const rest = (kind: string) => executeGMTool(app.db, app.world, t.id, 'rest', { kind });
    app.db.saveCharacter({ ...t.sheet('Kael'), hpCurrent: 1, peCurrent: 0 });
    app.world.updateCharacterState({ campaignId: t.id, characterName: 'Ana', addCondition: 'Morto' });
    expect((await rest('short')).failed).toBe(false);
    const k = t.sheet('Kael');
    expect(k.hpCurrent).toBe(1 + Math.ceil(k.hpMax / 4));
    expect(k.peCurrent).toBe(Math.ceil(k.peMax / 2));
    app.world.updateCharacterState({ campaignId: t.id, characterName: 'Kael', addCondition: 'Sangrando' });
    expect((await rest('long')).output).toContain('sangrando');
    app.world.updateCharacterState({ campaignId: t.id, characterName: 'Kael', removeCondition: 'Sangrando' });
    await rest('long');
    expect([t.sheet('Kael').hpCurrent, t.sheet('Kael').peCurrent]).toEqual([k.hpMax, k.peMax]);
    expect(t.sheet('Ana').conditions).toContain('Morto');
    t.fight(['Kael', 'Lobo'], [{ name: 'Lobo', hp: 9, defense: 10 }]);
    expect((await rest('short')).failed).toBe(true);
  });

  it('ao voltar horas depois, a mesa abre com a recapitulação, uma vez e sem segredos', async () => {
    const t = await table(['Kael', 'Ana'], () => ({ text: 'Kael e Ana fugiram da torre e chegaram ao cais.' }));
    for (let i = 0; i < 3; i++) app.db.addEvent({ campaignId: t.id, type: 'narration', visibility: 'public', content: `Cena ${i}` });
    app.db.addEvent({ campaignId: t.id, type: 'whisper', visibility: 'private', targetPlayerId: t.seats[1].player.id, content: 'SEGREDO_DA_ANA' });
    expect(needsRecap(app.db, t.id)).toBe(false);
    app.db.db.prepare('UPDATE events SET created_at = ? WHERE campaign_id = ?').run(new Date(Date.now() - 5 * 3600_000).toISOString(), t.id);
    await t.connect();
    await t.until(() => t.states.every((s) => s.events.some((e) => e.metadata?.card === 'recap')));
    expect(t.events('system')).toHaveLength(1);
    expect(t.asked(0)).not.toContain('SEGREDO');
    expect(await publishRecap(app.db, app.ai, t.id)).toBe(false);
  });
});
