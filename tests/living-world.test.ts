import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { io, type Socket } from 'socket.io-client';
import { ARCHETYPES, LEVEL_ABILITIES, abilityEffect, abilityOffers, type CampaignPublicState } from '@rpg/shared';
import { createAppServer, type AppServerInstance } from '../server/src/index.js';
import { compileGMContext } from '../server/src/memory/contextCompiler.js';
import { addWorldFact, dropRetold, factsAtStake, recordWorldNews, worldFactLines } from '../server/src/world/worldFacts.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import type { AIGenerateParams, AIGenerateResult } from '../server/src/ai/types.js';

let app: AppServerInstance;
let open = false;
let sockets: Socket[] = [];
afterEach(async () => {
  for (const s of sockets) s.close();
  sockets = [];
  if (open) await app.close();
  open = false;
});

type Report = { facts?: unknown[]; settled?: unknown[]; leaks?: unknown[] };

async function table(names = ['Ana']) {
  app = await createAppServer({ dbPath: ':memory:', serveStatic: false });
  open = true;
  const id = app.db.createCampaign({ title: 'Maré' }).id;
  app.db.updateCampaignMeta(id, { phase: 'active', currentScene: 'Cais' });
  app.db.updateAIConfig({ defaultProvider: 'mock', imageProvider: 'off' });
  const players = names.map((name) => {
    const p = app.db.joinPlayer(id, name);
    app.db.saveCharacter(createCharacterFromInput({ campaignId: id, playerId: p.id, name, race: 'Humano', archetypeId: 'vanguard' }));
    return p;
  });
  const say = { narration: ['O vento sopra no cais.'], report: [{}] as Report[] };
  const asked: string[] = [];
  const ledger: string[] = [];
  let last: Report = {};
  app.ai.registerCustomProvider('mock', {
    name: 'mesa',
    async generate(req: AIGenerateParams): Promise<AIGenerateResult> {
      const base = { inputTokens: 1, outputTokens: 1 };
      const all = req.messages.map((m) => m.content).join('\n');
      if (req.toolChoice === 'read_memories' || req.toolChoice === 'judge_actions') return { ...base, text: '', toolCalls: [] };
      if (req.toolChoice && req.toolChoice !== 'direct_scene') {
        ledger.push(all);
        // Os bastidores leem a mesma cena que a conferência acabou de ler.
        const report = req.toolChoice === 'update_backstage' ? last : say.report.length > 1 ? say.report.shift()! : say.report[0];
        last = report;
        return { ...base, text: '', toolCalls: [{ id: 'l', name: req.toolChoice, arguments: { changes: [], ...report } }] };
      }
      if (!all.startsWith('Você é o NARRADOR')) asked.push(all);
      return { ...base, toolCalls: [], text: say.narration.length > 1 ? say.narration.shift()! : say.narration[0] };
    },
  } as never);
  const act = async (content: string, name = names[0]) => {
    app.db.addEvent({ campaignId: id, type: 'player_action', visibility: 'public', actorName: name, content });
    const res = await app.ai.runGMTurn(id);
    await app.ai.backstageDone(id);
    return res;
  };
  const npc = (name: string, extra = {}) => app.world.upsertNPC({ campaignId: id, name, role: 'Ferreiro', publicSummary: 'Homem de braços largos.', ...extra });
  return { id, players, say, asked, ledger, act, npc, facts: () => app.db.getWorldFacts(id) };
}

