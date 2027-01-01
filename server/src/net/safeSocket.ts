import type { Socket } from 'socket.io';

/**
 * Um erro em qualquer mensagem de um aparelho vira um aviso para ele, e nunca derruba o servidor de todas as mesas.
 * Chamar antes de registrar os eventos.
 */
export function guardSocket(socket: Socket): void {
  const on = socket.on.bind(socket) as (event: string, listener: (...args: unknown[]) => void) => Socket;
  const failed = (event: string, err: unknown) => {
    console.error(`[Mesa] Falha em "${event}":`, err);
    socket.emit('error:message', 'Isso não funcionou agora. Tente de novo.');
  };
  socket.on = ((event: string, listener: (...args: unknown[]) => unknown) =>
    on(event, (...args) => {
      try {
        void Promise.resolve(listener(...args)).catch((err) => failed(event, err));
      } catch (err) {
        failed(event, err);
      }
    })) as typeof socket.on;
}
