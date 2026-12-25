import type pg from 'pg';
import { z } from 'zod';
import type { DockerRunner } from '../sandbox/docker-runner.ts';
import { InstrumentFetch, type Instrument, type Instruments } from './instruments.ts';
import {
  askProgram,
  examine,
  examKey,
  Need,
  type Exam,
  type ExamCase,
  type Item,
} from './opinions.ts';
import { SHELF, shelfSupplier, type ShelfItem } from './recorded.ts';

/**
 * The bench's buyer: from "nobody else has spoken about this number" to a program that may.
 *
 *   need → look → room → build → drive → exam → run → keep, or let go
 *
 * No tool is wired to anything. A run says what it is missing, and that is written down as a
 * need. Whoever can propose a program is asked: the shelf (programs bought before, see
 * recorded.ts), a bot that brings one with offer_instrument, or, when a person switched buying
 * on, a model that searches Debian and writes the script that drives what it found. All three
 * walk the same way: the program goes into an image of its own, sits the exam the recipe sets,
 * and only then is asked the run's own question. What it was fitted to is written beside its
 * name, and a need that only a fitted program answers stays open.
 */

/** A program with the script that drives it. */
export const Proposal = InstrumentFetch.omit({ howto: true }).extend({
  /** How a person would call it: Elmer, LAMMPS. */
  name: z.string().trim().min(2).max(60),
  /** What its physics rests on, in a phrase the bench can repeat. */
  basis: z.string().trim().min(5).max(200),
  /** What it was tuned on, empty if nothing. A fit agreeing with its own fit seconds nobody. */
  fitted_to: z.string().trim().max(300).default(''),
  /** Python, run in the program's image: INPUTS["items"] in, summary({"answers": [...]}) out. */
  program: z.string().min(40).max(40_000),
});
export type Proposal = z.infer<typeof Proposal>;

/** What came of one step, told to whoever proposes the next. */
export interface Attempt {
  id: string;
  kind: 'offer' | 'look';
  program: string;
  ok: boolean;
  said: string;
}

export type Step =
  | ({ kind: 'offer'; image?: string } & Proposal)
  | { kind: 'look'; id: string; packages: string[]; purpose: string; program: string };

export interface Supplier {
  /** Written beside the offer: the shelf, a bot, a model. */
  source: 'shelf' | 'model';
  next(need: Need, history: readonly Attempt[]): Promise<Step | null>;
}

/** The shape every driving script keeps, told to bots and models in the same words. */
export const CONTRACT =
  'The script is Python run in /tmp inside the program’s image, with numpy and run([...]) (returns .stdout, .stderr, .returncode). ' +
  'INPUTS["items"] is a list; each item has "variant" and the inputs named above. For every item let the program compute the quantity and finish with ' +
  'summary({"answers": [{"variant": item["variant"], "value": <number in the unit above>, "err": <its numerical error, if known>, "version": "...", "settings": "..."}]}). ' +
  'Work in a new folder per item. Never compute the answer in Python and never write a known value in: the same script is run once without the program, and one that still finds the answers is refused.';

const MAX_STEPS = 8;
/** A program that gave no number may have met a busy machine: it may come back this often. */
const MAX_SILENT = 3;

export type OfferStatus = 'new' | 'passed' | 'failed';

export interface OfferView {
  id: string;
  name: string;
  quantity: string;
  basis: string;
  fittedTo: string;
  source: string;
  status: OfferStatus;
  note: string;
  cases: ExamCase[];
  runs: number;
}

export interface NeedView {
  quantity: string;
  asks: string;
  unit: string;
  status: 'open' | 'looking' | 'met';
  note: string;
  asked: number;
}

/** What happened at the door, kept with the run. */
export interface GateEntry {
  id: string;
  name: string;
  quantity: string;
  image_id: string;
  ok: boolean;
  fitted_to: string;
  why: string;
  cases: ExamCase[];
}

/** One more voice on one variant, in the shape the bench reads. */
export interface Second {
  value: number;
  err?: number;
  program: string;
  version: string;
  settings: string;
  cite: string;
  fitted_to?: string;
}

interface OfferRow {
  owner_key: string;
  id: string;
  name: string;
  quantity: string;
  basis: string;
  fitted_to: string;
  program: string;
  source: string;
  status: OfferStatus;
  exam: Exam | null;
  exam_key: string;
  silent: number;
  note: string;
  runs: number;
}

interface NeedRow {
  quantity: string;
  need: Need;
  status: NeedView['status'];
  note: string;
  asked: number;
}

