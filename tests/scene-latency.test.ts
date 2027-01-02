import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AIOrchestrator } from '../server/src/ai/orchestrator.js';
import type { AIGenerateParams, AIGenerateResult } from '../server/src/ai/types.js';
import { effectsOfRuling, parseRulings } from '../server/src/ai/arbiter.js';
import { findLeaks } from '../server/src/ai/secrets.js';
import { GameDatabase } from '../server/src/db/database.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import { retrieveCampaignMemory } from '../server/src/memory/memoryEngine.js';
import { WorldManager } from '../server/src/world/worldManager.js';

const SECRET = 'O prefeito Aldric entregou os moradores ao culto da Lua Pálida.';
type Stage = 'judge_actions' | 'report_narrated_changes' | 'update_backstage' | 'direcao' | 'direct_scene' | 'narracao' | 'sugestoes';
type Reply = { ms?: number; args?: Record<string, unknown>; text?: string; tools?: Array<[string, Record<string, unknown>]> };

const SCRIPT = { beats: [{ cause: 'Kael', text: 'Kael empurra a porta.' }], hook: 'Algo se mexe.' };

/** O pedido principal do Mestre também chama direct_scene; o de reserva só oferece essa ferramenta. */
const stageOf = (req: AIGenerateParams) => (req.toolChoice === 'direct_scene' && req.tools!.length > 1 ? 'direcao' : req.toolChoice);

let db: GameDatabase;
beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => {}));
afterEach(() => (vi.restoreAllMocks(), db.close()));

/** Uma mesa em que cada etapa da IA demora o que o teste mandar. */
function table(reply: (stage: Stage, nth: number) => Reply = () => ({}), providerName = 'mock') {
  db = new GameDatabase(':memory:');
  const world = new WorldManager(db);
  const ai = new AIOrchestrator(db, world);
  const id = db.createCampaign({ title: 'Poço' }).id;
  world.advancePhase(id, 'active');
  db.updateAIConfig({ voiceProvider: 'off', imageProvider: 'off', showSuggestedActions: true, defaultProvider: providerName as never });
  world.updateNarrativePlan(id, { worldBible: SECRET, approachingDanger: { title: 'Enchente', description: 'O rio sobe', progress: 1, maxProgress: 6, preventionClues: [], triggered: false } });
  const player = db.joinPlayer(id, 'Jo');
  db.saveCharacter(createCharacterFromInput({ campaignId: id, playerId: player.id, name: 'Kael', archetypeId: 'vanguard', race: 'Humano' }));
  const asked: Array<{ stage: Stage; req: AIGenerateParams }> = [];
  ai.registerCustomProvider(providerName, {
    name: 'lenta',
    async generate(req: AIGenerateParams): Promise<AIGenerateResult> {
      const all = req.messages[0].content;
      const stage = (stageOf(req) ?? (/array JSON de 3 strings/.test(all) ? 'sugestoes' : all.startsWith('Você é o NARRADOR') ? 'narracao' : 'direcao')) as Stage;
      asked.push({ stage, req });
      const r = reply(stage, asked.filter((a) => a.stage === stage).length);
      if (r.ms) await new Promise((ok) => setTimeout(ok, r.ms));
      const base = { text: '', inputTokens: 1, outputTokens: 1 };
      if (stage === 'narracao') return { ...base, toolCalls: [], text: r.text ?? 'Kael empurra a porta e ela cede com um gemido. Lá dentro, algo se arrasta no escuro.' };
      if (stage === 'sugestoes') return { ...base, toolCalls: [], text: '["Recuar", "Gritar", "Acender a tocha"]' };
      if (stage === 'direcao') return { ...base, toolCalls: [...(r.tools ?? []), ...(r.args?.noScript ? [] : [['direct_scene', { ...SCRIPT, ...r.args }] as const])].map(([name, a], i) => ({ id: `d${i}`, name, arguments: a })) };
      // Salvo ordem em contrário, toda oferta é aceita.
      const args = { ...(req.toolChoice === 'judge_offers' ? { offers: [{ a_character: 'Kael', b_reply: '', c_payment: 'com_a_outra_pessoa', c_request: 'atendeu', d_gets: '' }] } : {}), ...(stage === 'direct_scene' ? SCRIPT : { changes: [], actors: [], rolls: [] }), ...r.args };
      return { ...base, toolCalls: [{ id: 't', name: req.toolChoice!, arguments: args }] };
    },
  });
  const act = (content = 'Empurro a porta', secret = false) => {
    db.addEvent({ campaignId: id, type: 'player_action', visibility: secret ? 'private' : 'public', ...(secret ? { targetPlayerId: player.id } : {}), actorName: 'Kael', content });
    return ai.runGMTurn(id);
  };
  return { id, ai, world, act, asked, plan: () => db.getCampaignSecrets(id).narrativePlan, camp: () => db.getCampaignById(id)!, trace: () => db.listTurnTraces(id)[0] };
}

