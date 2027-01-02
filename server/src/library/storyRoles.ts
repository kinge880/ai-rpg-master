import { abilityEffect, abilityReach, readRoles, roleParts, type Ability, type InventoryItem, type StoryHero, type StoryRoles } from '@rpg/shared';
import type { AIOrchestrator } from '../ai/orchestrator.js';
import type { AIToolDefinition } from '../ai/types.js';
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

/** A peça dita pela intenção, sem número: descrição de regra no pedido volta copiada no lugar do nome. */
function abilityPart(a: Ability): string {
  const effect = abilityEffect(a);
  if (!effect) {
    const far = abilityReach(a) > 1;
    const strong = /^[23]d/.test(a.damageDice ?? '');
    return `ataque ${strong ? 'mais forte de todos' : 'comum'}, ${far ? 'feito de longe' : 'feito de perto'}`;
  }
  const near = effect.reach <= 1;
  return {
    heal: near ? 'tratar a ferida de alguém próximo' : 'tratar a ferida de alguém que está longe',
    guard: effect.reach ? 'proteger ou encorajar um companheiro' : 'proteger a si mesmo ou manter a calma',
    fear: 'intimidar os inimigos em volta',
    expose: near ? 'enganar um inimigo ao lado' : 'descobrir a fraqueza de alguém',
    step: 'mudar de lugar depressa, sem ser parado',
  }[effect.kind];
}

const itemPart = (i: InventoryItem): string => {
  if (i.type === 'weapon') return i.quantity > 1 ? 'par de objetos leves que cortam e se arremessam' : 'arma ou objeto de mão que fere de perto, nunca de tiro';
  if (i.type === 'armor') return (i.defenseBonus ?? 0) > 1 ? 'roupa ou proteção de corpo resistente' : 'roupa leve';
  if (i.type === 'consumable') return 'algo de uso único que recupera as forças';
  return { 'it-gazua': 'ferramenta para abrir fechaduras', 'it-kit-socorro': 'estojo para tratar quem se feriu' }[i.id] ?? 'caderno, livro ou aparelho com anotações e estudos';
};

interface Piece {
  role: string;
  key: string;
  /** O que a peça é. Vai no pedido e serve para reconhecer uma cópia. */
  about: string;
}

const PIECES: Piece[] = roleParts().flatMap((p) => [
  { role: p.id, key: 'nome', about: `nome da classe: ${JOBS[p.id]}` },
  { role: p.id, key: 'frase', about: 'o que essa pessoa faz bem, em até 12 palavras' },
  ...p.abilities.map((a, i) => ({ role: p.id, key: `h${i + 1}`, about: abilityPart(a) })),
  ...p.items.map((item, i) => ({ role: p.id, key: `i${i + 1}`, about: itemPart(item) })),
]);

const TOOL = 'name_roles';
/** As chaves são as do jogo e só as que faltam: o modelo não tem formato para inventar. */
const toolFor = (pieces: Piece[]): AIToolDefinition => {
  const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
  const ids = [...new Set(pieces.map((p) => p.role))];
  return {
    name: TOOL,
    description: 'Registra os nomes das classes, das habilidades e dos itens desta história.',
    parameters: object(
      Object.fromEntries(
        ids.map((id) => [id, object(Object.fromEntries(pieces.filter((p) => p.role === id).map((p) => [p.key, { type: 'string', description: `${p.key === 'frase' ? 'Frase' : 'Nome próprio'} para: ${p.about}` }])))])
      )
    ),
  };
};

const SYSTEM = `Você dá nome às classes de personagem de uma história de RPG, em Português (Brasil).
- Tudo precisa existir na época, no lugar e no mundo desta história. Magia, tecnologia e armas só as que o resumo permite.
- nome: a ocupação ou o tipo de pessoa que se encontraria ali, de 1 a 3 palavras, que sirva a qualquer gênero quando der. Combine com os personagens prontos que usam a classe.
- frase: o que a pessoa faz bem, até 12 palavras, sem números.
- h1 a h9 são golpes e truques; i1 a i3 são objetos comuns naquele mundo. Cada um recebe um título de 1 a 4 palavras, com inicial maiúscula e sem números.
- O pedido diz para que serve cada peça. Título não é explicação: nunca repita as palavras do pedido.
- Nenhum título se repete.
Responda somente chamando ${TOOL}, com todas as chaves.`;

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const words = (s: string) => plain(s).match(/[a-z]+/g) ?? [];

