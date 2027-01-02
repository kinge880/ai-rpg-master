import { afterEach, describe, expect, it } from 'vitest';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { AIOrchestrator } from '../server/src/ai/orchestrator.js';
import { trimNarration } from '../server/src/ai/responseEvaluator.js';
import { BRIEF_TOOL } from '../server/src/ai/sceneBrief.js';
import { retrieveCampaignMemory } from '../server/src/memory/memoryEngine.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import type { AIGenerateParams } from '../server/src/ai/types.js';

type Tool = [string, Record<string, unknown>];
const SECRET = 'O prefeito Aldric entregou os moradores ao culto da Lua Pálida.';
let db: GameDatabase;
afterEach(() => {
  try { db?.close(); } catch { /* teste sem banco próprio */ }
});

/** `master` devolve ferramentas ou texto; `narrator` escreve; `audit` é a conferência. Tudo em ordem, repetindo o último. */
function table(script: { master: Array<{ text?: string; tools?: Tool[] }>; narrator: string[]; audit?: Record<string, unknown>[] }, names = ['Kael', 'Lyra']) {
  db = new GameDatabase(':memory:');
  const world = new WorldManager(db);
  const ai = new AIOrchestrator(db, world);
  const id = db.createCampaign({ title: 'Poço' }).id;
  world.advancePhase(id, 'active');
  world.updateNarrativePlan(id, { worldBible: SECRET, hiddenThreats: ['Um vigia do culto espera no telhado da capela'] });
  world.upsertNPC({ campaignId: id, name: 'Aldric', role: 'prefeito', publicSummary: 'Homem pálido que aperta um rosário.', hiddenAgenda: 'Quer salvar a filha doente a qualquer custo', wants: ['Que o grupo vá embora'] });
  const ids: Record<string, string> = {};
  for (const name of names) {
    const p = db.joinPlayer(id, `J-${name}`);
    ids[name] = p.id;
    db.saveCharacter(createCharacterFromInput({ campaignId: id, playerId: p.id, name, archetypeId: 'vanguard', race: 'Humano', backstory: `Passado de ${name}: matou o próprio capitão.` }));
  }
  const seen = { master: [] as string[], narrator: [] as string[], ledger: [] as string[], script: [] as string[], backstage: [] as string[] };
  let read: object = {};
  const next = <T>(list: T[]) => (list.length > 1 ? list.shift()! : list[0]);
  ai.registerCustomProvider('mock', {
    name: 'dupla',
    async generate(req: AIGenerateParams) {
      const base = { text: '', toolCalls: [], inputTokens: 1, outputTokens: 1 };
      const all = req.messages.map((m) => m.content).join('\n');
      if (req.toolChoice === 'read_memories' || req.toolChoice === 'judge_actions') return base;
      // Só é pedido quando o Mestre esqueceu o roteiro.
      if (req.toolChoice === BRIEF_TOOL.name && req.tools!.length === 1) {
        seen.script.push(all);
        const own = script.master[0];
        return { ...base, text: own.text ?? '', toolCalls: (own.tools ?? []).filter(([name]) => name === BRIEF_TOOL.name).map(([name, args]) => ({ id: 'r', name, arguments: args })) };
      }
      if (req.toolChoice === 'update_backstage') {
        seen.backstage.push(all);
        return { ...base, toolCalls: [{ id: 'b', name: req.toolChoice, arguments: { ...read, ...script.backstage } }] };
      }
      if (req.toolChoice && req.toolChoice !== BRIEF_TOOL.name) {
        seen.ledger.push(all);
        read = script.audit ? next(script.audit) : {};
        return { ...base, toolCalls: [{ id: 'l', name: req.toolChoice, arguments: { changes: [], ...read } }] };
      }
      if (/array JSON de 3 strings|RESUMIDOR/.test(all)) return { ...base, text: '[]' };
      if (all.startsWith('Você é o NARRADOR')) {
        seen.narrator.push(all);
        return { ...base, text: next(script.narrator) };
      }
      seen.master.push(all);
      const r = next(script.master);
      return { ...base, text: r.text ?? '', toolCalls: (r.tools ?? []).map(([name, args], i) => ({ id: `t${i}`, name, arguments: args })) };
    },
  });
  const act = async (who: string, content: string) => {
    db.addEvent({ campaignId: id, type: 'player_action', visibility: 'public', actorName: who, content });
    const { narrationEvent } = await ai.runGMTurn(id);
    await ai.backstageDone(id);
    return narrationEvent && db.listStoryEvents(id, 50).find((e) => e.id === narrationEvent.id);
  };
  return { id, world, ai, act, seen, ids, trace: () => db.listTurnTraces(id)[0], plan: () => db.getCampaignSecrets(id).narrativePlan };
}
const brief = (extra = {}): Tool => [BRIEF_TOOL.name, { beats: ['Kael empurra a porta e ela cede.'], hook: 'Algo se mexe no escuro.', ...extra }];
const SCENE = 'Kael empurra a porta e ela cede com um gemido. Lá dentro, algo se arrasta no escuro e para de repente.';

