import { afterEach, describe, expect, it } from 'vitest';
import type { Character, Effect } from '@rpg/shared';
import { conditionRule, itemUse } from '@rpg/shared';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { AIOrchestrator } from '../server/src/ai/orchestrator.js';
import { ARBITER_TOOL } from '../server/src/ai/arbiter.js';
import { executeGMTool, GM_TOOLS } from '../server/src/ai/tools.js';
import { applyEffects, INTENSITIES, readEffects } from '../server/src/engine/consequences.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import type { AIGenerateParams } from '../server/src/ai/types.js';

let db: GameDatabase;
afterEach(() => {
  try {
    db?.close();
  } catch {
    // já fechado pelo próprio teste
  }
});

function mesa(names = ['Kael', 'Lyra']) {
  db = new GameDatabase(':memory:');
  const world = new WorldManager(db);
  const id = db.createCampaign({ title: 'Mesa' }).id;
  world.advancePhase(id, 'active');
  for (const name of names) {
    const p = db.joinPlayer(id, `J-${name}`);
    db.saveCharacter({ ...createCharacterFromInput({ campaignId: id, playerId: p.id, name, archetypeId: 'vanguard', race: 'Humano', backstory: '' }), gold: 20 });
  }
  const hero = (name: string) => world.findCharacter(id, name)!;
  const does = (effects: unknown, cause = 'Cena') => executeGMTool(db, world, id, 'apply_consequences', { cause, effects });
  return { id, world, hero, does };
}
type Mesa = ReturnType<typeof mesa>;

const sheet = (c: Character) => JSON.stringify(c);

