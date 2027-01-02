import type { Character, TacticalToken } from '@rpg/shared';
import { abilityEffect, abilityOffers, canReach, characterSpeed, isCompanion, planApproach, squaresBetween, weaponReach } from '@rpg/shared';
import type { GameDatabase } from '../db/database.js';
import { checkCharacterCanAct } from '../engine/transactions.js';
import type { WorldManager } from '../world/worldManager.js';

/** A IA joga por este assento: aliado do grupo, ou alguém fora da mesa que deixou isso autorizado. */
export function playsItself(db: GameDatabase, campaignId: string, playerId?: string): boolean {
  if (!playerId) return false;
  return isCompanion(playerId) || (db.getAbsence(campaignId).active.includes(playerId) && !db.listPlayers(campaignId).find((p) => p.id === playerId)?.online);
}

export const autoPlayed = (db: GameDatabase, campaignId: string): Character[] =>
  db.listCharacters(campaignId).filter((c) => playsItself(db, campaignId, c.playerId));

/** Quem tem jogador vem primeiro; o aliado da IA, por último. */
export const playersFirst = (chars: Character[]): Character[] => [...chars].sort((a, b) => Number(isCompanion(a.playerId)) - Number(isCompanion(b.playerId)));

/** O que o Mestre precisa saber sobre quem não tem jogador na cadeira. */
export function autoPlayedLines(db: GameDatabase, campaignId: string): string[] {
  const all = autoPlayed(db, campaignId);
  const allies = all.filter((c) => isCompanion(c.playerId)).map((c) => `${c.name} (${c.archetype})`);
  const away = all.filter((c) => !isCompanion(c.playerId)).map((c) => c.name);
  return [
    ...(allies.length
      ? [`ALIADO DO GRUPO, guiado por você: ${allies.join(', ')}. Apoia com uma ação pequena ou uma opinião curta, nunca decide pelo grupo, não resolve o problema no lugar dos jogadores nem rouba a cena. Em combate, o servidor joga a vez dele: não use resolve_attack por ele.`]
      : []),
    ...(away.length
      ? [`AUSENTE, com autorização do dono: ${away.join(', ')}. Acompanha o grupo em segundo plano. Nenhuma decisão importante, promessa, compra, gasto ou mudança de atitude em nome dele. Em combate, o servidor joga a vez dele.`]
      : []),
  ];
}

/** O aliado da IA não tem quem gaste os pontos de nível por ele. */
export function growCompanions(db: GameDatabase, world: WorldManager, campaignId: string): void {
  for (const c of db.listCharacters(campaignId)) {
    if (!isCompanion(c.playerId)) continue;
    for (let n = c.abilityPicks ?? 0; n > 0; n--) {
      const offer = abilityOffers(db.getCharacterById(campaignId, c.id)!, db.getCampaignById(campaignId)?.roles)[0];
      if (!offer || !world.learnAbility(campaignId, c.name, offer.id).ok) break;
    }
    const byStrength = (Object.keys(c.attributes) as Array<keyof Character['attributes']>).sort((a, b) => c.attributes[b] - c.attributes[a]);
    for (let n = c.attributePoints ?? 0; n > 0; n--) {
      if (!byStrength.some((key) => world.raiseAttribute(campaignId, c.name, key).ok)) break;
    }
  }
}

/**
 * Joga uma vez de combate sem perguntar a ninguém: socorre quem está mal, ataca quem alcança ou se aproxima.
 * Quem está só ausente não gasta energia nem habilidade do dono. Devolve o que aconteceu, para o Mestre narrar.
 */
export function playAutoTurn(db: GameDatabase, world: WorldManager, campaignId: string, playerId: string): string {
  const me = db.getCharacterByPlayerId(campaignId, playerId);
  if (!me) return '';
  const act = checkCharacterCanAct(me);
  if (!act.ok) return act.reason;
  const ally = isCompanion(playerId);
  const grid = () => db.getTacticalMap(campaignId);
  const token = () => grid()?.tokens.find((t) => t.characterId === me.id);
  const stepsLeft = () => Math.max(0, characterSpeed(me) - (db.getCombat(campaignId)?.moved?.[token()?.id ?? ''] ?? 0));
  /** Anda até alcançar o alvo; devolve se chegou. */
  const approach = (target: TacticalToken, reach: number): boolean => {
    const map = grid();
    const self = token();
    if (!map || !self) return false;
    const plan = planApproach(map, self.id, target.id, reach, stepsLeft());
    if (plan && plan.cost > 0) world.movePlayerToken(campaignId, playerId, plan.x, plan.y);
    const now = token();
    return Boolean(now && canReach(map, now, target, reach));
  };

  const map = grid();
  const self = token();
  if (!map || !self) return '';

  const cure = ally ? me.abilities.find((a) => abilityEffect(a)?.kind === 'heal' && a.costPE <= me.peCurrent) : undefined;
  if (cure) {
    const hurt = db
      .listCharacters(campaignId)
      .filter((c) => c.hpCurrent <= c.hpMax * 0.35)
      .sort((a, b) => a.hpCurrent - b.hpCurrent);
    for (const c of hurt) {
      const at = map.tokens.find((t) => t.characterId === c.id);
      const reach = abilityEffect(cure)!.reach;
      if (!at || planApproach(map, self.id, at.id, reach, stepsLeft())?.status === 'far') continue;
      if (c.id !== me.id) approach(at, reach);
      const used = world.useAbilityForCharacter({ campaignId, characterName: me.name, abilityName: cure.name, targetName: c.name });
      if (used.ok) return used.summary;
    }
  }

  const foes = map.tokens
    .filter((t) => t.kind === 'enemy' && t.hpCurrent > 0)
    .sort((a, b) => squaresBetween(self, a) - squaresBetween(self, b) || a.hpCurrent - b.hpCurrent);
  // O golpe especial fica para quando a energia sobra: parte dela é a cura de alguém.
  const reserve = cure ? cure.costPE : 0;
  const strike = ally ? me.abilities.find((a) => a.damageDice && a.costPE + reserve <= me.peCurrent) : undefined;
  for (const abilityName of strike ? [strike.name, undefined] : [undefined]) {
    for (const foe of foes) {
      const hit = world.resolveCombatAttack({ campaignId, attackerName: me.name, targetName: foe.name, abilityName, onlyInReach: true });
      if (hit.ok) return hit.summary;
    }
  }
  if (foes[0]) {
    approach(foes[0], weaponReach(me.inventory.find((i) => i.type === 'weapon' && i.equipped)));
    return `${me.name} avança na direção de ${foes[0].name}, ainda sem alcançar.`;
  }
  return `${me.name} mantém a guarda.`;
}
