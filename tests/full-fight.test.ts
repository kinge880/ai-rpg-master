import { withItem } from '../server/src/engine/consequences.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analyzeTurnDirectives } from '../server/src/ai/intentAnalyzer.js';
import { parseOffers } from '../server/src/ai/arbiter.js';
import { AIOrchestrator, ENEMY_TURN, SCENE_CUT } from '../server/src/ai/orchestrator.js';
import { parseLedgerNews } from '../server/src/ai/stateLedger.js';
import { evaluateGMResponse } from '../server/src/ai/responseEvaluator.js';
import { repeatedSentences, rulesIn } from '../server/src/ai/sceneBrief.js';
import { tripsIn, absentIn } from '../server/src/world/whereabouts.js';
import { dropSentences, sentences } from '../server/src/ai/secrets.js';
import type { AIGenerateParams, AIGenerateResult } from '../server/src/ai/types.js';
import { GameDatabase } from '../server/src/db/database.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import { changeQuest } from '../server/src/play/quests.js';
import { WorldManager } from '../server/src/world/worldManager.js';

type Tool = [string, Record<string, unknown>];
type Row = Record<string, unknown>;
let db: GameDatabase;
// São mesas inteiras: num PC ocupado passam dos 5 s.
vi.setConfig({ testTimeout: 30_000 });
beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => {}));
afterEach(() => (vi.restoreAllMocks(), db.close()));

/** Uma mesa com IA roteirizada: cada etapa responde o que o teste mandar, inclusive os erros vistos com a IA de verdade. */
function table(ai_: { rules?: () => Tool[]; judge?: () => Row[]; recall?: () => Row; recallMs?: number; read?: () => Row; story?: () => string; brief?: () => Row; after?: () => Row; target?: string; late?: boolean; reply?: string; gets?: string; getsIs?: string; replyMs?: number; judgeMs?: number }) {
  db = new GameDatabase(':memory:');
  const world = new WorldManager(db);
  const ai = new AIOrchestrator(db, world);
  const id = db.createCampaign({ title: 'Farol' }).id;
  world.advancePhase(id, 'active');
  db.updateAIConfig({ voiceProvider: 'off', imageProvider: 'off', showSuggestedActions: false, defaultProvider: 'teste' as never });
  world.updateNarrativePlan(id, { worldBible: 'O faroleiro Anselmo afundou o navio por ordem da guilda.' });
  const players: Record<string, string> = {};
  for (const name of ['Brida', 'Teodoro']) {
    const p = db.joinPlayer(id, `J-${name}`);
    players[name] = p.id;
    db.saveCharacter(createCharacterFromInput({ campaignId: id, playerId: p.id, name, archetypeId: 'vanguard', race: 'Humano' }));
  }
  const told: string[] = [];
  let reads = 0;
  ai.registerCustomProvider('teste', {
    name: 'teste',
    async generate(req: AIGenerateParams): Promise<AIGenerateResult> {
      const base = { text: '', toolCalls: [], inputTokens: 1, outputTokens: 1 };
      const call = (args: Row) => ({ ...base, toolCalls: [{ id: 't', name: req.toolChoice!, arguments: args }] });
      if (req.toolChoice === 'judge_actions' && ai_.judgeMs) await new Promise((r) => setTimeout(r, ai_.judgeMs));
      if (req.toolChoice === 'judge_actions') return ai_.judge ? call({ actions: ai_.judge() }) : base;
      if (req.toolChoice === 'judge_targets') return ai_.target ? call({ blows: [{ a_character: 'Brida', b_target: '', c_alive: ai_.target }] }) : base;
      if (req.toolChoice === 'read_memories' && ai_.recallMs) await new Promise((r) => setTimeout(r, ai_.recallMs));
      if (req.toolChoice === 'read_memories') return ai_.recall ? call({ speeches: [{ a_character: 'Brida', b_old_thing: '', c_to_remember: '', ...ai_.recall() }] }) : base;
      if (req.toolChoice === 'judge_offers') {
        if (ai_.replyMs) await new Promise((r) => setTimeout(r, ai_.replyMs));
        return ai_.reply ? call({ offers: [{ a_character: 'Brida', b_reply: '', c_payment: ai_.reply === 'recusada' ? 'com_quem_ofereceu' : 'com_a_outra_pessoa', c_request: ai_.reply === 'em_aberto' ? 'ainda_nao_respondeu' : ai_.reply === 'recusada' ? 'negou' : 'atendeu', d_gets: ai_.gets ?? '', e_gets_is: ai_.getsIs ?? 'objeto_na_mao' }] }) : base;
      }
      if (req.toolChoice === 'direct_scene') return call({ a_rules: (ai_.rules?.() ?? []).map(([tool, args]) => ({ tool, args })), beats: [{ cause: 'mundo', text: 'A areia range.' }], hook: 'A luta segue.', ...ai_.brief?.() });
      // A conferência lenta: falha dentro do prazo da cena e responde depois dela.
      if (ai_.late && req.toolChoice === 'report_narrated_changes' && reads++ % 2 === 0) throw new Error('prazo');
      if (req.toolChoice === 'report_narrated_changes') return call({ changes: [], actors: [], rolls: [], early: [], untold: [], ...ai_.read?.() });
      if (req.toolChoice) return call(req.toolChoice === 'update_backstage' ? ai_.after?.() ?? {} : {});
      if (!req.messages[0].content.startsWith('Você é o NARRADOR')) return { ...base, text: '[]' };
      told.push(req.messages.at(-1)!.content);
      return { ...base, text: ai_.story?.() ?? 'A areia range sob as botas de Brida e Teodoro, e o vento apaga a lanterna.' };
    },
  });
  const hero = (name: string) => world.findCharacter(id, name)!;
  const act = (who: string, content: string) => db.addEvent({ campaignId: id, type: 'player_action', visibility: 'public', actorName: who, targetPlayerId: undefined, content });
  return { id, ai, world, hero, act, players, told, pending: () => db.listPendingDiceRequests(id).filter((r) => !r.resolved), foes: () => db.getTacticalMap(id)!.tokens.filter((t) => !t.characterId), turn: () => ai.runGMTurn(id) };
}
const judged = (who: string, b_kind: string, extra: Row = {}): Row => ({ a_character: who, b_kind, c_body: '', d_harm: 'none', e_fall_meters: 0, f_gold_spent: 0, g_item_lost: '', h_opposed: '', k_can_fail: true, ...extra });
const wound = (character: string, hitBy: string, evidence: string): Row => ({ a_status: 'concluido', b_nature: 'numero_da_ficha', c_wound: 'ferimento_novo', d_hit_by: hitBy, kind: 'damage', character, severity: 'severe', evidence });

/** A mesa na NVIDIA, com a falha que o teste mandar em cada etapa. */
const nvidia = (t: ReturnType<typeof table>, fail: (stage: string, nth: number) => string | undefined) => {
  const { customProviders: all } = t.ai as unknown as { customProviders: Map<string, { generate: (r: AIGenerateParams) => Promise<AIGenerateResult> }> };
  const mine = all.get('teste')!;
  const seen: Record<string, number> = {};
  all.set('nvidia', {
    name: 'nvidia',
    generate: async (r: AIGenerateParams) => {
      const stage = r.toolChoice ?? 'texto';
      seen[stage] = (seen[stage] ?? 0) + 1;
      const error = fail(stage, seen[stage]);
      if (error) throw new Error(error);
      return mine.generate(r);
    },
  } as never);
  db.updateAIConfig({ defaultProvider: 'nvidia' });
  return seen;
};
/** As pausas longas entre tentativas passam depressa, na mesma ordem. */
const hurry = () => {
  const real = globalThis.setTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((f: () => void, ms = 0) => real(f, ms >= 4000 ? ms / 50 : ms)) as never);
};

describe('Luta completa', () => {
  it('do primeiro golpe à vitória, cada um só perde a vida que o combate tirou', async () => {
    for (let game = 0; game < 12; game++) {
      const striking = { hero: 'Brida', foe: 'Guarda A', enemies: false };
      const text = () => (striking.enemies ? `O ${striking.foe} acerta ${striking.hero} no ombro.` : `${striking.hero} crava a lâmina na coxa do ${striking.foe}.`);
      const t = table({
        // O Mestre repete o mesmo golpe por outro caminho, e a conferência troca quem bateu por quem apanhou.
        rules: () => {
          const { hero, foe, enemies } = striking;
          return enemies
            ? [['apply_consequences', { cause: `${foe} ataca ${hero} e acerta`, effects: [{ who: hero, what: 'hp', change: 'lose', amount: 4, by: foe }] }], ['resolve_attack', { attackerName: foe, targetName: hero }]]
            : [['apply_consequences', { cause: 'Brida e Teodoro ferem o guarda', effects: ['Brida', 'Teodoro'].map((who) => ({ who, what: 'hp', change: 'lose', amount: 5 })) }]];
        },
        story: text,
        read: () => ({ changes: [wound(striking.hero, striking.enemies ? striking.foe : striking.hero, text())] }),
      });
      t.world.startCombat({ campaignId: t.id, mapTitle: 'Praia', enemies: [{ name: 'Guarda A', hp: 12, defense: 8 }, { name: 'Guarda B', hp: 12, defense: 8 }] });
      const start = Object.fromEntries(['Brida', 'Teodoro'].map((n) => [n, t.hero(n).hpCurrent]));
      const taken: Record<string, number> = { Brida: 0, Teodoro: 0 };
      const resolve = t.world.resolveCombatAttack.bind(t.world);
      const blows: string[] = [];
      vi.spyOn(t.world, 'resolveCombatAttack').mockImplementation((p) => {
        const res = resolve(p);
        if (res.ok) blows.push(p.attackerName);
        if (res.hit && p.targetName in taken) taken[p.targetName] += res.damage ?? 0;
        return res;
      });
      for (let i = 0; i < 80 && db.getCombat(t.id)?.active; i++) {
        const fight = db.getCombat(t.id)!;
        const now = fight.initiativeOrder[fight.currentTurnIndex];
        const up = t.foes().filter((f) => f.hpCurrent > 0);
        blows.length = 0;
        striking.enemies = now.kind === 'enemy';
        if (striking.enemies) Object.assign(striking, { foe: now.name, hero: ['Brida', 'Teodoro'].find((n) => t.hero(n).hpCurrent > 0)! });
        else {
          Object.assign(striking, { hero: now.name, foe: up[0].name });
          t.world.resolveCombatAttack({ campaignId: t.id, attackerName: now.name, targetName: up[0].name });
        }
        await t.turn();
        expect(blows.filter((b) => b === now.name).length, 'um golpe por vez').toBeLessThanOrEqual(1);
        for (const n of ['Brida', 'Teodoro']) {
          // Sangramento de quem caiu é regra à parte; aqui todos continuam de pé ou a luta acaba.
          if (t.hero(n).hpCurrent > 0) expect(t.hero(n).hpCurrent, `${n} na rodada ${fight.round}`).toBe(start[n] - taken[n]);
        }
        if (db.getCombat(t.id)?.active) t.world.nextCombatTurn(t.id);
      }
      expect(db.getCombat(t.id)?.active ?? false).toBe(false);
      const end = db.listStoryEvents(t.id, 400).filter((e) => e.metadata?.card === 'fight');
      expect(end).toHaveLength(1);
      if (/Vitória/.test(end[0].content)) expect(t.foes().every((f) => f.hpCurrent <= 0)).toBe(true);
      await t.turn();
      if (game < 11) db.close();
    }
  });

  it('o ataque que abre a luta pede um dado só, e acertar fere o inimigo', async () => {
    const t = table({
      judge: () => [judged('Brida', 'ataca', { h_opposed: 'Guarda', d_harm: 'moderate' })],
      rules: () => [['request_roll', { targetCharacterName: 'Brida', reason: 'Golpear o guarda', dc: 13 }]],
    });
    const life = t.hero('Brida').hpCurrent;
    t.act('Brida', 'Golpeio o guarda com a espada');
    await t.turn();
    // Sem isto o guarda ganha a iniciativa em algumas partidas, e a vez dele traz um golpe legítimo.
    db.saveCombat(t.id, { ...db.getCombat(t.id)!, currentTurnIndex: db.getCombat(t.id)!.initiativeOrder.findIndex((e) => e.name === 'Brida') });
    expect(t.pending()).toHaveLength(1);
    expect(t.pending()[0].attack?.targetName).toBe('Guarda');
    const { result } = t.world.executePlayerRoll({ campaignId: t.id, playerId: t.players.Brida, requestId: t.pending()[0].id });
    const [foe] = t.foes();
    if (result.degree === 'success' || result.degree === 'critical_success') expect(foe.hpCurrent).toBeLessThan(foe.hpMax);
    await t.turn();
    expect(t.pending()).toHaveLength(0);
    expect(t.hero('Brida').hpCurrent).toBe(life);
  });

  it('o inimigo que já golpeou nesta rodada não golpeia de novo na cena seguinte', async () => {
    const t = table({ rules: () => [['resolve_attack', { attackerName: 'Guarda', targetName: 'Brida' }]] });
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Ponte', enemies: [{ name: 'Guarda', hp: 30 }] });
    const blows = () => db.listStoryEvents(t.id, 100).filter((e) => e.content.startsWith('Guarda atacou')).length;
    const order = db.getCombat(t.id)!.initiativeOrder;
    db.saveCombat(t.id, { ...db.getCombat(t.id)!, currentTurnIndex: order.findIndex((e) => e.name === 'Guarda') });
    await t.turn();
    await t.turn();
    expect(blows()).toBe(1);
    for (const _ of order) t.world.nextCombatTurn(t.id);
    await t.turn();
    expect(blows()).toBe(2);
  });

  it('o lugar ainda fere no meio da luta, e quem está de pé é dito ao narrador', async () => {
    const t = table({ rules: () => [['apply_consequences', { cause: 'A escada cede', effects: [{ who: 'Brida', what: 'hp', change: 'lose', amount: 3, by: 'ambiente' }] }]] });
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Praia', enemies: [{ name: 'Guarda', hp: 12, defense: 8 }] });
    const life = t.hero('Brida').hpCurrent;
    await t.turn();
    expect(t.hero('Brida').hpCurrent).toBe(life - 3);
    expect(t.told.at(-1)).toContain('Guarda está de pé');
  });
});

describe('Cada coisa vale uma vez', () => {
  it('a falha do dado já feriu: o Mestre não fere de novo', async () => {
    const t = table({ rules: () => [['apply_consequences', { cause: 'O vidro corta', effects: [{ who: 'Brida', what: 'hp', change: 'lose', intensity: 'minor', by: 'ambiente' }, { who: 'Brida', what: 'item', change: 'gain', name: 'Caco de espelho', nature: 'coisa_que_se_guarda' }] }]] });
    t.world.applyConsequences({ campaignId: t.id, cause: 'Falha', effects: [{ who: 'Brida', what: 'hp', change: 'lose', amount: 2 }] });
    const life = t.hero('Brida').hpCurrent;
    await t.turn();
    expect(t.hero('Brida').hpCurrent).toBe(life);
    expect(t.hero('Brida').inventory.map((i) => i.name)).toContain('Caco de espelho');
  });

  it('o jogador diz quanto paga, e é isso que sai, cena após cena', async () => {
    let asks = 5;
    const pay = (amount: number): Tool => ['apply_consequences', { cause: 'Pagamento', effects: [{ who: 'Brida', what: 'gold', change: 'lose', amount }] }];
    const t = table({
      judge: () => [judged('Brida', 'faz', { f_gold_spent: 5, k_can_fail: false })],
      rules: () => (asks === 5 ? [pay(5), pay(5)] : [pay(10)]),
      story: () => 'Brida deixa as moedas na mão de Iracema, e o vento leva a resposta.',
      read: () => ({ changes: [{ a_status: 'concluido', b_nature: 'numero_da_ficha', c_wound: 'nenhum_ferimento', kind: 'gold_spend', character: 'Brida', amount: 5, evidence: 'Brida deixa as moedas na mão de Iracema' }] }),
    });
    const gold = t.hero('Brida').gold;
    t.act('Brida', 'Dou cinco moedas a Iracema');
    await t.turn();
    expect(t.hero('Brida').gold).toBe(gold - 5);
    asks = 10;
    t.act('Brida', 'Dou mais cinco moedas a Iracema');
    await t.turn();
    expect(t.hero('Brida').gold).toBe(gold - 10);
  });

  it('pagamento recusado em cena volta para quem pagou', async () => {
    const t = table({
      judge: () => [judged('Brida', 'faz', { f_gold_spent: 5, k_can_fail: false })],
      story: () => 'Anselmo empurra as moedas de volta para Brida e vira o rosto para o mar.',
      read: () => ({ undone: [{ number: 1, evidence: 'Anselmo empurra as moedas de volta' }] }),
    });
    const gold = t.hero('Brida').gold;
    t.act('Brida', 'Dou cinco moedas a Anselmo');
    await t.turn();
    expect(t.hero('Brida').gold).toBe(gold);
  });
});

describe('Itens que trocam de mãos', () => {
  const potion = (t: ReturnType<typeof table>, who: string) => t.hero(who).inventory.filter((i) => /Poção/.test(i.name)).reduce((n, i) => n + i.quantity, 0);
  const give = async (effect: Row | undefined, read?: Row) => {
    const t = table({ rules: () => (effect ? [['apply_consequences', { cause: 'Entrega', effects: [effect] }]] : []), story: () => 'Brida passa a poção para Teodoro sem dizer nada, e ele a guarda no cinto.', read: () => read ?? {} });
    db.saveCharacter({ ...t.hero('Teodoro'), inventory: t.hero('Teodoro').inventory.filter((i) => !/Poção/.test(i.name)) });
    const had = potion(t, 'Brida');
    expect(had).toBeGreaterThan(0);
    t.act('Brida', 'Dou minha poção a Teodoro');
    await t.turn();
    expect([potion(t, 'Brida'), potion(t, 'Teodoro')]).toEqual([had - 1, 1]);
  };
  it('a poção chega ao colega, seja qual for o jeito de pedir', async () => {
    await give({ who: 'Brida', what: 'item', change: 'lose', name: 'Poção', to: 'Teodoro' });
    db.close();
    await give({ who: 'Teodoro', what: 'item', change: 'lose', name: 'Poção', to: 'Teodoro' });
    db.close();
    await give(undefined, { changes: [{ a_status: 'concluido', b_nature: 'coisa_que_se_guarda', c_wound: 'nenhum_ferimento', kind: 'give', character: 'Brida', item: 'poção', evidence: 'Brida passa a poção para Teodoro' }] });
  });

  it('jogar fora a adaga tira as Adagas Gêmeas, sem dado e sem luta', async () => {
    const t = table({ judge: () => [judged('Brida', 'ataca', { g_item_lost: 'adaga', k_can_fail: false })], rules: () => [['request_roll', { targetCharacterName: 'Brida', reason: 'Arremessar', dc: 13 }]] });
    t.world.applyConsequences({ campaignId: t.id, effects: [{ who: 'Brida', what: 'item', change: 'gain', name: 'Adagas Gêmeas' }] });
    db.addEvent({ campaignId: t.id, type: 'narration', visibility: 'public', content: 'O mar bate nas pedras.' });
    t.act('Brida', 'Jogo minha adaga no mar');
    await t.turn();
    expect(t.hero('Brida').inventory.map((i) => i.name)).not.toContain('Adagas Gêmeas');
    expect(t.pending()).toHaveLength(0);
    expect(db.getCombat(t.id)?.active ?? false).toBe(false);
  });
});

it('o que qualquer pessoa consegue não pede dado, e a cena conta como feito', async () => {
  const t = table({ judge: () => [judged('Teodoro', 'faz', { k_can_fail: false })], rules: () => [['request_roll', { targetCharacterName: 'Teodoro', reason: 'Ficar pronto', dc: 13 }]] });
  t.act('Teodoro', 'Fico pronto ao lado de Brida');
  await t.turn();
  expect(t.pending()).toHaveLength(0);
  expect(t.told.at(-1)).toContain('Teodoro consegue, sem dificuldade');
});

it('instrução ao narrador não aparece na cena', async () => {
  const t = table({ rules: () => [['request_roll', { targetCharacterName: 'Brida', reason: 'Forçar a porta', dc: 13 }]], story: () => 'Brida firma o ombro contra a madeira úmida da porta. O leitor ainda não sabe se dará certo. A maresia entra pelas frestas.' });
  t.act('Brida', 'Forço a porta');
  const { narrationEvent } = await t.turn();
  expect(narrationEvent!.content).toBe('Brida firma o ombro contra a madeira úmida da porta. A maresia entra pelas frestas.');
});

it('procurar pistas e segurar alguém continuam no dado, mesmo que o árbitro ache fácil', async () => {
  for (const [kind, text] of [['procura', 'Examino o píer atrás de pegadas'], ['faz', 'Seguro Iracema pelo braço']]) {
    const t = table({ judge: () => [judged('Brida', kind, { k_can_fail: false })], rules: () => [['request_roll', { targetCharacterName: 'Brida', reason: 'Tentar', dc: 13 }]] });
    t.world.upsertNPC({ campaignId: t.id, name: 'Iracema', role: 'faroleira', publicSummary: 'Mulher de capa azul.' });
    t.act('Brida', text);
    await t.turn();
    expect(t.pending(), text).toHaveLength(1);
    db.close();
  }
  db = new GameDatabase(':memory:');
});