type Runner = Pick<DockerRunner, 'run' | 'imageExists'>;

const WITHDRAWN = /^Withdrawn by the person/;

export class Buyer {
  private readonly busy = new Map<string, Promise<void>>();
  private readonly shelf: readonly ShelfItem[];

  constructor(
    private readonly deps: {
      pool: pg.Pool;
      instruments: Instruments;
      runner: Runner;
      shelf?: readonly ShelfItem[];
      /** Searches and drives programs nobody bought before. Absent: buying is switched off. */
      live?: Supplier;
    },
  ) {
    this.shelf = deps.shelf ?? SHELF;
  }

  get buying(): boolean {
    return Boolean(this.deps.live);
  }

  /**
   * Everybody but the first program, on the items of one run. Never throws: a second opinion
   * that falls over costs the run a comparison, not its result.
   */
  async opinions(
    ownerId: string | null,
    need: Need,
    items: readonly Item[],
  ): Promise<{ seconds: Second[][]; gate: GateEntry[] }> {
    const seconds: Second[][] = items.map(() => []);
    const gate: GateEntry[] = [];
    try {
      await this.want(ownerId, need);
      await this.refreshShelf(ownerId, need);
      let offers = await this.offers(ownerId, need.quantity);
      for (const o of offers) await this.exam(ownerId, o, need);
      offers = await this.offers(ownerId, need.quantity);
      if (!(await this.speaks(ownerId, offers))) {
        // Nobody here may speak yet. The shelf first: it costs nothing and needs no network.
        await this.buy(ownerId, need, shelfSupplier(this.shelf));
        offers = await this.offers(ownerId, need.quantity);
      }
      for (const o of offers) {
        const inst = await this.deps.instruments.get(ownerId, o.id);
        const gone = await this.absent(inst);
        gate.push({
          id: o.id,
          name: o.name,
          quantity: o.quantity,
          image_id: inst?.imageId ?? '',
          ok: o.status === 'passed' && !gone,
          fitted_to: o.fitted_to,
          why: gone || o.note,
          cases: o.exam?.cases ?? [],
        });
        if (o.status !== 'passed' || gone || !inst) continue;
        const { answers } = await askProgram(
          this.deps.runner,
          { image: inst.image, pythonPaths: inst.pythonPaths, program: o.program },
          need,
          items,
        );
        answers.forEach((a, n) => {
          if (!a) return;
          const fitted = o.fitted_to ? a.fitted_to || o.fitted_to : (a.fitted_to ?? '');
          seconds[n]?.push({
            value: a.value,
            ...(a.err === undefined ? {} : { err: a.err }),
            program: `${o.name}, ${o.basis}`,
            version: a.version || inst.pins.join(', ') || 'unstated',
            settings: a.settings || 'unstated',
            cite: a.cite || `${o.name}, ${o.basis}`,
            ...(fitted ? { fitted_to: fitted } : {}),
          });
        });
        await this.deps.instruments.touch(ownerId, o.id);
        await this.deps.pool.query(
          'UPDATE instrument_offers SET runs = runs + 1 WHERE owner_key = $1 AND id = $2 AND quantity = $3',
          [ownerId ?? '', o.id, o.quantity],
        );
      }
      const met = await this.settle(ownerId, need);
      if (!met && this.deps.live) this.buyInBackground(ownerId, need, this.deps.live);
    } catch (e) {
      gate.push({
        id: 'buyer',
        name: 'the buyer',
        quantity: need.quantity,
        image_id: '',
        ok: false,
        fitted_to: '',
        why: `could not look for a second program: ${(e as Error).message.slice(0, 300)}`,
        cases: [],
      });
    }
    return { seconds, gate };
  }

  /** A bot brings a program it fetched, for something the bench is missing. */
  async offer(
    ownerId: string | null,
    quantity: string,
    p: Omit<Proposal, 'packages' | 'purpose'>,
  ): Promise<{ ok: true; exam: Exam } | { ok: false; reason: string }> {
    const need = await this.needOf(ownerId, quantity);
    if (!need) {
      const open = (await this.needs(ownerId)).map((n) => n.quantity).join(', ');
      return {
        ok: false,
        reason: `The bench has asked for no ${quantity}. It asked for: ${open || 'nothing yet; a run on the bench writes down what it is missing'}.`,
      };
    }
    const inst = await this.deps.instruments.get(ownerId, p.id);
    if (!inst) return { ok: false, reason: `No instrument ${p.id}: fetch_instrument first.` };
    const same = own(need, [p.id, p.name, ...inst.packages, p.program]);
    if (same) return { ok: false, reason: same };
    const gone = await this.absent(inst);
    if (gone) return { ok: false, reason: gone };
    const row = await this.save(ownerId, need, p, 'bot');
    const exam = await this.exam(ownerId, row, need);
    await this.settle(ownerId, need);
    return exam ? { ok: true, exam } : { ok: false, reason: row.note || 'It could not be asked.' };
  }

