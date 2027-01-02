import crypto from 'node:crypto';
import type { Effect } from '@rpg/shared';
import type { GeneratedPremise } from '../ai/premiseGenerator.js';
import type {
  AdminXRayState,
  AttributeKey,
  CampaignPhase,
  CampaignPublicState,
  Character,
  CombatStance,
  CombatState,
  DiceRollRequest,
  DiceRollResult,
  DieType,
  GameEvent,
  InventoryItem,
  MapNode,
  MapRoute,
  NPCEntity,
  NarrativePlan,
  PublicNPC,
  QuestReward,
  FightTally,
  TacticalMapState,
  TacticalToken,
  TimedEffect,
} from '@rpg/shared';
import { redress, type StoryRoles } from '@rpg/shared';
import {
  ATTRIBUTE_LABELS,
  ATTR_SCORE_CAP,
  ENEMY_SPEED,
  EQUIPMENT_CATALOG,
  SKILLS,
  abilityEffect,
  abilityOffers,
  abilityReach,
  canReach,
  characterSpeed,
  itemUse,
  planApproach,
  reachable,
  scoreToModifier,
  weaponReach,
} from '@rpg/shared';
import { addWorldFact, alike, closeDeath, sameText } from './worldFacts.js';
import { GameDatabase } from '../db/database.js';
import { resolveCheck, rollDice, rollDiceExpression } from '../engine/dice.js';
import {
  applyFirstAid,
  applyHpChange,
  applyPeChange,
  applyXpChange,
  attitudeFromRelationship,
  canCharacterAttack,
  getAttackModifierPenalty,
  syncCharacterDefenses,
  tickBleeding,
} from '../engine/rules.js';
import { advanceTurn, createBattleMap, joinBattle, moveTokenOnGrid, resolveTokenAttack, startCombatState, type EnemySetup } from '../engine/combat.js';
import { pickScenery } from '../engine/scenery.js';
import {
  checkCharacterCanAct,
  consumeInventoryItem,
  findByName,
  normalizeText,
  transferCharacterGold,
  useCharacterAbility,
  readCondition,
} from '../engine/transactions.js';
import { UNKNOWN_WEAPON_DAMAGE, applyEffects, rollHarm } from '../engine/consequences.js';

/** Dano de quem ataca sem arma equipada. */
const UNARMED_DAMAGE = '1d4';

const timed = (effects: TimedEffect[] | undefined, key: 'attack' | 'reflexos') => (effects ?? []).reduce((sum, e) => sum + (e[key] ?? 0), 0);
const withEffect = (effects: TimedEffect[] | undefined, next: TimedEffect) => [...(effects ?? []).filter((e) => e.name !== next.name), next];
const list = (names: string[]) => names.join(', ').replace(/, ([^,]+)$/, ' e $1');

type NewItem = Partial<InventoryItem> & { name: string };

function invalidQuantity(quantity: number | undefined): boolean {
  return quantity !== undefined && (!Number.isInteger(quantity) || quantity <= 0);
}

/** Marca no evento o que já entrou na ficha, para a conferência da narração não cobrar de novo. */
const registered = (toolName: string, args: Record<string, unknown>, missed = false) => ({ registered: { toolName, args, ...(missed ? { missed } : {}) } });

/** O que cabe no mapa e ainda dá para acompanhar no celular. */
const MAX_ENEMIES = 10;

/** Mais que isto vira lista, não mundo vivo. */
const PLAN_LISTS = ['hiddenThreats', 'npcLies', 'pendingConsequences', 'openMysteries'] as const;
const MAX_PLAN_ITEMS = 10;
const MAX_DISTANT_THREATS = 3;

const MAP_NODE_TYPES: MapNode['type'][] = ['city', 'village', 'dungeon', 'forest', 'mountain', 'ruins', 'camp', 'landmark'];

const skillId = (skill?: string): string | undefined => {
  const asked = normalizeText(skill ?? '');
  return SKILLS.find((s) => normalizeText(s.id) === asked || normalizeText(s.name) === asked)?.id ?? skill;
};

export class WorldManager {
  /** Jogador que está em um turno secreto, por campanha: os registros desse turno são só dele. */
  private secretTurns = new Map<string, string>();

  constructor(private db: GameDatabase) {}

  /** Durante `job`, mudanças de ficha e testes pedidos ficam visíveis apenas para o jogador. */
  public async withSecretTurn<T>(campaignId: string, playerId: string, job: () => Promise<T>): Promise<T> {
    this.secretTurns.set(campaignId, playerId);
    try {
      return await job();
    } finally {
      this.secretTurns.delete(campaignId);
    }
  }

  public eventAudience(campaignId: string): Pick<GameEvent, 'visibility' | 'targetPlayerId'> {
    const playerId = this.secretTurns.get(campaignId);
    return playerId ? { visibility: 'private', targetPlayerId: playerId } : { visibility: 'public' };
  }

  /** Localiza o personagem citado; nunca substitui um nome desconhecido por outro jogador. */
  public findCharacter(campaignId: string, name: string): Character | undefined {
    const found = findByName(this.db.listCharacters(campaignId), name);
    return found.status === 'found' ? found.entry : undefined;
  }

  public getPublicStateForPlayer(campaignId: string, playerId: string): CampaignPublicState | undefined {
    const campaign = this.db.getCampaignById(campaignId);
    if (!campaign) return undefined;

    const players = this.db.listPlayers(campaignId);
    const characters = this.db.listCharacters(campaignId);
    const myCharacter = characters.find((c) => c.playerId === playerId);
    // Quando playerId está presente, projeção segura para terceiros (sem gold/inventory/abilities/attributes de outros jogadores)
    const safeCharacters = playerId
      ? characters.map((c) =>
          c.playerId === playerId
            ? c
            : ({
                id: c.id,
                campaignId: c.campaignId,
                playerId: c.playerId,
                name: c.name,
                archetype: c.archetype,
                race: c.race,
                level: c.level,
                hpCurrent: c.hpCurrent,
                hpMax: c.hpMax,
                conditions: [...c.conditions],
                avatarColor: c.avatarColor,
                portraitUrl: c.portraitUrl,
              } as Character)
        )
      : characters;

    const allNpcs = this.db.listNPCs(campaignId);
    const publicNpcs: PublicNPC[] = allNpcs.map((n) => ({
      id: n.id,
      name: n.name,
      role: n.role,
      publicSummary: n.publicSummary,
      relationship: n.relationship,
      attitude: n.attitude ?? attitudeFromRelationship(n.relationship),
      location: n.location,
      status: n.status,
      portraitUrl: n.portraitUrl,
    }));

    // Filter world map: hide details of undiscovered nodes
    const rawMap = this.db.getWorldMap(campaignId);
    const discoveredIds = new Set(rawMap.nodes.filter((n) => n.discovered).map((n) => n.id));
    const filteredNodes: MapNode[] = rawMap.nodes.map((n) =>
      n.discovered
        ? n
        : {
            id: n.id,
            name: 'Território Desconhecido',
            type: 'landmark',
            x: n.x,
            y: n.y,
            discovered: false,
            description: 'Área ainda não explorada pelo grupo.',
          }
    );
    const filteredRoutes: MapRoute[] = rawMap.routes.filter(
      (r) => discoveredIds.has(r.from) || discoveredIds.has(r.to)
    );

    const allEvents = this.db.listEvents(campaignId, 120);
    const visibleEvents = allEvents.filter(
      (e) =>
        e.visibility === 'public' ||
        (e.visibility === 'private' && e.targetPlayerId === playerId)
    );

    const journal = visibleEvents.filter((e) => e.type === 'journal');
    const pendingRolls = this.db
      .listPendingDiceRequests(campaignId)
      .filter((r) => !playerId || r.targetPlayerId === playerId);

    return {
      campaign,
      players,
      characters: safeCharacters,
      myPlayerId: playerId,
      myCharacter,
      publicNpcs,
      worldMap: {
        ...rawMap,
        nodes: filteredNodes,
        routes: filteredRoutes,
      },
      tacticalMap: this.db.getTacticalMap(campaignId),
      combat: this.db.getCombat(campaignId),
      pendingRolls,
      events: visibleEvents,
      journal,
    };
  }

  public getAdminXRay(campaignId: string): AdminXRayState | undefined {
    const campaign = this.db.getCampaignById(campaignId);
    if (!campaign) return undefined;
    const secrets = this.db.getCampaignSecrets(campaignId);
    return {
      campaign,
      worldBible: secrets.worldBible,
      narrativePlan: secrets.narrativePlan,
      npcs: this.db.listNPCs(campaignId),
      gmEvents: this.db.listEvents(campaignId, 100),
      summaries: this.db.listMemorySummaries(campaignId, 10),
      worldMap: this.db.getWorldMap(campaignId),
      tacticalMap: this.db.getTacticalMap(campaignId),
      combat: this.db.getCombat(campaignId),
    };
  }

  public createRollRequest(params: {
    campaignId: string;
    targetCharacterName: string;
    reason: string;
    attribute?: AttributeKey;
    skill?: string;
    dc: number;
    die?: DieType;
    advantage?: boolean;
    disadvantage?: boolean;
    /** O que muda na ficha em cada resultado. O servidor aplica sozinho quando o dado cai. */
    stakes?: DiceRollRequest['stakes'];
  }): DiceRollRequest | undefined {
    const char = this.findCharacter(params.campaignId, params.targetCharacterName);
    if (!char) return undefined;

    const req: DiceRollRequest = {
      id: crypto.randomUUID(),
      campaignId: params.campaignId,
      targetPlayerId: char.playerId,
      targetCharacterName: char.name,
      reason: params.reason,
      attribute: params.attribute,
      // A ficha guarda o identificador da perícia; o Mestre costuma escrever o nome.
      skill: skillId(params.skill),
      dc: params.dc,
      die: params.die ?? 'd20',
      advantage: params.advantage,
      disadvantage: params.disadvantage,
      ...(params.stakes && (params.stakes.success.length || params.stakes.failure.length) ? { stakes: params.stakes } : {}),
      ...(this.secretTurns.has(params.campaignId) ? { isPrivate: true } : {}),
      resolved: false,
    };
    this.db.saveDiceRequest(req);
    return req;
  }