describe('O que não muda a cena não segura a cena', () => {
  it('a cena sai sem esperar os bastidores, e o juiz trabalha junto com o Mestre', async () => {
    const slow: Partial<Record<Stage, number>> = { judge_actions: 300, direcao: 300, narracao: 100, report_narrated_changes: 100, update_backstage: 900 };
    const t = table((s) => ({ ms: slow[s] }));
    const started = Date.now();
    const { narrationEvent } = await t.act();
    expect(narrationEvent).toBeTruthy();
    expect(Date.now() - started).toBeLessThan(750);
    await t.ai.backstageDone(t.id);
    const steps = t.trace().steps;
    expect(steps.map((s) => s.stage)).toContain('bastidores');
    const at = (stage: string) => steps.find((s) => s.stage === stage)!.at!;
    expect(at('direcao') - at('arbitro')).toBeLessThan(100);
    expect(steps.map((s) => s.stage)).not.toContain('roteiro');
    expect(t.trace().ms).toBeLessThan(750);
  });

  it('o Mestre não recebe as ferramentas de bastidor antes da cena', async () => {
    const t = table();
    await t.act();
    const offered = t.asked.find((a) => a.stage === 'direcao')!.req.tools!.map((x) => x.name);
    expect(offered).toContain('apply_consequences');
    for (const late of ['update_scene', 'update_narrative_plan', 'upsert_npc', 'update_world_map', 'log_journal']) expect(offered).not.toContain(late);
  });

  it('depois da cena chegam lugar, plano, NPC e palavras de busca', async () => {
    const t = table((s) =>
      s === 'update_backstage'
        ? { args: { scene: { currentScene: 'Lugar antigo', atmosphere: 'Fria' }, plan: { hiddenThreats: ['Um vulto'] }, npcs: [{ name: 'Borin', role: 'coveiro', publicSummary: 'Homem curvado.' }], search: ['tumba', 'cemitério'] } }
        : s === 'direcao' ? { args: { a_place: 'LUGAR NOVO', a_new_place: 'Cripta' } } : {}
    );
    const { narrationEvent } = await t.act();
    await t.ai.backstageDone(t.id);
    // O lugar vem da decisão da cena; os bastidores não escrevem por cima.
    expect(t.camp()).toMatchObject({ currentScene: 'Cripta', atmosphere: 'Fria' });
    expect(t.plan().hiddenThreats).toEqual(['Um vulto']);
    expect(db.listNPCs(t.id).map((n) => n.name)).toContain('Borin');
    const found = retrieveCampaignMemory(db, t.id, 'Onde fica o cemitério?', new Set(), 8, { mode: 'public' }).historicalEvents.map((e) => e.id);
    expect(found).toContain(narrationEvent!.id);
  });

  it('bastidor que contaria um segredo na tela é recusado, e as opções chegam com o texto', async () => {
    const t = table((s) => (s === 'update_backstage' ? { args: { scene: { currentScene: 'Casa de quem entregou os moradores ao culto da Lua Pálida', suggestedActions: ['a', 'b', 'c'] } } } : {}), 'gemini');
    await t.act();
    await t.ai.backstageDone(t.id);
    expect(t.camp().currentScene ?? '').not.toContain('Lua Pálida');
    expect(t.camp().suggestedActions).toEqual(['Recuar', 'Gritar', 'Acender a tocha']);
  });

  it('as opções vêm na conferência, sem outro pedido, e só há outro quando ela não as trouxe', async () => {
    const t = table((s) => (s === 'report_narrated_changes' ? { args: { z_options: ['Ouvir o poço', 'Achar quem entregou os moradores ao culto da Lua Pálida', 'Voltar'] } } : {}), 'gemini');
    await t.act();
    await t.ai.backstageDone(t.id);
    expect(t.camp().suggestedActions).toEqual(['Ouvir o poço', 'Voltar']);
    expect(t.asked.some((a) => a.stage === ('sugestoes' as Stage))).toBe(false);
  });

  it('na NVIDIA, a conferência atrasada traz as opções quando responde', async () => {
    const t = table((s) => (s === 'report_narrated_changes' ? { ms: 400, args: { z_options: ['Ouvir o poço', 'Voltar'] } } : {}), 'nvidia');
    await t.act();
    expect(t.camp().suggestedActions).toEqual([]);
    await t.ai.backstageDone(t.id);
    expect(t.camp().suggestedActions).toEqual(['Ouvir o poço', 'Voltar']);
    expect(t.asked.some((a) => a.stage === ('sugestoes' as Stage))).toBe(false);
  });

  it('com a conferência lenta, as opções vêm de um pedido pequeno', { timeout: 15_000 }, async () => {
    const t = table((s) => (s === 'report_narrated_changes' ? { ms: 5500, args: { z_options: ['Ouvir o poço', 'Voltar'] } } : {}), 'nvidia');
    await t.act();
    await vi.waitFor(() => expect(t.camp().suggestedActions).toEqual(['Recuar', 'Gritar', 'Acender a tocha']), { timeout: 5000 });
    await t.ai.backstageDone(t.id);
  });

  it('os bastidores não reescrevem o mundo, não soltam segredos e não esvaziam o plano', async () => {
    const t = table((s) =>
      s === 'update_backstage'
        ? { args: { plan: { worldBible: 'Uma vila qualquer', discoveredClues: [SECRET], openMysteries: [] }, journal: { entry: 'Nada a registrar', isMilestone: false }, search: ['culto', 'tumba'], facts: [{ kind: 'secret', text: SECRET, evidence: 'Kael empurra a porta' }] } }
        : {}
    );
    t.world.updateNarrativePlan(t.id, { openMysteries: ['Quem apagou a vela?'] });
    const { narrationEvent } = await t.act();
    await t.ai.backstageDone(t.id);
    expect(db.getCampaignSecrets(t.id).worldBible).toBe(SECRET);
    expect(t.plan().discoveredClues).not.toContain(SECRET);
    expect(t.plan().openMysteries).toEqual(['Quem apagou a vela?']);
    expect(db.getWorldFacts(t.id)).toHaveLength(0);
    const shown = db.listStoryEvents(t.id, 50);
    expect(shown.find((e) => e.id === narrationEvent!.id)!.metadata!.searchTerms).toBe('tumba');
    expect(JSON.stringify(shown)).not.toContain('Nada a registrar');
  });

  it('cena secreta não mexe no que a mesa vê', async () => {
    const t = table((s) => (s === 'update_backstage' ? { args: { scene: { currentScene: 'Esconderijo de Kael' }, journal: { entry: 'Kael roubou', isMilestone: true }, plan: { openMysteries: ['Quem viu Kael?'] } } } : {}));
    await t.act('Roubo a chave', true);
    await t.ai.backstageDone(t.id);
    expect(t.camp().currentScene ?? '').not.toContain('Esconderijo');
    expect(JSON.stringify(db.listStoryEvents(t.id, 50).filter((e) => e.visibility === 'public'))).not.toContain('roubou');
    expect(t.plan().openMysteries).toEqual(['Quem viu Kael?']);
  });

  it('o relógio do perigo, que andou enquanto a IA pensava, não volta atrás', async () => {
    const t = table((s) => (s === 'update_backstage' ? { ms: 50, args: { plan: { approachingDanger: { title: 'Enchente', progress: 1 } } } } : {}));
    for (let i = 0; i < 4; i++) {
      const before = t.plan().approachingDanger!.progress;
      await t.act();
      const moved = t.plan().approachingDanger!.progress;
      await t.ai.backstageDone(t.id);
      expect(t.plan().approachingDanger!.progress).toBeGreaterThanOrEqual(Math.max(before, moved));
    }
    expect(t.plan().approachingDanger!.progress).toBeGreaterThan(1);
  });

  it('rodada desfeita não recebe os bastidores atrasados', async () => {
    const t = table((s) => (s === 'update_backstage' ? { ms: 80, args: { plan: { hiddenThreats: ['Um vulto'] } } } : {}));
    const { narrationEvent } = await t.act();
    vi.spyOn(db, 'listStoryEvents').mockImplementation(() => []);
    await t.ai.backstageDone(t.id);
    vi.mocked(db.listStoryEvents).mockRestore();
    expect(narrationEvent).toBeTruthy();
    expect(t.plan().hiddenThreats).not.toContain('Um vulto');
  });

  it('pedido preso na NVIDIA ganha um segundo, e vale o que chegar antes', async () => {
    const t = table((s, nth) => (s === 'judge_actions' && nth === 1 ? { ms: 7000 } : {}), 'nvidia');
    const started = Date.now();
    await t.act();
    expect(Date.now() - started).toBeLessThan(5500);
    await t.ai.backstageDone(t.id);
    expect(t.asked.filter((a) => a.stage === 'judge_actions')).toHaveLength(2);
  }, 10000);

  it('a conferência lenta, que ninguém espera, não vira dois pedidos', async () => {
    const t = table((s) => (s === 'report_narrated_changes' ? { ms: 2500 } : {}), 'nvidia');
    await t.act();
    await t.ai.backstageDone(t.id);
    expect(t.asked.filter((a) => a.stage === 'report_narrated_changes')).toHaveLength(1);
  }, 10000);
});

