import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AIOrchestrator } from '../server/src/ai/orchestrator.js';
import type { AIGenerateParams, AIGenerateResult } from '../server/src/ai/types.js';
import { GameDatabase } from '../server/src/db/database.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import { retrieveCampaignMemory } from '../server/src/memory/memoryEngine.js';
import { WorldManager } from '../server/src/world/worldManager.js';

const SECRET = 'O prefeito Aldric entregou os moradores ao culto da Lua Pálida.';
type Stage = 'judge_actions' | 'report_narrated_changes' | 'update_backstage' | 'direcao' | 'direct_scene' | 'narracao' | 'sugestoes';
type Reply = { ms?: number; args?: Record<string, unknown>; text?: string; tools?: Array<[string, Record<string, unknown>]> };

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
  db.updateAIConfig({ voiceProvider: 'off', imageProvider: 'off', defaultProvider: providerName as never });
  world.updateNarrativePlan(id, { worldBible: SECRET, approachingDanger: { title: 'Enchente', description: 'O rio sobe', progress: 1, maxProgress: 6, preventionClues: [], triggered: false } });
  const player = db.joinPlayer(id, 'Jo');
  db.saveCharacter(createCharacterFromInput({ campaignId: id, playerId: player.id, name: 'Kael', archetypeId: 'vanguard', race: 'Humano' }));
  const asked: Array<{ stage: Stage; req: AIGenerateParams }> = [];
  ai.registerCustomProvider(providerName, {
    name: 'lenta',
    async generate(req: AIGenerateParams): Promise<AIGenerateResult> {
      const all = req.messages[0].content;
      const stage = (req.toolChoice ?? (/array JSON de 3 strings/.test(all) ? 'sugestoes' : all.startsWith('Você é o NARRADOR') ? 'narracao' : 'direcao')) as Stage;
      asked.push({ stage, req });
      const r = reply(stage, asked.filter((a) => a.stage === stage).length);
      if (r.ms) await new Promise((ok) => setTimeout(ok, r.ms));
      const base = { text: '', inputTokens: 1, outputTokens: 1 };
      if (stage === 'narracao') return { ...base, toolCalls: [], text: r.text ?? 'Kael empurra a porta e ela cede com um gemido. Lá dentro, algo se arrasta no escuro.' };
      if (stage === 'sugestoes') return { ...base, toolCalls: [], text: '["Recuar", "Gritar", "Acender a tocha"]' };
      if (stage === 'direcao') return { ...base, text: 'nada', toolCalls: (r.tools ?? []).map(([name, a], i) => ({ id: `d${i}`, name, arguments: a })) };
      const args = { ...(stage === 'direct_scene' ? { beats: ['Kael empurra a porta.'], hook: 'Algo se mexe.' } : { changes: [], actors: [], rolls: [] }), ...r.args };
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
    const slow: Partial<Record<Stage, number>> = { judge_actions: 300, direcao: 300, direct_scene: 300, narracao: 100, report_narrated_changes: 100, update_backstage: 900 };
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
    expect(at('roteiro') - at('arbitro')).toBeLessThan(100);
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
        ? { args: { scene: { currentScene: 'Cripta' }, plan: { hiddenThreats: ['Um vulto'] }, npcs: [{ name: 'Borin', role: 'coveiro', publicSummary: 'Homem curvado.' }], search: ['tumba', 'cemitério'] } }
        : {}
    );
    const { narrationEvent } = await t.act();
    await t.ai.backstageDone(t.id);
    expect(t.camp().currentScene).toBe('Cripta');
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
    const t = table((s, nth) => (s === 'report_narrated_changes' && nth === 1 ? { ms: 7000 } : {}), 'nvidia');
    const started = Date.now();
    await t.act();
    expect(Date.now() - started).toBeLessThan(4500);
    expect(t.asked.filter((a) => a.stage === 'report_narrated_changes')).toHaveLength(2);
    await t.ai.backstageDone(t.id);
  }, 10000);
});

describe('Regras e roteiro ao mesmo tempo', () => {
  const beats = { beats: ['Kael puxa a corda.'], afterRoll: ['A grade se abre.'], hook: 'E agora?' };
  const script = async (tools: Array<[string, Record<string, unknown>]>) => {
    const t = table((s) => (s === 'direct_scene' ? { args: beats } : s === 'direcao' ? { tools } : {}));
    await t.act('Puxo a corda');
    await t.ai.backstageDone(t.id);
    return t.asked.find((a) => a.stage === 'narracao')!.req.messages.at(-1)!.content;
  };

  it('o que depende de um dado só é contado quando não há dado pendente', async () => {
    expect(await script([])).toContain('A grade se abre');
    const waiting = await script([['request_roll', { targetCharacterName: 'Kael', reason: 'Puxar a grade', attribute: 'FOR', dc: 13 }]]);
    expect(waiting).toContain('Kael puxa a corda');
    expect(waiting).not.toContain('A grade se abre');
  });

  it('a ficha mexida pelas regras chega ao narrador como resultado oficial', async () => {
    expect(await script([['apply_consequences', { cause: 'corda áspera', effects: [{ who: 'Kael', what: 'hp', change: 'lose', amount: 2 }] }]])).toMatch(/RESULTADO OFICIAL[\s\S]*-2/);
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
    expect(hp()).toBe(full - 3);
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
    expect(db.listCharacters(t.id)[0].hpCurrent).toBe(db.listCharacters(t.id)[0].hpMax - 3);
    expect(JSON.stringify(db.listStoryEvents(t.id, 50).filter((e) => e.visibility === 'public'))).not.toMatch(/HP -3|Kael/);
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
