import type { Character, NPCEntity } from '@rpg/shared';
import { findByName } from '../engine/transactions.js';
import { contentStems, contentWords, stem } from './lexicon.js';
import type { AIGenerateResult, AIMessage, AIToolDefinition } from './types.js';

const KINDS = ['faz', 'vai', 'ataca', 'procura', 'so_fala', 'pergunta', 'pensa', 'ameaca', 'desiste'];

/**
 * O árbitro lê o que cada jogador fez e responde, pelo bom senso, o que isso causa a quem fez e se depende de dado.
 * Roda junto com a direção da cena, antes da narração, e só preenche o que o Mestre deixou sem registrar.
 * Não conhece verbo, lugar nem objeto de antemão: serve para qualquer ação. Números e fichas continuam com o servidor.
 */
export const ARBITER_TOOL: AIToolDefinition = {
  name: 'judge_actions',
  description: 'Uma entrada para cada ação.',
  parameters: {
    type: 'object',
    properties: {
      actions: {
        type: 'array',
        items: {
          type: 'object',
          // As letras mantêm a ordem do raciocínio em modelos que devolvem os campos em ordem alfabética.
          properties: {
            a_character: { type: 'string', description: 'Quem age.' },
            b_kind: { type: 'string', enum: KINDS, description: 'faz: a pessoa age de fato, agora: mexe, usa, paga, entrega. vai: o que faz é ir a outro lugar: anda, desce, entra, volta. ataca: golpeia ou atira em outra pessoa ou criatura, agora, para ferir. Segurar, empurrar, arrombar, golpear um objeto e jogar algo fora é faz. procura: examina, lê, segue, escuta, revista ou paga para descobrir algo. pergunta e pensa: nada acontece ainda.' },
            c_body: { type: 'string', description: 'O que acontece com o corpo de quem faz. Até 6 palavras.' },
            d_harm: { type: 'string', enum: ['none', 'minor', 'moderate', 'severe', 'deadly'], description: 'Gravidade do ferimento de quem faz.' },
            e_fall_meters: { type: 'number', description: 'Metros que o corpo de QUEM FAZ cai. Queda de outra pessoa não conta. 0 se não há, ou se corda, água ou magia segura.' },
            f_gold_spent: { type: 'number', description: 'Quantas moedas o jogador disse que entrega agora. 0 se não disse quantas, ou se ainda está negociando.' },
            g_item_lost: { type: 'string', description: 'Item próprio que não está mais com a pessoa depois disto: largado, jogado, entregue, escondido, gasto ou quebrado. Usar uma arma ou ferramenta não a gasta. Vazio se nenhum.' },
            g_item_to: { type: 'string', description: 'Quem fica com esse item, pelo nome. "ninguém" se ele acaba, quebra ou se perde.' },
            g_item_to_is: { type: 'string', enum: ['pessoa', 'lugar', 'ninguem'], description: 'O que é quem fica com o item. Largado no chão, jogado no mar ou escondido: lugar.' },
            h_opposed: { type: 'string', description: 'Em um ataque, o inimigo golpeado, com o nome igual ao da lista NA LUTA; vazio se o jogador não disse quem. No resto, quem ou o que resiste a esta ação, se o resultado é incerto: a pessoa segurada, empurrada ou convencida, a porta trancada. Vazio se nada resiste.' },
            h_opposed_is: { type: 'string', enum: ['pessoa_ou_criatura', 'coisa', 'nada'], description: 'O que é aquilo que a pessoa golpeia ou enfrenta. Porta, parede, corda e fechadura são coisa, mesmo que a fala diga atacar.' },
            i_attribute: { type: 'string', enum: ['FOR', 'DES', 'CON', 'INT', 'SAB', 'CAR'], description: 'O que decide o resultado, se alguém resiste.' },
            k_can_fail: { type: 'boolean', description: 'false se qualquer pessoa consegue, como pagar, avisar, esperar, entregar, jogar fora, passar por porta aberta. true se pode dar errado.' },
            j_difficulty: { type: 'number', description: '10 fácil, 13 normal, 16 difícil, 19 heroico.' },
          },
          required: ['a_character', 'b_kind', 'c_body', 'd_harm', 'e_fall_meters', 'f_gold_spent', 'g_item_lost', 'g_item_to_is', 'h_opposed', 'h_opposed_is'],
        },
      },
    },
    required: ['actions'],
  },
};