  public executePlayerRoll(params: {
    campaignId: string;
    playerId: string;
    requestId?: string;
    die?: DieType;
    attribute?: AttributeKey;
    skill?: string;
    reason?: string;
  }): { result: DiceRollResult; event: GameEvent; summary?: string } {
    const player = this.db.listPlayers(params.campaignId).find((p) => p.id === params.playerId);
    const char = this.db.getCharacterByPlayerId(params.campaignId, params.playerId);
    const req = params.requestId ? this.db.getDiceRequest(params.campaignId, params.requestId) : undefined;

    if (params.requestId && !req) {
      throw new Error('Solicitação de rolagem não encontrada no servidor.');
    }
    if (req && req.resolved) {
      throw new Error('Esta solicitação de rolagem já foi resolvida e não pode ser reutilizada.');
    }
    if (req && req.targetPlayerId !== params.playerId) {
      throw new Error('Esta solicitação de rolagem pertence a outro jogador.');
    }

    if (req?.attack) return this.executeAttackRoll(req, player?.name ?? 'Jogador');

    const die = req?.die ?? params.die ?? 'd20';
    const attribute = req?.attribute ?? params.attribute;
    const skill = req?.skill ?? params.skill;
    const reason = req?.reason ?? params.reason ?? `Rolagem de ${die}`;

    let attrKey = attribute;
    if (!attrKey && skill) {
      const def = SKILLS.find((s) => s.id === skill || s.name.toLowerCase() === skill.toLowerCase());
      attrKey = def?.attribute;
    }

    const attributeMod = char && attrKey ? (char.attributes[attrKey] ?? 0) : 0;
    const isProficient = Boolean(
      char &&
        skill &&
        char.proficientSkills.some(
          (s) => s.toLowerCase() === skill.toLowerCase()
        )
    );

    const check = resolveCheck({
      die,
      attributeMod,
      isProficient,
      dc: req?.dc,
      advantage: req?.advantage,
      disadvantage: req?.disadvantage,
    });

    if (req) {
      this.db.saveDiceRequest({ ...req, resolved: true });
    }

    const result: DiceRollResult = {
      requestId: req?.id,
      playerId: params.playerId,
      playerName: player?.name ?? char?.name ?? 'Jogador',
      characterName: char?.name ?? player?.name ?? 'Personagem',
      reason,
      die: check.die,
      rolls: check.rolls,
      natural: check.natural,
      attributeMod: check.attributeMod,
      proficiencyMod: check.proficiencyMod,
      total: check.total,
      dc: check.dc,
      degree: check.degree,
      advantage: req?.advantage,
      disadvantage: req?.disadvantage,
    };

    const event = this.db.addEvent({
      campaignId: params.campaignId,
      type: 'roll_result',
      visibility: req?.isPrivate ? 'private' : 'public',
      targetPlayerId: req?.isPrivate ? params.playerId : undefined,
      actorName: result.characterName,
      content: `${result.characterName} rolou ${result.die.toUpperCase()} para "${result.reason}": ${result.total} (Natural ${result.natural})`,
      metadata: result as unknown as Record<string, unknown>,
    });
    this.settleStakes(req, check.degree ?? (check.total >= (req?.dc ?? 0) ? 'success' : 'failure'));

    return { result, event };
  }

  /** O que estava em jogo acontece sem passar de novo pela IA: sucesso com custo cobra metade do preço da falha. */
  private settleStakes(req: DiceRollRequest | undefined, degree: DiceRollResult['degree']): void {
    if (!req?.stakes || !degree) return;
    const costly = degree === 'partial_success';
    const won = costly || degree === 'success' || degree === 'critical_success';
    const price = costly ? req.stakes.failure.filter((e) => e.what === 'hp' && e.change === 'lose').map((e) => ({ ...e, resisted: true })) : [];
    const effects = won ? [...req.stakes.success, ...price] : req.stakes.failure;
    if (effects.length > 0) this.applyConsequences({ campaignId: req.campaignId, effects, cause: req.stakes.cause });
  }

  public updateCharacterState(params: {
    campaignId: string;
    characterName: string;
    hpDelta?: number;
    peDelta?: number;
    xpDelta?: number;
    goldDelta?: number;
    addItem?: NewItem;
    removeItemName?: string;
    equipItemName?: string;
    addCondition?: string;
    removeCondition?: string;
    stance?: CombatStance;
    fromAI?: boolean;
    tickBleeding?: boolean;
    firstAidRoll?: number;
    healerLevel?: number;
  }): { updated?: Character; ok: boolean; failed?: boolean; changed?: boolean; summary: string } {
    const char = this.findCharacter(params.campaignId, params.characterName);
    if (!char) return { ok: false, failed: true, summary: `Personagem "${params.characterName}" não encontrado.` };
    if (params.addItem && (!params.addItem.name?.trim() || invalidQuantity(params.addItem.quantity))) {
      return { ok: false, failed: true, summary: 'Operação rejeitada: item sem nome ou com quantidade inválida.' };
    }
    const who = char.name;
    /** Um número com sinal vira ganho ou perda. A ficha só tem números inteiros. */
    const delta = (what: Effect['what'], n?: number): Effect[] => {
      const whole = Number.isFinite(n) ? Math.round(n!) : 0;
      return whole === 0 ? [] : [{ who, what, change: whole > 0 ? 'gain' : 'lose', amount: Math.abs(whole) }];
    };
    const named = (what: Effect['what'], change: Effect['change'], name?: string): Effect[] => (name ? [{ who, what, change, name }] : []);
    const effects: Effect[] = [
      ...delta('hp', params.hpDelta),
      ...delta('pe', params.peDelta),
      ...delta('xp', params.xpDelta),
      ...delta('gold', params.goldDelta),
      ...(params.addItem ? [{ who, what: 'item' as const, change: 'gain' as const, name: params.addItem.name, amount: params.addItem.quantity, item: params.addItem }] : []),
      ...named('item', 'lose', params.removeItemName),
      ...named('equipped', 'gain', params.equipItemName),
      ...named('condition', 'gain', params.addCondition),
      ...named('condition', 'lose', params.removeCondition),
      ...named('stance', 'gain', params.stance),
    ];
    if (params.tickBleeding && char.conditions.includes('Sangrando') && !char.conditions.includes('Morto')) {
      effects.push({ who, what: 'hp', change: 'lose', amount: 1, bloodless: true, label: `Sangramento (-1 PV, atual: ${char.hpCurrent - 1})` });
    }
    if (typeof params.firstAidRoll === 'number') {
      const aid = applyFirstAid(params.healerLevel ?? 1, char, params.firstAidRoll);
      if (aid.success) effects.push({ who, what: 'hp', change: 'gain', amount: aid.healed, label: `Primeiros Socorros (+${aid.healed} PV, Sangramento estancado)` });
      else if (effects.length === 0) return { ok: true, updated: char, changed: true, summary: `${char.name}: Primeiros Socorros falhou (CD 15)` };
    }
    const res = this.applyConsequences({ campaignId: params.campaignId, effects, origin: 'update_character', fromAI: params.fromAI });
    const updated = this.findCharacter(params.campaignId, char.name);
    return { ok: res.ok, ...(res.ok ? { updated } : { failed: true }), changed: res.changed, summary: res.ok && !res.changed ? `${char.name}: sem alterações` : res.summary };
  }

  /** Quem está atacando nesta rodada, por mesa. */
  private strikers = new Map<string, Set<string>>();
  /** Uma rodada nova começou: ninguém atacou ainda. */
  public clearStrikers(campaignId: string): void {
    this.strikers.delete(campaignId);
  }
  /** Este personagem ataca nesta rodada: até a próxima, só o dado do combate pode feri-lo. */
  public markStriker(campaignId: string, name: string): void {
    const hero = this.findCharacter(campaignId, name);
    if (hero) this.strikers.set(campaignId, (this.strikers.get(campaignId) ?? new Set()).add(hero.id));
  }

  /** A arma de quem ataca nesta rodada: golpear com ela não a gasta. */
  public wieldedNow(campaignId: string, who: string, itemName: string): boolean {
    const hero = this.findCharacter(campaignId, who);
    const item = hero && this.strikers.get(campaignId)?.has(hero.id) ? findByName(hero.inventory, itemName) : undefined;
    return item?.status === 'found' && item.entry.type === 'weapon';
  }

  /**
   * A única porta por onde uma ficha muda. Quem chama diz o que mudou e por quê, em texto livre; o motor valida,
   * sorteia o que faltar e grava tudo junto. Se uma parte é impossível, nada acontece.
   */
  public applyConsequences(params: {
    campaignId: string;
    effects: Effect[];
    /** Pedido de uma IA, e não de um dado, de uma habilidade ou do anfitrião. */
    fromAI?: boolean;
    cause?: string;
    /** Nome do pedido que aparece na conferência da narração. */
    origin?: string;
    /** Frase do registro quando a lista de mudanças não é a melhor forma de contar. */
    describe?: (before: Character[], after: Character[]) => string;
  }): { ok: boolean; changed: boolean; summary: string; clerical?: boolean } {
    const { campaignId, cause } = params;
    const party = this.db.listCharacters(campaignId).map((c) =>
      // Fichas antigas guardavam frases inteiras no lugar de condições.
      c.conditions.some((x) => !readCondition(x)) ? { ...c, conditions: c.conditions.filter((x) => readCondition(x)) } : c
    );
    const isHero = (name: string) => findByName(party, name).status === 'found';
    const map = this.db.getCombat(campaignId)?.active ? this.db.getTacticalMap(campaignId) : undefined;
    const heroes: Effect[] = [];
    const foes: Array<{ token: TacticalToken; effect: Effect }> = [];
    const others: Array<{ npc: NPCEntity; effect: Effect }> = [];
    // Atacar nunca fere quem ataca, venha o pedido de onde vier. Uma queda é outra coisa.
    const striking = params.fromAI ? this.strikers.get(campaignId) : undefined;
    const spared = (e: Effect) => {
      if (params.fromAI && e.what === 'item' && e.change === 'lose' && !e.to && this.wieldedNow(campaignId, e.who, e.name ?? '')) return true;
      const hero = striking && e.what === 'hp' && e.change === 'lose' && !e.fallMeters ? findByName(party, e.who) : undefined;
      return hero?.status === 'found' && striking!.has(hero.entry.id);
    };
    for (const effect of params.effects) {
      if (spared(effect)) continue;
      const foe = isHero(effect.who) ? undefined : findByName((map?.tokens ?? []).filter((t) => !t.characterId), effect.who);
      const npc = isHero(effect.who) || foe?.status === 'found' ? undefined : findByName(this.db.listNPCs(campaignId), effect.who);
      if (foe?.status === 'found') foes.push({ token: foe.entry, effect });
      else if (npc?.status === 'found') others.push({ npc: npc.entry, effect });
      else heroes.push(effect);
    }
    const res = applyEffects(party, heroes);
    if (!res.ok) return { ok: false, changed: false, summary: res.reason! };

    const before = party.filter((c) => res.changes.has(c.id));
    const after = res.sheets.filter((c) => res.changes.has(c.id));
    const lines: string[] = [];
    this.db.runInTransaction(campaignId, () => {
      const fates = this.commitSheets(campaignId, before, after);
      const told = params.describe?.(before, after);
      after.forEach((c, i) => {
        const mine = res.settled.filter((e) => e.who === c.name);
        const summary = `${c.name}: ${res.changes.get(c.id)!.join(', ')}${fates[i] ? `. ${fates[i]}` : ''}`;
        if (!told) lines.push(summary);
        const text = told ?? (cause ? `${cause}: ${summary}` : summary);
        if (told && i > 0) return;
        this.db.addEvent({
          campaignId,
          type: 'state_change',
          ...this.eventAudience(campaignId),
          actorName: c.name,
          content: text,
          metadata: {
            ...registered(params.origin ?? 'apply_consequences', { effects: told ? res.settled : mine }),
            ...(c.level > before[i].level ? { card: 'level_up', detail: `${c.name} chegou ao nível ${c.level}` } : {}),
          },
        });
        const loot = mine.filter((e) => e.change === 'gain' && ['gold', 'xp', 'item'].includes(e.what)).map((e) => (e.what === 'item' ? e.name : `${e.amount} ${e.what === 'gold' ? 'PO' : 'XP'}`));
        if (!told && loot.length > 0 && !this.secretTurns.has(campaignId)) this.addFightLoot(campaignId, `${c.name}: ${loot.join(', ')}`);
      });
      if (told) lines.push(told);
      for (const { token, effect } of foes) {
        if (effect.what !== 'hp') continue;
        const amount = effect.change === 'lose' ? rollHarm(effect).amount : effect.amount ?? rollDiceExpression('1d8+2').total;
        const now = this.updateTacticalMapToken(campaignId, token.id, { hpDelta: effect.change === 'lose' ? -amount : amount })?.tokens.find((t) => t.id === token.id);
        lines.push(`${token.name}: PV ${effect.change === 'lose' ? '-' : '+'}${amount} (${now?.hpCurrent}/${now?.hpMax})${now && now.hpCurrent <= 0 ? '. Caiu.' : ''}`);
      }
      for (const { npc, effect } of others) {
        const dies = (effect.what === 'condition' && effect.change === 'gain' && readCondition(effect.name ?? '') === 'Morto') || (effect.what === 'hp' && effect.change === 'lose' && effect.intensity === 'deadly');
        if (!dies) continue;
        this.upsertNPC({ campaignId, name: npc.name, role: npc.role, publicSummary: npc.publicSummary, status: 'dead' });
        lines.push(`${npc.name} MORREU.`);
      }
    });
    const rolls = res.rolls.length ? ` (${res.rolls.join('; ')})` : '';
    const changed = lines.length > 0;
    if (!changed) {
      const why = res.skipped[0] ?? (others.length || foes.length ? 'quem não tem ficha só muda na cena' : '');
      return { ok: true, changed, clerical: true, summary: why ? `Nada mudou na ficha: ${why}.` : 'Nada mudou na ficha.' };
    }
    return { ok: true, changed, summary: `${cause ? `${cause}: ` : ''}${lines.join('. ')}${rolls}` };
  }

