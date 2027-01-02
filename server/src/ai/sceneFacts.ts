import type { Character, NPCEntity } from '@rpg/shared';
import { activeConditions } from '@rpg/shared';
import { findByName, normalizeText } from '../engine/transactions.js';
import { contentStems } from './lexicon.js';
import { sentences } from './secrets.js';
import type { ToolExecutionRecord } from './tools.js';

/**
 * O que a cena afirma, lido por outra IA e confrontado com o estado oficial. A leitura diz quem agiu, e o que usou; quem diz se isso pode ser verdade é o servidor, comparando com fichas e NPCs.
 * Não há verbo, magia nem objeto conhecido de antemão: vale para qualquer palavra e qualquer mundo.
 */
export interface SceneFacts {
  actors: Array<{ name: string; evidence: string }>;
  /** A cena mandou alguém rolar um dado. Se a rolagem não existe, o servidor a abre. */
  rolls: Array<{ character: string; reason: string; attribute?: string; dc: number; evidence: string }>;
  uses: Array<{ character: string; name: string; kind: 'item' | 'ability'; evidence: string }>;
  /** A cena já contou o que um dado ainda vai decidir. */
  early?: Array<{ character: string; evidence: string }>;
}

export const SCENE_FACTS_SCHEMA = {
  actors: {
    type: 'array',
    description: 'Só quem está em NÃO PODEM AGIR e mesmo assim aparece na narração agindo. Quase sempre vazio.',
    items: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        evidence: { type: 'string', description: 'Trecho de até 10 palavras copiado literalmente da narração.' },
        what: {
          type: 'string',
          enum: ['fala', 'faz_algo', 'parado_ou_sem_reagir', 'sofre_algo', 'so_citado'],
          description: 'O que o trecho mostra: fala ou faz_algo (até um gesto ou olhar) é agir. Corpo imóvel, golpe sofrido, lembrança ou citação não é.',
        },
      },
      required: ['name', 'evidence', 'what'],
    },
  },
  rolls: {
    type: 'array',
    description: 'Teste de dado que a narração pede a um personagem (role, faça um teste). Quase sempre vazio.',
    items: {
      type: 'object',
      properties: {
        character: { type: 'string' },
        reason: { type: 'string', description: 'O que o teste decide, em poucas palavras.' },
        attribute: { type: 'string', enum: ['FOR', 'DES', 'CON', 'INT', 'SAB', 'CAR'] },
        dc: { type: 'number', description: '10 fácil, 13 normal, 16 difícil, 19 heroico.' },
        evidence: { type: 'string', description: 'Trecho copiado literalmente da narração.' },
      },
      required: ['character', 'reason', 'evidence'],
    },
  },
  early: {
    type: 'array',
    description: 'Só para DADOS AINDA NÃO ROLADOS: trechos em que a narração já conta que a tentativa deu certo ou errado, ou o que ela rendeu. Começar a tentar não conta. Quase sempre vazio.',
    items: {
      type: 'object',
      properties: { character: { type: 'string', description: 'Quem ainda vai rolar.' }, evidence: { type: 'string', description: 'Trecho de até 10 palavras copiado literalmente da narração.' } },
      required: ['character', 'evidence'],
    },
  },
  uses: {
    type: 'array',
    description: 'Item da própria mochila ou habilidade, magia ou poder que um personagem de jogador usa na narração. Não liste objetos do cenário.',
    items: {
      type: 'object',
      properties: { character: { type: 'string' }, name: { type: 'string' }, kind: { type: 'string', enum: ['item', 'ability'] }, evidence: { type: 'string' } },
      required: ['character', 'name', 'kind', 'evidence'],
    },
  },
};

const rows = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object') : []);
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** A prova precisa estar no texto: impede que a conferência invente um fato não narrado. */
export function isGrounded(evidence: string, narration: string): boolean {
  const quote = normalizeText(evidence);
  if (!quote) return false;
  const text = normalizeText(narration);
  if (text.includes(quote)) return true;
  const words = quote.split(' ').filter((w) => w.length > 3);
  const present = new Set(text.split(' '));
  return words.length >= 3 && words.filter((w) => present.has(w)).length / words.length >= 0.8;
}

/** undefined quando a IA não fez esta leitura: aí o servidor usa a conferência de reserva. */
export function readSceneFacts(payload: Record<string, unknown> | undefined, narration: string): SceneFacts | undefined {
  if (!payload || !Array.isArray(payload.actors)) return undefined;
  const grounded = (r: Record<string, unknown>) => isGrounded(text(r.evidence), narration);
  return {
    actors: rows(payload.actors).filter((r) => !['parado_ou_sem_reagir', 'sofre_algo', 'so_citado'].includes(text(r.what))).filter(grounded).map((r) => ({ name: text(r.name), evidence: text(r.evidence) })).filter((r) => r.name),
    rolls: rows(payload.rolls)
      .filter(grounded)
      .map((r) => ({ character: text(r.character), reason: text(r.reason).slice(0, 80) || 'Teste', attribute: text(r.attribute) || undefined, dc: Math.max(8, Math.min(22, Number(r.dc) || 13)), evidence: text(r.evidence) }))
      .filter((r) => r.character),
    uses: rows(payload.uses)
      .filter(grounded)
      .map((r) => ({ character: text(r.character), name: text(r.name), kind: r.kind === 'ability' ? ('ability' as const) : ('item' as const), evidence: text(r.evidence) }))
      .filter((r) => r.character && r.name),
    early: rows(payload.early).filter(grounded).map((r) => ({ character: text(r.character), evidence: text(r.evidence) })),
  };
}

