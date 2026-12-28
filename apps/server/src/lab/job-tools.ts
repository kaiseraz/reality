import type pg from 'pg';
import { z } from 'zod';
import type { ToolChoice } from '@reality/schemas';
import { instrumentId } from './instruments.ts';
import { prose } from './params.ts';

/**
 * The tools of one job, chosen for that job.
 *
 *   need → candidates compared → one chosen, with the reason → proven → the work
 *
 * Reality ships engines, and a bot used to take them because they were there: a board went to
 * KiCad, a rocket to the rocket engine, whatever the job was. An engine that ships is one
 * candidate now. A bot says what each part of its job needs, compares at least two programs
 * for it, one of them from outside Reality, and takes the one that fits this job best. What it
 * took counts only once it was proven, and that is read here from the records of the proofs
 * themselves (an exam, a calibration, a passed test), never from what the bot says.
 */

/** lab: an engine that ships. instrument: fetched into the lab. computer: on the bot's own. */
export const VIA = ['lab', 'instrument', 'computer', 'library'] as const;

const Candidate = z.object({
  id: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(80),
  via: z.enum(VIA),
  fits: prose(10, 300),
  weak: prose(10, 300),
});

export const ToolNeed = z
  .object({
    need: prose(10, 240),
    candidates: z.array(Candidate).min(2).max(6),
    chosen: z.string().trim().min(1).max(120),
    why: prose(20, 400),
  })
  .transform((n) => {
    // Chosen by what people call it is chosen as well.
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    const taken =
      n.candidates.find((c) => same(c.id, n.chosen)) ??
      n.candidates.find((c) => same(c.name, n.chosen));
    // An instrument goes by the id it is fetched under, or its proof would not be found again.
    const id = (c: { id: string; via: string }) =>
      c.via === 'instrument' ? instrumentId(c.id) : c.id;
    return {
      ...n,
      candidates: n.candidates.map((c) => ({ ...c, id: id(c) })),
      chosen: taken ? id(taken) : n.chosen,
    };
  });
export type ToolNeed = z.infer<typeof ToolNeed>;
export const ToolNeeds = z.object({
  needs: z.array(ToolNeed).min(1).max(10),
  /** Needs chosen for earlier that this job does not have after all. */
  drop: z.array(prose(0, 240)).max(20).default([]),
});

/** What is wrong with a choice, in words the bot can act on; empty when it stands. */
export function choiceProblem(n: ToolNeed, engines: ReadonlySet<string>): string {
  const ids = n.candidates.map((c) => c.id.toLowerCase());
  if (new Set(ids).size !== ids.length) return 'the same program stands there twice';
  const unknown = n.candidates.filter((c) => c.via === 'lab' && !engines.has(c.id));
  if (unknown.length)
    return `${unknown.map((c) => c.id).join(', ')} is no lab engine (list_engines names them)`;
  if (n.candidates.every((c) => c.via === 'lab'))
    return 'only engines that ship with Reality were compared; name at least one program from outside that a professional would use for exactly this';
  if (!ids.includes(n.chosen.toLowerCase())) return `"${n.chosen}" is not among the candidates`;
  return '';
}

interface Row {
  need: string;
  bot_id: string | null;
  via: (typeof VIA)[number];
  ref: string;
  name: string;
  why: string;
}

export interface Chosen {
  need: string;
  botId: string | null;
  via: (typeof VIA)[number];
  id: string;
  name: string;
  why: string;
  proven: boolean;
}

/** How a chosen program is proven, by where it runs. */
export const HOW_TO_PROVE: Record<(typeof VIA)[number], string> = {
  lab: 'run it with run_simulation; each of its runs is checked',
  instrument:
    'fetch_instrument, then offer_instrument for a planned experiment or calibrate_instrument for other work',
  computer:
    'equip with a test that does a small real job with a known answer; for a tool you wrote yourself, register_tool under this id',
  library: 'get_library, which checks and installs it',
};

export class JobTools {
  private readonly deps: { pool: pg.Pool; hasLibrary: (id: string) => Promise<boolean> };
  constructor(deps: { pool: pg.Pool; hasLibrary: (id: string) => Promise<boolean> }) {
    this.deps = deps;
  }

  /** Keeps a choice. The same need chosen again replaces the earlier one: the first did not work. */
  async choose(chatId: string, botId: string, n: ToolNeed): Promise<ToolChoice> {
    const c = n.candidates.find((x) => x.id.toLowerCase() === n.chosen.toLowerCase());
    if (!c) throw new Error('The choice is not among the candidates.');
    const others = n.candidates.filter((x) => x !== c).map((x) => ({ name: x.name, weak: x.weak }));
    await this.deps.pool.query(
      `INSERT INTO job_tools (chat_id, bot_id, need, via, ref, name, why, others)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (chat_id, bot_id, need) DO UPDATE SET via = $4, ref = $5, name = $6,
         why = $7, others = $8, updated_at = now()`,
      [chatId, botId, n.need, c.via, c.id, c.name, n.why, JSON.stringify(others)],
    );
    return { need: n.need, chosen: c.name, via: c.via, why: n.why, others };
  }

  /** Takes back choices of this bot: the need was put in other words, or is none. */
  async drop(chatId: string, botId: string, needs: string[]): Promise<void> {
    await this.deps.pool.query(
      'DELETE FROM job_tools WHERE chat_id = $1 AND bot_id = $2 AND lower(need) = ANY ($3)',
      [chatId, botId, needs.map((n) => n.toLowerCase())],
    );
  }

  /** What was chosen in this chat, each with whether it has been proven since. */
  async list(ownerId: string | null, chatId: string, botId?: string): Promise<Chosen[]> {
    const { rows } = await this.deps.pool.query<Row>(
      `SELECT need, bot_id, via, ref, name, why FROM job_tools
        WHERE chat_id = $1 AND ($2::text IS NULL OR bot_id = $2) ORDER BY id`,
      [chatId, botId ?? null],
    );
    return Promise.all(
      rows.map(async (r) => ({
        need: r.need,
        botId: r.bot_id,
        via: r.via,
        id: r.ref,
        name: r.name,
        why: r.why,
        proven: await this.proven(ownerId, r),
      })),
    );
  }

  /** Whether somebody in this chat chose this engine after comparing it. */
  async chose(chatId: string, engine: string): Promise<boolean> {
    const { rowCount } = await this.deps.pool.query(
      "SELECT 1 FROM job_tools WHERE chat_id = $1 AND via = 'lab' AND ref = $2 LIMIT 1",
      [chatId, engine],
    );
    return (rowCount ?? 0) > 0;
  }

  private async proven(ownerId: string | null, r: Row): Promise<boolean> {
    if (r.via === 'lab') return true;
    if (r.via === 'library') return this.deps.hasLibrary(r.ref);
    const { rowCount } =
      r.via === 'instrument'
        ? await this.deps.pool.query(
            `SELECT 1 FROM instruments WHERE owner_key = $1 AND id = $2 AND status = 'calibrated'
             UNION ALL
             SELECT 1 FROM instrument_offers WHERE owner_key = $1 AND id = $2 AND status = 'passed'
             LIMIT 1`,
            [ownerId ?? '', r.ref],
          )
        : await this.deps.pool.query(
            `SELECT 1 FROM bot_equipment WHERE bot_id = $1 AND kind = 'package'
                AND lower(name) = lower($2) AND status = 'ready'
             UNION ALL
             SELECT 1 FROM bot_tools WHERE bot_id = $1 AND lower(name) = lower($2) LIMIT 1`,
            [r.bot_id, r.ref],
          );
    return (rowCount ?? 0) > 0;
  }
}