describe('O Mestre que não responde', () => {
  it('na NVIDIA, a cena sai com o roteiro curto em vez de esperar meio minuto', async () => {
    const t = table((s) => (s === 'direcao' ? { ms: 40000 } : {}), 'nvidia');
    const started = Date.now();
    const { narrationEvent } = await t.act();
    expect(narrationEvent!.content).toContain('Kael empurra a porta');
    expect(Date.now() - started).toBeLessThan(13000);
    expect(t.asked.filter((a) => a.stage === 'direct_scene')).toHaveLength(1);
  }, 20000);
});

describe('Ficha, dado e texto saem da mesma decisão', () => {
  const ROLL: [string, Record<string, unknown>] = ['request_roll', { targetCharacterName: 'Kael', reason: 'Puxar a grade', attribute: 'FOR', dc: 13 }];
  const plan = {
    beats: [{ cause: 'Kael', text: 'A grade se abre.' }, { cause: 'mundo', text: 'A chuva aperta.' }],
    npcs: [{ name: 'Iracema', cause: 'Kael', reaction: 'aceita as moedas' }, { name: 'Borin', cause: 'mundo', reaction: 'acende o cachimbo' }],
    hook: 'A passagem está livre.',
  };
  const play = async (tools: Array<[string, Record<string, unknown>]>, reply: (s: Stage, nth: number) => Reply = () => ({})) => {
    const t = table((s, nth) => (s === 'direcao' ? { tools, args: plan } : reply(s, nth)));
    const { narrationEvent } = await t.act('Puxo a corda');
    await t.ai.backstageDone(t.id);
    return { t, content: narrationEvent!.content, told: t.asked.find((a) => a.stage === 'narracao')!.req.messages.at(-1)!.content };
  };

  it('com um dado pendente, o narrador não recebe o desfecho nem a reação de quem dependia dele', async () => {
    const free = (await play([])).told;
    for (const line of ['A grade se abre', 'aceita as moedas', 'A passagem está livre']) expect(free).toContain(line);
    const { told } = await play([ROLL]);
    for (const line of ['A grade se abre', 'aceita as moedas', 'A passagem está livre']) expect(told).not.toContain(line);
    expect(told).toContain('A chuva aperta');
    expect(told).toContain('acende o cachimbo');
    expect(told).toContain('Kael: Puxo a corda');
  });

  it('o dado aberto pelo árbitro também segura o desfecho', async () => {
    const { told } = await play([], (s) => (s === 'judge_actions' ? { args: { actions: [{ a_character: 'Kael', b_kind: 'faz', c_body: 'puxa', d_harm: 'none', e_fall_meters: 0, f_gold_spent: 0, g_item_lost: '', h_opposed: 'o guarda', i_attribute: 'FOR', j_difficulty: 13 }] } } : {}));
    expect(told).not.toContain('A grade se abre');
  });

  it('pedido recusado não chega ao narrador como acontecimento', async () => {
    const { told } = await play([['apply_consequences', { cause: 'suborno', effects: [{ who: 'Kael', what: 'gold', change: 'lose', amount: 9000, nature: 'numero_da_ficha' }] }]]);
    expect(told).not.toContain('A grade se abre');
    expect(told).toContain('NÃO ACONTECEU');
  });

  it('se o texto se adianta ao dado, a frase sai e a ficha não muda', async () => {
    const text = 'Kael segura a corda e firma os pés no barro. Kael acha um mapa atrás da grade. A chuva aperta e Borin acende o cachimbo.';
    const { t, content } = await play([ROLL], (s) =>
      s === 'narracao' ? { text } : s === 'report_narrated_changes'
        ? { args: { early: [{ character: 'Kael', evidence: 'Kael acha um mapa' }], changes: [{ a_status: 'concluido', b_nature: 'coisa_que_se_guarda', kind: 'item_gain', character: 'Kael', item: 'mapa', evidence: 'Kael acha um mapa' }] } }
        : {}
    );
    expect(content).not.toContain('mapa');
    expect(content).toContain('firma os pés');
    expect(db.listCharacters(t.id)[0].inventory.map((i) => i.name)).not.toContain('mapa');
  });

  it('mudança gravada que o texto não conta pede outra redação', async () => {
    const bruised = 'Kael puxa a corda, e ela rasga a palma da mão dele. A grade range e cede de uma vez no escuro.';
    const { t, content } = await play([['apply_consequences', { cause: 'corda áspera', effects: [{ who: 'Kael', what: 'hp', change: 'lose', amount: 2 }] }]], (s, nth) =>
      s === 'report_narrated_changes' && nth === 1 ? { args: { untold: [1] } } : s === 'narracao' && nth === 2 ? { text: bruised } : {}
    );
    expect(content).toBe(bruised);
    expect(t.asked.filter((a) => a.stage === 'narracao')[1].req.messages.at(-1)!.content).toMatch(/precisa contar.*-2/);
  });

  it('o mesmo pagamento não é cobrado duas vezes, nem pelo Mestre nem pelo árbitro', async () => {
    const pay = (cause: string): [string, Record<string, unknown>] => ['apply_consequences', { cause, effects: [{ who: 'Kael', what: 'gold', change: 'lose', amount: 5, nature: 'numero_da_ficha' }] }];
    const { t } = await play([pay('suborno'), pay('moedas entregues a Iracema')], (s) => (s === 'judge_actions' ? { args: { actions: [{ a_character: 'Kael', b_kind: 'faz', c_body: 'paga', d_harm: 'none', e_fall_meters: 0, f_gold_spent: 5, g_item_lost: '', h_opposed: '' }] } } : {}));
    const paid = t.trace().tools.filter((x) => x.committed && JSON.stringify(x.args).includes('gold'));
    expect(paid).toHaveLength(1);
  });

  it('se o Mestre esquece o roteiro, ele é pedido com os resultados à vista', async () => {
    const t = table((s) => (s === 'direcao' ? { args: { noScript: true }, tools: [['apply_consequences', { cause: 'corda', effects: [{ who: 'Kael', what: 'hp', change: 'lose', amount: 2 }] }]] } : {}));
    await t.act('Puxo a corda');
    await t.ai.backstageDone(t.id);
    expect(t.asked.filter((a) => a.stage === 'direct_scene')).toHaveLength(1);
    expect(JSON.stringify(t.asked.find((a) => a.stage === 'direct_scene')!.req.messages)).toContain('HP -2');
  });

  it('as ferramentas que vêm dentro do roteiro passam pelo servidor como qualquer outra', async () => {
    const { t, told } = await play([], (s) => (s === 'judge_actions' ? { args: { actions: [] } } : {}));
    expect(told).toContain('A grade se abre');
    const inside = table((s) => (s === 'direcao' ? { args: { ...plan, a_rules: [{ tool: 'apply_consequences', args: { cause: 'corda', effects: [{ who: 'Kael', what: 'gold', change: 'gain', amount: 2 }] } }, { tool: 'request_roll', args: JSON.stringify(ROLL[1]) }, { tool: 'update_narrative_plan', args: { worldBible: 'outro' } }] } } : {}));
    await inside.act('Puxo a corda');
    await inside.ai.backstageDone(inside.id);
    expect(inside.trace().tools.map((x) => [x.name, x.committed])).toEqual([['apply_consequences', true], ['request_roll', true]]);
    expect(inside.asked.find((a) => a.stage === 'narracao')!.req.messages.at(-1)!.content).not.toContain('A grade se abre');
    expect(t.asked.filter((a) => a.stage === 'direct_scene')).toHaveLength(0);
  });

  it('ver, ouvir ou achar algo não fere ninguém, e ferimento de verdade fere', async () => {
    const text = 'Kael puxa a corda e escuta um arrasto na areia. Uma luz estranha flutua sobre o recife enquanto a maré sobe devagar.';
    const hurt = (extra: object) => ({ changes: [{ a_status: 'concluido', b_nature: 'numero_da_ficha', kind: 'damage', character: 'Kael', amount: 4, evidence: 'escuta um arrasto na areia', ...extra }] });
    const life = async (extra: object) => {
      const { t } = await play([], (s) => (s === 'narracao' ? { text } : s === 'report_narrated_changes' ? { args: hurt(extra) } : {}));
      const c = db.listCharacters(t.id)[0];
      return c.hpMax - c.hpCurrent;
    };
    expect(await life({ c_wound: 'nenhum_ferimento' })).toBe(0);
    expect(await life({ c_wound: 'dor_ou_ferida_antiga' })).toBe(0);
    expect(await life({ b_nature: 'o_que_viu_ou_sabe' })).toBe(0);
    const real = await life({ c_wound: 'ferimento_novo', amount: 30 });
    expect(real).toBeGreaterThan(0);
    // O texto não diz número algum: vale o sorteio do servidor, não os 30 da IA.
    expect(real).toBeLessThanOrEqual(6);
  });

  it('atacar alguém fora de combate sempre abre um dado, mesmo que o Mestre só cobre outra coisa', async () => {
    const attack = { a_character: 'Kael', b_kind: 'ataca', c_body: 'golpeia', d_harm: 'none', e_fall_meters: 0, f_gold_spent: 0, g_item_lost: '', h_opposed: 'Iracema' };
    const coin: [string, Record<string, unknown>] = ['apply_consequences', { cause: 'moeda', effects: [{ who: 'Kael', what: 'gold', change: 'lose', amount: 1 }] }];
    const { t, told } = await play([coin], (s) => (s === 'judge_actions' ? { args: { actions: [attack] } } : {}));
    expect(db.listPendingDiceRequests(t.id).map((d) => d.reason)).toEqual([expect.stringMatching(/^Atacar Iracema/)]);
    expect(told).not.toContain('A grade se abre');
  });

  it('o que o mundo já mostrou não volta no roteiro, e a frase repetida sai do texto', async () => {
    const again = 'Uma luz fria pisca no recife e some atrás das pedras molhadas.';
    const t = table((s, nth) =>
      s === 'direcao' ? { args: { beats: [{ cause: 'Kael', text: `Kael avança ${nth}.` }, { cause: 'mundo', text: 'Uma luz fria pisca no recife.' }], hook: 'O que era?' } }
        : s === 'narracao' ? { text: nth === 1 ? `Kael chega à praia deserta. ${again}` : `Kael sobe a duna e encontra pegadas frescas indo para o norte. ${again}` } : {}
    );
    await t.act('Ando até a praia');
    const { narrationEvent } = await t.act('Subo a duna');
    await t.ai.backstageDone(t.id);
    const told = t.asked.filter((a) => a.stage === 'narracao').map((a) => a.req.messages.at(-1)!.content);
    expect(told[0]).toContain('pisca no recife');
    expect(told[1]).not.toContain('pisca no recife');
    expect(narrationEvent!.content).toBe('Kael sobe a duna e encontra pegadas frescas indo para o norte.');
  });

  it('a ficha mexida pelas regras chega ao narrador como resultado oficial', async () => {
    expect((await play([['apply_consequences', { cause: 'corda áspera', effects: [{ who: 'Kael', what: 'hp', change: 'lose', amount: 2 }] }]])).told).toMatch(/RESULTADO OFICIAL[\s\S]*Kael: leva um ferimento/);
  });

  it('conferência travada não segura a cena, e a ficha é acertada depois', async () => {
    const hurt = { changes: [{ a_status: 'concluido', b_nature: 'numero_da_ficha', kind: 'damage', character: 'Kael', amount: 3, evidence: 'corta a mão de Kael' }] };
    const t = table((s, nth) => (s === 'narracao' ? { text: 'A corda corta a mão de Kael, e a grade range no escuro. Alguém prende a respiração do outro lado.' } : s === 'report_narrated_changes' ? { ms: nth === 1 ? 6000 : 0, args: hurt } : {}));
    const hp = () => db.listCharacters(t.id)[0].hpCurrent;
    const full = hp();
    const started = Date.now();
    expect((await t.act('Puxo a corda')).narrationEvent).toBeTruthy();
    expect(Date.now() - started).toBeLessThan(5500);
    await t.ai.backstageDone(t.id);
    expect(hp()).toBeLessThan(full);
  }, 10000);

  it('árbitro atrasado não segura a cena: ele só completa o que o Mestre deixou passar', async () => {
    const t = table((s) => (s === 'judge_actions' ? { ms: 4000 } : {}));
    const started = Date.now();
    expect((await t.act()).narrationEvent).toBeTruthy();
    expect(Date.now() - started).toBeLessThan(2000);
    await t.ai.backstageDone(t.id);
  });

  it('a jogada seguinte não espera os bastidores', async () => {
    const t = table((s) => (s === 'update_backstage' ? { ms: 800, args: { scene: { currentScene: 'Lugar antigo' } } } : {}));
    await t.act();
    const started = Date.now();
    await t.act('Entro');
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe('Cena secreta com etapas correndo juntas', () => {
  it('só os pedidos da própria cena secreta conhecem o que aconteceu nela', async () => {
    const t = table((s, nth) => (s === 'narracao' && nth === 1 ? { text: 'Kael acha o Selo Negro sob o altar e o guarda na manga, sem ninguém ver.' } : s === 'update_backstage' ? { ms: 150 } : {}));
    await t.act('Procuro o Selo Negro', true);
    const own = t.asked.length;
    await t.act('Alguém achou algo no altar?');
    await t.ai.backstageDone(t.id);
    const later = t.asked.slice(own).filter((a) => JSON.stringify(a.req.messages).includes('Selo Negro'));
    // O único pedido atrasado que pode citar o segredo é o bastidor da própria cena secreta.
    expect(later.length).toBeLessThanOrEqual(1);
    for (const a of later) expect(a.stage === 'update_backstage' && !JSON.stringify(a.req.messages).includes('Alguém achou algo')).toBe(true);
    const open = db.listStoryEvents(t.id, 50).filter((e) => e.visibility === 'public');
    expect(JSON.stringify(open)).not.toContain('Selo Negro');
  });

  it('a ficha de uma cena secreta nunca é acertada com aviso para a mesa inteira', async () => {
    const hurt = { changes: [{ a_status: 'concluido', b_nature: 'numero_da_ficha', kind: 'damage', character: 'Kael', amount: 3, evidence: 'corta a mão de Kael' }] };
    const t = table((s) => (s === 'narracao' ? { text: 'A lâmina escondida no altar corta a mão de Kael, e ninguém percebe o gemido abafado.' } : s === 'report_narrated_changes' ? { ms: 5000, args: hurt } : {}));
    await t.act('Procuro no altar', true);
    await t.ai.backstageDone(t.id);
    expect(db.listCharacters(t.id)[0].hpCurrent).toBeLessThan(db.listCharacters(t.id)[0].hpMax);
    expect(JSON.stringify(db.listStoryEvents(t.id, 50).filter((e) => e.visibility === 'public'))).not.toMatch(/HP -|Kael/);
  }, 15000);
});

describe('Quem está morto pode estar na cena', () => {
  const scene = 'Kael chama por Marta junto à lareira. Ela não se move. O fogo estala e uma sombra passa pela janela da taverna.';
  const play = async (text: string, actors: unknown[]) => {
    const t = table((s, nth) => (s === 'narracao' ? { text } : s === 'report_narrated_changes' && nth === 1 ? { args: { actors } } : {}));
    t.world.upsertNPC({ campaignId: t.id, name: 'Marta', role: 'taverneira', publicSummary: 'Dona da taverna.', status: 'dead' });
    const { narrationEvent } = await t.act('Chamo Marta');
    await t.ai.backstageDone(t.id);
    return { content: narrationEvent!.content, t };
  };

  it('dizer que o corpo não reage é permitido', async () => {
    const { content, t } = await play(scene, [{ name: 'Marta', evidence: 'Ela não se move', what: 'parado_ou_sem_reagir' }]);
    expect(content).toBe(scene);
    expect(t.trace().outcome).toBe('published');
    expect(t.asked.find((a) => a.stage === 'report_narrated_changes')!.req.messages.at(-1)!.content).toContain('Marta (morto)');
  });

  it('se ela age, sai só a frase errada, e a cena continua', async () => {
    const { content } = await play(scene.replace('Ela não se move.', 'Marta serve uma cerveja e sorri.'), [{ name: 'Marta', evidence: 'Marta serve uma cerveja', what: 'faz_algo' }]);
    expect(content).not.toContain('serve uma cerveja');
    expect(content).toContain('uma sombra passa pela janela');
  });
});

describe('O dado decide, e a cena obedece', () => {
  const rolls = (id: string) => db.listPendingDiceRequests(id).filter((d) => !d.resolved);
  const told = (t: ReturnType<typeof table>, nth = -1) => t.asked.filter((a) => a.stage === 'narracao').at(nth)!.req.messages.at(-1)!.content;
  const judge = (b_kind: string, extra = {}) => ({ args: { actions: [{ a_character: 'Kael', b_kind, c_body: '', d_harm: 'none', e_fall_meters: 0, f_gold_spent: 0, g_item_lost: '', h_opposed: '', ...extra }] } });

  it('efeito mal escrito não impede o teste, e o que é válido continua em jogo', async () => {
    const t = table((s) => (s === 'direcao' ? { tools: [['request_roll', { targetCharacterName: 'Kael', reason: 'Examinar o píer', dc: 13, failHarm: 'moderate', onFailure: [{ what: 'medo' }], onSuccess: [{ who: 'Kael', what: 'item', change: 'gain', name: 'Pista', nature: 'o_que_viu_ou_sabe' }, { who: 'Kael', what: 'gold', change: 'gain', amount: 2 }] }]] } : {}));
    await t.act('Examino o píer');
    const [roll] = rolls(t.id);
    expect(roll.reason).toBe('Examinar o píer');
    expect(roll.stakes!.success).toMatchObject([{ what: 'gold', amount: 2 }]);
    expect(roll.stakes!.failure).toMatchObject([{ who: 'Kael', what: 'hp', change: 'lose', intensity: 'moderate' }]);
  });

  it('numa troca, um lado mal escrito continua cancelando tudo', async () => {
    const t = table((s) => (s === 'direcao' ? { tools: [['apply_consequences', { cause: 'Compra', effects: [{ who: 'Kael', what: 'item', change: 'gain', name: 'Espada' }, { who: 'Kael', what: 'preço' }] }]] } : {}));
    await t.act('Compro a espada');
    expect(db.listCharacters(t.id)[0].inventory.some((i) => i.name === 'Espada')).toBe(false);
  });

  it('o narrador fica sabendo quem acertou, quem errou e que a luta acabou', async () => {
    const t = table((s) => (s === 'direcao' ? { args: { npcs: [{ name: 'Criatura', cause: 'mundo', reaction: 'salta sobre o grupo' }], hook: 'Quem ataca primeiro?' } } : {}));
    db.addEvent({ campaignId: t.id, type: 'roll_result', visibility: 'public', actorName: 'Kael', content: 'Kael rolou D20 para "Golpe": 19 (Natural 15)', metadata: { degree: 'success', reason: 'Golpe contra a criatura' } });
    db.addEvent({ campaignId: t.id, type: 'system', visibility: 'public', content: 'Vitória em 1 rodada', metadata: { card: 'fight', detail: 'Kael: 1 golpe' } });
    await t.ai.runGMTurn(t.id);
    expect(told(t)).toContain('Kael CONSEGUIU: Golpe contra a criatura');
    expect(told(t)).toContain('A luta ACABOU: Vitória em 1 rodada');
    expect(told(t)).not.toMatch(/salta sobre|Quem ataca primeiro/);
    expect(t.asked.find((a) => a.stage === 'direcao')!.req.messages.some((m) => m.content.includes('Kael CONSEGUIU'))).toBe(true);
  });

  it('a cobrança da cena anterior não volta sozinha, mas pagar de novo vale', async () => {
    let spent = 5;
    const pay: [string, Record<string, unknown>] = ['apply_consequences', { cause: 'Pagamento', effects: [{ who: 'Kael', what: 'gold', change: 'lose', amount: 5, nature: 'numero_da_ficha' }] }];
    const t = table((s) => (s === 'direcao' ? { tools: [pay] } : s === 'judge_actions' ? judge('faz', { f_gold_spent: spent }) : {}));
    const gold = () => db.listCharacters(t.id)[0].gold;
    const start = gold();
    await t.act('Dou cinco moedas a Iracema');
    expect(gold()).toBe(start - 5);
    spent = 0;
    await t.act('Pergunto a Iracema sobre o farol');
    expect(gold()).toBe(start - 5);
    spent = 5;
    await t.act('Dou mais cinco moedas a Iracema');
    expect(gold()).toBe(start - 10);
  });

  it('o segredo só sai para quem o procurou', async () => {
    const reveal = { reveals: [{ earnedBy: 'Kael', how: 'olhou em volta', secret: SECRET }], beats: [{ cause: 'mundo', text: SECRET }, { cause: 'Kael', text: 'A taverna brinda a Kael.' }] };
    let kind = 'faz';
    const t = table((s) => (s === 'direcao' ? { args: reveal } : s === 'judge_actions' ? judge(kind) : {}));
    await t.act('Pago uma rodada para a taverna inteira');
    expect(told(t)).not.toContain('Lua Pálida');
    kind = 'procura';
    await t.act('Leio as cartas na gaveta');
    expect(told(t)).toContain('Lua Pálida');
  });

  it('ficar alerta não entra na ficha, e ficar com medo entra', async () => {
    const felt = (name: string, nature: string): [string, Record<string, unknown>] => ['apply_consequences', { cause: 'O barulho', effects: [{ who: 'Kael', what: 'condition', change: 'gain', name, nature }] }];
    const t = table((s) => (s === 'direcao' ? { tools: [felt('Alerta Máximo', 'humor_ou_atencao'), felt('Apavorado', 'estado_que_atrapalha')] } : {}));
    await t.act();
    expect(db.listCharacters(t.id)[0].conditions).toEqual(['Apavorado']);
  });

  it('resposta de ferramenta nunca vira cena, mesmo quando o texto do narrador é barrado', async () => {
    const t = table((s) =>
      s === 'direcao' ? { tools: [['request_roll', { targetCharacterName: 'Kael', reason: 'Forçar a porta', dc: 13 }]] } : s === 'narracao' ? { text: 'request_roll enviado para Kael. tool_calls.' } : {}
    );
    const { narrationEvent } = await t.act();
    expect(narrationEvent!.content).not.toMatch(/rolagem|CD 13|request_roll|servidor|validado/i);
    expect(narrationEvent!.content).toContain('Kael');
  });
});

it('pedaços de um segredo já contado também saem, e o que a mesa conhece fica', () => {
  db = new GameDatabase(':memory:');
  const secret = { from: 'ameaça' as const, text: 'Um vigia do culto observa o grupo do telhado da capela' };
  const scene = 'A taverna brinda. Algo se mexe no telhado da capela, um vigia observa o grupo. O vigia no telhado aguarda. A capela toca o sino.';
  expect(findLeaks(scene, [secret], ['A capela fica na praça.']).map((l) => l.sentence)).toEqual(['Algo se mexe no telhado da capela, um vigia observa o grupo.', 'O vigia no telhado aguarda.']);
  expect(findLeaks('Uma sombra cruza o telhado. A capela toca o sino.', [secret])).toEqual([]);
});

it('quem golpeia não perde a arma nem se fere com o próprio golpe, e quem examina não gasta o que examina', () => {
  db = new GameDatabase(':memory:');
  const hero = createCharacterFromInput({ campaignId: 'c', playerId: 'p', name: 'Kael', archetypeId: 'vanguard', race: 'Humano' });
  const weapon = hero.inventory.find((i) => i.type === 'weapon')!.name;
  for (const b_kind of ['ataca', 'procura']) {
    const call = { a_character: 'Kael', b_kind, d_harm: b_kind === 'ataca' ? 'moderate' : 'none', e_fall_meters: 0, f_gold_spent: 0, g_item_lost: weapon, h_opposed: b_kind === 'ataca' ? 'Tobias' : '' };
    const [r] = parseRulings({ text: '', inputTokens: 0, outputTokens: 0, toolCalls: [{ id: 'a', name: 'judge_actions', arguments: { actions: [call] } }] }, [{ actor: 'Kael', text: `Uso ${weapon}` }], [hero])!;
    expect(effectsOfRuling(r)).toEqual([]);
  }
});