describe('O que o mundo sabe', () => {
  const promise = { kind: 'promise', text: 'Ana prometeu devolver o martelo a Borin.', people: ['Ana', 'Borin'], witnesses: ['Borin', 'Fantasma'], evidence: 'prometo devolver o martelo' };

  it('guarda a promessa com quem viu, leva ao Mestre e encerra quando se cumpre', async () => {
    const t = await table();
    t.npc('Borin');
    t.say.narration = ['Borin entrega o martelo com um resmungo e volta para a forja.'];
    const end = (outcome: string, evidence: string) => ({ settled: [{ number: 1, outcome, evidence }] });
    t.say.report = [{ facts: [promise] }, end('so_citado', 'Borin pergunta pelo martelo'), end('cumprido', 'Borin acena de longe'), end('cumprido', 'Ana pôs o martelo na bancada'), end('cumprido', 'um martelo cai da bancada'), end('cumprido', 'Ana devolve o martelo a Borin'), end('cumprido', 'Ana devolve o martelo a Borin')];
    await t.act('Borin, prometo devolver o martelo amanhã.');
    expect(t.facts()).toMatchObject([{ kind: 'promise', status: 'open', knownBy: ['Borin'] }]);
    // Citar a promessa, um trecho de outro assunto ou que nem está na cena não a encerra.
    for (const scene of ['Borin pergunta pelo martelo e cospe no chão.', 'Borin acena de longe.', 'Borin acena outra vez.', 'De repente, um martelo cai da bancada.', 'Davi devolve o martelo a Borin.']) {
      t.say.narration = [scene];
      await t.act('Espero.');
      expect(t.facts()).toMatchObject([{ status: 'open' }]);
    }
    t.say.narration = ['Ana devolve o martelo a Borin, que sorri.'];
    await t.act('Devolvo o martelo.');
    expect(t.asked.filter((a) => !a.startsWith('Você é o RESUMIDOR')).at(-1)).toContain('Promessa: Ana prometeu devolver o martelo a Borin. (sabem: Borin)');
    expect(t.ledger.at(-1)).toContain('1. Ana prometeu devolver o martelo');
    expect(t.facts()).toMatchObject([{ status: 'closed' }]);
  });

  it('recusa fato que a cena não conta e não repete o mesmo fato', async () => {
    const t = await table();
    t.say.report = [{ facts: [{ ...promise, evidence: 'o rei caiu do cavalo ontem' }] }];
    await t.act('Olho o mar.');
    expect(t.facts()).toHaveLength(0);
    addWorldFact(app.db, t.id, { kind: 'promise', text: promise.text, people: ['Ana'] });
    expect(addWorldFact(app.db, t.id, { kind: 'promise', text: 'Ana prometeu a Borin devolver o martelo.', people: ['Ana'] })).toBeUndefined();
  });

  it('o fato que mudou toma o lugar do antigo, e textos parecidos não se apagam', async () => {
    const t = await table();
    const note = (text: string, replaces?: string) => ({ kind: 'note' as const, text, people: [], witnesses: [], evidence: '', replaces });
    const pairs = [['A chave está no sótão.', 'A chave está no porão.'], ['Borin é aliado do grupo.', 'Borin não é mais aliado do grupo.'], ['Kael deve 40 moedas a Mira.', 'Kael pagou 40 moedas a Mira.']];
    for (const [old, now] of pairs) {
      app.db.saveWorldFacts(t.id, []);
      const first = addWorldFact(app.db, t.id, { kind: 'note', text: old, people: [] })!;
      recordWorldNews(app.db, t.id, { settled: [], facts: [note(now, first.id)] });
      expect(t.facts().map((f) => [f.text, f.status])).toEqual([[old, 'closed'], [now, 'open']]);
      // Encerrado e trocado na mesma cena, e sem a IA dizer qual: nenhum dos dois se perde.
      app.db.saveWorldFacts(t.id, [{ ...first }]);
      recordWorldNews(app.db, t.id, { settled: [first.id], facts: [note(now)] });
      expect(t.facts().map((f) => f.status)).toEqual(['closed', 'open']);
      // O que o grupo fixou, só o grupo muda.
      app.db.saveWorldFacts(t.id, [{ ...first, pinned: true }]);
      recordWorldNews(app.db, t.id, { settled: [], facts: [note(now, first.id)] });
      expect(t.facts().map((f) => f.status)).toEqual(['open', 'open']);
    }
    app.db.saveWorldFacts(t.id, []);
    const vow = addWorldFact(app.db, t.id, { kind: 'promise', text: promise.text, people: ['Ana'] })!;
    recordWorldNews(app.db, t.id, { settled: [], facts: [note('Ana olhou o martelo de Borin.', vow.id), note('A lua nasceu vermelha.', vow.id)] });
    expect(t.facts()[0].status).toBe('open');
  });

  it('a conferência lê qual fato a novidade substitui', async () => {
    const t = await table();
    addWorldFact(app.db, t.id, { kind: 'note', text: 'A chave está no sótão.', people: [] });
    t.say.narration = ['Ana esconde a chave no porão da casa.'];
    t.say.report = [{ facts: [{ a_replaces: 1, kind: 'note', text: 'A chave está no porão.', people: [], witnesses: [], evidence: 'Ana esconde a chave no porão' }] }];
    await t.act('Escondo a chave no porão.');
    expect(t.facts().map((f) => [f.text, f.status])).toEqual([['A chave está no sótão.', 'closed'], ['A chave está no porão.', 'open']]);
  });

  it('número errado não apaga outro assunto, e uma novidade encerra todos os fatos que troca', async () => {
    const t = await table();
    const add = (text: string, people: string[] = ['Ana']) => addWorldFact(app.db, t.id, { kind: 'note', text, people })!.id;
    const [knife, barrel, retold, ally] = [add('Ana enterrou a faca sob a figueira.'), add('Ana: Guardo a corda no barril'), add('A corda de Ana está dentro do barril.'), add('Ana e Borin são aliados.', ['Ana', 'Borin'])];
    const news = (text: string, people: string[], replaces: string[]) => recordWorldNews(app.db, t.id, { settled: [], facts: [{ kind: 'note', text, people, witnesses: [], evidence: '', replaces }] });
    news('Ana levou a corda para o moinho.', ['Ana'], [knife, barrel, retold]);
    news('Borin rompeu com Ana.', ['Borin', 'Ana'], [ally]);
    expect(t.facts().filter((f) => f.status === 'open').map((f) => f.text)).toEqual(['Ana enterrou a faca sob a figueira.', 'Ana levou a corda para o moinho.', 'Borin rompeu com Ana.']);
  });

  it('a fala guardada some quando o fato reescrito diz o mesmo, e fica quando ele perde o que importa', async () => {
    const t = await table();
    const said = addWorldFact(app.db, t.id, { kind: 'note', text: 'Ana: Confesso a Borin que tenho medo de sinos', people: ['Ana'] })!.id;
    dropRetold(app.db, t.id, [said], [{ text: 'Ana fez uma confissão.', evidence: 'Confesso a Borin que tenho medo de sinos' }]);
    expect(t.facts()).toHaveLength(1);
    dropRetold(app.db, t.id, [said], [{ text: 'Ana tem medo de sinos.', evidence: 'tenho medo de sinos' }]);
    expect(t.facts()).toHaveLength(0);
  });

  it('o fato antigo de que a cena trata chega à conferência, por mais fatos que haja depois dele', () => {
    const facts = Array.from({ length: 40 }, (_, i) => ({ id: String(i), kind: 'note' as const, text: i === 0 ? 'A faca de prata está no barril de sal.' : `zunzum${i} naquela${i} esquina${i}`, people: [], status: 'open' as const, createdAt: '' }));
    const stake = factsAtStake(facts, 'Ana tira a faca do barril e a enterra sob a figueira.');
    expect(stake).toHaveLength(20);
    expect(stake[0].id).toBe('0');
    expect(stake.at(-1)!.id).toBe('39');
  });

  it('o plano secreto soma: mistério novo não apaga os outros, e só sai o que acabou', async () => {
    const t = await table();
    const set = (p: object) => app.world.updateNarrativePlan(t.id, p);
    set({ openMysteries: ['Quem apagou o farol?', 'O que canta no poço?'], npcLies: ['Mira diz que dormia'] });
    set({ openMysteries: ['De quem é o anel?', 'Quem apagou o farol?'] });
    expect(set({}).openMysteries).toEqual(['Quem apagou o farol?', 'O que canta no poço?', 'De quem é o anel?']);
    const after = set({ endedItems: ['O que canta no poço?'], hiddenThreats: ['Um vigia no telhado'] });
    expect(after).toMatchObject({ openMysteries: ['Quem apagou o farol?', 'De quem é o anel?'], npcLies: ['Mira diz que dormia'], hiddenThreats: ['Um vigia no telhado'] });
    for (let i = 0; i < 20; i++) set({ openMysteries: [`Mistério ${i}`] });
    expect(set({}).openMysteries).toHaveLength(10);
  });

  it('nenhuma cena fica sem resumo, e o resumo antigo volta quando se fala dele', async () => {
    const t = await table();
    const say = (content: string, type: 'narration' | 'system' = 'narration') => app.db.addEvent({ campaignId: t.id, type, visibility: type === 'system' ? 'gm_only' : 'public', content });
    const first = say('Ana enterra o sino de prata.');
    app.db.addMemorySummary(t.id, 'Ana enterrou o sino de prata junto ao poço.', first.id);
    for (let i = 0; i < 5; i++) say(`A cena ${i} acontece.`);
    for (let i = 0; i < 60; i++) say(`registro ${i}`, 'system');
    await app.ai.summarizeRecentEvents(t.id);
    const asked = t.asked.filter((a) => a.startsWith('Você é o RESUMIDOR')).at(-1)!;
    expect(asked).toContain('A cena 0 acontece.');
    expect(asked).toContain('Ana enterrou o sino de prata junto ao poço.');
    expect(asked).not.toContain('Ana enterra o sino de prata.');
    for (let i = 0; i < 4; i++) app.db.addMemorySummary(t.id, `Dia ${i} de viagem.`);
    const context = (said: string) => {
      app.db.addEvent({ campaignId: t.id, type: 'player_action', visibility: 'public', actorName: 'Ana', content: said });
      return compileGMContext(app.db, t.id).messages.map((m) => m.content).join('\n').split('=== RESUMOS COMPACTADOS ===')[1] ?? '';
    };
    expect(context('Olho o mar.')).not.toContain('junto ao poço');
    expect(context('Onde enterrei o sino de prata?')).toContain('junto ao poço');
  });

  it('NPC que não estava lá e comenta o segredo faz a cena ser reescrita, uma vez', async () => {
    const t = await table();
    t.npc('Borin');
    t.npc('Mira');
    recordWorldNews(app.db, t.id, { settled: [], facts: [{ kind: 'secret', text: 'Borin forjou a coroa falsa.', people: ['Borin'], witnesses: [], evidence: '' }] });
    const leak = { npc: 'Mira', fact: 1, evidence: 'Mira pergunta pela coroa falsa' };
    t.say.narration = ['Mira pergunta pela coroa falsa e sorri de canto.', 'Mira pergunta pelo tempo e sorri de canto.'];
    t.say.report = [{ leaks: [leak] }, {}];
    const res = await t.act('Cumprimento Mira.');
    expect(res.narrationEvent?.content).toBe('Mira pergunta pelo tempo e sorri de canto.');
    // Quem sabe pode falar, e insistência da conferência não derruba a cena.
    t.say.narration = ['Borin pergunta pela coroa falsa em voz baixa.'];
    t.say.report = [{ leaks: [{ ...leak, npc: 'Borin', evidence: 'Borin pergunta pela coroa falsa' }] }];
    expect((await t.act('Falo com Borin.')).narrationEvent?.content).toContain('Borin pergunta');
    t.say.narration = ['Mira pergunta pela coroa falsa de novo.'];
    t.say.report = [{ leaks: [{ ...leak, evidence: 'Mira pergunta pela coroa falsa' }] }];
    expect((await t.act('Espero.')).narrationEvent?.content).toContain('Mira pergunta');
  });

  it('segredo de um jogador não chega aos outros nem à cena pública', async () => {
    const t = await table(['Ana', 'Kael']);
    addWorldFact(app.db, t.id, { kind: 'secret', text: 'O farol esconde um túnel.', people: [], playerId: t.players[0].id });
    const context = (playerId?: string) =>
      compileGMContext(app.db, t.id, undefined, { audience: playerId ? { mode: 'private', targetPlayerId: playerId } : { mode: 'public' } }).messages[0].content;
    expect(context()).not.toContain('túnel');
    expect(context(t.players[1].id)).not.toContain('túnel');
    expect(context(t.players[0].id)).toContain('túnel');
  });

  it('morte entra sozinha, uma vez, e volta atrás se a pessoa vive', async () => {
    const t = await table();
    t.npc('Borin');
    t.npc('Borin', { status: 'dead' });
    t.npc('Borin', { status: 'dead' });
    expect(t.facts()).toMatchObject([{ kind: 'death', text: 'Borin, Ferreiro, morreu.', status: 'open' }]);
    expect(t.facts()[0].knownBy).toBeUndefined();
    t.npc('Borin', { status: 'alive' });
    expect(t.facts()[0].status).toBe('closed');
  });

  it('o que o grupo fixou vem primeiro e não cai com a lista cheia', async () => {
    const t = await table();
    addWorldFact(app.db, t.id, { kind: 'debt', text: 'Kael deve 30 moedas ao barqueiro.', people: [] });
    app.db.saveWorldFacts(t.id, t.facts().map((f) => ({ ...f, pinned: true })));
    for (let i = 0; i < 70; i++) addWorldFact(app.db, t.id, { kind: 'rumor', text: `zunzum${i} naquela${i} esquina${i} escura${i}`, people: [] });
    expect(t.facts()).toHaveLength(71);
    for (let i = 70; i < 130; i++) addWorldFact(app.db, t.id, { kind: 'rumor', text: `zunzum${i} naquela${i} esquina${i} escura${i}`, people: [] });
    expect(t.facts()).toHaveLength(120);
    const lines = worldFactLines(t.facts());
    expect(lines[1]).toContain('barqueiro');
    expect(lines.join('').length).toBeLessThan(1500);
  });

  it('o fato de que o jogador fala aparece mesmo antigo ou já encerrado', async () => {
    const t = await table();
    addWorldFact(app.db, t.id, { kind: 'note', text: 'A senha do portão do recife é maré-baixa.', people: [] });
    addWorldFact(app.db, t.id, { kind: 'promise', text: 'Ana prometeu acender uma vela na capela.', people: ['Ana'], status: 'closed' });
    for (let i = 0; i < 60; i++) addWorldFact(app.db, t.id, { kind: 'rumor', text: `zunzum${i} naquela${i} esquina${i} escura${i}`, people: [] });
    expect(worldFactLines(t.facts()).join()).not.toMatch(/maré-baixa|vela/);
    await t.act('Qual era a senha do portão? E a vela que prometi?');
    expect(t.asked.at(-1)).toMatch(/Anotação: A senha do portão do recife é maré-baixa/);
    expect(t.asked.at(-1)).toMatch(/Promessa encerrada: Ana prometeu acender uma vela/);
  });

  it('depois de 300 acontecimentos, a pergunta traz o que houve, e o nome inventado vem marcado', async () => {
    const t = await table();
    const add = (content: string, type = 'narration', actorName = 'Mestre') => app.db.addEvent({ campaignId: t.id, type: type as never, visibility: 'public', actorName, content });
    add(`${'A chuva bate no telhado do armazém e ninguém fala. '.repeat(8)}Teodoro esconde a corda atrás do barril de sal do armazém.`);
    add('Espero em silêncio pela corda do sino, atento ao recife.', 'player_action', 'Ana');
    for (let i = 0; i < 300; i++) add(`Dia ${i}. O recife brilha, a lanterna balança, o vento empurra a areia e Iracema olha o farol apagado no cais.`);
    app.db.updateCampaignMeta(t.id, { currentScene: 'Recife do farol apagado, com vento, areia, lanterna e Iracema' });
    add('Eu conheci o Capitão Ruz em outra viagem.', 'player_action', 'Ana');
    add('O vento muda no recife.');
    await t.act('Onde ficou a corda que escondemos? O Capitão Ruz nos viu, e Iracema também.');
    const record = t.asked.find((a) => a.includes('[REGISTRO DA CAMPANHA'))!.split('[REGISTRO DA CAMPANHA')[1];
    expect(record).toContain('esconde a corda atrás do barril de sal');
    expect(record).not.toContain('Espero em silêncio');
    expect(record).toMatch(/sem registro na história: (?:Capitão, )?Ruz\./);
  });
});

