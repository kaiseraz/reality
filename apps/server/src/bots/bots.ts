import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import type { EquipmentService } from './equipment.ts';
import type { Library } from './library.ts';
import type { TeamMemory } from './memory.ts';
import {
  CreateBotRequest,
  UpdateBotRequest,
  type BotFigure,
  type BotLesson,
  type BotAutonomy,
  type BotView,
  type Expertise,
  type TaskStatus,
  type TaskSummary,
} from '@reality/schemas';

const FIGURES: BotFigure[] = ['orb', 'cube', 'pill', 'cloud'];

/** Colours for bots without one: Reality's figure palette (wine, purple, plum, black, white). */
const PALETTE = ['#7a1f35', '#3f2557', '#5b2448', '#1b1b20', '#ececee'];

interface BotRow {
  id: string;
  owner_id: string | null;
  name: string;
  role: BotView['role'];
  color: string;
  persona: string;
  figure: BotFigure;
  created_at: Date;
  is_main: boolean;
  resting: boolean;
  expertise: Expertise | null;
  autonomy: BotAutonomy;
  onboarded_at: Date | null;
  model: string | null;
  title: string | null;
  instructions: string;
}

/** A figure and colour that fit the role, so a hired team looks like one at a glance. */
export const ROLE_LOOK: Record<BotView['role'], { figure: BotFigure; color: string }> = {
  lead: { figure: 'orb', color: '#ececee' },
  researcher: { figure: 'pill', color: '#3f2557' },
  engineer: { figure: 'cube', color: '#7a1f35' },
  analyst: { figure: 'cloud', color: '#5b2448' },
  reviewer: { figure: 'orb', color: '#1b1b20' },
};

type Viewer = { id: string; role: 'admin' | 'member' } | undefined;

/** Lessons and outcomes kept per bot, of each kind. */
export const LESSONS_KEPT = 30;

/** Bots as persistent team members. A bot's status is derived from its tasks, never stored. */
export class BotService {
  constructor(private readonly pool: pg.Pool) {}

