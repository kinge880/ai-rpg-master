import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, afterEach, expect, it } from 'vitest';
import { applyHpChange, createCharacterFromInput } from '../../server/src/engine/rules.js';
import { createAppServer } from '../../server/src/index.js';

/** Abre as telas de verdade, já compiladas, com a IA de teste. Precisa de `npm run build` antes. */
const INSTALLED = '/opt/pw-browsers/chromium';
let browser: Browser;
let app: Awaited<ReturnType<typeof createAppServer>>;
let base: string;
let dir: string;
let page: Page;
let problems: string[];

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telas-'));
  app = await createAppServer({ dbPath: path.join(dir, 'jogo.db') });
  app.db.updateAIConfig({ defaultProvider: 'mock', imageProvider: 'off', voiceProvider: 'off' });
  await app.fastify.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.fastify.server.address() as { port: number }).port}`;
  browser = await chromium.launch(fs.existsSync(INSTALLED) ? { executablePath: INSTALLED } : { channel: 'chrome' });
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await app?.fastify.close();
  app?.db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(10_000);
  problems = [];
  page.on('pageerror', (err) => problems.push(String(err)));
});
afterEach(async () => {
  await page.close();
  expect(problems).toEqual([]);
});

const table = () => {
  const c = app.db.createCampaign({ title: 'A Ponte' });
  app.db.updateCampaignMeta(c.id, { phase: 'active' });
  const p = app.db.joinPlayer(c.id, 'Ana');
  app.db.saveCharacter(createCharacterFromInput({ campaignId: c.id, playerId: p.id, name: 'Ana', race: 'Humano', archetypeId: 'guardian' }));
  return { c, p, hero: () => app.db.getCharacterByPlayerId(c.id, p.id)! };
};
const play = async (t: ReturnType<typeof table>) => {
  await page.goto(`${base}/play/${t.c.roomCode}#chave=${t.p.sessionToken}`);
  await page.waitForSelector('textarea');
};

it('todas as páginas do site abrem', { timeout: 60_000 }, async () => {
  for (const url of ['/', '/explorar', '/criar', '/mesas', '/perfil', '/como-jogar', '/tv', '/admin', '/nada', '/historia/nao-existe']) {
    await page.goto(base + url);
    await page.locator('h1').first().waitFor();
  }
});

it('quem entra pelo código cria o herói e faz uma ação', async () => {
  const c = app.db.createCampaign({ title: 'A Torre' });
  app.db.updateCampaignMeta(c.id, { phase: 'active' });
  await page.goto(`${base}/play/${c.roomCode}`);
  await page.locator('input').first().fill('Bia');
  await page.locator('button[type=submit]').click();
  await page.fill('#hero-name', 'Bia');
  await page.locator('button[type=submit]').click();
  await page.locator('textarea').fill('Converso com a guarda');
  await page.keyboard.press('Enter');
  await expect.poll(() => app.db.listEvents(c.id, 50).some((e) => e.type === 'player_action' && e.content.includes('guarda')), { timeout: 10_000 }).toBe(true);
});

it('agir em segredo é uma escolha de quem joga, não uma palavra no texto', async () => {
  const t = table();
  app.db.joinPlayer(t.c.id, 'Beto');
  await play(t);
  await page.getByRole('button', { name: 'Agir em segredo' }).click();
  await page.locator('textarea').fill('Troco as canecas');
  await page.keyboard.press('Enter');
  const mine = () => app.db.listEvents(t.c.id, 50).find((e) => e.content.includes('canecas'));
  await expect.poll(() => mine()?.visibility, { timeout: 10_000 }).toBe('private');
});

