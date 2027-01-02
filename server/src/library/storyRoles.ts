import { readRoles, roleParts, type InventoryItem, type StoryHero, type StoryRoles } from '@rpg/shared';
import type { AIOrchestrator } from '../ai/orchestrator.js';
import type { GameDatabase } from '../db/database.js';

export interface RolesRequest {
  title: string;
  /** Gênero e tom, como aparecem para a mesa. */
  theme: string;
  premise: string;
  heroes?: StoryHero[];
}

/** O papel de cada classe no grupo, sem época nem mundo. */
const JOBS: Record<string, string> = {
  vanguard: 'força e resistência: luta de perto e protege os outros',
  infiltrator: 'agilidade e discrição: entra sem ser visto, abre o que está fechado, acerta pontos fracos',
  mystic: 'mente e percepção: resolve pelo conhecimento ou pelo dom que existir neste mundo, à distância',
  guardian: 'cuidado e liderança: trata feridas, acalma e defende o grupo',
};

const itemPart = (i: InventoryItem): string => {
  if (i.type === 'weapon') return `${i.quantity > 1 ? `par de ${/9m/.test(i.range ?? '') ? 'armas leves ou objetos que também se arremessam' : 'armas leves'}` : 'arma ou objeto de mão que fere de perto, nunca de tiro'}`;
  if (i.type === 'armor') return (i.defenseBonus ?? 0) > 1 ? 'roupa ou proteção de corpo resistente' : 'roupa leve';
  if (i.type === 'consumable') return 'algo de uso único que recupera vida';
  return { 'it-gazua': 'ferramenta para abrir fechaduras', 'it-kit-socorro': 'material de primeiros socorros' }[i.id] ?? 'caderno, livro ou aparelho com anotações e estudos';
};

const SYSTEM = `Você dá nome às classes de personagem de uma história de RPG, em Português (Brasil). Os números já existem; faltam os nomes.
- Tudo precisa existir na época, no lugar e no mundo desta história. Magia, tecnologia e armas só as que o resumo permite.
- Nome de classe: a ocupação ou o tipo de pessoa que se encontraria ali, de 1 a 3 palavras, que sirva a qualquer gênero quando der. Combine com os personagens prontos que usam a classe.
- Frase: o que a pessoa faz bem, até 12 palavras, sem números.
- Habilidades e itens: de 1 a 4 palavras, coerentes com o que a peça faz. Itens são objetos comuns naquele mundo.
- Nenhum nome se repete em toda a resposta.
Responda APENAS com JSON compacto, com as chaves pedidas: {"classe":{"nome":"","frase":"","h1":"","h2":"",...,"i1":"","i2":"","i3":""}}`;

/** Pede à IA os nomes das classes para esta história. Sem IA ou com resposta ruim, devolve undefined. */
export async function inventRoles(db: GameDatabase, ai: AIOrchestrator | undefined, story: RolesRequest): Promise<StoryRoles | undefined> {
  if (!ai) return undefined;
  const parts = roleParts();
  const sheet = parts.map((p) => {
    const heroes = (story.heroes ?? []).filter((h) => h.archetypeId === p.id).map((h) => `${h.name} (${h.hook})`);
    return [
      `"${p.id}": ${JOBS[p.id]}${heroes.length ? `. Personagens: ${heroes.join('; ')}` : ''}`,
      ...p.abilities.map((rule, i) => `  h${i + 1}: ${rule}`),
      ...p.items.map((item, i) => `  i${i + 1}: ${itemPart(item)}`),
    ].join('\n');
  });
  try {
    const { provider, providerName } = ai.resolveProvider();
    if (providerName === 'mock') return undefined;
    const cfg = db.getInternalAIConfig();
    const res = await provider.generate({
      model: cfg.fastModel || cfg.masterModel,
      temperature: 0.6,
      signal: AbortSignal.timeout(30_000),
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: `História: ${story.title}\nTema: ${story.theme}\nResumo: ${story.premise}\n\nClasses e peças:\n${sheet.join('\n')}` },
      ],
    });
    const given = JSON.parse(res.text.match(/\{[\s\S]*\}/)?.[0] ?? '') as Record<string, Record<string, unknown> | undefined>;
    const names = (from: Record<string, unknown> | undefined, letter: string, count: number) => Array.from({ length: count }, (_, i) => from?.[`${letter}${i + 1}`]);
    return readRoles(
      Object.fromEntries(
        parts.map((p) => {
          const r = given[p.id];
          return [p.id, { name: r?.nome, tagline: r?.frase, abilities: names(r, 'h', p.abilities.length), items: names(r, 'i', p.items.length) }];
        })
      )
    );
  } catch (err) {
    console.warn('[Classes da história] A IA não respondeu a tempo ou em formato válido:', err instanceof Error ? err.message : err);
    return undefined;
  }
}
