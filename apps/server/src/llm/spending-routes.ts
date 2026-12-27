import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { calls, spending } from './spending.ts';

const Range = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

/** One CSV field; a leading sign a spreadsheet would run as a formula is made text. */
const field = (v: string | number | null) => {
  if (v === null) return '';
  if (typeof v === 'number') return String(v);
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** What the models cost is the operator's business: admins only, or the one person without accounts. */
export function registerSpendingRoutes(app: FastifyInstance, pool: pg.Pool) {
  const allowed = (req: FastifyRequest) => !req.user || req.user.role === 'admin';

  app.get('/api/usage', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send({ error: 'forbidden' });
    return spending(pool, Range.parse(req.query));
  });

  app.get('/api/usage.csv', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send({ error: 'forbidden' });
    const list = await calls(pool, Range.parse(req.query));
    const head =
      'time_utc,project,account,bot,model,input_tokens,cache_write_tokens,cache_read_tokens,output_tokens,usd';
    const lines = list.map((c) =>
      [
        c.at,
        c.project,
        c.owner,
        c.bot,
        c.model,
        c.inputTokens - c.cachedTokens - c.cacheWriteTokens,
        c.cacheWriteTokens,
        c.cachedTokens,
        c.outputTokens,
        c.usd,
      ]
        .map(field)
        .join(','),
    );
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="reality-costs.csv"')
      .send(`${[head, ...lines].join('\r\n')}\r\n`);
  });
}
