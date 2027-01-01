import crypto from 'node:crypto';
import type { Socket } from 'socket.io';
import type { AttributeKey, GmNote } from '@rpg/shared';
import { ATTRIBUTE_KEYS } from '@rpg/shared';
import { askMaster } from '../ai/askMaster.js';
import type { AIOrchestrator } from '../ai/orchestrator.js';
import type { GameDatabase } from '../db/database.js';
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
  sync: () => void;
  /** O Mestre está escrevendo: nada que mexa na ficha entra no meio da cena. */
  busy: () => boolean;
  /** Volta a rodada; com `again`, o Mestre responde de novo às mesmas ações. */
  revertTurn: (again: boolean) => Promise<void>;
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

  const revert = (again: boolean) => async () => {
    if (!playerId && !isHost) return;
    if (!isHost && db.listPlayers(campaignId).length > 1) return void fail('Em grupo, só o anfitrião volta a rodada.');
    await ctx.revertTurn(again);
  };
  socket.on('table:undo_turn', revert(false));
  socket.on('table:retry_turn', revert(true));
}
