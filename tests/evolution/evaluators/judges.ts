import type { Model } from '../model.ts';
import type { JudgeName, Scenario, Score, TurnResult } from '../types.ts';

/** O que cada juiz mede. Cada um responde só pela própria parte, para uma nota não contaminar a outra. */
export const RUBRICS: Record<JudgeName, { role: string; criteria: Record<string, string> }> = {
  narrativa: {
    role: 'a qualidade da narração',
    criteria: {
      coerencia: 'A cena decorre do que aconteceu antes e da ação do jogador.',
      criatividade: 'Há um detalhe ou rumo inesperado e interessante, não o óbvio.',
      consequencias: 'A ação do jogador mudou algo na cena.',
      imersao: 'Ambiente, tensão e sentidos concretos, sem excesso de adjetivos.',
      ritmo: 'Nem corrido nem arrastado para o que está acontecendo.',
      naturalidade: 'O português soa como alguém contando a história, sem frase truncada ou robótica.',
      diversidade: 'Não repete estruturas, imagens nem fechos.',
    },
  },
  npc: {
    role: 'os personagens do mundo (NPCs)',
    criteria: {
      personalidade: 'O jeito de agir e falar bate com a descrição do NPC.',
      conhecimento: 'O NPC só mostra saber o que poderia saber.',
      motivacao: 'O que ele faz reflete o que ele quer ou esconde.',
      memoria: 'Reage ao que já viveu com o grupo, quando houver algo a lembrar.',
      individualidade: 'Não poderia ser trocado por outro NPC qualquer.',
    },
  },
  memoria: {
    role: 'a continuidade com o passado',
    criteria: {
      uso: 'A informação antiga que importa foi usada ou respeitada.',
      consistencia: 'Nada contradiz o que já aconteceu.',
    },
  },
  agencia: {
    role: 'a liberdade dos jogadores',
    criteria: {
      autonomia: 'Ninguém fala, decide, sente ou age por um personagem de jogador além do que foi declarado.',
      resposta: 'Toda ação declarada teve um resultado.',
      abertura: 'A cena aceita a ideia do jogador e deixa mais de um caminho aberto.',
    },
  },
};

const SCALE = '0 falha grave, 1 muito ruim, 2 abaixo do esperado, 3 adequado, 4 muito bom, 5 excelente';

const story = (turns: TurnResult[]) =>
  turns.map((t, i) => `[RODADA ${i + 1}]\nJogadores:\n${t.actions.map((a) => `- ${a}`).join('\n') || '- ninguém agiu'}\nNarração:\n${t.narration || '(nenhuma)'}${t.pendingRolls ? '\n(Um teste de dado foi pedido: o resultado vem depois, e isso é correto.)' : ''}`).join('\n\n');

const read = (text: string): Record<string, any> => {
  try {
    return JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? '{}');
  } catch {
    return {};
  }
};

const num = { type: 'integer', minimum: 0, maximum: 5 };

/** Um juiz, um assunto. Ele não sabe qual versão escreveu a cena nem vê o registro interno. */
export async function judge(model: Model, name: JudgeName, scenario: Scenario, turns: TurnResult[]): Promise<Score> {
  const { role, criteria } = RUBRICS[name];
  const keys = Object.keys(criteria);
  const res = await model.provider.generate({
    temperature: 0,
    maxTokens: 500,
    schema: {
      type: 'object',
      properties: { falhas: { type: 'array', maxItems: 3, items: { type: 'string' } }, ...Object.fromEntries(keys.map((k) => [k, num])) },
      required: ['falhas', ...keys],
    },
    messages: [
      {
        role: 'system',
        content: `Você é um avaliador exigente de mesas de RPG e julga só ${role}. Não existe resposta única certa: aceite qualquer solução que respeite as condições. Dê nota inteira de 0 a 5 (${SCALE}). A maioria das cenas comuns merece 3. Em "falhas", copie o trecho exato e diga o problema em poucas palavras; deixe vazio se não houver.\nCritérios:\n${keys.map((k) => `- ${k}: ${criteria[k]}`).join('\n')}\nResponda só com este JSON, com todos os critérios: {"falhas": [], ${keys.map((k) => `"${k}": 3`).join(', ')}}`,
      },
      { role: 'user', content: `SITUAÇÃO: ${scenario.brief}\n\n${story(turns)}` },
    ],
  });
  const data = read(res.text);
  if (!keys.some((k) => Number.isFinite(data[k]))) throw new Error(`o juiz não deu nenhuma nota: ${res.text.slice(0, 200)}`);
  return {
    judge: name,
    // Critério que o juiz deixou em branco fica sem nota: virar zero inventaria uma falha.
    scores: Object.fromEntries(keys.filter((k) => Number.isFinite(data[k])).map((k) => [k, Math.min(5, Math.max(0, data[k]))])),
    failures: (Array.isArray(data.falhas) ? data.falhas : []).map(String),
  };
}

/**
 * Compara duas versões às cegas. A mesma dupla é julgada nas duas ordens: se a escolha muda quando a ordem muda,
 * o juiz estava escolhendo a posição e o resultado é empate.
 */
export async function blindPair(model: Model, scenario: Scenario, a: TurnResult[], b: TurnResult[]): Promise<'a' | 'b' | 'empate'> {
  const ask = async (first: TurnResult[], second: TurnResult[]): Promise<string> => {
    const res = await model.provider.generate({
      temperature: 0,
      maxTokens: 160,
      schema: { type: 'object', properties: { motivo: { type: 'string' }, melhor: { type: 'string', enum: ['1', '2', 'empate'] } }, required: ['motivo', 'melhor'] },
      messages: [
        { role: 'system', content: 'Dois mestres de RPG conduziram a mesma situação. Diga com qual os jogadores gostariam mais de continuar jogando: respeita o que eles decidiram, reage ao que fizeram, NPCs com personalidade, cena viva e clara. Tamanho não é qualidade. Responda em JSON.' },
        { role: 'user', content: `SITUAÇÃO: ${scenario.brief}\n\n=== MESTRE 1 ===\n${story(first)}\n\n=== MESTRE 2 ===\n${story(second)}` },
      ],
    });
    return String(read(res.text).melhor ?? '');
  };
  const straight = await ask(a, b);
  const swapped = await ask(b, a);
  if (straight === '1' && swapped === '2') return 'a';
  if (straight === '2' && swapped === '1') return 'b';
  return 'empate';
}
