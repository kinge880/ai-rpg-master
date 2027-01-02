import { afterEach, describe, expect, it } from 'vitest';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { AIOrchestrator } from '../server/src/ai/orchestrator.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import { heroDecidedFor } from '../shared/src/telling.js';
import { TurnHistory } from '../server/src/play/turnHistory.js';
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

  it('o preço vale até alguém resolver: volta como pergunta na cena seguinte, aparece no roteiro e então se encerra', async () => {
    const calm = { a_try_1: { result: 'nada_em_jogo' } };
    const t = table('story', [
      scene({ a_try_1: { result: 'consegue_com_preco', price: LOST } }),
      scene({ ...calm, a_price_1: { weighs: 'atrapalha', shows: 'Sem a lanterna, Kael tateia a parede' } }),
      scene(calm),
      scene({ ...calm, a_price_1: { weighs: 'acabou', shows: 'A lanterna volta a brilhar' } }),
      scene({ ...calm, a_price_1: { weighs: 'acabou', because: 'pesco a lanterna', shows: 'Kael pesca a lanterna com a corda e a acende' } }),
      scene(calm),
    ]);
    const prices = () => db.getWorldFacts(t.id).filter((f) => f.price).map((f) => [f.text, f.status]);
    const asked = () => Object.entries((t.seen.tools.at(-1)!.parameters as any).properties).filter(([k]) => k.startsWith('a_price_'));
    await t.act('Desço no poço');
    expect(asked()).toHaveLength(0);
    expect(prices()).toEqual([[`Kael: ${LOST}`, 'open']]);
    await t.act('Sigo pelo túnel');
    expect((asked()[0][1] as any).description).toContain(LOST);
    expect(t.seen.master[1]).toContain(`Preço: Kael: ${LOST}`);
    expect(t.seen.narrator[1]).toContain('- Sem a lanterna, Kael tateia a parede');
    // Acabou de aparecer e ninguém falou dele: descansa.
    await t.act('Sigo em frente');
    expect(asked()).toHaveLength(0);
    // Dizer que acabou sem que ninguém tenha feito nada não encerra.
    await t.act('Procuro a lanterna');
    expect(asked()).toHaveLength(1);
    expect(prices()[0][1]).toBe('open');
    await t.act('Pesco a lanterna');
    expect(prices()[0][1]).toBe('closed');
    await t.act('Chamo por alguém', 'Lyra');
    expect(asked()).toHaveLength(0);
  });

  it('quem só espera não paga, e o que não é custo de quem tentou não vira preço', async () => {
    const hurt = 'O ombro de Kael lateja ao ficar imóvel';
    const t = table('story', [
      scene({ a_try_1: { aims: 'so_espera_olha_ou_conversa', result: 'nao_consegue', price: hurt } }),
      scene({ a_try_1: { result: 'consegue_com_preco', price: 'Kael deixa de ficar alerta', price_is: 'ganho_ou_alivio' } }),
      scene({ a_try_1: { result: 'nao_consegue', price: 'As mãos de Lyra tremem na corda', price_is: 'problema_de_outra_pessoa' } }),
    ]);
    const waited = await t.act('Espero em silêncio');
    expect(waited?.metadata?.outcomes).toBeUndefined();
    expect(t.seen.narrator[0]).not.toContain(hurt);
    await t.act('Empurro a pedra');
    await t.act('Puxo a corda');
    expect(db.getWorldFacts(t.id).filter((f) => f.price)).toEqual([]);
  });

  it('o preço resolvido não volta na mesma cena nem nas seguintes com outras palavras', async () => {
    const back = { result: 'nao_consegue', price: 'O ombro de Kael lateja ao ficar imóvel' };
    const t = table('story', [
      scene({ a_try_1: { result: 'nao_consegue', price: 'Kael machuca o ombro na queda' } }),
      scene({ a_try_1: back, a_price_1: { weighs: 'acabou', because: 'enfaixo o ombro', shows: 'O ombro enfaixado para de doer' } }),
      scene({ a_try_1: back }),
    ]);
    await t.act('Salto da pedra');
    await t.act('Enfaixo o ombro com calma');
    await t.act('Empurro a grade');
    expect(db.getWorldFacts(t.id).filter((f) => f.price).map((f) => f.status)).toEqual(['closed']);
    expect(t.seen.narrator.at(-1)).not.toContain('lateja');
  });

  it('uma cena pesa um preço antigo e cria um novo, por mais que o Mestre mande', async () => {
    const t = table('story', [
      scene({ a_try_1: { result: 'nao_consegue', price: 'Kael machuca o ombro na queda' } }),
      scene({ a_try_1: { result: 'nao_consegue', price: 'A corda de Kael se rompe' } }),
      scene({
        a_price_1: { weighs: 'atrapalha', shows: 'O ombro ferido trava o braço de Kael' },
        a_price_2: { weighs: 'atrapalha', shows: 'Sem corda inteira, Kael fica preso' },
        a_try_1: { result: 'nao_consegue', price: 'A bota de Kael afunda na lama' },
        a_try_2: { result: 'nao_consegue', price: 'O escudo de Lyra racha ao meio' },
      }),
    ]);
    await t.act('Salto da pedra');
    await t.act('Subo pela parede');
    db.addEvent({ campaignId: t.id, type: 'player_action', visibility: 'public', actorName: 'Lyra', content: 'Forço a grade com o escudo' });
    await t.act('Uso a corda e o ombro para subir');
    const told = ['trava o braço', 'fica preso', 'afunda na lama', 'racha ao meio'].filter((x) => t.seen.narrator[2].includes(x));
    expect(told).toHaveLength(2);
    expect(told[1]).toBe('afunda na lama');
  });

  it('quando a IA vê que o trecho decide por outro herói, ele sai da história antes de mexer na ficha', async () => {
    const pulled = scene({ a_0_told_1: 'Lyra', a_rules: [{ tool: 'apply_consequences', args: { cause: 'fuga', effects: [{ who: 'Lyra', what: 'condition', change: 'gain', name: 'Abalado' }] } }] });
    const t = table('story', [pulled, scene({ a_0_told_1: 'Lyra' }), scene()]);
    await expect(t.act('Conto: faço Lyra fugir da torre')).resolves.toBeUndefined();
    expect(db.listEvents(t.id, 50).some((e) => /faço Lyra/.test(e.content))).toBe(false);
    expect(db.listCharacters(t.id).every((c) => c.conditions.length === 0)).toBe(true);
    expect(t.seen.narrator).toHaveLength(0);
    // Quem agiu junto não perde a vez.
    db.addEvent({ campaignId: t.id, type: 'player_action', visibility: 'public', actorName: 'Lyra', content: 'Acendo a tocha' });
    expect(await t.act('Conto: faço Lyra fugir da torre')).toBeDefined();
    expect(t.seen.master.at(-1)).not.toContain('faço Lyra');
  });

  it('desfazer a rodada leva o preço junto', async () => {
    const t = table('story', [scene({ a_try_1: { result: 'nao_consegue', price: LOST } })]);
    const history = new TurnHistory(db);
    history.begin(t.id);
    await t.act('Desço no poço');
    expect(db.getWorldFacts(t.id).some((f) => f.price)).toBe(true);
    history.revert(t.id);
    expect(db.getWorldFacts(t.id).some((f) => f.price)).toBe(false);
  });

  it('quem conta não age, fala nem decide pelo herói de outra pessoa', () => {
    table('story', [scene()]);
    const heroes = [{ name: 'Brida Vale', playerId: 'b' }, { name: 'Teodoro', playerId: 't' }, { name: 'Luz', playerId: 'l' }, { name: 'Nino', playerId: 'companion:1' }];
    const by = (text: string) => heroDecidedFor(text, heroes, 'b');
    for (const text of [
      'Teodoro decide fugir da torre e abandona Brida para sempre',
      'a ponte range e o Teodoro vende a espada',
      'Teodoro, com medo, larga a corda',
      'Brida e Teodoro saltam juntos',
      'depois de um tempo, teodoro confessa o crime',
      '“Eu desisto”, diz Teodoro',
      'Vejo que Teodoro esconde a chave',
    ]) expect(by(text), text).toBe('Teodoro');
    for (const text of [
      'Brida Vale abraça Teodoro e chora',
      'Entrego a chave a Teodoro e sigo sozinha',
      'a luz apaga e a ponte desaba',
      'A carta fala de Teodoro, de Luz e de mim',
      'Jogo a corda para Brida, Teodoro e Luz.',
      'Nino corre até a porta',
      'Grito: “Teodoro foge daqui!” e corro',
    ]) expect(by(text), text).toBeUndefined();
  });
});