describe('Mundo em movimento', () => {
  const danger = (title: string) => ({ title, description: `${title} se aproxima.`, progress: 1, maxProgress: 3, preventionClues: [] });
  const plan = (id: string) => app.db.getCampaignSecrets(id).narrativePlan;

  it('ameaça deixada para trás avança, vira boato e depois consequência', async () => {
    const t = await table();
    app.world.updateNarrativePlan(t.id, { approachingDanger: danger('Culto do Poço') });
    app.world.updateNarrativePlan(t.id, { approachingDanger: { ...danger('Frota Negra'), maxProgress: 12 } });
    expect(plan(t.id).distantThreats).toMatchObject([{ title: 'Culto do Poço', progress: 1 }]);
    for (let i = 0; i < 4; i++) await t.act(`Ando ${i}.`);
    expect(t.asked.join()).not.toContain('NOTÍCIA DE LONGE');
    await t.act('Ouço a conversa.');
    expect(t.asked.at(-1)).toContain('"Culto do Poço" avançou sem o grupo (2 de 3)');
    await t.act('Sigo.');
    expect(t.asked.at(-1)).not.toContain('NOTÍCIA DE LONGE');
    for (let i = 0; i < 3; i++) await t.act(`Sigo ${i}.`);
    expect(t.asked.at(-1)).toContain('Ninguém impediu "Culto do Poço"');
    expect(plan(t.id).distantThreats ?? []).toEqual([]);
    expect(plan(t.id).pendingConsequences.join()).toContain('Culto do Poço');
  });

  it('ameaça resolvida some; a mesma com outro nome não se duplica; a que volta continua de onde parou', async () => {
    const t = await table();
    const set = (p: object) => app.world.updateNarrativePlan(t.id, p);
    set({ approachingDanger: danger('Culto do Poço') });
    set({ approachingDanger: danger('O Culto do Poço desperta') });
    expect(plan(t.id).distantThreats ?? []).toEqual([]);
    set({ resolvedThreats: ['O Culto do Poço desperta'], approachingDanger: danger('Frota Negra') });
    expect(plan(t.id).distantThreats ?? []).toEqual([]);
    set({ approachingDanger: danger('Peste Cinzenta') });
    app.db.updateCampaignSecrets(t.id, { narrativePlan: { ...plan(t.id), distantThreats: [{ ...plan(t.id).distantThreats![0], progress: 2 }] } });
    set({ approachingDanger: { ...danger('Frota Negra'), progress: undefined } });
    expect(plan(t.id)).toMatchObject({ approachingDanger: { title: 'Frota Negra', progress: 2 }, distantThreats: [{ title: 'Peste Cinzenta' }] });
  });
});