  async needs(ownerId: string | null): Promise<NeedView[]> {
    const { rows } = await this.deps.pool.query<NeedRow>(
      "SELECT * FROM instrument_needs WHERE owner_key = $1 ORDER BY status = 'met', updated_at DESC",
      [ownerId ?? ''],
    );
    return rows.map((r) => ({
      quantity: r.quantity,
      asks: r.need.asks,
      unit: r.need.unit,
      status: r.status,
      note: r.note,
      asked: r.asked,
    }));
  }

  /** What a bot has to be told to answer a need. The exam's answers are never part of it. */
  async brief(ownerId: string | null): Promise<string> {
    const { rows } = await this.deps.pool.query<NeedRow>(
      "SELECT * FROM instrument_needs WHERE owner_key = $1 AND status <> 'met' ORDER BY updated_at DESC LIMIT 5",
      [ownerId ?? ''],
    );
    if (!rows.length) return '';
    return `The bench is missing a second program for:\n${rows
      .map((r) => `- ${told(r.need)}`)
      .join(
        '\n',
      )}\nFetch one that is not fitted to that quantity, then offer_instrument. ${CONTRACT}`;
  }

  async list(ownerId: string | null): Promise<OfferView[]> {
    const { rows } = await this.deps.pool.query<OfferRow>(
      "SELECT * FROM instrument_offers WHERE owner_key = $1 ORDER BY status = 'passed' DESC, quantity, id",
      [ownerId ?? ''],
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      quantity: r.quantity,
      basis: r.basis,
      fittedTo: r.fitted_to,
      source: r.source,
      status: r.status,
      note: r.note,
      cases: r.exam?.cases ?? [],
      runs: r.runs,
    }));
  }

  /** Waits for whatever is being bought right now (shutdown, tests). */
  async settled(): Promise<void> {
    await Promise.all([...this.busy.values()]);
  }

  // The steps.

  private async want(ownerId: string | null, need: Need): Promise<void> {
    await this.deps.pool.query(
      `INSERT INTO instrument_needs (owner_key, quantity, need, asked) VALUES ($1, $2, $3, 1)
       ON CONFLICT (owner_key, quantity) DO UPDATE SET need = $3, asked = instrument_needs.asked + 1, updated_at = now()`,
      [ownerId ?? '', need.quantity, JSON.stringify(need)],
    );
  }

  private async needOf(ownerId: string | null, quantity: string): Promise<Need | undefined> {
    const { rows } = await this.deps.pool.query<{ need: unknown }>(
      'SELECT need FROM instrument_needs WHERE owner_key = $1 AND quantity = $2',
      [ownerId ?? '', quantity],
    );
    const parsed = Need.safeParse(rows[0]?.need);
    return parsed.success ? parsed.data : undefined;
  }

  private async offers(ownerId: string | null, quantity: string): Promise<OfferRow[]> {
    const { rows } = await this.deps.pool.query<OfferRow>(
      'SELECT * FROM instrument_offers WHERE owner_key = $1 AND quantity = $2 ORDER BY created_at, id',
      [ownerId ?? '', quantity],
    );
    return rows;
  }

  /** A shelf entry whose script changed is a different offer: it is taken over and examined anew. */
  private async refreshShelf(ownerId: string | null, need: Need): Promise<void> {
    for (const o of await this.offers(ownerId, need.quantity)) {
      const item = this.shelf.find((s) => s.id === o.id && s.quantity === o.quantity);
      if (o.source === 'shelf' && item && item.program !== o.program)
        await this.save(ownerId, need, item, 'shelf');
    }
  }

  private async save(
    ownerId: string | null,
    need: Need,
    p: Omit<Proposal, 'packages' | 'purpose'>,
    source: string,
  ): Promise<OfferRow> {
    const { rows } = await this.deps.pool.query<OfferRow>(
      `INSERT INTO instrument_offers (owner_key, id, quantity, name, basis, fitted_to, program, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (owner_key, id, quantity) DO UPDATE SET name = $4, basis = $5, fitted_to = $6,
         program = $7, source = $8, status = 'new', exam = NULL, exam_key = '', silent = 0, note = '',
         updated_at = now()
       RETURNING *`,
      [ownerId ?? '', p.id, need.quantity, p.name, p.basis, p.fitted_to, p.program, source],
    );
    const row = rows[0];
    if (!row) throw new Error('The offer was not kept.');
    return row;
  }

  /** Why a program cannot be asked at all just now; empty when it can. */
  private async absent(inst: Instrument | undefined): Promise<string> {
    if (!inst) return 'the program is not on this machine';
    if (inst.status === 'failed' && WITHDRAWN.test(inst.note)) return 'you withdrew this program';
    if (!(await this.deps.runner.imageExists(inst.image)))
      return 'the program is not on this machine any more';
    return '';
  }

  /**
   * The exam, once per build, script and set of questions. A miss stands; a program that gave no
   * number at all may have met a busy machine and is asked again, a few times.
   */
  private async exam(
    ownerId: string | null,
    offer: OfferRow,
    need: Need,
  ): Promise<Exam | undefined> {
    const inst = await this.deps.instruments.get(ownerId, offer.id);
    if (!inst || (await this.absent(inst))) return undefined;
    const imageId = await this.deps.instruments.refreshImage(ownerId, offer.id);
    const key = examKey(imageId, offer.program, need);
    const known = offer.exam_key === key ? offer.exam : null;
    if (known && (known.outcome !== 'silent' || offer.silent >= MAX_SILENT)) return known;
    const exam = await examine(
      this.deps.runner,
      { image: inst.image, pythonPaths: inst.pythonPaths, program: offer.program },
      need,
    );
    await this.deps.pool.query(
      `UPDATE instrument_offers SET status = $4, exam = $5, exam_key = $6, note = $7, updated_at = now(),
         silent = CASE WHEN $8 THEN CASE WHEN exam_key = $6 THEN silent + 1 ELSE 1 END ELSE 0 END
       WHERE owner_key = $1 AND id = $2 AND quantity = $3`,
      [
        ownerId ?? '',
        offer.id,
        offer.quantity,
        exam.ok ? 'passed' : 'failed',
        JSON.stringify(exam),
        key,
        exam.why.slice(0, 1500),
        exam.outcome === 'silent',
      ],
    );
    return exam;
  }

  /** Walks a supplier's proposals until one of them counts, or it has no more. */
  private async buy(ownerId: string | null, need: Need, supplier: Supplier): Promise<void> {
    const history: Attempt[] = (await this.offers(ownerId, need.quantity)).map((o) => ({
      id: o.id,
      kind: 'offer',
      program: o.program,
      ok: o.status === 'passed',
      said: o.note + (o.fitted_to ? ` (fitted to ${o.fitted_to})` : ''),
    }));
    for (let n = 0; n < MAX_STEPS; n++) {
      const step = await supplier.next(need, history);
      if (!step) return;
      const tell = (ok: boolean, said: string) =>
        history.push({ id: step.id, kind: step.kind, program: step.program, ok, said });
      const same = own(need, [step.id, ...step.packages, step.program]);
      if (same) {
        tell(false, same);
        continue;
      }
      const here = await this.bring(ownerId, step, supplier);
      if (here) {
        tell(false, here);
        continue;
      }
      if (step.kind === 'look') {
        const seen = await this.deps.instruments.probe(ownerId, step.id, step.program);
        tell(seen.ok, seen.ok ? seen.printed : seen.reason);
        continue;
      }
      const row = await this.save(ownerId, need, step, supplier.source);
      const exam = await this.exam(ownerId, row, need);
      tell(Boolean(exam?.ok), exam?.why ?? 'it could not be asked');
      if (exam?.ok && !step.fitted_to) return;
    }
  }

  /** Gets a program onto this machine. Empty when it is here, else why it is not. */
  private async bring(ownerId: string | null, step: Step, supplier: Supplier): Promise<string> {
    const inst = await this.deps.instruments.get(ownerId, step.id);
    // Withdrawn is the person's word; no supplier goes around it.
    if (inst?.status === 'failed' && WITHDRAWN.test(inst.note)) return await this.absent(inst);
    if (inst && !(await this.absent(inst))) {
      const wants = [...step.packages].sort().join(' ');
      if (supplier.source === 'shelf' || wants === [...inst.packages].sort().join(' ')) return '';
    }
    if (supplier.source === 'shelf') {
      const image = step.kind === 'offer' ? step.image : undefined;
      if (!image || !(await this.deps.runner.imageExists(image)))
        return 'the program is not on this machine, and the shelf downloads nothing';
      await this.deps.instruments.enrol(ownerId, { ...step, image });
      return '';
    }
    const asked = InstrumentFetch.safeParse(step);
    if (!asked.success) return asked.error.issues[0]?.message ?? 'not a valid request';
    const got = await this.deps.instruments.fetch(ownerId, 'model', asked.data);
    return got.ok ? '' : got.reason;
  }

  private buyInBackground(ownerId: string | null, need: Need, live: Supplier): void {
    const key = `${ownerId ?? ''}/${need.quantity}`;
    if (this.busy.has(key)) return;
    const work = (async () => {
      await this.deps.pool.query(
        "UPDATE instrument_needs SET status = 'looking', note = 'A model is looking for one.' WHERE owner_key = $1 AND quantity = $2",
        [ownerId ?? '', need.quantity],
      );
      let failed = '';
      try {
        if (!(await this.bringBack(ownerId, need))) await this.buy(ownerId, need, live);
      } catch (e) {
        failed = `The search stopped: ${(e as Error).message.slice(0, 300)}`;
      }
      await this.settle(ownerId, need, failed);
    })()
      .catch(() => undefined)
      .finally(() => this.busy.delete(key));
    this.busy.set(key, work);
  }

  /** The offer that satisfies a need: passed, fitted to nothing, and here to be asked. */
  private async speaks(
    ownerId: string | null,
    offers: readonly OfferRow[],
  ): Promise<OfferRow | undefined> {
    for (const o of offers.filter(counts))
      if (!(await this.absent(await this.deps.instruments.get(ownerId, o.id)))) return o;
    return undefined;
  }

  /** Programs that passed and were let go for room are built again, before anybody shops for new ones. */
  private async bringBack(ownerId: string | null, need: Need): Promise<boolean> {
    for (const o of (await this.offers(ownerId, need.quantity)).filter(counts)) {
      const inst = await this.deps.instruments.get(ownerId, o.id);
      if (!inst || (inst.status === 'failed' && WITHDRAWN.test(inst.note))) continue;
      const got = await this.deps.instruments.fetch(ownerId, inst.authorBot, {
        id: inst.id,
        packages: inst.packages,
        purpose: inst.purpose,
        howto: inst.howto,
      });
      if (got.ok && (await this.exam(ownerId, o, need))?.ok) return true;
    }
    return false;
  }

  /** Writes down where a need stands. True when a program that is fitted to nothing answers it. */
  private async settle(ownerId: string | null, need: Need, failed = ''): Promise<boolean> {
    const offers = await this.offers(ownerId, need.quantity);
    const met = await this.speaks(ownerId, offers);
    const fitted = offers.find((o) => o.status === 'passed' && o.fitted_to);
    const note = met
      ? `${met.name} answers it.`
      : failed ||
        (fitted
          ? `${fitted.name} passed, but it was fitted to ${fitted.fitted_to}, so its word counts for nothing here.`
          : offers[0]
            ? offers[0].status === 'passed'
              ? `${offers[0].name} passed, but it cannot be asked now: it was withdrawn or is not on this machine any more.`
              : `${offers[0].name} did not pass: ${offers[0].note}`
            : 'Nobody has offered one.');
    await this.deps.pool.query(
      'UPDATE instrument_needs SET status = $3, note = $4, updated_at = now() WHERE owner_key = $1 AND quantity = $2',
      [ownerId ?? '', need.quantity, met ? 'met' : 'open', note.slice(0, 1000)],
    );
    return Boolean(met);
  }
}

/** Passed, and fitted to nothing: the only kind of second opinion a need is satisfied by. */
const counts = (o: OfferRow) => o.status === 'passed' && !o.fitted_to;

/** A program may not second itself, under whatever name it comes back. */
function own(need: Need, said: readonly string[]): string {
  const hit = need.not_by.find((name) =>
    said.some((s) => new RegExp(`(?<![a-z0-9])${escape(name)}(?![a-z0-9])`, 'i').test(s)),
  );
  return hit
    ? `${hit} gave the first answer here, so it cannot be the second one: bring another program`
    : '';
}
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A need in words, without the exam: the known answers never leave the bench. */
export function told(need: Need): string {
  return `${need.quantity} (${need.unit}): ${need.asks}. Inputs per item: ${Object.entries(
    need.inputs,
  )
    .map(([k, v]) => `${k} = ${v}`)
    .join('; ')}. Not by: ${need.not_by.join(', ') || 'anyone may'}.`;
}