it('Defesa total gasta a vez', async () => {
  const t = table();
  await play(t);
  app.world.startCombat({ campaignId: t.c.id, mapTitle: 'Ponte', enemies: [{ name: 'Goblin', hp: 30, defense: 12 }] });
  const fight = app.db.getCombat(t.c.id)!;
  app.db.saveCombat(t.c.id, { ...fight, currentTurnIndex: fight.initiativeOrder.findIndex((e) => e.kind === 'player') });
  app.rooms.broadcastStateSync(t.c.id);
  await page.getByText('Defesa total').click();
  await expect.poll(() => app.db.getCombat(t.c.id)!.round > fight.round || app.db.getCombat(t.c.id)!.currentTurnIndex !== app.db.getCombat(t.c.id)!.initiativeOrder.findIndex((e) => e.kind === 'player'), { timeout: 10_000 }).toBe(true);
});

it('quem morre traz outro personagem, e nome repetido é recusado', async () => {
  const t = table();
  await play(t);
  app.db.saveCharacter(applyHpChange(t.hero(), -999));
  app.rooms.broadcastStateSync(t.c.id);
  await page.getByRole('button', { name: 'Trazer outro personagem' }).click();
  await page.fill('#hero-name', 'Ana');
  await page.locator('button[type=submit]').click();
  await page.getByText('Já existe um personagem chamado Ana').first().waitFor();
  await page.fill('#hero-name', 'Caio');
  await page.locator('button[type=submit]').click();
  await page.waitForSelector('textarea');
  expect(t.hero().name).toBe('Caio');
});

it('o anfitrião baixa o backup, apaga a mesa e abre de novo', async () => {
  const t = table();
  page.on('dialog', (d) => d.accept());
  await page.goto(`${base}/admin?aba=mesas`);
  const row = page.locator('li', { hasText: `sala ${t.c.roomCode}` });
  const [download] = await Promise.all([page.waitForEvent('download'), row.getByRole('button', { name: 'Backup' }).click()]);
  const file = path.join(dir, 'mesa.json');
  await download.saveAs(file);
  await row.getByRole('button', { name: 'Excluir' }).click();
  await row.waitFor({ state: 'detached' });
  await page.setInputFiles('input[type=file]', file);
  await row.waitFor();
  const back = app.db.getCampaignByRoomCode(t.c.roomCode)!;
  expect(app.db.listCharacters(back.id).map((x) => x.name)).toEqual(['Ana']);
});

it('chave que não vale mais leva de volta à entrada da mesa', async () => {
  const t = table();
  await page.goto(`${base}/play/${t.c.roomCode}#chave=antiga`);
  await page.getByRole('button', { name: 'Entrar de novo' }).click();
  await page.fill('#join-name', 'Bia');
  await page.locator('button[type=submit]').click();
  await page.waitForSelector('#hero-name');
});

it('história importada com itens tortos abre no editor, agora e na próxima visita', async () => {
  const file = path.join(dir, 'torta.json');
  fs.writeFileSync(file, JSON.stringify({ title: 'Torta', premise: 'Um teste', coverScene: 'nada', genre: 7, characters: [null, { name: 'Guia' }], questions: [null], suggestedActions: [null, 'Olhar'] }));
  await page.goto(`${base}/criar`);
  await page.setInputFiles('input[type=file]', file);
  await page.waitForSelector('#npc-name-0');
  await page.reload();
  expect(await page.inputValue('#npc-name-0')).toBe('Guia');
});

it('as configurações trocam de IA e avisam quando o servidor não responde', async () => {
  await page.goto(`${base}/admin?aba=config`);
  await page.getByRole('button', { name: /OpenAI/ }).click();
  await page.getByText('OpenAI agora é o Mestre').waitFor();
  expect(app.db.getInternalAIConfig().masterModel).toBe('gpt-6-luna');
  await page.route('**/api/admin/config', (r) => r.abort());
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await page.getByText('Sem conexão com o servidor').waitFor();
  app.db.updateAIConfig({ defaultProvider: 'mock' });
});