/** O modelo devolveu a explicação da peça em vez de um nome para ela. */
export function echoes(name: string, about: string): boolean {
  const said = words(name);
  const asked = new Set(words(about));
  const same = said.filter((w) => asked.has(w)).length;
  return plain(name) === plain(about) || (said.length >= 3 && same / said.length >= 0.7);
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** As classes, estejam na raiz ou embrulhadas em outra chave. */
function findRoles(value: unknown, depth = 2): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  if (Object.keys(JOBS).some((id) => isRecord(value[id]))) return value;
  if (depth === 0) return undefined;
  for (const inner of Object.values(value)) {
    const found = findRoles(inner, depth - 1);
    if (found) return found;
  }
  return undefined;
}

function parseText(text: string): unknown {
  try {
    return JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? '');
  } catch {
    return undefined;
  }
}

const idOf = (p: Piece) => `${p.role}.${p.key}`;

/** Guarda em `named` só os nomes que servem. */
function collect(answer: unknown, pieces: Piece[], named: Map<string, string>): void {
  const roles = findRoles(answer);
  for (const p of pieces) {
    const role = roles?.[p.role];
    const raw = isRecord(role) ? role[p.key] : undefined;
    const name = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
    const limit = p.key === 'frase' ? 120 : 40;
    if (name.length < 2 || name.length > limit || /\d/.test(name) || echoes(name, p.key === 'frase' ? JOBS[p.role] : p.about)) continue;
    if (p.key !== 'frase' && [...named.values()].some((n) => plain(n) === plain(name))) continue;
    named.set(idOf(p), name[0].toUpperCase() + name.slice(1));
  }
}

/** Pede à IA os nomes das classes para esta história. Sem IA ou com alguma classe sem nome, devolve undefined. */
export async function inventRoles(db: GameDatabase, ai: AIOrchestrator | undefined, story: RolesRequest): Promise<StoryRoles | undefined> {
  if (!ai) return undefined;
  const named = new Map<string, string>();
  const missing = () => PIECES.filter((p) => !named.has(idOf(p)));
  const about = (pieces: Piece[]) =>
    Object.keys(JOBS)
      .filter((id) => pieces.some((p) => p.role === id))
      .map((id) => {
        const heroes = (story.heroes ?? []).filter((h) => h.archetypeId === id).map((h) => `${h.name} (${h.hook})`);
        const known = named.get(`${id}.nome`);
        return [
          `${id}: ${JOBS[id]}${known ? `. Já se chama ${known}` : ''}${heroes.length ? `. Personagens: ${heroes.join('; ')}` : ''}`,
          ...pieces.filter((p) => p.role === id && !['nome', 'frase'].includes(p.key)).map((p) => `  ${p.key}: ${p.about}`),
        ].join('\n');
      })
      .join('\n');
  let trouble = '';
  try {
    const { provider, providerName } = ai.resolveProvider();
    if (providerName === 'mock') return undefined;
    const cfg = db.getInternalAIConfig();
    const signal = AbortSignal.timeout(45_000);
    // A segunda vez pede só o que faltou ou veio sem servir.
    for (let attempt = 0; attempt < 2 && missing().length > 0; attempt++) {
      const pieces = missing();
      const taken = [...named].filter(([id]) => !id.endsWith('.frase')).map(([, name]) => name);
      const res = await provider.generate({
        // Roda uma vez por história, e escrever bem importa mais do que responder logo.
        model: cfg.masterModel || cfg.fastModel,
        temperature: 0.6,
        maxTokens: 4000,
        signal,
        tools: [toolFor(pieces)],
        toolChoice: TOOL,
        messages: [
          { role: 'system', content: SYSTEM },
          {
            role: 'user',
            content: `História: ${story.title}\nTema: ${story.theme}\nResumo: ${story.premise}\n\nClasses e peças:\n${about(pieces)}${taken.length ? `\n\nTítulos já usados, que não podem voltar: ${taken.join(', ')}` : ''}`,
          },
        ],
      });
      collect(res.toolCalls.find((c) => c.name === TOOL)?.arguments, pieces, named);
      collect(parseText(res.text), missing(), named);
    }
  } catch (err) {
    trouble = err instanceof Error ? err.message : String(err);
  }
  const left = missing();
  if (left.length > 0) {
    console.warn(`[Classes da história] "${story.title}": ${left.length} de ${PIECES.length} nomes ficaram sem resposta que sirva (${left.slice(0, 6).map(idOf).join(', ')}${left.length > 6 ? '…' : ''}).${trouble ? ` ${trouble}` : ''}`);
  }
  return readRoles(
    Object.fromEntries(
      roleParts().map((p) => {
        const get = (key: string) => named.get(`${p.id}.${key}`);
        return [p.id, { name: get('nome'), tagline: get('frase'), abilities: p.abilities.map((_, i) => get(`h${i + 1}`)), items: p.items.map((_, i) => get(`i${i + 1}`)) }];
      })
    )
  );
}