  /** Grava as fichas e tudo o que acompanha: defesas, peça no mapa, morte registrada no mundo. Devolve o destino de cada um. */
  private commitSheets(campaignId: string, before: Character[], after: Character[]): string[] {
    return after.map((sheet, i) => {
      const char = syncCharacterDefenses(sheet);
      this.db.saveCharacter(char);
      const map = this.db.getTacticalMap(campaignId);
      if (map?.tokens.some((t) => t.characterId === char.id)) {
        this.db.saveTacticalMap(campaignId, { ...map, tokens: map.tokens.map((t) => (t.characterId === char.id ? { ...t, hpCurrent: char.hpCurrent, hpMax: char.hpMax } : t)) });
      }
      const died = char.conditions.includes('Morto');
      const wasDead = before[i].conditions.includes('Morto');
      if (died && !wasDead) {
        const { targetPlayerId: playerId } = this.eventAudience(campaignId);
        addWorldFact(this.db, campaignId, { kind: 'death', text: `${char.name} morreu.`, people: [char.name], playerId });
      } else if (!died && wasDead) closeDeath(this.db, campaignId, char.name);
      return this.describeFate(before[i], char);
    });
  }

  /** O que o grupo ganha até a cena seguinte à luta entra no resumo dela. */
  private addFightLoot(campaignId: string, line: string): void {
    const recent = this.db.listEvents(campaignId, 40);
    const at = recent.map((e) => e.metadata?.card).lastIndexOf('fight');
    if (at < 0 || this.db.getCombat(campaignId)?.active) return;
    if (recent.slice(at).filter((e) => e.type === 'narration').length > 1) return;
    const fight = recent[at];
    const so = typeof fight.metadata?.reward === 'string' ? `${fight.metadata.reward}\n` : '';
    this.db.updateEventMetadata(campaignId, fight.id, { ...fight.metadata, reward: so + line });
  }

  public characterNames(campaignId: string): string[] {
    return this.db.listCharacters(campaignId).map((c) => c.name);
  }

  /** Recompensa da missão concluída mais recente com este título. */
  public questReward(campaignId: string, title: string): QuestReward | undefined {
    const done = this.db.getQuests(campaignId).filter((q) => q.status === 'done').reverse();
    const found = findByName(done.map((quest) => ({ name: quest.title, quest })), title);
    return found.status === 'found' ? found.entry.quest.reward : undefined;
  }

  /** Gasta um ponto de nível em um atributo e recalcula o que depende dele. */
  public raiseAttribute(campaignId: string, characterName: string, key: AttributeKey): { ok: boolean; summary: string } {
    const char = this.findCharacter(campaignId, characterName);
    if (!char) return { ok: false, summary: 'Personagem não encontrado.' };
    if (!char.attributePoints) return { ok: false, summary: 'Você não tem pontos para gastar. Eles chegam ao subir de nível.' };
    const score = (char.attributeScores?.[key] ?? 10 + char.attributes[key] * 2) + 1;
    const name = ATTRIBUTE_LABELS[key].name;
    if (score > ATTR_SCORE_CAP) return { ok: false, summary: `${name} já está no máximo (${ATTR_SCORE_CAP}).` };
    const modifier = scoreToModifier(score);
    const gain = key === 'CON' ? (modifier - char.attributes.CON) * char.level : 0;
    this.db.saveCharacter(
      syncCharacterDefenses({
        ...char,
        attributePoints: char.attributePoints - 1,
        attributeScores: { ...char.attributeScores, [key]: score },
        attributes: { ...char.attributes, [key]: modifier },
        hpMax: char.hpMax + gain,
        hpCurrent: char.hpCurrent > 0 ? char.hpCurrent + gain : char.hpCurrent,
        ...(key === 'CON' ? { deathThreshold: -Math.max(1, Math.floor(score / 2)) } : {}),
      })
    );
    return { ok: true, summary: `${name} ${score}` };
  }

  /** Troca a escolha de nível por uma das três habilidades oferecidas. */
  public learnAbility(campaignId: string, characterName: string, abilityId: string): { ok: boolean; summary: string } {
    const char = this.findCharacter(campaignId, characterName);
    if (!char?.abilityPicks) return { ok: false, summary: 'Você não tem habilidade para escolher. A escolha chega ao subir de nível.' };
    const ability = abilityOffers(char, this.db.getCampaignById(campaignId)?.roles).find((a) => a.id === abilityId);
    if (!ability) return { ok: false, summary: 'Essa habilidade não está entre as suas opções.' };
    this.db.saveCharacter({ ...char, abilities: [...char.abilities, { ...ability }], abilityPicks: char.abilityPicks - 1 });
    return { ok: true, summary: `${char.name} aprendeu ${ability.name}.` };
  }

  /** O jogador rolou o próprio ataque: acerto e dano saem juntos, do mesmo motor dos inimigos. */
  private executeAttackRoll(req: DiceRollRequest, playerName: string): { result: DiceRollResult; event: GameEvent; summary: string } {
    const { campaignId, targetCharacterName: attackerName } = req;
    this.db.saveDiceRequest({ ...req, resolved: true });
    const targetName = this.standingTarget(campaignId, attackerName, req.attack!.targetName);
    const res = this.resolveCombatAttack({ campaignId, attackerName, targetName, abilityName: req.attack!.abilityName, quiet: true });
    if (!res.ok || !res.roll) throw new Error(res.summary);
    const attack = { targetName, hit: Boolean(res.hit), damage: res.damage ?? 0, defeated: Boolean(res.defeated) };
    const result: DiceRollResult = {
      requestId: req.id,
      playerId: req.targetPlayerId,
      playerName,
      characterName: attackerName,
      reason: req.reason,
      die: 'd20',
      rolls: [res.roll.natural],
      natural: res.roll.natural,
      attributeMod: res.roll.total - res.roll.natural,
      proficiencyMod: 0,
      total: res.roll.total,
      degree: res.critical ? 'critical_success' : res.hit ? 'success' : 'failure',
      attack,
    };
    const detail = attack.hit
      ? `${res.critical ? 'Acerto crítico' : 'Acertou'}, ${attack.damage} de dano${attack.defeated ? `. ${attack.targetName} caiu` : ''}`
      : 'Errou';
    const event = this.db.addEvent({
      campaignId,
      type: 'roll_result',
      ...this.eventAudience(campaignId),
      actorName: attackerName,
      content: `${attackerName} atacou ${attack.targetName}${req.attack!.abilityName ? ` com ${req.attack!.abilityName}` : ''}: ${detail}.`,
      metadata: { ...result, detail, ...(req.attack!.abilityName ? { ability: req.attack!.abilityName } : {}), ...registered('resolve_attack', { attackerName, targetName: attack.targetName }, !attack.hit) } as unknown as Record<string, unknown>,
    });
    return { result, event, summary: res.summary };
  }

  /** Um colega derrubou o alvo antes deste dado: o golpe já lançado procura o inimigo de pé mais próximo. */
  private standingTarget(campaignId: string, attackerName: string, targetName: string): string {
    const tokens = this.db.getTacticalMap(campaignId)?.tokens ?? [];
    const aimed = findByName(tokens, targetName);
    if (aimed.status !== 'found' || aimed.entry.hpCurrent > 0 || aimed.entry.characterId) return targetName;
    const me = tokens.find((t) => t.name === attackerName);
    const far = (t: TacticalToken) => (me ? Math.max(Math.abs(t.x - me.x), Math.abs(t.y - me.y)) : 0);
    return tokens.filter((t) => t.kind === 'enemy' && t.hpCurrent > 0).sort((a, b) => far(a) - far(b))[0]?.name ?? targetName;
  }

  /** O ataque desta vez já foi rolado e ainda não foi narrado. */
  private attackAlreadyRolled(campaignId: string, attackerName: string): boolean {
    for (const e of this.db.listEvents(campaignId, 60).reverse()) {
      if (e.type === 'narration') return false;
      if (e.type === 'roll_result' && e.actorName === attackerName && e.metadata?.attack) return true;
    }
    return false;
  }

  /** Descanso do grupo. Mortos não voltam, e quem sangra precisa de socorro antes de dormir. */
  public restParty(campaignId: string, kind: 'short' | 'long'): { ok: boolean; summary: string } {
    if (this.db.getCombat(campaignId)?.active) return { ok: false, summary: 'Operação rejeitada: ninguém descansa no meio do combate.' };
    const alive = this.db.listCharacters(campaignId).filter((c) => !c.conditions.includes('Morto'));
    const bleeding = alive.filter((c) => c.conditions.includes('Sangrando'));
    if (bleeding.length > 0) {
      return { ok: false, summary: `Operação rejeitada: ${bleeding.map((c) => c.name).join(', ')} está sangrando e precisa de primeiros socorros antes do descanso.` };
    }
    const share = (max: number, part: number) => (kind === 'long' ? max : Math.ceil(max * part));
    const lines = alive.map((c) => {
      const hpDelta = Math.min(c.hpMax - c.hpCurrent, share(c.hpMax - Math.min(0, c.hpCurrent), 0.25));
      const peDelta = Math.min(c.peMax - c.peCurrent, share(c.peMax, 0.5));
      if (hpDelta <= 0 && peDelta <= 0) return `${c.name}: já estava inteiro`;
      return this.updateCharacterState({ campaignId, characterName: c.name, hpDelta, peDelta }).summary;
    });
    // O mundo não espera: uma noite parada custa mais que um respiro.
    for (let i = 0; i < (kind === 'long' ? 4 : 1); i++) this.advanceDangerClock(campaignId, false);
    return { ok: true, summary: `${kind === 'long' ? 'Descanso longo' : 'Descanso curto'}. ${lines.join('. ')}` };
  }

  /** Frase oficial quando a mudança derruba ou mata o personagem. */
  private describeFate(before: Character, after: Character): string {
    const gained = (c: string) => after.conditions.includes(c) && !before.conditions.includes(c);
    if (gained('Morto')) return `${after.name} MORREU.`;
    if (gained('Inconsciente') && after.hpCurrent <= 0) {
      return `${after.name} caiu inconsciente${after.conditions.includes('Sangrando') ? ' e está sangrando' : ''}.`;
    }
    return '';
  }

