import type { FastifyReply, FastifyRequest } from 'fastify';

/** Limite por aparelho para rotas abertas que gastam a cota de IA do anfitrião. */
export function rateLimit(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const now = Date.now();
    for (const [ip, times] of hits) if (times.at(-1)! <= now - windowMs) hits.delete(ip);
    const recent = (hits.get(req.ip) ?? []).filter((t) => t > now - windowMs);
    if (recent.length >= max) return reply.code(429).send({ error: 'Muitos pedidos seguidos. Espere um pouco e tente de novo.' });
    hits.set(req.ip, [...recent, now]);
  };
}
