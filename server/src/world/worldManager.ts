import crypto from 'node:crypto';
import type {
  AdminXRayState,
  AttributeKey,
  CampaignPhase,
  CampaignPublicState,
  Character,
  CombatStance,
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
  TacticalMapState,
} from '@rpg/shared';
import { ATTRIBUTE_LABELS, ATTR_SCORE_CAP, CONDITION_RULES, EQUIPMENT_CATALOG, SKILLS, scoreToModifier } from '@rpg/shared';
import { GameDatabase } from '../db/database.js';
import { resolveCheck } from '../engine/dice.js';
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
import { advanceTurn, createDefaultDungeonMap, moveTokenOnGrid, resolveTokenAttack, startCombatState } from '../engine/combat.js';
import {
  checkCharacterCanAct,
  consumeInventoryItem,
  findByName,
  normalizeText,
  transferCharacterGold,
  useCharacterAbility,
} from '../engine/transactions.js';

/** Dano de quem ataca sem arma equipada. */
const UNARMED_DAMAGE = '1d4';
/** Dano de uma arma que não consta no catálogo de regras. */
const UNKNOWN_WEAPON_DAMAGE = '1d6';

type NewItem = { name: string; type?: InventoryItem['type']; description?: string; quantity?: number };

function canonicalCondition(name: string): string {
  const target = normalizeText(name);
  return Object.keys(CONDITION_RULES).find((c) => normalizeText(c) === target) ?? name.trim();
}

/** Acrescenta o item à ficha com as estatísticas oficiais; a primeira arma ou armadura já fica equipada. */
function withItem(char: Character, item: NewItem): Character {
  const quantity = item.quantity ?? 1;
  const key = normalizeText(item.name);
  if (char.inventory.some((i) => normalizeText(i.name) === key)) {
    return {
      ...char,
      inventory: char.inventory.map((i) =>
        normalizeText(i.name) === key ? { ...i, quantity: i.quantity + quantity } : i
      ),
    };
  }
  const stats = Object.entries(EQUIPMENT_CATALOG).find(([name]) => normalizeText(name) === key)?.[1];
  const type = stats?.type ?? item.type ?? 'misc';
  const wearable = type === 'weapon' || type === 'armor';
  const added: InventoryItem = {
    ...(type === 'weapon' ? { damageDice: UNKNOWN_WEAPON_DAMAGE } : {}),
    ...stats,
    id: crypto.randomUUID(),
    name: item.name.trim(),
    type,
    quantity,
    description: item.description ?? 'Item obtido na aventura.',
    ...(wearable ? { equipped: !char.inventory.some((i) => i.type === type && i.equipped) } : {}),
  };
  return { ...char, inventory: [...char.inventory, added] };
}