describe('Quem escreve a cena não conhece os segredos', () => {
  it('o narrador recebe o roteiro, e nenhum pedido a ele traz segredo, agenda, desejo de NPC ou passado de personagem', async () => {
    const t = table({ master: [{ tools: [brief({ npcs: [{ name: 'Aldric', reaction: 'aperta o rosário', says: 'que todos viajaram' }] })] }], narrator: [SCENE] });
    expect((await t.act('Kael', 'Empurro a porta'))?.content).toBe(SCENE);
    expect(t.seen.master).toHaveLength(1);
    expect(t.seen.master[0]).toContain(SECRET);
    expect(t.seen.narrator).toHaveLength(1);
    for (const hidden of ['Lua Pálida', 'vigia do culto', 'salvar a filha', 'vá embora', 'matou o próprio capitão']) expect(t.seen.narrator[0]).not.toContain(hidden);
    expect(t.seen.narrator[0]).toContain('que todos viajaram');
    expect(t.trace()).toMatchObject({ isolated: true, outcome: 'published', audience: 'public' });
    expect(t.trace().contextVersion).toMatch(/^[0-9a-f]{10}$/);
  });

  it('a frase do roteiro que conta o segredo é cortada antes de chegar ao narrador', async () => {
    const t = table({ master: [{ tools: [brief({ beats: ['Kael empurra a porta e ela cede.', 'Ali está a prova: Aldric entregou os moradores ao culto da Lua Pálida.'] })] }], narrator: [SCENE] });
    await t.act('Kael', 'Empurro a porta');
    expect(t.seen.narrator[0]).not.toContain('Lua Pálida');
    expect(JSON.stringify(t.trace().steps)).toContain('Roteiro contava um segredo');
  });

  it('o que o Mestre decide revelar passa, é narrado e vira pista conhecida', async () => {
    const told = 'Kael lê a carta em voz baixa. Foi Aldric quem entregou os moradores ao culto da Lua Pálida, e a assinatura dele está ali.';
    const t = table({ master: [{ tools: [brief({ beats: ['Kael acha a carta.'], reveals: [SECRET] })] }], narrator: [told] });
    expect((await t.act('Kael', 'Leio a carta'))?.content).toBe(told);
    expect(t.plan().discoveredClues).toContain(SECRET);
    expect(t.trace().reveals).toEqual([SECRET]);
  });

  it('segredo que ninguém fez por descobrir não é liberado', async () => {
    const t = table({ master: [{ tools: [brief({ beats: [{ cause: 'mundo', text: SECRET }], npcs: [{ name: 'Marta', cause: 'mundo', reaction: 'sorri' }], reveals: [{ earnedBy: 'ninguém', how: 'nada', secret: SECRET }] })] }], narrator: [SCENE] });
    await t.act('Kael', 'Empurro a porta');
    expect(t.seen.narrator[0]).not.toContain('Lua Pálida');
    expect(t.plan().discoveredClues).not.toContain(SECRET);
  });

  it('o Mestre que responde com a cena pronta também passa pelo narrador', async () => {
    const t = table({ master: [{ text: 'Kael empurra a porta. Aldric entregou os moradores ao culto da Lua Pálida, pensa o narrador.' }], narrator: [SCENE] });
    expect((await t.act('Kael', 'Empurro a porta'))?.content).toBe(SCENE);
    expect(t.seen.narrator[0]).not.toContain('Lua Pálida');
  });

  it('ferramentas escritas como texto: aproveita o roteiro e joga fora o plano secreto', async () => {
    const plan = JSON.stringify({ worldBible: 'Um nome inédito: Zorvath' });
    const t = table({ master: [{ text: `update_narrative_plan ${plan}\ndirect_scene ${JSON.stringify(brief()[1])}` }, { text: `\`\`\`json\n${plan}\n\`\`\`` }], narrator: [SCENE] });
    await t.act('Kael', 'Empurro a porta');
    expect(t.seen.narrator[0]).toContain('- Kael empurra a porta e ela cede.');
    await t.act('Kael', 'Espio o corredor');
    expect(t.seen.narrator[1]).toContain('Kael tenta: Espio o corredor');
    expect(t.seen.narrator.join()).not.toContain('Zorvath');
  });

  it('texto que aparece na tela sem passar pelo narrador não conta segredo', async () => {
    const t = table({ master: [{ tools: [['update_scene', { suggestedActions: ['Atacar o vigia do culto no telhado da capela'] }], brief()] }], narrator: [SCENE] });
    await t.act('Kael', 'Empurro a porta');
    expect(db.getCampaignById(t.id)!.suggestedActions.join()).not.toContain('vigia');
    expect(t.trace().tools[0]).toMatchObject({ name: 'update_scene', committed: false });
  });

  it('se o narrador não responde, o roteiro limpo conta a cena', async () => {
    const t = table({ master: [{ tools: [brief()] }], narrator: [''] });
    expect((await t.act('Kael', 'Empurro a porta'))?.content).toContain('Kael empurra a porta e ela cede.');
  });
});