const HERE = 'continua_por_aqui';
/** Quando a fala cita outro lugar conhecido, o árbitro também diz onde a pessoa termina: é a segunda leitura da mesma fala, e não vê o roteiro. */
export const arbiterTool = (places: string[]): AIToolDefinition => {
  if (places.length === 0) return ARBITER_TOOL;
  const tool = structuredClone(ARBITER_TOOL) as unknown as { parameters: { properties: { actions: { items: { properties: Record<string, unknown>; required: string[] } } } } };
  const row = tool.parameters.properties.actions.items;
  row.properties = { ...row.properties, c_ends_at: { type: 'string', enum: [HERE, ...places], description: `Onde a pessoa quer estar quando a ação acabar, só pelo que ela disse. ${HERE}: anda por perto, olha para o outro lugar ou só fala dele.` } };
  row.required = [...row.required, 'c_ends_at'];
  return tool as unknown as AIToolDefinition;
};
/** Onde cada um termina, pela leitura do árbitro. Vazio: continua onde está. Quem ele não leu não aparece. */
export const parseEnds = (res: AIGenerateResult, characters: Character[], places: string[]): Array<{ who: string; at: string }> => {
  const raw = res.toolCalls.find((t) => t.name === ARBITER_TOOL.name)?.arguments?.actions;
  return (Array.isArray(raw) ? raw : []).flatMap((r: Record<string, unknown>) => {
    const found = findByName(characters, str(r?.a_character));
    const said = str(r?.c_ends_at);
    return found.status === 'found' && (said === HERE || places.includes(said)) ? [{ who: found.entry.name, at: said === HERE ? '' : said }] : [];
  });
};

const SYSTEM = `Você é o árbitro de uma mesa de RPG. Leia a ação de cada jogador e diga o que ela causa no mundo real a quem a faz. Não conte história.
- Corpo humano comum: fogo queima, queda quebra, lâmina corta, veneno adoece, gelo congela. Coragem não protege. Poder ou equipamento da ficha pode proteger.
- Plano, pergunta, ameaça, hipótese e desistência não são feitos.
Responda chamando ${ARBITER_TOOL.name}.`;

export interface Ruling {
  character: string;
  harm?: 'minor' | 'moderate' | 'severe' | 'deadly';
  fallMeters?: number;
  goldSpent: number;
  itemLost?: string;
  /** Colega que recebe o item. */
  itemTo?: string;
  /** O item foi oferecido a alguém do mundo, que pode não querer. */
  offersItem?: boolean;
  /** Pode dar errado. */
  canFail?: boolean;
  /** O que resiste é um objeto: nunca vira inimigo. */
  thing?: boolean;
  /** Alguém resiste: o resultado é do dado. */
  opposed?: string;
  /** Só examina ou procura. */
  seeks?: boolean;
  /** Vai a outro lugar. */
  goes?: boolean;
  /** O que o corpo faz, quando a ação não é ir a outro lugar. */
  acts?: string;
  /** É um golpe, mesmo que contra uma coisa. */
  strikes?: boolean;
  /** A ação tenta ferir alguém: nunca se resolve sem dado. */
  attacks?: string;
  attribute?: string;
  dc: number;
}

/** Fora da lista ("segurar", "empurrar"), a IA escreveu o próprio verbo: a pessoa age. */
const kindOf = (r: Record<string, unknown>): string => (KINDS.includes(str(r.b_kind)) || !str(r.b_kind) ? str(r.b_kind).replace('vai', 'faz') : 'faz');
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const named = (v: unknown) => (/\p{L}{3,}/u.test(str(v)) && !/^(?:nenhum|ningu|none|n\/a|vazio|nada)/i.test(str(v)) ? str(v) : undefined);

/** "coisa" e "pessoa_ou_criatura" são o tipo repetido no lugar do nome: não dizem quem é. */
const opponent = (r: Record<string, unknown>) => (['coisa', 'pessoa_ou_criatura', 'nada'].includes(str(r.h_opposed)) ? undefined : named(r.h_opposed));

