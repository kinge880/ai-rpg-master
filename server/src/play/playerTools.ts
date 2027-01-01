import crypto from 'node:crypto';
import type { Socket } from 'socket.io';
import type { AttributeKey, GmNote, WorldFact } from '@rpg/shared';
import { ATTRIBUTE_KEYS } from '@rpg/shared';
import { askMaster } from '../ai/askMaster.js';
import { buildFaithfulPortraitPrompt } from '../media/portraitPrompt.js';
import type { ImageGenerator } from '../media/imageGenerator.js';
import { resolveVisualStyle } from '../media/visualStyle.js';
import type { AIOrchestrator } from '../ai/orchestrator.js';
import type { GameDatabase } from '../db/database.js';
import { normalizeText } from '../engine/transactions.js';
import { factsFor } from '../world/worldFacts.js';
import type { WorldManager } from '../world/worldManager.js';

const MAX_NOTES = 10;
const MAX_NOTE_LENGTH = 300;

export interface PlayerToolsContext {
  socket: Socket;
  campaignId: string;
  playerId: string;
  isHost: boolean;
  db: GameDatabase;
  world: WorldManager;
  ai: AIOrchestrator;
  imageGen?: ImageGenerator;
  sync: () => void;
  /** O Mestre está escrevendo: nada que mexa na ficha entra no meio da cena. */
  busy: () => boolean;
  /** Volta a rodada; com `again`, o Mestre responde de novo às mesmas ações. */
  revertTurn: (again: boolean) => Promise<void>;
  /** Corta a cena atual e narra outra coisa. */
  changeSubject: () => Promise<void>;
}