  /** Perda de 1 PV por rodada de quem está sangrando, até a morte ou o estancamento. */
  public applyBleedingRound(campaignId: string): string[] {
    return this.db
      .listCharacters(campaignId)
      .filter((c) => c.conditions.includes('Sangrando') && !c.conditions.includes('Morto'))
      .map((c) => this.updateCharacterState({ campaignId, characterName: c.name, tickBleeding: true }).summary);
  }

  /** Compra, venda ou entrega: dinheiro e item mudam juntos ou nada muda. */
  public trade(params: {
    campaignId: string;
    characterName: string;
    action: 'buy' | 'sell' | 'give';
    itemName?: string;
    itemType?: InventoryItem['type'];
    description?: string;
    quantity?: number;
    gold?: number;
    recipientName?: string;
  }): { ok: boolean; summary: string } {
    const refuse = (summary: string) => ({ ok: false, summary });
    const char = this.findCharacter(params.campaignId, params.characterName);
    if (!char) return refuse(`Operação rejeitada: personagem "${params.characterName}" não encontrado.`);
    const actCheck = checkCharacterCanAct(char);
    if (!actCheck.ok) return refuse(actCheck.reason);

    const itemName = params.itemName?.trim() ?? '';
    const quantity = params.quantity ?? 1;
    const gold = Math.round(params.gold ?? 0);
    if (invalidQuantity(params.quantity) || !Number.isFinite(gold) || gold < 0) {
      return refuse('Operação rejeitada: quantidade ou valor inválido.');
    }
    if (!itemName && (params.action !== 'give' || gold === 0)) {
      return refuse('Operação rejeitada: informe o item negociado.');
    }

    const { campaignId } = params;
    const receiver = params.action === 'give' ? this.findCharacter(campaignId, params.recipientName ?? '') : undefined;
    if (params.action === 'give' && !receiver) return refuse(`Operação rejeitada: destinatário "${params.recipientName ?? ''}" não encontrado.`);
    if (params.action === 'buy' && params.gold === undefined) return refuse('Operação rejeitada: informe o preço total da compra.');
    if (params.action === 'sell' && gold > 500) return refuse('Operação rejeitada: a venda excede o limite de 500 PO.');
    const who = char.name;
    const buying = params.action === 'buy';
    const effects: Effect[] = [
      ...(gold > 0 || receiver ? [{ who, what: 'gold' as const, change: params.action === 'sell' ? ('gain' as const) : ('lose' as const), amount: gold, to: receiver?.name }] : []),
      ...(itemName
        ? [{ who, what: 'item' as const, change: buying ? ('gain' as const) : ('lose' as const), name: itemName, amount: quantity, to: receiver?.name, ...(buying ? { item: { type: params.itemType, description: params.description } } : {}) }]
        : []),
    ];
    const sold = itemName && !buying ? findByName(char.inventory, itemName) : undefined;
    const label = itemName ? `${quantity}x ${sold?.status === 'found' ? sold.entry.name : itemName}` : '';
    const res = this.applyConsequences({
      campaignId,
      effects,
      origin: 'trade',
      describe: (before, after) => {
        const purse = `(${before.find((c) => c.id === char.id)?.gold} -> ${after.find((c) => c.id === char.id)?.gold} PO)`;
        return receiver
          ? `${who} entregou ${[label, gold > 0 ? `${gold} PO` : ''].filter(Boolean).join(' e ')} a ${receiver.name}.`
          : `${who} ${buying ? 'comprou' : 'vendeu'} ${label} por ${gold} PO ${purse}.`;
      },
    });
    return { ok: res.ok, summary: res.summary };
  }

  public consumeCharacterItem(params: {
    campaignId: string;
    characterName: string;
    itemName: string;
    quantity?: number;
  }): { ok: boolean; updated?: Character; summary: string } {
    const char = this.findCharacter(params.campaignId, params.characterName);
    if (!char) {
      return { ok: false, summary: `Personagem "${params.characterName}" não encontrado.` };
    }
    const actCheck = checkCharacterCanAct(char);
    if (!actCheck.ok) {
      return { ok: false, summary: actCheck.reason };
    }
    const quantity = params.quantity ?? 1;
    const tx = consumeInventoryItem(char, params.itemName, quantity);
    if (!tx.ok) return { ok: false, summary: tx.reason };
    const res = this.applyConsequences({
      campaignId: params.campaignId,
      effects: [{ who: char.name, what: 'item', change: 'lose', name: params.itemName, amount: quantity }],
      origin: 'consume_item',
      describe: () => tx.reason,
    });
    return { ok: res.ok, updated: this.findCharacter(params.campaignId, char.name), summary: res.summary };
  }

  /** Cura de habilidade ou poção: um quarto da vida ou o dado, o que for maior. Estanca sangramento. */
  private heal(campaignId: string, target: Character, dice: string, bonus: number): { amount: number; summary: string } {
    const amount = Math.min(target.hpMax - target.hpCurrent, Math.max(Math.ceil(target.hpMax / 4), rollDiceExpression(dice).total + bonus));
    const { summary } = this.updateCharacterState({
      campaignId,
      characterName: target.name,
      hpDelta: amount,
      ...(target.conditions.includes('Sangrando') ? { removeCondition: 'Sangrando' } : {}),
    });
    return { amount, summary };
  }

  private cannotHeal(target: Character | undefined, name: string): string | undefined {
    if (!target) return `"${name}" não faz parte do grupo.`;
    if (target.conditions.includes('Morto')) return `${target.name} morreu. Cura não traz de volta.`;
    if (target.hpCurrent >= target.hpMax) return `${target.name} já está com a vida cheia.`;
    return undefined;
  }

  /** Curar alguém em combate exige estar ao lado. */
  private tooFarToTouch(campaignId: string, from: Character, to: Character, reach = 1): string | undefined {
    const map = this.db.getCombat(campaignId)?.active ? this.db.getTacticalMap(campaignId) : undefined;
    const a = map?.tokens.find((t) => t.characterId === from.id);
    const b = map?.tokens.find((t) => t.characterId === to.id);
    return map && a && b && !canReach(map, a, b, reach) ? `${to.name} está longe. Chegue ${reach > 1 ? 'mais perto' : 'ao lado'} primeiro.` : undefined;
  }

  /** Usa um item da mochila: gasta uma unidade e aplica o que ele faz, em quem for, na mesma operação. */
  public useItem(params: { campaignId: string; characterName: string; itemName: string; targetName?: string; check?: boolean }): { ok: boolean; summary: string } {
    const { campaignId } = params;
    const refuse = (summary: string) => ({ ok: false, summary });
    const char = this.findCharacter(campaignId, params.characterName);
    if (!char) return refuse('Personagem não encontrado.');
    const act = checkCharacterCanAct(char);
    if (!act.ok) return refuse(act.reason);
    const found = findByName(char.inventory, params.itemName);
    const use = found.status === 'found' ? itemUse(found.entry) : undefined;
    if (found.status !== 'found' || !use) return refuse(`"${params.itemName}" não é um item de uso da sua mochila.`);
    const item = found.entry;
    const heals = use.what === 'hp' && use.change === 'gain';
    const target = params.targetName ? this.findCharacter(campaignId, params.targetName) : char;
    const foe = !target && params.targetName ? findByName((this.db.getTacticalMap(campaignId)?.tokens ?? []).filter((t) => t.hpCurrent > 0), params.targetName) : undefined;
    if (!target && foe?.status !== 'found') return refuse(`"${params.targetName}" não está aqui.`);
    const no = target ? ((heals ? this.cannotHeal(target, target.name) : undefined) ?? this.tooFarToTouch(campaignId, char, target)) : undefined;
    if (no) return refuse(no);
    if (params.check) return { ok: true, summary: '' };
    const used = this.consumeCharacterItem({ campaignId, characterName: char.name, itemName: item.name });
    if (!used.ok) return used;
    if (heals && use.amount === undefined && target) {
      const { amount, summary } = this.heal(campaignId, this.findCharacter(campaignId, target.name)!, '1d8', 2);
      this.score(campaignId, `char-${char.id}`, { healed: amount });
      return { ok: true, summary: `${char.name} usou ${item.name}. ${summary}` };
    }
    const who = target?.name ?? (foe?.status === 'found' ? foe.entry.name : '');
    const res = this.applyConsequences({ campaignId, cause: item.name, effects: [{ ...use, who }] });
    return { ok: true, summary: `${char.name} usou ${item.name}. ${res.changed ? res.summary : 'Nada mudou.'}` };
  }

  /**
   * Usa uma habilidade da ficha: gasta a energia e aplica o efeito dela. As proteções e os medos têm prazo em rodadas,
   * então só valem números durante o combate. Com `check`, diz se daria certo sem mudar nada.
   */
  public useAbilityForCharacter(params: {
    campaignId: string;
    characterName: string;
    abilityName: string;
    targetName?: string;
    check?: boolean;
  }): { ok: boolean; updated?: Character; summary: string } {
    const { campaignId } = params;
    const refuse = (summary: string) => ({ ok: false, summary });
    const char = this.findCharacter(campaignId, params.characterName);
    if (!char) return refuse(`Personagem "${params.characterName}" não encontrado.`);
    const tx = useCharacterAbility(char, params.abilityName);
    if (!tx.ok || !tx.character || !tx.ability) return refuse(tx.reason);
    const effect = abilityEffect(tx.ability);
    const name = tx.ability.name;
    const combat = this.db.getCombat(campaignId);
    const fighting = combat?.active ? combat : undefined;
    const map = fighting && this.db.getTacticalMap(campaignId);
    const me = map?.tokens.find((t) => t.characterId === char.id);

    let apply = (): string => '';
    if (effect?.kind === 'heal') {
      const target = params.targetName ? this.findCharacter(campaignId, params.targetName) : char;
      const no = this.cannotHeal(target, params.targetName ?? '') ?? this.tooFarToTouch(campaignId, char, target!, effect.reach);
      if (no) return refuse(no);
      apply = () => {
        const { amount, summary } = this.heal(campaignId, this.findCharacter(campaignId, target!.name)!, '1d8', char.attributes.SAB);
        this.score(campaignId, `char-${char.id}`, { healed: amount });
        return summary;
      };
    } else if (effect && fighting && map && me) {
      const near = (t: TacticalToken) => canReach(map, me, t, effect.reach);
      const foes = map.tokens.filter((t) => t.kind === 'enemy' && t.hpCurrent > 0);
      const until = (dice: string) => fighting.round + rollDiceExpression(dice).total;
      const mark = (ids: string[], next: TimedEffect) =>
        this.db.saveTacticalMap(campaignId, { ...map, tokens: map.tokens.map((t) => (ids.includes(t.id) ? { ...t, effects: withEffect(t.effects, next) } : t)) });

      if (effect.kind === 'guard') {
        const target = params.targetName && effect.reach > 0 ? this.findCharacter(campaignId, params.targetName) : char;
        const token = map.tokens.find((t) => t.characterId === target?.id);
        if (!target || !token) return refuse(`"${params.targetName}" não está na luta.`);
        if (!near(token)) return refuse(`${target.name} está fora do alcance de ${name}.`);
        apply = () => {
          const fresh = this.findCharacter(campaignId, target.name)!;
          const { fortitude, reflexos, vontade } = effect;
          const next = { name, untilRound: until(effect.rounds), fortitude, reflexos, vontade };
          this.db.saveCharacter(syncCharacterDefenses({ ...fresh, effects: withEffect(fresh.effects, next) }));
          const rounds = next.untilRound - fighting.round;
          return `${target.name}: ${effect.note} ${rounds === 1 ? 'até a próxima vez' : `por ${rounds} rodadas`}.`;
        };
      } else if (effect.kind === 'fear') {
        const inReach = foes.filter(near);
        if (inReach.length === 0) return refuse(`Nenhum inimigo perto o bastante para ${name}.`);
        apply = () => {
          const shaken = inReach.filter((t) => rollDice(20, 1)[0] + Math.floor((t.attackBonus ?? 3) / 2) < 12 + char.attributes.CAR);
          if (shaken.length === 0) return 'Nenhum inimigo se abalou.';
          const untilRound = until(effect.rounds);
          mark(shaken.map((t) => t.id), { name: 'Abalado', untilRound, attack: -2, reflexos: -2 });
          return `${list(shaken.map((t) => t.name))}: abalado, -2 no ataque e na defesa até a rodada ${untilRound}.`;
        };
      } else if (effect.kind === 'expose') {
        const found = params.targetName ? findByName(foes, params.targetName) : undefined;
        const target = found ? (found.status === 'found' ? found.entry : undefined) : foes.length === 1 ? foes[0] : undefined;
        if (!target) return refuse(`Escolha um inimigo de pé para ${name}.`);
        if (!near(target)) return refuse(`${target.name} está fora de vista para ${name}.`);
        apply = () => {
          mark([target.id], { name: 'Ponto fraco exposto', untilRound: until(effect.rounds), reflexos: -effect.penalty });
          return `${target.name}: ponto fraco exposto, defesa -${effect.penalty}.`;
        };
      } else {
        if (fighting.initiativeOrder[fighting.currentTurnIndex]?.tokenId !== me.id) return refuse(`${name} só vale na própria vez.`);
        apply = () => {
          const walked = fighting.moved?.[me.id] ?? 0;
          this.db.saveCombat(campaignId, { ...fighting, moved: { ...fighting.moved, [me.id]: walked - characterSpeed(char) } });
          return `${char.name} ganha outro movimento neste turno.`;
        };
      }
    }
    if (params.check) return { ok: true, summary: '' };

    this.db.saveCharacter(tx.character);
    const outcome = apply();
    const summary = `${tx.reason}${outcome ? ` ${outcome}` : ''}`;
    this.db.addEvent({
      campaignId,
      type: 'state_change',
      ...this.eventAudience(campaignId),
      actorName: char.name,
      // A cura já aparece na própria mudança da ficha.
      content: effect?.kind === 'heal' ? tx.reason : summary,
      metadata: { ability: name },
    });
    return { ok: true, updated: this.findCharacter(campaignId, char.name), summary };
  }

