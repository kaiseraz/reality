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
import { prose } from './params.ts';
import { SHELF, shelfSupplier, type ShelfItem } from './recorded.ts';

/**
 * The bench's buyer: from "somebody has to compute this" to the programs that may.
 *
 *   need → look → room → build → drive → exam → run → keep, or let go
 *
 * No tool is wired to anything, the first program as little as the second. A run says what it
 * needs computed, and by two programs if it can be had; that is written down as a need. Whoever
 * can propose a program is asked: the shelf (programs bought before, see recorded.ts), a bot that
 * brings one with offer_instrument, or, when a person switched buying on, a model that searches
 * Debian and writes the script that drives what it found. All three walk the same way: the program goes into an image of its own, sits the exam the recipe sets,
 * and only then is asked the run's own question. What it was fitted to is written beside its
 * name, and a need that only a fitted program answers stays open.
 */

/** A program with the script that drives it. */
export const Proposal = InstrumentFetch.omit({ howto: true }).extend({
  /** How a person would call it: Elmer, LAMMPS. */
  name: z.string().trim().min(1).max(60),
  /** What its physics rests on, in a phrase the bench can repeat. */
  basis: prose(5, 200),
  /** What it was tuned on, empty if nothing. A fit agreeing with its own fit seconds nobody. */
  fitted_to: prose(0, 300).default(''),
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
  'summary({"answers": [{"variant": item["variant"], "value": <number in the unit above>, "coarse": <the same number from a clearly coarser grid or basis>, "settings_coarse": "...", "version": "...", "settings": "..."}]}). ' +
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

/** What one program said about one variant, in the shape the bench reads. */
export interface Voice {
  value: number;
  err?: number;
  coarse?: number;
  settings_coarse?: string;
  program: string;
  version: string;
  settings: string;
  cite: string;
  fitted_to?: string;
  /** The most it was off on a known case: what its word is worth where nothing is known. */
  exam_off_pct?: number;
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

/** One program answers, another agrees or does not. Fewer than two, and something is missing. */
const ENOUGH = 2;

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
   * Asks everybody who may speak about the items of one run. The first voice on an item is the
   * answer the bench works with: of the programs fitted to nothing, the one that did best on the
   * exam. The rest are second opinions. Nobody to answer first is a run that cannot be made, and
   * `why` says so in words a person can act on.
   */
  async voices(
    ownerId: string | null,
    need: Need,
    items: readonly Item[],
  ): Promise<{ voices: Voice[][]; gate: GateEntry[]; why: string }> {
    await this.want(ownerId, need);
    await this.refreshShelf(ownerId, need);
    for (const o of await this.offers(ownerId, need.quantity)) await this.exam(ownerId, o, need);
    // The shelf first: it costs nothing and needs no network.
    if ((await this.speaking(ownerId, need)).length < ENOUGH)
      await this.buy(ownerId, need, shelfSupplier(this.shelf));
    // With nobody to answer there is nothing to show meanwhile, so the run waits for the search.
    if (this.deps.live && (await this.speaking(ownerId, need)).length === 0)
      await this.buyInBackground(ownerId, need, this.deps.live);

    const voices: Voice[][] = items.map(() => []);
    const gate: GateEntry[] = [];
    const problems: string[] = [];
    const offers = (await this.offers(ownerId, need.quantity)).sort(byMerit);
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
      const { answers, problem } = await askProgram(
        this.deps.runner,
        { image: inst.image, pythonPaths: inst.pythonPaths, program: o.program },
        need,
        items,
      );
      if (problem) problems.push(`${o.name}: ${problem}`);
      answers.forEach((a, n) => {
        if (!a) return;
        const fitted = o.fitted_to ? a.fitted_to || o.fitted_to : (a.fitted_to ?? '');
        voices[n]?.push({
          value: a.value,
          ...(a.err === undefined ? {} : { err: a.err }),
          ...(a.coarse === undefined ? {} : { coarse: a.coarse }),
          ...(a.settings_coarse ? { settings_coarse: a.settings_coarse } : {}),
          program: `${o.name}, ${o.basis}`,
          version: a.version || inst.pins.join(', ') || 'unstated',
          settings: a.settings || 'unstated',
          cite: a.cite || `${o.name}, ${o.basis}`,
          ...(fitted ? { fitted_to: fitted } : {}),
          exam_off_pct: worst(o),
        });
      });
      await this.deps.instruments.touch(ownerId, o.id);
      await this.deps.pool.query(
        'UPDATE instrument_offers SET runs = runs + 1 WHERE owner_key = $1 AND id = $2 AND quantity = $3',
        [ownerId ?? '', o.id, o.quantity],
      );
    }
    const note = await this.settle(ownerId, need);
    if (note && this.deps.live) void this.buyInBackground(ownerId, need, this.deps.live);
    // A program that was fitted to the answer cannot be the one that gives it.
    const mute = voices.some((v) => !v[0] || v[0].fitted_to);
    return {
      voices,
      gate,
      why: mute
        ? `No program here could compute this. ${[...problems, note].filter(Boolean).join(' ')}`
        : '',
    };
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
    return `The bench is missing a program, or a second one, for:\n${rows
      .map((r) => `- ${told(r.need)} ${r.note}`)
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

  /** Writes a need down before any run asks for it, so a bot can already bring a program. */
  async want(ownerId: string | null, need: Need): Promise<void> {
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

  /** Walks a supplier's proposals until two programs may speak, or it has no more. */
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
      if (history.some((h) => h.id === step.id && h.ok && h.kind === 'offer')) {
        tell(false, `${step.id} speaks here already and cannot second itself: bring another`);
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
      if (exam?.ok && (await this.speaking(ownerId, need)).length >= ENOUGH) return;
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

  /** One search per need at a time; whoever asks again waits for the one that runs. */
  private buyInBackground(ownerId: string | null, need: Need, live: Supplier): Promise<void> {
    const key = `${ownerId ?? ''}/${need.quantity}`;
    const running = this.busy.get(key);
    if (running) return running;
    const work = (async () => {
      await this.deps.pool.query(
        "UPDATE instrument_needs SET status = 'looking', note = 'A model is looking for one.' WHERE owner_key = $1 AND quantity = $2",
        [ownerId ?? '', need.quantity],
      );
      let failed = '';
      try {
        await this.bringBack(ownerId, need);
        if ((await this.speaking(ownerId, need)).length < ENOUGH)
          await this.buy(ownerId, need, live);
      } catch (e) {
        failed = `The search stopped: ${(e as Error).message.slice(0, 300)}`;
      }
      await this.settle(ownerId, need, failed);
    })()
      .catch(() => undefined)
      .finally(() => this.busy.delete(key));
    this.busy.set(key, work);
    return work;
  }

  /** Who counts on a need: passed, fitted to nothing, and here to be asked. */
  private async speaking(ownerId: string | null, need: Need): Promise<OfferRow[]> {
    const out: OfferRow[] = [];
    for (const o of (await this.offers(ownerId, need.quantity)).filter(counts))
      if (!(await this.absent(await this.deps.instruments.get(ownerId, o.id)))) out.push(o);
    return out;
  }

  /** Programs that passed and were let go for room are built again, before anybody shops for new ones. */
  private async bringBack(ownerId: string | null, need: Need): Promise<void> {
    for (const o of (await this.offers(ownerId, need.quantity)).filter(counts)) {
      const inst = await this.deps.instruments.get(ownerId, o.id);
      if (!inst || !(await this.absent(inst))) continue;
      if (inst.status === 'failed' && WITHDRAWN.test(inst.note)) continue;
      const got = await this.deps.instruments.fetch(ownerId, inst.authorBot, {
        id: inst.id,
        packages: inst.packages,
        purpose: inst.purpose,
        howto: inst.howto,
      });
      if (got.ok) await this.exam(ownerId, o, need);
    }
  }

  /** Writes down where a need stands. Empty when two programs answer it, else what is missing. */
  private async settle(ownerId: string | null, need: Need, failed = ''): Promise<string> {
    const offers = await this.offers(ownerId, need.quantity);
    const here = await this.speaking(ownerId, need);
    const names = here.map((o) => o.name).join(' and ');
    const others = offers
      .filter((o) => !here.includes(o) && !here.some((h) => h.id === o.id))
      .map((o) =>
        o.status !== 'passed'
          ? `${o.name} did not pass: ${o.note || 'it could not be asked'}.`
          : o.fitted_to
            ? `${o.name} passed, but it was fitted to ${o.fitted_to}, so its word counts for nothing here.`
            : `${o.name} passed, but it cannot be asked now: it was withdrawn or is not on this machine any more.`,
      );
    const met = here.length >= ENOUGH;
    const missing = [
      here.length ? `Only ${names} answers it.` : 'Nobody answers it.',
      here.length ? '' : examDoubted(offers),
      ...others,
      failed,
    ]
      .filter(Boolean)
      .join(' ')
      .slice(0, 1000);
    await this.deps.pool.query(
      'UPDATE instrument_needs SET status = $3, note = $4, updated_at = now() WHERE owner_key = $1 AND quantity = $2',
      [ownerId ?? '', need.quantity, met ? 'met' : 'open', met ? `${names} answer it.` : missing],
    );
    return met ? '' : missing;
  }
}

/**
 * Strangers that miss the exam and still agree with each other say something about the exam: the
 * known answers are likely wrong. It is said, and never acted on; the bench does not move its
 * own goalposts.
 */
function examDoubted(offers: readonly OfferRow[]): string {
  const missed = offers.filter((o) => o.exam?.outcome === 'missed' && !o.fitted_to);
  for (const [n, a] of missed.entries())
    for (const b of missed.slice(n + 1)) {
      const agree = a.exam?.cases.every((c, i) => {
        const other = b.exam?.cases[i];
        return (
          c.got !== null &&
          typeof other?.got === 'number' &&
          Math.abs(c.got - other.got) <= (c.tolerance_pct / 100) * Math.abs(c.got)
        );
      });
      if (agree)
        return `${a.name} and ${b.name} agree with each other and not with the known answers, so the exam itself is probably wrong: look at its formula or source.`;
    }
  return '';
}

/** Passed, and fitted to nothing: the only kind of program a need is satisfied by. */
const counts = (o: OfferRow) => o.status === 'passed' && !o.fitted_to;

const worst = (o: OfferRow) => Math.max(0, ...(o.exam?.cases ?? []).map((c) => c.off_pct ?? 0));
/** Who answers first: never a fitted program, and of the rest the one closest on the exam. */
const byMerit = (a: OfferRow, b: OfferRow) =>
  Number(Boolean(a.fitted_to)) - Number(Boolean(b.fitted_to)) ||
  worst(a) - worst(b) ||
  a.id.localeCompare(b.id);

/** A need in words, without the exam: the known answers never leave the bench. */
export function told(need: Need): string {
  return `${need.quantity} (${need.unit}): ${need.asks}. Inputs per item: ${Object.entries(
    need.inputs,
  )
    .map(([k, v]) => `${k} = ${v}`)
    .join('; ')}.`;
}