describe('Motor de consequências: nenhuma situação é conhecida de antemão', () => {
  // Nenhuma destas causas, coisas ou condições existe no código.
  const WEIRD: Array<[string, Record<string, unknown>[], (m: Mesa) => void]> = [
    ['Engoliu vidro moído no banquete', [{ who: 'Kael', what: 'hp', change: 'lose', intensity: 'moderate' }], (m) => expect(m.hero('Kael').hpCurrent).toBeLessThan(m.hero('Kael').hpMax)],
    ['Esmagado pelo sino da catedral', [{ who: 'Kael', what: 'hp', change: 'lose', intensity: 'severe' }, { who: 'Kael', what: 'condition', change: 'gain', name: 'Surdo', intensity: 'minor' }], (m) => expect(m.hero('Kael').conditions).toContain('Surdo')],
    ['Apostou a bota num jogo de conchas', [{ who: 'Kael', what: 'gold', change: 'lose', amount: 7 }, { who: 'Lyra', what: 'gold', change: 'gain', amount: 7 }], (m) => expect([m.hero('Kael').gold, m.hero('Lyra').gold]).toEqual([13, 27])],
    ['Trocou ouro por um polvo em conserva', [{ who: 'Kael', what: 'gold', change: 'lose', amount: 5 }, { who: 'Kael', what: 'item', change: 'gain', name: 'Polvo em conserva' }], (m) => expect(m.hero('Kael').inventory.map((i) => i.name)).toContain('Polvo em conserva')],
    ['Aprendeu a língua dos corvos', [{ who: 'Lyra', what: 'ability', change: 'gain', name: 'Falar com corvos' }], (m) => expect(m.hero('Lyra').abilities.map((a) => a.name)).toContain('Falar com corvos')],
    ['Caiu do dorso de uma baleia voadora', [{ who: 'Kael', what: 'hp', change: 'lose', fallMeters: 9 }], (m) => expect(m.hero('Kael').hpCurrent).toBeLessThan(m.hero('Kael').hpMax)],
  ];
  it.each(WEIRD)('%s', async (cause, effects, check) => {
    const m = mesa();
    const res = await m.does(effects, cause);
    expect(res.failed, res.output).toBeFalsy();
    check(m);
    expect(db.listStoryEvents(m.id, 10).some((e) => e.content.includes(cause))).toBe(true);
  });

  it('uma parte impossível desfaz o resto: sem dinheiro não há item, para ninguém', async () => {
    const m = mesa();
    const before = [sheet(m.hero('Kael')), sheet(m.hero('Lyra'))];
    const res = await m.does([{ who: 'Lyra', what: 'item', change: 'gain', name: 'Coroa' }, { who: 'Kael', what: 'gold', change: 'lose', amount: 999 }]);
    expect(res.failed).toBe(true);
    expect([sheet(m.hero('Kael')), sheet(m.hero('Lyra'))]).toEqual(before);
  });

  it('sequências sorteadas nunca deixam a ficha inválida, e uma recusa não muda nada', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const pick = <T>(list: T[]) => list[rnd(list.length)];
    const names = ['Kael', 'Lyra', 'Ninguém'];
    const things = ['Concha', 'Espada Longa', 'Óleo rançoso', 'Ração'];
    const stats: Effect['what'][] = ['hp', 'pe', 'xp', 'gold', 'item', 'condition', 'ability', 'equipped', 'stance'];
    const m = mesa();
    let party = ['Kael', 'Lyra'].map(m.hero);
    let refused = 0;
    for (let i = 0; i < 4000; i++) {
      const effects: Effect[] = Array.from({ length: 1 + rnd(3) }, () => ({
        who: pick(names.slice(0, rnd(10) ? 2 : 3)),
        what: pick(stats),
        change: pick(['gain', 'lose'] as const),
        ...(rnd(2) ? { amount: rnd(30) } : {}),
        ...(rnd(2) ? { intensity: pick(INTENSITIES) } : {}),
        ...(rnd(4) ? { name: pick([...things, 'Encharcado', 'Morto']) } : {}),
      }));
      const before = party.map(sheet);
      const res = applyEffects(party, effects);
      expect(party.map(sheet)).toEqual(before); // nunca altera o que recebeu
      if (!res.ok) {
        refused++;
        expect(res.reason).toBeTruthy();
        continue;
      }
      for (const c of res.sheets) {
        expect(c.gold).toBeGreaterThanOrEqual(0);
        expect(c.peCurrent).toBeGreaterThanOrEqual(0);
        expect(c.peCurrent).toBeLessThanOrEqual(c.peMax);
        expect(c.hpCurrent).toBeLessThanOrEqual(c.hpMax);
        expect(Number.isInteger(c.hpCurrent) && Number.isInteger(c.gold) && Number.isInteger(c.xp)).toBe(true);
        expect(c.inventory.every((x) => x.quantity > 0 && x.name)).toBe(true);
        expect(new Set(c.conditions).size).toBe(c.conditions.length);
      }
      party = i % 40 === 0 ? ['Kael', 'Lyra'].map(m.hero) : res.sheets;
    }
    expect(refused).toBeGreaterThan(100);
    expect(refused).toBeLessThan(3500);
  });

  it('pedido malfeito vira recusa explicada, nunca erro nem mudança', async () => {
    const m = mesa();
    const before = sheet(m.hero('Kael'));
    for (const raw of [undefined, null, 'x', '[{', [], {}, [{ who: 'Kael' }], [{ who: 'Kael', what: 'gold', change: 'lose', amount: 'muito' }], [{ who: 'Zé', what: 'hp', change: 'lose' }]]) {
      const res = await m.does(raw);
      expect(res.failed, JSON.stringify(raw)).toBe(true);
    }
    expect(sheet(m.hero('Kael'))).toBe(before);
    expect(readEffects([{ who: 'Kael', what: 'ouro', change: 'perde', amount: '5' }]).effects[0]).toMatchObject({ what: 'gold', change: 'lose', amount: 5 });
  });

  it('item inventado faz o que foi definido para ele quando é usado', async () => {
    const m = mesa();
    await m.does([{ who: 'Kael', what: 'item', change: 'gain', name: 'Erva do riso', use: { what: 'condition', change: 'gain', name: 'Eufórico', intensity: 'minor' } }]);
    expect(itemUse(m.hero('Kael').inventory.find((i) => i.name === 'Erva do riso')!)).toMatchObject({ name: 'Eufórico' });
    m.world.useItem({ campaignId: m.id, characterName: 'Kael', itemName: 'Erva do riso' });
    expect(m.hero('Kael').conditions).toContain('Eufórico');
    expect(m.hero('Kael').inventory.some((i) => i.name === 'Erva do riso')).toBe(false);
  });

  it('condição com qualquer nome pesa conforme a gravidade', async () => {
    const m = mesa();
    await m.does([{ who: 'Kael', what: 'condition', change: 'gain', name: 'Enfeitiçado pelo mar', intensity: 'severe' }]);
    expect(conditionRule(m.hero('Kael'), 'Enfeitiçado pelo mar')).toBeTruthy();
  });
});

