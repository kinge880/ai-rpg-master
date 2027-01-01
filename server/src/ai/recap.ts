import type { GameDatabase } from '../db/database.js';
import type { AIOrchestrator } from './orchestrator.js';

const AWAY_MS = 4 * 60 * 60 * 1000;
const MIN_NARRATIONS = 3;
const TIMEOUT_MS = 12_000;

/** A mesa ficou horas parada e já tem história suficiente para valer um "anteriormente". */
export function needsRecap(db: GameDatabase, campaignId: string, now = Date.now()): boolean {
  if (db.getCampaignById(campaignId)?.phase !== 'active') return false;
  const events = db.listStoryEvents(campaignId, 60);
  const last = events.at(-1);
  return (
    Boolean(last && now - Date.parse(last.createdAt) >= AWAY_MS) &&
    events.filter((e) => e.type === 'narration' && e.visibility === 'public').length >= MIN_NARRATIONS
  );
}

/**
 * Abre a sessão como o Mestre abre a mesa: lembrando onde o grupo parou. Só usa o que todos já viram.
 * Sem resposta da IA, nada é publicado e o jogo segue.
 */
export async function publishRecap(db: GameDatabase, ai: AIOrchestrator, campaignId: string): Promise<boolean> {
  if (!needsRecap(db, campaignId)) return false;
  const campaign = db.getCampaignById(campaignId)!;
  const { provider, providerName } = ai.resolveProvider();
  const cfg = db.getInternalAIConfig();
  const model = cfg.fastModel || cfg.masterModel;
  const story = db
    .listStoryEvents(campaignId, 80)
    .filter((e) => e.visibility === 'public' && ['narration', 'player_action', 'roll_result', 'state_change'].includes(e.type))
    .slice(-30)
    .map((e) => `${e.actorName ?? 'Mesa'}: ${e.content}`);
  const quests = db.getQuests(campaignId).filter((q) => q.status === 'active').map((q) => q.title);

  const started = Date.now();
  const log = (inputTokens: number, outputTokens: number, error?: string) =>
    db.logAIUsage({ campaignId, provider: providerName, model, role: 'fast', inputTokens, outputTokens, latencyMs: Date.now() - started, error });
  let text = '';
  let timer: NodeJS.Timeout | undefined;
  try {
    const res = await Promise.race([
      provider.generate({
        model,
        temperature: 0.4,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        messages: [
          {
            role: 'system',
            content: `Você é o Mestre abrindo mais uma sessão de RPG. Faça a RECAPITULAÇÃO em português do Brasil, em 3 a 5 frases curtas, boas de ouvir.
Conte o que os personagens fizeram, pelo nome, o que ficou em aberto e onde estão agora. Use só o que está nos registros, sem inventar nem dar dicas. Não faça perguntas.`,
          },
          {
            role: 'user',
            content: [
              `HISTÓRIA: ${campaign.title}`,
              `CENA ATUAL: ${campaign.currentScene}`,
              `MISSÕES ABERTAS: ${quests.join('; ') || 'nenhuma'}`,
              `RESUMOS ANTERIORES:\n${db.listMemorySummaries(campaignId, 3).map((s) => s.summary).join('\n') || 'nenhum'}`,
              `ÚLTIMOS ACONTECIMENTOS:\n${story.join('\n')}`,
            ].join('\n\n'),
          },
        ],
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Recapitulação demorou demais')), TIMEOUT_MS);
      }),
    ]);
    text = res.text.trim();
    log(res.inputTokens, res.outputTokens);
  } catch (err) {
    log(0, 0, err instanceof Error ? err.message : String(err));
    return false;
  } finally {
    clearTimeout(timer);
  }
  if (!text) return false;
  db.addEvent({ campaignId, type: 'system', visibility: 'public', actorName: 'Mestre', content: text, metadata: { card: 'recap' } });
  return true;
}
