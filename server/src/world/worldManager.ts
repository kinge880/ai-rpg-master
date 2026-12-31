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
  MapNode,
  MapRoute,
  NPCEntity,
  NarrativePlan,
  PublicNPC,
  TacticalMapState,
} from '@rpg/shared';
import { SKILLS } from '@rpg/shared';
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
  transferCharacterGold,
  useCharacterAbility,
} from '../engine/transactions.js';

/** Dano de quem ataca sem arma equipada. */
const UNARMED_DAMAGE = '1d4';

export class WorldManager {
  constructor(private db: GameDatabase) {}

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
  }): { result: DiceRollResult; event: GameEvent } {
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
      visibility: 'public',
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
    addItem?: { name: string; type?: 'weapon' | 'armor' | 'consumable' | 'quest' | 'misc'; description?: string; quantity?: number };
    removeItemName?: string;
    addCondition?: string;
    removeCondition?: string;
    stance?: CombatStance;
    tickBleeding?: boolean;
    firstAidRoll?: number;
    healerLevel?: number;
  }): { updated?: Character; ok: boolean; failed?: boolean; summary: string } {
    let char = this.findCharacter(params.campaignId, params.characterName);
    if (!char) {
      return { ok: false, failed: true, summary: `Personagem "${params.characterName}" não encontrado.` };
    }

    const changes: string[] = [];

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
      const existing = char.inventory.find(
        (i) => i.name.toLowerCase() === params.addItem!.name.toLowerCase()
      );
      if (existing) {
        existing.quantity += params.addItem.quantity ?? 1;
      } else {
        char.inventory.push({
          id: crypto.randomUUID(),
          name: params.addItem.name,
          type: params.addItem.type ?? 'misc',
          quantity: params.addItem.quantity ?? 1,
          description: params.addItem.description ?? 'Item obtido na aventura.',
        });
      }
      changes.push(`+Item: ${params.addItem.name}`);
    }
    if (params.removeItemName) {
      const itemTx = consumeInventoryItem(char, params.removeItemName, 1);
      if (!itemTx.ok || !itemTx.character) {
        return { ok: false, failed: true, summary: itemTx.reason };
      }
      char = itemTx.character;
      changes.push(`-Item: ${itemTx.consumedItem?.name ?? params.removeItemName}`);
    }
    if (params.addCondition && !char.conditions.includes(params.addCondition)) {
      char.conditions = [...char.conditions, params.addCondition];
      changes.push(`+Condição: ${params.addCondition}`);
    }
    if (params.removeCondition) {
      char.conditions = char.conditions.filter((c) => c !== params.removeCondition);
      changes.push(`-Condição: ${params.removeCondition}`);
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

    const summary = `${char.name}: ${changes.join(', ') || 'sem alterações'}`;
    if (changes.length > 0) {
      this.db.addEvent({
        campaignId: params.campaignId,
        type: 'state_change',
        visibility: 'public',
        actorName: char.name,
        content: summary,
      });
    }

    return { ok: true, updated: char, summary };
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
      visibility: 'public',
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
      visibility: 'public',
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
  }): { ok: boolean; summary: string; hit?: boolean; critical?: boolean; damage?: number } {
    const refuse = (summary: string) => ({ ok: false, summary });
    const attackerChar = this.findCharacter(params.campaignId, params.attackerName);
    if (attackerChar) {
      const actCheck = checkCharacterCanAct(attackerChar);
      if (!actCheck.ok) return refuse(actCheck.reason);
      if (!canCharacterAttack(attackerChar)) {
        return refuse(`${attackerChar.name} não pode atacar agora (defesa total ou condição impeditiva).`);
      }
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
    const weapon = attackerChar?.inventory.find((i) => i.type === 'weapon' && i.equipped && i.damageDice);

    const attackBonus = attackerChar
      ? Math.max(attackerChar.attributes.FOR, attackerChar.attributes.DES) + 2
      : (attackerToken.attackBonus ?? 3);
    const targetDefense = targetChar?.defense ?? targetToken.defense;

    const attackRes = resolveTokenAttack({
      attackerBonus: attackBonus,
      targetDefense,
      damageDice: attackerChar ? (weapon?.damageDice ?? UNARMED_DAMAGE) : (attackerToken.damageDice ?? '1d6+1'),
      critRange: weapon?.critRange,
      critMultiplier: weapon?.critMultiplier,
      attackerPenalty: attackerChar ? getAttackModifierPenalty(attackerChar) : 0,
    });

    let nextTargetHp = targetToken.hpCurrent ?? 0;
    if (attackRes.hit) {
      if (targetChar) {
        const updatedTarget = applyHpChange(targetChar, -attackRes.damage);
        this.db.saveCharacter(updatedTarget);
        nextTargetHp = updatedTarget.hpCurrent;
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

    const summary = `${attackerToken.name} atacou ${targetToken.name} (d20 ${attackRes.attackRoll} -> total ${attackRes.attackTotal} vs DEF ${targetDefense}): ${
      attackRes.hit
        ? `${attackRes.critical ? 'CRÍTICO! ' : ''}ACERTO (${attackRes.damage} de dano, PV restante ${nextTargetHp}/${targetToken.hpMax}).`
        : 'ERROU.'
    }`;

    this.db.addEvent({
      campaignId: params.campaignId,
      type: 'state_change',
      visibility: 'public',
      actorName: 'Sistema D20',
      content: summary,
    });

    return {
      ok: true,
      summary,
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
    this.db.updateCampaignSecrets(campaignId, {
      worldBible: partial.worldBible ?? current.worldBible,
      narrativePlan: nextPlan,
    });
    return nextPlan;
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

    let next = advanceTurn(combat);
    for (let i = 1; i < combat.initiativeOrder.length; i++) {
      if (!defeated.has(next.initiativeOrder[next.currentTurnIndex].tokenId)) break;
      next = advanceTurn(next);
    }
    this.db.saveCombat(campaignId, next);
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