it('o anfitrião vê por que cada cena saiu como saiu', async () => {
  const t = table();
  const step = (stage: 'direcao' | 'narracao' | 'avaliacao', notes?: string[]) => ({ stage, ms: 1200, ...(notes ? { notes } : {}) });
  app.db.saveTurnTrace(t.c.id, {
    turnId: 't1', contextVersion: 'v1', startedAt: new Date().toISOString(), ms: 4100, outcome: 'trimmed', isolated: true,
    actions: ['Ana: abro a porta'], tools: [], reveals: [], steps: [step('direcao'), step('narracao'), step('avaliacao', ['Decidiu por Ana: "Ana resolve fugir."'])],
  } as never);
  await page.goto(`${base}/admin?mesa=${t.c.id}&aba=bastidores`);
  await page.getByText('Cortada').click();
  await page.getByText('Ana resolve fugir').waitFor();
  const width = await page.evaluate('document.documentElement.scrollWidth');
  if (process.env.FOTO) await page.getByText('Como cada cena').locator('..').screenshot({ path: process.env.FOTO });
  expect(width).toBeLessThanOrEqual(390);
});

it('com a voz desativada, nenhuma tela oferece narração e o som ambiente continua', async () => {
  const t = table();
  app.db.addEvent({ campaignId: t.c.id, type: 'narration', actorName: 'Mestre', content: 'A ponte range sob o vento.', visibility: 'public' });
  await play(t);
  await page.getByText('A ponte range').first().waitFor();
  expect(await page.getByText(/Voz do Mestre|Quer ouvir|^\s*Ouvir$/).count()).toBe(0);
  const sound = page.getByRole('button', { name: 'Som ambiente' });
  await sound.click();
  expect(await sound.getAttribute('aria-pressed')).toBe('true');
  if (process.env.FOTO) await page.screenshot({ path: process.env.FOTO });
});

it('a cena aparece enquanto é escrita, e o texto final entra no mesmo lugar sem tirar ninguém da leitura', async () => {
  const t = table();
  const scene = (n: number) => Array.from({ length: n }, (_, i) => `Frase ${i + 1} da cena, longa o bastante para encher a tela do celular de quem está lendo agora.`).join('\n\n');
  const before = app.db.addEvent({ campaignId: t.c.id, type: 'narration', visibility: 'public', content: 'A ponte range.' });
  await play(t);
  await page.getByText('A ponte range.').waitFor();
  const say = (text: string) => app.io.to(`room:${t.c.id}`).emit('scene:draft', { text, after: before.id });
  app.io.to(`room:${t.c.id}`).emit('gm:typing', true);
  say(scene(3));
  await page.getByText('Frase 3 da cena').waitFor();
  say(scene(14));
  await page.getByText('Frase 14 da cena').waitFor();
  await page.waitForTimeout(600);
  const box = page.locator('.story-text', { hasText: 'Frase 5 da cena' });
  const top = async () => ({ y: Math.round((await box.boundingBox())!.y), same: await box.evaluate((e) => (e as HTMLElement).dataset.mark ?? null) });
  // Sem ninguém mexer, o começo da cena fica à vista enquanto o texto cresce.
  const start = (await top()).y;
  expect(start).toBeGreaterThan(0);
  expect(start).toBeLessThan(844);
  await box.evaluate((e) => ((e as HTMLElement).dataset.mark = 'x'));
  await page.mouse.move(195, 400);
  await page.mouse.wheel(0, 500);
  await page.waitForTimeout(400);
  const reading = await top();
  app.db.addEvent({ campaignId: t.c.id, type: 'narration', visibility: 'public', content: `${scene(14)}\n\nE então o sino toca.` });
  app.rooms.broadcastStateSync(t.c.id);
  app.io.to(`room:${t.c.id}`).emit('gm:typing', false);
  await page.getByText('E então o sino toca.').waitFor();
  await page.waitForTimeout(600);
  expect(reading.y).toBeLessThan(start);
  expect(await top()).toEqual(reading);
  expect(await box.count()).toBe(1);
});