/** O que o jogador faz fora da própria ação: notas, dúvidas, equipamento, evolução e voltar atrás. */
export function registerPlayerTools(ctx: PlayerToolsContext): void {
  const { socket, campaignId, playerId, isHost, db, world } = ctx;
  const fail = (message: string) => socket.emit('error:message', message);
  const ownCharacter = () => {
    if (ctx.busy()) {
      fail('Espere o Mestre terminar de escrever.');
      return undefined;
    }
    return playerId ? db.getCharacterByPlayerId(campaignId, playerId) : undefined;
  };

  // Com a mesa em pausa, nada anda: só a própria pausa e o som respondem.
  socket.use(([event], next) => {
    if (String(event).startsWith('table:comfort_') || event === 'client:audio' || !db.isComfortPaused(campaignId)) return next();
    fail('A mesa está em pausa.');
  });

  // Qualquer um para a cena. O pedido não leva nome, nem na tela, nem nos eventos, nem no registro do servidor.
  socket.on('table:comfort_pause', () => {
    if ((!playerId && !isHost) || db.isComfortPaused(campaignId)) return;
    db.setComfortPause(campaignId, true);
    ctx.sync();
  });

  socket.on('table:comfort_resume', async (payload?: { change?: boolean; avoid?: string }) => {
    if ((!playerId && !isHost) || !db.isComfortPaused(campaignId)) return;
    const avoid = String(payload?.avoid ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (avoid) {
      const limits = db.getCampaignById(campaignId)?.contentLimits;
      db.updateCampaignMeta(campaignId, { contentLimits: [limits, avoid].filter(Boolean).join('; ') });
    }
    db.setComfortPause(campaignId, false);
    ctx.sync();
    if (payload?.change) await ctx.changeSubject();
  });

  const ownFact = (id?: string) => factsFor(db.getWorldFacts(campaignId), playerId).find((f) => f.id === id);

  socket.on('table:edit_fact', (payload?: { id?: string; text?: string; pinned?: boolean; status?: 'open' | 'closed' }) => {
    const fact = (playerId || isHost) && ownFact(payload?.id);
    if (!fact) return;
    const text = typeof payload?.text === 'string' ? payload.text.replace(/\s+/g, ' ').trim().slice(0, 240) : '';
    const next: WorldFact = {
      ...fact,
      ...(text && text !== fact.text ? { text, edited: true } : {}),
      ...(typeof payload?.pinned === 'boolean' ? { pinned: payload.pinned } : {}),
      ...(payload?.status === 'open' || payload?.status === 'closed' ? { status: payload.status } : {}),
    };
    db.saveWorldFacts(campaignId, db.getWorldFacts(campaignId).map((f) => (f.id === fact.id ? next : f)));
    ctx.sync();
  });

  socket.on('table:delete_fact', (payload?: { id?: string }) => {
    const fact = (playerId || isHost) && ownFact(payload?.id);
    if (!fact) return;
    db.saveWorldFacts(campaignId, db.getWorldFacts(campaignId).filter((f) => f.id !== fact.id));
    ctx.sync();
  });

  // Só quando alguém pede: a fila de imagens é uma só, e a cena tem prioridade.
  socket.on('table:npc_portrait', async (payload: { id?: string } | undefined, reply?: (r: { error?: string }) => void) => {
    if (typeof reply !== 'function') return;
    const find = () => db.listNPCs(campaignId).find((n) => n.id === payload?.id);
    const npc = find();
    if ((!playerId && !isHost) || !npc || npc.portraitUrl) return reply({});
    const cfg = db.getInternalAIConfig();
    if (cfg.imageProvider === 'off' || !ctx.imageGen) return reply({ error: 'As imagens estão desligadas no painel do anfitrião.' });
    try {
      const camp = db.getCampaignById(campaignId);
      const seen = Object.entries(db.getVisualCanon(campaignId).others).find(([n]) => normalizeText(n) === normalizeText(npc.name))?.[1];
      // Se uma cena já mostrou esta pessoa, o retrato segue o mesmo rosto; senão, as cenas passam a seguir o retrato.
      const prompt = seen
        ? `upper-body RPG character portrait, ${seen}`
        : await buildFaithfulPortraitPrompt({ appearance: npc.publicSummary, race: ' ', archetype: npc.role, theme: camp?.theme }, ctx.ai, cfg);
      const portraitUrl = await ctx.imageGen.generateCharacterPortrait(prompt, cfg, { style: resolveVisualStyle(camp?.visualStyle, camp?.theme) });
      const latest = find();
      if (!portraitUrl || !latest) return reply({ error: 'O retrato não ficou pronto. Tente de novo em instantes.' });
      db.saveNPC({ ...latest, portraitUrl });
      if (!seen) {
        const canon = db.getVisualCanon(campaignId);
        db.saveVisualCanon(campaignId, { ...canon, others: { ...canon.others, [npc.name]: prompt.replace(/^[^,]*portrait,\s*/i, '').slice(0, 180) } });
      }
      reply({});
      ctx.sync();
    } catch (err) {
      console.warn('[Retrato]', err);
      reply({ error: 'O retrato não ficou pronto. Tente de novo em instantes.' });
    }
  });

  // Conversa do grupo: vale a qualquer momento, até com o Mestre escrevendo, e não conta como ação.
  socket.on('player:table_talk', (payload?: { text?: string }) => {
    const text = String(payload?.text ?? '').trim().slice(0, 500);
    if (!playerId || !text) return;
    const name = db.getCharacterByPlayerId(campaignId, playerId)?.name ?? db.listPlayers(campaignId).find((p) => p.id === playerId)?.name;
    db.addEvent({ campaignId, type: 'table_talk', visibility: 'public', actorName: name ?? 'Jogador', content: text });
    ctx.sync();
  });

  socket.on('table:save_note', (payload?: { id?: string; text?: string }) => {
    if (!playerId && !isHost) return;
    const text = String(payload?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE_LENGTH);
    if (!text) return;
    const notes = db.getGmNotes(campaignId);
    if (payload?.id) {
      db.saveGmNotes(campaignId, notes.map((n) => (n.id === payload.id ? { ...n, text } : n)));
    } else {
      if (notes.length >= MAX_NOTES) return void fail(`O Mestre acompanha até ${MAX_NOTES} notas. Apague uma antes.`);
      const author = db.listPlayers(campaignId).find((p) => p.id === playerId)?.name ?? 'Anfitrião';
      const note: GmNote = { id: crypto.randomUUID(), text, author };
      db.saveGmNotes(campaignId, [...notes, note]);
    }
    ctx.sync();
  });

  socket.on('table:delete_note', (payload?: { id?: string }) => {
    if (!playerId && !isHost) return;
    db.saveGmNotes(campaignId, db.getGmNotes(campaignId).filter((n) => n.id !== payload?.id));
    ctx.sync();
  });

  socket.on('player:ask_gm', async (payload: { text?: string } | undefined, reply?: (r: { answer?: string; error?: string }) => void) => {
    const question = String(payload?.text ?? '').trim().slice(0, 500);
    if (!playerId || !question || typeof reply !== 'function') return;
    try {
      reply({ answer: await askMaster(db, ctx.ai, campaignId, playerId, question) });
    } catch (err) {
      console.warn('[Perguntar ao Mestre]', err);
      reply({ error: 'O Mestre não conseguiu responder agora. Tente de novo em instantes.' });
    }
  });

  socket.on('player:equip_item', (payload?: { itemId?: string }) => {
    const me = ownCharacter();
    const item = me?.inventory.find((i) => i.id === payload?.itemId);
    if (!me || !item) return;
    const res = world.updateCharacterState({ campaignId, characterName: me.name, equipItemName: item.name });
    if (!res.ok) return void fail(res.summary);
    ctx.sync();
  });

  socket.on('player:drop_item', (payload?: { itemId?: string }) => {
    const me = ownCharacter();
    const item = me?.inventory.find((i) => i.id === payload?.itemId);
    if (!me || !item) return;
    const res = world.updateCharacterState({ campaignId, characterName: me.name, removeItemName: item.name });
    if (!res.ok) return void fail(res.summary);
    ctx.sync();
  });

  socket.on('player:raise_attribute', (payload?: { attribute?: AttributeKey }) => {
    const me = ownCharacter();
    if (!me || !payload?.attribute || !ATTRIBUTE_KEYS.includes(payload.attribute)) return;
    const res = world.raiseAttribute(campaignId, me.name, payload.attribute);
    if (!res.ok) return void fail(res.summary);
    ctx.sync();
  });

  socket.on('player:learn_ability', (payload?: { abilityId?: string }) => {
    const me = ownCharacter();
    if (!me || !payload?.abilityId) return;
    const res = world.learnAbility(campaignId, me.name, payload.abilityId);
    if (!res.ok) return void fail(res.summary);
    ctx.sync();
  });

  const revert = (again: boolean) => async () => {
    if (!playerId && !isHost) return;
    if (!isHost && db.listPlayers(campaignId).length > 1) return void fail('Em grupo, só o anfitrião volta a rodada.');
    await ctx.revertTurn(again);
  };
  socket.on('table:undo_turn', revert(false));
  socket.on('table:retry_turn', revert(true));
}