/** Uma pergunta só, para quando o árbitro viu um ataque e não soube dizer contra o quê: sem isto, a porta virava inimigo. */
export const TARGET_TOOL: AIToolDefinition = {
  name: 'judge_targets',
  description: 'Uma entrada para cada golpe.',
  parameters: {
    type: 'object',
    properties: {
      blows: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            a_character: { type: 'string', description: 'Quem golpeia.' },
            b_target: { type: 'string', description: 'O que a fala diz que é golpeado, com as palavras dela.' },
            c_alive: { type: 'string', enum: ['ser_vivo_ou_criatura', 'objeto_ou_construcao'], description: 'Porta, parede, baú, corda e estátua parada são objeto_ou_construcao. Inimigo, ameaça, guarda, fera e fantasma são ser_vivo_ou_criatura.' },
          },
          required: ['a_character', 'b_target', 'c_alive'],
        },
      },
    },
    required: ['blows'],
  },
};
export const buildTargetMessages = (blows: Action[]): AIMessage[] => [
  { role: 'system', content: `Diga o que cada golpe acerta. Responda chamando ${TARGET_TOOL.name}.` },
  { role: 'user', content: `GOLPES\n${blows.map((a) => `- ${a.actor}: ${a.text}`).join('\n')}` },
];
const entriesOf = (res: AIGenerateResult): Array<Record<string, unknown>> => {
  const raw = res.toolCalls.find((t) => t.name === ARBITER_TOOL.name)?.arguments?.actions;
  return Array.isArray(raw) ? raw.filter((r) => r && typeof r === 'object') : [];
};
/** Golpe sem tipo de alvo: o árbitro disse "ataca" e, ao mesmo tempo, que nada é golpeado, ou que a pessoa golpeia a si mesma. */
const untyped = (r: Record<string, unknown>) => r.b_kind === 'ataca' && (r.h_opposed_is === 'nada' || hitsSelf(r));
const hitsSelf = (r: Record<string, unknown>) => Boolean(str(r.h_opposed)) && findByName([{ name: str(r.a_character) }], str(r.h_opposed)).status === 'found';
export const untypedBlows = (res: AIGenerateResult, actions: Action[]): Action[] => {
  const who = entriesOf(res).filter(untyped).map((r) => findByName(actions.map((a) => ({ name: a.actor })), str(r.a_character)));
  return actions.filter((a) => who.some((w) => w.status === 'found' && w.entry.name === a.actor));
};
/** Devolve a leitura do árbitro com o tipo que faltava. */
export function withTargets(res: AIGenerateResult, types: Map<string, boolean>): AIGenerateResult {
  const things = [...types].filter(([, thing]) => thing).map(([name]) => ({ name }));
  const actions = entriesOf(res).map((r) => (untyped(r) ? { ...r, ...(hitsSelf(r) ? { h_opposed: '' } : {}), h_opposed_is: findByName(things, str(r.a_character)).status === 'found' ? 'coisa' : 'nada' } : r));
  return { ...res, toolCalls: res.toolCalls.map((t) => (t.name === ARBITER_TOOL.name ? { ...t, arguments: { ...t.arguments, actions } } : t)) };
}

/** Quem já luta, ou age na cena, é criatura, mesmo feito de pedra: o golpe contra ele não é um teste contra um objeto. */
export function withCreatures(res: AIGenerateResult, actions: Action[], creatures: string[]): AIGenerateResult {
  const heads = creatures.map((name) => ({ name, head: [...contentStems(name)][0] })).filter((c) => c.head);
  if (heads.length === 0) return res;
  const row = (r: Record<string, unknown>) => {
    if (r.b_kind !== 'ataca' || r.h_opposed_is !== 'coisa') return r;
    const said = contentStems(str(r.h_opposed) || actions.filter((a) => findByName([{ name: a.actor }], str(r.a_character)).status === 'found').map((a) => a.text).join(' '));
    const hit = heads.find((c) => said.has(c.head));
    return hit ? { ...r, h_opposed: hit.name, h_opposed_is: 'pessoa_ou_criatura' } : r;
  };
  return { ...res, toolCalls: res.toolCalls.map((t) => (t.name === ARBITER_TOOL.name ? { ...t, arguments: { ...t.arguments, actions: entriesOf(res).map(row) } } : t)) };
}