  /** Soma no placar da luta em andamento. */
  private score(campaignId: string, tokenId: string, add: Partial<FightTally>): void {
    const combat = this.db.getCombat(campaignId);
    if (!combat?.active) return;
    const was = combat.tally?.[tokenId] ?? { damage: 0, hits: 0, healed: 0, downed: [] };
    this.db.saveCombat(campaignId, {
      ...combat,
      tally: {
        ...combat.tally,
        [tokenId]: {
          damage: was.damage + (add.damage ?? 0),
          hits: was.hits + (add.hits ?? 0),
          healed: was.healed + (add.healed ?? 0),
          downed: [...was.downed, ...(add.downed ?? [])],
        },
      },
    });
  }

  public resolveCombatAttack(params: {
    campaignId: string;
    attackerName: string;
    targetName: string;
    enemyMaxHp?: number;
    enemyDefense?: number;
    /** Habilidade da ficha no lugar da arma: gasta PE quando o dado rola e causa o dano dela. */
    abilityName?: string;
    /** Se quem ataca é um jogador conectado, pede o dado a ele em vez de rolar no lugar dele. */
    askPlayer?: boolean;
    /** Sem aviso na crônica: quem chamou registra o resultado. */
    quiet?: boolean;
    /** Recusa, sem andar, quando o alvo está longe demais para este turno. */
    onlyInReach?: boolean;
  }): {
    ok: boolean;
    summary: string;
    hit?: boolean;
    critical?: boolean;
    damage?: number;
    defeated?: boolean;
    roll?: { natural: number; total: number };
  } {
    const refuse = (summary: string) => ({ ok: false, summary });
    const attackerChar = this.findCharacter(params.campaignId, params.attackerName);
    if (attackerChar) {
      const actCheck = checkCharacterCanAct(attackerChar);
      if (!actCheck.ok) return refuse(actCheck.reason);
      if (!canCharacterAttack(attackerChar)) {
        return refuse(`${attackerChar.name} não pode atacar agora (defesa total ou condição impeditiva).`);
      }
    }
    // O custo é conferido agora e cobrado só na hora do dado, para um pedido abandonado não gastar energia.
    const cast = attackerChar && params.abilityName ? useCharacterAbility(attackerChar, params.abilityName) : undefined;
    if (params.abilityName && !attackerChar) return refuse('Só personagens de jogadores usam habilidades da ficha.');
    if (cast && !cast.ok) return refuse(cast.reason);
    const ability = cast?.ability;
    if (ability && !ability.damageDice) return refuse(`"${ability.name}" não causa dano. Use use_ability.`);
    const asksPlayer = Boolean(
      params.askPlayer &&
        attackerChar &&
        this.db.listPlayers(params.campaignId).some((p) => p.id === attackerChar.playerId && p.online)
    );
    if (asksPlayer && this.attackAlreadyRolled(params.campaignId, attackerChar!.name)) {
      return refuse(`Operação rejeitada: ${attackerChar!.name} já rolou o ataque desta vez. Narre o resultado registrado.`);
    }

    const opening = !this.db.getCombat(params.campaignId)?.active;
    if (opening && this.partyDown(params.campaignId)) return refuse('Operação rejeitada: o grupo inteiro está caído. Conte o que vem depois, sem abrir outra luta.');
    if (opening) {
      // O mapa de um combate encerrado não serve de referência: só as fichas dizem quem existe.
      const targetIsCharacter = Boolean(this.findCharacter(params.campaignId, params.targetName));
      if (!attackerChar && !targetIsCharacter) {
        return refuse(`Atacante "${params.attackerName}" não encontrado.`);
      }
      const enemyName = (!attackerChar ? params.attackerName : targetIsCharacter ? '' : params.targetName).trim();
      if (!enemyName && !targetIsCharacter) return refuse('Alvo do ataque não informado.');
      if (!enemyName && !attackerChar) return refuse('Atacante não informado.');
      this.startCombat({
        campaignId: params.campaignId,
        mapTitle: 'Confronto Imediato',
        enemies: enemyName
          ? [
              {
                name: enemyName,
                hp: Math.max(6, params.enemyMaxHp ?? 14),
                defense: Math.max(8, params.enemyDefense ?? 12),
              },
            ]
          : [],
      });
    }

    let map = this.db.getTacticalMap(params.campaignId);
    if (!map) return refuse('Combate ativo sem mapa tático registrado.');
    // Quem está de pé tem preferência, para que nomes repetidos não apontem para um corpo caído.
    const tokens = map.tokens;
    const findToken = (name: string) => {
      const standing = findByName(tokens.filter((t) => t.hpCurrent > 0), name);
      return standing.status === 'missing' ? findByName(tokens, name) : standing;
    };
    const describeMiss = (role: string, name: string, lookup: ReturnType<typeof findToken>) =>
      lookup.status === 'ambiguous'
        ? `${role} "${name}" é ambíguo: ${lookup.options.map((t) => t.name).join(', ')}.`
        : `${role} "${name}" não está no combate ativo. Participantes: ${tokens.map((t) => t.name).join(', ')}.`;

    const attackerLookup = findToken(attackerChar?.name ?? params.attackerName);
    if (attackerLookup.status !== 'found') {
      return refuse(describeMiss('Atacante', params.attackerName, attackerLookup));
    }
    const targetLookup = findToken(params.targetName);
    if (targetLookup.status !== 'found') {
      return refuse(describeMiss('Alvo', params.targetName, targetLookup));
    }
    const attackerToken = attackerLookup.entry;
    const targetToken = targetLookup.entry;
    if (attackerToken.id === targetToken.id) return refuse(`${attackerToken.name} não pode atacar a si mesmo.`);
    if (attackerToken.hpCurrent <= 0) return refuse(`${attackerToken.name} está fora de combate e não pode atacar.`);
    if (targetToken.hpCurrent <= 0) return refuse(`Alvo "${targetToken.name}" já foi derrotado (0 PV).`);

    if (attackerChar) this.markStriker(params.campaignId, attackerChar.name);
    const foughtIn = this.db.getCombat(params.campaignId)!;
    if (!attackerChar && foughtIn.struckIn?.[attackerToken.id] === foughtIn.round) return refuse(`${attackerToken.name} já atacou nesta rodada.`);

    const targetChar = targetToken.characterId
      ? this.db.getCharacterById(params.campaignId, targetToken.characterId)
      : undefined;
    const weapon = ability ? undefined : attackerChar?.inventory.find((i) => i.type === 'weapon' && i.equipped && i.damageDice);
    const attribute: AttributeKey =
      ability?.attribute ?? (attackerChar && attackerChar.attributes.DES > attackerChar.attributes.FOR ? 'DES' : 'FOR');

    const open =
      asksPlayer &&
      !targetChar &&
      this.db.listPendingDiceRequests(params.campaignId).some((r) => !r.resolved && r.attack && r.targetPlayerId === attackerChar!.playerId);
    if (open) return refuse(`Operação rejeitada: ${attackerChar!.name} já tem um ataque esperando o dado.`);

    // Quem ataca anda até alcançar o alvo, com o movimento que resta. O golpe que abre a luta já parte de perto.
    const reach = attackerChar ? (ability ? abilityReach(ability, weapon) : weaponReach(weapon)) : (attackerToken.reach ?? 1);
    const combat = this.db.getCombat(params.campaignId)!;
    const walked = combat.moved?.[attackerToken.id] ?? 0;
    const speed = attackerChar ? characterSpeed(attackerChar) : ENEMY_SPEED;
    const plan = planApproach(map, attackerToken.id, targetToken.id, reach, opening ? Infinity : Math.max(0, speed - walked));
    if (plan?.status === 'far' && params.onlyInReach) return refuse(`${targetToken.name} está longe demais neste turno.`);
    if (plan && plan.cost > 0) {
      map = { ...map, tokens: map.tokens.map((t) => (t.id === attackerToken.id ? { ...t, x: plan.x, y: plan.y } : t)) };
      this.db.saveTacticalMap(params.campaignId, map);
      if (!opening) this.db.saveCombat(params.campaignId, { ...combat, moved: { ...combat.moved, [attackerToken.id]: walked + plan.cost } });
    }
    if (plan?.status === 'far') {
      const summary = `${attackerToken.name} ${plan.cost > 0 ? `avançou ${plan.cost === 1 ? 'uma casa' : `${plan.cost} casas`}, mas ainda não alcança` : 'não alcança'} ${targetToken.name}. Nenhum golpe foi dado.`;
      if (!params.quiet) {
        this.db.addEvent({ campaignId: params.campaignId, type: 'state_change', ...this.eventAudience(params.campaignId), actorName: 'Sistema D20', content: summary });
      }
      return { ok: true, summary };
    }

    if (asksPlayer && attackerChar && !targetChar) {
      this.db.saveDiceRequest({
        id: crypto.randomUUID(),
        campaignId: params.campaignId,
        targetPlayerId: attackerChar.playerId,
        targetCharacterName: attackerChar.name,
        reason: ability ? `${ability.name} contra ${targetToken.name}` : `Atacar ${targetToken.name}${weapon ? ` com ${weapon.name}` : ''}`,
        attribute,
        dc: 0,
        die: 'd20',
        attack: {
          targetName: targetToken.name,
          bonus: attackerChar.attributes[attribute] + 2 + getAttackModifierPenalty(attackerChar),
          ...(ability ? { abilityName: ability.name } : {}),
        },
        ...(this.secretTurns.has(params.campaignId) ? { isPrivate: true } : {}),
        resolved: false,
      });
      return {
        ok: true,
        summary: `${attackerChar.name} vai rolar o ataque contra ${targetToken.name}. Narre só até o golpe partir, sem dizer se acertou.`,
      };
    }

    if (!attackerChar) {
      const now = this.db.getCombat(params.campaignId)!;
      this.db.saveCombat(params.campaignId, { ...now, struckIn: { ...now.struckIn, [attackerToken.id]: now.round } });
    }
    const attackBonus = attackerChar
      ? attackerChar.attributes[attribute] + 2
      : (attackerToken.attackBonus ?? 3) + timed(attackerToken.effects, 'attack');
    const targetDefense = targetChar?.defense ?? targetToken.defense + timed(targetToken.effects, 'reflexos');

    const attackRes = resolveTokenAttack({
      attackerBonus: attackBonus,
      targetDefense,
      damageDice: ability?.damageDice ?? (attackerChar ? (weapon?.damageDice ?? UNARMED_DAMAGE) : (attackerToken.damageDice ?? '1d6+1')),
      critRange: weapon?.critRange,
      critMultiplier: weapon?.critMultiplier,
      attackerPenalty: attackerChar ? getAttackModifierPenalty(attackerChar) : 0,
    });

    if (cast?.character) this.db.saveCharacter(cast.character);

    let nextTargetHp = targetToken.hpCurrent ?? 0;
    let fate = '';
    if (attackRes.hit) {
      if (targetChar) {
        const hurt = applyEffects([targetChar], [{ who: targetChar.name, what: 'hp', change: 'lose', amount: attackRes.damage }]).sheets;
        nextTargetHp = hurt[0].hpCurrent;
        [fate] = this.commitSheets(params.campaignId, [targetChar], hurt);
      } else {
        nextTargetHp = Math.max(0, nextTargetHp - attackRes.damage);
      }

      const nextMap = {
        ...map,
        tokens: map.tokens.map((t) =>
          t.id === targetToken.id ? { ...t, hpCurrent: nextTargetHp } : t
        ),
      };
      this.db.saveTacticalMap(params.campaignId, nextMap);
      const fell = nextTargetHp <= 0 && targetToken.hpCurrent > 0;
      this.score(params.campaignId, attackerToken.id, {
        hits: 1,
        damage: Math.min(attackRes.damage, targetToken.hpCurrent),
        downed: fell ? [targetToken.name] : [],
      });
    }

    const summary = `${attackerToken.name} atacou ${targetToken.name}${ability ? ` com ${ability.name} (-${ability.costPE} PE)` : ''} (d20 ${attackRes.attackRoll} -> total ${attackRes.attackTotal} vs DEF ${targetDefense}): ${
      attackRes.hit
        ? `${attackRes.critical ? 'CRÍTICO! ' : ''}ACERTO (${attackRes.damage} de dano, PV restante ${nextTargetHp}/${targetToken.hpMax}).`
        : 'ERROU.'
    }${fate ? ` ${fate}` : ''}`;

    if (!params.quiet) {
      this.db.addEvent({
        campaignId: params.campaignId,
        type: 'state_change',
        ...this.eventAudience(params.campaignId),
        actorName: 'Sistema D20',
        content: summary,
        metadata: registered('resolve_attack', { attackerName: attackerToken.name, targetName: targetToken.name }, !attackRes.hit),
      });
    }

    return {
      ok: true,
      summary,
      defeated: attackRes.hit && nextTargetHp <= 0,
      roll: { natural: attackRes.attackRoll, total: attackRes.attackTotal },
      hit: attackRes.hit,
      critical: attackRes.critical,
      damage: attackRes.damage,
    };
  }

