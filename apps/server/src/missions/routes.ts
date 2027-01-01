import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { BotService } from '../bots/bots.ts';
import type { ChatEngine } from '../chat/engine.ts';
import type { ChatStore } from '../chat/store.ts';
import { RESULT_FIELDS } from '../verification/criteria.ts';
import type { TeamSheet } from '../team/sheet.ts';
import type { KnowledgeFolders } from '../chat/folder.ts';
import type { SketchBoard } from '../team/sketch.ts';
import { mediaTypeOf } from '../artifacts/file-store.ts';
import { CreateMissionRequest, type MissionService } from './missions.ts';

/** Missions belong to their owner; their team must be bots the owner can use. */
export function registerMissionRoutes(
  app: FastifyInstance,
  deps: {
    missions: MissionService;
    engine: ChatEngine;
    store: ChatStore;
    bots: BotService;
    sheet?: TeamSheet;
    sketches?: SketchBoard;
    folders?: KnowledgeFolders;
  },
) {
  const owner = (req: { user?: { id: string } | null }) => req.user?.id ?? null;
  const Id = z.object({ id: z.uuid() });

  app.get('/api/missions', async (req) => deps.missions.list(owner(req)));

  /** Result values a criterion can name, by engine or recipe. */
  app.get('/api/missions/fields', async () => RESULT_FIELDS);

  /** The unit mission cost budgets are counted in. */
  app.get('/api/missions/pricing', async () => ({ unit: deps.missions.unit() }));

  app.post('/api/missions', async (req, reply) => {
    const body = CreateMissionRequest.parse(req.body);
    for (const id of body.botIds) {
      if (!(await deps.bots.canUse(req.user ?? null, id))) {
        return reply.code(404).send({ error: 'not_found', message: 'No such bot.' });
      }
    }
    const mission = await deps.missions.create(owner(req), body);
    const chat = await deps.store.get(mission.chatId);
    if (chat) await deps.engine.startMission(chat);
    return reply.code(201).send(mission);
  });

  app.get('/api/missions/:id', async (req, reply) => {
    const { id } = Id.parse(req.params);
    return (
      (await deps.missions.get(id, owner(req))) ?? reply.code(404).send({ error: 'not_found' })
    );
  });

  app.post('/api/missions/:id/stop', async (req, reply) => {
    const { id } = Id.parse(req.params);
    const mission = await deps.missions.get(id, owner(req));
    const chat = mission ? await deps.store.get(mission.chatId, owner(req)) : undefined;
    if (!mission || !chat) return reply.code(404).send({ error: 'not_found' });
    return deps.engine.stopMission(chat, req.user?.email ?? 'You');
  });

  app.get('/api/chats/:id/mission', async (req, reply) => {
    const { id } = Id.parse(req.params);
    const chat = await deps.store.get(id, owner(req));
    const mission = chat ? await deps.missions.forChat(chat.id) : undefined;
    return mission ?? reply.code(404).send({ error: 'not_found' });
  });

  /** The team sheet of a room: the numbers its parts hang on, with who shared them. */
  app.get('/api/chats/:id/sheet', async (req, reply) => {
    const { id } = Id.parse(req.params);
    const chat = await deps.store.get(id, owner(req));
    if (!chat) return reply.code(404).send({ error: 'not_found' });
    const entries = deps.sheet ? await deps.sheet.list(chat.id) : [];
    const names = new Map<string, string>();
    for (const botId of new Set(entries.map((e) => e.botId)))
      names.set(botId, (await deps.bots.get(botId))?.name ?? 'someone');
    return entries.map((e) => ({ ...e, by: names.get(e.botId) ?? 'someone' }));
  });

  /** What the team knows about what it builds, and the drawings kept with it. */
  app.get('/api/chats/:id/knowledge', async (req, reply) => {
    const { id } = Id.parse(req.params);
    const chat = await deps.store.get(id, owner(req));
    const folder = chat ? await deps.folders?.get(chat.id) : null;
    return folder ?? reply.code(404).send({ error: 'not_found' });
  });

  app.get('/api/chats/:id/knowledge/:name', async (req, reply) => {
    const { id, name } = z.object({ id: z.uuid(), name: z.string().max(40) }).parse(req.params);
    const chat = await deps.store.get(id, owner(req));
    const picture = chat ? await deps.folders?.picture(chat.id, name) : null;
    if (!picture) return reply.code(404).send({ error: 'not_found' });
    return reply
      .header('content-type', 'image/webp')
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, max-age=31536000, immutable')
      .send(picture);
  });

  /** The newest sketch of every chat of this person, for the lab page. */
  app.get('/api/lab/sketches', async (req) => deps.sketches?.list(owner(req)) ?? []);

  app.get('/api/chats/:id/sketch', async (req, reply) => {
    const { id } = Id.parse(req.params);
    const chat = await deps.store.get(id, owner(req));
    const sketch = chat ? await deps.sketches?.state(chat.id) : null;
    return sketch ?? reply.code(404).send({ error: 'not_found' });
  });

  /** The person's word on the version that waits for it: yes, or what to change. */
  app.post('/api/chats/:id/sketch/decide', async (req, reply) => {
    const { id } = Id.parse(req.params);
    const body = z
      .object({
        version: z.number().int().min(1),
        ok: z.boolean(),
        note: z.string().trim().max(2000).default(''),
      })
      .parse(req.body);
    const chat = await deps.store.get(id, owner(req));
    if (!chat || !deps.sketches) return reply.code(404).send({ error: 'not_found' });
    if (!(await deps.engine.decideSketch(chat, body.version, body.ok, body.note)))
      return reply
        .code(409)
        .send({ error: 'conflict', message: 'This version of the sketch is not open any more.' });
    return deps.sketches.state(chat.id);
  });

  /** What the bench drew of a version, file by file, for the 3D view. */
  app.get('/api/chats/:id/sketch/:version/:name', async (req, reply) => {
    const { id, name, ...at } = z
      .object({
        id: z.uuid(),
        // "latest" stays the same address while versions and parts come: the view follows live.json.
        version: z.union([z.literal('latest'), z.coerce.number().int().min(1)]),
        name: z.string().max(80),
      })
      .parse(req.params);
    const chat = await deps.store.get(id, owner(req));
    const newest = chat && at.version === 'latest' ? await deps.sketches?.live(chat.id) : null;
    if (newest && name === 'live.json')
      return reply.header('cache-control', 'private, no-cache').send(newest);
    const version = at.version === 'latest' ? (newest?.sketch.version ?? 0) : at.version;
    const file = chat ? await deps.sketches?.file(chat.id, version, name) : null;
    if (!file) return reply.code(404).send({ error: 'not_found' });
    void reply
      .header('content-type', mediaTypeOf(name))
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-cache')
      .header('etag', file.tag);
    return req.headers['if-none-match'] === file.tag
      ? reply.code(304).send()
      : reply.send(file.open());
  });
}
