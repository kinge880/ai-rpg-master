import type { CampaignSummaryInfo, Character, CombatState, GameEvent, NPCEntity } from '@rpg/shared';
import type { AIMessage } from '../ai/types.js';
import { NARRATOR_SYSTEM_PROMPT } from '../ai/prompts.js';

const clip = (text: string | undefined, max: number) => {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
};

/**
 * Contexto de quem escreve a cena. É montado só com o que a mesa já pode ver: nenhum campo secreto entra aqui,
 * nem como aviso para não contar. Quem decide com os segredos é o Mestre, e o que passa dele vem no roteiro.
 */
export function compileNarrationContext(source: {
  campaign: CampaignSummaryInfo;
  characters: Character[];
  /** Quem não fez nada nesta rodada: aparece só pelo nome, para o narrador não ter o que inventar. */
  quiet?: string[];
  npcs: NPCEntity[];
  combat?: CombatState;
  factLines: string[];
  discoveredClues: string[];
  notes: Array<{ author: string; text: string }>;
  /** Memórias e eventos antigos já filtrados por audiência. */
  remembered: string[];
  /** Eventos recentes já filtrados por audiência, em ordem. */
  recent: AIMessage[];
  /** Jogador dono da cena secreta; sem ele, a cena é de todos. */
  onlyFor?: string;
}): AIMessage[] {
  const { campaign } = source;
  const people = source.npcs.filter((n) => n.publicSummary);
  const system = [
    NARRATOR_SYSTEM_PROMPT,
    '=== A MESA ===',
    `História: ${campaign.title} | Tema: ${campaign.theme}`,
    `Cena: ${campaign.currentScene} | Clima: ${campaign.atmosphere} | Tensão: ${campaign.tensionLevel}/5`,
    ...(campaign.publicBriefing ? [`Premissa: ${clip(campaign.publicBriefing, 500)}`] : []),
    ...(campaign.contentLimits ? [`LIMITES DE CONTEÚDO (nunca apareçam): ${campaign.contentLimits}`] : []),
    ...(source.notes.length ? [`PREFERÊNCIAS FIXADAS PELOS JOGADORES: ${source.notes.map((n) => `${n.author}: ${n.text}`).join(' | ')}`] : []),
    ...(source.onlyFor ? [`CENA SECRETA: fale só com ${source.onlyFor}. Os outros não sabem de nada.`] : []),
    '',
    '=== PERSONAGENS DOS JOGADORES ===',
    ...source.characters.map(
      (c) => source.quiet?.includes(c.name) ? `- ${c.name}: presente, em silêncio nesta rodada.` :
        `- ${c.name}, ${c.race}, ${c.archetype}. ${clip(c.appearance, 160)} ${c.hpCurrent <= 0 ? 'Caído, sem vida para lutar.' : c.hpCurrent <= c.hpMax / 2 ? 'Ferido.' : ''}${
          c.conditions.length ? ` Condições: ${c.conditions.join(', ')}.` : ''
        } Carrega: ${c.inventory.map((i) => i.name).join(', ') || 'nada'}.`
    ),
    ...(people.length
      ? ['', '=== QUEM ESTÁ POR PERTO ===', ...people.map((n) => `- ${n.name}, ${n.role}${n.status === 'dead' ? ', MORTO' : ''}: ${clip(n.publicSummary, 180)}${n.attitude ? ` Trata o grupo como ${n.attitude}.` : ''}`)]
      : []),
    ...(source.factLines.length ? ['', ...source.factLines] : []),
    ...(source.discoveredClues.length ? ['', `Pistas que o grupo já descobriu: ${source.discoveredClues.slice(-8).join(' | ')}`] : []),
    ...(source.remembered.length ? ['', '=== O QUE JÁ ACONTECEU E IMPORTA AGORA ===', ...source.remembered.map((r) => `- ${clip(r, 260)}`)] : []),
    ...(source.combat?.active ? ['', `COMBATE, rodada ${source.combat.round}. Vez de ${source.combat.initiativeOrder[source.combat.currentTurnIndex]?.name}.`] : []),
  ].join('\n');

  // Basta o fim da conversa: o narrador precisa do tom e de não se repetir, não da campanha inteira.
  const recent: AIMessage[] = [];
  let chars = 0;
  for (const m of [...source.recent].reverse()) {
    if (recent.length >= 8 || (recent.length > 0 && chars + m.content.length > 7000)) break;
    recent.unshift(m);
    chars += m.content.length;
  }
  return [{ role: 'system', content: system }, ...recent];
}

/** O que a mesa já sabe, em frases, para separar segredo de assunto conhecido. */
export function publicKnowledge(source: { campaign: CampaignSummaryInfo; events: GameEvent[]; npcs: NPCEntity[]; clues: string[]; facts: string[] }): string[] {
  return [
    source.campaign.publicBriefing ?? '',
    ...source.campaign.objectives,
    ...source.clues,
    ...source.facts,
    ...source.npcs.map((n) => `${n.name}: ${n.publicSummary}`),
    ...source.events.filter((e) => ['narration', 'npc_dialogue', 'player_action', 'whisper'].includes(e.type)).map((e) => e.content),
  ].filter(Boolean);
}