describe('Habilidade nova ao subir de nível', () => {
  it('toda opção causa dano ou tem efeito na ficha', () => {
    for (const a of ARCHETYPES) expect(LEVEL_ABILITIES[a.name]).toHaveLength(6);
    for (const a of Object.values(LEVEL_ABILITIES).flat()) expect(Boolean(a.damageDice) !== Boolean(abilityEffect(a)), a.name).toBe(true);
  });

  it('oferece três, aceita só uma delas e gasta a escolha', async () => {
    const t = await table();
    const me = () => app.world.findCharacter(t.id, 'Ana')!;
    expect(app.world.learnAbility(t.id, 'Ana', abilityOffers(me())[0].id).ok).toBe(false);
    app.world.updateCharacterState({ campaignId: t.id, characterName: 'Ana', xpDelta: 100 });
    const offers = abilityOffers(me());
    expect(offers).toHaveLength(3);
    expect(app.world.learnAbility(t.id, 'Ana', 'ab-bola-de-fogo').ok).toBe(false);
    expect(app.world.learnAbility(t.id, 'Ana', offers[1].id).ok).toBe(true);
    expect(me().abilities.at(-1)!.name).toBe(offers[1].name);
    expect(me().abilityPicks).toBe(0);
    expect(abilityOffers(me()).map((a) => a.name)).not.toContain(offers[1].name);
  });
});