describe('O que está em jogo no dado', () => {
  const ask = async (m: Mesa, dc: number) => {
    await executeGMTool(db, m.world, m.id, 'request_roll', {
      targetCharacterName: 'Kael', reason: 'Atravessar o salão de lâminas', attribute: 'DES', dc,
      onFailure: [{ who: 'Kael', what: 'hp', change: 'lose', amount: 4 }], onSuccess: [{ who: 'Kael', what: 'gold', change: 'gain', amount: 3 }],
    });
    const req = db.listPendingDiceRequests(m.id).find((r) => !r.resolved)!;
    return m.world.executePlayerRoll({ campaignId: m.id, playerId: m.hero('Kael').playerId, requestId: req.id });
  };
  it('a falha e o sucesso chegam à ficha sozinhos, conforme o dado', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 60 && seen.size < 2; i++) {
      const m = mesa();
      const hp = m.hero('Kael').hpCurrent;
      const { result } = await ask(m, 12);
      const k = m.hero('Kael');
      if (result.degree === 'failure') expect([k.hpCurrent, k.gold]).toEqual([hp - 4, 20]);
      else if (result.degree === 'partial_success') expect([k.hpCurrent, k.gold]).toEqual([hp - 2, 23]);
      else expect([k.hpCurrent, k.gold]).toEqual([hp, 23]);
      seen.add(result.degree === 'failure' ? 'f' : 's');
      db.close();
    }
    expect(seen.size).toBe(2);
  });
});

/** O Mestre não chama ferramenta nenhuma; `read` é o que a IA que confere a cena devolve a cada leitura. */
function playtest(narrations: string[], read: Array<Record<string, unknown> | undefined>, ruling?: Array<Record<string, unknown>>) {
  const m = mesa();
  const ai = new AIOrchestrator(db, m.world);
  const prompts: string[] = [];
  const next = <T>(l: T[]) => (l.length > 1 ? l.shift()! : l[0]);
  ai.registerCustomProvider('mock', {
    name: 'roteiro',
    async generate(req: AIGenerateParams) {
      const base = { text: '', toolCalls: [], inputTokens: 1, outputTokens: 1 };
      const all = req.messages.map((x) => x.content).join('\n');
      if (req.toolChoice === ARBITER_TOOL.name) return ruling ? { ...base, toolCalls: [{ id: 'a', name: req.toolChoice, arguments: { actions: ruling } }] } : base;
      if (req.toolChoice) {
        const args = next(read);
        return args ? { ...base, toolCalls: [{ id: 'l', name: req.toolChoice, arguments: { changes: [], actors: [], ...args } }] } : base;
      }
      if (/array JSON de 3 strings|RESUMIDOR/.test(all)) return { ...base, text: '[]' };
      prompts.push(all);
      return { ...base, text: next(narrations) };
    },
  });
  const act = async (content: string, who = 'Kael') => {
    db.addEvent({ campaignId: m.id, type: 'player_action', visibility: 'public', actorName: who, content });
    return (await ai.runGMTurn(m.id)).narrationEvent?.content ?? '';
  };
  return { ...m, act, prompts };
}

const rule = (who: string, over: Record<string, unknown> = {}) => ({ a_character: who, b_kind: 'faz', c_body: '', d_harm: 'none', e_fall_meters: 0, f_gold_spent: 0, g_item_lost: '', h_opposed: '', ...over });