/** Quem golpeia, e se o alvo é uma coisa. */
export function parseTargets(answer: AIGenerateResult | undefined, actions: Action[]): Map<string, boolean> {
  const blows = answer?.toolCalls.find((t) => t.name === TARGET_TOOL.name)?.arguments?.blows;
  const out = new Map<string, boolean>();
  for (const b of Array.isArray(blows) ? blows : []) {
    const who = findByName(actions.map((a) => ({ name: a.actor })), str(b?.a_character));
    if (who.status === 'found' && ['objeto_ou_construcao', 'ser_vivo_ou_criatura'].includes(b.c_alive)) out.set(who.entry.name, b.c_alive === 'objeto_ou_construcao');
  }
  return out;
}

/** O jogador atacou sem dizer quem: o servidor escolhe o inimigo mais próximo. */
export const ANY_FOE = 'o inimigo mais próximo';

type Action = { actor: string; text: string };

export const buildArbiterMessages = (actions: Action[], characters: Character[], scene: string, npcs: NPCEntity[], foes: string[] = []): AIMessage[] => [
  { role: 'system', content: SYSTEM },
  {
    role: 'user',
    content: [
      `LUGAR: ${scene || 'não informado'}${npcs.length ? `\nPESSOAS CONHECIDAS: ${npcs.filter((n) => n.status !== 'dead').slice(-12).map((n) => n.name).join(', ')}` : ''}${foes.length ? `\nNA LUTA, de pé: ${foes.join(', ')}` : ''}`,
      `FICHAS\n${characters
        .filter((c) => actions.some((a) => a.actor === c.name))
        .map((c) => `- ${c.name}: ${c.gold} moedas; itens: ${c.inventory.map((i) => i.name).join(', ') || 'nenhum'}; poderes: ${c.abilities.map((a) => a.name).join(', ') || 'nenhum'}`)
        .join('\n')}`,
      `AÇÕES\n${actions.map((a) => `- ${a.actor}: ${a.text}`).join('\n')}`,
    ].join('\n\n'),
  },
];