describe('Política de publicação', () => {
  it('a frase cortada não deixa um "Ele" solto na seguinte', () => {
    expect(trimNarration('Kael vai até o poço. Ele se abaixa devagar. A névoa fecha sobre a borda de pedra e um balde vazio range na corda enquanto Marta fecha a janela da taverna.', ['Kael vai até o poço.'])).toBe('A névoa fecha sobre a borda de pedra e um balde vazio range na corda enquanto Marta fecha a janela da taverna.');
  });

  it('quando o narrador decide pelo jogador, sai só a frase errada, sem gastar outra ida à IA', async () => {
    const t = table({ master: [{ tools: [brief()] }], narrator: [`${SCENE} Kael decide fugir.`] });
    expect((await t.act('Kael', 'Empurro a porta'))?.content).toBe(SCENE);
    expect(t.trace().outcome).toBe('trimmed');
    expect(t.seen.narrator).toHaveLength(1);
  });

  it('sem cena que preste depois do corte, vale o resultado oficial', async () => {
    const t = table({ master: [{ tools: [brief()] }], narrator: ['Kael decide fugir.'] });
    const text = (await t.act('Kael', 'Empurro a porta'))!.content;
    expect(text).not.toContain('decide fugir');
    expect(t.trace().outcome).toBe('replaced');
    expect(t.ai.getLastConsistencyReport(t.id)).toMatchObject({ blockedAndReplaced: true, criticalFailure: true });
  });

  it('o segundo leitor aponta o que o servidor não conhece, e a insistência é cortada', async () => {
    const extra = 'Lyra, comovida, perdoa o velho de coração.';
    const t = table({
      master: [{ tools: [brief()] }], narrator: [`${SCENE} ${extra}`],
      audit: [{ agency: [{ character: 'Lyra', evidence: extra }] }],
    });
    expect((await t.act('Kael', 'Empurro a porta'))?.content).toBe(SCENE);
    expect(t.trace().outcome).toBe('trimmed');
  });

  it('o segundo leitor não derruba o resultado do que o jogador declarou nem o que ele inventa', async () => {
    const t = table({
      master: [{ tools: [brief()] }], narrator: [SCENE],
      audit: [{ agency: [{ character: 'Kael', evidence: 'Kael empurra a porta e ela cede' }, { character: 'Kael', evidence: 'Kael chora de alegria' }] }],
    });
    await t.act('Kael', 'Empurro a porta');
    expect(t.trace().outcome).toBe('published');
  });

  it('quem foi ignorado é cobrado do Mestre na rodada seguinte, uma vez só', async () => {
    const t = table({ master: [{ tools: [brief()] }], narrator: [SCENE] });
    db.addEvent({ campaignId: t.id, type: 'player_action', visibility: 'public', actorName: 'Lyra', content: 'Tranco a janela' });
    const first = await t.act('Kael', 'Empurro a porta');
    expect(first?.metadata?.unanswered).toEqual(['Lyra: Tranco a janela']);
    await t.act('Kael', 'Empurro de novo');
    expect(t.seen.master.at(-1)).toContain('[FICOU SEM RESPOSTA NA CENA ANTERIOR');
    await t.act('Kael', 'Entro');
    expect(t.seen.master.at(-1)).not.toContain('[FICOU SEM RESPOSTA NA CENA ANTERIOR');
  });

  it('o texto neutro não mostra recado de bastidor das ferramentas', async () => {
    const t = table({ master: [{ tools: [['update_narrative_plan', { hiddenThreats: ['Cobra no poço fundo'] }], brief()] }], narrator: ['Kael decide fugir.'] });
    expect((await t.act('Kael', 'Empurro a porta'))!.content).not.toMatch(/plano|secret|atualizad/i);
  });
});

