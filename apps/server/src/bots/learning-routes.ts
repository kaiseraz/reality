import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CheckLessons } from '../lab/check-lessons.ts';
import type { BotService } from './bots.ts';
import type { Instruments } from '../lab/instruments.ts';
import { SHARED_PREFIX, type SharedTools } from './shared-tools.ts';

/** Instruments nobody's bot fetched: the bench found them. */
const BUYERS: Record<string, string> = {
  shelf: 'the bench, from its shelf',
  model: 'the bench, by itself',
};

/**
 * What the person's team learned on its own: the lessons the checks taught every bot, and the
 * tools bots built and shared. The person sees all of it, and takes back what should not stay.
 */
export function registerLearningRoutes(
  app: FastifyInstance,
  deps: { lessons: CheckLessons; tools: SharedTools; bots: BotService; instruments?: Instruments },
) {
  app.get('/api/learning', async (req) => {
    const owner = req.user?.id ?? null;
    const [lessons, tools, instruments] = await Promise.all([
      deps.lessons.top(owner, 50),
      deps.tools.all(owner),
      deps.instruments?.list(owner) ?? Promise.resolve([]),
    ]);
    const names = new Map<string, string>();
    for (const id of new Set([
      ...tools.map((t) => t.authorBot),
      ...instruments.map((i) => i.authorBot),
    ])) {
      const bot = await deps.bots.get(id).catch(() => undefined);
      if (bot) names.set(id, bot.name);
    }
    return {
      lessons,
      tools: tools.map((t) => ({
        name: `${SHARED_PREFIX}${t.name}`,
        description: t.description,
        author: names.get(t.authorBot) ?? 'a removed bot',
        uses: t.uses,
        checkFails: t.checkFails,
        status: t.status,
        lastFailure: t.lastFailure,
      })),
      instruments: instruments.map((i) => ({
        id: i.id,
        status: i.status,
        pins: i.pins,
        purpose: i.purpose,
        author: names.get(i.authorBot) ?? BUYERS[i.authorBot] ?? 'a removed bot',
        runs: i.runs,
        probes: i.probes,
        megabytes: Math.round(i.bytes / 1e6),
        calibratedAt: i.calibratedAt,
        note: i.note,
        cases: i.calibration.map((c) => ({
          name: c.name,
          ok: c.ok,
          source: c.source,
          problem: c.problem ?? '',
          values: c.keys.map((k) => ({
            key: k.key,
            instrument: k.instrument,
            reference: k.reference,
            devPct: k.dev_pct,
          })),
        })),
      })),
    };
  });

  app.delete('/api/learning/lessons', async (req, reply) => {
    const { domain, key } = z
      .object({ domain: z.string().min(1).max(80), key: z.string().min(1).max(200) })
      .parse(req.query);
    const gone = await deps.lessons.remove(req.user?.id ?? null, domain, key);
    return gone ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  app.delete('/api/learning/instruments/:id', async (req, reply) => {
    const { id } = z.object({ id: z.string().min(1).max(40) }).parse(req.params);
    const gone = await deps.instruments?.withdraw(req.user?.id ?? null, id);
    return gone ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  app.delete('/api/learning/tools/:name', async (req, reply) => {
    const { name } = z.object({ name: z.string().min(1).max(80) }).parse(req.params);
    const bare = name.startsWith(SHARED_PREFIX) ? name.slice(SHARED_PREFIX.length) : name;
    const gone = await deps.tools.withdraw(req.user?.id ?? null, bare);
    return gone ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });
}