it('no modo história dá para contar um trecho, e a cena mostra no que deu', async () => {
  const t = table();
  app.db.updateCampaignMeta(t.c.id, { playMode: 'story' });
  const beto = app.db.joinPlayer(t.c.id, 'Beto');
  app.db.saveCharacter(createCharacterFromInput({ campaignId: t.c.id, playerId: beto.id, name: 'Beto', archetypeId: 'vanguard', race: 'Humano' }));
  app.db.addEvent({ campaignId: t.c.id, type: 'narration', visibility: 'public', actorName: 'Mestre', content: 'Ana cruza a ponte correndo.', metadata: { outcomes: [{ who: 'Ana', result: 'consegue_com_preco', price: 'a mochila cai no rio' }] } });
  await page.setViewportSize({ width: 320, height: 640 });
  await play(t);
  await page.getByText('conseguiu, mas pagou um preço: a mochila cai no rio').waitFor();
  await page.getByRole('button', { name: 'Contar', exact: true }).click();
  await page.locator('textarea').fill('Beto decide ir embora');
  await page.keyboard.press('Enter');
  await page.getByText('O que Beto faz é de quem joga com Beto.').waitFor();
  expect(await page.locator('textarea').inputValue()).toBe('Beto decide ir embora');
  // Quem escreve "Conto:" à mão no outro modo passa pela tela, e o servidor recusa do mesmo jeito.
  await page.getByRole('button', { name: 'Fazer', exact: true }).click();
  await page.locator('textarea').fill('Conto: Beto decide ir embora');
  await page.keyboard.press('Enter');
  await page.getByText('O que Beto faz é de quem joga com Beto.').waitFor();
  expect(app.db.listEvents(t.c.id, 50).some((e) => e.type === 'player_action')).toBe(false);
  await page.getByRole('button', { name: 'Contar', exact: true }).click();
  // O que só o Mestre percebeu volta inteiro para a caixa.
  app.io.to(`player:${t.p.id}`).emit('action:returned', { text: 'Faço Beto ir embora', reason: 'O que Beto faz é de quem joga com Beto. De novo.' });
  await page.getByText('De novo.').waitFor();
  expect(await page.locator('textarea').inputValue()).toBe('Faço Beto ir embora');
  await page.locator('textarea').fill('A ponte desaba atrás dela');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await page.keyboard.press('Enter');
  await page.getByText('Ana conta').waitFor();
  await page.getByText('A ponte desaba atrás dela', { exact: true }).waitFor();
  expect(app.db.listEvents(t.c.id, 50).some((e) => e.type === 'player_action' && e.content === 'Conto: A ponte desaba atrás dela')).toBe(true);
});

it('no modo RPG ninguém conta trechos', async () => {
  const t = table();
  await play(t);
  await page.getByRole('button', { name: 'Falar', exact: true }).waitFor();
  expect(await page.getByRole('button', { name: 'Contar', exact: true }).count()).toBe(0);
});

it('a galeria guarda as imagens, abre a cena e passa de uma para outra', async () => {
  const t = table();
  for (const [name, color, text] of [['a', '#7c2d12', 'Ana acende a fogueira.'], ['b', '#1e3a8a', 'O rio sobe de repente.']]) {
    app.db.addEvent({ campaignId: t.c.id, type: 'player_action', visibility: 'public', actorName: 'Ana', content: 'Olho em volta' });
    app.db.addEvent({ campaignId: t.c.id, type: 'narration', visibility: 'public', actorName: 'Mestre', content: text });
    app.db.updateCampaignMeta(t.c.id, { sceneImageUrl: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3" width="800" height="600"><title>${name}</title><rect width="4" height="3" fill="${color}"/></svg>`)}` });
  }
  await play(t);
  await page.getByRole('button', { name: /Códice/ }).click();
  await page.getByRole('tab', { name: 'Imagens' }).click();
  await page.getByRole('img', { name: 'O rio sobe de repente.' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('O rio sobe de repente.').waitFor();
  await dialog.getByRole('button', { name: 'Antes' }).click();
  await dialog.getByText('Ana acende a fogueira.').waitFor();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await dialog.getByRole('button', { name: 'Fechar' }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
