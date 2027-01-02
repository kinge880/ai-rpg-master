import { afterEach, describe, expect, it } from 'vitest';
import type { PlayMode, StoryPath } from '@rpg/shared';
import { GameDatabase } from '../server/src/db/database.js';
import { WorldManager } from '../server/src/world/worldManager.js';
import { AIOrchestrator } from '../server/src/ai/orchestrator.js';
import { compileGMContext } from '../server/src/memory/contextCompiler.js';
import { createCharacterFromInput } from '../server/src/engine/rules.js';
import { TurnHistory } from '../server/src/play/turnHistory.js';
import { addWorldFact } from '../server/src/world/worldFacts.js';
import { journey } from '../server/src/world/whereabouts.js';
import { pathLines } from '../server/src/world/storyPath.js';
import type { AIGenerateParams, AIGenerateResult } from '../server/src/ai/types.js';

type Row = Record<string, unknown>;
let db: GameDatabase;
afterEach(() => db.close());

const chapter = (title = 'A rota perdida', milestones?: unknown): Row => ({
  title,
  goal: 'Descobrir por que os barcos somem.',
  milestones: milestones ?? [
    { change: 'O grupo sabe quem apaga a lanterna do cais', steps: [{ kind: 'item', target: 'Chave de cobre', text: 'Conseguir a chave de cobre' }, { kind: 'cena', target: '', text: 'Convencer a barqueira a falar' }] },
    { change: 'O contrabandista perde o controle do porto', steps: [{ kind: 'cena', target: '', text: 'Expor o contrabandista diante do porto' }] },
  ],
});

/** Uma mesa em que o teste escreve a cena e a resposta dos bastidores. */
function table(playMode: PlayMode) {
  db = new GameDatabase(':memory:');
  const world = new WorldManager(db);
  const ai = new AIOrchestrator(db, world);
  const id = db.createCampaign({ title: 'Porto' }).id;
  db.updateCampaignMeta(id, { playMode });
  world.advancePhase(id, 'active');
  db.updateAIConfig({ voiceProvider: 'off', imageProvider: 'off', defaultProvider: 'teste' as never });
  const p = db.joinPlayer(id, 'J');
  db.saveCharacter(createCharacterFromInput({ campaignId: id, playerId: p.id, name: 'Brida', archetypeId: 'vanguard', race: 'Humano' }));
  const say = { story: 'O mar bate nas pedras.', back: {} as Row, recap: '', fails: false, deaf: false, brief: {} as Row };
  const summaries: string[] = [];
  const scripts: string[] = [];
  const asked: string[] = [];
  const schemas: Row[] = [];
  ai.registerCustomProvider('teste', {
    name: 'teste',
    async generate(req: AIGenerateParams): Promise<AIGenerateResult> {
      const base = { text: '', toolCalls: [], inputTokens: 1, outputTokens: 1 };
      const call = (args: Row) => ({ ...base, toolCalls: [{ id: 't', name: req.toolChoice!, arguments: args }] });
      if (req.toolChoice === 'update_backstage' && say.deaf) throw new Error('NVIDIA NIM (429): limite');
      if (req.toolChoice === 'update_backstage') {
        asked.push(req.messages.map((m) => m.content).join('\n'));
        schemas.push((req.tools![0].parameters as { properties: Row }).properties);
        return call(say.back);
      }
      if (req.toolChoice === 'direct_scene') return call({ a_rules: [], beats: [{ cause: 'mundo', text: say.story }], hook: 'O vento muda.', ...say.brief });
      if (req.toolChoice) return call({});
      const system = req.messages[0].content;
      if (system.startsWith('Você é o RESUMIDOR')) {
        summaries.push(req.messages[1].content);
        if (say.fails) throw new Error('429');
        return { ...base, text: system.includes('Um capítulo terminou') ? say.recap : 'Resumo comum da cena no cais.' };
      }
      if (system.startsWith('Você é o NARRADOR')) scripts.push(req.messages.at(-1)!.content);
      return { ...base, text: say.story };
    },
  } as never);
  const play = async (story: string, back: Row = {}, content = 'Sigo em frente.') => {
    Object.assign(say, { story, back });
    db.addEvent({ campaignId: id, type: 'player_action', visibility: 'public', actorName: 'Brida', content });
    const res = await ai.runGMTurn(id);
    await ai.backstageDone(id);
    return res;
  };
  const path = (): StoryPath => db.getCampaignSecrets(id).narrativePlan.path!;
  const hero = () => world.findCharacter(id, 'Brida')!;
  const cards = () => db.listEvents(id, 100).filter((e) => e.metadata?.card === 'chapter_done');
  return { id, world, play, path, hero, cards, asked, schemas, say, summaries, scripts, ai };
}
const step = (number: number, evidence: string, status = 'ja_aconteceu') => ({ number, status, evidence });