describe('Pausa de conforto', () => {
  it('para a mesa sem dizer quem foi e muda de assunto', async () => {
    const t = await table(['Ana', 'Kael']);
    await app.fastify.listen({ port: 0, host: '127.0.0.1' });
    const url = `http://127.0.0.1:${(app.fastify.server.address() as AddressInfo).port}`;
    const join = (i: number) => {
      const seen = { state: undefined as CampaignPublicState | undefined, errors: [] as string[] };
      const s = io(url, { auth: { campaignId: t.id, playerToken: t.players[i].sessionToken }, transports: ['websocket'] });
      s.on('state:sync', (st) => (seen.state = st));
      s.on('error:message', (m) => seen.errors.push(m));
      sockets.push(s);
      return Object.assign(seen, { emit: s.emit.bind(s) });
    };
    const until = async (ok: () => unknown) => {
      const end = Date.now() + 3000;
      while (!ok()) {
        if (Date.now() > end) throw new Error(`não aconteceu: ${ok}`);
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    const [ana, kael] = [join(0), join(1)];
    await until(() => ana.state && kael.state?.players.every((p) => p.online));
    const before = app.db.listEvents(t.id, 50).length;
    ana.emit('table:comfort_pause');
    await until(() => ana.state!.comfortPause && kael.state!.comfortPause);
    expect(app.db.listEvents(t.id, 50)).toHaveLength(before);
    kael.emit('player:action', { text: 'Continuo.', actionId: 'a1' });
    await until(() => kael.errors.length);
    expect(kael.errors[0]).toBe('A mesa está em pausa.');
    expect(t.asked).toHaveLength(0);
    kael.emit('table:comfort_resume', { change: true, avoid: 'aranhas' });
    await until(() => t.asked.length && app.db.listEvents(t.id, 50).some((e) => e.type === 'narration'));
    expect(t.asked[0]).toContain('CORTE DE CENA');
    expect(t.asked[0]).toContain('aranhas');
    await until(() => !ana.state!.comfortPause);
    expect(JSON.stringify(app.db.listEvents(t.id, 50))).not.toContain('pausa');
  });
});