  async create(req: CreateBotRequest, ownerId: string | null): Promise<BotView> {
    const { rows } = await this.pool.query<{ n: string }>(
      'SELECT COUNT(*) AS n FROM bots WHERE owner_id IS NOT DISTINCT FROM $1',
      [ownerId],
    );
    if (Number(rows[0]?.n ?? 0) >= 50) throw new BotLimitError('At most 50 bots.');
    const id = randomUUID();
    const color = req.color ?? PALETTE[Number(rows[0]?.n ?? 0) % PALETTE.length] ?? PALETTE[0];
    await this.pool.query(
      `INSERT INTO bots (id, owner_id, name, role, color, persona, figure, expertise, title)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        ownerId,
        req.name,
        req.role,
        color,
        req.persona ?? '',
        req.figure ?? FIGURES[Number(rows[0]?.n ?? 0) % FIGURES.length] ?? 'orb',
        req.expertise ? JSON.stringify(req.expertise) : null,
        req.title || null,
      ],
    );
    const bot = await this.get(id);
    if (!bot) throw new Error('bot vanished');
    return bot;
  }

  /** The lead every person has from the start (created on first need). */
  async ensureMain(ownerId: string | null): Promise<BotView> {
    const { rows } = await this.pool.query<{ id: string }>(
      'SELECT id FROM bots WHERE is_main AND owner_id IS NOT DISTINCT FROM $1 LIMIT 1',
      [ownerId],
    );
    const found = rows[0] ? await this.get(rows[0].id) : undefined;
    if (found) return found;
    const id = randomUUID();
    await this.pool.query(
      `INSERT INTO bots (id, owner_id, name, role, color, persona, figure, is_main)
       VALUES ($1, $2, 'Reality', 'lead', '#e9e9eb', $3, 'orb', true)`,
      [
        id,
        ownerId,
        'The lead. Understands what you want, hires the right specialists for it, keeps them on budget and brings you the checked result.',
      ],
    );
    const bot = await this.get(id);
    if (!bot) throw new Error('lead vanished');
    return bot;
  }

  /** How a bot presents itself: its figure (orb, cube, pill, cloud) and colour. */
  async updateLook(
    id: string,
    look: {
      figure?: BotFigure | undefined;
      color?: string | undefined;
      autonomy?: BotAutonomy | undefined;
      /** null takes the bot back to the model all bots run on; undefined leaves it. */
      model?: string | null | undefined;
      title?: string | null | undefined;
      persona?: string | undefined;
      instructions?: string | undefined;
    },
  ): Promise<BotView | undefined> {
    await this.pool.query(
      `UPDATE bots SET figure = COALESCE($2, figure), color = COALESCE($3, color),
              autonomy = COALESCE($4, autonomy),
              model = CASE WHEN $5 THEN $6 ELSE model END,
              title = CASE WHEN $7 THEN $8 ELSE title END,
              persona = COALESCE($9, persona), instructions = COALESCE($10, instructions)
        WHERE id = $1`,
      [
        id,
        look.figure ?? null,
        look.color ?? null,
        look.autonomy ?? null,
        look.model !== undefined,
        look.model || null,
        look.title !== undefined,
        look.title || null,
        look.persona ?? null,
        look.instructions ?? null,
      ],
    );
    return this.get(id);
  }

  /** The bot has equipped itself for its field (or has nothing to equip, without a computer). */
  async markOnboarded(id: string): Promise<void> {
    await this.pool.query(
      'UPDATE bots SET onboarded_at = COALESCE(onboarded_at, now()) WHERE id = $1',
      [id],
    );
  }

  async setResting(id: string, resting: boolean, hiredBy?: string): Promise<void> {
    await this.pool.query(
      'UPDATE bots SET resting = $2, hired_by = COALESCE($3, hired_by) WHERE id = $1',
      [id, resting, hiredBy ?? null],
    );
  }

  /**
   * A specialist's field and way of working: set when it is hired (or rehired without one),
   * or written by the person. null takes the profile away.
   */
  async setExpertise(id: string, expertise: Expertise | null): Promise<void> {
    await this.pool.query('UPDATE bots SET expertise = $2 WHERE id = $1', [
      id,
      expertise ? JSON.stringify(expertise) : null,
    ]);
  }

  /**
   * Keeps something a bot learned, across all its later jobs. Only the newest
   * LESSONS_KEPT of each kind stay, so the prompt never grows without end.
   */
  async addLesson(
    botId: string,
    kind: BotLesson['kind'],
    text: string,
    contractId: string | null = null,
  ): Promise<void> {
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 400);
    if (!clean) return;
    // The same lesson twice teaches nothing; it would only crowd out others.
    const { rows } = await this.pool.query<{ n: string }>(
      'SELECT COUNT(*) AS n FROM bot_lessons WHERE bot_id = $1 AND kind = $2 AND lower(text) = lower($3)',
      [botId, kind, clean],
    );
    if (Number(rows[0]?.n ?? 0) > 0) return;
    await this.pool.query(
      'INSERT INTO bot_lessons (bot_id, contract_id, kind, text) VALUES ($1, $2, $3, $4)',
      [botId, contractId, kind, clean],
    );
    await this.pool.query(
      `DELETE FROM bot_lessons WHERE bot_id = $1 AND kind = $2 AND id NOT IN (
         SELECT id FROM bot_lessons WHERE bot_id = $1 AND kind = $2 ORDER BY id DESC LIMIT $3)`,
      [botId, kind, LESSONS_KEPT],
    );
  }

  /** What the bot learned, newest first. */
  async lessons(botId: string, limit = LESSONS_KEPT): Promise<BotLesson[]> {
    const { rows } = await this.pool.query<{
      id: string;
      kind: BotLesson['kind'];
      text: string;
      created_at: Date;
    }>('SELECT * FROM bot_lessons WHERE bot_id = $1 ORDER BY id DESC LIMIT $2', [botId, limit]);
    return rows.map((r) => ({
      id: Number(r.id),
      kind: r.kind,
      text: r.text,
      createdAt: r.created_at.toISOString(),
    }));
  }

  async list(viewer: Viewer): Promise<BotView[]> {
    const { rows } = viewer
      ? await this.pool.query<BotRow>(
          `SELECT * FROM bots WHERE owner_id = $1 OR ($2 AND owner_id IS NULL)
            ORDER BY is_main DESC, resting, created_at`,
          [viewer.id, viewer.role === 'admin'],
        )
      : await this.pool.query<BotRow>(
          'SELECT * FROM bots ORDER BY is_main DESC, resting, created_at',
        );
    return Promise.all(rows.map((r) => this.view(r)));
  }

  async get(id: string): Promise<BotView | undefined> {
    const { rows } = await this.pool.query<BotRow>('SELECT * FROM bots WHERE id = $1', [id]);
    return rows[0] ? this.view(rows[0]) : undefined;
  }

  async tasks(id: string, limit = 50): Promise<TaskSummary[]> {
    const { rows } = await this.pool.query<{
      id: string;
      request: string;
      status: TaskStatus;
      created_at: Date;
      updated_at: Date;
      bot_id: string;
    }>('SELECT * FROM tasks WHERE bot_id = $1 ORDER BY updated_at DESC LIMIT $2', [id, limit]);
    return rows.map((r) => ({
      id: r.id,
      request: r.request,
      status: r.status,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
      botId: r.bot_id,
    }));
  }

  async remove(id: string): Promise<void> {
    await this.pool.query('DELETE FROM bots WHERE id = $1', [id]);
  }

  /** Whether the account may use this bot: its own, or (admins) one without an owner. */
  async canUse(
    user: { id: string; role: 'admin' | 'member' } | null,
    id: string,
  ): Promise<boolean> {
    const { rows } = await this.pool.query<{ owner_id: string | null }>(
      'SELECT owner_id FROM bots WHERE id = $1',
      [id],
    );
    const row = rows[0];
    if (!row) return false;
    if (!user) return true; // AUTH=off: single user
    return row.owner_id === user.id || (row.owner_id === null && user.role === 'admin');
  }

  private async view(r: BotRow): Promise<BotView> {
    const { rows: current } = await this.pool.query<{
      id: string;
      request: string;
      status: TaskStatus;
    }>(
      `SELECT id, request, status FROM tasks
       WHERE bot_id = $1 AND status IN ('planning', 'running', 'awaiting_approval')
       ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'planning' THEN 1 ELSE 2 END, updated_at DESC
       LIMIT 1`,
      [r.id],
    );
    const { rows: done } = await this.pool.query<{ n: string }>(
      "SELECT COUNT(*) AS n FROM tasks WHERE bot_id = $1 AND status = 'completed'",
      [r.id],
    );
    const { rows: record } = await this.pool.query<{ met: string; failed: string }>(
      `SELECT COUNT(*) FILTER (WHERE status = 'met') AS met,
              COUNT(*) FILTER (WHERE status = 'failed') AS failed
         FROM bot_contracts WHERE bot_id = $1`,
      [r.id],
    );
    const c = current[0];
    return {
      id: r.id,
      name: r.name,
      role: r.role,
      color: r.color,
      persona: r.persona,
      figure: r.figure,
      createdAt: r.created_at.toISOString(),
      status: !c ? 'idle' : c.status === 'awaiting_approval' ? 'waiting' : 'working',
      current: c ? { taskId: c.id, request: c.request, status: c.status } : null,
      done: Number(done[0]?.n ?? 0),
      isMain: r.is_main,
      resting: r.resting,
      record: { met: Number(record[0]?.met ?? 0), failed: Number(record[0]?.failed ?? 0) },
      expertise: r.expertise ?? null,
      autonomy: r.autonomy,
      onboarded: r.is_main || r.onboarded_at !== null,
      model: r.model,
      title: r.title,
      instructions: r.instructions,
    };
  }
}

export class BotLimitError extends Error {}

export function registerBotRoutes(
  app: FastifyInstance,
  bots: BotService,
  equipment?: EquipmentService,
  library?: Library,
  models: { id: string; label: string }[] = [],
  memory?: TeamMemory,
) {
  /** What the team remembers about the person and the work: theirs to read and to delete. */
  app.get('/api/memory', async (req) => ({
    notes: (await memory?.list(req.user?.id ?? null)) ?? [],
  }));
  app.delete('/api/memory/:noteId', async (req, reply) => {
    const { noteId } = z.object({ noteId: z.coerce.number().int().min(1) }).parse(req.params);
    const gone = await memory?.remove(req.user?.id ?? null, noteId);
    return gone ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });
  /** A bot's own lasting note, taken back by the person (access to the bot is checked before). */
  app.delete('/api/bots/:id/notes/:noteId', async (req, reply) => {
    const { id, noteId } = z
      .object({ id: z.uuid(), noteId: z.coerce.number().int().min(1) })
      .parse(req.params);
    const gone = await memory?.removeOwn(id, noteId);
    return gone ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  /** The models a bot can be put on, from the keys that are configured. */
  app.get('/api/models', async () => ({ models }));

  const Params = z.object({ id: z.uuid() });

  app.get('/api/bots', async (req) => {
    // Everyone starts with the lead.
    await bots.ensureMain(req.user?.id ?? null);
    return bots.list(req.user ?? undefined);
  });

  app.post('/api/bots', async (req, reply) => {
    const body = CreateBotRequest.parse(req.body);
    if (body.model && !models.some((m) => m.id === body.model)) {
      return reply.code(422).send({
        error: 'rejected',
        message: 'That model is not available: its provider has no key configured.',
      });
    }
    try {
      const made = await bots.create(body, req.user?.id ?? null);
      // What the person set beyond name and role: all of it is theirs to give a bot by hand.
      const extras =
        body.instructions !== undefined || body.model !== undefined || body.autonomy !== undefined;
      const bot = extras
        ? await bots.updateLook(made.id, {
            instructions: body.instructions,
            model: body.model,
            autonomy: body.autonomy,
          })
        : made;
      return reply.code(201).send(bot ?? made);
    } catch (err) {
      if (err instanceof BotLimitError) {
        return reply.code(422).send({ error: 'rejected', message: err.message });
      }
      throw err;
    }
  });

  app.get('/api/bots/:id', async (req, reply) => {
    const { id } = Params.parse(req.params);
    const bot = await bots.get(id);
    if (!bot) return reply.code(404).send({ error: 'not_found' });
    return {
      ...bot,
      tasks: await bots.tasks(id),
      lessons: await bots.lessons(id),
      equipment: (await equipment?.list(id)) ?? [],
      tools: ((await equipment?.tools(id)) ?? []).map(({ command: _c, ...t }) => t),
      library: (await library?.sources(id)) ?? [],
      notes: (await memory?.own(id)) ?? [],
      proofs: (await library?.proofs(id)) ?? [],
    };
  });

  app.patch('/api/bots/:id', async (req, reply) => {
    const { id } = Params.parse(req.params);
    if (!(await bots.canUse(req.user ?? null, id))) {
      return reply.code(404).send({ error: 'not_found' });
    }
    const body = UpdateBotRequest.parse(req.body);
    if (body.model && !models.some((m) => m.id === body.model)) {
      return reply.code(422).send({
        error: 'rejected',
        message: 'That model is not available: its provider has no key configured.',
      });
    }
    if (body.expertise !== undefined) await bots.setExpertise(id, body.expertise);
    const bot = await bots.updateLook(id, body);
    return bot ?? reply.code(404).send({ error: 'not_found' });
  });

  app.delete('/api/bots/:id', async (req, reply) => {
    const { id } = Params.parse(req.params);
    const bot = await bots.get(id);
    if (!bot) return reply.code(404).send({ error: 'not_found' });
    if (bot.isMain) {
      return reply.code(409).send({ error: 'lead', message: 'The lead stays on the team.' });
    }
    await bots.remove(id);
    return { ok: true };
  });
}
