import type pg from 'pg';
import { z } from 'zod';

/**
 * Chip rule packs: what a datasheet says about a chip, written by a bot as data, so the electrical
 * check judges chips nobody programmed into it. A bot reads the datasheet and proposes a pack
 * (pins by number, rules, the pages they come from). It is a draft until it has done two things:
 * a board built with it passed its rules (the trial), and another bot reviewed it against the
 * datasheet. Then it is active, and every bot of that person is judged by it.
 *
 * The rules are a small language the electrical check interprets; nothing in a pack is code.
 */

const Name = z
  .string()
  .trim()
  .min(1)
  .max(24)
  .regex(/^[A-Za-z0-9_+\-/.#]+$/, 'a pin name like VIN, GND, SW, VC0');
const Why = z.string().trim().min(3).max(300);

export const ChipRule = z.discriminatedUnion('kind', [
  /** These pins sit on ground. */
  z.object({ kind: z.literal('ground'), pins: z.array(Name).min(1).max(12), why: Why }),
  /** The net on this pin is a rail between min and max volts (from the design's rails). */
  z.object({ kind: z.literal('supply'), pin: Name, min: z.number(), max: z.number(), why: Why }),
  /** A capacitor from this pin's net to ground. */
  z.object({ kind: z.literal('cap_to_ground'), pin: Name, why: Why }),
  /** A capacitor from this pin's net to ground within 15 mm of the pin (decoupling). */
  z.object({ kind: z.literal('decoupling'), pin: Name, why: Why }),
  /** A capacitor between the nets of two pins. */
  z.object({ kind: z.literal('cap_between'), a: Name, b: Name, why: Why }),
  /** A resistor from this pin's net to ground. */
  z.object({ kind: z.literal('resistor_to_ground'), pin: Name, why: Why }),
  /** A resistor between the nets of two pins. */
  z.object({ kind: z.literal('resistor_between'), a: Name, b: Name, why: Why }),
  /** These pins share one net. */
  z.object({ kind: z.literal('same_net'), pins: z.array(Name).min(2).max(12), why: Why }),
  /** This pin reaches a MOSFET gate, directly or through one resistor. */
  z.object({ kind: z.literal('drives_gate'), pin: Name, why: Why }),
  /** These pins may stay unconnected (NC, unused options). */
  z.object({ kind: z.literal('may_be_open'), pins: z.array(Name).min(1).max(40), why: Why }),
]);
export type ChipRule = z.infer<typeof ChipRule>;

export const ChipSource = z.object({
  /** Where the datasheet is, as the bot read it. */
  url: z.string().trim().url().max(500),
  title: z.string().trim().min(3).max(200),
  /** The pages the pins and each rule come from, as the bot cites them ("pin table p. 4"). */
  pages: z.string().trim().min(1).max(300),
});

/** What a bot proposes. */
export const ChipPackInput = z
  .object({
    /** The part number the value names, e.g. TPS54331 (matched anywhere in a part's value). */
    part: z
      .string()
      .trim()
      .min(3)
      .max(32)
      .regex(/^[A-Za-z0-9\-_.]+$/),
    /** The footprint kind these pin numbers are for, e.g. SOIC8, TSSOP20, QFN16 (its start). */
    package: z
      .string()
      .trim()
      .min(2)
      .max(24)
      .regex(/^[A-Za-z0-9_-]+$/),
    pins: z
      .record(z.string().regex(/^[A-Z]?\d{1,3}$/), Name)
      .refine((p) => Object.keys(p).length >= 2 && Object.keys(p).length <= 400, '2 to 400 pins'),
    rules: z.array(ChipRule).min(1).max(40),
    source: ChipSource,
  })
  .superRefine((p, ctx) => {
    const names = new Set(Object.values(p.pins));
    for (const r of p.rules) {
      const used = 'pins' in r ? r.pins : 'pin' in r ? [r.pin] : [r.a, r.b];
      for (const n of used) {
        if (!names.has(n)) {
          ctx.addIssue({
            code: 'custom',
            message: `Rule ${r.kind} names pin ${n}, which the pin table does not have.`,
          });
        }
      }
      if (r.kind === 'supply' && !(r.min < r.max)) {
        ctx.addIssue({
          code: 'custom',
          message: `Supply rule on ${r.pin}: min must be below max.`,
        });
      }
    }
    if (!p.rules.some((r) => r.kind === 'ground')) {
      ctx.addIssue({
        code: 'custom',
        message: 'A chip has a ground: give a ground rule with its ground pins.',
      });
    }
  });
export type ChipPackInput = z.infer<typeof ChipPackInput>;

export type ChipPackStatus = 'draft' | 'active' | 'rejected';

/** A pack as the electrical check gets it, in the board job's parameters. */
export const ChipPackForCheck = z.object({
  id: z.string(),
  part: z.string(),
  package: z.string(),
  pins: z.record(z.string(), z.string()),
  rules: z.array(ChipRule),
  status: z.enum(['draft', 'active']),
  source: ChipSource,
});
export type ChipPackForCheck = z.infer<typeof ChipPackForCheck>;

export interface ChipPack extends ChipPackInput {
  id: string;
  ownerId: string | null;
  status: ChipPackStatus;
  authorBot: string;
  reviewerBot: string | null;
  reviewNote: string;
  trialTask: string | null;
  createdAt: string;
}

interface Row {
  id: string;
  owner_id: string | null;
  part: string;
  package: string;
  pins: Record<string, string>;
  rules: ChipRule[];
  source: z.infer<typeof ChipSource>;
  status: ChipPackStatus;
  author_bot: string;
  reviewer_bot: string | null;
  review_note: string;
  trial_task: string | null;
  created_at: Date;
}

const toPack = (r: Row): ChipPack => ({
  id: r.id,
  ownerId: r.owner_id,
  part: r.part,
  package: r.package,
  pins: r.pins,
  rules: r.rules,
  source: r.source,
  status: r.status,
  authorBot: r.author_bot,
  reviewerBot: r.reviewer_bot,
  reviewNote: r.review_note,
  trialTask: r.trial_task,
  createdAt: r.created_at.toISOString(),
});

/** The engines whose electrical check reads packs. */
export const CHIP_PACK_ENGINES = new Set(['pcb_design', 'pcb_classic']);

export class ChipPacks {
  constructor(private readonly pool: pg.Pool) {}

  async propose(
    ownerId: string | null,
    authorBot: string,
    input: ChipPackInput,
  ): Promise<ChipPack> {
    // A new proposal for the same part and package replaces an older draft of it.
    await this.pool.query(
      `DELETE FROM chip_packs WHERE owner_id IS NOT DISTINCT FROM $1 AND upper(part) = upper($2)
         AND upper(package) = upper($3) AND status = 'draft'`,
      [ownerId, input.part, input.package],
    );
    const { rows } = await this.pool.query<Row>(
      `INSERT INTO chip_packs (owner_id, part, package, pins, rules, source, status, author_bot)
       VALUES ($1, $2, $3, $4, $5, $6, 'draft', $7) RETURNING *`,
      [
        ownerId,
        input.part.toUpperCase(),
        input.package.toUpperCase(),
        input.pins,
        JSON.stringify(input.rules),
        input.source,
        authorBot,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('The rule pack was not stored.');
    return toPack(row);
  }

  async get(id: string): Promise<ChipPack | undefined> {
    const { rows } = await this.pool.query<Row>(
      "SELECT * FROM chip_packs WHERE id::text = $1 OR id::text LIKE $1 || '%' LIMIT 2",
      [id],
    );
    const [only, other] = rows;
    return only && !other ? toPack(only) : undefined;
  }

  async list(ownerId: string | null): Promise<ChipPack[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM chip_packs WHERE owner_id IS NOT DISTINCT FROM $1 AND status <> 'rejected'
        ORDER BY part, created_at DESC`,
      [ownerId],
    );
    return rows.map(toPack);
  }

  /**
   * The packs a board job is judged by: the person's active ones, and the drafts of the bot that
   * starts it (its trial). Never what a bot wrote into the job itself.
   */
  async forTask(taskId: string): Promise<ChipPackForCheck[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT p.* FROM chip_packs p JOIN tasks t ON t.id = $1
        WHERE p.owner_id IS NOT DISTINCT FROM t.owner_id
          AND (p.status = 'active' OR (p.status = 'draft' AND p.author_bot = t.bot_id))
        ORDER BY p.status = 'active', p.created_at`,
      [taskId],
    );
    // One pack per part and package: an active one wins over the bot's own draft of it.
    const byKey = new Map<string, Row>();
    for (const r of rows) byKey.set(`${r.part}|${r.package}`, r);
    return [...byKey.values()].map((r) => ({
      id: r.id,
      part: r.part,
      package: r.package,
      pins: r.pins,
      rules: r.rules,
      status: r.status === 'active' ? 'active' : 'draft',
      source: r.source,
    }));
  }

  /**
   * A board built with a draft pack: its rules held on a real board (every rule judged, none
   * failed), or not. A held trial is recorded; activation then waits only for the review.
   */
  async recordTrial(id: string, taskId: string, held: boolean): Promise<ChipPack | undefined> {
    if (!held) return this.get(id);
    await this.pool.query(
      `UPDATE chip_packs SET trial_task = $2, updated_at = now() WHERE id = $1 AND status = 'draft'`,
      [id, taskId],
    );
    return this.activateIfReady(id);
  }

  /**
   * Another bot read the pack against the datasheet. The author cannot review its own pack. A
   * rejection ends it (with the reason); an approval activates it once its trial held.
   */
  async review(
    id: string,
    reviewerBot: string,
    approve: boolean,
    note: string,
  ): Promise<{ ok: true; pack: ChipPack } | { ok: false; reason: string }> {
    const pack = await this.get(id);
    if (!pack) return { ok: false, reason: 'No such rule pack.' };
    if (pack.status !== 'draft') return { ok: false, reason: `It is ${pack.status} already.` };
    if (pack.authorBot === reviewerBot)
      return {
        ok: false,
        reason: 'You wrote this pack: another bot reviews it against the datasheet.',
      };
    await this.pool.query(
      `UPDATE chip_packs SET reviewer_bot = $2, review_note = $3, status = $4, updated_at = now() WHERE id = $1`,
      [pack.id, reviewerBot, note.slice(0, 2000), approve ? 'draft' : 'rejected'],
    );
    const after = approve ? await this.activateIfReady(pack.id) : await this.get(pack.id);
    return { ok: true, pack: after ?? pack };
  }

  private async activateIfReady(id: string): Promise<ChipPack | undefined> {
    await this.pool.query(
      `UPDATE chip_packs SET status = 'active', updated_at = now()
        WHERE id = $1 AND status = 'draft' AND trial_task IS NOT NULL AND reviewer_bot IS NOT NULL`,
      [id],
    );
    return this.get(id);
  }
}