  public upsertNPC(params: {
    campaignId: string;
    name: string;
    role: string;
    publicSummary: string;
    knows?: string[];
    wants?: string[];
    hiddenAgenda?: string;
    relationshipDelta?: number;
    location?: string;
    status?: NPCEntity['status'];
  }): NPCEntity {
    const existing = this.db
      .listNPCs(params.campaignId)
      .find((n) => normalizeText(n.name) === normalizeText(params.name));

    const npc: NPCEntity = {
      id: existing?.id ?? crypto.randomUUID(),
      campaignId: params.campaignId,
      name: params.name,
      role: params.role || existing?.role || 'Habitante',
      publicSummary: params.publicSummary || existing?.publicSummary || '',
      knows: params.knows ?? existing?.knows ?? [],
      wants: params.wants ?? existing?.wants ?? [],
      hiddenAgenda: params.hiddenAgenda ?? existing?.hiddenAgenda ?? '',
      relationship: Math.max(
        -5,
        Math.min(5, (existing?.relationship ?? 0) + (params.relationshipDelta ?? 0))
      ),
      attitude: undefined as unknown as NPCEntity['attitude'],
      location: params.location ?? existing?.location,
      status: params.status ?? existing?.status ?? 'alive',
      ...(existing?.portraitUrl ? { portraitUrl: existing.portraitUrl } : {}),
    };
    npc.attitude = attitudeFromRelationship(npc.relationship);

    this.db.saveNPC(npc);
    const { targetPlayerId: playerId } = this.eventAudience(params.campaignId);
    if (npc.status === 'dead' && existing?.status !== 'dead') {
      addWorldFact(this.db, params.campaignId, { kind: 'death', text: `${npc.name}, ${npc.role}, morreu.`, people: [npc.name], playerId });
    } else if (npc.status === 'alive' && existing?.status === 'dead') closeDeath(this.db, params.campaignId, npc.name);

    try {
      const existingStatusMem = this.db
        .listCampaignMemories(params.campaignId, { activeOnly: true, subject: npc.name, limit: 10 })
        .find((m) => m.predicate === 'status');

      if (!existingStatusMem) {
        this.db.addCampaignMemory({
          campaignId: params.campaignId,
          memoryType: 'semantic',
          subject: npc.name,
          predicate: 'status',
          object: npc.status,
          aliases: `${npc.role} ${npc.location ?? ''}`.trim(),
          content: `${npc.name} (${npc.role}) está com status ${npc.status}. ${npc.publicSummary}`.trim(),
          status: 'confirmed',
          sourceEventIds: [],
          visibility: 'public',
          knownBy: [],
          importance: 0.75,
          confidence: 1.0,
        });
      } else if (existingStatusMem.object !== npc.status) {
        this.db.supersedeCampaignMemory(params.campaignId, existingStatusMem.id, {
          memoryType: 'semantic',
          subject: npc.name,
          predicate: 'status',
          object: npc.status,
          aliases: `${npc.role} ${npc.location ?? ''}`.trim(),
          content: `${npc.name} (${npc.role}) mudou de ${existingStatusMem.object} para ${npc.status}. ${npc.publicSummary}`.trim(),
          status: 'confirmed',
          sourceEventIds: [],
          visibility: 'public',
          knownBy: [],
          importance: 0.9,
          confidence: 1.0,
        });
      }
    } catch {
      // Non-fatal if campaign_memories table unavailable in legacy mock
    }

    return npc;
  }

  public updateWorldMap(params: {
    campaignId: string;
    title?: string;
    addOrUpdateNodes?: Array<{
      id: string;
      name: string;
      type: MapNode['type'];
      x: number;
      y: number;
      discovered: boolean;
      description: string;
    }>;
    addRoutes?: MapRoute[];
    partyNodeId?: string;
  }) {
    const current = this.db.getWorldMap(params.campaignId);
    const nodes = [...current.nodes];
    const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
    const at = (v: unknown, min: number, max: number, was?: number) => {
      const n = v === undefined || v === null || v === '' ? NaN : Number(v);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : (was ?? (min + max) / 2);
    };
    /** O Mestre cita o lugar pelo identificador ou pelo nome. */
    const place = (ref: unknown) => nodes.find((n) => n.id === text(ref)) ?? nodes.find((n) => normalizeText(n.name) === normalizeText(text(ref)) && normalizeText(n.name));

    for (const incoming of params.addOrUpdateNodes ?? []) {
      if (!incoming || typeof incoming !== 'object') continue;
      const was = place(incoming.id) ?? place(incoming.name);
      const name = text(incoming.name) || was?.name;
      if (!name) continue;
      const node: MapNode = {
        id: was?.id ?? (text(incoming.id) || normalizeText(name).replace(/ /g, '-') || crypto.randomUUID()),
        name,
        type: MAP_NODE_TYPES.find((t) => t === incoming.type) ?? was?.type ?? 'landmark',
        x: at(incoming.x, 60, 940, was?.x),
        y: at(incoming.y, 60, 640, was?.y),
        // Lugar já descoberto não volta a ser segredo.
        discovered: was?.discovered || String(incoming.discovered) === 'true' || (!was && incoming.discovered === undefined),
        description: text(incoming.description) || was?.description || '',
      };
      if (was) nodes[nodes.indexOf(was)] = node;
      else nodes.push(node);
    }

    const routes = [...current.routes];
    for (const r of params.addRoutes ?? []) {
      const from = place(r?.from)?.id;
      const to = place(r?.to)?.id;
      if (!from || !to || from === to) continue;
      if (routes.some((ex) => (ex.from === from && ex.to === to) || (ex.from === to && ex.to === from))) continue;
      const dangerLevel = (['safe', 'moderate', 'deadly'] as const).find((d) => d === r.dangerLevel);
      routes.push({ from, to, ...(dangerLevel ? { dangerLevel } : {}) });
    }

    const party = place(params.partyNodeId)?.id ?? current.partyNodeId;
    const nextMap = {
      ...current,
      title: params.title ?? current.title,
      // Onde o grupo está não pode ser um lugar desconhecido.
      nodes: nodes.map((n) => (n.id === party && !n.discovered ? { ...n, discovered: true } : n)),
      routes,
      partyNodeId: party,
    };
    this.db.saveWorldMap(params.campaignId, nextMap);
    return nextMap;
  }