/** Só o que foi feito de verdade, por quem agiu. undefined quando o árbitro não respondeu. */
export function parseRulings(res: AIGenerateResult, actions: Action[], characters: Character[]): Ruling[] | undefined {
  const raw = res.toolCalls.find((t) => t.name === ARBITER_TOOL.name)?.arguments?.actions;
  if (!Array.isArray(raw)) return undefined;
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return raw.flatMap((r: Record<string, unknown>): Ruling[] => {
    if (!r || typeof r !== 'object') return [];
    const found = findByName(characters, str(r.a_character));
    if (found.status !== 'found') return [];
    const mine = actions.filter((a) => a.actor === found.entry.name).map((a) => a.text).join(' ');
    // Fala que termina em pergunta é dúvida do jogador, mesmo que o árbitro a leia como feito. "Pago duas moedas. Quantos barcos
    // sumiram?" é um pagamento com uma pergunta depois: o que vem antes dela foi afirmado.
    const plain = mine.replace(/["“”][^"“”]*["“”]/g, '');
    const stated = plain.replace(/[^.!?…:;]*\?/g, '').trim();
    const pays = num(r.f_gold_spent) > 0 && /\p{L}/u.test(stated);
    if (!mine || (!['faz', 'ataca', 'procura'].includes(kindOf(r)) && !(pays && ['pergunta', 'so_fala'].includes(kindOf(r))))) return [];
    if (/\?\s*$/.test(plain) && !pays) return [];
    const item = findByName(found.entry.inventory, str(r.g_item_lost));
    const said = contentStems(mine);
    const fall = num(r.e_fall_meters);
    // Entregar a um colega não é perder. Sem resposta do árbitro, vale o único colega de quem o jogador falou.
    const mates = characters.filter((c) => c.id !== found.entry.id);
    const receiver = findByName(mates, str(r.g_item_to));
    const spoken = mates.filter((c) => [...contentStems(c.name)].some((w) => said.has(w)));
    // O mesmo se ele anotou alguém que o jogador não citou.
    const cited = [...contentStems(str(r.g_item_to))].some((w) => said.has(w));
    const itemTo = receiver.status === 'found' ? receiver.entry.name : !cited && spoken.length === 1 && !/^ningu/i.test(str(r.g_item_to)) ? spoken[0].name : undefined;
    // O ferimento de um golpe é de quem o leva, e a arma usada não se perde. Quem só examina também não gasta nada.
    // Golpe sem alvo não é golpe: quem atira a adaga no mar só fica sem ela.
    const thing = r.h_opposed_is === 'coisa';
    // Quem ataca está em um ataque mesmo sem dizer contra quem: o risco dele é do combate, nunca um ferimento à parte.
    const target = r.b_kind === 'ataca' && !thing ? opponent(r) ?? (named(r.g_item_lost) ? undefined : ANY_FOE) : undefined;
    const costs = !target;
    // Quem paga para descobrir também paga.
    const spends = costs;
    const goldSpent = spends ? Math.max(0, Math.round(num(r.f_gold_spent))) : 0;
    // Ninguém perde um item de que não falou.
    const itemLost = spends && r.b_kind !== 'procura' && item.status === 'found' && [...contentStems(item.entry.name)].some((s) => said.has(s)) ? item.entry.name : undefined;
    // Só uma pessoa pode recusar: o chão e o mar ficam com o que se larga.
    const offersItem = Boolean(itemLost) && !itemTo && (str(r.g_item_to_is) ? r.g_item_to_is === 'pessoa' : Boolean(named(r.g_item_to)));
    // Oferecer algo não machuca: o perigo que a conversa cita é de outra pessoa.
    const bodily = costs && (r.b_kind !== 'ataca' || thing) && goldSpent === 0 && !offersItem;
    const canFail = r.k_can_fail === true || r.k_can_fail === 'true';
    return [{
      character: found.entry.name,
      // Golpear um objeto é um teste: o preço de falhar é do dado, não um ferimento certo.
      harm: !bodily || (thing && r.b_kind === 'ataca') ? undefined : (['minor', 'moderate', 'severe', 'deadly'] as const).find((h) => h === r.d_harm),
      fallMeters: bodily && fall >= 3 ? Math.min(60, fall) : undefined,
      goldSpent,
      itemLost,
      itemTo,
      offersItem,
      thing,
      canFail,
      opposed: opponent(r) ?? ((canFail && bodily && kindOf(r) === 'faz') || (thing && r.b_kind === 'ataca') ? 'obstáculo' : undefined),
      seeks: r.b_kind === 'procura',
      goes: r.b_kind === 'vai',
      ...(r.b_kind === 'faz' && str(r.c_body) ? { acts: str(r.c_body) } : {}),
      strikes: r.b_kind === 'ataca',
      attacks: target,
      attribute: str(r.i_attribute) || undefined,
      dc: Math.max(8, Math.min(22, num(r.j_difficulty) || 13)),
    }];
  });
}

/**
 * Quem fez algo que qualquer pessoa consegue: não há o que o dado decidir. Procurar sempre pode falhar, e mexer com
 * alguém do mundo também, a não ser para pagar.
 */
export function parseCertain(res: AIGenerateResult, actions: Action[], characters: Character[], npcs: NPCEntity[]): string[] {
  const raw = res.toolCalls.find((t) => t.name === ARBITER_TOOL.name)?.arguments?.actions;
  return (Array.isArray(raw) ? raw : []).flatMap((r: Record<string, unknown>) => {
    if (!r || (r.k_can_fail !== false && r.k_can_fail !== 'false') || !['faz', 'ataca', 'pensa', 'so_fala'].includes(kindOf(r))) return [];
    // Quem se machuca por escolha própria não depende de quem está olhando.
    const hurtsSelf = ['minor', 'moderate', 'severe', 'deadly'].includes(String(r.d_harm)) && kindOf(r) === 'faz';
    if (named(r.h_opposed) && !hurtsSelf) return [];
    const found = findByName(characters, String(r.a_character ?? ''));
    if (found.status !== 'found') return [];
    const said = contentStems(actions.filter((a) => a.actor === found.entry.name).map((a) => a.text).join(' '));
    const withSomeone = npcs.some((n) => [...contentStems(n.name)].some((w) => said.has(w)));
    return withSomeone && !hurtsSelf && !(Number(r.f_gold_spent) > 0) ? [] : [found.entry.name];
  });
}

/** Lê no roteiro se a oferta foi aceita. Roda enquanto o narrador escreve: a cobrança espera por ela, a mesa não. */
export const OFFER_TOOL: AIToolDefinition = {
  name: 'judge_offers',
  description: 'Uma entrada para cada oferta.',
  parameters: {
    type: 'object',
    properties: {
      offers: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            a_character: { type: 'string', description: 'Quem ofereceu.' },
            b_reply: { type: 'string', description: 'O que a outra pessoa fez com a oferta, segundo a cena. Até 10 palavras.' },
            c_payment: { type: 'string', enum: ['com_a_outra_pessoa', 'com_quem_ofereceu', 'nao_mostra'], description: 'Com quem o dinheiro ou objeto oferecido está na última frase da cena. Pego com desdém, raiva ou pressa: com_a_outra_pessoa. Recusado, empurrado de volta ou devolvido: com_quem_ofereceu.' },
            c_request: { type: 'string', enum: ['atendeu', 'negou', 'ainda_nao_respondeu', 'nada_foi_pedido'], description: 'O que ela fez com o pedido que vinha junto. atendeu: vendeu, serviu, fez ou contou alguma coisa do que foi perguntado, mesmo de má vontade ou em voz baixa, com uma resposta vaga ou mandando embora depois. negou: disse não, pediu mais, e nada entregou nem contou. ainda_nao_respondeu: a cena termina sem nenhuma palavra dela sobre o que foi pedido.' },
            d_gets: { type: 'string', description: 'O que quem ofereceu recebeu em troca, só o nome. Vazio se nada.' },
            e_gets_is: { type: 'string', enum: ['objeto_na_mao', 'informacao', 'servico_ou_favor', 'lugar_ou_coisa_enorme', 'nada'], description: 'O que é aquilo que foi recebido. objeto_na_mao: dá para guardar na mochila. lugar_ou_coisa_enorme: casa, torre, navio.' },
          },
          required: ['a_character', 'b_reply', 'c_payment', 'c_request', 'd_gets', 'e_gets_is'],
        },
      },
    },
    required: ['offers'],
  },
};
export const buildOfferMessages = (offers: Action[], scene: string): AIMessage[] => [
  { role: 'system', content: `Em uma mesa de RPG, jogadores ofereceram dinheiro ou objetos. Leia a cena e diga se cada oferta listada foi aceita. Recusas de outros pedidos não contam. Responda chamando ${OFFER_TOOL.name}.` },
  { role: 'user', content: `OFERTAS\n${offers.map((o) => `- ${o.actor}: ${o.text}`).join('\n')}\n\nCENA\n${scene}` },
];
export interface OfferReplies {
  refused: string[];
  /** O objeto comprado que mudou de mãos, por quem pagou. */
  gets: Record<string, string>;
  /** Quem comprou algo que não cabe em mochila nenhuma. */
  tooBig: string[];
}
/** undefined quando não houve resposta. */
export function parseOffers(res: AIGenerateResult, characters: Character[], offers: Action[]): OfferReplies | undefined {
  const raw = res.toolCalls.find((t) => t.name === OFFER_TOOL.name)?.arguments?.offers;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: OfferReplies = { refused: [], gets: {}, tooBig: [] };
  const accepted = new Set<string>();
  for (const r of raw as Array<Record<string, unknown>>) {
    const found = findByName(characters, str(r?.a_character));
    if (found.status !== 'found') continue;
    const name = found.entry.name;
    // São duas perguntas porque uma só se confundia: quem pega as moedas e responde de má vontade aceitou.
    if (r.c_payment === 'com_quem_ofereceu' || r.c_request === 'negou' || r.c_request === 'ainda_nao_respondeu' || (r.c_payment === 'nao_mostra' && r.c_request !== 'atendeu')) out.refused.push(name);
    else if (r.c_request === 'atendeu' || r.c_request === 'nada_foi_pedido') accepted.add(name);
    if (r.e_gets_is === 'lugar_ou_coisa_enorme') out.tooBig.push(name);
    // Só vale o objeto que o jogador disse querer: o resto é a conferência quem lê no texto.
    const said = contentStems(offers.filter((o) => o.actor === name).map((o) => o.text).join(' '));
    const gets = r.e_gets_is === 'objeto_na_mao' ? named(r.d_gets) : undefined;
    if (gets && findByName(characters, gets).status === 'missing' && [...contentStems(gets)].some((w) => said.has(w))) out.gets[name] = gets.slice(0, 60);
  }
  // Duas entradas para a mesma pessoa: o pedido negado não desfaz o que foi vendido.
  return { ...out, refused: [...new Set(out.refused)].filter((n) => !accepted.has(n)) };
}

