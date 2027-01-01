import { ARCHETYPES, COVER_SCENES, STORY_GENRES, type StoryTemplate } from '@rpg/shared';
import type { AIOrchestrator } from '../ai/orchestrator.js';
import type { GameDatabase } from '../db/database.js';
import { normalizeStory } from './storyStore.js';

export interface DraftRequest {
  idea?: string;
  genre?: string;
  tone?: string;
  contentLimits?: string;
}

const DRAFT_IDENTITY = { id: 'rascunho', source: 'criada' as const };

const SYSTEM_PROMPT = `Você escreve histórias interativas em Português (Brasil) para uma plataforma com Mestre de IA. Transforme a ideia recebida em uma história pronta para jogar. Responda APENAS com um JSON válido:
{
  "title": "título curto e memorável",
  "tagline": "uma frase de gancho",
  "genre": "${STORY_GENRES.map((g) => g.id).join('|')}",
  "tone": "2 a 4 palavras",
  "tags": ["até 4 palavras-chave"],
  "length": "curta|media|longa",
  "coverScene": "${COVER_SCENES.join('|')}",
  "premise": "3 a 4 frases, sem spoilers, lidas pelos jogadores",
  "openingScene": "Capítulo I · Nome do lugar",
  "openingNarration": "2 parágrafos em segunda pessoa, com uma situação já em andamento, terminando com uma pergunta aberta",
  "imagePrompt": "descrição visual da cena de abertura em inglês, sem texto na imagem",
  "objectives": ["1 ou 2 objetivos iniciais"],
  "suggestedActions": ["3 ações curtas"],
  "characters": [{"name":"","role":"","summary":"o que todos veem","line":"fala de abertura","attitude":"hostil|inamavel|indiferente|amigavel|prestativo","knows":[""],"wants":[""],"hiddenAgenda":"segredo"}],
  "heroes": [{"name":"","race":"Humano","archetypeId":"${ARCHETYPES.map((a) => a.id).join('|')}","hook":"uma frase","appearance":"descrição física e roupas","backstory":"2 frases"}],
  "questions": [{"prompt":"pergunta pessoal ao jogador que a história vai usar","placeholder":"exemplo de resposta"}],
  "mapNodes": [{"id":"inicio","name":"","type":"city|village|dungeon|forest|mountain|ruins|camp|landmark","x":300,"y":420,"discovered":true,"description":""}],
  "worldBible": "a verdade por trás do mistério, o antagonista, o que é sempre verdade neste mundo e dois finais possíveis"
}
Crie 3 personagens, 3 heróis, 2 perguntas e 4 locais (só o primeiro descoberto; x de 80 a 920, y de 80 a 620). Não coloque segredos em premise, summary, line, hook ou tagline.`;

/** Sem IA configurada, devolve um esqueleto honesto com a ideia do autor para ele completar. */
function offlineDraft(req: DraftRequest): StoryTemplate {
  const idea = (req.idea || '').trim();
  const firstSentence = idea.split(/[.!?\n]/)[0].trim();
  return normalizeStory(
    {
      title: firstSentence.split(/\s+/).slice(0, 6).join(' ') || 'História sem título',
      premise: idea || 'Escreva aqui o que os jogadores sabem antes de começar.',
      genre: req.genre,
      tone: req.tone,
      contentLimits: req.contentLimits,
    },
    DRAFT_IDENTITY
  );
}

export async function draftStory(
  db: GameDatabase,
  ai: AIOrchestrator | undefined,
  req: DraftRequest
): Promise<{ story: StoryTemplate; generatedBy: string }> {
  const resolved = ai?.resolveProvider();
  if (!resolved || resolved.providerName === 'mock') {
    return { story: offlineDraft(req), generatedBy: 'offline' };
  }

  const cfg = db.getInternalAIConfig();
  const res = await resolved.provider.generate({
    model: cfg.masterModel || cfg.fastModel,
    temperature: 0.9,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          `Ideia: ${req.idea?.trim() || 'surpreenda com algo original'}`,
          req.genre ? `Gênero: ${req.genre}` : '',
          req.tone ? `Tom: ${req.tone}` : '',
          req.contentLimits ? `Evite: ${req.contentLimits}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ],
  });
  const match = res.text.match(/\{[\s\S]*\}/);
  let parsed: unknown;
  try {
    parsed = JSON.parse(match?.[0] ?? '');
  } catch {
    throw new Error('A IA respondeu em um formato inesperado. Tente gerar de novo.');
  }
  return {
    story: normalizeStory({ ...(parsed as object), contentLimits: req.contentLimits }, DRAFT_IDENTITY),
    generatedBy: resolved.providerName,
  };
}