  public updateNarrativePlan(campaignId: string, input: Partial<NarrativePlan> & { worldBible?: string; resolvedThreats?: string[]; endedItems?: string[] }): NarrativePlan {
    // As ameaças distantes são do servidor: o Mestre só as encerra pelo título.
    const { resolvedThreats = [], endedItems = [], distantThreats: _server, ...partial } = input;
    const current = this.db.getCampaignSecrets(campaignId);
    const solved = (title: string) => resolvedThreats.some((t) => alike(t, title));
    const nextPlan: NarrativePlan = {
      ...current.narrativePlan,
      ...partial,
    };
    // Cada lista soma: um mistério novo não apaga os outros. Sai só o que foi dado por encerrado, e o mais antigo quando a lista enche.
    for (const key of PLAN_LISTS) {
      const open = (current.narrativePlan[key] ?? []).filter((x) => !endedItems.some((e) => sameText(e, x)));
      const added = (partial[key] ?? []).filter((x, i, all) => !open.some((y) => sameText(x, y)) && all.findIndex((y) => sameText(x, y)) === i);
      nextPlan[key] = [...open, ...added].slice(-MAX_PLAN_ITEMS);
    }
    let distant = (current.narrativePlan.distantThreats ?? []).filter((t) => !solved(t.title));
    const left = current.narrativePlan.approachingDanger;
    if (left && solved(left.title)) {
      nextPlan.approachingDanger = undefined;
    } else if (left && !left.triggered && partial.approachingDanger?.title && !alike(left.title, partial.approachingDanger.title, 0.5)) {
      distant = [...distant, { ...left, roundsSinceAdvance: 0 }].slice(-MAX_DISTANT_THREATS);
    }
    if (partial.approachingDanger) {
      // Um perigo que volta a rondar o grupo continua de onde estava.
      const back = distant.find((t) => alike(t.title, partial.approachingDanger!.title ?? '', 0.8));
      distant = distant.filter((t) => t !== back);
      const prev = back ? { ...back, rumor: undefined } : current.narrativePlan.approachingDanger;
      const incoming = partial.approachingDanger;
      const same = Boolean(prev && normalizeText(prev.title) === normalizeText(incoming.title ?? prev.title));
      const maxProgress = Math.max(2, Number(incoming.maxProgress ?? (same ? prev!.maxProgress : 4)) || 4);
      const asked = Number(incoming.progress ?? (same ? prev!.progress : 0)) || 0;
      // No mesmo perigo, o Mestre pode acelerar ou recuar um passo, mas não zerar o relógio.
      const floor = same ? Math.max(0, prev!.progress - 1) : 0;
      nextPlan.approachingDanger = {
        ...(same ? prev : {}),
        ...incoming,
        title: incoming.title ?? prev?.title ?? 'Perigo em aproximação',
        description: incoming.description ?? (same ? prev!.description : ''),
        preventionClues: incoming.preventionClues ?? (same ? prev!.preventionClues : []),
        maxProgress,
        progress: Math.min(maxProgress, Math.max(floor, asked)),
        triggered: same ? prev!.triggered : false,
      };
    }
    nextPlan.distantThreats = distant;
    this.db.updateCampaignSecrets(campaignId, {
      worldBible: partial.worldBible ?? current.worldBible,
      narrativePlan: nextPlan,
    });
    return nextPlan;
  }

  /** Uma rodada do grupo passou: a cada duas, o perigo avança; cheio e narrado, ele fica como concretizado. */
  public advanceDangerClock(campaignId: string, arrived: boolean): void {
    const { narrativePlan } = this.db.getCampaignSecrets(campaignId);
    const distantThreats = narrativePlan.distantThreats?.map((t) => {
      const waited = (t.roundsSinceAdvance ?? 0) + 1;
      const moves = waited >= 4 && t.progress < t.maxProgress;
      return { ...t, progress: t.progress + (moves ? 1 : 0), roundsSinceAdvance: moves ? 0 : waited, ...(moves ? { rumor: true } : {}) };
    });
    const danger = narrativePlan.approachingDanger;
    if (!danger || danger.triggered) {
      if (distantThreats?.length) this.db.updateCampaignSecrets(campaignId, { narrativePlan: { ...narrativePlan, distantThreats } });
      return;
    }
    const rounds = (danger.roundsSinceAdvance ?? 0) + 1;
    const advances = !arrived && rounds >= 2 && danger.progress < danger.maxProgress;
    this.db.updateCampaignSecrets(campaignId, {
      narrativePlan: {
        ...narrativePlan,
        ...(distantThreats ? { distantThreats } : {}),
        approachingDanger: {
          ...danger,
          triggered: arrived,
          progress: danger.progress + (advances ? 1 : 0),
          roundsSinceAdvance: advances ? 0 : rounds,
        },
      },
    });
  }

  /** A ameaça distante que avançou e ainda não virou assunto. Em combate, a notícia espera. */
  public pendingRumor(campaignId: string): { title: string; hint: string } | undefined {
    if (this.db.getCombat(campaignId)?.active) return undefined;
    const threat = this.db.getCampaignSecrets(campaignId).narrativePlan.distantThreats?.find((t) => t.rumor);
    if (!threat) return undefined;
    const done = threat.progress >= threat.maxProgress;
    return {
      title: threat.title,
      hint: done
        ? `[NOTÍCIA DE LONGE] Ninguém impediu "${threat.title}" e aconteceu, longe daqui: ${threat.description} A notícia chega agora, por alguém ou algum sinal desta cena, com uma consequência concreta. Responda antes às ações dos jogadores.`
        : `[NOTÍCIA DE LONGE] "${threat.title}" avançou sem o grupo (${threat.progress} de ${threat.maxProgress}): ${threat.description} Faça chegar um boato ou sinal disso, em uma ou duas frases, sem explicar tudo. Responda antes às ações dos jogadores.`,
    };
  }

  /** A notícia chegou. A ameaça que se completou deixa de correr e vira consequência. */
  public rumorTold(campaignId: string, title: string): void {
    const { narrativePlan } = this.db.getCampaignSecrets(campaignId);
    const threat = narrativePlan.distantThreats?.find((t) => t.title === title);
    if (!threat) return;
    const done = threat.progress >= threat.maxProgress;
    this.db.updateCampaignSecrets(campaignId, {
      narrativePlan: {
        ...narrativePlan,
        distantThreats: narrativePlan.distantThreats!.flatMap((t) => (t !== threat ? [t] : done ? [] : [{ ...t, rumor: false }])),
        ...(done ? { pendingConsequences: [...narrativePlan.pendingConsequences, `${threat.title} aconteceu sem o grupo`].slice(-8) } : {}),
      },
    });
  }

  public startCombat(params: {
    campaignId: string;
    mapTitle: string;
    scenery?: string;
    enemies: EnemySetup[];
  }) {
    const chars = this.db.listCharacters(params.campaignId);
    // Inimigos de mesmo nome recebem número: sem isso, ninguém saberia qual deles foi atingido.
    const totals = new Map<string, number>();
    // A IA às vezes manda "14" ou "+4" no lugar do número.
    const number = (v: unknown) => (v === undefined || v === null || v === '' ? NaN : Number(v));
    const foes = params.enemies.slice(0, MAX_ENEMIES);
    for (const e of foes) totals.set(e.name, (totals.get(e.name) ?? 0) + 1);
    const seen = new Map<string, number>();
    const enemies = foes.map((e) => {
      const n = (seen.get(e.name) ?? 0) + 1;
      seen.set(e.name, n);
      return {
        ...e,
        name: totals.get(e.name)! > 1 ? `${e.name} ${n}` : e.name,
        hp: number(e.hp) > 0 ? Math.round(number(e.hp)) : 12,
        defense: Number.isFinite(number(e.defense)) ? Math.round(number(e.defense)) : 12,
        attackBonus: Number.isFinite(number(e.attackBonus)) ? Math.round(number(e.attackBonus)) : undefined,
        damageDice: /^\s*\d+d\d+\s*([+-]\s*\d+)?\s*$/i.test(String(e.damageDice)) ? String(e.damageDice).replace(/\s/g, '') : undefined,
        ranged: typeof e.ranged === 'boolean' ? e.ranged : undefined,
      };
    });
    const campaign = this.db.getCampaignById(params.campaignId);
    const scenery = pickScenery(params.scenery, params.mapTitle, campaign?.currentScene, campaign?.theme);
    const tacticalMap = createBattleMap(params.mapTitle, scenery, chars, enemies);
    this.db.saveTacticalMap(params.campaignId, tacticalMap);
    const combat = startCombatState(params.campaignId, chars, tacticalMap);
    this.db.saveCombat(params.campaignId, combat);

    this.db.addEvent({
      campaignId: params.campaignId,
      type: 'system',
      visibility: 'public',
      content: `Combate iniciado em ${params.mapTitle}! Ordem de iniciativa definida.`,
    });

    return { combat, tacticalMap };
  }

  /** Herói criado com a luta em andamento: sem lugar na ordem, ele só assistiria até o fim. */
  public joinCombat(campaignId: string, hero: Character): void {
    const combat = this.db.getCombat(campaignId);
    const map = this.db.getTacticalMap(campaignId);
    if (!combat?.active || !map || combat.initiativeOrder.some((e) => e.characterId === hero.id)) return;
    const joined = joinBattle(combat, map, hero);
    this.db.saveTacticalMap(campaignId, joined.map);
    this.db.saveCombat(campaignId, joined.combat);
  }

  public movePlayerToken(campaignId: string, playerId: string, targetX: number, targetY: number) {
    const tMap = this.db.getTacticalMap(campaignId);
    if (!tMap) return { ok: false, reason: 'Nenhum mapa tático ativo.' };
    const char = this.db.getCharacterByPlayerId(campaignId, playerId);
    if (!char) return { ok: false, reason: 'Personagem não encontrado.' };

    const token = tMap.tokens.find((t) => t.characterId === char.id);
    if (!token) return { ok: false, reason: 'Token do personagem não está no mapa.' };

    const combat = this.db.getCombat(campaignId);
    if (combat?.active) {
      const activeEntry = combat.initiativeOrder[combat.currentTurnIndex];
      if (activeEntry && activeEntry.tokenId !== token.id) {
        return { ok: false, reason: `Aguarde seu turno (turno de ${activeEntry.name}).` };
      }
    }
    if (char.hpCurrent <= 0) return { ok: false, reason: `${char.name} está caído e não consegue andar.` };

    const res = moveTokenOnGrid(tMap, token.id, targetX, targetY);
    if (!res.ok) return res;
    if (combat?.active) {
      const walked = combat.moved?.[token.id] ?? 0;
      const left = Math.max(0, characterSpeed(char) - walked);
      const cost = reachable(tMap, token, left).get(`${targetX},${targetY}`);
      if (cost === undefined) {
        return { ok: false, reason: left > 0 ? `Longe demais: ${left === 1 ? 'resta 1 casa' : `restam ${left} casas`} neste turno.` : 'Você já andou tudo neste turno.' };
      }
      this.db.saveCombat(campaignId, { ...combat, moved: { ...combat.moved, [token.id]: walked + cost } });
    }
    this.db.saveTacticalMap(campaignId, res.map);
    if (combat?.active && tMap.tiles[targetY][targetX] === 'hazard') {
      this.updateCharacterState({ campaignId, characterName: char.name, hpDelta: -rollDice(4, 1)[0] });
    }
    return res;
  }

  public updateTacticalMapToken(
    campaignId: string,
    tokenIdOrName: string,
    updates: { x?: number; y?: number; hpDelta?: number }
  ): TacticalMapState | undefined {
    const tMap = this.db.getTacticalMap(campaignId);
    if (!tMap) return undefined;
    let nextMap = tMap;
    const lookup = findByName(tMap.tokens, tokenIdOrName);
    const token =
      tMap.tokens.find((t) => t.id === tokenIdOrName) ?? (lookup.status === 'found' ? lookup.entry : undefined);
    if (!token) return undefined;

    if (typeof updates.x === 'number' && typeof updates.y === 'number') {
      const moved = moveTokenOnGrid(nextMap, token.id, updates.x, updates.y);
      if (moved.ok) nextMap = moved.map;
    }
    const tokenChar = token.characterId ? this.db.getCharacterById(campaignId, token.characterId) : undefined;
    if (typeof updates.hpDelta === 'number' && tokenChar) {
      // O PV do personagem mora na ficha; o token apenas o espelha.
      this.db.saveTacticalMap(campaignId, nextMap);
      this.updateCharacterState({ campaignId, characterName: tokenChar.name, hpDelta: updates.hpDelta });
      return this.db.getTacticalMap(campaignId);
    }
    if (typeof updates.hpDelta === 'number') {
      nextMap = {
        ...nextMap,
        tokens: nextMap.tokens.map((t) =>
          t.id === token.id
            ? { ...t, hpCurrent: Math.max(0, Math.min(t.hpMax, t.hpCurrent + updates.hpDelta!)) }
            : t
        ),
      };
    }
    this.db.saveTacticalMap(campaignId, nextMap);
    return nextMap;
  }

