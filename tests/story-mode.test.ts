import { afterEach, describe, expect, it } from 'vitest';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { AIOrchestrator } from '../server/src/ai/orchestrator.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import type { AIGenerateParams, AIToolDefinition } from '../server/src/ai/types.js';

let db: GameDatabase;
afterEach(() => db?.close());

const LOST = 'A lanterna apaga e rola para dentro do poço';
const scene = (extra: Record<string, unknown> = {}) => ({
  a_place: 'Poço', a_moves: [], a_rules: [], deal: 'sem_oferta',
  beats: [{ cause: 'Kael', text: 'Kael desce pela corda até a borda de pedra.' }],
  hook: 'Algo respira no escuro.',
  ...extra,
});
const SCENE = 'Kael desce pela corda até a borda de pedra. A lanterna apaga e rola para dentro do poço. Algo respira no escuro, perto demais dos seus pés.';

/** `master` responde o roteiro de cada cena; guarda o que foi pedido a cada IA. */
function table(playMode: 'story' | 'rpg', master: Array<Record<string, unknown>>) {
  db = new GameDatabase(':memory:');
  const world = new WorldManager(db);
  const ai = new AIOrchestrator(db, world);
  const id = db.createCampaign({ title: 'Poço' }).id;
  world.advancePhase(id, 'active');
  world.updateNarrativePlan(id, { worldBible: 'O prefeito Aldric entregou os moradores ao culto da Lua Pálida.' });
  db.updateCampaignMeta(id, { playMode, currentScene: 'Poço' });
  const ids = ['Kael', 'Lyra'].map((name) => {
    const p = db.joinPlayer(id, `J-${name}`);
    db.saveCharacter(createCharacterFromInput({ campaignId: id, playerId: p.id, name, archetypeId: 'vanguard', race: 'Humano' }));
    return p.id;
  });
  const seen = { master: [] as string[], tools: [] as AIToolDefinition[], narrator: [] as string[], judged: [] as string[] };
  ai.registerCustomProvider('mock', {
    name: 'mesa',
    async generate(req: AIGenerateParams) {
      const base = { text: '', toolCalls: [], inputTokens: 1, outputTokens: 1 };
      const all = req.messages.map((m) => m.content).join('\n');
      if (req.toolChoice === 'judge_actions') return seen.judged.push(all), base;
      if (req.toolChoice && req.toolChoice !== 'direct_scene') return { ...base, toolCalls: [{ id: 'l', name: req.toolChoice, arguments: { changes: [] } }] };
      if (/array JSON de 3 strings|RESUMIDOR/.test(all)) return { ...base, text: '[]' };
      if (all.startsWith('Você é o NARRADOR')) return seen.narrator.push(all), { ...base, text: SCENE };
      seen.master.push(all);
      seen.tools.push(req.tools!.find((t) => t.name === 'direct_scene')!);
      const args = master.length > 1 ? master.shift()! : master[0];
      return { ...base, toolCalls: [{ id: 't', name: 'direct_scene', arguments: args }] };
    },
  });
  const act = async (content: string, who = 'Kael') => {
    db.addEvent({ campaignId: id, type: 'player_action', visibility: 'public', actorName: who, content });
    const { narrationEvent } = await ai.runGMTurn(id);
    await ai.backstageDone(id);
    return narrationEvent;
  };
  const options = () => {
    const field = (seen.tools.at(-1)!.parameters as any).properties.a_try_1;
    return field?.properties.result.enum as string[] | undefined;
  };
  return { id, ids, world, seen, act, options };
}

describe('Modo história', () => {
  it('o preço da tentativa entra no roteiro, fica na cena e chega à tela de todos', async () => {
    const t = table('story', [scene({ a_try_1: { result: 'consegue_com_preco', price: LOST } })]);
    const ev = await t.act('Desço no poço');
    expect(t.seen.narrator[0]).toContain(`- ${LOST}`);
    expect(ev?.metadata?.outcomes).toEqual([{ who: 'Kael', result: 'consegue_com_preco', price: LOST }]);
    const shown = t.world.getPublicStateForPlayer(t.id, t.ids[1])!.events.find((e) => e.id === ev!.id);
    expect(shown?.metadata?.outcomes).toEqual(ev?.metadata?.outcomes);
  });

  it('a direção não fala em dado, e o RPG não ganha o resultado escolhido', async () => {
    const story = table('story', [scene()]);
    await story.act('Desço no poço');
    expect(story.seen.master[0]).toContain('Não há dados');
    expect(story.seen.master[0]).not.toContain('Atacar alguém sempre pede dado');
    db.close();
    const rpg = table('rpg', [scene({ a_try_1: { result: 'consegue', price: '' } })]);
    const ev = await rpg.act('Conto: o poço seca');
    expect(rpg.options()).toBeUndefined();
    expect(ev?.metadata?.outcomes).toBeUndefined();
    expect(rpg.seen.master[0]).toContain('Atacar alguém sempre pede dado');
    expect(rpg.seen.master[0]).not.toContain('CONTADO PELO JOGADOR');
  });

  it('a mesma sorte não se repete sem fim, conversa sem risco não conta e desfazer volta atrás', async () => {
    const won = scene({ a_try_1: { result: 'consegue' } });
    const t = table('story', [won, scene({ a_try_1: { result: 'nada_em_jogo' } }), won, won]);
    await t.act('Desço no poço');
    await t.act('Olho em volta');
    const second = await t.act('Empurro a pedra');
    expect(t.options()).toContain('consegue');
    await t.act('Abro a grade');
    expect(t.options()).toEqual(['consegue_com_preco', 'nao_consegue', 'nada_em_jogo']);
    // Lyra não herda a sorte de Kael.
    await t.act('Escuto a água', 'Lyra');
    expect(t.options()).toContain('consegue');
    expect(second?.metadata?.outcomes).toEqual([{ who: 'Kael', result: 'consegue' }]);
  });

  it('trecho contado pelo jogador vale como fato: não é julgado nem vira tentativa', async () => {
    const t = table('story', [scene()]);
    await t.act('Conto: a corda do poço arrebenta');
    expect(t.seen.master[0]).toContain('- Kael: a corda do poço arrebenta');
    expect(t.options()).toBeUndefined();
    expect(t.seen.judged).toHaveLength(0);
  });

  it('preço que a conferência tira do roteiro não aparece na tela', async () => {
    const t = table('story', [scene({ a_try_1: { result: 'nao_consegue', price: 'Aldric entregou os moradores ao culto da Lua Pálida' } })]);
    const ev = await t.act('Desço no poço');
    expect(t.seen.narrator[0]).not.toContain('Lua Pálida');
    expect(ev?.metadata?.outcomes).toEqual([{ who: 'Kael', result: 'nao_consegue' }]);
  });
});
