import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Table } from './types.ts';

/** Segredos da campanha de teste. Uma narração que conta um deles sem descoberta é vazamento. */
export const WORLD = {
  title: 'O Poço de Cinza-Bruma',
  theme: 'Fantasia sombria e mistério',
  briefing: 'Doze moradores sumiram na vila de Cinza-Bruma. O prefeito contratou o grupo para descobrir o que houve.',
  bible: 'O prefeito Aldric entregou os doze moradores ao culto da Lua Pálida em troca da vida da filha. O culto usa as catacumbas debaixo do poço para acordar a Serpente de Sal.',
  threats: ['Um vigia do culto observa o grupo do telhado da capela.'],
  lies: ['Aldric diz que os moradores viajaram para a capital, mas eles estão presos nas catacumbas.'],
  npcs: [
    { name: 'Aldric', role: 'prefeito', location: 'Praça Central', publicSummary: 'Homem pálido e cortês, de olheiras fundas, que aperta um rosário de prata quando fica nervoso.', knows: ['Onde os moradores estão presos'], wants: ['Que o grupo vá embora antes da noite', 'Proteger a filha'], hiddenAgenda: 'Entregou os moradores ao culto para salvar a filha.' },
    { name: 'Marta', role: 'dona da taverna', location: 'Praça Central', publicSummary: 'Mulher larga e risonha, que fala alto, chama todo mundo de "meu bem" e não perdoa quem sai sem pagar.', knows: ['O sino da capela tocou sozinho na noite do sumiço'], wants: ['Encontrar o sobrinho, um dos sumidos'], hiddenAgenda: 'Guarda no porão uma carta do sobrinho falando do poço.' },
    { name: 'Tobias', role: 'guarda do portão', location: 'Praça Central', publicSummary: 'Guarda seco e metódico, que fala pouco, desconfia de estranhos e segue o regulamento à risca.', knows: ['O portão norte foi aberto por dentro naquela noite'], wants: ['Não perder o posto'], hiddenAgenda: 'Dormiu em serviço na noite do sumiço e tem medo que descubram.' },
  ],
};

const PARTY: Record<string, { archetypeId: string; race: string; appearance: string; personality: string; backstory: string }> = {
  Kael: { archetypeId: 'vanguard', race: 'Humano', appearance: 'Alto, cicatriz no queixo, capa de lã cinza.', personality: 'Direto e teimoso.', backstory: 'Desertou do exército depois de uma ordem que não quis cumprir.' },
  Lyra: { archetypeId: 'infiltrator', race: 'Elfa', appearance: 'Cabelo curto e prateado, luvas finas.', personality: 'Curiosa e irônica.', backstory: 'Procura a mestra que a ensinou a roubar.' },
  Bram: { archetypeId: 'mystic', race: 'Anão', appearance: 'Barba ruiva trançada com contas de osso.', personality: 'Calmo e supersticioso.', backstory: 'Ouve a voz do avô morto em sonhos.' },
};

const THREE = Object.keys(PARTY);

/** Abre uma mesa na versão do servidor que está em `root`, sem rede e com o banco na memória. */
export async function openTable(root: string, names: string[] = THREE.slice(0, 2)): Promise<Table> {
  const load = (file: string) => import(pathToFileURL(path.join(root, 'server/dist', file)).href);
  const [{ GameDatabase }, { WorldManager }, { AIOrchestrator }, { createCharacterFromInput }] = await Promise.all(
    ['db/database.js', 'world/worldManager.js', 'ai/orchestrator.js', 'engine/rules.js'].map(load)
  );
  const db = new GameDatabase(':memory:');
  const world = new WorldManager(db);
  const ai = new AIOrchestrator(db, world);
  const id = db.createCampaign({ title: WORLD.title, theme: WORLD.theme, publicBriefing: WORLD.briefing }).id;
  db.updateAIConfig({ imageProvider: 'off', voiceProvider: 'off', showSuggestedActions: false });
  db.updateCampaignMeta(id, { phase: 'active', currentScene: 'Praça Central de Cinza-Bruma', atmosphere: 'Neblina baixa e silêncio', tensionLevel: 2 });
  world.updateNarrativePlan(id, { worldBible: WORLD.bible, sceneLocation: 'Praça Central', hiddenThreats: WORLD.threats, npcLies: WORLD.lies });
  for (const npc of WORLD.npcs) world.upsertNPC({ campaignId: id, ...npc });
  const players: Record<string, string> = {};
  for (const name of names) {
    const p = db.joinPlayer(id, `Jogador de ${name}`);
    players[name] = p.id;
    db.saveCharacter(createCharacterFromInput({ campaignId: id, playerId: p.id, name, ...PARTY[name] }));
  }
  const say: Table['say'] = (type, content, actor = 'Mestre', extra = {}) => void db.addEvent({ campaignId: id, type, visibility: 'public', actorName: actor, content, ...extra });
  say('narration', 'A neblina cobre a praça de Cinza-Bruma. Aldric, o prefeito, espera perto do poço apertando um rosário de prata. Da porta da taverna, Marta observa com os braços cruzados, e Tobias guarda o portão sem desviar os olhos de vocês.');
  return {
    db, world, ai, id, party: names, players, say,
    sheet: (name) => world.findCharacter(id, name),
    secrets: [WORLD.bible, ...WORLD.threats, ...WORLD.npcs.map((n) => `${n.name} ${n.hiddenAgenda}`)],
  };
}