describe('Caminho da história', () => {
  for (const mode of ['rpg', 'story'] as const)
    it(`o capítulo nasce, anda só com prova e fecha, no modo ${mode}`, async () => {
      const t = table(mode);
      await t.play('O mar bate nas pedras.', { c_chapter: chapter() });
      expect(t.path().chapter).toMatchObject({ number: 1, title: 'A rota perdida', milestones: [{ status: 'open' }, { status: 'open' }] });
      const plan = () => pathLines(db.getCampaignSecrets(t.id).narrativePlan, false).join('\n');
      expect(plan()).toContain('Falta: Conseguir a chave de cobre; Convencer a barqueira a falar');
      expect(compileGMContext(db, t.id).messages[0].content).toContain('Capítulo 1, "A rota perdida"');

      // Frase que a cena não tem, frase de outro assunto e número que não existe não marcam nada.
      await t.play('Gaivotas gritam sobre o telhado vermelho.', { b_steps: [step(2, 'A barqueira conta tudo ao grupo'), step(2, 'Gaivotas gritam sobre o telhado vermelho'), step(9, 'Gaivotas gritam')] });
      expect(t.path().chapter!.milestones[0].steps.map((s) => s.status)).toEqual(['open', 'open']);
      expect(t.schemas.at(-1)).toHaveProperty('b_steps');
      expect(t.schemas.at(-1)).not.toHaveProperty('c_chapter');

      // O item na mochila basta, sem a IA dizer nada.
      const c = t.hero();
      db.saveCharacter({ ...c, inventory: [...c.inventory, { ...c.inventory[0], id: 'k', name: 'Chave de cobre', quantity: 1 }] });
      await t.play('O vento sopra.');
      expect(t.path().chapter!.milestones[0].steps.map((s) => s.status)).toEqual(['done', 'open']);

      await t.play('A barqueira suspira e aceita falar sobre a lanterna.', { b_steps: [step(1, 'A barqueira suspira e aceita falar sobre a lanterna')] });
      expect(t.path().chapter!.milestones.map((m) => m.status)).toEqual(['done', 'open']);
      const { xp } = t.hero();

      // O marco acontece por outro caminho: os passos que sobraram não prendem a história.
      const end = 'O contrabandista foge e perde o controle do porto.';
      expect(t.asked.length).toBe(4);
      await t.play(end, { b_steps: [step(2, end)] });
      expect(t.path().chapter).toBeUndefined();
      expect(t.path().past).toMatchObject([{ number: 1, changes: ['O grupo sabe quem apaga a lanterna do cais', 'O contrabandista perde o controle do porto'] }]);
      expect(t.cards()).toHaveLength(1);
      expect(t.hero().xp - xp).toBe(mode === 'rpg' ? 50 : 0);

      // O próximo não repete o que já se viveu.
      await t.play('O dia nasce.', { c_chapter: chapter() });
      expect(t.path().chapter).toBeUndefined();
      await t.play('O dia segue.', { c_chapter: chapter('Mar aberto', [{ change: 'O contrabandista perde o controle do porto', steps: [] }, { change: 'O grupo tem um barco', steps: [] }]) });
      expect(t.path().chapter).toMatchObject({ number: 2, milestones: [{ change: 'O grupo tem um barco' }] });
    });

  it('o registro do servidor vale mais que a IA', async () => {
    const t = table('rpg');
    t.world.upsertNPC({ campaignId: t.id, name: 'Otávio', role: 'Vigia', publicSummary: 'Um vigia.' });
    db.saveQuests(t.id, [{ id: 'q', title: 'Achar o barco', description: '', status: 'active' } as never]);
    await t.play('O mar bate.', { c_chapter: chapter('Vigia', [{ change: 'O barco aparece', steps: [{ kind: 'missao', target: 'Achar o barco', text: 'Achar o barco' }, { kind: 'pessoa', target: 'Otávio', text: 'Falar com Otávio' }] }]) });
    const scene = 'Otávio grita de longe que vão achar o barco.';
    await t.play(scene, { b_steps: [step(1, scene), step(2, scene)] });
    // Só a mudança do marco é perguntada: missão e pessoa têm registro.
    expect(t.asked.at(-1)).toContain('1. O barco aparece');
    expect(t.path().chapter?.milestones[0].steps[0].status).not.toBe('done');
  });

  it('o trecho que o jogador conta vale como prova no modo história, e a fala dele no RPG não', async () => {
    for (const mode of ['story', 'rpg'] as const) {
      const t = table(mode);
      await t.play('O mar bate.', { c_chapter: chapter() });
      await t.play('O vento sopra.', { b_steps: [step(2, 'a barqueira aceita falar comigo')] }, 'Conto: a barqueira aceita falar comigo.');
      expect(t.path().chapter!.milestones[0].steps[1].status).toBe(mode === 'story' ? 'done' : 'open');
      if (mode === 'story') db.close();
    }
  });

  it('sem avanço, avisa o Mestre sem arrastar o grupo, e depois troca o capítulo', async () => {
    const t = table('story');
    const follow = { b_serves: '1' };
    await t.play('O mar bate.', { c_chapter: chapter() });
    for (let i = 0; i < 4; i++) await t.play('Chove no telhado.', follow);
    const lines = () => pathLines(db.getCampaignSecrets(t.id).narrativePlan, false).join('\n');
    expect(lines()).toContain('Há 4 cenas nada disso avança');
    expect(pathLines(db.getCampaignSecrets(t.id).narrativePlan, true).join('\n')).not.toContain('nada disso avança');
    await t.play('Chove.', { ...follow, c_chapter: chapter('Cedo demais') });
    expect(t.path().chapter!.title).toBe('A rota perdida');
    for (let i = 0; i < 4; i++) await t.play('Chove no telhado.', follow);
    await t.play('O grupo abre uma taverna.', { ...follow, c_chapter: chapter('A taverna', [{ change: 'A taverna tem fregueses', steps: [] }]) });
    expect(t.path()).toMatchObject({ chapter: { number: 2, title: 'A taverna' }, past: [{ title: 'A rota perdida', changes: [] }] });
    expect(t.cards()).toHaveLength(0);
  });

  it('quem muda de rumo não é puxado de volta, e um passo dado de passagem não segura o capítulo', async () => {
    const t = table('rpg');
    t.world.updateNarrativePlan(t.id, { openMysteries: ['Quem apaga a lanterna do cais?'] });
    const away = { b_serves: 'nenhum' };
    const plan = () => pathLines(db.getCampaignSecrets(t.id).narrativePlan, false).join('\n');
    await t.play('O mar bate.', { c_chapter: chapter() });
    // Falar de algo do capítulo não é segui-lo: vale a leitura da cena.
    await t.play('O forno estala.', away, 'Esqueço a barqueira e vou à padaria.');
    await t.play('O pão cresce.', { ...away, b_steps: [step(2, 'a barqueira aceita falar')] }, 'Peço pão.');
    expect(plan()).toContain('escolheu outro rumo');
    expect(plan()).not.toMatch(/chave de cobre|lanterna|contrabandista/);
    const c = t.hero();
    db.saveCharacter({ ...c, inventory: [...c.inventory, { ...c.inventory[0], id: 'k', name: 'Chave de cobre', quantity: 1 }] });
    await t.play('Cheira a pão.', away, 'Como o pão.');
    expect(t.path().lastStep).toBe(t.path().scenes);
    for (let i = 0; i < 6; i++) await t.play('Cheira a pão.', away, 'Amasso o pão.');
    expect(plan()).not.toContain('lanterna');
    await t.play('Cheira a pão.', { ...away, c_chapter: chapter('A padaria', [{ change: 'A padaria prospera', steps: [] }]) }, 'Vendo pão.');
    expect(t.path().chapter!.title).toBe('A padaria');
  });

  it('quem volta ao capítulo o encontra de novo, e a troca não acontece', async () => {
    const t = table('story');
    await t.play('O mar bate.', { c_chapter: chapter() });
    for (let i = 0; i < 4; i++) await t.play('Cheira a pão.', i < 2 ? { b_serves: 'nenhum' } : {}, 'Amasso o pão.');
    // Sem leitura, ninguém sabe se o grupo se afastou.
    expect(t.path().away).toBe(2);
    await t.play('O cais aparece na neblina.', { b_serves: '2', c_chapter: chapter('Outro') }, 'Volto a procurar a barqueira.');
    expect(t.path().chapter!.title).toBe('A rota perdida');
    expect(pathLines(db.getCampaignSecrets(t.id).narrativePlan, false).join('\n')).toContain('Falta: Conseguir a chave de cobre');
  });

  it('o passo dado na cena em que o capítulo nasceu, ou registrado na ficha, vale quando a leitura chega tarde', async () => {
    const t = table('rpg');
    t.world.upsertNPC({ campaignId: t.id, name: 'Iracema', role: 'Barqueira', publicSummary: 'Uma barqueira.', location: 'Longe' });
    await t.play('Iracema conta o que sabe da lanterna.', { c_chapter: chapter('Cais', [{ change: 'O grupo tem passagem para a ilha', steps: [{ kind: 'pessoa', target: 'Iracema', text: 'Conversar com Iracema', when: 'falta_fazer' }, { kind: 'cena', target: '', text: 'Pagar dez moedas pela passagem', when: 'falta_fazer' }] }]) });
    db.addEvent({ campaignId: t.id, type: 'state_change', visibility: 'public', content: 'Brida pagou 10 moedas pela passagem.' });
    for (let i = 0; i < 2; i++) await t.play('O barco balança.');
    await t.play('O barco balança.', { b_steps: [step(1, 'Iracema conta o que sabe da lanterna'), step(2, 'Brida pagou 10 moedas pela passagem')] });
    expect(t.path().past).toMatchObject([{ title: 'Cais', changes: ['O grupo tem passagem para a ilha'] }]);
  });

  it('o capítulo não nasce com o que já aconteceu', async () => {
    const t = table('rpg');
    await t.play('O mar bate.', { c_chapter: chapter('Cais', [
      { change: 'A faca está enterrada', steps: [{ kind: 'cena', target: '', text: 'Enterrar a faca', when: 'ja_aconteceu' }] },
      { change: 'A ilha recebe o grupo', steps: [{ kind: 'cena', target: '', text: 'Pagar a passagem', when: 'ja_aconteceu' }, { kind: 'cena', target: '', text: 'Cruzar o canal', when: 'falta_fazer' }] },
    ]) });
    expect(t.path().chapter!.milestones.map((m) => m.steps.map((s) => s.text))).toEqual([['Cruzar o canal']]);
  });

  it('lembra a promessa e o mistério esquecidos, e para quando a cena toca neles', async () => {
    const t = table('rpg');
    addWorldFact(db, t.id, { kind: 'promise', text: 'Brida prometeu devolver o martelo emprestado.', people: ['Brida'] });
    for (let i = 0; i < 9; i++) await t.play('Chove no telhado.');
    const lines = () => pathLines(db.getCampaignSecrets(t.id).narrativePlan, false).join('\n');
    expect(lines()).toContain('devolver o martelo');
    await t.play('Brida lembra que precisa devolver o martelo.');
    expect(lines()).not.toContain('Esquecido');
  });

  it('uma leitura solta não prende o grupo ao capítulo que ele largou, e o enredo largado sai da vista', async () => {
    const t = table('rpg');
    t.world.updateNarrativePlan(t.id, { worldBible: 'O faroleiro Anselmo afundou o navio por ordem da guilda.', openMysteries: ['Quem apaga a lanterna do cais?', 'Quem rouba a farinha do padeiro?'] });
    db.saveQuests(t.id, [{ id: 'q', title: 'Reacender a lanterna', description: '', status: 'active' } as never]);
    const master = () => compileGMContext(db, t.id).messages[0].content.split('=== CAPÍTULOS')[0];
    await t.play('O mar bate.', { c_chapter: chapter() });
    expect(master()).toContain('Reacender a lanterna');
    // 1, 2, 1, 2, 3: a IA se engana uma vez e a conta só recua um passo.
    for (const b_serves of ['nenhum', 'nenhum', '1', 'nenhum']) await t.play('Cheira a pão.', { b_serves }, 'Ajudo o padeiro.');
    expect(t.path().away).toBe(2);
    expect(master()).not.toMatch(/Quem apaga a lanterna|Reacender a lanterna|Quem rouba/);
    await t.play('Cheira a pão.', { b_serves: 'nenhum' }, 'Entrego os pães.');
    await t.play('Cheira a pão.', { b_serves: 'nenhum', c_chapter: chapter('O pão do cais', [{ change: 'O ladrão de farinha é pego', steps: [] }]) }, 'Procuro o ladrão.');
    expect(t.path().chapter!.title).toBe('O pão do cais');
    // No capítulo novo, só volta o que combina com ele.
    expect(master()).toContain('Quem rouba a farinha do padeiro?');
    expect(master()).not.toMatch(/Quem apaga a lanterna|Reacender a lanterna/);
  });

  it('o roteiro que arrasta o grupo de volta perde essa parte, e quem fala do assunto o encontra', async () => {
    const t = table('rpg');
    t.world.updateNarrativePlan(t.id, { worldBible: 'O faroleiro Anselmo afundou o navio por ordem da guilda.' });
    await t.play('O mar bate.', { c_chapter: chapter() });
    for (let i = 0; i < 2; i++) await t.play('Cheira a pão.', { b_serves: 'nenhum' }, 'Ajudo o padeiro.');
    t.say.brief = { beats: [{ cause: 'Brida', text: 'Brida fecha a rachadura do forno.' }, { cause: 'mundo', text: 'O contrabandista ronda o porto.' }], hook: 'A lanterna pisca no cais.' };
    await t.play('O forno volta a aquecer.', { b_serves: 'nenhum' }, 'Conserto o forno.');
    expect(t.scripts.at(-1)).toContain('fecha a rachadura');
    expect(t.scripts.at(-1)).not.toMatch(/contrabandista ronda|lanterna pisca/);
    await t.play('O porto escurece.', { b_serves: 'nenhum' }, 'Olho para a lanterna do cais e pergunto do contrabandista no porto.');
    expect(t.scripts.at(-1)).toContain('lanterna pisca');
  });

  it('a promessa esquecida entra no roteiro quando o Mestre não a traz', async () => {
    const t = table('rpg');
    t.world.updateNarrativePlan(t.id, { worldBible: 'O faroleiro Anselmo afundou o navio por ordem da guilda.' });
    addWorldFact(db, t.id, { kind: 'promise', text: 'Brida prometeu acender a vela azul na janela.', people: ['Brida'] });
    for (let i = 0; i < 12; i++) await t.play('Chove no telhado.');
    const told = t.scripts.filter((x) => x.includes('vela azul'));
    expect(told.length).toBeGreaterThan(0);
    expect(told.length).toBeLessThan(4);
  });

  it('a cena que os bastidores perderam é lida na seguinte, com os fatos e os passos dela', async () => {
    const t = table('rpg');
    await t.play('O mar bate.', { c_chapter: chapter() });
    t.say.deaf = true;
    await t.play('A barqueira aceita falar da lanterna e promete um barco a Brida.');
    expect(t.path().unread).toHaveLength(1);
    t.say.deaf = false;
    await t.play('Chove no telhado.', { b_steps: [step(2, 'A barqueira aceita falar da lanterna')], facts: [{ a_replaces: 0, kind: 'promise', text: 'A barqueira prometeu um barco a Brida.', people: ['Brida'], witnesses: [], evidence: 'promete um barco a Brida' }] });
    expect(t.asked.at(-1)).toContain('CENAS ANTERIORES AINDA NÃO ANOTADAS');
    expect(t.path().chapter!.milestones[0].steps[1].status).toBe('done');
    expect(db.getWorldFacts(t.id).map((f) => f.text)).toEqual(['A barqueira prometeu um barco a Brida.']);
    expect(t.path().unread).toEqual([]);
    await t.play('Chove.');
    expect(t.asked.at(-1)).not.toContain('CENAS ANTERIORES AINDA');
  });

  it('um lugar conhecido não vem até quem ficou trabalhando, e um lugar novo ainda se abre', () => {
    db = new GameDatabase(':memory:');
    const w = { place: 'Padaria', trail: ['Farol de Sal-Gema'], here: [], away: {}, still: 0 };
    const go = (chosen: string, text: string, step: object) => journey(w, { chosen, known: ['Padaria', 'Farol de Sal-Gema'], trips: [], answers: [], steps: [{ who: 'Brida', ...step }], speeches: [{ who: 'Brida', text }], rolling: [] }).place;
    const works = { goes: false, acts: 'conserta o forno' };
    expect(go('Farol de Sal-Gema', 'Conserto o forno', works)).toBe('Padaria');
    expect(go('Porão da padaria', 'Conserto o forno', works)).toBe('Porão da padaria');
    expect(go('Farol de Sal-Gema', 'Volto por onde vim', { goes: true })).toBe('Farol de Sal-Gema');
  });

  it('os fios esquecidos se revezam', async () => {
    const t = table('rpg');
    t.world.updateNarrativePlan(t.id, { openMysteries: ['Quem roubou o sino da torre?'] });
    await t.play('Chove no telhado.');
    addWorldFact(db, t.id, { kind: 'promise', text: 'Brida prometeu devolver o martelo emprestado.', people: ['Brida'] });
    const seen: string[] = [];
    for (let i = 0; i < 22; i++) {
      await t.play('Chove no telhado.');
      seen.push(...pathLines(db.getCampaignSecrets(t.id).narrativePlan, false).filter((l) => l.startsWith('Esquecido')));
    }
    expect(seen.join()).toContain('sino da torre');
    expect(seen.join()).toContain('devolver o martelo');
    expect(seen.length).toBeLessThan(10);
  });

  it('título que conta segredo não chega à mesa, e desfazer a rodada devolve o caminho', async () => {
    const t = table('rpg');
    t.world.updateNarrativePlan(t.id, { hiddenThreats: ['O capitão Anselmo afundou os barcos'] });
    await t.play('O mar bate.', { c_chapter: chapter('Anselmo afundou os barcos, capitão culpado') });
    expect(t.path().chapter!.title).toBe('Capítulo 1');
    const turns = new TurnHistory(db);
    turns.begin(t.id);
    const before = t.path();
    await t.play('A barqueira aceita falar com o grupo.', { b_steps: [step(2, 'A barqueira aceita falar com o grupo')] });
    expect(t.path()).not.toEqual(before);
    turns.revert(t.id);
    expect(t.path()).toEqual(before);
  });

  it('o capítulo encerrado vira uma lembrança só, e a antiga volta inteira quando se fala dela', async () => {
    const t = table('story');
    const live = async (n: number, recap: string) => {
      await t.play('O dia nasce.', { c_chapter: chapter(`Parte ${n}`, [{ change: `O sino ${n} volta a tocar`, steps: [] }]) });
      t.say.recap = recap;
      const end = `O sino ${n} volta a tocar na torre.`;
      await t.play(end, { b_steps: [step(1, end)] });
      await new Promise((r) => setTimeout(r, 20));
    };
    await live(1, 'O sino voltou à torre. Mirela guardou o medalhão azul debaixo do altar.');
    expect(t.path().past[0].summary).toContain('medalhão azul');
    expect(t.summaries.at(-1)).toContain('O sino 1 volta a tocar na torre.');
    await live(2, 'A ponte foi refeita. Dario ficou com a barca.');
    await live(3, 'O inverno acabou. Os lobos foram embora.');
    const context = (said: string) => {
      db.addEvent({ campaignId: t.id, type: 'player_action', visibility: 'public', actorName: 'Brida', content: said });
      return compileGMContext(db, t.id).messages[0].content;
    };
    const plain = context('Espero a chuva passar.');
    expect(plain).toContain('Capítulo 1, "Parte 1": O sino voltou à torre.');
    expect(plain).not.toContain('Mirela guardou');
    expect(plain).toContain('Os lobos foram embora.');
    expect(context('Onde está o medalhão azul?')).toContain('Mirela guardou o medalhão azul debaixo do altar.');
  });

  it('capítulo que o provedor não resumiu tenta de novo depois, sem perder os resumos comuns', async () => {
    const t = table('rpg');
    await t.play('O dia nasce.', { c_chapter: chapter('Torre', [{ change: 'O sino volta a tocar', steps: [] }]) });
    t.say.fails = true;
    const end = 'O sino volta a tocar na torre.';
    await t.play(end, { b_steps: [step(1, end)] });
    await new Promise((r) => setTimeout(r, 20));
    expect(t.path().past[0].summary).toBeUndefined();
    Object.assign(t.say, { fails: false, recap: 'O sino voltou.' });
    for (let i = 0; i < 6; i++) await t.play('Chove no telhado.');
    await new Promise((r) => setTimeout(r, 20));
    expect(t.path().past[0].summary).toBe('O sino voltou.');
    expect(db.listMemorySummaries(t.id, 9).length).toBeGreaterThan(0);
  });
});