/** Quem nesta rodada tentou descobrir alguma coisa. */
export function parseSeekers(res: AIGenerateResult, characters: Character[]): string[] {
  const raw = res.toolCalls.find((t) => t.name === ARBITER_TOOL.name)?.arguments?.actions;
  return (Array.isArray(raw) ? raw : []).flatMap((r: Record<string, unknown>) => {
    const found = r && (r.b_kind === 'procura' || r.b_kind === 'pergunta') ? findByName(characters, String(r.a_character ?? '')) : undefined;
    return found?.status === 'found' ? [found.entry.name] : [];
  });
}

/** O que cada fala traz do passado e o que deixa para o futuro. Pergunta à parte: junto das regras, a IA esquecia de responder e o árbitro demorava mais. */
export const MEMORY_TOOL: AIToolDefinition = {
  name: 'read_memories',
  description: 'Uma entrada para cada fala.',
  parameters: {
    type: 'object',
    properties: {
      speeches: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            a_character: { type: 'string', description: 'Quem fala.' },
            b_old_thing: { type: 'string', description: 'Só o nome do objeto que a fala trata como já sendo da pessoa: que ela ganhou, comprou, guardou ou escondeu antes, e agora mostra, usa, busca ou lembra. Comprar, pedir ou achar agora não conta. Vazio se nenhum.' },
            b_thing_is: { type: 'string', enum: ['objeto_dela_de_antes', 'objeto_novo', 'feito_agora', 'lugar_ou_parte_dele', 'pessoa_ou_criatura', 'ideia_ou_sentimento', 'nada'], description: 'O que é isso de que a fala trata.' },
            b_thing_past: { type: 'string', enum: ['alguem_deu', 'guardou_ou_escondeu', 'comprou_ou_achou', 'nao_diz'], description: 'Como a pessoa ficou com o objeto, se a fala conta: "que ela me deu" é alguem_deu, "que guardei" é guardou_ou_escondeu. Olhar, usar ou largar sem contar a origem é nao_diz.' },
            c_kind: { type: 'string', enum: ['segredo_ou_medo', 'juramento_ou_acordo', 'senha_ou_nome', 'marca_ou_esconderijo', 'pergunta_ou_lembranca', 'gesto_comum', 'luta'], description: 'O que a fala é. segredo_ou_medo: a pessoa conta algo de si que os outros não sabiam. gesto_comum: anda, olha, espera, bate na porta, usa um objeto.' },
            c_to_remember: { type: 'string', description: 'O pedaço da fala, copiado palavra por palavra, que alguém pode perguntar muito tempo depois: segredo, medo, juramento, acordo, senha, marca deixada, lugar onde escondeu algo. Vazio para pergunta, lembrança, luta, espera ou gesto comum.' },
          },
          required: ['a_character', 'b_old_thing', 'b_thing_is', 'b_thing_past', 'c_kind', 'c_to_remember'],
        },
      },
    },
    required: ['speeches'],
  },
};
export const buildMemoryMessages = (speeches: Action[], scene: string): AIMessage[] => [
  { role: 'system', content: `Você guarda a memória de uma mesa de RPG. Para cada fala, diga de que objeto antigo ela trata e o que ela deixa para ser lembrado. Não invente nada que não esteja na fala. Responda chamando ${MEMORY_TOOL.name}.` },
  { role: 'user', content: `LUGAR: ${scene || 'não informado'}\n\nFALAS\n${speeches.map((a) => `- ${a.actor}: ${a.text}`).join('\n')}` },
];
export interface Memories {
  /** Objetos de que cada um falou como já seus: falar deles não faz aparecer outro. */
  had: Map<string, string>;
  /** Quem afirmou como ou quando ficou com o objeto: só isso é uma lembrança que alguém pode estranhar. Examinar um altar não é. */
  recalls: Set<string>;
  /** Quem está deixando a marca ou o esconderijo agora: ela nasce nesta cena, não é lembrança inventada. */
  making: Set<string>;
  /** Quem perguntou sobre algo de antes ou tentou lembrar. */
  asks: Set<string>;
  /** O que cada fala deixa para ser lembrado. */
  notes: Array<{ who: string; text: string }>;
}
const PASSING = new Set(['pergunta_ou_lembranca', 'gesto_comum', 'luta']);
/** Só vale o que está mesmo na fala. */
export function parseMemories(res: AIGenerateResult, actions: Action[], characters: Character[]): Memories {
  const raw = res.toolCalls.find((t) => t.name === MEMORY_TOOL.name)?.arguments?.speeches;
  const out: Memories = { had: new Map(), recalls: new Set(), making: new Set(), asks: new Set(), notes: [] };
  const names = contentStems(characters.map((c) => c.name).join(' '));
  for (const r of (Array.isArray(raw) ? raw : []) as Array<Record<string, unknown>>) {
    const found = findByName(characters, str(r?.a_character));
    if (found.status !== 'found') continue;
    const who = found.entry.name;
    const speech = actions.filter((a) => a.actor === who).map((a) => a.text).join(' ');
    // "Anel que Iracema me deu": o objeto é o anel, não quem o deu.
    const thing = (r.b_thing_is ?? 'objeto_dela_de_antes') !== 'objeto_dela_de_antes' ? undefined : named(str(r.b_old_thing).split(/\s(?:que|onde|com que)\s/)[0]);
    const said = contentStems(speech);
    const own = thing ? contentWords(thing).filter((w) => said.has(stem(w))) : [];
    const stated = speech.replace(/[^.!?…:;]*\?/g, '');
    const told = contentStems(stated);
    if (own.length > 0) {
      out.had.set(who, `${out.had.get(who) ?? ''} ${own.join(' ')}`.trim());
      // Quem pergunta pelo objeto pode só estar usando outro nome para ele: a resposta é do registro.
      if (own.some((w) => told.has(stem(w))) && r.b_thing_past !== 'nao_diz') out.recalls.add(who);
    }
    if (r.c_kind === 'pergunta_ou_lembranca') out.asks.add(who);
    if (r.c_kind === 'marca_ou_esconderijo') out.making.add(who);
    // Pergunta não conta nada: o que fica é o que foi afirmado.
    const note = PASSING.has(str(r.c_kind)) ? undefined : named(r.c_to_remember);
    const ideas = note && !/\?\s*$/.test(note) ? [...contentStems(note)].filter((w) => !names.has(w)) : [];
    if (note && ideas.length >= 2 && ideas.filter((w) => told.has(w)).length / ideas.length > 0.5) {
      // A IA só aponta o trecho. O que se guarda são as palavras do jogador: escrita por ela, a nota já trouxe uma senha que ninguém disse.
      const parts = stated.match(/[^.!?…;]+[.!?…;]*/g) ?? [stated];
      const hits = parts.map((p) => [...contentStems(p)].filter((w) => ideas.includes(w)).length);
      const spoken = hits.flatMap((h, i) => (h > 0 ? [i] : []));
      const text = parts.slice(spoken[0], spoken[spoken.length - 1] + 1).join('').replace(/\s+/g, ' ').trim();
      if (text) out.notes.push({ who, text: `${who}: ${text}` });
    }
  }
  return out;
}

/** Pedidos ao motor, iguais para qualquer causa: o corpo à parte, e o que sai do bolso e da mochila junto. */
export const effectsOfRuling = (r: Ruling): Array<Array<Record<string, unknown>>> =>
  [
    r.fallMeters || r.harm ? [{ who: r.character, what: 'hp', change: 'lose', ...(r.fallMeters ? { fallMeters: r.fallMeters } : { intensity: r.harm }) }] : [],
    [
      ...(r.goldSpent > 0 ? [{ who: r.character, what: 'gold', change: 'lose', amount: r.goldSpent }] : []),
      ...(r.itemLost ? [{ who: r.character, what: 'item', change: 'lose', name: r.itemLost, ...(r.itemTo ? { to: r.itemTo } : {}) }] : []),
    ],
  ].filter((group) => group.length > 0);