function invalidQuantity(quantity: number | undefined): boolean {
  return quantity !== undefined && (!Number.isInteger(quantity) || quantity <= 0);
}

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
      skill: params.skill,
      dc: params.dc,
      die: params.die ?? 'd20',
      advantage: params.advantage,
      disadvantage: params.disadvantage,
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
      playerName: player?.name ?? 'Jogador',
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

    return { result, event };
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
    tickBleeding?: boolean;
    firstAidRoll?: number;
    healerLevel?: number;
  }): { updated?: Character; ok: boolean; failed?: boolean; changed?: boolean; summary: string } {
    let char = this.findCharacter(params.campaignId, params.characterName);
    if (!char) {
      return { ok: false, failed: true, summary: `Personagem "${params.characterName}" não encontrado.` };
    }

    const before = char;
    const changes: string[] = [];
    const addCondition = params.addCondition ? canonicalCondition(params.addCondition) : undefined;
    const removeCondition = params.removeCondition ? canonicalCondition(params.removeCondition) : undefined;

    if (typeof params.hpDelta === 'number' && params.hpDelta !== 0) {
      char = applyHpChange(char, params.hpDelta);
      changes.push(`HP ${params.hpDelta > 0 ? '+' : ''}${params.hpDelta} (${char.hpCurrent}/${char.hpMax})`);
    }
    if (typeof params.peDelta === 'number' && params.peDelta !== 0) {
      if (params.peDelta < 0 && char.peCurrent + params.peDelta < 0) {
        return {
          ok: false,
          failed: true,
          summary: `Operação rejeitada: "${char.name}" possui ${char.peCurrent} PE, insuficiente para gastar ${Math.abs(params.peDelta)} PE.`,
        };
      }
      char = applyPeChange(char, params.peDelta);
      changes.push(`PE ${params.peDelta > 0 ? '+' : ''}${params.peDelta} (${char.peCurrent}/${char.peMax})`);
    }
    if (typeof params.xpDelta === 'number' && params.xpDelta > 0) {
      const res = applyXpChange(char, params.xpDelta);
      char = res.character;
      changes.push(`+${params.xpDelta} XP${res.leveledUp ? ` (SUBIU PARA NÍVEL ${char.level}!)` : ''}`);
    }
    if (typeof params.goldDelta === 'number' && params.goldDelta !== 0) {
      const goldTx = transferCharacterGold(char, params.goldDelta);
      if (!goldTx.ok || !goldTx.character) {
        return { ok: false, failed: true, summary: goldTx.reason };
      }
      char = goldTx.character;
      changes.push(`Ouro ${params.goldDelta > 0 ? '+' : ''}${params.goldDelta} (${char.gold} PO)`);
    }
    if (params.addItem) {
      const qty = params.addItem.quantity ?? 1;
      if (!params.addItem.name?.trim() || invalidQuantity(params.addItem.quantity)) {
        return { ok: false, failed: true, summary: 'Operação rejeitada: item sem nome ou com quantidade inválida.' };
      }
      char = withItem(char, params.addItem);
      changes.push(`+Item: ${params.addItem.name}${qty > 1 ? ` (x${qty})` : ''}`);
    }
    if (params.removeItemName) {
      const itemTx = consumeInventoryItem(char, params.removeItemName, 1);
      if (!itemTx.ok || !itemTx.character) {
        return { ok: false, failed: true, summary: itemTx.reason };
      }
      char = itemTx.character;
      changes.push(`-Item: ${itemTx.consumedItem?.name ?? params.removeItemName}`);
    }
    if (params.equipItemName) {
      const found = findByName(char.inventory, params.equipItemName);
      if (found.status !== 'found' || (found.entry.type !== 'weapon' && found.entry.type !== 'armor')) {
        return {
          ok: false,
          failed: true,
          summary: `Operação rejeitada: "${char.name}" não possui arma ou armadura "${params.equipItemName}".`,
        };
      }
      const target = found.entry;
      if (!target.equipped) {
        char = {
          ...char,
          inventory: char.inventory.map((i) =>
            i.id === target.id ? { ...i, equipped: true } : i.type === target.type ? { ...i, equipped: false } : i
          ),
        };
        changes.push(`Equipado: ${target.name}`);
      }
    }
    if (addCondition === 'Morto' && !char.conditions.includes('Morto')) {
      // Morte declarada leva o PV ao limite: a ficha nunca mostra um morto com vida.
      char = applyHpChange(char, -(char.hpMax + Math.abs(char.deathThreshold ?? 0) + Math.abs(char.hpCurrent)));
      changes.push(`HP ${char.hpCurrent}/${char.hpMax}`);
    } else if (addCondition && !char.conditions.includes(addCondition)) {
      char = { ...char, conditions: [...char.conditions, addCondition] };
      changes.push(`+Condição: ${addCondition}`);
    }
    if (removeCondition && char.conditions.includes(removeCondition)) {
      if (char.hpCurrent <= 0 && (removeCondition === 'Morto' || removeCondition === 'Inconsciente')) {
        return {
          ok: false,
          failed: true,
          summary: `Operação rejeitada: ${char.name} está com ${char.hpCurrent} PV; recupere PV antes de remover "${removeCondition}".`,
        };
      }
      char = { ...char, conditions: char.conditions.filter((c) => c !== removeCondition) };
      changes.push(`-Condição: ${removeCondition}`);
    } else if (removeCondition === 'Morto' && before.conditions.includes('Morto')) {
      changes.push('-Condição: Morto');
    }
    if (params.stance) {
      char = { ...char, stance: params.stance };
      changes.push(`Postura: ${params.stance}`);
    }
    if (params.tickBleeding) {
      const bleed = tickBleeding(char);
      char = bleed.character;
      if (bleed.bled) changes.push(`Sangramento (-1 PV, atual: ${char.hpCurrent})`);
    }
    if (typeof params.firstAidRoll === 'number') {
      const aid = applyFirstAid(params.healerLevel ?? 1, char, params.firstAidRoll);
      char = aid.character;
      if (aid.success) {
        changes.push(`Primeiros Socorros (+${aid.healed} PV, Sangramento estancado)`);
      } else {
        changes.push('Primeiros Socorros falhou (CD 15)');
      }
    }

    char = syncCharacterDefenses(char);
    this.db.saveCharacter(char);

    // Sync token HP if tactical map exists
    const tMap = this.db.getTacticalMap(params.campaignId);
    if (tMap) {
      const updatedTokens = tMap.tokens.map((t) =>
        t.characterId === char!.id ? { ...t, hpCurrent: char!.hpCurrent, hpMax: char!.hpMax } : t
      );
      this.db.saveTacticalMap(params.campaignId, { ...tMap, tokens: updatedTokens });
    }

    const fate = this.describeFate(before, char);
    const summary = `${char.name}: ${changes.join(', ') || 'sem alterações'}${fate ? `. ${fate}` : ''}`;
    if (changes.length > 0) {
      this.db.addEvent({
        campaignId: params.campaignId,
        type: 'state_change',
        ...this.eventAudience(params.campaignId),
        actorName: char.name,
        content: summary,
        ...(char.level > before.level ? { metadata: { card: 'level_up', detail: `${char.name} chegou ao nível ${char.level}` } } : {}),
      });
    }

    return { ok: true, updated: char, changed: changes.length > 0, summary };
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

  /** Frase oficial quando a mudança derruba ou mata o personagem. */
  /** O jogador rolou o próprio ataque: acerto e dano saem juntos, do mesmo motor dos inimigos. */
  private executeAttackRoll(req: DiceRollRequest, playerName: string): { result: DiceRollResult; event: GameEvent; summary: string } {
    const { campaignId, targetCharacterName: attackerName } = req;
    this.db.saveDiceRequest({ ...req, resolved: true });
    const res = this.resolveCombatAttack({ campaignId, attackerName, targetName: req.attack!.targetName, abilityName: req.attack!.abilityName, quiet: true });
    if (!res.ok || !res.roll) throw new Error(res.summary);
    const attack = { targetName: req.attack!.targetName, hit: Boolean(res.hit), damage: res.damage ?? 0, defeated: Boolean(res.defeated) };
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
      metadata: { ...result, detail } as unknown as Record<string, unknown>,
    });
    return { result, event, summary: res.summary };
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
    const gold = params.gold ?? 0;
    if (invalidQuantity(params.quantity) || !Number.isFinite(gold) || gold < 0) {
      return refuse('Operação rejeitada: quantidade ou valor inválido.');
    }
    if (!itemName && (params.action !== 'give' || gold === 0)) {
      return refuse('Operação rejeitada: informe o item negociado.');
    }

    let giver = char;
    let receiver: Character | undefined;
    let goldReceived = 0;
    let itemLabel = itemName;
    if (params.action === 'buy') {
      if (params.gold === undefined) return refuse('Operação rejeitada: informe o preço total da compra.');
      const paid = transferCharacterGold(char, -gold);
      if (!paid.ok || !paid.character) return refuse(paid.reason);
      giver = withItem(paid.character, {
        name: itemName,
        type: params.itemType,
        description: params.description,
        quantity,
      });
    } else {
      if (params.action === 'give') {
        receiver = this.findCharacter(params.campaignId, params.recipientName ?? '');
        if (!receiver) return refuse(`Operação rejeitada: destinatário "${params.recipientName ?? ''}" não encontrado.`);
        if (receiver.id === char.id) return refuse('Operação rejeitada: o destinatário é o próprio personagem.');
      }
      let moved: InventoryItem | undefined;
      if (itemName) {
        const taken = consumeInventoryItem(giver, itemName, quantity);
        if (!taken.ok || !taken.character) return refuse(taken.reason);
        giver = taken.character;
        moved = taken.consumedItem;
        itemLabel = moved?.name ?? itemName;
      }
      if (receiver) {
        const paid = transferCharacterGold(giver, -gold);
        if (!paid.ok || !paid.character) return refuse(paid.reason);
        giver = paid.character;
        receiver = { ...receiver, gold: receiver.gold + gold };
        if (moved) receiver = withItem(receiver, { ...moved, quantity });
      } else {
        if (gold > 500) return refuse('Operação rejeitada: a venda excede o limite de 500 PO.');
        goldReceived = gold;
        giver = { ...giver, gold: giver.gold + gold };
      }
    }

    const label = itemLabel ? `${quantity}x ${itemLabel}` : '';
    const summary =
      params.action === 'buy'
        ? `${char.name} comprou ${label} por ${gold} PO (${char.gold} -> ${giver.gold} PO).`
        : params.action === 'sell'
        ? `${char.name} vendeu ${label} por ${goldReceived} PO (${char.gold} -> ${giver.gold} PO).`
        : `${char.name} entregou ${[label, gold > 0 ? `${gold} PO` : ''].filter(Boolean).join(' e ')} a ${receiver!.name}.`;

    this.db.runInTransaction(params.campaignId, () => {
      this.db.saveCharacter(syncCharacterDefenses(giver));
      if (receiver) this.db.saveCharacter(syncCharacterDefenses(receiver));
      this.db.addEvent({
        campaignId: params.campaignId,
        type: 'state_change',
        ...this.eventAudience(params.campaignId),
        actorName: char.name,
        content: summary,
      });
    });
    return { ok: true, summary };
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
    const tx = consumeInventoryItem(char, params.itemName, params.quantity ?? 1);
    if (!tx.ok || !tx.character) {
      return { ok: false, summary: tx.reason };
    }
    this.db.saveCharacter(tx.character);
    this.db.addEvent({
      campaignId: params.campaignId,
      type: 'state_change',
      ...this.eventAudience(params.campaignId),
      actorName: tx.character.name,
      content: tx.reason,
    });
    return { ok: true, updated: tx.character, summary: tx.reason };
  }

  public useAbilityForCharacter(params: {
    campaignId: string;
    characterName: string;
    abilityName: string;
  }): { ok: boolean; updated?: Character; summary: string } {
    const char = this.findCharacter(params.campaignId, params.characterName);
    if (!char) {
      return { ok: false, summary: `Personagem "${params.characterName}" não encontrado.` };
    }
    const tx = useCharacterAbility(char, params.abilityName);
    if (!tx.ok || !tx.character) {
      return { ok: false, summary: tx.reason };
    }
    this.db.saveCharacter(tx.character);
    this.db.addEvent({
      campaignId: params.campaignId,
      type: 'state_change',
      ...this.eventAudience(params.campaignId),
      actorName: tx.character.name,
      content: tx.reason,
    });
    return { ok: true, updated: tx.character, summary: tx.reason };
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

    if (!this.db.getCombat(params.campaignId)?.active) {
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

    const map = this.db.getTacticalMap(params.campaignId);
    if (!map) return refuse('Combate ativo sem mapa tático registrado.');
    // Quem está de pé tem preferência, para que nomes repetidos não apontem para um corpo caído.
    const findToken = (name: string) => {
      const standing = findByName(map.tokens.filter((t) => t.hpCurrent > 0), name);
      return standing.status === 'missing' ? findByName(map.tokens, name) : standing;
    };
    const describeMiss = (role: string, name: string, lookup: ReturnType<typeof findToken>) =>
      lookup.status === 'ambiguous'
        ? `${role} "${name}" é ambíguo: ${lookup.options.map((t) => t.name).join(', ')}.`
        : `${role} "${name}" não está no combate ativo. Participantes: ${map.tokens.map((t) => t.name).join(', ')}.`;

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

    const targetChar = targetToken.characterId
      ? this.db.getCharacterById(params.campaignId, targetToken.characterId)
      : undefined;
    const weapon = ability ? undefined : attackerChar?.inventory.find((i) => i.type === 'weapon' && i.equipped && i.damageDice);
    const attribute: AttributeKey =
      ability?.attribute ?? (attackerChar && attackerChar.attributes.DES > attackerChar.attributes.FOR ? 'DES' : 'FOR');

    if (asksPlayer && attackerChar && !targetChar) {
      const open = this.db
        .listPendingDiceRequests(params.campaignId)
        .some((r) => !r.resolved && r.attack && r.targetPlayerId === attackerChar.playerId);
      if (open) return refuse(`Operação rejeitada: ${attackerChar.name} já tem um ataque esperando o dado.`);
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

    const attackBonus = attackerChar
      ? attackerChar.attributes[attribute] + 2
      : (attackerToken.attackBonus ?? 3);
    const targetDefense = targetChar?.defense ?? targetToken.defense;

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
        const updatedTarget = applyHpChange(targetChar, -attackRes.damage);
        this.db.saveCharacter(updatedTarget);
        nextTargetHp = updatedTarget.hpCurrent;
        fate = this.describeFate(targetChar, updatedTarget);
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
      .find((n) => n.name.toLowerCase() === params.name.toLowerCase());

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
    };
    npc.attitude = attitudeFromRelationship(npc.relationship);

    this.db.saveNPC(npc);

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

    for (const incoming of params.addOrUpdateNodes ?? []) {
      const idx = nodes.findIndex((n) => n.id === incoming.id);
      if (idx >= 0) {
        nodes[idx] = { ...nodes[idx], ...incoming };
      } else {
        nodes.push({
          ...incoming,
          x: Math.max(60, Math.min(940, incoming.x)),
          y: Math.max(60, Math.min(640, incoming.y)),
        });
      }
    }

    const routes = [...current.routes];
    for (const r of params.addRoutes ?? []) {
      const exists = routes.some(
        (ex) => (ex.from === r.from && ex.to === r.to) || (ex.from === r.to && ex.to === r.from)
      );
      if (!exists) routes.push(r);
    }

    const nextMap = {
      ...current,
      title: params.title ?? current.title,
      nodes,
      routes,
      partyNodeId: params.partyNodeId ?? current.partyNodeId,
    };
    this.db.saveWorldMap(params.campaignId, nextMap);
    return nextMap;
  }

  public updateNarrativePlan(campaignId: string, partial: Partial<NarrativePlan> & { worldBible?: string }): NarrativePlan {
    const current = this.db.getCampaignSecrets(campaignId);
    const nextPlan: NarrativePlan = {
      ...current.narrativePlan,
      ...partial,
    };
    if (partial.approachingDanger) {
      const prev = current.narrativePlan.approachingDanger;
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
    this.db.updateCampaignSecrets(campaignId, {
      worldBible: partial.worldBible ?? current.worldBible,
      narrativePlan: nextPlan,
    });
    return nextPlan;
  }

  /** Uma rodada do grupo passou: a cada duas, o perigo avança; cheio e narrado, ele fica como concretizado. */
  public advanceDangerClock(campaignId: string, arrived: boolean): void {
    const { narrativePlan } = this.db.getCampaignSecrets(campaignId);
    const danger = narrativePlan.approachingDanger;
    if (!danger || danger.triggered) return;
    const rounds = (danger.roundsSinceAdvance ?? 0) + 1;
    const advances = !arrived && rounds >= 2 && danger.progress < danger.maxProgress;
    this.db.updateCampaignSecrets(campaignId, {
      narrativePlan: {
        ...narrativePlan,
        approachingDanger: {
          ...danger,
          triggered: arrived,
          progress: danger.progress + (advances ? 1 : 0),
          roundsSinceAdvance: advances ? 0 : rounds,
        },
      },
    });
  }

  public startCombat(params: {
    campaignId: string;
    mapTitle: string;
    enemies: Array<{ name: string; hp: number; defense: number; attackBonus?: number; damageDice?: string }>;
  }) {
    const chars = this.db.listCharacters(params.campaignId);
    // Inimigos de mesmo nome recebem número: sem isso, ninguém saberia qual deles foi atingido.
    const totals = new Map<string, number>();
    for (const e of params.enemies) totals.set(e.name, (totals.get(e.name) ?? 0) + 1);
    const seen = new Map<string, number>();
    const enemies = params.enemies.map((e) => {
      const n = (seen.get(e.name) ?? 0) + 1;
      seen.set(e.name, n);
      return {
        ...e,
        name: totals.get(e.name)! > 1 ? `${e.name} ${n}` : e.name,
        hp: Number.isFinite(e.hp) && e.hp > 0 ? Math.round(e.hp) : 12,
        defense: Number.isFinite(e.defense) ? e.defense : 12,
      };
    });
    const tacticalMap = createDefaultDungeonMap(params.mapTitle, chars, enemies);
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

    const res = moveTokenOnGrid(tMap, token.id, targetX, targetY);
    if (res.ok) {
      this.db.saveTacticalMap(campaignId, res.map);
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

  /** Avança para o próximo participante apto; encerra o combate quando nenhum inimigo resta de pé. */
  public nextCombatTurn(campaignId: string) {
    const combat = this.db.getCombat(campaignId);
    if (!combat || !combat.active) return undefined;
    const enemies = this.db.getTacticalMap(campaignId)?.tokens.filter((t) => t.kind === 'enemy') ?? [];
    const defeated = new Set(enemies.filter((t) => t.hpCurrent <= 0).map((t) => t.id));
    if (enemies.length > 0 && defeated.size === enemies.length) return this.endCombat(campaignId);

    // Caídos perdem a vez enquanto alguém do grupo estiver de pé; sem ninguém de pé, a mesa ainda pode passar turnos.
    const characters = this.db.listCharacters(campaignId);
    const canAct = (id?: string) => {
      const c = characters.find((ch) => ch.id === id);
      return Boolean(c && c.hpCurrent > 0 && !c.conditions.includes('Morto'));
    };
    const someoneStanding = combat.initiativeOrder.some((e) => e.kind === 'player' && canAct(e.characterId));
    const skips = (entry: (typeof combat.initiativeOrder)[number]) =>
      defeated.has(entry.tokenId) || (someoneStanding && entry.kind === 'player' && !canAct(entry.characterId));

    let next = advanceTurn(combat);
    for (let i = 1; i < combat.initiativeOrder.length; i++) {
      if (!skips(next.initiativeOrder[next.currentTurnIndex])) break;
      next = advanceTurn(next);
    }
    this.db.saveCombat(campaignId, next);
    if (next.round > combat.round) this.applyBleedingRound(campaignId);
    return next;
  }

  public endCombat(campaignId: string) {
    const combat = this.db.getCombat(campaignId);
    if (!combat) return undefined;
    const ended = { ...combat, active: false };
    this.db.saveCombat(campaignId, ended);
    this.db.addEvent({
      campaignId,
      type: 'system',
      visibility: 'public',
      content: 'O combate foi encerrado.',
    });
    return ended;
  }

  public advancePhase(campaignId: string, phase: CampaignPhase) {
    this.db.updateCampaignMeta(campaignId, { phase });
  }
}
