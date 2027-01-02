/**
 * Desenha de novo cenas de uma mesa já jogada, com um ou mais modelos do ComfyUI, para comparar lado a lado.
 * Trabalha numa cópia do banco: a mesa não muda.
 *
 *   node tests/evolution/imagens.mjs --mesa "O Primeiro Degrau" --cenas 8,11,15 --modelos modelo-a.safetensors,flux-2-klein-4b-fp8.safetensors
 *
 * Sem --modelos, usa o modelo do painel. Sem --cenas, usa as 6 últimas. Sai em tests/evolution/reports/imagens/index.html.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const load = (file) => import(pathToFileURL(path.join(root, 'server/dist', file)).href);
const [{ GameDatabase }, { WorldManager }, { AIOrchestrator }, { ImageGenerator }, { buildScenePrompt }, { buildFaithfulPortraitPrompt }, { resolveVisualStyle }] = await Promise.all(
  ['db/database.js', 'world/worldManager.js', 'ai/orchestrator.js', 'media/imageGenerator.js', 'media/sceneIllustrator.js', 'media/portraitPrompt.js', 'media/visualStyle.js'].map(load)
);

const source = path.resolve(arg('banco', path.join(root, 'data/rpg.db')));
const out = path.resolve(arg('saida', path.join(root, 'tests/evolution/reports/imagens')));
fs.mkdirSync(out, { recursive: true });
// A cópia leva as chaves de IA do banco, por isso fica fora da pasta do relatório e é apagada no fim.
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-imagens-'));
const copy = path.join(temp, 'copia.db');
const original = new DatabaseSync(source, { readOnly: true });
original.prepare('VACUUM INTO ?').run(copy);
original.close();

const db = new GameDatabase(copy);
try {
  const wanted = arg('mesa', '');
  const camp = db.listCampaigns().find((c) => c.id === wanted || c.title === wanted) ?? (wanted ? undefined : db.listCampaigns()[0]);
  if (!camp) throw new Error(`Mesa não encontrada: ${wanted}`);
  const gen = new ImageGenerator(out);
  const ai = new AIOrchestrator(db, new WorldManager(db));
  const cfg = { ...db.getInternalAIConfig(), imageProvider: 'comfyui' };
  const { provider, providerName } = ai.resolveProvider();
  const llm = providerName === 'mock' ? undefined : { provider, model: cfg.fastModel || cfg.masterModel };
  const style = resolveVisualStyle(camp.visualStyle, camp.theme);
  const told = db.listStoryEvents(camp.id, 400).filter((e) => e.type === 'narration' && e.visibility === 'public');
  const picks = arg('cenas', '') ? arg('cenas', '').split(',').map(Number) : told.map((_, i) => i + 1).slice(-6);
  const models = arg('modelos', cfg.comfyuiCheckpoint).split(',').map((m) => m.trim());
  const timed = async (job) => {
    const at = Date.now();
    const value = await job();
    return { value, ms: Date.now() - at };
  };

  const report = { mesa: camp.title, estilo: style, retratos: [], cenas: [] };
  const heroes = db.listCharacters(camp.id);
  const asked = [];
  for (const h of heroes) asked.push(await buildFaithfulPortraitPrompt({ ...h, theme: camp.theme }, ai, cfg));
  const portraits = {};
  for (const model of models) {
    await gen.warmUpComfy({ ...cfg, comfyuiCheckpoint: model });
    portraits[model] = [];
    for (const [i, h] of heroes.entries()) {
      const r = await timed(() => gen.generateCharacterPortrait(asked[i], { ...cfg, comfyuiCheckpoint: model }, { style, appearance: h.appearance }));
      portraits[model].push(r.value);
      report.retratos.push({ heroi: h.name, ficha: h.appearance, pedido: asked[i], model, url: r.value, ms: r.ms });
    }
  }

  const scenes = [];
  for (const n of picks) {
    const event = told[n - 1];
    if (!event) continue;
    // Quem estava junto naquela cena é quem o texto cita: o registro de presença só guarda a última.
    const here = db.listNPCs(camp.id).map((x) => x.name).filter((x) => event.content.includes(x));
    db.saveWhereabouts(camp.id, { place: db.getCampaignById(camp.id).currentScene, trail: [], here, away: {}, still: 0 });
    heroes.forEach((h, i) => db.saveCharacter({ ...db.getCharacterById(camp.id, h.id), portraitUrl: portraits[models[0]][i] }));
    const read = await timed(() => buildScenePrompt(db, camp.id, event.content, llm, gen));
    scenes.push({ cena: n, texto: event.content, leituraMs: read.ms, ...read.value, imagens: [] });
  }
  // Um modelo de cada vez: trocar de modelo a cada imagem contaria a carga na placa.
  for (const model of models) {
    await gen.warmUpComfy({ ...cfg, comfyuiCheckpoint: model });
    for (const s of scenes) {
      const swap = (r) => ({ ...r, url: portraits[model][portraits[models[0]].indexOf(r.url)] });
      const r = await timed(() => gen.generateSceneImage(s.prompt, { ...cfg, comfyuiCheckpoint: model }, { style, brief: s.brief, pair: s.pair, references: (s.references ?? []).map(swap) }));
      s.imagens.push({ model, url: r.value, ms: r.ms });
      console.log(`Cena ${s.cena} · ${model} · leitura ${s.leituraMs} ms · desenho ${r.ms} ms`);
    }
  }
  report.cenas = scenes;
  fs.writeFileSync(path.join(out, 'resultado.json'), JSON.stringify(report, null, 2));
  const esc = (t) => String(t).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  const pic = (i) => `<figure><img src="${i.url ? path.basename(i.url) : ''}" style="max-width:100%"><figcaption>${esc(i.model)} · ${i.ms} ms</figcaption></figure>`;
  const row = (title, text, prompt, pics) => `<h2>${esc(title)}</h2><p>${esc(text)}</p><p><code>${esc(prompt)}</code></p><div style="display:grid;grid-template-columns:repeat(${models.length},1fr);gap:1rem">${pics.map(pic).join('')}</div>`;
  fs.writeFileSync(
    path.join(out, 'index.html'),
    `<!doctype html><meta charset="utf-8"><title>Imagens</title><body style="font-family:sans-serif;max-width:1500px;margin:auto">` +
      heroes.map((h, i) => row(h.name, h.appearance, asked[i], report.retratos.filter((r) => r.heroi === h.name))).join('') +
      scenes.map((s) => row(`Cena ${s.cena}`, s.texto, `${s.prompt} ··· curto: ${s.brief}`, s.imagens)).join('')
  );
  console.log(`Pronto: ${path.join(out, 'index.html')}`);
} finally {
  db.close();
  fs.rmSync(temp, { recursive: true, force: true });
}