describe('Memória filtrada antes do limite', () => {
  it('registros privados de outro jogador não tomam o lugar do que é público', () => {
    const t = table({ master: [{}], narrator: [''] });
    const save = (content: string, visibility: 'public' | 'private', knownBy: string[], importance: number) =>
      db.addCampaignMemory({ campaignId: t.id, memoryType: 'relational', subject: 'Aldric', predicate: 'nota', object: 'rosário', aliases: '', content, status: 'confirmed', sourceEventIds: [], visibility, knownBy, importance, confidence: 1,
        ...(visibility === 'private' ? { recipientPrincipalType: 'player' as const, recipientPrincipalId: t.ids[knownBy[0] === 'Ana' ? 'Kael' : 'Lyra'] } : {}) });
    save('Aldric foi criado no mosteiro.', 'public', [], 1);
    for (let i = 0; i < 40; i++) save(`Nota íntima ${i} de Mariana.`, 'private', ['Mariana'], 9);
    save('Só Ana sabe da cicatriz.', 'private', ['Ana'], 1);
    const got = (who: string) => retrieveCampaignMemory(db, t.id, 'Falo do prefeito Aldric', new Set(), 8, { mode: 'private', targetPlayerId: t.ids.Kael, targetCharacterName: who }).memories.map((m) => m.content);
    expect(got('Ana')).toEqual(expect.arrayContaining(['Aldric foi criado no mosteiro.', 'Só Ana sabe da cicatriz.']));
    expect(got('Ana').join()).not.toContain('Nota íntima');
  });

  it('as palavras que a conferência anota acham a cena pedida de outro jeito', async () => {
    const t = table({ master: [{ tools: [brief()] }], narrator: ['O faroleiro apaga a luz e o navio do conde bate nas pedras diante de Kael.'], audit: [{ search: ['naufrágio', 'nobre', 'desastre', 'navio'] }] });
    const scene = await t.act('Kael', 'Olho o mar');
    expect(scene?.metadata?.searchTerms).toBe('naufragio nobre desastre');
    const find = (q: string) => retrieveCampaignMemory(db, t.id, q, new Set(), 8, { mode: 'public' }).historicalEvents.map((e) => e.id);
    expect(find('Quem causou o naufrágio?')).toContain(scene!.id);
  });
});
