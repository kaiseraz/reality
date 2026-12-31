import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { LocalHand } from './local-hand.ts';

/**
 * The switch for the little model that clicks. It fetches 3.4 GB onto this machine and takes its
 * memory, so it is for whoever runs Reality: admins, or the one person without accounts.
 */
export function registerLocalHandRoutes(app: FastifyInstance, hand: LocalHand | null) {
  const allowed = (req: FastifyRequest) => !req.user || req.user.role === 'admin';

  app.get('/api/local-hand', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send({ error: 'forbidden' });
    return reply.type('application/json').send(JSON.stringify(hand?.status() ?? null));
  });

  for (const on of [true, false])
    app.post(`/api/local-hand/${on ? 'on' : 'off'}`, async (req, reply) => {
      if (!allowed(req)) return reply.code(403).send({ error: 'forbidden' });
      if (!hand) return reply.code(404).send({ error: 'not_found' });
      await (on ? hand.switchOn() : hand.switchOff());
      return hand.status();
    });
}