const pick = <T extends { name: string }>(list: T[], name: string): T | undefined => {
  const found = findByName(list, name);
  return found.status === 'found' ? found.entry : undefined;
};
/** "Poção" e "Poção de Cura Menor" são a mesma coisa. */
const sameThing = (a: string, b: string) => {
  const [x, y] = [` ${normalizeText(a)} `, ` ${normalizeText(b)} `];
  return x.trim() !== '' && y.trim() !== '' && (x.includes(y) || y.includes(x));
};

export interface FactProblem {
  kind: 'state' | 'npcContinuity' | 'resourceIntegrity' | 'agency';
  text: string;
  sentence?: string;
}

/** Confronta o que a cena afirma com o que o servidor sabe. */
export function confrontFacts(
  facts: SceneFacts,
  state: {
    narration: string;
    characters: Character[];
    npcs: NPCEntity[];
    /** Quem está na mesa e não declarou nada nesta rodada. */
    silent: string[];
    executions: ToolExecutionRecord[];
    /** Golpes e habilidades que o jogador já pagou ao rolar o dado. */
    rolled: string[];
    /** Quem ainda tem um dado para rolar. */
    waiting?: string[];
    /** O que os jogadores disseram que fariam. */
    declared?: string[];
  }
): FactProblem[] {
  const out: FactProblem[] = [];
  const sentenceOf = (evidence: string) => {
    const quote = normalizeText(evidence);
    return sentences(state.narration).find((s) => normalizeText(s).includes(quote) || quote.includes(normalizeText(s)));
  };
  for (const a of facts.actors) {
    const hero = pick(state.characters, a.name);
    if (!hero) {
      const npc = pick(state.npcs, a.name);
      if (npc?.status === 'dead') out.push({ kind: 'npcContinuity', text: `${npc.name} está morto e não pode agir nem falar: "${a.evidence}".`, sentence: sentenceOf(a.evidence) });
      continue;
    }
    const stuck = activeConditions(hero).filter((c) => c.cannotAct).map((c) => c.name);
    if (stuck.length > 0) out.push({ kind: 'state', text: `${hero.name} está ${stuck.join(', ')} e não pode agir: "${a.evidence}".`, sentence: sentenceOf(a.evidence) });
    else if (state.silent.includes(hero.name)) {
      const sentence = sentenceOf(a.evidence);
      if (!sentence?.trim().endsWith('?')) out.push({ kind: 'agency', text: `${hero.name} não declarou nada nesta rodada e a narração o fez agir: "${a.evidence}". Retire essa parte.`, sentence });
    }
  }
  for (const e of facts.early ?? []) {
    const hero = pick(state.characters, e.character);
    // Metade das ideias já estava na fala do jogador: é a tentativa, não o resultado.
    const own = contentStems(hero?.name ?? '');
    const ideas = [...contentStems(e.evidence)].filter((w) => !own.has(w));
    const said = contentStems((state.declared ?? []).join(' '));
    if (ideas.length === 0 || ideas.filter((w) => said.has(w)).length / ideas.length >= 0.5) continue;
    if (hero && state.waiting?.includes(hero.name)) out.push({ kind: 'state', text: `${hero.name} ainda vai rolar o dado, e a cena já conta o resultado: "${e.evidence}". Pare na tentativa.`, sentence: sentenceOf(e.evidence) });
  }
  const settled = state.executions.filter((e) => e.committed);
  const mentions = (name: string) => settled.some((e) => sameThing(e.output, name) || sameThing(JSON.stringify(e.args), name));
  for (const u of facts.uses) {
    const hero = pick(state.characters, u.character);
    if (!hero || mentions(u.name)) continue;
    if (u.kind === 'item') {
      if (!hero.inventory.some((i) => sameThing(i.name, u.name))) out.push({ kind: 'resourceIntegrity', text: `${hero.name} não tem "${u.name}" na ficha: "${u.evidence}".` });
      continue;
    }
    const ability = hero.abilities.find((x) => sameThing(x.name, u.name));
    if (!ability) out.push({ kind: 'resourceIntegrity', text: `${hero.name} não tem a habilidade "${u.name}": "${u.evidence}".` });
    else if (ability.costPE > 0 && !state.rolled.some((r) => sameThing(r, ability.name))) {
      out.push({ kind: 'resourceIntegrity', text: `${hero.name} usou ${ability.name}, que custa ${ability.costPE} PE, sem gastar energia: "${u.evidence}".` });
    }
  }
  return out;
}

/** Depois de cortar ou trocar frases, só vale o que ainda está escrito. */
export function factsIn(facts: SceneFacts, narration: string): SceneFacts {
  const still = <T extends { evidence: string }>(list: T[]) => list.filter((f) => isGrounded(f.evidence, narration));
  return { actors: still(facts.actors), uses: still(facts.uses), rolls: still(facts.rolls), early: still(facts.early ?? []) };
}