  /** O grupo tem fichas e ninguém está de pé. */
  public partyDown(campaignId: string): boolean {
    const heroes = this.db.listCharacters(campaignId);
    return heroes.length > 0 && heroes.every((c) => c.hpCurrent <= 0);
  }

  /** Depois de uma derrota, quem não morreu volta com 1 PV: sem isso, ninguém mais poderia agir. */
  public wakeSurvivors(campaignId: string): void {
    for (const c of this.db.listCharacters(campaignId)) {
      if (c.hpCurrent > 0 || c.conditions.includes('Morto')) continue;
      this.updateCharacterState({ campaignId, characterName: c.name, hpDelta: 1 - c.hpCurrent });
    }
  }

  /** Outro herói no lugar de quem morreu: chega no mesmo nível e com o que importa para a missão. O anterior vira parte do mundo. */
  public replaceFallen(fallen: Character, next: Character): Character {
    const { campaignId } = fallen;
    let xp = 0;
    for (let level = 1; level < fallen.level; level++) xp += level * 100;
    const grown = applyXpChange(next, xp).character;
    const hero = syncCharacterDefenses({ ...grown, hpCurrent: grown.hpMax, peCurrent: grown.peMax, inventory: [...grown.inventory, ...fallen.inventory.filter((i) => i.type === 'quest')] });
    this.db.runInTransaction(campaignId, () => {
      this.db.saveNPC({
        id: `heroi-${fallen.id}`,
        campaignId,
        name: fallen.name,
        role: `${fallen.archetype}, herói caído`,
        publicSummary: `Fez parte do grupo até morrer. ${fallen.appearance ?? ''}`.trim(),
        knows: [],
        wants: [],
        hiddenAgenda: '',
        relationship: 0,
        status: 'dead',
        portraitUrl: fallen.portraitUrl,
      });
      this.db.deleteCharacter(campaignId, fallen.id);
      this.db.saveCharacter(hero);
    });
    return hero;
  }

  /** Avança para o próximo participante apto; encerra o combate quando nenhum inimigo resta de pé. */
  public nextCombatTurn(campaignId: string): CombatState | undefined {
    const combat = this.db.getCombat(campaignId);
    if (!combat || !combat.active) return undefined;
    const enemies = this.db.getTacticalMap(campaignId)?.tokens.filter((t) => t.kind === 'enemy') ?? [];
    const defeated = new Set(enemies.filter((t) => t.hpCurrent <= 0).map((t) => t.id));
    if (enemies.length > 0 && defeated.size === enemies.length) return this.endCombat(campaignId);

    // Caídos perdem a vez; sem ninguém do grupo de pé, a luta acaba.
    const characters = this.db.listCharacters(campaignId);
    const canAct = (id?: string) => {
      const c = characters.find((ch) => ch.id === id);
      return Boolean(c && c.hpCurrent > 0 && !c.conditions.includes('Morto'));
    };
    const heroes = combat.initiativeOrder.filter((e) => e.kind === 'player');
    if (heroes.length > 0 && !heroes.some((e) => canAct(e.characterId))) return this.endCombat(campaignId);
    const skips = (entry: (typeof combat.initiativeOrder)[number]) =>
      defeated.has(entry.tokenId) || (entry.kind === 'player' && !canAct(entry.characterId));

    let next = advanceTurn(combat);
    for (let i = 1; i < combat.initiativeOrder.length; i++) {
      if (!skips(next.initiativeOrder[next.currentTurnIndex])) break;
      next = advanceTurn(next);
    }
    this.db.saveCombat(campaignId, next);
    this.expireEffects(campaignId, combat, next);
    if (next.round > combat.round) {
      this.applyBleedingRound(campaignId);
      // Quem estava de pé e desmaiou de sangrar agora não recebe a vez.
      const current = next.initiativeOrder[next.currentTurnIndex];
      const fainted = current.characterId && canAct(current.characterId) && (this.db.getCharacterById(campaignId, current.characterId)?.hpCurrent ?? 0) <= 0;
      if (fainted) return this.nextCombatTurn(campaignId);
    }
    return next;
  }

  /** Proteção do jogador vence no começo da vez dele; medo do inimigo, no fim da vez dele, para sempre pegar um ataque. */
  private expireEffects(campaignId: string, before: CombatState, after: CombatState): void {
    const ended = before.initiativeOrder[before.currentTurnIndex];
    const map = this.db.getTacticalMap(campaignId);
    if (map && ended.kind === 'enemy' && map.tokens.some((t) => t.id === ended.tokenId && t.effects?.length)) {
      this.db.saveTacticalMap(campaignId, {
        ...map,
        tokens: map.tokens.map((t) => (t.id === ended.tokenId ? { ...t, effects: t.effects?.filter((e) => e.untilRound > before.round) } : t)),
      });
    }
    const starting = after.initiativeOrder[after.currentTurnIndex];
    const char = starting.characterId ? this.db.getCharacterById(campaignId, starting.characterId) : undefined;
    // A postura vale uma rodada: na própria vez, o jogador escolhe de novo.
    const lasting = char?.effects?.filter((e) => e.untilRound > after.round) ?? [];
    if (char && (char.stance !== 'normal' || lasting.length < (char.effects?.length ?? 0))) {
      this.db.saveCharacter(syncCharacterDefenses({ ...char, effects: lasting, stance: 'normal' }));
    }
  }

  /** O último inimigo caiu: a luta acaba antes da cena, para a vitória ser contada nela. */
  public closeWonFight(campaignId: string): void {
    if (!this.db.getCombat(campaignId)?.active) return;
    const enemies = this.db.getTacticalMap(campaignId)?.tokens.filter((t) => t.kind === 'enemy') ?? [];
    if (enemies.length > 0 && enemies.every((t) => t.hpCurrent <= 0)) this.endCombat(campaignId);
  }

  /** Desfaz uma luta que nunca deveria ter começado: sem placar, sem vitória e sem o inimigo no mapa. */
  public dropFight(campaignId: string): void {
    const combat = this.db.getCombat(campaignId);
    const map = this.db.getTacticalMap(campaignId);
    if (combat) this.db.saveCombat(campaignId, { ...combat, active: false });
    if (map) this.db.saveTacticalMap(campaignId, { ...map, tokens: map.tokens.filter((t) => t.kind !== 'enemy') });
    for (const c of this.db.listCharacters(campaignId)) {
      if (c.effects?.length || c.stance !== 'normal') this.db.saveCharacter(syncCharacterDefenses({ ...c, effects: [], stance: 'normal' }));
    }
  }

  public endCombat(campaignId: string) {
    const combat = this.db.getCombat(campaignId);
    if (!combat?.active) return combat;
    const ended = { ...combat, active: false };
    this.db.saveCombat(campaignId, ended);
    for (const c of this.db.listCharacters(campaignId)) {
      if (c.effects?.length || c.stance !== 'normal') this.db.saveCharacter(syncCharacterDefenses({ ...c, effects: [], stance: 'normal' }));
    }

    const tokens = this.db.getTacticalMap(campaignId)?.tokens ?? [];
    const side = (kind: TacticalToken['kind']) => tokens.filter((t) => t.kind === kind);
    const up = (kind: TacticalToken['kind']) => side(kind).filter((t) => t.hpCurrent > 0);
    const tally = (t: TacticalToken) => combat.tally?.[t.id] ?? { damage: 0, hits: 0, healed: 0, downed: [] };
    const heroes = side('player').map((t) => {
      const { damage, hits, healed, downed } = tally(t);
      const did = [
        hits ? `${damage} de dano em ${hits === 1 ? '1 acerto' : `${hits} acertos`}` : '',
        healed ? `curou ${healed}` : '',
        downed.length ? `derrubou ${list(downed)}` : '',
      ].filter(Boolean);
      return `${t.name}: ${did.join(', ') || (t.hpCurrent > 0 ? 'saiu de pé' : 'caiu na luta')}`;
    });
    const against = side('enemy').reduce((sum, t) => sum + tally(t).damage, 0);
    const fled = up('enemy').map((t) => t.name);
    const rounds = combat.round === 1 ? '1 rodada' : `${combat.round} rodadas`;
    this.db.addEvent({
      campaignId,
      type: 'system',
      visibility: 'public',
      content: fled.length === 0 ? `Vitória em ${rounds}` : up('player').length === 0 ? `O grupo caiu em ${rounds}` : `A luta terminou em ${rounds}`,
      metadata: {
        card: 'fight',
        detail: [...heroes, ...(against ? [`Inimigos: ${against} de dano no grupo`] : []), ...(fled.length ? [`Ainda de pé: ${list(fled)}`] : [])].join('\n'),
      },
    });
    return ended;
  }

  /** Outra história na mesma mesa: os heróis chegam inteiros a um mundo que não guarda nada da anterior. */
  public beginNewStory(campaignId: string, premise: GeneratedPremise, roles?: StoryRoles): void {
    const before = this.db.getCampaignById(campaignId);
    const old = before?.title;
    const since = new Date().toISOString();
    this.db.clearStory(campaignId, since);
    this.db.addEvent({ campaignId, type: 'system', visibility: 'public', content: `${old ? `"${old}" ficou para trás. ` : ''}Começa outra história: ${premise.title}.` });
    this.db.saveRoles(campaignId, roles);
    for (const c of this.db.listCharacters(campaignId)) {
      if (c.conditions.includes('Morto')) continue;
      this.db.saveCharacter(syncCharacterDefenses({ ...redress(c, before?.roles, roles), hpCurrent: c.hpMax, peCurrent: c.peMax, conditions: [], effects: [], stance: 'normal' }));
    }
    this.db.updateCampaignMeta(campaignId, {
      title: premise.title,
      theme: premise.theme,
      publicBriefing: premise.publicBriefing,
      currentScene: premise.openingScene,
      objectives: [],
      tensionLevel: 1,
      atmosphere: 'Expectativa e descoberta',
      suggestedActions: premise.suggestedActions,
      sceneImageUrl: '',
      sceneImagePrompt: premise.imagePrompt,
      phase: 'active',
    });
    this.db.updateCampaignSecrets(campaignId, { worldBible: premise.worldBible });
    this.db.saveWorldMap(campaignId, { title: `Mapa de ${premise.title}`, theme: premise.theme, nodes: [], routes: [] });
    this.updateWorldMap({ campaignId, addOrUpdateNodes: premise.mapNodes, partyNodeId: premise.mapNodes[0]?.id });
    this.db.addEvent({ campaignId, type: 'narration', visibility: 'public', actorName: 'Mestre', content: premise.openingNarration });
  }

  public advancePhase(campaignId: string, phase: CampaignPhase) {
    this.db.updateCampaignMeta(campaignId, { phase });
  }
}
