import type { GameDatabase } from '../db/database.js';
import type { AIOrchestrator } from './orchestrator.js';

/**
 * Tira uma dúvida sem avançar a história. Só lê o que este jogador já sabe: a bíblia do mundo, os perigos
 * planejados e as ações secretas dos outros nem chegam à IA, então não há como vazarem na resposta.
 */
export async function askMaster(
  db: GameDatabase,
  ai: AIOrchestrator,
  campaignId: string,
  playerId: string,
  question: string
): Promise<string> {
  const campaign = db.getCampaignById(campaignId);
  if (!campaign) throw new Error('Mesa não encontrada.');
  const me = db.getCharacterByPlayerId(campaignId, playerId);
  const npcs = db.listNPCs(campaignId).map((n) => `${n.name} (${n.role}): ${n.publicSummary}`);
  const places = db.getWorldMap(campaignId).nodes.filter((n) => n.discovered).map((n) => `${n.name}: ${n.description}`);
  const quests = db.getQuests(campaignId).filter((q) => q.status === 'active').map((q) => q.title);
  const story = db
    .listStoryEvents(campaignId, 40)
    .filter((e) => e.visibility === 'public' || (e.visibility === 'private' && e.targetPlayerId === playerId))
    .slice(-18)
    .map((e) => `${e.actorName ?? 'Mesa'}: ${e.content}`);

  const { provider, providerName } = ai.resolveProvider();
  if (providerName === 'mock') {
    return `Sem IA configurada, só posso lembrar o que está anotado. Vocês estão em ${campaign.currentScene}.${quests.length ? ` Missões abertas: ${quests.join('; ')}.` : ''}`;
  }

  const cfg = db.getInternalAIConfig();
  const model = cfg.fastModel || cfg.masterModel;
  const started = Date.now();
  const res = await provider.generate({
    model,
    temperature: 0.3,
    signal: AbortSignal.timeout(30_000),
    messages: [
      {
        role: 'system',
        content: `Você é o Mestre de um RPG de mesa, respondendo a uma dúvida de um jogador fora da história, em português do Brasil.
Responda em até 3 frases, direto. Explique regras, lembre o que já aconteceu ou o que o personagem sabe e percebe.
Não avance a cena, não invente fatos novos, não resolva ações e não peça rolagens. Se a resposta só puder ser descoberta jogando, diga isso e sugira como tentar.
Regras: o teste é 1d20 + atributo + 2 se tiver a perícia, contra uma dificuldade (10 fácil, 13 normal, 16 difícil, 19 heroica). 20 natural sempre passa, 1 natural sempre falha.`,
      },
      {
        role: 'user',
        content: [
          `HISTÓRIA: ${campaign.title}. ${campaign.publicBriefing ?? ''}`,
          `CENA: ${campaign.currentScene}`,
          me
            ? `PERSONAGEM: ${me.name}, ${me.race} ${me.archetype} nível ${me.level}. Vida ${me.hpCurrent}/${me.hpMax}, energia ${me.peCurrent}/${me.peMax}, ${me.gold} PO. Itens: ${me.inventory.map((i) => i.name).join(', ')}. Habilidades: ${me.abilities.map((a) => `${a.name} (${a.description})`).join('; ')}.`
            : '',
          `MISSÕES: ${quests.join('; ') || 'nenhuma'}`,
          `PESSOAS CONHECIDAS:\n${npcs.join('\n')}`,
          `LUGARES CONHECIDOS:\n${places.join('\n')}`,
          `ÚLTIMOS ACONTECIMENTOS:\n${story.join('\n')}`,
          `DÚVIDA DO JOGADOR: ${question}`,
        ].join('\n\n'),
      },
    ],
  });
  db.logAIUsage({
    campaignId,
    provider: providerName,
    model,
    role: 'fast',
    inputTokens: res.inputTokens,
    outputTokens: res.outputTokens,
    latencyMs: Date.now() - started,
  });
  return res.text.trim() || 'Não consegui responder agora. Tente perguntar de outro jeito.';
}