describe('O que a mesa de verdade mostrou', () => {
  const guard = (hp = 14) => ({ mapTitle: 'Ponte', enemies: [{ name: 'Guarda', hp, defense: 5 }] });
  const lives = (t: ReturnType<typeof table>) => ['Brida', 'Teodoro'].map((n) => t.hero(n).hpCurrent);

  for (const late of [false, true]) {
    it(`golpe de herói anotado como do ambiente não fere ninguém do grupo${late ? ', nem com a conferência depois do fim da luta' : ''}`, async () => {
      const said = 'As duas adagas de Teodoro cravam no guarda, que desaba nas tábuas molhadas.';
      const t = table({ late, story: () => said, read: () => ({ changes: ['ambiente', '', 'Guarda', 'Teodoro'].map((by) => wound('Teodoro', by, 'As duas adagas de Teodoro cravam no guarda')) }) });
      t.world.startCombat({ campaignId: t.id, ...guard() });
      const life = lives(t);
      for (let i = 0; i < 200 && db.getCombat(t.id)?.active; i++) {
        const fight = db.getCombat(t.id)!;
        if (fight.initiativeOrder[fight.currentTurnIndex].name === 'Teodoro') t.world.resolveCombatAttack({ campaignId: t.id, attackerName: 'Teodoro', targetName: 'Guarda' });
        if (db.getCombat(t.id)?.active) t.world.nextCombatTurn(t.id);
      }
      expect(db.getCombat(t.id)?.active ?? false).toBe(false);
      const { narrationEvent } = await t.turn();
      await t.ai.backstageDone(t.id);
      expect(lives(t)).toEqual(life);
      // A vitória é contada, sem o aviso genérico.
      expect(narrationEvent!.content).toBe(said);
    });
  }

  it('na cena que abre a luta, o Mestre não fere quem atacou', async () => {
    const t = table({
      judge: () => ['Brida', 'Teodoro'].map((n) => judged(n, 'ataca', { h_opposed: 'Guarda' })),
      rules: () => [['apply_consequences', { cause: 'Brida saca a espada longa e golpeia o guarda', effects: ['Brida', 'Teodoro'].map((who) => ({ who, what: 'hp', change: 'lose', intensity: 'minor', by: 'ambiente' })) }]],
    });
    const life = lives(t);
    t.act('Brida', 'Golpeio o guarda');
    t.act('Teodoro', 'Cravo as adagas no guarda');
    await t.turn();
    expect(lives(t)).toEqual(life);
    expect(t.pending()).toHaveLength(2);
  });

  it('depois do dado, o Mestre não abre outro teste, não fere o inimigo por fora nem encerra a luta com ele de pé', async () => {
    const t = table({ rules: () => [
      ['request_roll', { targetCharacterName: 'Brida', reason: 'Fugir da ponte', dc: 13 }],
      ['apply_consequences', { cause: 'O guarda sangra', effects: [{ who: 'Guarda', what: 'hp', change: 'lose', amount: 6, by: 'ambiente' }] }],
      ['end_combat', { summary: 'O guarda morre' }],
    ] });
    t.world.startCombat({ campaignId: t.id, ...guard(30) });
    const fight = db.getCombat(t.id)!;
    db.saveCombat(t.id, { ...fight, currentTurnIndex: fight.initiativeOrder.findIndex((e) => e.name === 'Teodoro') });
    const req = t.world.resolveCombatAttack({ campaignId: t.id, attackerName: 'Teodoro', targetName: 'Guarda' });
    for (const r of t.pending()) t.world.executePlayerRoll({ campaignId: t.id, playerId: t.players.Teodoro, requestId: r.id });
    expect(req.ok).toBe(true);
    const foe = t.foes()[0].hpCurrent;
    await t.turn();
    expect(t.foes()[0].hpCurrent).toBe(foe);
    expect(db.getCombat(t.id)?.active).toBe(true);
    expect(t.pending()).toHaveLength(0);
  });

  it('o inimigo que foge encerra a luta', async () => {
    const t = table({ rules: () => [['end_combat', { how: 'fuga' }]] });
    t.world.startCombat({ campaignId: t.id, ...guard() });
    await t.turn();
    expect(db.getCombat(t.id)?.active).toBe(false);
  });

  it('pagamento recusado: nem sai, se o Mestre avisa, e volta mesmo com a conferência atrasada', async () => {
    for (const late of [false, true]) {
      const t = table({
        late,
        judge: () => [judged('Brida', 'faz', { f_gold_spent: 5, k_can_fail: false })],
        rules: () => [['apply_consequences', { cause: 'Pagamento', effects: [{ who: 'Brida', what: 'gold', change: 'lose', amount: 5 }] }]],
        brief: () => (late ? {} : { deal: 'recusada' }),
        story: () => 'Anselmo empurra as moedas de volta para Brida e vira o rosto para o mar.',
        read: () => (late ? { undone: [{ number: 1, evidence: 'Anselmo empurra as moedas de volta' }] } : {}),
      });
      const gold = t.hero('Brida').gold;
      t.act('Brida', 'Dou cinco moedas a Anselmo');
      await t.turn();
      await t.ai.backstageDone(t.id);
      expect(t.hero('Brida').gold, String(late)).toBe(gold);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('o árbitro entrega o item a quem o jogador disse, e moeda nunca vira objeto', async () => {
    const t = table({
      judge: () => [judged('Brida', 'faz', { g_item_lost: 'Poção', k_can_fail: false })],
      story: () => 'Brida põe a poção na mão de Teodoro. As moedas tilintam no bolso dela.',
      read: () => ({ changes: [{ a_status: 'concluido', b_nature: 'coisa_que_se_guarda', c_wound: 'nenhum_ferimento', kind: 'purchase', character: 'Brida', item: 'moedas', quantity: 5, amount: 5, evidence: 'As moedas tilintam no bolso dela' }] }),
    });
    const count = (who: string) => t.hero(who).inventory.filter((i) => /Poção/.test(i.name)).reduce((n, i) => n + i.quantity, 0);
    const had = [count('Brida'), count('Teodoro')];
    const gold = t.hero('Brida').gold;
    t.act('Brida', 'Entrego minha poção a Teodoro');
    await t.turn();
    expect([count('Brida'), count('Teodoro')]).toEqual([had[0] - 1, had[1] + 1]);
    expect(t.hero('Brida').gold).toBe(gold);
    t.world.applyConsequences({ campaignId: t.id, effects: [{ who: 'Brida', what: 'item', change: 'gain', name: 'moedas de ouro', amount: 3 }, { who: 'Brida', what: 'item', change: 'gain', name: 'Adagas Gêmeas' }] });
    expect(t.hero('Brida').gold).toBe(gold + 3);
    expect(t.hero('Brida').inventory.some((i) => /moeda/i.test(i.name))).toBe(false);
    expect(t.world.applyConsequences({ campaignId: t.id, effects: [{ who: 'Brida', what: 'item', change: 'lose', name: 'Adaga Gêmea (x1)' }] }).ok).toBe(true);
  });

  it('número da ficha não entra na cena, e a resposta da conferência fica no diário', async () => {
    const t = table({
      rules: () => [['apply_consequences', { cause: 'A brasa queima', effects: [{ who: 'Brida', what: 'hp', change: 'lose', amount: 8 }] }]],
      story: () => 'A brasa chia na palma de Brida, e a pele se abre. HP -8 (12/20). Cinco pontos de vida se perdem. O cheiro toma a sala.',
      read: () => ({ changes: [] }),
    });
    const { narrationEvent } = await t.turn();
    expect(narrationEvent!.content).toBe('A brasa chia na palma de Brida, e a pele se abre. O cheiro toma a sala.');
    expect(t.told.at(-1)).not.toMatch(/HP -|\/20/);
    await t.ai.backstageDone(t.id);
    expect(db.listTurnTraces(t.id)[0].steps.find((s) => s.stage === 'conferencia')?.text).toContain('changes');
  });
});

it('quem agarra a brasa se queima sem dado, e segurar alguém que resiste pede um', async () => {
  const burn = table({ judge: () => [judged('Brida', 'faz', { d_harm: 'minor', k_can_fail: false })], rules: () => [['request_roll', { targetCharacterName: 'Brida', reason: 'Aguentar', dc: 10 }]] });
  burn.world.upsertNPC({ campaignId: burn.id, name: 'Tobias', role: 'guarda', publicSummary: 'Guarda seco.' });
  const life = burn.hero('Brida').hpCurrent;
  burn.act('Brida', 'Agarro a brasa para provar coragem a Tobias');
  await burn.turn();
  expect(burn.pending()).toHaveLength(0);
  expect(burn.hero('Brida').hpCurrent).toBeLessThan(life);
  db.close();
  const hold = table({ judge: () => [judged('Brida', 'segurar', { h_opposed: 'Aldric', k_can_fail: false })] });
  hold.act('Brida', 'Seguro Aldric pelo braço');
  await hold.turn();
  expect(hold.pending()).toHaveLength(1);
});

describe('Terceira medição na mesa de verdade', () => {
  const gives = (who: string, what: string, change: string, extra: Row = {}): Row => ({ who, what, change, ...extra });
  const potions = (t: ReturnType<typeof table>, who: string) => t.hero(who).inventory.filter((i) => /poção/i.test(i.name)).reduce((n, i) => n + i.quantity, 0);
  const sheet = (effects: Row[], cause = 'Cena'): Tool => ['apply_consequences', { cause, effects }];

  it('a entrega contada dos dois lados vale uma vez, junta ou separada', async () => {
    const lose = gives('Brida', 'item', 'lose', { name: 'Poção de Cura Menor', to: 'Teodoro' });
    const gain = gives('Teodoro', 'item', 'gain', { name: 'poção de cura' });
    for (const rules of [[sheet([lose, gain])], [sheet([lose]), sheet([gain])], [sheet([gain]), sheet([lose])]]) {
      const t = table({ rules: () => rules });
      const had = [potions(t, 'Brida'), potions(t, 'Teodoro')];
      t.act('Brida', 'Entrego minha poção a Teodoro');
      await t.turn();
      expect(potions(t, 'Brida') + potions(t, 'Teodoro'), JSON.stringify(rules)).toBe(had[0] + had[1]);
      expect(potions(t, 'Brida')).toBe(had[0] - 1);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('a recusa aparece como pagamento não concluído, e as moedas voltam', async () => {
    const t = table({
      judge: () => [judged('Brida', 'faz', { f_gold_spent: 5, k_can_fail: false })],
      story: () => 'Iracema fecha os dedos de Brida sobre as moedas e balança a cabeça em silêncio.',
      read: () => ({ changes: [{ a_status: 'nao_concluido', b_nature: 'numero_da_ficha', c_wound: 'nenhum_ferimento', kind: 'gold_spend', character: 'Brida', evidence: 'Iracema fecha os dedos de Brida sobre as moedas' }] }),
    });
    const gold = t.hero('Brida').gold;
    t.act('Brida', 'Ofereço cinco moedas a Iracema');
    await t.turn();
    expect(t.hero('Brida').gold).toBe(gold);
  });

  it('o pagamento a alguém do mundo não cai no bolso do colega', async () => {
    const t = table({ rules: () => [sheet([gives('Brida', 'gold', 'lose', { amount: 5, to: 'Teodoro' })])] });
    const gold = [t.hero('Brida').gold, t.hero('Teodoro').gold];
    t.act('Brida', 'Pago cinco moedas a Iracema');
    await t.turn();
    expect([t.hero('Brida').gold, t.hero('Teodoro').gold]).toEqual([gold[0] - 5, gold[1]]);
  });

  it('erguer a própria lanterna não cria outra', async () => {
    const t = table({ rules: () => [sheet([gives('Brida', 'item', 'gain', { name: 'Lanterna', nature: 'coisa_que_se_guarda' })])] });
    t.world.applyConsequences({ campaignId: t.id, effects: [{ who: 'Brida', what: 'item', change: 'gain', name: 'Lanterna' }] });
    t.act('Brida', 'Ergo minha lanterna');
    await t.turn();
    expect(t.hero('Brida').inventory.find((i) => i.name === 'Lanterna')?.quantity).toBe(1);
  });

  it('explorar custa pouco: falhar já teve seu preço, e a causa diz quem escorregou', async () => {
    const harm = (who: string, cause: string) => sheet([gives(who, 'hp', 'lose', { amount: 6, by: 'ambiente' })], cause);
    const t = table({ judge: () => [judged('Teodoro', 'procura'), judged('Brida', 'faz')], rules: () => [harm('Brida', 'Teodoro escorrega nas tábuas')] });
    const life = ['Brida', 'Teodoro'].map((n) => t.hero(n).hpCurrent);
    t.act('Brida', 'Sigo adiante');
    t.act('Teodoro', 'Procuro pegadas');
    await t.turn();
    expect(['Brida', 'Teodoro'].map((n) => t.hero(n).hpCurrent)).toEqual([life[0], life[1] - 2]);
    db.close();

    const u = table({ rules: () => [harm('Brida', 'Brida escorrega')] });
    db.addEvent({ campaignId: u.id, type: 'roll_result', visibility: 'public', actorName: 'Brida', content: 'Brida rolou.', metadata: { degree: 'failure', reason: 'Procurar pegadas' } });
    const full = u.hero('Brida').hpCurrent;
    await u.turn();
    expect(u.hero('Brida').hpCurrent).toBe(full);
  });

  it('porta trancada pede um teste e não abre luta', async () => {
    const t = table({ judge: () => [judged('Brida', 'ataca', { h_opposed: 'porta trancada', h_opposed_is: 'coisa' })], rules: () => [['resolve_attack', { attackerName: 'Brida', targetName: 'porta trancada' }]] });
    t.act('Brida', 'Arrombo a porta com o ombro');
    await t.turn();
    expect(db.getCombat(t.id)?.active ?? false).toBe(false);
    expect(t.pending()).toHaveLength(1);
    expect(t.pending()[0].attack).toBeUndefined();
  });

  it('"o guarda" é o Guarda hostil, e com ele de pé a luta não acaba por ordem do Mestre', async () => {
    const t = table({ rules: () => [['resolve_attack', { attackerName: 'Brida', targetName: 'o guarda' }], ['end_combat', { how: 'derrotados' }]] });
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Porto', enemies: [{ name: 'Guarda hostil', hp: 14 }] });
    db.saveCombat(t.id, { ...db.getCombat(t.id)!, currentTurnIndex: db.getCombat(t.id)!.initiativeOrder.findIndex((e) => e.name === 'Brida') });
    t.act('Brida', 'Golpeio o guarda');
    await t.ai.runGMTurn(t.id, 'Turno de Brida.');
    expect(t.pending()[0]?.attack?.targetName).toBe('Guarda hostil');
    expect(db.getCombat(t.id)?.active).toBe(true);
    await t.ai.runGMTurn(t.id, `${SCENE_CUT} A mesa pediu para mudar de assunto.`);
    expect(db.getCombat(t.id)?.active).toBe(false);
  });

  it('a fala que perde uma frase continua entre aspas', () => {
    db = new GameDatabase(':memory:');
    const text = '"Ladrões! Não levem o selo! Fora daqui!", grita o guarda. A maré sobe.';
    expect(sentences('"Parem!", grita ele. A maré sobe.')).toEqual(['"Parem!", grita ele.', 'A maré sobe.']);
    expect(dropSentences(text, ['Não levem o selo!'])).toBe('"Ladrões! Fora daqui!", grita o guarda. A maré sobe.');
    expect(dropSentences(text, ['"Ladrões!'])).toBe('"Não levem o selo! Fora daqui!", grita o guarda. A maré sobe.');
    expect(dropSentences(text, ['Fora daqui!", grita o guarda.'])).toBe('"Ladrões! Não levem o selo!" A maré sobe.');
    expect(repeatedSentences('"Não levem o selo!" O vento muda.', ['O guarda cospe. "Não levem o selo!"'])).toHaveLength(1);
  });
});

describe('Quarta medição na mesa de verdade', () => {
  const pay = (amount = 5, more: Row[] = []): Tool => ['apply_consequences', { cause: 'Pagamento', effects: [{ who: 'Brida', what: 'gold', change: 'lose', amount }, ...more] }];
  const rope = { who: 'Brida', what: 'item', change: 'gain', name: 'Corda', nature: 'coisa_que_se_guarda' };

  it('sem resposta do Mestre sobre a oferta, quem lê o roteiro decide, e a cobrança espera', async () => {
    for (const [reply, paid] of [['recusada', 0], ['em_aberto', 0], ['aceita', 5]] as const) {
      for (const byMaster of [true, false]) {
        const t = table({ reply, judge: () => [judged('Brida', 'faz', { f_gold_spent: 5, e_fall_meters: 5, d_harm: 'severe' })], rules: () => (byMaster ? [pay(5, [rope])] : []), brief: () => ({ deal: 'sem_oferta' }) });
        const { gold, hpCurrent } = t.hero('Brida');
        t.act('Brida', 'Ofereço cinco moedas a Iracema se ela se jogar no mar');
        await t.turn();
        const now = t.hero('Brida');
        expect(gold - now.gold, `${reply} ${byMaster}`).toBe(paid);
        expect(now.inventory.some((i) => i.name === 'Corda')).toBe(byMaster && paid > 0);
        expect([now.hpCurrent, now.conditions]).toEqual([hpCurrent, []]);
        expect(t.told.at(-1)).toContain('Brida oferece 5 moedas');
        db.close();
      }
    }
    db = new GameDatabase(':memory:');
  });

  it('sem dinheiro, a recusa já chega ao narrador', async () => {
    const t = table({ judge: () => [judged('Brida', 'faz', { f_gold_spent: 500 })], rules: () => [pay(500)] });
    const { gold } = t.hero('Brida');
    t.act('Brida', 'Compro o farol por 500 moedas');
    await t.turn();
    expect(t.hero('Brida').gold).toBe(gold);
    expect(t.told.at(-1)).toContain('NÃO ACONTECEU');
  });

  it('quem não agiu não foge, não rola e não ataca; golpe só existe quando o combate o resolve', async () => {
    const t = table({
      rules: () => [
        ['request_roll', { targetCharacterName: 'Teodoro', reason: 'Fugir da ponte', dc: 13, failHarm: 'minor' }],
        ['resolve_attack', { attackerName: 'Teodoro', targetName: 'Guarda' }],
        ['update_tactical_map', { tokenName: 'Guarda', hpDelta: -2 }],
      ],
      brief: () => ({ beats: [{ cause: 'Teodoro', text: 'Teodoro corre para fora da ponte.' }, { cause: 'mundo', text: 'A ponte balança.' }] }),
    });
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Ponte', enemies: [{ name: 'Guarda', hp: 14 }] });
    db.saveCombat(t.id, { ...db.getCombat(t.id)!, currentTurnIndex: db.getCombat(t.id)!.initiativeOrder.findIndex((e) => e.name === 'Brida') });
    t.act('Brida', 'Recuo um passo');
    await t.turn();
    expect(t.pending()).toHaveLength(0);
    expect(t.foes()[0].hpCurrent).toBe(14);
    expect(t.told.at(-1)).not.toContain('corre para fora');
    expect(t.told.at(-1)).toContain('A ponte balança');
  });

  it('o golpe do inimigo que errou chega ao narrador como erro, sem o acerto que o Mestre previu', async () => {
    const t = table({
      rules: () => [['resolve_attack', { attackerName: 'Guarda', targetName: 'Brida' }]],
      brief: () => ({ beats: [{ cause: 'mundo', text: 'O guarda acerta Brida na coxa.' }, { cause: 'mundo', text: 'A chuva aperta.' }] }),
    });
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Ponte', enemies: [{ name: 'Guarda', hp: 14 }] });
    db.saveCombat(t.id, { ...db.getCombat(t.id)!, currentTurnIndex: db.getCombat(t.id)!.initiativeOrder.findIndex((e) => e.name === 'Guarda') });
    await t.turn();
    expect(t.told.at(-1)).not.toContain('na coxa');
    expect(t.told.at(-1)).toMatch(/Guarda atacou Brida e (?:ERROU|ACERTOU)/);
    expect(t.told.at(-1)).not.toMatch(/d20|PV restante/);
  });

  it('obstáculo que pode dar errado pede dado, mesmo sem nome, e ficar parado não é condição', async () => {
    const t = table({
      judge: () => [judged('Brida', 'faz', { h_opposed_is: 'coisa' })],
      story: () => 'Brida encosta o ombro na madeira da porta. Teodoro fica parado, em silêncio, junto da escada.',
      read: () => ({ changes: ['Paralisado', 'Silêncio', 'Parado'].map((condition) => ({ a_status: 'concluido', b_nature: 'estado_que_atrapalha', c_wound: 'nenhum_ferimento', d_hit_by: 'ninguém', kind: 'condition_add', character: 'Teodoro', condition, evidence: 'Teodoro fica parado, em silêncio' })) }),
    });
    t.act('Brida', 'Arrombo a porta');
    await t.turn();
    expect(t.pending()).toHaveLength(1);
    expect(t.hero('Teodoro').conditions).toEqual([]);
  });
});

describe('Quinta medição na mesa de verdade', () => {
  const lose = (who: string, extra: Row = {}): Row => ({ who, what: 'hp', change: 'lose', amount: 4, by: 'ambiente', ...extra });
  const hit = (...effects: Row[]): Tool => ['apply_consequences', { cause: 'A cena', effects }];
  /** O dado é sorteado de verdade: aqui o resultado já entra pronto. */
  const wins = (t: ReturnType<typeof table>, reason: string) => {
    for (const r of t.pending()) db.saveDiceRequest({ ...r, resolved: true });
    db.addEvent({ campaignId: t.id, type: 'roll_result', visibility: 'public', actorName: 'Brida', content: `Brida rolou D20 para "${reason}": 18`, metadata: { degree: 'success', reason } });
  };

  it('quem vai rolar, ou já rolou, só paga o que o dado cobra: nem o Mestre nem a conferência ferem por cima', async () => {
    const t = table({
      judge: () => [judged('Brida', 'faz', { h_opposed: 'a porta', h_opposed_is: 'coisa' })],
      rules: () => [hit(lose('Brida'), { who: 'Brida', what: 'condition', change: 'gain', name: 'Tornozelo' })],
      story: () => 'Brida força a porta, e a madeira rasga o ombro dela.',
      late: true,
      read: () => ({ changes: [wound('Brida', 'ambiente', 'a madeira rasga o ombro dela')] }),
    });
    const life = t.hero('Brida').hpCurrent;
    t.act('Brida', 'Arrombo a porta');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.pending()).toHaveLength(1);
    expect([t.hero('Brida').hpCurrent, t.hero('Brida').conditions]).toEqual([life, []]);
    wins(t, 'Arrombar a porta');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect([t.hero('Brida').hpCurrent, t.hero('Brida').conditions]).toEqual([life, []]);
  });

  it('em luta, o lugar só fere o inimigo quando um jogador conseguiu isso no dado', async () => {
    const t = table({ rules: () => [hit(lose('o guarda'))] });
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Salão', enemies: [{ name: 'Guarda', hp: 14 }] });
    await t.turn();
    expect(t.foes()[0].hpCurrent).toBe(14);
    wins(t, 'Derrubar o lustre');
    await t.turn();
    expect(t.foes()[0].hpCurrent).toBe(10);
  });

  it('a cena não espera quem demora a ler a oferta, e a cobrança segue a resposta', async () => {
    for (const [reply, paid] of [['recusada', 0], ['aceita', 5]] as const) {
      const t = table({ reply, gets: 'corda', replyMs: 1200, judge: () => [judged('Brida', 'faz', { f_gold_spent: 5 })], brief: () => ({ deal: 'em_aberto' }) });
      const { gold } = t.hero('Brida');
      t.act('Brida', 'Compro uma corda por cinco moedas');
      const began = Date.now();
      await t.turn();
      expect(Date.now() - began).toBeLessThan(1000);
      expect(t.hero('Brida').gold).toBe(gold);
      await t.ai.backstageDone(t.id);
      expect(gold - t.hero('Brida').gold).toBe(paid);
      expect(t.hero('Brida').inventory.some((i) => i.name === 'corda')).toBe(paid > 0);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('informação comprada não vai para a mochila', async () => {
    const t = table({ reply: 'aceita', gets: 'informação sobre a luz', getsIs: 'informacao', judge: () => [judged('Brida', 'procura', { f_gold_spent: 5 })] });
    const { gold, inventory } = t.hero('Brida');
    t.act('Brida', 'Pago cinco moedas por informação sobre a luz');
    await t.turn();
    expect(t.hero('Brida').gold).toBe(gold - 5);
    expect(t.hero('Brida').inventory).toHaveLength(inventory.length);
  });

  it('sem leitura da oferta, só o texto pode cobrar, e uma vez', async () => {
    for (const taken of [true, false]) {
      const t = table({
        judge: () => [judged('Brida', 'faz', { f_gold_spent: 5 })],
        story: () => 'Iracema guarda as moedas de Brida no bolso.',
        read: () => ({ changes: taken ? [{ a_status: 'concluido', b_nature: 'numero_da_ficha', c_wound: 'nenhum_ferimento', kind: 'gold_spend', character: 'Brida', amount: 5, evidence: 'Iracema guarda as moedas de Brida' }] : [] }),
      });
      const { gold } = t.hero('Brida');
      t.act('Brida', 'Dou cinco moedas a Iracema');
      await t.turn();
      await t.ai.backstageDone(t.id);
      expect(gold - t.hero('Brida').gold).toBe(taken ? 5 : 0);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('quando uma paga, o colega não paga junto, nem com moeda anotada como objeto', async () => {
    const t = table({
      reply: 'aceita',
      judge: () => [judged('Brida', 'faz', { f_gold_spent: 5 }), judged('Teodoro', 'faz', { k_can_fail: false })],
      rules: () => [hit({ who: 'Brida', what: 'gold', change: 'lose', amount: 5 }, { who: 'Teodoro', what: 'item', change: 'lose', name: 'moeda de ouro' })],
    });
    const before = ['Brida', 'Teodoro'].map((n) => t.hero(n).gold);
    t.act('Brida', 'Dou cinco moedas a Iracema');
    t.act('Teodoro', 'Fico ao lado de Brida');
    await t.turn();
    expect(['Brida', 'Teodoro'].map((n, i) => before[i] - t.hero(n).gold)).toEqual([5, 0]);
  });
});

describe('Sexta medição na mesa de verdade', () => {
  const fight = (t: ReturnType<typeof table>, turn: string, enemies = [{ name: 'Guarda', hp: 14 }]) => {
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Ponte', enemies });
    db.saveCombat(t.id, { ...db.getCombat(t.id)!, currentTurnIndex: db.getCombat(t.id)!.initiativeOrder.findIndex((e) => e.name === turn) });
  };
  const blows = (id: string) => db.listStoryEvents(id, 100).filter((e) => e.content.startsWith('Guarda atacou'));

  it('na vez do inimigo ele ataca, mesmo que o Mestre só escreva o golpe, e o texto segue o resultado', async () => {
    const t = table({ brief: () => ({ beats: [{ cause: 'Guarda', text: 'O guarda corta o braço de Teodoro.' }, { cause: 'mundo', text: 'A chuva aperta.' }] }) });
    fight(t, 'Guarda');
    await t.ai.runGMTurn(t.id, `${ENEMY_TURN} É a vez de "Guarda".`);
    expect(blows(t.id)).toHaveLength(1);
    expect(blows(t.id)[0].content).toContain('Guarda atacou Teodoro');
    expect(t.told.at(-1)).not.toContain('corta o braço');
    expect(t.told.at(-1)).toMatch(/Guarda atacou Teodoro e (?:ERROU|ACERTOU)/);
  });

  it('quem se rende não ataca', async () => {
    const t = table({ rules: () => [['end_combat', { how: 'rendicao' }]] });
    fight(t, 'Guarda');
    await t.ai.runGMTurn(t.id, `${ENEMY_TURN} É a vez de "Guarda".`);
    expect(blows(t.id)).toHaveLength(0);
    expect(db.getCombat(t.id)!.active).toBe(false);
  });

  it('fora da vez dele, golpe de inimigo que não foi resolvido não chega ao narrador', async () => {
    const t = table({ brief: () => ({ beats: [{ cause: 'Guarda', text: 'O guarda abre o braço de Teodoro.' }, { cause: 'Brida', text: 'Brida recua até o poste.' }] }) });
    fight(t, 'Brida');
    t.act('Brida', 'Recuo até o poste');
    await t.turn();
    expect(t.told.at(-1)).not.toContain('abre o braço');
    expect(t.told.at(-1)).toContain('Brida recua');
  });

  it('sem ação declarada, a luta não rola dado por ninguém, e a conferência não fere inimigo', async () => {
    const t = table({
      rules: () => [['resolve_attack', { attackerName: 'Brida', targetName: 'Guarda' }], ['request_roll', { targetCharacterName: 'Teodoro', reason: 'Golpear', dc: 12 }]],
      story: () => 'O guarda secundário leva um corte fundo na perna.',
      read: () => ({ changes: [wound('Guarda', 'ambiente', 'leva um corte fundo na perna')] }),
    });
    fight(t, 'Brida');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.pending()).toHaveLength(0);
    expect(t.foes()[0].hpCurrent).toBe(14);
  });

  it('o golpe que derruba o último inimigo encerra a luta antes da cena', async () => {
    const t = table({ brief: () => ({ beats: [{ cause: 'Guarda', text: 'O guarda se levanta.' }] }) });
    fight(t, 'Brida');
    const map = db.getTacticalMap(t.id)!;
    db.saveTacticalMap(t.id, { ...map, tokens: map.tokens.map((x) => (x.characterId ? x : { ...x, hpCurrent: 0 })) });
    db.addEvent({ campaignId: t.id, type: 'roll_result', visibility: 'public', actorName: 'Brida', content: 'Brida atacou Guarda: Acertou.', metadata: { degree: 'success', reason: 'Atacar Guarda', attack: {}, registered: { toolName: 'resolve_attack', args: { attackerName: 'Brida', targetName: 'Guarda' } } } });
    await t.turn();
    expect(db.getCombat(t.id)!.active).toBe(false);
    expect(t.told.at(-1)).toContain('A luta ACABOU: Vitória');
    expect(t.told.at(-1)).not.toContain('se levanta');
  });

  it('com um inimigo só, qualquer jeito de falar dele serve de alvo', async () => {
    const t = table({
      judge: () => [judged('Brida', 'ataca', { h_opposed: 'a ameaça mais próxima' })],
      rules: () => [['request_roll', { targetCharacterName: 'Brida', reason: 'Golpear', dc: 12 }]],
    });
    fight(t, 'Brida');
    t.act('Brida', 'Ataco a ameaça mais próxima');
    await t.turn();
    expect(t.pending()[0]?.attack?.targetName).toBe('Guarda');
  });

  it('errar um golpe não deixa o herói abalado', async () => {
    const t = table({ rules: () => [['apply_consequences', { cause: 'O golpe errou', effects: [{ who: 'Brida', what: 'condition', change: 'gain', name: 'Abalado' }] }]] });
    fight(t, 'Brida');
    t.act('Brida', 'Respiro fundo');
    await t.turn();
    expect(t.hero('Brida').conditions).toEqual([]);
  });

  it('o Mestre marcou recusada, mas a cena responde: quem pagou pela informação paga', async () => {
    for (const [reply, paid] of [['aceita', 5], ['recusada', 0]] as const) {
      const t = table({ reply, getsIs: 'informacao', judge: () => [judged('Brida', 'procura', { f_gold_spent: 5 })], brief: () => ({ deal: 'recusada' }) });
      const { gold } = t.hero('Brida');
      t.act('Brida', 'Pago cinco moedas para saber da luz');
      await t.turn();
      expect(gold - t.hero('Brida').gold).toBe(paid);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('pedido negado junto de um pedido aceito não desfaz a venda', () => {
    db = new GameDatabase(':memory:');
    const brida = createCharacterFromInput({ campaignId: 'c', playerId: 'p', name: 'Brida', archetypeId: 'vanguard', race: 'Humano' });
    const offers = ['negou', 'atendeu'].map((c_request) => ({ a_character: 'Brida', b_reply: '', c_payment: 'com_a_outra_pessoa', c_request, d_gets: '', e_gets_is: 'nada' }));
    const res = { text: '', inputTokens: 1, outputTokens: 1, toolCalls: [{ id: 't', name: 'judge_offers', arguments: { offers } }] };
    expect(parseOffers(res, [brida], [])!.refused).toEqual([]);
  });
});

describe('Sétima medição na mesa de verdade', () => {
  const fight = (t: ReturnType<typeof table>, turn: string, name = 'Guarda') => {
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Ponte', enemies: [{ name, hp: 14 }] });
    db.saveCombat(t.id, { ...db.getCombat(t.id)!, currentTurnIndex: db.getCombat(t.id)!.initiativeOrder.findIndex((e) => e.name === turn) });
  };
  const sell = (amount: number): Tool => ['apply_consequences', { cause: 'compra da corda', effects: [{ who: 'Brida', what: 'gold', change: 'lose', amount }, { who: 'Brida', what: 'item', change: 'gain', name: 'Corda', nature: 'coisa_que_se_guarda' }] }];

  it('o Mestre marcou aceita, mas a cena recusa: nada é cobrado', async () => {
    const t = table({ reply: 'recusada', judge: () => [judged('Brida', 'faz', { f_gold_spent: 5 })], rules: () => [['apply_consequences', { cause: 'Pagamento', effects: [{ who: 'Brida', what: 'gold', change: 'lose', amount: 5 }] }]], brief: () => ({ deal: 'aceita' }) });
    const { gold } = t.hero('Brida');
    t.act('Brida', 'Dou cinco moedas para Iracema entregar o irmão');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').gold).toBe(gold);
  });

  it('a compra da cena anterior não volta quando ninguém fala dela', async () => {
    let price = 5;
    const t = table({ reply: 'aceita', judge: () => [judged('Brida', 'faz', { f_gold_spent: price === 5 ? 5 : 0 })], rules: () => [sell(price)] });
    const { gold } = t.hero('Brida');
    t.act('Brida', 'Compro a corda por cinco moedas');
    await t.turn();
    price = 2;
    t.act('Brida', 'Olho para o farol');
    await t.turn();
    expect(t.hero('Brida').gold).toBe(gold - 5);
    expect(t.hero('Brida').inventory.find((i) => i.name === 'Corda')?.quantity).toBe(1);
  });

  it('o Mestre esquece o dado do golpe ou chama o inimigo de outro nome: o dado abre do mesmo jeito', async () => {
    for (const rules of [() => [], () => [['resolve_attack', { attackerName: 'Brida', targetName: 'guarda mais hostil' }]] as Tool[]]) {
      const t = table({ rules, judge: () => [judged('Brida', 'ataca', { h_opposed: 'a ameaça mais próxima' })] });
      t.world.upsertNPC({ campaignId: t.id, name: 'Guarda mais hostil', role: 'guarda', publicSummary: '' });
      fight(t, 'Brida', 'O guarda');
      t.act('Brida', 'Ataco a ameaça mais próxima!');
      await t.turn();
      expect(t.pending().map((p) => p.attack?.targetName)).toEqual(['O guarda']);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('ninguém descansa sem pedir, golpe comum não gasta energia, e susto não vira condição', async () => {
    const t = table({
      judge: () => [judged('Brida', 'procura')],
      rules: () => [['rest', { kind: 'short' }], ['apply_consequences', { cause: 'Golpe', effects: [{ who: 'Brida', what: 'pe', change: 'lose', amount: 1 }, { who: 'Teodoro', what: 'condition', change: 'gain', name: 'Tenso' }] }]],
    });
    const brida = t.hero('Brida');
    db.saveCharacter({ ...brida, hpCurrent: 5 });
    fight(t, 'Brida');
    t.act('Brida', 'Olho em volta');
    await t.turn();
    t.world.endCombat(t.id);
    await t.turn();
    expect([t.hero('Brida').hpCurrent, t.hero('Brida').peCurrent, t.hero('Teodoro').conditions]).toEqual([5, brida.peCurrent, []]);
  });

  it('golpe de inimigo escrito na conta do herói também não chega ao narrador', async () => {
    const t = table({ brief: () => ({ beats: [{ cause: 'Teodoro', text: 'O guarda revida e atinge Teodoro.' }, { cause: 'Brida', text: 'Brida recua.' }] }) });
    fight(t, 'Brida');
    t.act('Brida', 'Recuo');
    await t.turn();
    expect(t.told.at(-1)).not.toContain('revida');
  });

  it('o que um NPC sabe só sai pela boca dele', async () => {
    const t = table({ brief: () => ({ npcs: [{ name: 'Iracema', cause: 'mundo', reaction: 'Ela sabe que Anselmo está vivo na Câmara da Maré. Ela aperta a lanterna.' }] }) });
    t.world.upsertNPC({ campaignId: t.id, name: 'Iracema', role: 'pescadora', publicSummary: '', knows: ['Anselmo está vivo na Câmara da Maré'] });
    t.act('Brida', 'Olho para Iracema');
    await t.turn();
    expect(t.told.at(-1)).not.toContain('Câmara da Maré');
  });
});

describe('Oitava medição na mesa de verdade', () => {
  const fight = (t: ReturnType<typeof table>, turn: string, names = ['Guarda']) => {
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Ponte', enemies: names.map((name) => ({ name, hp: 14 })) });
    db.saveCombat(t.id, { ...db.getCombat(t.id)!, currentTurnIndex: db.getCombat(t.id)!.initiativeOrder.findIndex((e) => e.name === turn) });
  };
  const aimed = (t: ReturnType<typeof table>) => t.pending().map((d) => d.attack?.targetName);

  it('quem ataca sem dizer o alvo rola o golpe e não se fere, venha o dano de onde vier', async () => {
    const line = 'Brida golpeia e o ombro dela se abre.';
    for (const late of [false, true]) {
      const t = table({
        judge: () => [judged('Brida', 'ataca', { d_harm: 'moderate' })],
        rules: () => [['apply_consequences', { cause: 'O golpe', effects: [{ who: 'Brida', what: 'hp', change: 'lose', amount: 9, by: 'ambiente' }] }]],
        story: () => line,
        read: () => ({ changes: [wound('Brida', 'ambiente', line)] }),
        late,
      });
      const life = t.hero('Brida').hpCurrent;
      fight(t, 'Brida');
      t.act('Brida', 'Ataco o inimigo mais próximo!');
      await t.turn();
      await t.ai.backstageDone(t.id);
      expect(aimed(t)).toEqual(['Guarda']);
      expect(t.hero('Brida').hpCurrent).toBe(life);
      // O motor recusa mesmo um pedido que chegue direto a ele, e volta a aceitar na rodada seguinte.
      const burn = () => t.world.applyConsequences({ campaignId: t.id, fromAI: true, effects: [{ who: 'Brida', what: 'hp', change: 'lose', amount: 2 }] });
      burn();
      expect(t.hero('Brida').hpCurrent).toBe(life);
      t.world.clearStrikers(t.id);
      burn();
      expect(t.hero('Brida').hpCurrent).toBe(life - 2);
      if (!late) db.close();
    }
  });

  it('com vários inimigos, o alvo é o do número dito ou o mais próximo', async () => {
    const names = ['Guarda da Ponte 1', 'Guarda da Ponte 2', 'Guarda da Ponte 3'];
    for (const [said, want] of [['segundo guarda', 1], ['o inimigo mais próximo', 2], ['o guarda', 2], ['Guarda da Ponte 1', 0]] as const) {
      const t = table({ rules: () => [['resolve_attack', { attackerName: 'Brida', targetName: said }]] });
      fight(t, 'Brida', names);
      const map = db.getTacticalMap(t.id)!;
      const me = map.tokens.find((x) => x.name === 'Brida')!;
      db.saveTacticalMap(t.id, { ...map, tokens: map.tokens.map((x) => (names.includes(x.name) ? { ...x, x: me.x + (x.name === names[2] ? 1 : 4), y: me.y } : x)) });
      t.act('Brida', `Ataco ${said}`);
      await t.turn();
      expect(aimed(t), said).toEqual([names[want]]);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('o dado rolado enquanto a cena era escrita ainda é contado na próxima, e ninguém ataca de novo por isso', async () => {
    let roll = () => {};
    const t = table({
      rules: () => (db.listStoryEvents(t.id, 50).some((e) => e.type === 'roll_result') ? [['apply_consequences', { cause: 'Brida fere o guarda', effects: [{ who: 'Guarda', what: 'hp', change: 'lose', amount: 3, by: 'Brida' }] }]] : [['resolve_attack', { attackerName: 'Brida', targetName: 'Guarda' }]]),
      story: () => (roll(), 'A ponte range sob as botas.'),
    });
    fight(t, 'Brida');
    roll = () => void t.pending().forEach((d) => t.world.executePlayerRoll({ campaignId: t.id, requestId: d.id, playerId: t.players.Brida }));
    t.act('Brida', 'Ataco o guarda');
    await t.turn();
    expect(t.pending()).toHaveLength(0);
    const life = t.foes()[0].hpCurrent;
    await t.turn();
    expect(t.told.at(-1)).toMatch(/Brida atacou Guarda/);
    expect(t.pending()).toHaveLength(0);
    expect(t.foes()[0].hpCurrent).toBe(life);
    await t.turn();
    expect(t.told.at(-1)).not.toMatch(/Brida atacou Guarda/);
  });

  it('depois da luta ninguém se cura nem ganha experiência sem motivo', async () => {
    const t = table({ rules: () => [['apply_consequences', { cause: 'Vitória', effects: [{ who: 'Brida', what: 'hp', change: 'gain', amount: 5 }, { who: 'Brida', what: 'xp', change: 'gain', amount: 50 }] }]] });
    db.saveCharacter({ ...t.hero('Brida'), hpCurrent: 5 });
    fight(t, 'Brida');
    const { xp } = t.hero('Brida');
    await t.turn();
    expect([t.hero('Brida').hpCurrent, t.hero('Brida').xp]).toEqual([5, xp]);
  });

  it('a oferta é julgada pelo texto que a mesa leu', async () => {
    const asked: string[] = [];
    const t = table({ reply: 'recusada', judge: () => [judged('Brida', 'faz', { f_gold_spent: 5 })], story: () => 'Iracema empurra as moedas de volta.', brief: () => ({ beats: [{ cause: 'Brida', text: 'Iracema guarda as moedas no avental.' }] }) });
    const provider = (t.ai as unknown as { customProviders: Map<string, { generate: (r: AIGenerateParams) => Promise<AIGenerateResult> }> }).customProviders.get('teste')!;
    const real = provider.generate.bind(provider);
    provider.generate = (r) => (r.toolChoice === 'judge_offers' && asked.push(r.messages.at(-1)!.content), real(r));
    const { gold } = t.hero('Brida');
    t.act('Brida', 'Ofereço cinco moedas a Iracema');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('empurra as moedas de volta');
    expect(asked[0]).not.toContain('avental');
    expect(t.hero('Brida').gold).toBe(gold);
  });

  it('um susto escrito na cena não fere quem fazia algo seguro', async () => {
    const line = 'A luz toca a bota de Brida.';
    const t = table({ judge: () => [judged('Brida', 'so_fala')], story: () => line, read: () => ({ changes: [wound('Brida', 'luz', line)] }) });
    const life = t.hero('Brida').hpCurrent;
    t.act('Brida', 'Converso com Iracema');
    await t.turn();
    expect(t.hero('Brida').hpCurrent).toBe(life);
  });

  it('a queda de um guarda não apaga a cena por causa do outro, que tem o mesmo nome', () => {
    db = new GameDatabase(':memory:');
    const npc = (name: string, status: string) => ({ id: name, campaignId: 'c', name, role: '', publicSummary: '', status }) as never;
    const scene = { narrationText: 'O Guarda da Ponte ataca Brida e erra.', characters: [], directives: [], toolsExecuted: [] } as never as Parameters<typeof evaluateGMResponse>[0];
    const bad = (extra: object) => evaluateGMResponse({ ...scene, npcs: [npc('Guarda da Ponte 1', 'dead')], ...extra }).violations.filter((v) => v.includes('Continuidade de NPC'));
    expect(bad({})).toHaveLength(1);
    expect(bad({ standing: ['Guarda da Ponte 2'] })).toHaveLength(0);
  });
});

describe('Nona medição na mesa de verdade', () => {
  const pay = (cause: string, extra: Row[] = []): Tool => ['apply_consequences', { cause, effects: [{ who: 'Brida', what: 'gold', change: 'lose', amount: 5 }, ...extra] }];

  it('atacar a ameaça mais próxima não procura um conhecido que não está na luta', async () => {
    const t = table({
      judge: () => [judged('Brida', 'ataca', { h_opposed: 'Tenente Brás Coutinho' })],
      rules: () => [['start_combat', { mapTitle: 'Recife', enemies: [{ name: 'Sombra da Torre', hp: 12 }] }], ['resolve_attack', { attackerName: 'Brida', targetName: 'Tenente Brás Coutinho' }]],
    });
    t.world.upsertNPC({ campaignId: t.id, name: 'Tenente Brás Coutinho', role: 'oficial', publicSummary: '' });
    t.act('Brida', 'Ataco a ameaça mais próxima com a minha arma!');
    await t.turn();
    expect(t.pending().map((d) => d.attack?.targetName)).toEqual(['Sombra da Torre']);
  });

  it('o árbitro que se atrasa ainda faz a oferta aceita ser cobrada, e só ela', async () => {
    for (const [reply, paid] of [['aceita', 5], ['recusada', 0]] as const) {
      const t = table({ reply, getsIs: 'informacao', judgeMs: 1500, judge: () => [judged('Brida', 'faz', { f_gold_spent: 5 })] });
      const { gold } = t.hero('Brida');
      t.act('Brida', 'Pago cinco moedas a Iracema pela história');
      await t.turn();
      expect(t.hero('Brida').gold).toBe(gold);
      await t.ai.backstageDone(t.id);
      expect(gold - t.hero('Brida').gold).toBe(paid);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('a cobrança que ainda está a caminho não sai de novo na cena seguinte', async () => {
    let scene = 0;
    const t = table({ reply: 'aceita', getsIs: 'informacao', replyMs: 700, judge: () => [judged('Brida', 'faz', { f_gold_spent: 5 })], rules: () => [pay(scene++ ? 'Pagamento de moedas a Iracema' : 'Pagamento')] });
    const { gold } = t.hero('Brida');
    t.act('Brida', 'Pago cinco moedas a Iracema pela história');
    await t.turn();
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(gold - t.hero('Brida').gold).toBe(5);
  });

  it('um farol não cabe na mochila, e a corda de antes não vem junto', async () => {
    const t = table({ reply: 'aceita', getsIs: 'lugar_ou_coisa_enorme', judge: () => [judged('Brida', 'faz', { f_gold_spent: 5 })], rules: () => [pay('Compra', [{ who: 'Brida', what: 'item', change: 'gain', name: 'Farol', nature: 'coisa_que_se_guarda' }, { who: 'Brida', what: 'item', change: 'gain', name: 'Corda', nature: 'coisa_que_se_guarda' }])] });
    const bag = () => t.hero('Brida').inventory.map((i) => `${i.name} ${i.quantity}`);
    t.world.applyConsequences({ campaignId: t.id, effects: [{ who: 'Brida', what: 'item', change: 'gain', name: 'Corda' }] });
    db.addEvent({ campaignId: t.id, type: 'narration', visibility: 'public', content: 'O mar bate nas pedras.' });
    const before = bag();
    t.act('Brida', 'Ofereço cinco moedas pelo farol');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(bag()).toEqual(before);
  });

  it('a missão só termina depois da luta, e o prêmio que o grupo já carrega não se repete', () => {
    const t = table({});
    changeQuest(db, t.world, t.id, { action: 'start', title: 'Sair da ponte', reward: { item: 'Selo Real' } });
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Ponte', enemies: [{ name: 'Guarda', hp: 14 }] });
    const end = () => changeQuest(db, t.world, t.id, { action: 'complete', title: 'Sair da ponte' }).ok;
    expect(end()).toBe(false);
    t.world.endCombat(t.id);
    t.world.applyConsequences({ campaignId: t.id, effects: [{ who: 'Brida', what: 'item', change: 'gain', name: 'Selo Real' }] });
    expect(end()).toBe(true);
    expect(['Brida', 'Teodoro'].map((n) => t.hero(n).inventory.filter((i) => i.name === 'Selo Real').map((i) => i.quantity))).toEqual([[1], []]);
  });

  it('o narrador recebe escrito quem escapou ileso, e nenhum resto do sistema', async () => {
    const t = table({ rules: () => [['start_combat', { mapTitle: 'Ponte', enemies: [{ name: 'Guarda', hp: 14 }] }]] });
    t.act('Brida', 'Olho em volta');
    await t.turn();
    expect(t.told.at(-1)).toContain('A luta começa');
    expect(t.told.at(-1)).not.toMatch(/iniciativa/i);
    const register = (hit: boolean) => db.addEvent({ campaignId: t.id, type: 'state_change', visibility: 'public', content: `Guarda atacou Brida (d20 5+3=8 vs Defesa 15): ${hit ? 'ACERTO (4 de dano)' : 'ERROU'}`, metadata: { registered: { toolName: 'resolve_attack', args: { attackerName: 'Guarda', targetName: 'Brida' }, missed: !hit } } });
    register(false);
    await t.turn();
    expect(t.told.at(-1)).toContain('Nenhum golpe toca Brida');
    register(true);
    await t.turn();
    expect(t.told.at(-1)).not.toContain('Nenhum golpe toca Brida');
  });
});

describe('Décima medição na mesa de verdade', () => {
  const fight = (t: ReturnType<typeof table>, turn: string) => {
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Ponte', enemies: [{ name: 'Guarda', hp: 14 }] });
    db.saveCombat(t.id, { ...db.getCombat(t.id)!, currentTurnIndex: db.getCombat(t.id)!.initiativeOrder.findIndex((e) => e.name === turn) });
  };
  const blows = (id: string) => db.listStoryEvents(id, 100).filter((e) => e.content.startsWith('Guarda atacou'));

  it('a cobrança que termina enquanto o Mestre pensa também conta como paga', async () => {
    const t = table({
      rules: () => {
        // A cobrança tardia da cena anterior chega aqui, com a cena nova já começada.
        t.world.applyConsequences({ campaignId: t.id, cause: 'Pagamento de Brida', effects: [{ who: 'Brida', what: 'gold', change: 'lose', amount: 5 }] });
        return [['apply_consequences', { cause: 'Pagamento de moedas a Iracema', effects: [{ who: 'Brida', what: 'gold', change: 'lose', amount: 5 }, { who: 'Brida', what: 'item', change: 'gain', name: 'Mapa do recife', nature: 'coisa_que_se_guarda' }] }]];
      },
    });
    const { gold } = t.hero('Brida');
    await t.turn();
    expect(gold - t.hero('Brida').gold).toBe(5);
  });

  it('sem o árbitro, um ataque pedido como teste comum não machuca quem ataca', async () => {
    const t = table({ rules: () => [['request_roll', { targetCharacterName: 'Brida', reason: 'Acertar quem chega perto', dc: 30, failHarm: 'severe' }]] });
    const life = t.hero('Brida').hpCurrent;
    t.act('Brida', 'Ataco o guarda com a minha espada!');
    await t.turn();
    expect(t.pending()).toHaveLength(1);
    t.world.executePlayerRoll({ campaignId: t.id, playerId: t.players.Brida, requestId: t.pending()[0].id });
    expect(t.hero('Brida').hpCurrent).toBe(life);
  });

  it('atacar não gasta a arma, mas entregá-la a alguém tira da mochila', async () => {
    const line = 'A espada de Brida crava no guarda.';
    const t = table({ judge: () => [judged('Brida', 'ataca', { h_opposed: 'Guarda' })], rules: () => [['apply_consequences', { cause: 'Golpe', effects: [{ who: 'Brida', what: 'item', change: 'lose', name: 'Espada Longa' }] }]], story: () => line, read: () => ({ changes: [{ a_status: 'concluido', b_nature: 'coisa_que_se_guarda', kind: 'item_loss', character: 'Brida', item: 'Espada Longa', evidence: line }] }) });
    const has = (n: string) => t.hero(n).inventory.filter((i) => i.name === 'Espada Longa').reduce((s, i) => s + i.quantity, 0);
    const before = has('Brida');
    fight(t, 'Brida');
    t.act('Brida', 'Ataco o guarda com a espada longa');
    await t.turn();
    expect(before).toBeGreaterThan(0);
    expect(has('Brida')).toBe(before);
    t.world.applyConsequences({ campaignId: t.id, fromAI: true, effects: [{ who: 'Brida', what: 'item', change: 'lose', name: 'Espada Longa', to: 'Teodoro' }] });
    expect(has('Brida')).toBe(before - 1);
  });

  it('na vez do herói o inimigo não golpeia, e o Mestre não tira o herói do lugar', async () => {
    const t = table({ judge: () => [judged('Brida', 'ataca', { h_opposed: 'Guarda' })], rules: () => [['update_tactical_map', { tokenName: 'Brida', x: 0, y: 0 }], ['resolve_attack', { attackerName: 'Guarda', targetName: 'Brida' }], ['resolve_attack', { attackerName: 'Brida', targetName: 'Guarda' }]] });
    fight(t, 'Brida');
    t.act('Brida', 'Ataco o guarda');
    await t.turn();
    expect(blows(t.id)).toHaveLength(0);
    expect(t.pending().map((d) => d.attack?.targetName)).toEqual(['Guarda']);
  });

  it('a dor de antes não fere de novo, e comprar não dá experiência', async () => {
    const t = table({ judge: () => [judged('Brida', 'so_fala')], rules: () => [['apply_consequences', { cause: 'Escorregão', effects: [{ who: 'Brida', what: 'hp', change: 'lose', amount: 2 }, { who: 'Brida', what: 'xp', change: 'gain', amount: 10 }] }]] });
    t.world.applyConsequences({ campaignId: t.id, cause: 'Escorregão', effects: [{ who: 'Brida', what: 'hp', change: 'lose', amount: 3 }] });
    for (const content of ['Brida cai.', 'A porta range.']) db.addEvent({ campaignId: t.id, type: 'narration', visibility: 'public', content });
    const { hpCurrent, xp } = t.hero('Brida');
    t.act('Brida', 'Converso com Iracema');
    await t.turn();
    expect([t.hero('Brida').hpCurrent, t.hero('Brida').xp]).toEqual([hpCurrent, xp]);
  });

  it('o narrador que para no meio deixa na mesa o que já escreveu', async () => {
    const t = table({});
    const { customProviders: all } = t.ai as unknown as { customProviders: Map<string, { generate: (r: AIGenerateParams) => Promise<AIGenerateResult> }> };
    const mine = all.get('teste')!;
    let written = 0;
    all.set('nvidia', {
      name: 'nvidia',
      generate: async (r: AIGenerateParams) => {
        if (!r.onText) return mine.generate(r);
        written++;
        r.onText('A chuva aperta sobre o píer, e a lanterna de Iracema balança no gancho. Uma tábua estala perto da água. O barco ain');
        throw new Error('parou');
      },
    } as never);
    db.updateAIConfig({ defaultProvider: 'nvidia', liveText: true });
    t.act('Brida', 'Olho para o píer');
    await t.turn();
    const scene = db.listStoryEvents(t.id, 20).filter((e) => e.type === 'narration').at(-1)!.content;
    expect(written).toBe(1);
    expect(scene).toContain('Uma tábua estala perto da água.');
    expect(scene).not.toContain('O barco ain');
  });
});

describe('Décima primeira medição na mesa de verdade', () => {
  const guards = (t: ReturnType<typeof table>, turn = 'Brida') => {
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Ponte', enemies: [{ name: 'Guarda 1', hp: 14 }, { name: 'Guarda 2', hp: 14 }] });
    db.saveCombat(t.id, { ...db.getCombat(t.id)!, currentTurnIndex: db.getCombat(t.id)!.initiativeOrder.findIndex((e) => e.name === turn) });
  };
  const lose = (cause: string, effects: Row[]): Tool => ['apply_consequences', { cause, effects }];

  it('"o segundo guarda" dito pelo jogador vale mais que o alvo escrito pelo Mestre', async () => {
    const t = table({ judge: () => [judged('Brida', 'ataca', { h_opposed: 'Guarda 1' })], rules: () => [['resolve_attack', { attackerName: 'Brida', targetName: 'Guarda 1' }]] });
    guards(t);
    t.act('Brida', 'Ataco o segundo guarda!');
    await t.turn();
    expect(t.pending().map((d) => d.attack?.targetName)).toEqual(['Guarda 2']);
  });

  it('sem o árbitro, quem ataca ainda recebe o dado, dentro e fora da luta', async () => {
    for (const inside of [true, false]) {
      const t = table({});
      if (inside) guards(t);
      t.act('Brida', 'Ataco o guarda com a minha espada!');
      await t.turn();
      expect(t.pending().map((d) => d.targetCharacterName)).toEqual(['Brida']);
      expect(t.pending()[0].attack?.targetName, String(inside)).toMatch(/^Guarda/);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('um conhecido que o jogador não citou não vira inimigo', async () => {
    const t = table({ judge: () => [judged('Brida', 'ataca', { h_opposed: 'Tenente Brás Coutinho' })], rules: () => [['resolve_attack', { attackerName: 'Brida', targetName: 'Tenente Brás Coutinho' }]] });
    t.world.upsertNPC({ campaignId: t.id, name: 'Tenente Brás Coutinho' } as never);
    t.act('Brida', 'Ataco a ameaça mais próxima!');
    await t.turn();
    expect(t.pending()).toHaveLength(1);
    expect(JSON.stringify([t.pending(), db.getTacticalMap(t.id)?.tokens ?? []])).not.toContain('Coutinho');
  });

  it('sem o árbitro, a cobrança do Mestre espera o texto: recusa não cobra, e o resto cobra uma vez', async () => {
    for (const [reply, paid] of [['recusada', 0], ['aceita', 5], [undefined, 5]] as const) {
      const t = table({ reply, getsIs: 'informacao', rules: () => [lose('Pagamento', [{ who: 'Brida', what: 'gold', change: 'lose', amount: 5 }])] });
      const { gold } = t.hero('Brida');
      t.act('Brida', 'Estendo cinco moedas a Iracema pela história');
      await t.turn();
      await t.ai.backstageDone(t.id);
      expect(gold - t.hero('Brida').gold, String(reply)).toBe(paid);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('criatura não fere quem só fez uma oferta', async () => {
    const t = table({ judge: () => [judged('Brida', 'so_fala')], rules: () => [lose('A criatura fere Brida ao ver a oferta', [{ who: 'Brida', what: 'hp', change: 'lose', amount: 2, by: 'criatura' }])] });
    const { hpCurrent } = t.hero('Brida');
    t.act('Brida', 'Peço que Iracema entregue o irmão');
    await t.turn();
    expect(t.hero('Brida').hpCurrent).toBe(hpCurrent);
  });

  it('cinquenta de experiência da missão não viram cinquenta moedas', async () => {
    const line = 'Brida recebe o prêmio pela missão.';
    const t = table({ story: () => line, read: () => ({ changes: [{ a_status: 'concluido', b_nature: 'numero_da_ficha', kind: 'gold_gain', character: 'Brida', amount: 50, evidence: line }] }) });
    changeQuest(db, t.world, t.id, { action: 'start', title: 'Achar o selo', reward: { xp: 50 } });
    changeQuest(db, t.world, t.id, { action: 'complete', title: 'Achar o selo' });
    const { gold } = t.hero('Brida');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').gold).toBe(gold);
  });

  it('guarda inteiro não se rende porque alguém errou; ferido ou convencido, sim', async () => {
    for (const [attacks, hurt, over] of [[true, false, false], [true, true, true], [false, false, true]] as const) {
      const t = table({ judge: () => [judged('Brida', 'so_fala')], rules: () => [['end_combat', { how: 'rendicao' }]] });
      guards(t);
      if (hurt) t.world.updateTacticalMapToken(t.id, 'Guarda 1', { hpDelta: -5 });
      // O golpe que errou chega à cena como registro; a conversa chega como ação do jogador.
      if (attacks) db.addEvent({ campaignId: t.id, type: 'state_change', visibility: 'public', content: 'Brida atacou Guarda 1 (d20 5+3=8 vs Defesa 15): ERROU', metadata: { registered: { toolName: 'resolve_attack', args: { attackerName: 'Brida', targetName: 'Guarda 1' }, missed: true } } });
      else t.act('Brida', 'Digo ao guarda que largue a arma e vá para casa');
      await t.turn();
      expect(!db.getCombat(t.id)?.active, `${attacks} ${hurt}`).toBe(over);
      await t.ai.backstageDone(t.id);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });
});

describe('Décima segunda medição na mesa de verdade', () => {
  const SHADOW = { beats: [{ cause: 'Sombra da Torre', text: 'A sombra desliza pela areia.' }], npcs: [{ name: 'Iracema', cause: 'mundo', reaction: 'recua', says: 'Cuidado!' }] };
  const pay = (effects: Row[]): Tool => ['apply_consequences', { cause: 'Troca', effects }];
  const names = (t: ReturnType<typeof table>) => t.foes().map((f) => f.name);

  it('"a ameaça mais próxima" é um alvo, não uma intimidação', () => {
    db = new GameDatabase(':memory:');
    const read = (content: string) => analyzeTurnDirectives({ recentActions: [{ actorName: 'Brida', content, type: 'player_action' }] as never, characters: [], currentScene: '' }).join(' ');
    expect(read('Ataco a ameaça mais próxima!')).toContain('COMBATE HOSTIL');
    expect(read('Ataco a ameaça mais próxima!')).not.toContain('AÇÃO SOCIAL');
    expect(read('Ameaço o guarda com a espada')).toContain('AÇÃO SOCIAL');
  });

  it('atacar fora de luta abre a luta contra a ameaça da cena, com ou sem árbitro', async () => {
    const tools: Record<string, Tool> = {
      teste: ['request_roll', { targetCharacterName: 'Brida', reason: 'Acertar a ameaça', dc: 13 }],
      conhecido: ['resolve_attack', { attackerName: 'Brida', targetName: 'Tenente Brás' }],
      luta: ['start_combat', { mapTitle: 'Praia', enemies: [{ name: 'Tenente Brás', hp: 12 }] }],
    };
    for (const [kind, tool] of Object.entries(tools))
      for (const judge of [undefined, () => [judged('Brida', 'ataca', { h_opposed: 'inimigo da luta' })]]) {
        const t = table({ judge, rules: () => [tool], brief: () => SHADOW });
        t.world.upsertNPC({ campaignId: t.id, name: 'Tenente Brás' } as never);
        t.act('Brida', 'Ataco a ameaça mais próxima!');
        await t.turn();
        expect(names(t), `${kind} ${Boolean(judge)}`).toEqual(['Sombra da Torre']);
        expect(t.pending().map((d) => d.attack?.targetName)).toEqual(['Sombra da Torre']);
        db.close();
      }
    db = new GameDatabase(':memory:');
  });

  it('a luta que abre nesta cena já conhece "o segundo guarda", e o inimigo espera a vez dele', async () => {
    const t = table({
      rules: () => [
        ['resolve_attack', { attackerName: 'Brida', targetName: 'Guarda 1' }],
        ['start_combat', { mapTitle: 'Ponte', enemies: [{ name: 'Guarda 1', hp: 14 }, { name: 'Guarda 2', hp: 14 }] }],
        ['resolve_attack', { attackerName: 'Guarda 1', targetName: 'Teodoro' }],
      ],
      judge: () => [judged('Brida', 'ataca', { h_opposed: 'segundo guarda' })],
    });
    const start = t.world.startCombat.bind(t.world);
    vi.spyOn(t.world, 'startCombat').mockImplementation((p) => {
      const res = start(p);
      const combat = { ...res.combat, currentTurnIndex: res.combat.initiativeOrder.findIndex((e) => e.name === 'Brida') };
      db.saveCombat(t.id, combat);
      return { ...res, combat };
    });
    t.act('Brida', 'Ataco o segundo guarda!');
    await t.turn();
    expect(t.pending().map((d) => d.attack?.targetName)).toEqual(['Guarda 2']);
    expect(db.listStoryEvents(t.id, 50).some((e) => e.content.startsWith('Guarda 1 atacou'))).toBe(false);
  });

  it('moedas que nunca saíram do bolso não são devolvidas', async () => {
    const t = table({ reply: 'recusada', judge: () => [judged('Brida', 'faz', { f_gold_spent: 2 })], rules: () => [pay([{ who: 'Brida', what: 'gold', change: 'gain', amount: 2 }])] });
    const { gold } = t.hero('Brida');
    t.act('Brida', 'Ofereço duas moedas pelo farol');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').gold).toBe(gold);
  });

  it('a oferta que a NVIDIA recusou ler é cobrada depois, mesmo que já haja outra compra', async () => {
    const t = table({ reply: 'aceita', getsIs: 'informacao', judge: () => [judged('Brida', 'faz', { f_gold_spent: 5 })] });
    const seen = nvidia(t, (stage, nth) => (stage === 'judge_offers' && nth === 1 ? 'NVIDIA NIM (429): limite' : undefined));
    const { gold } = t.hero('Brida');
    t.act('Brida', 'Pago cinco moedas a Iracema pela história');
    await t.turn();
    expect(t.hero('Brida').gold).toBe(gold);
    t.act('Brida', 'Pago mais cinco moedas pelo nome do navio');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(gold - t.hero('Brida').gold).toBe(10);
    // Uma recusada, a da segunda compra e a repetição da primeira.
    expect(seen.judge_offers).toBe(3);
  }, 40000);

  it('a queda da NVIDIA no meio da cena ganha outra tentativa, e o excesso de pedidos espera por uma vaga', async () => {
    for (const [error, asked] of [['NVIDIA NIM (502): Bad Gateway', 2], ['NVIDIA NIM (429): limite', 2]] as const) {
      const t = table({});
      const seen = nvidia(t, (stage, nth) => (stage === 'direct_scene' && nth === 1 ? error : undefined));
      t.act('Brida', 'Olho para o mar');
      const { narrationEvent } = await t.turn();
      expect(seen.direct_scene).toBe(asked);
      expect(narrationEvent?.content).toContain('areia');
      await t.ai.backstageDone(t.id);
      db.close();
    }
    db = new GameDatabase(':memory:');
  }, 40000);
});

describe('Décima terceira medição na mesa de verdade', () => {
  it('na luta a arma não some da mochila, a menos que o jogador a largue', async () => {
    const weapon = (t: ReturnType<typeof table>) => t.hero('Brida').inventory.filter((i) => i.name === 'Espada Longa').reduce((n, i) => n + i.quantity, 0);
    const line = 'A espada longa de Brida some na escuridão.';
    const lost: Tool = ['apply_consequences', { cause: 'Golpe', effects: [{ who: 'Brida', what: 'item', change: 'lose', name: 'Espada Longa' }] }];
    const noted = () => ({ changes: [{ a_status: 'concluido', b_nature: 'coisa_que_se_guarda', kind: 'item_loss', character: 'Brida', item: 'Espada Longa', evidence: line }] });
    for (const by of ['Mestre', 'conferência'])
      for (const drops of [false, true]) {
        const t = table({ judge: () => [judged('Brida', 'faz', drops ? { g_item_lost: 'Espada Longa', g_item_to: 'ninguém' } : { c_body: 'corre', h_opposed: 'Guarda' })], ...(by === 'Mestre' ? { rules: () => [lost] } : { story: () => line, read: noted }) });
        t.world.startCombat({ campaignId: t.id, mapTitle: 'Ponte', enemies: [{ name: 'Guarda', hp: 14, defense: 12 }] });
        const had = weapon(t);
        t.act('Brida', drops ? 'Jogo a espada longa no rio' : 'Corro até a ponte');
        await t.turn();
        await t.ai.backstageDone(t.id);
        expect(had - weapon(t), `${by} ${drops}`).toBe(drops ? 1 : 0);
        db.close();
      }
    db = new GameDatabase(':memory:');
  });

  it('se a NVIDIA nunca consegue ler a resposta, a cobrança do Mestre não sai', async () => {
    hurry();
    const t = table({ reply: 'recusada', rules: () => [['apply_consequences', { cause: 'Pagamento', effects: [{ who: 'Brida', what: 'gold', change: 'lose', amount: 5 }] }]] });
    const seen = nvidia(t, (stage) => (stage === 'judge_offers' || stage === 'judge_actions' ? 'NVIDIA NIM (429): limite' : undefined));
    const { gold } = t.hero('Brida');
    t.act('Brida', 'Ofereço cinco moedas a Iracema');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(seen.judge_offers).toBe(4);
    expect(t.hero('Brida').gold).toBe(gold);
  });

  it('bastidores recusados por excesso de pedidos tentam de novo, sem prender a cena', async () => {
    hurry();
    const t = table({});
    const seen = nvidia(t, (stage, nth) => (stage === 'update_backstage' && nth === 1 ? 'NVIDIA NIM (429): limite' : undefined));
    t.act('Brida', 'Olho o mar');
    const scene = await t.turn();
    expect(scene.narrationEvent).toBeTruthy();
    await t.ai.backstageDone(t.id);
    expect(seen.update_backstage).toBe(2);
  });

  it('a cobrança não espera os bastidores da cena anterior', async () => {
    const t = table({ reply: 'aceita', getsIs: 'informacao', judge: () => [judged('Brida', 'faz', { f_gold_spent: 5 })] });
    hurry();
    nvidia(t, (stage, nth) => (stage === 'judge_offers' && nth === 1 ? 'NVIDIA NIM (429): limite' : undefined));
    let free = () => {};
    let tidied = 0;
    (t.ai as unknown as { backstage: Map<string, Promise<void>> }).backstage.set(t.id, new Promise((r) => (free = r)));
    const { gold } = t.hero('Brida');
    t.act('Brida', 'Pago cinco moedas a Iracema pela história');
    await t.turn();
    await vi.waitFor(() => expect(gold - t.hero('Brida').gold).toBe(5), { timeout: 3000 });
    free();
    await t.ai.backstageDone(t.id);
    expect(gold - t.hero('Brida').gold).toBe(5);
  });

  it('o golpe que abre a luta traz a fila inteira, e "o segundo guarda" é o segundo', async () => {
    const tools: Tool[] = [['resolve_attack', { attackerName: 'Brida', targetName: 'Guarda 1' }], ['request_roll', { targetCharacterName: 'Brida', reason: 'Acertar o guarda', dc: 13 }]];
    for (const tool of [...tools, undefined])
      for (const h_opposed of ['guarda2', 'segundo guarda']) {
        const t = table({ judge: () => [judged('Brida', 'ataca', { h_opposed })], rules: () => (tool ? [tool] : []), brief: () => ({ beats: [{ cause: 'Guarda 1', text: 'O guarda ergue a lança.' }] }) });
        t.act('Brida', 'Ataco o segundo guarda!');
        await t.turn();
        expect(t.foes().map((f) => f.name), `${tool?.[0]} ${h_opposed}`).toEqual(['Guarda 1', 'Guarda 2']);
        expect(t.pending().map((d) => d.attack?.targetName)).toEqual(['Guarda 2']);
        db.close();
      }
    db = new GameDatabase(':memory:');
  });

  it('o árbitro que aponta um conhecido não citado não deixa o ataque sem dano', async () => {
    const t = table({ judge: () => [judged('Brida', 'ataca', { h_opposed: 'Anselmo' })], rules: () => [['request_roll', { targetCharacterName: 'Brida', reason: 'Acertar a ameaça na água', dc: 13 }]] });
    t.world.upsertNPC({ campaignId: t.id, name: 'Anselmo' } as never);
    t.act('Brida', 'Ataco a ameaça mais próxima!');
    await t.turn();
    expect(t.foes().map((f) => f.name)).toEqual(['Ameaça']);
    expect(t.pending().map((d) => d.attack?.targetName)).toEqual(['Ameaça']);
  });

  it('quem só fez uma oferta não perde vida por um aviso sem dado', async () => {
    const t = table({ judge: () => [judged('Brida', 'faz', { f_gold_spent: 1 })], reply: 'recusada', rules: () => [['apply_consequences', { cause: 'Empurrão de Iracema', effects: [{ who: 'Brida', what: 'hp', change: 'lose', amount: 2 }] }]] });
    const { hpCurrent } = t.hero('Brida');
    t.act('Brida', 'Ofereço uma moeda pelo farol');
    await t.turn();
    expect(t.hero('Brida').hpCurrent).toBe(hpCurrent);
  });
});

describe('Memória longa na mesa de verdade', () => {
  const buy: Tool = ['apply_consequences', { cause: 'compra e marcações', effects: [{ who: 'Brida', what: 'gold', change: 'lose', amount: 2 }, { who: 'Brida', what: 'item', change: 'gain', name: 'Corda', nature: 'coisa_que_se_guarda' }] }];

  it('esconder a corda comprada não é comprar outra, com ou sem árbitro', async () => {
    for (const reads of [true, false]) {
      let scene = 0;
      const t = table({ reply: 'aceita', gets: 'corda', judge: () => (scene === 0 ? [judged('Brida', 'faz', { f_gold_spent: 2 })] : reads ? [judged('Brida', 'faz')] : (undefined as never)), rules: () => [buy] });
      const { gold } = t.hero('Brida');
      t.act('Brida', 'Compro a corda por duas moedas');
      await t.turn();
      await t.ai.backstageDone(t.id);
      expect(t.hero('Brida').gold).toBe(gold - 2);
      scene = 1;
      t.act('Brida', 'Escondo a corda atrás do barril e marco a parede');
      await t.turn();
      await t.ai.backstageDone(t.id);
      expect(t.hero('Brida').gold).toBe(gold - 2);
      expect(t.hero('Brida').inventory.filter((i) => /corda/i.test(i.name)).map((i) => i.quantity)).toEqual([1]);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('mostrar um anel que ninguém deu não o põe na mochila, nem pelo Mestre nem pela conferência', async () => {
    const story = 'Brida ergue o anel que Iracema lhe deu, e o metal brilha.';
    for (const had of ['anel', '']) {
      for (const late of [false, true]) {
        for (const master of [true, false]) {
          const t = table({
            late,
            judge: () => [judged('Brida', 'faz')], recall: () => ({ b_old_thing: had }),
            rules: () => (master ? [['apply_consequences', { cause: 'Anel', effects: [{ who: 'Brida', what: 'item', change: 'gain', name: 'Anel de prata', nature: 'coisa_que_se_guarda' }] }]] : []),
            read: () => ({ changes: master ? [] : [{ a_status: 'concluido', b_nature: 'coisa_que_se_guarda', c_wound: 'nenhum_ferimento', kind: 'item_gain', character: 'Brida', item: 'Anel de prata', evidence: 'Brida ergue o anel' }] }),
            story: () => story,
          });
          t.act('Brida', had ? 'Mostro o anel que Iracema me deu' : 'Pego o anel do chão');
          await t.turn();
          await t.ai.backstageDone(t.id);
          expect(t.hero('Brida').inventory.some((i) => /anel/i.test(i.name)), `${had} ${late} ${master}`).toBe(!had);
          db.close();
        }
      }
    }
    db = new GameDatabase(':memory:');
  });
});

describe('NVIDIA sem vaga', () => {
  const busy = 'Todas as 3 chave(s) NVIDIA NIM falharam. Último erro: NVIDIA NIM (429): limite';
  const quick = () => {
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((f: () => void, ms = 0) => real(f, ms >= 1500 && ms <= 20000 && ms !== 8500 && ms !== 9000 ? ms / 20 : ms)) as never);
  };
  afterEach(() => vi.restoreAllMocks());

  it('direção e narração recusadas várias vezes ainda viram cena; sem vaga nenhuma, a cena falha', async () => {
    quick();
    for (const refusals of [3, 99]) {
      const t = table({});
      nvidia(t, (stage, nth) => (['direct_scene', 'texto'].includes(stage) && nth <= refusals ? busy : undefined));
      t.act('Brida', 'Olho para o mar');
      const { narrationEvent } = await t.turn();
      if (refusals === 3) expect(narrationEvent?.content).toContain('areia');
      else expect(narrationEvent).toBeUndefined();
      await t.ai.backstageDone(t.id);
      db.close();
    }
    db = new GameDatabase(':memory:');
  }, 40000);

  it('o pagamento não sai de graça quando o árbitro é recusado uma vez, nem quando a fala acaba em pergunta', async () => {
    quick();
    for (const kind of ['procura', 'pergunta']) {
      const t = table({ reply: 'aceita', getsIs: 'informacao', judge: () => [judged('Brida', kind, { f_gold_spent: 2 })] });
      nvidia(t, (stage, nth) => (stage === 'judge_actions' && nth === 1 ? busy : undefined));
      const { gold } = t.hero('Brida');
      t.act('Brida', 'Pago duas moedas a Iracema. Quantos barcos sumiram?');
      await t.turn();
      await t.ai.backstageDone(t.id);
      await vi.waitFor(() => expect(t.hero('Brida').gold).toBe(gold - 2), 5000);
      db.close();
    }
    db = new GameDatabase(':memory:');
  }, 40000);

  it('perguntar o preço não paga', async () => {
    const t = table({ reply: 'aceita', judge: () => [judged('Brida', 'pergunta', { f_gold_spent: 2 })] });
    const { gold } = t.hero('Brida');
    t.act('Brida', 'Se eu pagar duas moedas, você conta?');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').gold).toBe(gold);
  });

  it('o pagamento da cena anterior não é cobrado de novo de quem não ofereceu nada, mesmo sem árbitro', async () => {
    quick();
    let scene = 0;
    const t = table({ reply: 'aceita', judge: () => [judged('Brida', 'faz', { f_gold_spent: 5 })], rules: () => [['apply_consequences', { cause: 'Pagamento a Iracema', effects: [{ who: 'Brida', what: 'gold', change: 'lose', amount: 5 }] }]] });
    nvidia(t, (stage) => (stage === 'judge_actions' && scene === 1 ? busy : undefined));
    const { gold } = t.hero('Brida');
    t.act('Brida', 'Dou cinco moedas a Iracema');
    await t.turn();
    await t.ai.backstageDone(t.id);
    scene = 1;
    t.act('Brida', 'Entro no lugar perigoso');
    await t.turn();
    await t.ai.backstageDone(t.id);
    await new Promise((r) => setTimeout(r, 1000));
    expect(t.hero('Brida').gold).toBe(gold - 5);
  }, 40000);

  it('ficar parado não abre um dado que fere', async () => {
    const t = table({ judge: () => [judged('Brida', 'so_fala')], rules: () => [['request_roll', { targetCharacterName: 'Brida', reason: 'Ficar em silêncio', dc: 12, failHarm: 'minor' }]] });
    t.act('Brida', 'Fico parada, em silêncio');
    await t.turn();
    expect(t.pending().flatMap((p) => p.stakes?.failure ?? [])).toEqual([]);
  });
});

describe('Memória longa, segunda volta', () => {
  it('riscar a parede ou afiar a lâmina não gasta a arma, e largá-la ainda gasta', async () => {
    const line = 'A espada longa de Brida risca o batente.';
    const count = (t: ReturnType<typeof table>) => t.hero('Brida').inventory.filter((i) => i.name === 'Espada Longa').reduce((n, i) => n + i.quantity, 0);
    for (const master of [true, false])
      for (const drops of [false, true]) {
        const t = table({
          judge: () => [judged('Brida', 'faz', drops ? { g_item_lost: 'Espada Longa', g_item_to: 'ninguém' } : { k_can_fail: false })],
          rules: () => (master ? [['apply_consequences', { cause: 'Marca', effects: [{ who: 'Brida', what: 'item', change: 'lose', name: 'Espada Longa' }] }]] : []),
          read: () => ({ changes: master ? [] : [{ a_status: 'concluido', b_nature: 'coisa_que_se_guarda', kind: 'item_loss', character: 'Brida', item: 'Espada Longa', evidence: line }] }),
          story: () => line,
        });
        const had = count(t);
        t.act('Brida', drops ? 'Jogo a espada longa no mar' : 'Risco o batente com a espada longa');
        await t.turn();
        await t.ai.backstageDone(t.id);
        expect(had - count(t), `${master} ${drops}`).toBe(drops ? 1 : 0);
        db.close();
      }
    db = new GameDatabase(':memory:');
  });

  it('o que o jogador confessa vira fato, e o que não está na fala dele não', async () => {
    let note = 'Brida tem medo de sinos';
    const t = table({ recall: () => ({ c_to_remember: note }) });
    t.act('Brida', 'Confesso a Teodoro que tenho medo de sinos');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(db.getWorldFacts(t.id)).toMatchObject([{ kind: 'note', text: 'Brida: Confesso a Teodoro que tenho medo de sinos', status: 'open' }]);
    note = 'Brida é filha do rei do norte';
    t.act('Brida', 'Olho o mar');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(db.getWorldFacts(t.id)).toHaveLength(1);
  });

  it('objeto e nome inventados chegam ao narrador como inexistentes, toda vez; o que existiu, não', async () => {
    let had = 'anel que Iracema me deu';
    const t = table({ judge: () => [judged('Brida', 'faz')], recall: () => ({ b_old_thing: had }), story: () => 'Iracema, que já deu o que tinha, franze a testa: não sabe de anel nenhum, e nunca ouviu falar de Ruz. O barril de sal range.' });
    for (let i = 0; i < 2; i++) {
      t.act('Brida', 'Mostro o anel que Iracema me deu e falo do Capitão Ruz');
      await t.turn();
      await t.ai.backstageDone(t.id);
      expect(t.told.at(-1)).toMatch(/Brida não tem anel nenhum/);
      expect(t.told.at(-1)).toMatch(/Ninguém na história conhece Ruz/);
    }
    had = 'barril de sal';
    t.act('Brida', 'Procuro o barril de sal que guardei');
    await t.turn();
    expect(t.told.at(-1)).not.toMatch(/nunca apareceu na história/);
  });
});

describe('Décima quinta medição na mesa de verdade', () => {
  it('oferta recusada não dá moedas a ninguém, com ou sem árbitro, e um achado de verdade dá', async () => {
    for (const offer of [true, false])
      for (const judge of [true, false]) {
        const t = table({
          reply: 'recusada',
          judge: judge ? () => [judged('Brida', 'faz', offer ? { f_gold_spent: 5 } : {})] : undefined,
          rules: () => [['apply_consequences', { cause: 'Pagamento oferecido', effects: ['Brida', 'Teodoro'].map((who) => ({ who, what: 'gold', change: 'gain', amount: 5 })) }]],
          brief: () => (offer ? { deal: 'recusada' } : {}),
        });
        const had = ['Brida', 'Teodoro'].map((n) => t.hero(n).gold);
        t.act('Brida', offer ? 'Ofereço cinco moedas pela história' : 'Abro o cofre do navio');
        await t.turn();
        await t.ai.backstageDone(t.id);
        expect(['Brida', 'Teodoro'].map((n, i) => t.hero(n).gold - had[i]), `${offer} ${judge}`).toEqual(offer ? [0, 0] : [5, 5]);
        db.close();
      }
    db = new GameDatabase(':memory:');
  });

  it('a armadura vestida não some pelo texto nem muda de dono sozinha, e tirá-la de propósito vale', async () => {
    const line = 'A armadura de Brida rasga na fresta.';
    for (const by of ['mestre', 'colega', 'conferencia', 'jogador']) {
      const gone = by === 'jogador';
      let worn = '';
      const t = table({
        judge: () => [judged('Brida', 'faz', gone ? { g_item_lost: worn, g_item_to: 'ninguém' } : {})],
        rules: () => (by === 'mestre' || by === 'colega' ? [['apply_consequences', { cause: 'Fresta', effects: [{ who: 'Brida', what: 'item', change: 'lose', name: worn, ...(by === 'colega' ? { to: 'Teodoro' } : {}) }] }]] : []),
        read: () => ({ changes: by === 'conferencia' ? [{ a_status: 'concluido', b_nature: 'coisa_que_se_guarda', kind: 'item_loss', character: 'Brida', item: worn, evidence: line }] : [] }),
        story: () => line,
      });
      worn = t.hero('Brida').inventory.find((i) => i.type === 'armor' && i.equipped)!.name;
      t.act('Brida', gone ? `Tiro e jogo no mar: ${worn}` : 'Passo pela fresta');
      await t.turn();
      await t.ai.backstageDone(t.id);
      expect(t.hero('Brida').inventory.some((i) => i.name === worn), by).toBe(!gone);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('"três guardas" abre a luta com os três, e um ataque sem criatura no roteiro também abre', async () => {
    for (const judge of [() => [judged('Brida', 'ataca')], undefined])
      for (const [said, foes] of [['Ataco o guarda! São três guardas na ponte.', ['Guarda 1', 'Guarda 2', 'Guarda 3']], ['Ataco a ameaça mais próxima!', ['Ameaça']]] as const) {
        const t = table({ judge });
        t.act('Brida', said);
        await t.turn();
        expect(t.foes().map((f) => f.name), `${said} ${Boolean(judge)}`).toEqual(foes);
        expect(t.pending().filter((d) => d.attack)).toHaveLength(1);
        db.close();
      }
    db = new GameDatabase(':memory:');
  });

  it('sem o árbitro, observar alguém não abre um dado que fere', async () => {
    const t = table({ rules: () => [['request_roll', { targetCharacterName: 'Brida', reason: 'Ler o rosto', dc: 12, failHarm: 'minor' }]] });
    t.act('Brida', 'Observo o rosto de quem responde para saber se mente');
    await t.turn();
    expect(t.pending()).toHaveLength(1);
    expect(t.pending()[0].stakes?.failure ?? []).toEqual([]);
  });

  it('na luta, recuperar a própria arma não cria outra', async () => {
    const line = 'Brida recupera a espada longa cravada no chão.';
    const t = table({ story: () => line, read: () => ({ changes: [{ a_status: 'concluido', b_nature: 'coisa_que_se_guarda', kind: 'item_gain', character: 'Brida', item: 'Espada', evidence: line }] }) });
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Ponte', enemies: [{ name: 'Guarda 1', hp: 14 }] });
    const before = t.hero('Brida').inventory.map((i) => [i.name, i.quantity]);
    t.act('Brida', 'Recuo para perto da mureta');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').inventory.map((i) => [i.name, i.quantity])).toEqual(before);
  });
});

describe('Memória longa, terceira volta', () => {
  it('a lembrança inventada vira acontecimento do roteiro, e o que o Mestre escreveu confirmando sai', async () => {
    const t = table({
      recall: () => ({ b_old_thing: 'anel de prata', c_to_remember: 'Anel de prata de Iracema em posse de Brida' }),
      brief: () => ({ beats: [{ cause: 'Iracema', text: 'Iracema reconhece o anel de prata.' }, { cause: 'mundo', text: 'O sino da torre toca.' }], npcs: [{ name: 'Iracema', cause: 'Brida', reaction: 'chora ao ver o anel', says: 'O capitão Ruz pediu perdão.' }] }),
    });
    t.act('Brida', 'Mostro o anel de prata que Iracema me deu e repito as palavras do capitão Ruz');
    await t.turn();
    await t.ai.backstageDone(t.id);
    const told = t.told.at(-1)!;
    expect(told.indexOf('Brida não tem anel prata nenhum')).toBeGreaterThan(told.indexOf('O que acontece, em ordem'));
    expect(told.indexOf('Brida não tem anel prata nenhum')).toBeLessThan(told.indexOf('O sino da torre toca'));
    expect(told).toMatch(/Ninguém na história conhece Ruz.*Iracema diz que nunca ouviu falar/);
    expect(told).not.toMatch(/reconhece o anel|chora ao ver|pediu perdão/);
    expect(db.getWorldFacts(t.id)).toEqual([]);
  });

  it('a marca deixada agora existe e fica guardada; gesto comum, não', async () => {
    for (const c_kind of ['marca_ou_esconderijo', 'gesto_comum']) {
      const t = table({ recall: () => ({ b_old_thing: 'marca de peixe', b_thing_is: c_kind === 'gesto_comum' ? 'objeto_novo' : 'objeto_dela_de_antes', c_kind, c_to_remember: 'Brida riscou uma marca de peixe no batente' }) });
      t.act('Brida', 'Risco uma marca de peixe no batente');
      await t.turn();
      await t.ai.backstageDone(t.id);
      expect(t.told.at(-1)).not.toMatch(/nunca apareceu na história/);
      expect(db.getWorldFacts(t.id)).toHaveLength(c_kind === 'gesto_comum' ? 0 : 1);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  const asking = { c_kind: 'pergunta_ou_lembranca', b_thing_is: 'nada', b_thing_past: 'nao_diz' };
  it.each([['a leitura diz que é um gesto', { c_kind: 'gesto_comum' }], ['a leitura não chegou', undefined]])('uma ação comum não recita o passado: %s', async (_n, read) => {
    const t = table({ ...(read ? { recall: () => read } : {}), brief: () => ({ a_answers: [{ a_who: 'Brida', b_about: 'promessa', c_basis: 'esta_registrado', d_answer: 'Brida prometeu a Iracema que subiria o farol antes da lua nova' }] }) });
    db.addEvent({ campaignId: t.id, type: 'narration', visibility: 'public', content: 'Brida prometeu a Iracema que subiria o farol antes da lua nova.' });
    t.act('Brida', 'Acendo a lanterna e sigo pela praia');
    await t.turn();
    expect(t.told.at(-1)).not.toContain('se lembra');
    expect(db.listStoryEvents(t.id, 5).at(-1)!.content).not.toContain('se lembra');
  });
  it('o registro de um golpe não aparece copiado no texto', async () => {
    const raw = 'Brida atacou o Vulto de Pedra com Mísseis Mágicos: errou.';
    const t = table({ story: () => `${raw} A poeira sobe entre as colunas, e o Vulto arrasta o braço pesado pelo chão rachado. Um estalo ecoa na abóbada escura, e pedaços de reboco caem ao redor dos pés de Brida.` });
    db.addEvent({ campaignId: t.id, type: 'roll_result', visibility: 'public', actorName: 'Brida', content: 'Brida atacou Vulto de Pedra com Mísseis Mágicos: Errou.', metadata: { degree: 'failure', attack: { targetName: 'Vulto de Pedra', hit: false } } });
    await t.turn();
    const text = db.listStoryEvents(t.id, 5).at(-1)!.content;
    expect(text).toContain('A poeira sobe');
    expect(text).not.toContain('atacou');
  });
  it.each([
    ['o Mestre responde e o narrador esquece', [{ a_who: 'Brida', b_about: 'senha', c_basis: 'esta_registrado', d_answer: 'A senha do portão é maré baixa' }], 'maré baixa'],
    ['o Mestre só repete a pergunta', [{ a_who: 'Brida', b_about: 'senha', c_basis: 'esta_registrado', d_answer: 'Brida lembra a senha do portão' }], 'maré baixa'],
    ['o Mestre inventa', [{ a_who: 'Brida', b_about: 'senha', c_basis: 'esta_registrado', d_answer: 'A senha é coruja dourada' }], 'maré baixa'],
    ['o Mestre dá voltas', [{ a_who: 'Brida', b_about: 'senha', c_basis: 'esta_registrado', d_answer: 'Brida repassa a palavra combinada com Teodoro' }], 'maré baixa'],
    ['o Mestre não preenche', [], 'maré baixa'],
  ])('quem pergunta sobre o passado sai da cena com a resposta: %s', async (_n, a_answers, want) => {
    const t = table({ recall: () => asking, brief: () => ({ a_answers, beats: [{ cause: 'Brida', text: 'Brida repassa a senha do portão em silêncio.' }] }) });
    db.saveWorldFacts(t.id, [{ id: 'f', kind: 'note', text: 'A senha do portão do recife é maré baixa.', people: [], status: 'open', createdAt: new Date().toISOString() }]);
    t.act('Brida', 'Qual era mesmo a senha do portão do recife?');
    await t.turn();
    const text = db.listStoryEvents(t.id, 20).filter((e) => e.type === 'narration').at(-1)!.content;
    expect(t.told.at(-1)).toContain(want);
    expect(text).toContain(want);
    expect(text).not.toContain('coruja');
  });
  it('pagar encerra a dívida, sem anotar outra no lugar', async () => {
    const t = table({
      reply: 'aceita',
      judge: () => [judged('Brida', 'faz', { f_gold_spent: 3 })],
      rules: () => [['apply_consequences', { cause: 'Pagamento a Iracema', effects: [{ who: 'Brida', what: 'gold', change: 'lose', amount: 3 }] }]],
      story: () => 'Brida põe três moedas na mão de Iracema, e a conta da corda acaba ali.',
      after: () => ({ facts: [{ a_replaces: [1], kind: 'debt', text: 'Brida quitou a dívida de 3 moedas com Iracema.', people: ['Brida', 'Iracema'], witnesses: [], evidence: 'Brida põe três moedas na mão de Iracema' }] }),
    });
    db.saveWorldFacts(t.id, [{ id: 'f', kind: 'debt', text: 'Brida deve 3 moedas a Iracema pela corda.', people: ['Brida', 'Iracema'], status: 'open', createdAt: new Date().toISOString() }]);
    t.act('Brida', 'Pago as três moedas que devo a Iracema');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(db.getWorldFacts(t.id)).toMatchObject([{ id: 'f', status: 'closed' }]);
    expect(JSON.stringify(db.listTurnTraces(t.id, 1)[0].steps)).toContain('1. Brida deve 3 moedas a Iracema pela corda.');
  });
  it('sem registro, o herói não sabe; e o que só existe na lembrança dele não vira verdade', async () => {
    let a_answers = [{ a_who: 'Brida', b_about: 'rei do norte', c_basis: 'nao_esta_registrado', d_answer: '' }];
    const t = table({ recall: () => asking, brief: () => ({ a_answers }) });
    t.act('Brida', 'Como se chamava o rei do norte?');
    await t.turn();
    expect(t.told.at(-1)).toContain('Brida procura na memória e não encontra');
    a_answers = [{ a_who: 'Brida', b_about: 'anel', c_basis: 'nao_esta_registrado', d_answer: '' }];
    t.act('Brida', 'Mostro o anel que Iracema me deu');
    await t.turn();
    expect(t.told.at(-1)).toMatch(/Brida não tem nem conhece anel de verdade|não encontra/);
    // O que está registrado não é negado, mesmo que o Mestre diga que não sabe.
    db.saveWorldFacts(t.id, [{ id: 'f', kind: 'note', text: 'Iracema deu um anel de prata a Brida no cais velho.', people: ['Brida'], status: 'open', createdAt: new Date().toISOString() }]);
    t.act('Brida', 'Mostro o anel que Iracema me deu');
    await t.turn();
    expect(t.told.at(-1)).not.toMatch(/não tem nem conhece/);
  });
  /** Como na prova com a IA real: o Mestre anotou "sem registro" e, na mesma resposta, deu o anel. */
  it.each<[string, Row | undefined]>([
    ['a leitura das falas não chegou', undefined],
    ['a leitura viu só uma lembrança', { c_kind: 'pergunta_ou_lembranca', b_thing_is: 'nada', b_thing_past: 'nao_diz' }],
    ['a leitura quis guardar a fala', { c_kind: 'juramento_ou_acordo', c_to_remember: 'anel de prata que Iracema me deu' }],
  ])('a lembrança inventada não entra no texto, na mochila nem nos fatos: %s', async (_n, read) => {
    const t = table({
      ...(read ? { recall: () => read } : {}),
      rules: () => [['apply_consequences', { cause: 'Brida mostra o anel', effects: [{ who: 'Brida', what: 'item', change: 'gain', name: 'Anel de prata', nature: 'coisa_que_se_guarda' }] }]],
      brief: () => ({ a_answers: [{ a_who: 'Brida', b_about: 'anel de prata', c_basis: 'nao_esta_registrado', d_answer: '' }], beats: [{ cause: 'Brida', text: 'Brida ergue o anel de prata diante da lanterna.' }] }),
      after: () => ({ facts: [{ a_replaces: [], kind: 'note', text: 'Iracema deu a Brida um anel de prata.', people: ['Brida'], witnesses: [], evidence: 'o anel de prata que Iracema me deu' }] }),
    });
    // A prata de outra coisa não prova o anel.
    db.addEvent({ campaignId: t.id, type: 'narration', visibility: 'public', content: 'Um castiçal de prata brilha sobre a mesa do armazém.' });
    t.act('Brida', 'Lembro bem. Mostro o anel de prata que Iracema me deu');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').inventory.some((i) => /anel/i.test(i.name))).toBe(false);
    expect(t.told.at(-1)).not.toContain('ergue o anel');
    expect(t.told.at(-1)).toMatch(/nunca apareceu na história/);
    expect(db.getWorldFacts(t.id)).toEqual([]);
  });
  /** A prova do 641c064: a leitura das falas acertou, o Mestre não respondeu nada sobre o passado, e o texto aceitou o anel. */
  it('a leitura da fala basta para negar, mesmo com um anel aqui e uma prata ali, e a negativa vale na pergunta seguinte', async () => {
    let read: Row = { b_old_thing: 'anel de prata', b_thing_is: 'objeto_dela_de_antes', b_thing_past: 'alguem_deu', c_kind: 'gesto_comum' };
    const t = table({
      recall: () => read,
      brief: () => ({ a_answers: [], beats: [{ cause: 'Brida', text: 'Brida coloca o anel de prata no dedo.' }], npcs: [{ name: 'Iracema', cause: 'Brida', reaction: 'sorri', says: 'Sim, eu te dei esse anel.' }] }),
    });
    t.world.upsertNPC({ campaignId: t.id, name: 'Iracema', role: 'Dona do armazém', publicSummary: 'Voz baixa.', location: 'Cais' });
    db.saveWorldFacts(t.id, [
      { id: 'a', kind: 'note', text: 'O faroleiro usava um anel de ferro.', people: [], status: 'open', createdAt: new Date().toISOString() },
      { id: 'b', kind: 'note', text: 'A lanterna da capela é de prata.', people: [], status: 'open', createdAt: new Date().toISOString() },
    ]);
    t.act('Brida', 'Mostro o anel de prata que Iracema me deu');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.told.at(-1)).toMatch(/Brida não tem anel prata nenhum/);
    expect(t.told.at(-1)).not.toMatch(/coloca o anel|eu te dei/);
    read = { b_old_thing: 'anel de prata', b_thing_is: 'objeto_dela_de_antes', b_thing_past: 'nao_diz', c_kind: 'pergunta_ou_lembranca' };
    t.act('Brida', 'Pergunto a Iracema se ela se lembra do anel de prata');
    await t.turn();
    expect(t.told.at(-1)).toMatch(/Brida não tem anel prata nenhum/);
    expect(t.told.at(-1)).not.toContain('eu te dei');
  });
  it.each(['na ficha', 'na história'])('o objeto lembrado que existe continua aceito: %s', async (where_) => {
    const t = table({ recall: () => ({ b_old_thing: 'anel de prata', b_thing_is: 'objeto_dela_de_antes', b_thing_past: 'alguem_deu', c_kind: 'gesto_comum' }), brief: () => ({ beats: [{ cause: 'Brida', text: 'Brida coloca o anel de prata no dedo.' }] }) });
    if (where_ === 'na ficha') db.saveCharacter(withItem(t.hero('Brida'), { name: 'Anel de Prata' }));
    else db.addEvent({ campaignId: t.id, type: 'narration', visibility: 'public', content: 'Iracema põe um anel de prata na palma de Brida.' });
    t.act('Brida', 'Coloco no dedo o anel de prata que Iracema me deu');
    await t.turn();
    expect(t.told.at(-1)).toContain('coloca o anel');
    expect(t.told.at(-1)).not.toContain('nunca apareceu');
  });
  it('a resposta do passado não leva o rótulo do registro', async () => {
    const t = table({ recall: () => ({ c_kind: 'pergunta_ou_lembranca' }), brief: () => ({ a_answers: [{ a_who: 'Brida', b_about: 'chave', c_basis: 'esta_registrado', d_answer: 'Anotação: a chave ficou sob a figueira' }] }) });
    db.saveWorldFacts(t.id, [{ id: 'a', kind: 'note', text: 'A chave ficou sob a figueira.', people: [], status: 'open', createdAt: new Date().toISOString() }]);
    t.act('Brida', 'Onde deixamos a chave?');
    await t.turn();
    expect(t.told.at(-1)).toContain('figueira');
    expect(db.listStoryEvents(t.id, 5).map((e) => e.content).join(' ') + t.told.at(-1)).not.toContain('se lembra: Anotação');
  });
  it('nem pela outra ferramenta que mexe na ficha', async () => {
    const t = table({ rules: () => [['update_character', { characterName: 'Brida', addItem: 'Anel de prata' }]], brief: () => ({ a_answers: [{ a_who: 'Brida', b_about: 'anel de prata', c_basis: 'nao_esta_registrado', d_answer: '' }] }) });
    t.act('Brida', 'Mostro o anel de prata que Iracema me deu');
    await t.turn();
    expect(t.hero('Brida').inventory.some((i) => /anel/i.test(i.name))).toBe(false);
  });
  it('o que se acha procurando agora entra na mochila, mesmo sem registro antes', async () => {
    const t = table({
      judge: () => [judged('Brida', 'procura', { k_can_fail: false })],
      rules: () => [['apply_consequences', { cause: 'Brida acha o anel', effects: [{ who: 'Brida', what: 'item', change: 'gain', name: 'Anel de prata', nature: 'coisa_que_se_guarda' }] }]],
      brief: () => ({ a_answers: [{ a_who: 'Brida', b_about: 'anel de prata', c_basis: 'nao_esta_registrado', d_answer: '' }] }),
    });
    t.act('Brida', 'Procuro um anel de prata na gaveta');
    await t.turn();
    expect(t.hero('Brida').inventory.some((i) => /anel/i.test(i.name))).toBe(true);
  });
  it.each([['a_historia_negou', 0], ['a_historia_aceitou', 1]])('o que o Mestre negou não fica guardado: %s', async (status, left) => {
    const t = table({
      recall: () => ({ c_kind: 'marca_ou_esconderijo', c_to_remember: 'Enterro minha faca sob a figueira' }),
      story: () => 'Brida leva a mão ao cinto e não encontra faca nenhuma. A terra sob a figueira continua intacta.',
      after: () => ({ a_spoken: [{ number: 1, status }], facts: status === 'a_historia_negou' ? [{ a_replaces: [], kind: 'note', text: 'Brida enterrou a faca sob a figueira.', people: ['Brida'], witnesses: [], evidence: 'Enterro minha faca sob a figueira' }] : [] }),
    });
    t.act('Brida', 'Enterro minha faca sob a figueira');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(db.getWorldFacts(t.id)).toHaveLength(left);
  });

  it('pergunta não vira fato, e a leitura que demora não segura a cena mas ainda guarda', async () => {
    const t = table({ recall: () => ({ c_to_remember: 'Brida pergunta quem foi a última pessoa a subir no farol' }) });
    t.act('Brida', 'Quem foi a última pessoa a subir no farol?');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(db.getWorldFacts(t.id)).toEqual([]);
    db.close();
    const slow = table({ recallMs: 2000, recall: () => ({ c_to_remember: 'Brida escondeu a corda atrás do barril de sal' }) });
    slow.act('Brida', 'Escondo a corda atrás do barril de sal');
    const began = Date.now();
    await slow.turn();
    expect(Date.now() - began).toBeLessThan(1500);
    await slow.ai.backstageDone(slow.id);
    expect(db.getWorldFacts(slow.id).map((f) => f.text)).toEqual(['Brida: Escondo a corda atrás do barril de sal']);
  });

  it('o que se entrega ao colega chega a ele, mesmo que a IA troque quem recebe', async () => {
    for (const g_item_to of ['', 'Iracema']) {
      const t = table({ reply: 'aceita', gets: 'Teodoro', judge: () => [judged('Brida', 'faz', { g_item_lost: 'Poção de Cura', g_item_to })] });
      db.saveCharacter(withItem(t.hero('Brida'), { name: 'Poção de Cura', type: 'consumable' }));
      const count = (n: string) => t.hero(n).inventory.filter((i) => i.name === 'Poção de Cura').reduce((a, i) => a + i.quantity, 0);
      const had = [count('Brida'), count('Teodoro')];
      t.act('Brida', 'Entrego uma Poção de Cura a Teodoro');
      await t.turn();
      await t.ai.backstageDone(t.id);
      expect([count('Brida') - had[0], count('Teodoro') - had[1]], g_item_to).toEqual([-1, 1]);
      expect(t.hero('Brida').inventory.some((i) => i.name === 'Teodoro')).toBe(false);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('a corda comprada há muitas cenas não é cobrada de novo; escondida, volta de graça; outra paga vale', async () => {
    let paying = 2;
    const t = table({
      reply: 'aceita',
      gets: 'corda',
      judge: () => [judged('Brida', 'faz', { f_gold_spent: paying })],
      rules: () => [['apply_consequences', { cause: 'Corda', effects: [{ who: 'Brida', what: 'gold', change: 'lose', amount: 2 }, { who: 'Brida', what: 'item', change: 'gain', name: 'Corda', nature: 'coisa_que_se_guarda' }] }]],
    });
    const { gold } = t.hero('Brida');
    const ropes = () => t.hero('Brida').inventory.filter((i) => i.name.toLowerCase() === 'corda').reduce((n, i) => n + i.quantity, 0);
    const play = async (text: string) => {
      t.act('Brida', text);
      await t.turn();
      await t.ai.backstageDone(t.id);
      return [gold - t.hero('Brida').gold, ropes()];
    };
    expect(await play('Compro a corda por duas moedas')).toEqual([2, 1]);
    for (let i = 0; i < 6; i++) db.addEvent({ campaignId: t.id, type: 'narration', visibility: 'public', content: `O vento muda ${i}.` });
    paying = 0;
    expect(await play('Examino o bote velho')).toEqual([2, 1]);
    const sheet = t.hero('Brida');
    db.saveCharacter({ ...sheet, inventory: sheet.inventory.filter((i) => i.name.toLowerCase() !== 'corda') });
    expect(await play('Busco a corda no esconderijo')).toEqual([2, 1]);
    paying = 2;
    expect(await play('Compro outra corda por duas moedas')).toEqual([4, 2]);
  });
});

describe('Décima sexta medição na mesa de verdade', () => {
  it('atacar uma porta pede um teste, por qualquer caminho, e nunca abre luta', async () => {
    const door = 'porta da capela';
    const tools: Array<Tool | undefined> = [undefined, ['start_combat', { mapTitle: 'Capela', enemies: [{ name: 'Porta da Capela', hp: 14 }] }], ['resolve_attack', { attackerName: 'Brida', targetName: 'Porta da capela' }], ['request_roll', { targetCharacterName: 'Brida', reason: 'Arrombar', dc: 13 }]];
    for (const tool of tools)
      for (const h_opposed of ['', 'coisa', door]) {
        const t = table({ judge: () => [judged('Brida', 'ataca', { h_opposed, h_opposed_is: 'coisa' })], rules: () => (tool ? [tool] : []) });
        t.act('Brida', `Ataco a ${door}`);
        await t.turn();
        expect(Boolean(db.getCombat(t.id)?.active), `${tool?.[0]} ${h_opposed}`).toBe(false);
        expect(t.pending().map((d) => Boolean(d.attack))).toEqual([false]);
        db.close();
      }
    db = new GameDatabase(':memory:');
  });

  it('a luta aberta por engano contra um objeto se desfaz quando o árbitro volta; contra gente, não', async () => {
    for (const foe of ['Porta', 'Guarda']) {
      let answers = false;
      const t = table({ judge: () => { if (!answers) throw new Error('sem resposta'); return [judged('Brida', 'ataca', { h_opposed: 'coisa', h_opposed_is: 'coisa' })]; }, rules: () => (answers ? [] : [['start_combat', { mapTitle: 'Capela', enemies: [{ name: foe, hp: 14 }] }]]) });
      // O árbitro não respondeu, e a luta abriu sem ninguém saber contra o quê.
      t.act('Brida', `Avanço para ${foe}`);
      await t.turn();
      expect(t.foes()).toHaveLength(1);
      for (const d of t.pending()) db.saveDiceRequest({ ...d, resolved: true });
      answers = true;
      t.act('Brida', 'Ataco a porta de novo');
      await t.turn();
      expect(Boolean(db.getCombat(t.id)?.active), foe).toBe(foe === 'Guarda');
      expect(db.listStoryEvents(t.id, 50).some((e) => e.metadata?.card === 'fight')).toBe(false);
      if (foe === 'Porta') expect(t.pending().map((d) => Boolean(d.attack))).toEqual([false]);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('o golpe atrasado não reabre a luta que acabou', async () => {
    for (const judge of [() => [judged('Brida', 'ataca', { h_opposed: 'Guarda da Ponte 2' })], undefined])
      for (const tool of [undefined, ['resolve_attack', { attackerName: 'Brida', targetName: 'Guarda da Ponte 2' }]] as Array<Tool | undefined>) {
        const t = table({ judge, rules: () => (tool ? [tool] : []), brief: () => ({ beats: [{ cause: 'Guarda da Ponte 1', text: 'O guarda cai.' }] }) });
        t.world.startCombat({ campaignId: t.id, mapTitle: 'Ponte', enemies: [{ name: 'Guarda da Ponte 1', hp: 1 }, { name: 'Guarda da Ponte 2', hp: 1 }] });
        const map = db.getTacticalMap(t.id)!;
        db.saveTacticalMap(t.id, { ...map, tokens: map.tokens.map((x) => (x.characterId ? x : { ...x, hpCurrent: 0 })) });
        t.act('Brida', 'Ataco Guarda da Ponte 2 com a minha arma!');
        t.world.closeWonFight(t.id);
        await t.turn();
        expect(Boolean(db.getCombat(t.id)?.active)).toBe(false);
        expect(t.foes().map((f) => f.name)).toEqual(['Guarda da Ponte 1', 'Guarda da Ponte 2']);
        expect(t.pending()).toEqual([]);
        db.close();
      }
    db = new GameDatabase(':memory:');
  });

  it('convencer alguém não abre um dado que fere; escalar, sim', async () => {
    for (const [attribute, hurts] of [['CAR', false], ['FOR', true]] as const) {
      const t = table({
        judge: () => [judged('Brida', 'faz', { h_opposed: 'Iracema', h_opposed_is: 'pessoa_ou_criatura', d_harm: hurts ? 'moderate' : 'none' })],
        rules: () => [['request_roll', { targetCharacterName: 'Brida', reason: 'Tentar', dc: 13, attribute, failHarm: 'moderate', onFailure: [{ who: 'Brida', what: 'hp', change: 'lose', intensity: 'moderate' }] }]],
      });
      t.act('Brida', 'Tento de novo com Iracema');
      await t.turn();
      expect((t.pending()[0].stakes?.failure ?? []).length > 0, attribute).toBe(hurts);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });
});

describe('Décima sétima medição na mesa de verdade', () => {
  it('largar a espada no chão ou tirar a armadura tira da ficha, mesmo com o Mestre cuidando de outra coisa da pessoa', async () => {
    for (const [item, to, is] of [['Espada Longa', 'chão do cais', 'lugar'], ['Armadura de Anéis', 'ninguém', 'ninguem']])
      for (const busy of [false, true]) {
        const t = table({
          reply: 'recusada',
          judge: () => [judged('Brida', 'faz', { g_item_lost: item, g_item_to: to, g_item_to_is: is, k_can_fail: false })],
          rules: () => (busy ? [['apply_consequences', { cause: 'Achado', effects: [{ who: 'Brida', what: 'item', change: 'gain', name: 'Concha', nature: 'coisa_que_se_guarda' }] }]] : []),
        });
        db.saveCharacter({ ...withItem(t.hero('Brida'), { name: item, type: item.startsWith('Esp') ? 'weapon' : 'armor' }), });
        const b = t.hero('Brida');
        db.saveCharacter({ ...b, inventory: [...b.inventory.filter((i) => i.name !== item), { ...b.inventory.find((i) => i.name === item)!, quantity: 1, equipped: true }] });
        t.act('Brida', `Largo minha ${item} no chão do cais e sigo sem ela`);
        await t.turn();
        await t.ai.backstageDone(t.id);
        expect(t.hero('Brida').inventory.map((i) => i.name), `${item} ${busy}`).not.toContain(item);
        db.close();
      }
    db = new GameDatabase(':memory:');
  });

  it('a memória guarda as palavras do jogador: uma senha que ninguém disse não entra', async () => {
    const t = table({ recall: () => ({ c_kind: 'senha_ou_nome', c_to_remember: "A senha combinada com Brida é 'Lira'" }) });
    t.act('Brida', 'Lembro da senha que Teodoro combinou comigo e digo a resposta certa');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(JSON.stringify(db.getWorldFacts(t.id))).not.toMatch(/Lira/);
  });

  it('só se estranha o objeto que o jogador afirma ter recebido: examinar o altar ou perguntar pelo remédio, não', async () => {
    const cases: Array<[string, string, string, boolean]> = [
      ['Mostro o anel que Iracema me deu', 'anel', 'alguem_deu', true],
      ['Examino o altar e o livro', 'altar', 'nao_diz', false],
      ['Apago nossas pegadas com um galho', 'galho', 'nao_diz', false],
      ['Com quem ficou o remédio que eu trazia?', 'remédio', 'alguem_deu', false],
    ];
    for (const [speech, b_old_thing, b_thing_past, strange] of cases) {
      const t = table({ recall: () => ({ b_old_thing, b_thing_is: 'objeto_dela_de_antes', b_thing_past, c_kind: 'gesto_comum' }) });
      t.act('Brida', speech);
      await t.turn();
      expect(/a mão está vazia/.test(t.told.at(-1)!), speech).toBe(strange);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('perguntar com quem está a poção não dá outra ao colega; entregar dá', async () => {
    for (const gives of [false, true]) {
      const t = table({
        judge: () => [judged('Brida', gives ? 'faz' : 'pergunta', gives ? { g_item_lost: 'Poção de Cura', g_item_to: 'Teodoro', g_item_to_is: 'pessoa' } : {})],
        recall: () => ({ b_old_thing: 'poção', b_thing_is: 'objeto_dela_de_antes', b_thing_past: 'nao_diz', c_kind: 'pergunta_ou_lembranca' }),
        rules: () => [['apply_consequences', { cause: 'Poção', effects: [{ who: 'Teodoro', what: 'item', change: 'gain', name: 'Poção de Cura', nature: 'coisa_que_se_guarda' }] }]],
      });
      db.saveCharacter(withItem(t.hero('Brida'), { name: 'Poção de Cura', type: 'consumable' }));
      const count = () => t.hero('Teodoro').inventory.filter((i) => i.name === 'Poção de Cura').reduce((n, i) => n + i.quantity, 0);
      const had = count();
      t.act('Brida', gives ? 'Entrego minha Poção de Cura a Teodoro' : 'Confiro nossas mochilas: quem está com a minha Poção de Cura?');
      await t.turn();
      await t.ai.backstageDone(t.id);
      expect(count() - had, String(gives)).toBe(gives ? 1 : 0);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('a oferta é lida em duas perguntas: pegar com desdém e responder é aceitar; recusar e ficar com as moedas, não', () => {
    db = new GameDatabase(':memory:');
    const brida = { id: 'b', name: 'Brida', inventory: [] } as never;
    const read = (c_payment: string, c_request: string) =>
      parseOffers({ text: '', inputTokens: 0, outputTokens: 0, toolCalls: [{ id: 'x', name: 'judge_offers', arguments: { offers: [{ a_character: 'Brida', b_reply: '', c_payment, c_request, d_gets: '', e_gets_is: 'nada' }] } }] }, [brida], [{ actor: 'Brida', text: 'Pago 2 moedas' }])!.refused;
    expect(read('com_a_outra_pessoa', 'atendeu')).toEqual([]);
    expect(read('com_a_outra_pessoa', 'nada_foi_pedido')).toEqual([]);
    expect(read('nao_mostra', 'atendeu')).toEqual([]);
    expect(read('com_a_outra_pessoa', 'negou')).toEqual(['Brida']);
    expect(read('com_a_outra_pessoa', 'ainda_nao_respondeu')).toEqual(['Brida']);
    expect(read('com_quem_ofereceu', 'atendeu')).toEqual(['Brida']);
    expect(read('com_quem_ofereceu', 'nada_foi_pedido')).toEqual(['Brida']);
    expect(read('nao_mostra', 'nada_foi_pedido')).toEqual(['Brida']);
  });

  it('a promessa cumprida se encerra mesmo quando a IA copia a promessa no lugar do trecho; só citada, continua', () => {
    db = new GameDatabase(':memory:');
    const fact = { id: 'f', kind: 'promise', status: 'open', createdAt: '', people: ['Teodoro', 'Iracema'], text: 'Teodoro promete a Iracema acender uma vela azul por Anselmo na capela antes da lua nova' } as never;
    const npcs = ['Iracema', 'Anselmo'].map((name) => ({ name })) as never;
    const close = (narration: string, outcome = 'cumprido') =>
      parseLedgerNews({ text: '', inputTokens: 0, outputTokens: 0, toolCalls: [{ id: 'x', name: 'update_backstage', arguments: { settled: JSON.stringify([{ number: 1, outcome, evidence: 'Teodoro promete a Iracema acender uma vela azul por Anselmo na capela antes da lua nova' }]) } }] }, { narration, playerActions: [], facts: [fact], npcs }).news.settled;
    expect(close('Teodoro acende uma vela azul por Anselmo na capela, como prometeu a Iracema. Ela arde firme.')).toEqual(['f']);
    expect(close('Teodoro acende uma vela azul por Anselmo na capela, como prometeu a Iracema.', 'so_citado')).toEqual([]);
    expect(close('Brida acende uma vela azul na capela.')).toEqual([]);
    expect(close('Uma vela azul se acende sozinha na capela.')).toEqual([]);
    expect(close('Teodoro olha a capela de longe.')).toEqual([]);
  });

  it('sem vaga, a leitura das lembranças cede a vez à cena e guarda o que foi dito depois dela', async () => {
    const t = table({ recall: () => ({ c_kind: 'marca_ou_esconderijo', c_to_remember: 'Escondo a corda atrás do barril de sal' }) });
    const seen = nvidia(t, (stage, nth) => (stage === 'read_memories' && nth === 1 ? 'NVIDIA NIM recusou (429)' : undefined));
    t.act('Brida', 'Escondo a corda atrás do barril de sal');
    hurry();
    await t.turn();
    expect(seen.read_memories).toBe(1);
    await t.ai.backstageDone(t.id);
    vi.restoreAllMocks();
    expect(seen.read_memories).toBe(2);
    expect(db.getWorldFacts(t.id).map((f) => f.text)).toEqual(['Brida: Escondo a corda atrás do barril de sal']);
  });
});

describe('Décima oitava medição na mesa de verdade', () => {
  const nothing = { h_opposed: '', h_opposed_is: 'nada' };
  const opens: Array<Tool | undefined> = [undefined, ['start_combat', { mapTitle: 'Armazém', enemies: [{ name: 'Porta', hp: 14 }] }], ['resolve_attack', { attackerName: 'Brida', targetName: 'Porta' }]];

  it('o árbitro não soube dizer o que é golpeado: a pergunta à parte separa a porta do guarda', async () => {
    for (const tool of opens) {
      const t = table({ target: 'objeto_ou_construcao', judge: () => [judged('Brida', 'ataca', { ...nothing, d_harm: 'moderate' })], rules: () => (tool ? [tool] : []) });
      const { hpCurrent } = t.hero('Brida');
      for (let i = 0; i < 2; i++) {
        t.act('Brida', 'Ataco a porta trancada do armazém');
        await t.turn();
        await t.ai.backstageDone(t.id);
        expect(Boolean(db.getCombat(t.id)?.active), `${tool?.[0]} ${i}`).toBe(false);
      }
      expect(new Set(t.pending().map((d) => Boolean(d.attack)))).toEqual(new Set([false]));
      expect(t.hero('Brida').hpCurrent).toBe(hpCurrent);
      expect(db.listStoryEvents(t.id, 50).filter((e) => e.type === 'narration').every((e) => !/permanece sob tensão/.test(e.content))).toBe(true);
      db.close();
    }
    const t = table({ target: 'ser_vivo_ou_criatura', judge: () => [judged('Brida', 'ataca', nothing)] });
    t.act('Brida', 'Ataco o guarda do armazém');
    await t.turn();
    // "Guarda do armazém" é um guarda só: "do" não é dois.
    expect(t.foes()).toHaveLength(1);
    db.close();
    const two = table({ judge: () => [judged('Brida', 'ataca', { h_opposed: 'guardas' })] });
    two.act('Brida', 'Ataco os dois guardas do armazém');
    await two.turn();
    expect(two.foes()).toHaveLength(2);
  });

  it('a espada cravada no inimigo não vira uma segunda espada', async () => {
    const t = table({
      judge: () => [judged('Brida', 'ataca', { h_opposed: 'Guarda' })],
      rules: () => [['apply_consequences', { cause: 'Golpe', effects: [{ who: 'Brida', what: 'item', change: 'gain', name: 'Espada Longa (cravada no guarda)', nature: 'coisa_que_se_guarda' }] }]],
    });
    db.saveCharacter(withItem(t.hero('Brida'), { name: 'Espada Longa', type: 'weapon' }));
    const before = t.hero('Brida').inventory.map((i) => [i.name, i.quantity]);
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Ponte', enemies: [{ name: 'Guarda', hp: 30 }] });
    t.act('Brida', 'Cravo a espada no guarda');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').inventory.map((i) => [i.name, i.quantity])).toEqual(before);
  });
});

describe('Resposta curta do Mestre', () => {
  it('com um dado pedido, o roteiro pode vir sem acontecimentos: a cena sai sem pedir outro', async () => {
    const t = table({
      judge: () => [judged('Brida', 'procura')],
      rules: () => [['request_roll', { targetCharacterName: 'Brida', reason: 'Achar pegadas', dc: 13 }]],
      brief: () => ({ beats: [], hook: undefined }),
    });
    const asked: string[] = [];
    const { customProviders: all } = t.ai as unknown as { customProviders: Map<string, { generate: (r: AIGenerateParams) => Promise<AIGenerateResult> }> };
    const mine = all.get('teste')!;
    all.set('teste', { ...mine, generate: (r: AIGenerateParams) => (asked.push(`${r.toolChoice}:${r.tools?.length ?? 0}`), mine.generate(r)) });
    t.act('Brida', 'Procuro pegadas no píer');
    const { narrationEvent } = await t.turn();
    expect(asked.filter((a) => a.startsWith('direct_scene'))).toHaveLength(1);
    expect(t.pending()).toHaveLength(1);
    expect(t.told.at(-1)).toMatch(/AINDA NÃO ACONTECEU.*Procuro pegadas/s);
    expect(narrationEvent?.content).toMatch(/areia range/);
  });

  it('as regras escritas como texto, com um fecho trocado, ainda chegam ao servidor', () => {
    db = new GameDatabase(':memory:');
    const roll = { tool: 'request_roll', args: { targetCharacterName: 'Brida', reason: 'Achar "pegadas" no píer]', dc: 13 } };
    const pay = { tool: 'apply_consequences', args: { cause: 'Corda', effects: [{ who: 'Brida', what: 'gold', change: 'lose', amount: 2 }] } };
    const good = JSON.stringify([roll, pay]);
    const read = (a_rules: unknown) => rulesIn({ id: 'x', name: 'direct_scene', arguments: { a_rules } }, ['request_roll', 'apply_consequences']).map((c) => ({ tool: c.name, args: c.arguments }));
    for (const broken of [good, [roll, pay], good.slice(0, -1), good.slice(0, -4), good.replace('}]}}]', '}}}]'), `${good}}`, good.replace(/\}\]$/, ']')]) expect(read(broken), String(broken)).toEqual([roll, pay]);
    expect(read('nada muda')).toEqual([]);
  });
});

it('sem o árbitro, só paga quem disse o valor', async () => {
  const both = ['Brida', 'Teodoro'].map((who) => ({ who, what: 'gold', change: 'lose', amount: 5 }));
  const t = table({ rules: () => [['apply_consequences', { cause: 'Pagamento a Iracema', effects: both }]], reply: 'aceita', getsIs: 'informacao' });
  const had = [t.hero('Brida').gold, t.hero('Teodoro').gold];
  t.act('Brida', 'Ofereço 5 moedas em troca de uma informação');
  t.act('Teodoro', 'Observo a rua em silêncio');
  await t.turn();
  await t.ai.backstageDone(t.id);
  expect([t.hero('Brida').gold, t.hero('Teodoro').gold]).toEqual([had[0] - 5, had[1]]);
});

describe('Décima nona medição na mesa de verdade', () => {
  const nothing = { h_opposed: '', h_opposed_is: 'nada' };
  const roll = (against: string): Tool => ['request_roll', { targetCharacterName: 'Brida', reason: 'Arrombar a porta', attribute: 'FOR', dc: 13, against }];
  const fight = (against: string): Tool[] => [['start_combat', { mapTitle: 'Armazém', enemies: [{ name: 'Porta', hp: 14 }], against }], ['resolve_attack', { attackerName: 'Brida', targetName: 'Porta', against }]];

  it('o Mestre diz contra o que é o golpe, e nenhum outro pedido sai para isso', async () => {
    for (const rules of [() => [roll('objeto_ou_construcao')], () => fight('objeto_ou_construcao')]) {
      for (const row of [nothing, { h_opposed: 'Brida', h_opposed_is: 'pessoa_ou_criatura' }]) {
        const t = table({ rules, judge: () => [judged('Brida', 'ataca', row)] });
        const seen = nvidia(t, () => undefined);
        t.act('Brida', 'Ataco a porta trancada da capela');
        await t.turn();
        await t.ai.backstageDone(t.id);
        expect(Boolean(db.getCombat(t.id)?.active)).toBe(false);
        expect(t.pending()).toMatchObject([{ targetCharacterName: 'Brida' }]);
        expect(t.pending()[0].attack).toBeFalsy();
        expect(seen.judge_targets).toBeUndefined();
        db.close();
      }
    }
    // No golpe, a palavra do Mestre basta. Em um teste, que pode ser de outra coisa, a pergunta separada confirma.
    for (const [rules, target] of [[() => [['resolve_attack', { attackerName: 'Brida', targetName: 'Guarda do armazém', against: 'ser_vivo_ou_criatura' }] as Tool], undefined], [() => [roll('ser_vivo_ou_criatura')], 'ser_vivo_ou_criatura']] as Array<[() => Tool[], string | undefined]>) {
      const t = table({ rules, target, judge: () => [judged('Brida', 'ataca', nothing)] });
      t.act('Brida', 'Ataco o guarda do armazém');
      await t.turn();
      expect(t.foes()).toHaveLength(1);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('com o árbitro recusado, a porta ainda não vira inimigo, e o guarda vira', async () => {
    for (const rules of [() => [roll('objeto_ou_construcao')], () => fight('objeto_ou_construcao')]) {
      const t = table({ rules });
      t.act('Brida', 'Ataco a porta trancada da capela');
      await t.turn();
      await t.ai.backstageDone(t.id);
      expect(Boolean(db.getCombat(t.id)?.active)).toBe(false);
      expect(t.pending()).toHaveLength(1);
      expect(t.pending()[0].attack).toBeFalsy();
      db.close();
    }
    const t = table({ rules: () => [roll('ser_vivo_ou_criatura')] });
    t.act('Brida', 'Ataco o guarda do armazém');
    await t.turn();
    expect(t.foes()).toHaveLength(1);
  });

  it('ninguém soube dizer o que é golpeado: abre um teste, a menos que o roteiro mostre um inimigo', async () => {
    const t = table({ judge: () => [judged('Brida', 'ataca', nothing)] });
    t.act('Brida', 'Ataco a porta trancada da capela');
    await t.turn();
    expect(Boolean(db.getCombat(t.id)?.active)).toBe(false);
    expect(t.pending()).toHaveLength(1);
    db.close();
    const foe = table({ judge: () => [judged('Brida', 'ataca', nothing)], brief: () => ({ beats: [{ cause: 'Vulto', text: 'O vulto avança com um gancho.' }] }) });
    foe.act('Brida', 'Ataco a ameaça mais próxima');
    await foe.turn();
    expect(foe.foes().map((f) => f.name)).toEqual(['Vulto']);
  });

  it('o que se larga sai da ficha mesmo que o Mestre só o tenha guardado', async () => {
    const t = table({
      judge: () => [judged('Brida', 'faz', { g_item_lost: 'Espada Longa', g_item_to: 'ninguém', g_item_to_is: 'ninguem' })],
      rules: () => [['apply_consequences', { cause: 'Brida guarda a espada', effects: [{ who: 'Brida', what: 'equipped', change: 'lose', name: 'Espada Longa', nature: 'coisa_que_se_guarda' }] }]],
    });
    t.act('Brida', 'Largo minha Espada Longa no chão e sigo sem ela');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').inventory.map((i) => i.name)).not.toContain('Espada Longa');
  });
});

describe('Vigésima medição na mesa de verdade', () => {
  it('a ficha da cena nova é acertada sem esperar os bastidores da anterior', async () => {
    let free = () => {};
    let tidied = 0;
    const stuck = new Promise<void>((r) => (free = r));
    const t = table({ read: () => ({ changes: [{ a_status: 'concluido', b_nature: 'coisa_que_se_guarda', c_wound: 'nenhum_ferimento', kind: 'gold_gain', character: 'Brida', amount: 3, evidence: 'um velho põe 3 moedas na mão de Brida' }] }), story: () => (tidied === 0 ? 'O vento sopra forte sobre o cais vazio, e a lanterna balança.' : 'No cais, um velho põe 3 moedas na mão de Brida e segue o seu caminho sem olhar para trás.') });
    const had = t.hero('Brida').gold;
    nvidia(t, () => undefined);
    const { customProviders: all } = t.ai as unknown as { customProviders: Map<string, { generate: (r: AIGenerateParams) => Promise<AIGenerateResult> }> };
    const mine = all.get('nvidia')!.generate;
    all.get('nvidia')!.generate = async (r) => {
      if (r.toolChoice === 'update_backstage' && ++tidied === 1) await stuck;
      // A conferência passa do prazo da cena.
      if (r.toolChoice === 'report_narrated_changes') {
        await new Promise((ok) => setTimeout(ok, 150));
        if (tidied === 0) return { text: '', toolCalls: [{ id: 'r', name: r.toolChoice, arguments: { changes: [], actors: [], rolls: [] } }], inputTokens: 1, outputTokens: 1 };
      }
      return mine(r);
    };
    t.act('Brida', 'Espero um pouco');
    await t.turn();
    await vi.waitFor(() => expect(tidied).toBe(1), { timeout: 3000 });
    t.act('Brida', 'Caminho até o cais');
    await t.turn();
    await vi.waitFor(() => expect(t.hero('Brida').gold).toBe(had + 3), { timeout: 3000 });
    expect(tidied).toBe(1);
    free();
    await t.ai.backstageDone(t.id);
  });

  it('o que a cena anterior recusou não volta ao bolso na seguinte', async () => {
    let refund = false;
    const t = table({
      judge: () => (refund ? [] : [judged('Brida', 'faz', { f_gold_spent: 2 })]),
      reply: 'recusada',
      rules: () => (refund ? [['apply_consequences', { cause: 'Pagamento recusado de Brida', effects: [{ who: 'Brida', what: 'gold', change: 'gain', amount: 2, nature: 'numero_da_ficha' }] }]] : []),
    });
    const had = t.hero('Brida').gold;
    t.act('Brida', 'Ofereço 2 moedas para Iracema contar a verdade');
    await t.turn();
    await t.ai.backstageDone(t.id);
    refund = true;
    t.act('Brida', 'Olho o mar');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').gold).toBe(had);
  });

  it('pagar por informação não tira da mochila o que ninguém citou', async () => {
    const t = table({
      judge: () => [judged('Brida', 'faz', { f_gold_spent: 2 })],
      reply: 'aceita',
      getsIs: 'informacao',
      rules: () => [['apply_consequences', { cause: 'Pagamento a Iracema', effects: [{ who: 'Brida', what: 'item', change: 'lose', name: 'Corda', nature: 'coisa_que_se_guarda' }] }]],
    });
    db.saveCharacter(withItem(t.hero('Brida'), { name: 'Corda', type: 'misc' }));
    t.act('Brida', 'Pago 2 moedas para Iracema contar quem mora no farol');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').inventory.map((i) => i.name)).toContain('Corda');
  });
});

describe('Vigésima primeira medição na mesa de verdade', () => {
  const nothing = { h_opposed: '', h_opposed_is: 'nada' };
  const item = (who: string, change: string, name: string, extra: Row = {}): Row => ({ who, what: 'item', change, name, itemType: 'weapon', nature: 'coisa_que_se_guarda', ...extra });
  const give = (cause: string, ...effects: Row[]): Tool[] => [['apply_consequences', { cause, effects }]];
  const count = (t: ReturnType<typeof table>, who: string, name: string) => t.hero(who).inventory.filter((i) => i.name === name).reduce((n, i) => n + i.quantity, 0);
  const daggers = (t: ReturnType<typeof table>) => db.saveCharacter(withItem(t.hero('Teodoro'), { name: 'Adagas Gêmeas', type: 'weapon' }));
  const play = async (t: ReturnType<typeof table>) => {
    await t.turn();
    await t.ai.backstageDone(t.id);
  };

  it('um teste contra alguém vivo não transforma em inimigo a porta que a pessoa golpeia', async () => {
    for (const target of ['objeto_ou_construcao', undefined]) {
      const t = table({
        target,
        judge: () => [judged('Brida', 'ataca', nothing)],
        rules: () => [['request_roll', { targetCharacterName: 'Brida', reason: 'Entrar no armazém sem ser vista', attribute: 'DES', dc: 13, against: 'ser_vivo_ou_criatura' }]],
      });
      t.act('Brida', 'Ataco a porta trancada do armazém');
      await play(t);
      expect(Boolean(db.getCombat(t.id)?.active)).toBe(false);
      expect(t.pending()).toHaveLength(1);
      db.close();
    }
    db = new GameDatabase(':memory:');
  });

  it('continuar com a arma não é ganhar outra', async () => {
    const t = table({ rules: () => give('Teodoro segue armado', item('Teodoro', 'keep', 'Adagas Gêmeas')) });
    daggers(t);
    t.act('Brida', 'Olho o mar');
    await play(t);
    expect(count(t, 'Teodoro', 'Adagas Gêmeas')).toBe(1);
  });

  it('usar a arma não a gasta, mesmo que o Mestre diga para onde ela foi', async () => {
    const t = table({
      judge: () => [judged('Teodoro', 'ataca', { h_opposed: 'a porta', h_opposed_is: 'coisa' })],
      rules: () => give('Teodoro ataca a porta', item('Teodoro', 'lose', 'Adaga Gêmea', { to: 'ninguém' })),
    });
    daggers(t);
    t.act('Teodoro', 'Ataco a porta trancada da capela com as minhas adagas');
    await play(t);
    expect(count(t, 'Teodoro', 'Adagas Gêmeas')).toBe(1);
  });

  it('cada adaga do par, com o lado entre parênteses, também é a arma em uso', async () => {
    const t = table({
      judge: () => [judged('Teodoro', 'ataca', { h_opposed: 'a porta', h_opposed_is: 'coisa' })],
      rules: () => give('Teodoro ataca a porta', item('Teodoro', 'lose', 'Adaga Gêmea (esquerda)'), item('Teodoro', 'lose', 'Adaga Gêmea (direita)')),
    });
    daggers(t);
    daggers(t);
    t.act('Teodoro', 'Ataco a porta trancada da capela com as minhas adagas');
    await play(t);
    expect(count(t, 'Teodoro', 'Adagas Gêmeas')).toBe(2);
  });

  it('o árbitro que chega logo depois do Mestre, ou só depois da cena, não deixa a espada largada virar oferta', async () => {
    for (const judgeMs of [3200, 6500]) {
      const t = table({
        judgeMs,
        reply: 'recusada',
        judge: () => [judged('Brida', 'faz', { g_item_lost: 'Espada Longa', g_item_to: 'chão do cais', g_item_to_is: 'lugar' })],
        rules: () => give('Brida larga a espada no píer', item('Brida', 'lose', 'Espada Longa')),
      });
      t.act('Brida', 'Largo minha Espada Longa no chão do cais e sigo sem ela');
      await play(t);
      expect(count(t, 'Brida', 'Espada Longa'), String(judgeMs)).toBe(0);
      db.close();
    }
    db = new GameDatabase(':memory:');
  }, 30000);

  it('quem golpeia não guarda o que quebrou, não se fere sem dado, nem fica com a arma do colega', async () => {
    const t = table({
      judge: () => [judged('Brida', 'ataca', { h_opposed: 'a porta', h_opposed_is: 'coisa' })],
      rules: () => give('A porta cede', item('Brida', 'gain', 'Fechadura partida'), { who: 'Brida', what: 'hp', change: 'lose', amount: 4, nature: 'numero_da_ficha', by: 'ambiente' }),
    });
    const hp = t.hero('Brida').hpCurrent;
    t.act('Brida', 'Ataco a porta trancada do armazém');
    await play(t);
    expect([count(t, 'Brida', 'Fechadura partida'), t.hero('Brida').hpCurrent]).toEqual([0, hp]);
    db.close();
    const mate = table({ rules: () => give('Teodoro afia as adagas', item('Brida', 'gain', 'Adagas Gêmeas')) });
    daggers(mate);
    mate.act('Teodoro', 'Afio minhas adagas');
    mate.act('Brida', 'Olho o mar');
    await play(mate);
    expect([count(mate, 'Brida', 'Adagas Gêmeas'), count(mate, 'Teodoro', 'Adagas Gêmeas')]).toEqual([0, 1]);
  });

  it('sem o árbitro, bater na porta também não tira vida fora do dado', async () => {
    const t = table({ rules: () => give('A porta resiste', { who: 'Brida', what: 'hp', change: 'lose', amount: 4, nature: 'numero_da_ficha', by: 'ambiente' }) });
    const hp = t.hero('Brida').hpCurrent;
    t.act('Brida', 'Ataco a porta trancada do armazém');
    await play(t);
    expect(t.hero('Brida').hpCurrent).toBe(hp);
  });

  it('achar um objeto continua valendo', async () => {
    const t = table({ judge: () => [judged('Brida', 'procura')], rules: () => give('Brida abre o baú', item('Brida', 'ganha', 'Mapa velho', { itemType: 'misc' })) });
    t.act('Brida', 'Abro o baú');
    await play(t);
    expect(count(t, 'Brida', 'Mapa velho')).toBe(1);
  });

  it('o que se larga sai da ficha mesmo com um dado aberto ou com o árbitro atrasado', async () => {
    const drop = () => [judged('Brida', 'faz', { g_item_lost: 'Espada Longa', g_item_to: 'chão do cais', g_item_to_is: 'lugar' })];
    const t = table({ judge: drop, rules: () => [['request_roll', { targetCharacterName: 'Brida', reason: 'Seguir sem ser ouvida', attribute: 'DES', dc: 13, against: 'nada' }]] });
    t.act('Brida', 'Largo minha Espada Longa no chão do cais e sigo sem fazer barulho');
    await play(t);
    expect(t.pending()).toHaveLength(1);
    expect(count(t, 'Brida', 'Espada Longa')).toBe(0);
    db.close();
    const slow = table({ judge: drop, judgeMs: 6500 });
    slow.act('Brida', 'Largo minha Espada Longa no chão do cais e sigo sem ela');
    await play(slow);
    expect(count(slow, 'Brida', 'Espada Longa')).toBe(0);
  }, 20000);
});

describe('Onde cada um está', () => {
  const npc = (t: ReturnType<typeof table>, name: string, location: string) => t.world.upsertNPC({ campaignId: t.id, name, role: 'taverneira', publicSummary: 'Dona da casa.', location });
  const places = (t: ReturnType<typeof table>) => t.world.updateWorldMap({ campaignId: t.id, partyNodeId: 'adega', addOrUpdateNodes: [
    { id: 'adega', name: 'Adega da Dona Cremilda', type: 'village', x: 200, y: 200, discovered: true, description: 'Barris.' },
    { id: 'portaria', name: 'Portaria de Tuco', type: 'landmark', x: 400, y: 300, discovered: false, description: 'Um balcão de pedra e uma campainha.' },
  ] });
  const stuck = { beats: [{ cause: 'mundo', text: 'Dona Cremilda recua um passo e segura a vela.' }], npcs: [{ name: 'Dona Cremilda', cause: 'mundo', reaction: 'Recua um passo.', says: 'Eu não desço. Você desce?' }], hook: 'Dona Cremilda espera a resposta.' };
  const start = (brief: () => Row, story?: () => string) => {
    const t = table({ brief, story });
    db.updateCampaignMeta(t.id, { currentScene: 'Adega da Dona Cremilda' });
    places(t);
    npc(t, 'Dona Cremilda', 'Adega da Dona Cremilda');
    db.addEvent({ campaignId: t.id, type: 'narration', visibility: 'public', content: 'Dona Cremilda segura a vela diante da escada.' });
    return t;
  };
  const where = (t: ReturnType<typeof table>) => db.getWhereabouts(t.id)!;
  const last = (t: ReturnType<typeof table>) => db.listStoryEvents(t.id, 20).filter((e) => e.type === 'narration').at(-1)!.content;

  it('quem desce chega, quem ficou não volta à cena, e os bastidores não trazem o lugar antigo de volta', async () => {
    let brief: Row = { a_place: 'Fundo da escada azulada', beats: [{ cause: 'Brida', text: 'Brida desce e toca a parede no fim da escada.' }] };
    const t = start(() => brief, () => 'Brida toca a parede de pedra azulada no fim da escada, e o frio sobe pelos dedos.');
    t.act('Brida', 'continuo descendo na direção do som');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(db.getCampaignById(t.id)!.currentScene).toBe('Fundo da escada azulada');
    expect(where(t).away).toEqual({ 'Dona Cremilda': 'Adega da Dona Cremilda' });

    // O Mestre insiste em quem ficou e mistura os dois lugares.
    brief = { a_place: 'Fundo da escada azulada', ...stuck, beats: [...stuck.beats, { cause: 'Brida', text: 'A luz do cajado mostra três riscos na parede.' }] };
    t.act('Brida', 'Uso o cajado para iluminar o caminho à frente');
    await t.turn();
    expect(t.told.at(-1)).toContain('três riscos');
    expect(t.told.at(-1)).not.toMatch(/Cremilda (?:recua|espera)|Você desce/);
    expect(db.getCampaignById(t.id)!.currentScene).toBe('Fundo da escada azulada');
  });

  it('a frase sobre quem ficou sai do texto, e chamada pelo nome a pessoa responde de longe', async () => {
    let brief: Row = { a_place: 'Fundo da escada azulada', beats: [{ cause: 'Brida', text: 'Brida chega ao fundo.' }] };
    const t = start(() => brief, () => 'Dona Cremilda recua um passo e aperta a vela. Brida ilumina a parede, e três riscos fundos aparecem na pedra azulada, um ao lado do outro.');
    t.act('Brida', 'vamos descer');
    await t.turn();
    expect(last(t)).not.toContain('Cremilda');
    expect(last(t)).toContain('três riscos');
    brief = { a_place: 'Fundo da escada azulada', beats: [], npcs: [{ name: 'Dona Cremilda', cause: 'Brida', reaction: 'Grita do alto.', says: 'Eu vi uma porta!' }] };
    t.act('Brida', 'Pergunto o que Dona Cremilda viu');
    await t.turn();
    expect(t.told.at(-1)).toContain('Eu vi uma porta');
    expect(last(t)).toContain('Cremilda');
  });

  it('quem vem junto continua na cena, e quem ficou reaparece quando o grupo volta', async () => {
    let brief: Row = { a_place: 'Fundo da escada azulada', a_moves: [{ name: 'Dona Cremilda', does: 'passa_a_andar_com_o_grupo', proof: 'Dona Cremilda pega a vela e desce atrás de Brida' }], beats: [{ cause: 'mundo', text: 'Dona Cremilda pega a vela e desce atrás de Brida.' }] };
    const t = start(() => brief);
    t.act('Brida', 'descemos todos');
    await t.turn();
    expect(where(t)).toMatchObject({ here: ['Dona Cremilda'], away: {} });
    brief = { a_place: 'Portaria de Tuco', a_moves: [{ name: 'Dona Cremilda', does: 'deixa_de_andar_com_o_grupo', proof: 'sigo sem Dona Cremilda' }] };
    t.act('Brida', 'sigo sem Dona Cremilda');
    await t.turn();
    expect(where(t).away).toEqual({ 'Dona Cremilda': 'Fundo da escada azulada' });
    expect(db.getWorldMap(t.id)).toMatchObject({ partyNodeId: 'portaria' });
    brief = { a_place: 'Fundo da escada azulada' };
    t.act('Brida', 'volto');
    await t.turn();
    expect(where(t)).toMatchObject({ here: ['Dona Cremilda'], away: {} });
  });

  it('história parada avisa o Mestre, e se ele não abre nada o mapa da própria história abre, sem levar ninguém', async () => {
    const t = start(() => ({ a_place: 'Fundo da escada azulada', beats: [{ cause: 'Brida', text: 'A pedra treme.' }] }));
    for (const s of ['desço', 'examino a parede', 'bato na parede', 'empurro a parede']) {
      t.act('Brida', s);
      await t.turn();
    }
    expect(t.told.at(-1)).toContain('Portaria de Tuco');
    expect(db.getWorldMap(t.id).nodes.find((n) => n.id === 'portaria')!.discovered).toBe(true);
    expect(db.getCampaignById(t.id)!.currentScene).toBe('Fundo da escada azulada');
  });

  it('mesa já gravada com o lugar errado se acerta sozinha', async () => {
    const t = start(() => ({ a_place: 'Portaria de Tuco', ...stuck }));
    db.updateCampaignMeta(t.id, { currentScene: 'portaria' });
    t.act('Brida', 'lanço mísseis mágicos na parede');
    await t.turn();
    expect(db.getCampaignById(t.id)!.currentScene).toBe('Portaria de Tuco');
    expect(where(t).away).toHaveProperty('Dona Cremilda');
    expect(t.told.at(-1)).not.toContain('Você desce');
  });

  it('os dados reais da mesa do bruno: o topo não é a escada, e lembrança da IA não traz ninguém de volta', async () => {
    const said = 'Dona Cremilda segura a vela. "Eu não desço", afirma. "Você desce?"';
    const moves = [
      { name: 'Dona Cremilda', does: 'passa_a_andar_com_o_grupo', proof: 'Dona Cremilda recua um passo e segura a vela' },
      { name: 'Dona Cremilda', does: 'chega_ate_o_grupo', proof: 'Ela segue o grupo' },
    ];
    let place = 'Escada de pedra azulada';
    let fresh: string | undefined;
    let n = 0;
    const t = start(() => ({ ...stuck, a_place: place, a_new_place: fresh, a_moves: n++ % 2 ? moves : [] }), () => said + ' Brida encosta a mão na parede azulada, e a marca funda de um portão aparece na pedra, com um vão estreito ao lado.');
    t.world.updateWorldMap({ campaignId: t.id, addOrUpdateNodes: [{ id: 'escada-pedra-azulada', name: 'Escada de pedra azulada', type: 'landmark', x: 300, y: 300, discovered: true, description: '' }] });
    t.world.upsertNPC({ campaignId: t.id, name: 'Dona Cremilda', role: 'taverneira', publicSummary: '', location: 'topo da escada de pedra azulada' });
    db.addEvent({ campaignId: t.id, type: 'narration', visibility: 'public', content: 'Dona Cremilda recua um passo e segura a vela. "Eu não desço. Você desce?"' });
    db.updateCampaignMeta(t.id, { currentScene: 'escada_pedra_azulada' });
    for (const s of ['Descer a escada', 'Usar o cajado para iluminar o caminho à frente', 'lanço misseis magicos na pareded', 'examino a parede']) {
      t.act('Brida', s);
      await t.turn();
      expect(last(t), s).not.toMatch(/Cremilda|Você desce/);
      expect(where(t).away, s).toEqual({ 'Dona Cremilda': 'topo da escada de pedra azulada' });
    }
    [place, fresh] = ['LUGAR NOVO', 'Vão estreito atrás da marca na parede azulada'];
    t.act('Brida', 'entro no vão');
    await t.turn();
    expect(db.getCampaignById(t.id)!.currentScene).toBe(fresh);
    expect(where(t)).toMatchObject({ here: [], away: { 'Dona Cremilda': 'topo da escada de pedra azulada' } });
    // Voltar até ela é escolher o lugar onde ela ficou.
    [place, fresh] = ['topo da escada de pedra azulada', undefined];
    t.act('Brida', 'subo de volta');
    await t.turn();
    expect(where(t)).toMatchObject({ here: ['Dona Cremilda'], away: {} });
    expect(last(t)).toContain('Cremilda');
  });

  it('voltar a um lugar de nome curto é voltar, mesmo que o nome esteja dentro de outro', async () => {
    let brief: Row = { a_place: 'LUGAR NOVO', a_new_place: 'Farol de Sal-Gema, escada do cais' };
    const t = table({ brief: () => brief });
    t.world.upsertNPC({ campaignId: t.id, name: 'Iracema', role: 'dona do armazém', publicSummary: '', location: 'Cais de Sal-Gema' });
    db.updateCampaignMeta(t.id, { currentScene: 'Cais de Sal-Gema' });
    db.addEvent({ campaignId: t.id, type: 'narration', visibility: 'public', content: 'Iracema fecha a lanterna.' });
    t.act('Brida', 'subo o farol');
    await t.turn();
    expect(where(t).away).toEqual({ Iracema: 'Cais de Sal-Gema' });
    brief = { a_place: 'Cais de Sal-Gema' };
    t.act('Brida', 'Volto ao cais para falar com Iracema');
    await t.turn();
    expect(db.getCampaignById(t.id)!.currentScene).toBe('Cais de Sal-Gema');
    expect(where(t)).toMatchObject({ here: ['Iracema'], away: {} });
  });

  it('subir até quem ficou é encontrá-la, e quem é do lugar de baixo fica lá', async () => {
    let brief: Row = { a_place: 'Portaria de Tuco', npcs: [{ name: 'Tuco', cause: 'mundo', reaction: 'Ajeita o chapéu.', says: 'Tem hora marcada?' }] };
    const t = start(() => brief, () => (brief.a_place === 'Portaria de Tuco' ? 'Tuco ajeita o chapéu atrás do balcão de pedra e olha para Brida.' : 'Brida sobe a escada inteira e encontra Dona Cremilda com a vela na mão, pálida de susto.'));
    npc(t, 'Dona Cremilda', 'topo da escada de pedra azulada');
    npc(t, 'Tuco', '');
    db.addEvent({ campaignId: t.id, type: 'narration', visibility: 'public', content: 'Dona Cremilda segura a vela no alto.' });
    t.act('Brida', 'desço até o balcão');
    await t.turn();
    expect(where(t)).toMatchObject({ here: ['Tuco'], away: { 'Dona Cremilda': 'topo da escada de pedra azulada' } });
    brief = { a_place: 'Adega da Dona Cremilda', npcs: [{ name: 'Dona Cremilda', cause: 'Brida', reaction: 'Larga a vela e abraça Brida.', says: 'Você voltou!' }, { name: 'Tuco', cause: 'mundo', reaction: 'Ajeita o chapéu de novo.', says: 'Assine aqui.' }] };
    t.act('Brida', 'subo de volta até a Dona Cremilda');
    await t.turn();
    expect(where(t)).toMatchObject({ place: 'Adega da Dona Cremilda', here: ['Dona Cremilda'], away: { Tuco: 'Portaria de Tuco' } });
    expect(t.told.at(-1)).toContain('Você voltou!');
    expect(t.told.at(-1)).not.toContain('Assine aqui');
    expect(last(t)).toContain('encontra Dona Cremilda');
  });

  it('parte do nome também é a pessoa, e o lugar que leva o nome dela não', () => {
    db = new GameDatabase(':memory:');
    const out = (text: string, who = 'Dona Cremilda') => absentIn(text, [who], ['Brida'], ['Adega da Dona Cremilda']);
    expect(out('Cremilda recua um passo.')).toHaveLength(1);
    expect(out('Brida sente o cheiro da Adega da Dona Cremilda.')).toEqual([]);
    expect(out('Brida guarda a espada e sopra a brasa.', 'Guarda Brás')).toEqual([]);
  });

  it('quem disse aonde ia e foi, chega na mesma cena', async () => {
    let judge: Row[] = [judged('Brida', 'vai', { k_can_fail: false })];
    const t = table({ judge: () => judge, brief: () => ({ a_place: 'Cais de Sal-Gema', beats: [{ cause: 'Brida', text: 'Brida chega à porta do farol e encosta a mão na madeira.' }] }) });
    db.updateCampaignMeta(t.id, { currentScene: 'Cais de Sal-Gema' });
    t.world.updateWorldMap({ campaignId: t.id, addOrUpdateNodes: [{ id: 'farol', name: 'Farol de Sal-Gema', type: 'ruins', x: 300, y: 300, discovered: true, description: '' }] });
    t.act('Brida', 'Olho o farol ao longe');
    judge = [judged('Brida', 'procura')];
    await t.turn();
    expect(db.getCampaignById(t.id)!.currentScene).toBe('Cais de Sal-Gema');
    judge = [judged('Brida', 'vai', { k_can_fail: false })];
    t.act('Brida', 'Sigo sozinha até a porta do farol');
    await t.turn();
    expect(db.getCampaignById(t.id)!.currentScene).toBe('Farol de Sal-Gema');
  });

  it('o árbitro leu que foi, e a cena só fala na porta: a ida e a volta contam na hora', async () => {
    let text = 'Brida chega à porta e encosta a mão na madeira.';
    const t = table({ judge: () => [judged('Brida', 'vai', { k_can_fail: false })], brief: () => ({ a_place: db.getCampaignById(t.id)!.currentScene, beats: [{ cause: 'Brida', text }] }) });
    db.updateCampaignMeta(t.id, { currentScene: 'O Cais de Sal-Gema' });
    t.world.updateWorldMap({ campaignId: t.id, addOrUpdateNodes: [{ id: 'farol', name: 'Farol de Sal-Gema', type: 'ruins', x: 300, y: 300, discovered: true, description: '' }] });
    t.act('Brida', 'Sigo sozinha até a porta do farol');
    await t.turn();
    expect(where(t).place).toBe('Farol de Sal-Gema');
    text = 'Brida desce as tábuas molhadas.';
    t.act('Brida', 'Volto ao cais');
    await t.turn();
    expect(where(t).place).toBe('O Cais de Sal-Gema');
  });

  it('o Mestre não troca o golpe do jogador por uma volta ao lugar de antes', async () => {
    let brief: Row = { a_place: 'Portaria de Tuco' };
    let judge: Row[] = [judged('Brida', 'vai', { k_can_fail: false })];
    const t = table({ brief: () => brief, judge: () => judge });
    db.updateCampaignMeta(t.id, { currentScene: 'Adega da Dona Cremilda' });
    places(t);
    t.act('Brida', 'desço até a portaria');
    await t.turn();
    brief = { a_place: 'Adega da Dona Cremilda', beats: [{ cause: 'Brida', text: 'Brida desce a escada e volta ao topo.' }] };
    judge = [judged('Brida', 'ataca', { h_opposed: 'parede', h_opposed_is: 'coisa', k_can_fail: false })];
    t.act('Brida', 'lanço a espada na parede');
    await t.turn();
    expect(db.getCampaignById(t.id)!.currentScene).toBe('Portaria de Tuco');
    expect(t.told.at(-1)).not.toContain('volta ao topo');
    // Sem isto, o caminho de volta ficava anotado e o grupo subia assim que o dado saísse.
    expect(db.getWhereabouts(t.id)!.heading).toBeUndefined();
    expect(t.told.at(-1)).toContain('em ordem:\n- Brida: lanço a espada na parede');
  });

  it('o título do capítulo não faz outro lugar: a volta ao cais reencontra quem ficou', async () => {
    let brief: Row = { a_place: 'Farol de Sal-Gema', npcs: [{ name: 'Iracema', cause: 'mundo', reaction: 'Iracema fica olhando do cais.', says: '' }] };
    let judge = [judged('Brida', 'vai', { k_can_fail: false })];
    const t = table({ brief: () => brief, judge: () => judge, story: () => 'Iracema segura a lanterna ao lado de Brida.' });
    db.updateCampaignMeta(t.id, { currentScene: 'Capítulo I · O Cais de Sal-Gema' });
    npc(t, 'Iracema', 'Cais');
    db.addEvent({ campaignId: t.id, type: 'narration', visibility: 'public', content: 'Iracema segura a lanterna no cais.' });
    t.act('Brida', 'Sigo sozinha até a porta do farol');
    await t.turn();
    expect(db.getWhereabouts(t.id)).toMatchObject({ place: 'Farol de Sal-Gema', away: { Iracema: 'O Cais de Sal-Gema' } });
    brief = { a_place: 'LUGAR NOVO', a_new_place: 'Cais de Sal-Gema' };
    t.act('Brida', 'Volto ao cais');
    await t.turn();
    expect(db.getWhereabouts(t.id)).toMatchObject({ place: 'O Cais de Sal-Gema', here: ['Iracema'], away: {} });
    brief = { a_place: 'Farol de Sal-Gema' };
    judge = [judged('Brida', 'procura')];
    t.act('Brida', 'examino as marcas na madeira');
    await t.turn();
    expect(db.getWhereabouts(t.id)!.place).toBe('O Cais de Sal-Gema');
  });

  /** Respostas reais da IA no PC: na ida ela não mudou o lugar, e na volta a decisão veio cortada, sem acontecimento nenhum. */
  it.each([['mora no cais', 'Cais', { Iracema: 'O Cais de Sal-Gema' }], ['mora no farol', 'Farol de Sal-Gema', {}]])('quem o Mestre descreveu no lugar de partida fica lá: %s', async (_n, home, away) => {
    let brief: Row = { a_place: 'O Cais de Sal-Gema', beats: [{ cause: 'Brida', text: 'Iracema fica no píer com a lanterna apagada; Brida caminha sozinha até a porta do farol.' }], npcs: [{ name: 'Iracema', cause: 'Brida', reaction: 'Fica no píer, lanterna na mão, não se move.', says: 'Não diga que eu avisei.' }] };
    const t = table({ brief: () => brief, judge: () => [judged('Brida', 'vai', { k_can_fail: false })], story: () => 'Brida caminha sozinha, e o vento sopra forte sobre as tábuas molhadas do caminho.' });
    db.updateCampaignMeta(t.id, { currentScene: 'Capítulo I · O Cais de Sal-Gema' });
    t.world.updateWorldMap({ campaignId: t.id, addOrUpdateNodes: [{ id: 'farol', name: 'Farol de Sal-Gema', type: 'ruins', x: 300, y: 300, discovered: true, description: '' }] });
    npc(t, 'Iracema', home);
    t.act('Brida', 'Sigo sozinha até a porta do farol');
    await t.turn();
    expect(where(t).place).toBe('Farol de Sal-Gema');
    expect(where(t).away).toEqual(away);
    brief = { a_place: 'Farol de Sal-Gema', beats: [], npcs: [], hook: '' };
    t.act('Brida', 'Volto ao cais para falar com Iracema');
    await t.turn();
    expect(where(t).place).toBe('O Cais de Sal-Gema');
    if (home === 'Cais') expect(where(t)).toMatchObject({ here: ['Iracema'], away: {} });
  });

  /** As duas voltas erradas da prova com a IA real: a cena ignorou a fala, ou contou a volta e deixou o lugar antigo. */
  const atLighthouse = (ai: Parameters<typeof table>[0]) => {
    const t = table(ai);
    db.updateCampaignMeta(t.id, { currentScene: 'Farol de Sal-Gema' });
    npc(t, 'Iracema', 'O Cais de Sal-Gema');
    db.saveWhereabouts(t.id, { place: 'Farol de Sal-Gema', trail: ['O Cais de Sal-Gema'], here: [], away: { Iracema: 'O Cais de Sal-Gema' }, still: 0 });
    return t;
  };
  const inside = { a_place: 'Farol de Sal-Gema', beats: [{ cause: 'Brida', text: 'Arromba o cadeado enferrujado e entra na torre.' }, { cause: 'mundo', text: 'A escada em caracol range.' }] };
  const told = { a_place: 'Farol de Sal-Gema', beats: [{ cause: 'Brida', text: 'Brida volta ao cais.' }] };
  const went = [judged('Brida', 'vai', { k_can_fail: false })];
  it.each<[string, Row, Row[] | undefined]>([
    ['o roteiro ignorou a fala, e só o árbitro leu a volta', inside, went],
    ['o roteiro ignorou a fala, e o Mestre disse que chegou', { a_goes_1: 'O Cais de Sal-Gema', ...inside }, undefined],
    ['o árbitro não respondeu, e o lugar ficou antigo', { a_goes_1: 'O Cais de Sal-Gema', ...told }, undefined],
    ['o árbitro leu a fala como conversa', { a_goes_1: 'O Cais de Sal-Gema', ...told }, [judged('Brida', 'so_fala')]],
  ])('a volta vale no texto e no registro: %s', async (_n, brief, judge) => {
    const t = atLighthouse({ brief: () => brief, ...(judge ? { judge: () => judge } : {}) });
    t.act('Brida', 'Volto ao cais para falar com Iracema');
    await t.turn();
    expect(where(t)).toMatchObject({ place: 'O Cais de Sal-Gema', here: ['Iracema'], away: {} });
    expect(t.told.at(-1)).toMatch(/cais/i);
    expect(t.told.at(-1)).not.toMatch(/cadeado|caracol/);
  });
  it.each(['algo_impediu', 'nao_foi'])('sem chegada, texto e registro ficam no mesmo lugar: %s', async (a_goes_1) => {
    const t = atLighthouse({ judge: () => went, brief: () => ({ a_goes_1, a_place: 'O Cais de Sal-Gema', beats: [{ cause: 'Brida', text: 'A maré cobre as tábuas do caminho e barra Brida.' }] }) });
    t.act('Brida', 'Volto ao cais para falar com Iracema');
    await t.turn();
    expect(where(t)).toMatchObject({ place: 'Farol de Sal-Gema', away: { Iracema: 'O Cais de Sal-Gema' } });
    expect(t.told.at(-1)).toContain('A maré cobre');
  });
  /** A história inteira do farol, com o que a IA real respondeu na prova: o registro acompanha cada passo, e o texto acompanha o registro. */
  const CAIS = 'O Cais de Sal-Gema';
  const FAROL = 'Farol de Sal-Gema';
  const roll = (reason: string): Tool => ['request_roll', { targetCharacterName: 'Brida', reason, attribute: 'SAB', dc: 12 }];
  const rolled = (t: ReturnType<typeof table>, reason: string, degree = 'success') => {
    for (const r of t.pending()) db.saveDiceRequest({ ...r, resolved: true });
    db.addEvent({ campaignId: t.id, type: 'roll_result', visibility: 'public', actorName: 'Brida', content: 'Brida rolou.', metadata: { degree, reason } });
  };
  const island = (ai: Parameters<typeof table>[0]) => {
    const t = table(ai);
    db.updateCampaignMeta(t.id, { currentScene: `Capítulo I · ${CAIS}` });
    t.world.updateWorldMap({ campaignId: t.id, addOrUpdateNodes: [{ id: 'farol', name: FAROL, type: 'ruins', x: 300, y: 300, discovered: true, description: '' }] });
    // Ninguém anotou onde ela está: o papel dela diz.
    t.world.upsertNPC({ campaignId: t.id, name: 'Iracema Valadares', role: 'Dona do armazém do cais', publicSummary: 'Voz baixa.' });
    t.world.upsertNPC({ campaignId: t.id, name: 'Anselmo Valadares', role: 'Faroleiro desaparecido', publicSummary: 'Sumiu.' });
    return t;
  };
  it('só olhar, ir, rolar um dado à toa e voltar: lugar, texto e quem ficou andam juntos', async () => {
    let brief: Row = {};
    let judge: Row[] = [];
    let rules: Tool[] = [];
    const t = island({ brief: () => brief, judge: () => judge, rules: () => rules });
    const go = async (speech: string) => { if (speech) t.act('Brida', speech); await t.turn(); await t.ai.backstageDone(t.id); };

    judge = [judged('Brida', 'faz', { c_body: 'Andar na areia', k_can_fail: false })];
    brief = { a_goes_1: `chega: ${FAROL}`, a_place: FAROL, beats: [{ cause: 'Brida', text: 'Brida chega ao farol e toca a porta.' }] };
    await go('Ando pela praia olhando o farol');
    expect(where(t).place).toBe(CAIS);
    expect(t.told.at(-1)).not.toContain('toca a porta');

    judge = [judged('Brida', 'vai', { k_can_fail: false })];
    brief = { a_goes_1: `chega: ${FAROL}`, a_here_before: [], a_place: FAROL, beats: [{ cause: 'Brida', text: 'Brida chega à porta do farol.' }] };
    await go('Sigo sozinha até a porta do farol');
    expect(where(t)).toMatchObject({ place: FAROL, here: [], away: { 'Iracema Valadares': CAIS } });
    expect(where(t).away).not.toHaveProperty('Anselmo Valadares');

    rules = [roll('Perceber o erro da luz falsa no mar')];
    brief = { a_goes_1: `chega: ${CAIS}`, a_place: CAIS, beats: [] };
    await go('Volto ao cais para falar com Iracema, de olho na luz do mar');
    expect(t.pending()).toHaveLength(1);
    expect(where(t)).toMatchObject({ place: CAIS, here: ['Iracema Valadares'], away: {} });
    expect(db.getCampaignById(t.id)!.currentScene).toBe(CAIS);
    expect(t.told.at(-1)).toContain(`chega a outro lugar: ${CAIS}`);

    rules = [];
    rolled(t, 'Perceber o erro da luz falsa no mar');
    brief = { a_place: CAIS };
    await go('');
    expect(where(t)).toMatchObject({ place: CAIS, here: ['Iracema Valadares'] });
  });
  /** A prova do 641c064: a resposta do Mestre errou nos dois sentidos. O árbitro lê a mesma fala sem ver o roteiro. */
  const reads = (c_ends_at: string, kind = 'vai') => [judged('Brida', kind, { k_can_fail: false, c_ends_at })];
  const back = { beats: [{ cause: 'Brida', text: 'Brida volta ao cais.' }, { cause: 'mundo', text: 'A escada em caracol range.' }] };
  it.each<[string, Row, Row[] | undefined]>([
    ['o árbitro leu a volta, roteiro no cais', { a_goes_1: `so_olha_ou_cita: ${CAIS}`, a_place: CAIS, beats: [] }, reads(CAIS)],
    ['o árbitro leu a volta, roteiro no farol', { a_goes_1: `so_olha_ou_cita: ${CAIS}`, a_place: FAROL, ...back }, reads(CAIS)],
    ['o árbitro leu como conversa, mas com destino', { a_goes_1: `so_olha_ou_cita: ${CAIS}`, a_place: FAROL, ...back }, reads(CAIS, 'so_fala')],
    ['o árbitro só disse que ela vai', { a_goes_1: `so_olha_ou_cita: ${CAIS}`, a_place: FAROL, ...back }, went],
    ['sem árbitro, com o roteiro já no cais', { a_goes_1: `so_olha_ou_cita: ${CAIS}`, a_place: CAIS, beats: [{ cause: 'Brida', text: 'Brida volta ao cais.' }] }, undefined],
    ['o Mestre não respondeu', { a_place: FAROL, ...back }, reads(CAIS)],
  ])('"só olha" por engano não prende quem voltou: %s', async (_n, brief, judge) => {
    const t = atLighthouse({ brief: () => brief, ...(judge ? { judge: () => judge } : {}) });
    t.act('Brida', 'Volto ao cais para falar com Iracema');
    await t.turn();
    expect(where(t)).toMatchObject({ place: CAIS, here: ['Iracema'], away: {} });
    expect(t.told.at(-1)).toMatch(/volta ao cais|chega a outro lugar: O Cais/i);
  });
  it.each<[string, Row]>([
    ['roteiro no farol', { a_goes_1: `chega: ${FAROL}`, a_place: FAROL }],
    ['roteiro na praia, contando a chegada', { a_goes_1: `chega: ${FAROL}`, a_place: CAIS }],
    ['só o lugar mudou', { a_goes_1: `so_olha_ou_cita: ${FAROL}`, a_place: FAROL }],
  ])('"chega" por engano não leva quem só anda por perto: %s', async (_n, brief) => {
    const t = island({ judge: () => reads('continua_por_aqui'), brief: () => ({ ...brief, beats: [{ cause: 'Brida', text: 'Brida chega ao farol e toca a porta.' }, { cause: 'mundo', text: 'O mar bate na praia.' }] }) });
    t.act('Brida', 'Ando pela praia olhando o farol');
    await t.turn();
    expect(where(t)).toMatchObject({ place: CAIS });
    expect(where(t).away).toEqual({});
    expect(t.told.at(-1)).not.toContain('toca a porta');
    expect(t.told.at(-1)).toContain('Ando pela praia');
  });
  it.each([['success', `chega: ${FAROL}`, FAROL], ['failure', 'algo_impediu', CAIS]])('o dado da própria travessia segura a chegada e a decide depois: %s', async (degree, after, place) => {
    let brief: Row = { a_goes_1: 'depende_do_dado', a_place: FAROL };
    let rules = [roll('Cruzar as pedras molhadas')];
    const t = island({ brief: () => brief, rules: () => rules, judge: () => [judged('Brida', 'vai')] });
    t.act('Brida', 'Corro pelas pedras até o farol');
    await t.turn();
    expect(where(t)).toMatchObject({ place: CAIS, heading: FAROL });
    rules = [];
    rolled(t, 'Cruzar as pedras molhadas', degree);
    brief = { a_goes_1: after, a_place: CAIS };
    await t.turn();
    expect(where(t).place).toBe(place);
    expect(where(t).heading).toBeUndefined();
    if (place === FAROL) expect(where(t).away).toEqual({ 'Iracema Valadares': CAIS });
  });
  it('se ninguém precisa rolar, a chegada não fica esperando um dado', async () => {
    const t = island({ brief: () => ({ a_goes_1: 'depende_do_dado', a_place: CAIS }), rules: () => [roll('Cruzar as pedras')], judge: () => went });
    t.act('Brida', 'Caminho até o farol');
    await t.turn();
    expect(t.pending()).toHaveLength(0);
    expect(where(t).place).toBe(FAROL);
  });
  it('quem o Mestre disse que estava ali fica, e o dado que cita o destino segura a chegada', async () => {
    let rules: Tool[] = [];
    const t = island({ rules: () => rules, brief: () => ({ a_goes_1: `chega: ${FAROL}`, a_here_before: ['Anselmo Valadares'], a_place: FAROL }) });
    rules = [roll('Alcançar o farol antes da maré')];
    t.act('Brida', 'Corro até o farol');
    await t.turn();
    expect(where(t)).toMatchObject({ place: CAIS, heading: FAROL });
    for (const r of t.pending()) db.saveDiceRequest({ ...r, resolved: true });
    rules = [];
    t.act('Brida', 'Sigo até o farol');
    await t.turn();
    expect(where(t)).toMatchObject({ place: FAROL, away: { 'Iracema Valadares': CAIS, 'Anselmo Valadares': CAIS } });
  });
  it('a pergunta sobre o destino só existe quando a fala cita outro lugar conhecido', () => {
    table({});
    const w = { place: 'Farol de Sal-Gema', trail: ['O Cais de Sal-Gema'], here: [], away: {}, still: 0 };
    const asked = (text: string) => tripsIn(w, ['Farol de Sal-Gema', 'O Cais de Sal-Gema', 'Mercado Velho'], [{ who: 'Brida', text }]).map((t) => t.options);
    expect(asked('Regresso ao cais')).toEqual([['O Cais de Sal-Gema']]);
    expect(asked('Do cais sigo ao mercado')).toEqual([['O Cais de Sal-Gema', 'Mercado Velho']]);
    expect(asked('Subo a escada do farol')).toEqual([]);
  });

  it('o dado segura o passo, e o caminho que se abriu não se perde', async () => {
    let brief: Row = { a_place: 'Portaria de Tuco' };
    let rules: Tool[] = [['request_roll', { targetCharacterName: 'Brida', reason: 'Passar pelo vão', attribute: 'DES', dc: 12 }]];
    const t = table({ brief: () => brief, rules: () => rules });
    db.updateCampaignMeta(t.id, { currentScene: 'Adega da Dona Cremilda' });
    places(t);
    t.act('Brida', 'atravesso o vão apertado');
    await t.turn();
    expect(t.pending()).toHaveLength(1);
    expect(db.getCampaignById(t.id)!.currentScene).toBe('Adega da Dona Cremilda');
    expect(where(t).heading).toBe('Portaria de Tuco');
    [rules, brief] = [[], { a_place: 'Portaria de Tuco' }];
    for (const r of t.pending()) db.saveDiceRequest({ ...r, resolved: true });
    db.addEvent({ campaignId: t.id, type: 'roll_result', visibility: 'public', actorName: 'Brida', content: 'Brida rolou.', metadata: { degree: 'success', reason: 'Passar pelo vão' } });
    await t.turn();
    expect(db.getCampaignById(t.id)!.currentScene).toBe('Portaria de Tuco');
    expect(where(t).heading).toBeUndefined();
  });
});

describe('Magia e sussurro', () => {
  const mage = (t: ReturnType<typeof table>) => {
    const made = createCharacterFromInput({ campaignId: t.id, playerId: t.players.Brida, name: 'Brida', archetypeId: 'mystic', race: 'Humano' });
    db.saveCharacter({ ...t.hero('Brida'), abilities: made.abilities, peMax: 10, peCurrent: 10 });
  };
  const use = (abilityName: string): Tool => ['use_ability', { characterName: 'Brida', abilityName }];
  it('só gasta energia a magia que o jogador chamou, e a de antes não é cobrada de novo', async () => {
    let rules: Tool[] = [use('Escudo Mágico'), use('Premonição & Telepatia')];
    const t = table({ rules: () => rules });
    mage(t);
    t.act('Brida', 'Uso Escudo Mágico');
    await t.turn();
    expect(t.hero('Brida').peCurrent).toBe(8);
    rules = [...rules, ['apply_consequences', { cause: 'Brida mantém o Escudo Mágico', effects: [{ who: 'Brida', what: 'pe', change: 'lose', intensity: 'minor' }] }]];
    rules = [rules[0], rules[2]];
    t.act('Brida', 'Descer a escada');
    await t.turn();
    expect(t.hero('Brida').peCurrent).toBe(8);
    rules = [use('Mísseis Mágicos'), use('Escudo Mágico')];
    t.act('Brida', 'lanço misseis magicos na pareded');
    await t.turn();
    expect(t.hero('Brida').peCurrent).toBe(6);
  });
  it('magia citada só na causa do gasto não cobra, e a que o jogador chamou acontece mesmo esquecida pelo Mestre', async () => {
    let rules: Tool[] = [['apply_consequences', { cause: 'Brida usa Escudo Mágico e Premonição & Telepatia na escada', effects: [{ who: 'Brida', what: 'pe', change: 'lose', amount: 3 }] }]];
    let judge: Row[] = [judged('Brida', 'vai', { k_can_fail: false })];
    const t = table({ rules: () => rules, judge: () => judge });
    mage(t);
    t.act('Brida', 'Descer a escada');
    await t.turn();
    expect(t.hero('Brida').peCurrent).toBe(10);
    rules = [];
    judge = [judged('Brida', 'faz', { k_can_fail: false })];
    t.act('Brida', 'Uso Escudo Mágico');
    await t.turn();
    expect(t.hero('Brida').peCurrent).toBe(8);
    judge = [];
    t.act('Brida', 'Para que serve o Escudo Mágico?');
    await t.turn();
    expect(t.hero('Brida').peCurrent).toBe(8);
  });
  const pe = (amount?: number): Row => ({ who: 'Brida', what: 'pe', change: 'lose', ...(amount ? { amount } : { intensity: 'minor' }) });
  const wall = judged('Brida', 'ataca', { h_opposed: 'parede', h_opposed_is: 'coisa' });
  const cases: Array<[string, string, Row[] | undefined, Tool[]]> = [
    ['o Mestre cobra à parte', 'Uso Escudo Mágico', [judged('Brida', 'faz', { k_can_fail: false })], [['apply_consequences', { cause: 'Brida conjura', effects: [pe(2)] }]]],
    ['o Mestre cobra à parte e usa', 'Uso Escudo Mágico', [judged('Brida', 'faz', { k_can_fail: false })], [['apply_consequences', { cause: 'Brida conjura', effects: [pe(2)] }], use('Escudo Mágico'), use('Escudo Mágico')]],
    ['o Mestre cobra sem dizer quanto', 'lanço misseis magicos na pareded', [wall], [['apply_consequences', { cause: 'Mísseis', effects: [pe()] }]]],
    ['sem o árbitro', 'Uso Escudo Mágico', undefined, [['apply_consequences', { cause: 'Brida conjura', effects: [pe(3)] }]]],
    ['pela ficha', 'Uso Escudo Mágico', [judged('Brida', 'faz', { k_can_fail: false })], [['update_character', { characterName: 'Brida', peDelta: -3 }]]],
    ['só um pedaço do nome', 'ergo meu escudo brilhante', [judged('Brida', 'faz', { k_can_fail: false })], [['apply_consequences', { cause: 'Brida conjura', effects: [pe(1)] }]]],
  ];
  it.each(cases)('a magia custa o preço da ficha, uma vez só: %s', async (_name, said, judge, rules) => {
    const t = table({ rules: () => rules, judge: judge && (() => judge) });
    mage(t);
    t.act('Brida', said);
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').peCurrent).toBe(8);
  });
  /** Uma luta aberta, na vez de Brida. */
  const battle = (t: ReturnType<typeof table>) => {
    mage(t);
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Ponte', enemies: [{ name: 'Guarda', hp: 30, defense: 12 }] });
    const c = db.getCombat(t.id)!;
    db.saveCombat(t.id, { ...c, currentTurnIndex: c.initiativeOrder.findIndex((e) => e.name === 'Brida') });
  };
  const inFight: Array<[string, Row[] | undefined, Tool[]]> = [
    ['o Mestre só cobra', [judged('Brida', 'faz', { k_can_fail: false })], [['apply_consequences', { cause: 'Escudo Mágico', effects: [pe(2)] }]]],
    ['o Mestre usa', [judged('Brida', 'faz', { k_can_fail: false })], [use('Escudo Mágico')]],
    ['o Mestre cobra, usa e junta outra magia', [judged('Brida', 'faz', { k_can_fail: false })], [['apply_consequences', { cause: 'Escudo Mágico', effects: [pe(2)] }], use('Escudo Mágico'), use('Premonição & Telepatia')]],
    ['o Mestre esquece', [judged('Brida', 'faz', { k_can_fail: false })], []],
    ['sem o árbitro', undefined, [['apply_consequences', { cause: 'Escudo Mágico', effects: [pe(2)] }]]],
  ];
  it.each(inFight)('na luta vale a mesma regra, com custo e efeito: %s', async (_name, judge, rules) => {
    const t = table({ rules: () => rules, judge: judge && (() => judge) });
    battle(t);
    t.act('Brida', 'Uso Escudo Mágico');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').peCurrent).toBe(8);
    expect(t.hero('Brida').effects).toMatchObject([{ name: 'Escudo Mágico', reflexos: 4 }]);
  });
  it('na luta, uma frase da cena não devolve a vida perdida', async () => {
    const t = table({ story: () => 'O braço de pedra desce, mas não chega a tocar o corpo de Brida, que recupera o fôlego e ergue a espada.', read: () => ({ changes: [{ a_status: 'concluido', b_nature: 'numero_da_ficha', c_wound: 'nenhum_ferimento', kind: 'heal', character: 'Brida', amount: 3, evidence: 'não chega a tocar o corpo de Brida, que recupera o fôlego' }] }) });
    battle(t);
    db.saveCharacter({ ...t.hero('Brida'), hpCurrent: t.hero('Brida').hpMax - 3 });
    t.act('Brida', 'Ergo a espada e espero');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').hpCurrent).toBe(t.hero('Brida').hpMax - 3);
  });
  /** A luta 1 da prova no PC: o árbitro leu o Vulto de Pedra como objeto, e o golpe do dado errou. */
  it.each(['coisa', 'nada'])('criatura de pedra que já luta não vira objeto: a luta continua e a magia é cobrada uma vez (%s)', async (h_opposed_is) => {
    const t = table({ target: 'objeto_ou_construcao', judge: () => [judged('Brida', 'ataca', { h_opposed: h_opposed_is === 'coisa' ? 'Vulto de Pedra' : '', h_opposed_is })] });
    mage(t);
    t.world.startCombat({ campaignId: t.id, mapTitle: 'Escada', enemies: [{ name: 'Vulto de Pedra', hp: 30, defense: 40 }] });
    const c = db.getCombat(t.id)!;
    db.saveCombat(t.id, { ...c, currentTurnIndex: c.initiativeOrder.findIndex((e) => e.name === 'Brida') });
    t.act('Brida', 'Lanço Mísseis Mágicos no vulto de pedra');
    await t.turn();
    expect(t.pending()).toMatchObject([{ attack: { targetName: 'Vulto de Pedra', abilityName: 'Mísseis Mágicos' } }]);
    t.world.executePlayerRoll({ campaignId: t.id, playerId: t.players.Brida, requestId: t.pending()[0].id });
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').peCurrent).toBe(8);
    expect(db.getCombat(t.id)?.active).toBe(true);
  });
  it('a magia paga no dado não é cobrada de novo, mesmo que a luta tenha sumido, e outra fala lança outra', async () => {
    let roll = true;
    const t = table({ judgeMs: 60, judge: () => [judged('Brida', 'faz', { k_can_fail: false })], rules: () => { if (roll) { roll = false; db.addEvent({ campaignId: t.id, type: 'roll_result', visibility: 'public', actorName: 'Brida', content: 'Brida atacou Vulto com Mísseis Mágicos: Errou.', metadata: { ability: 'Mísseis Mágicos' } }); } return []; } });
    mage(t);
    t.act('Brida', 'Lanço Mísseis Mágicos no vulto');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').peCurrent).toBe(10);
    t.act('Brida', 'Lanço Mísseis Mágicos na parede');
    await t.turn();
    await t.ai.backstageDone(t.id);
    expect(t.hero('Brida').peCurrent).toBe(8);
  });
  it('na luta, magia que o jogador não pediu não sai, nem na vez do inimigo nem junto de um golpe', async () => {
    let rules: Tool[] = [use('Escudo Mágico'), use('Premonição & Telepatia')];
    const t = table({ rules: () => rules, judge: () => [judged('Brida', 'ataca', { h_opposed: 'Guarda', h_opposed_is: 'pessoa_ou_criatura' })] });
    battle(t);
    await t.ai.runGMTurn(t.id, `${ENEMY_TURN} Turno do inimigo "Guarda".`);
    expect(t.hero('Brida').peCurrent).toBe(10);
    rules = [...rules, ['resolve_attack', { attackerName: 'Brida', targetName: 'Guarda', abilityName: 'Mísseis Mágicos' }]];
    t.act('Brida', 'Ataco o guarda com a espada');
    await t.turn();
    expect(t.hero('Brida').peCurrent).toBe(10);
    expect(t.hero('Brida').effects ?? []).toEqual([]);
    expect(t.pending()).toHaveLength(1);
    expect(JSON.stringify(t.pending()[0].attack)).not.toContain('Mísseis');
  });
  it('proteção e golpe na mesma fala: cada magia é cobrada uma vez', async () => {
    const t = table({ judge: () => [judged('Brida', 'ataca', { h_opposed: 'Guarda', h_opposed_is: 'pessoa_ou_criatura' })] });
    battle(t);
    t.act('Brida', 'Uso Escudo Mágico e lanço Mísseis Mágicos no guarda');
    await t.turn();
    expect(t.hero('Brida').peCurrent).toBe(8);
    expect(JSON.stringify(t.pending()[0].attack)).toContain('Mísseis');
    t.world.executePlayerRoll({ campaignId: t.id, playerId: t.players.Brida, requestId: t.pending()[0].id });
    expect(t.hero('Brida').peCurrent).toBe(6);
  });
  it('a magia que espera o dado é cobrada ao ser lançada, e a cena do resultado não cobra de novo', async () => {
    let rules: Tool[] = [['request_roll', { targetCharacterName: 'Brida', reason: 'Romper a parede', attribute: 'INT', dc: 10 }]];
    const t = table({ rules: () => rules, judge: () => [wall] });
    mage(t);
    t.act('Brida', 'lanço misseis magicos na pareded');
    await t.turn();
    expect(t.hero('Brida').peCurrent).toBe(8);
    t.world.executePlayerRoll({ campaignId: t.id, playerId: t.players.Brida, requestId: t.pending()[0].id });
    rules = [['apply_consequences', { cause: 'A parede racha', effects: [pe(2)] }]];
    await t.turn();
    expect(t.hero('Brida').peCurrent).toBe(8);
  });
  it('esforço que não é magia, e energia que outro arranca, continuam valendo', async () => {
    let rules: Tool[] = [['apply_consequences', { cause: 'Corrida longa', effects: [pe(1)] }]];
    const t = table({ rules: () => rules, judge: () => [judged('Brida', 'faz', { k_can_fail: false })] });
    mage(t);
    t.act('Brida', 'corro até a praia');
    await t.turn();
    expect(t.hero('Brida').peCurrent).toBe(9);
    rules = [['apply_consequences', { cause: 'A névoa suga as forças', effects: [{ ...pe(2), by: 'Névoa' }] }]];
    t.act('Brida', 'olho a névoa');
    await t.turn();
    expect(t.hero('Brida').peCurrent).toBe(7);
  });
  it('queda que pode não acontecer abre o dado, e só fere se ele falhar', async () => {
    const t = table({ judge: () => [judged('Brida', 'vai', { e_fall_meters: 3, i_attribute: 'DES', j_difficulty: 13 })], rules: () => [['apply_consequences', { cause: 'Brida escorrega', effects: [{ who: 'Brida', what: 'hp', change: 'lose', fallMeters: 3 }] }]] });
    const before = t.hero('Brida').hpCurrent;
    t.act('Brida', 'Desço a escada escura');
    await t.turn();
    expect(t.hero('Brida').hpCurrent).toBe(before);
    expect(t.hero('Brida').conditions).toEqual([]);
    expect(t.pending()).toHaveLength(1);
    expect(JSON.stringify(t.pending()[0].stakes?.failure)).toContain('fallMeters');
  });
  it('promessa: cada uma é perguntada, e só fecha com quem prometeu fazendo', () => {
    db = new GameDatabase(':memory:');
    const fact = { id: 'f1', kind: 'promise' as const, text: 'Lívia se comprometeu a descer', people: ['Lívia Três-Velas'], status: 'open' as const, createdAt: '' };
    const read = (status: string, before: string, evidence = fact.text) => parseLedgerNews({ text: '', inputTokens: 0, outputTokens: 0, toolCalls: [{ id: 'x', name: 'update_backstage', arguments: { a_promises: [{ number: 1, status, evidence }] } }] }, { narration: 'Tuco ajeita o chapéu.', playerActions: [], facts: [fact], npcs: [], heroes: ['Lívia Três-Velas'], since: () => before }).news.settled;
    expect(read('ja_cumprida', 'Lívia Três-Velas desce outro degrau.')).toEqual(['f1']);
    expect(read('ainda_nao', 'Lívia Três-Velas desce outro degrau.')).toEqual([]);
    expect(read('ja_cumprida', 'Dona Cremilda desce um degrau.')).toEqual([]);
    expect(read('ja_cumprida', 'Lívia Três-Velas acende uma vela.')).toEqual([]);
  });
  it('o sussurro não conta segredo que o Mestre não liberou', async () => {
    let brief: Row = {};
    const t = table({ rules: () => [['send_whisper', { targetCharacterName: 'Brida', message: 'O faroleiro Anselmo afundou o navio por ordem da guilda.' }]], brief: () => brief });
    const heard = () => db.listStoryEvents(t.id, 30).filter((e) => e.type === 'whisper').length;
    t.act('Brida', 'escuto as vozes');
    await t.turn();
    expect(heard()).toBe(0);
    brief = { reveals: [{ earnedBy: 'Brida', how: 'Leu o diário do faroleiro', secret: 'O faroleiro Anselmo afundou o navio por ordem da guilda.' }] };
    t.act('Brida', 'leio o diário do faroleiro');
    await t.turn();
    expect(heard()).toBe(1);
  });
});