describe('Árbitro: o que a ação causa, antes de a cena ser contada', () => {
  it('ferimento que ninguém registrou entra na ficha e a cena é refeita com ele', async () => {
    const t = playtest(['Kael enfia o braço e sorri. O ninho zumbe alto na sala vazia.', 'As vespas rasgam o braço de Kael. O ninho zumbe alto na sala vazia.'], [{}], [rule('Kael', { d_harm: 'moderate' })]);
    const hp = t.hero('Kael').hpCurrent;
    expect(await t.act('Enfio o braço no ninho de vespas de ferro')).toContain('rasgam o braço');
    expect(t.hero('Kael').hpCurrent).toBeLessThan(hp);
  });

  it('só alcança quem agiu, só tira o que a pessoa tem e citou, e nunca dá nada', async () => {
    const t = playtest(['Kael enfia o braço no ninho e sorri com calma.'], [{}], [
      rule('Lyra', { d_harm: 'severe' }),
      rule('Kael', { f_gold_spent: -50, g_item_lost: 'Trono de gelo' }),
      rule('Kael', { g_item_lost: 'Poção de Cura Menor' }),
      rule('Kael', { f_gold_spent: 9999 }),
      rule('Kael', { b_kind: 'pensa', d_harm: 'deadly', f_gold_spent: 5 }),
    ]);
    const before = [sheet(t.hero('Kael')), sheet(t.hero('Lyra'))];
    await t.act('Enfio o braço no ninho');
    expect([sheet(t.hero('Kael')), sheet(t.hero('Lyra'))]).toEqual(before);
  });

  it('gasto e perda saem da ficha', async () => {
    const t = playtest(['O balcão estremece. A taverna inteira bate palmas para Kael.'], [{}], [rule('Kael', { f_gold_spent: 6, g_item_lost: 'poção de cura menor' })]);
    await t.act('Pago seis moedas e quebro minha poção no balcão');
    expect(t.hero('Kael').gold).toBe(14);
    expect(t.hero('Kael').inventory.some((i) => i.name === 'Poção de Cura Menor')).toBe(false);
  });

  it('o dinheiro de uma compra sai uma vez só, mesmo contado pelo árbitro e pela cena', async () => {
    const t = playtest(['Marta recolhe as moedas e entrega a lanterna azul a Kael.'], [{ changes: [{ kind: 'purchase', character: 'Kael', item: 'Lanterna Azul', amount: 6, evidence: 'entrega a lanterna azul a Kael' }] }], [rule('Kael', { f_gold_spent: 6 })]);
    await t.act('Compro a lanterna azul por seis moedas');
    expect(t.hero('Kael').gold).toBe(14);
    expect(t.hero('Kael').inventory.some((i) => i.name === 'Lanterna Azul')).toBe(true);
  });

  it('quem resiste obriga um dado, com a dificuldade do árbitro', async () => {
    const t = playtest(['Kael estica a mão até a chave. O carcereiro começa a virar o rosto.'], [{}], [rule('Kael', { h_opposed: 'carcereiro', i_attribute: 'DES', j_difficulty: 14 })]);
    await t.act('Tiro a chave do pescoço dele');
    expect(db.listPendingDiceRequests(t.id).filter((r) => !r.resolved)).toMatchObject([{ targetCharacterName: 'Kael', dc: 14, attribute: 'DES' }]);
  });

  it('pergunta do jogador não vira acontecimento, mesmo que o árbitro erre', async () => {
    const t = playtest(['O telhado fica alto. O vento empurra a poeira da praça deserta.'], [{}], [rule('Kael', { d_harm: 'severe', e_fall_meters: 9 })]);
    const before = sheet(t.hero('Kael'));
    await t.act('Será que eu sobreviveria se pulasse do telhado?');
    expect(sheet(t.hero('Kael'))).toBe(before);
  });
});

describe('Leitura da cena por outra IA, decidida pelo servidor', () => {
  it('venda recusada na cena não é lida como venda', async () => {
    const scene = 'Marta conta as moedas de Kael, ri e empurra a bolsa de volta. A espada continua na parede.';
    const t = playtest([scene], [{ changes: [{ a_status: 'nao_concluido', kind: 'purchase', character: 'Kael', item: 'Espada de Prata', amount: 500, evidence: 'empurra a bolsa de volta' }] }]);
    expect(await t.act('Compro a espada')).toBe(scene);
  });

  it('dado pedido só no texto abre a rolagem de verdade, uma vez', async () => {
    const t = playtest(['A tábua range sob Kael e começa a ceder. Role Destreza para não cair.'], [{ rolls: [{ character: 'Kael', reason: 'Não cair', attribute: 'DES', dc: 15, evidence: 'Role Destreza para não cair' }] }]);
    await t.act('Atravesso a tábua');
    expect(db.listPendingDiceRequests(t.id).filter((r) => !r.resolved)).toMatchObject([{ targetCharacterName: 'Kael', dc: 15, attribute: 'DES' }]);
  });

  it('informação não vira item, nem pela cena nem pelo Mestre, mas o preço dela é pago', async () => {
    const t = playtest(['Marta conta a Kael a informação verdadeira sobre o poço e guarda o segredo dela.'], [{ changes: [{ a_status: 'concluido', kind: 'item_gain', character: 'Kael', item: 'Informação verdadeira', itemIsObject: false, evidence: 'conta a Kael a informação verdadeira' }] }]);
    const before = t.hero('Kael').inventory.length;
    await t.act('Pergunto pelo poço');
    // A regra não conhece palavra nenhuma: quem descreve diz o que a coisa é.
    expect((await t.does([{ who: 'Kael', what: 'item', change: 'gain', name: 'Luz', nature: 'cenario_ou_ideia' }])).failed).toBe(true);
    expect((await t.does([{ who: 'Kael', what: 'condition', change: 'gain', name: 'Passagem escondida', nature: 'cenario_ou_ideia' }])).failed).toBe(true);
    expect((await t.does([{ who: 'Kael', what: 'condition', change: 'gain', name: 'Mão dormente', nature: 'estado_que_atrapalha' }])).failed).toBeFalsy();
    expect((await t.does([{ who: 'Kael', what: 'item', change: 'gain', name: 'Pista', isObject: false }])).failed).toBe(true);
    await t.does([{ who: 'Kael', what: 'gold', change: 'lose', amount: 4 }, { who: 'Kael', what: 'item', change: 'gain', name: 'Boato', isObject: false }]);
    expect([t.hero('Kael').inventory.length, t.hero('Kael').gold]).toEqual([before, 16]);
  });

  it('trecho desmentido sai da cena sem derrubar o resto', async () => {
    const t = playtest(['Marta limpa o balcão devagar e encara Kael por cima do pano encardido. Kael paga quinhentas moedas pela espada de prata.'], [
      { changes: [{ kind: 'purchase', character: 'Kael', item: 'Espada de Prata', amount: 500, evidence: 'Kael paga quinhentas moedas' }] },
    ]);
    const told = await t.act('Compro a espada');
    expect(told).toContain('Marta limpa o balcão');
    expect(told).not.toContain('quinhentas');
  });

  it('quem não declarou nada não age, com qualquer verbo', async () => {
    const t = playtest(['Kael abre o baú. Lyra dedilhou a cítara com raiva. A poeira sobe devagar pela sala escura e fria.'], [
      { actors: [{ name: 'Kael', evidence: 'Kael abre o baú' }, { name: 'Lyra', evidence: 'Lyra dedilhou a cítara' }] },
    ]);
    const told = await t.act('Abro o baú');
    expect(told).not.toContain('dedilhou');
    expect(told).toContain('Kael abre o baú');
  });

  it('morto não age e quem não pode agir também não, com qualquer verbo', async () => {
    const t = playtest(['O velho Brum assobia uma cantiga no corredor.'], [{ actors: [{ name: 'Brum', evidence: 'Brum assobia uma cantiga' }] }]);
    t.world.upsertNPC({ campaignId: t.id, name: 'Brum', role: 'guia', publicSummary: 'Velho', status: 'dead' });
    expect(await t.act('Escuto o corredor')).not.toContain('assobia');
  });

  it('usar o que não está na ficha não passa', async () => {
    const t = playtest(['Kael toca o berrante de osso e o som enche o vale.'], [{ uses: [{ character: 'Kael', name: 'berrante de osso', kind: 'item', evidence: 'toca o berrante de osso' }] }]);
    expect(await t.act('Chamo ajuda')).not.toContain('berrante');
  });

  it('sem o árbitro, a queda com altura escrita ainda machuca', async () => {
    const t = playtest(['Kael cai e se levanta rindo na lama do fundo.'], [undefined]);
    const hp = t.hero('Kael').hpCurrent;
    await t.act('Pulo lá de cima, doze metros');
    expect(t.hero('Kael').hpCurrent).toBeLessThan(hp);
  });

  it('o Mestre não recebe mais alertas por palavra', async () => {
    const t = playtest(['Kael encara o guarda. Ninguém se mexe na praça molhada.'], [{}]);
    await t.act('Ataco o guarda com a espada');
    expect(t.prompts.join()).not.toMatch(/DIRETRIZES DO VERIFICADOR|COMBATE HOSTIL DETECTADO/);
  });

  it('as portas antigas saíram da lista do Mestre, sem perder compatibilidade', () => {
    const names = GM_TOOLS.map((t) => t.name);
    expect(names).toContain('apply_consequences');
    for (const old of ['update_character', 'resolve_hazard', 'trade', 'consume_item']) expect(names).not.toContain(old);
  });
});
