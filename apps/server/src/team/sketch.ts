import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type pg from 'pg';
import { z } from 'zod';
import type { LabSketch, SketchState, SketchStatus } from '@reality/schemas';
import type { ToolSpec } from '../chat/model.ts';
import type { ToolOutcome } from '../chat/tools.ts';
import { PROVEBENCH_IMAGE } from '../lab/provebench.ts';
import type { DockerRunner } from '../sandbox/docker-runner.ts';
import { napWatch } from '../sandbox/nap.ts';
import {
  goalOf,
  hasList,
  judgeMass,
  judgeProofs,
  proofsOf,
  reportText,
  type PartCheck,
  type PartEvidence,
  type Proof,
} from './parts.ts';
import { boughtOpen, BoughtShape, type Reads } from './bought.ts';
import type { ResearchState } from './research.ts';
import { shapeKey } from './run-shapes.ts';

/**
 * The sketch of a room: what the team is going to build, as named slots with a place, a space, a
 * highest mass and the interfaces that join them, before anybody builds. Only the lead writes it,
 * because an interface belongs to both of its neighbours and neither may move it alone; the bench
 * draws and checks every version (provebench.sketch), and the person approves it. A small change
 * afterwards keeps the approval, a big one asks again.
 *
 * The finished parts replace the slots one by one (submit): a part goes in only when everything its
 * slot asks for is proven and it fits (provebench.fit); otherwise it goes back with the reasons and
 * nothing in the sketch changes. Every version of a part is kept.
 */

type Json = Record<string, unknown>;
export interface SketchItem extends Json {
  id: string;
}
export interface SketchData {
  title: string;
  description: string;
  limits: { mass_g?: number; size_mm?: number[] };
  /** What the whole has to prove before anybody builds: that it flies straight, does not tip … */
  proofs?: Proof[];
  /** Or why nothing about the whole has to be reckoned. */
  no_proofs?: string;
  slots: SketchItem[];
  interfaces: SketchItem[];
}

/** Where a slot's part meets a neighbour, in the frame the part is drawn in (provebench.fit). */
export interface Meets {
  id: string;
  holes?: number[][];
  along?: number[];
  at?: number[][];
}

export interface SketchSummary {
  slots: number;
  solids: number;
  interfaces: number;
  mass_g: number;
  size_mm: number[];
  checks_passed: number;
  checks_failed: number;
  failed: { title: string; detail: string }[];
  /** By slot; missing for a sketch drawn before the bench said it. */
  meets?: Record<string, Meets[]>;
}

/** The newest version of a part that was handed in for a slot, and what became of it. */
export interface SlotPart {
  slot: string;
  n: number;
  status: 'fitted' | 'rejected' | 'outdated';
  checks: PartCheck[];
  massG: number;
  sha: string;
  /** Why it had to come out again. */
  why: string;
  /** The version of the sketch it was built to. */
  sketchVersion: number;
  /** A real part is in the slot: this one, or an earlier one while this one went back. */
  inPlace: boolean;
}

export interface SketchVersion {
  chatId: string;
  version: number;
  status: SketchStatus;
  data: SketchData;
  summary: SketchSummary;
  why: string;
  createdAt: string;
  /** Whether what the whole has to prove is proven for this version; left out where nothing is asked. */
  proven?: boolean;
}

/** What the bench writes of a sketch and the app may ask for; nothing else is ever served. */
export const SKETCH_FILES = ['scene.json', 'checks.json', 'model.glb', 'model.step'];
/** A part that was handed in from elsewhere, moved to where it belongs in its slot. */
const placedName = (slot: string) => `placed-${slot}.step`;
/** What the person gets once all of it is real, in the order it is handed over. */
export const PACKAGE_FILES = ['buildplan.pdf', 'parts-list.csv', 'model.step', 'parts.zip'];
/** How many drawn versions stay on disk; what the older ones said stays in the database. */
const KEEP = 12;
const LIMITS = { timeoutMs: 280_000, memoryMb: 3072, cpus: 2 };
/** Parts handed in together are tried in one run, which may take this much longer for each. */
const MORE_MS = 25_000;
/** So many parts may be handed in at once. */
const AT_ONCE = 20;
/** A drawing of every part and a sheet for every step take longer than a look at the sketch. */
const PACKAGE_LIMITS = {
  ...LIMITS,
  timeoutMs: 900_000,
  tmpMb: 1024,
  maxOutputBytes: 200 * 1024 * 1024,
};
const MAX_JSON = 400_000;
const ID = /^[a-z0-9][a-z0-9_-]{0,59}$/;

const CODE = String.raw`
import json, sys

try:
    from provebench.sketch import SketchError, build, summary_of
    from provebench.fit import fit, meets, placed, read_part
    from provebench.package import package
except ImportError:
    print(json.dumps({"error": "The bench image is older than the bench itself. Build it again: npm run bench:build"}))
    raise SystemExit(3)

def load(name):
    with open("/input/" + name, encoding="utf-8") as fh:
        return json.load(fh)

data, job = load("sketch.json"), load("job.json")
try:
    real, fits = {}, {}
    for slot, name in job["real"].items():
        try:
            shape = read_part("/input/" + name)
            if slot in job.get("place", {}):
                # From here on the part is where it belongs: this is the file that is kept.
                from build123d import export_step
                shape = placed(shape, job["place"][slot])
                kept = "/output/placed-" + slot + ".step"
                export_step(shape, kept)
                shape = read_part(kept)
            if slot in job["fit"]:
                fits[slot] = fit(data, slot, shape)
            if fits.get(slot, {}).get("ok", True) and slot not in job.get("hold", []):
                real[slot] = shape
        except SketchError as e:
            if slot not in job["fit"]:
                raise
            fits[slot] = {"ok": False, "mass_g": 0, "checks": [{"id": "sound", "title": "It is a sound solid", "ok": False, "detail": str(e)}]}
    # A new part that does not go in leaves the one that is there where it is.
    for slot, name in job.get("old", {}).items():
        if slot not in real:
            real[slot] = read_part("/input/" + name)
    out = {"fits": fits}
    if job["draw"] == "package":
        out["package"] = package(data, real, "/output")
    if job["draw"] == "always" or (job["draw"] == "fitting" and any(f["ok"] and s not in job.get("hold", []) for s, f in fits.items())):
        for s in data["slots"]:
            s["state"] = "real" if s["id"] in real else "sketch"
        out["summary"] = {**summary_of(build(data, real).save("/output")), "meets": meets(data)}
except SketchError as e:
    print(json.dumps({"error": str(e)}))
    raise SystemExit(4)
print(json.dumps(out))
`;

export interface SketchChange {
  title?: string;
  description?: string;
  limits?: SketchData['limits'];
  proofs?: Proof[];
  noProofs?: string;
  slots?: SketchItem[];
  interfaces?: SketchItem[];
  removeSlots?: string[];
  removeInterfaces?: string[];
}

const EMPTY: SketchData = { title: '', description: '', limits: {}, slots: [], interfaces: [] };

/** Where the origin of a part's file goes in the frame of its slot, and how it is turned there. */
export interface Place {
  at?: number[] | undefined;
  axis?: number[] | undefined;
  turn?: number | undefined;
}
const VEC3 = z.array(z.number().finite().min(-1e5).max(1e5)).length(3);
const PlaceShape = z
  .object({ at: VEC3.optional(), axis: VEC3.optional(), turn: z.number().finite().optional() })
  .strict();

/** A proof with its goal: the same name with a lower goal is another proof. */
const proofMark = (p: Proof): string => `proof_${JSON.stringify(ordered(p))}`;

const without = (item: SketchItem, ...keys: string[]): Json =>
  Object.fromEntries(Object.entries(item).filter(([k]) => !keys.includes(k)));

/** Puts items over those of the same id, field by field (null takes a field away); new ones go last. */
function merged(old: SketchItem[], items: SketchItem[]): SketchItem[] {
  const out = new Map(old.map((x) => [x.id, x]));
  for (const item of items) {
    // Whether a slot is still a sketch, being built or real is never the lead's word.
    const next = Object.entries({ ...out.get(item.id), ...item }).filter(
      ([k, v]) => v !== null && k !== 'state',
    );
    out.set(item.id, { ...Object.fromEntries(next), id: item.id });
  }
  return [...out.values()];
}

/** What the whole has to prove, after a change: a list, or the reason why there is none. */
function wholeOf(old: SketchData, c: SketchChange): Pick<SketchData, 'proofs' | 'no_proofs'> {
  if (c.proofs?.length) return { proofs: c.proofs };
  if (c.noProofs?.trim()) return { no_proofs: c.noProofs.trim() };
  return {
    ...(old.proofs ? { proofs: old.proofs } : {}),
    ...(old.no_proofs ? { no_proofs: old.no_proofs } : {}),
  };
}

/** The sketch after a change. What joined a removed slot to its neighbours goes with it. */
export function changed(old: SketchData, c: SketchChange): SketchData {
  const gone = new Set(c.removeSlots ?? []);
  const cut = new Set(c.removeInterfaces ?? []);
  const between = (i: SketchItem) => (Array.isArray(i.between) ? (i.between as unknown[]) : []);
  return {
    title: c.title?.trim() || old.title,
    description: c.description ?? old.description,
    limits: c.limits ?? old.limits,
    ...wholeOf(old, c),
    slots: merged(
      old.slots.filter((s) => !gone.has(s.id)),
      c.slots ?? [],
    ),
    interfaces: merged(
      old.interfaces.filter((i) => !cut.has(i.id) && !between(i).some((x) => gone.has(String(x)))),
      c.interfaces ?? [],
    ),
  };
}

/** The database hands an object back with its keys in another order: that is not a change. */
const ordered = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(ordered)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, x]) => [k, ordered(x)]),
        )
      : v;
const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
const pairOf = (i: SketchItem) => (Array.isArray(i.between) ? i.between.map(String) : []);

/**
 * The sketch as far as anything reckoned about the whole can depend on it, and its mark: who builds
 * what, what it is called and what it has to prove change nothing. `masses`: of the parts that are
 * real by now, in place of the most their slots may weigh.
 */
export function numbersOf(d: SketchData, masses: Record<string, number> = {}) {
  const slots = d.slots.map((s) => ({
    ...without(s, 'builder', 'job', 'proofs', 'fit_only', 'name', 'bought'),
    ...(s.id in masses ? { mass_g: masses[s.id] } : {}),
  }));
  const joints = d.interfaces.map((i) => without(i, 'name', 'note'));
  const data = { title: d.title, limits: d.limits, slots, interfaces: joints };
  const mark = createHash('sha256')
    .update(JSON.stringify(ordered([slots, joints])))
    .digest('hex');
  return { data, mark };
}

/** The slots a change touches, and those that share an interface with one: they have to know. */
export function affected(
  old: SketchData,
  now: SketchData,
): { slots: string[]; neighbours: string[] } {
  const touched = new Set<string>();
  const compare = (a: SketchItem[], b: SketchItem[], hit: (x: SketchItem) => void) => {
    const was = new Map(a.map((x) => [x.id, x]));
    for (const x of b) {
      const before = was.get(x.id);
      was.delete(x.id);
      if (!before) hit(x);
      else if (!same(before, x)) {
        hit(before);
        hit(x);
      }
    }
    for (const x of was.values()) hit(x);
  };
  // Who builds a slot or what it is for changes nothing for its neighbours.
  const form = (s: SketchItem): SketchItem => ({
    ...without(s, 'builder', 'job', 'name', 'bought'),
    id: s.id,
  });
  compare(old.slots.map(form), now.slots.map(form), (s) => touched.add(s.id));
  const neighbours = new Set<string>();
  for (const i of [...old.interfaces, ...now.interfaces]) {
    const pair = pairOf(i);
    if (pair.some((x) => touched.has(x)))
      for (const x of pair) if (!touched.has(x)) neighbours.add(x);
  }
  compare(old.interfaces, now.interfaces, (i) => {
    for (const x of pairOf(i)) if (!touched.has(x)) neighbours.add(x);
  });
  return { slots: [...touched], neighbours: [...neighbours] };
}

/**
 * What makes a change one the person has to see again, measured against what they approved (so
 * many small steps do not add up to a big one unseen). Empty when it is small.
 */
export function bigChange(
  approved: Pick<SketchVersion, 'data' | 'summary'>,
  now: Pick<SketchVersion, 'data' | 'summary'>,
): string[] {
  const out: string[] = [];
  const name = (d: SketchData, id: string) => String(d.slots.find((s) => s.id === id)?.name ?? id);
  const axis = ['wide', 'deep', 'tall'];
  now.summary.size_mm.forEach((v, k) => {
    const was = approved.summary.size_mm[k] ?? 0;
    if (Math.abs(v - was) > Math.max(1, 0.02 * was))
      out.push(`it is ${Math.round(v)} mm ${axis[k]} instead of ${Math.round(was)}`);
  });
  const [m, was] = [now.summary.mass_g, approved.summary.mass_g];
  if (Math.abs(m - was) > 0.05 * was)
    out.push(`it may weigh ${(m / 1000).toFixed(2)} kg instead of ${(was / 1000).toFixed(2)}`);
  if (!same(approved.data.limits, now.data.limits)) out.push('its limits changed');
  const whole = (d: SketchData) => [d.proofs ?? null, d.no_proofs ?? null];
  if (!same(whole(approved.data), whole(now.data)))
    out.push('another checklist for the whole of it');
  // The person approved what every part has to prove: nobody loosens that behind their back.
  const lists = approved.data.slots.filter((s) => {
    const next = now.data.slots.find((x) => x.id === s.id);
    const list = (x: SketchItem) => [x.proofs ?? null, x.fit_only ?? null];
    return (
      next &&
      (!same(list(s), list(next)) || (s.proofs && now.data.slots.some((x) => x.in === s.id)))
    );
  });
  if (lists.length)
    out.push(`another checklist for ${lists.map((s) => name(approved.data, s.id)).join(', ')}`);
  // Dividing a slot is the team's own business; what the thing is made of at the top is not.
  const top = (d: SketchData) => d.slots.filter((s) => !s.in).map((s) => s.id);
  const [a, b] = [new Set(top(approved.data)), new Set(top(now.data))];
  const plus = [...b].filter((x) => !a.has(x)).map((x) => name(now.data, x));
  const minus = [...a].filter((x) => !b.has(x)).map((x) => name(approved.data, x));
  if (plus.length) out.push(`new: ${plus.join(', ')}`);
  if (minus.length) out.push(`gone: ${minus.join(', ')}`);
  return out;
}

interface Row {
  chat_id: string;
  version: number;
  status: SketchStatus;
  data: SketchData;
  summary: SketchSummary;
  why: string;
  unfit: Record<string, string>;
  created_at: Date;
}
interface PartRow {
  slot: string;
  n: number;
  status: SlotPart['status'];
  checks: PartCheck[];
  mass_g: number;
  sha: string;
  why: string;
  sketch_version: number;
  in_place?: boolean;
}
const ofPart = (r: PartRow): SlotPart => ({
  slot: r.slot,
  n: r.n,
  status: r.status,
  checks: r.checks,
  massG: r.mass_g,
  sha: r.sha,
  why: r.why,
  sketchVersion: r.sketch_version,
  inPlace: r.in_place ?? r.status === 'fitted',
});
const UNPROVEN =
  'The sketch as it stands now is not proven as a whole: run what it has to prove on this version (provebench with sketch: true, both methods from SKETCH), then prove_sketch.';

/** Slots somebody builds: those that others are inside of are not. */
export const builtSlots = (d: SketchData): SketchItem[] => {
  const divided = new Set(d.slots.map((s) => s.in).filter(Boolean));
  return d.slots.filter((s) => !divided.has(s.id));
};
const ofRow = (r: Row): SketchVersion => ({
  chatId: r.chat_id,
  version: r.version,
  status: r.status,
  data: r.data,
  summary: r.summary,
  why: r.why,
  createdAt: r.created_at.toISOString(),
});

export interface Written {
  sketch: SketchVersion;
  /** Why the person has to approve it (again); empty when an approval still stands. */
  big: string[];
  slots: string[];
  neighbours: string[];
  /** Real parts that no longer belong and have to be built again. */
  back: SentBack[];
}

export interface SentBack {
  slot: string;
  name: string;
  builder: string;
  why: string;
}

/** The finished thing as the bench packed it. */
export interface PackageSummary {
  sheets: number;
  steps: number;
  kinds: number;
  parts: number;
  mass_g: number;
  checks_passed: number;
  failed: { title: string; detail: string }[];
}
export interface BuildPackage extends PackageSummary {
  version: number;
  title: string;
  files: { name: string; path: string }[];
  /** The checked lab runs behind each real part, by its slot: what they made is part of the package. */
  runs: Record<string, string[]>;
}

interface BenchAnswer {
  fits: Record<string, { ok: boolean; mass_g: number; checks: PartCheck[] }>;
  summary?: SketchSummary;
  package?: PackageSummary;
}

export type Submitted =
  | { error: string }
  | {
      fitted: boolean;
      n: number;
      name: string;
      checks: PartCheck[];
      massG: number;
      /** Real parts now, of so many slots. */
      real: number;
      of: number;
      /** How often in a row this slot's part went back. */
      tries: number;
    };

/** One part as its builder hands it in. */
export interface HandedPart {
  slot: string;
  step: Buffer;
  claims: Record<string, string>;
  place?: Place | undefined;
}
/** A handed part on its way through the bench. */
interface Tried {
  slot: string;
  name: string;
  path: string;
  n: number;
  sha: string;
  proven: PartCheck[];
  earlier: PartRow[];
  place: Place | undefined;
}

interface Counts {
  real: number;
  touched_at: Date;
}
/** How many slots hold a real part, how many somebody works on, and when anything last moved. */
const COUNTS = `(SELECT count(*)::int FROM (SELECT DISTINCT ON (p.slot) p.status FROM sketch_parts p
      WHERE p.chat_id = s.chat_id AND p.status <> 'rejected' ORDER BY p.slot, p.n DESC) x
      WHERE x.status = 'fitted') AS real,
  GREATEST(s.created_at, s.decided_at, (SELECT max(p.changed_at) FROM sketch_parts p
      WHERE p.chat_id = s.chat_id)) AS touched_at`;

/** Why a real part has to prove itself again after a change of the sketch, other than its fit. */
function asksAnew(old: SketchData, now: SketchData, slot: string): string {
  const [a, b] = [old, now].map((d) => d.slots.find((s) => s.id === slot));
  if (!b || !builtSlots(now).some((s) => s.id === slot)) return 'its slot is gone or divided now.';
  if (!a) return '';
  if (!same(a.proofs ?? null, b.proofs ?? null)) return 'it has another checklist now.';
  if (!same(a.material ?? null, b.material ?? null)) return 'it is of another material now.';
  // The old part may well lie inside the new space, and still be the fin that was too small.
  if (!same(a.shape ?? null, b.shape ?? null)) return 'its slot has another shape now.';
  const loads = (d: SketchData) =>
    d.interfaces.filter((i) => pairOf(i).includes(slot)).map((i) => [i.id, i.carries ?? null]);
  if (!same(loads(old), loads(now))) return 'what its interfaces carry changed.';
  return '';
}

/** What happened to a sketch: drawn anew, a real part in it, or only where things stand. */
export type SketchNews = 'drawn' | 'real' | 'stands';

/** The sketch as it grows, for the 3D view: it loads the scene again when `rev` moves. */
export interface SketchLive {
  format: 'provebench.live/1';
  who: string;
  state: 'working';
  rev: number;
  events: { t: number; at: string; text: string; kind: 'say' | 'real' | 'back' }[];
  sketch: { version: number; real: number; of: number };
}

export class SketchBoard {
  /** Hears of every change once its files are written. */
  onChange: ((chatId: string, news: SketchNews, by?: string) => void) | undefined;
  private readonly busy = new Map<string, Promise<unknown>>();
  constructor(
    private readonly deps: { pool: pg.Pool; runner: Pick<DockerRunner, 'run'> | null; dir: string },
  ) {}

  /** The newest version of a room's sketch. */
  async latest(chatId: string): Promise<SketchVersion | null> {
    const { rows } = await this.deps.pool.query<Row>(
      'SELECT * FROM sketches WHERE chat_id = $1 ORDER BY version DESC LIMIT 1',
      [chatId],
    );
    if (!rows[0]) return null;
    const s = ofRow(rows[0]);
    return s.data.proofs?.length ? { ...s, proven: await this.holds(chatId, s.data) } : s;
  }

  /** The masses of the parts that are real by now, for one piece each. */
  private async masses(chatId: string): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const p of (await this.parts(chatId)).values()) {
      const f = p.inPlace ? await this.fitted(chatId, p.slot) : null;
      if (f && f.massG > 0) out[p.slot] = f.massG;
    }
    return out;
  }

  /** The newest sketch as numbers for the bench, with the masses of what is real already. */
  async numbers(chatId: string) {
    const s = await this.latest(chatId);
    if (!s) return null;
    const now = numbersOf(s.data, await this.masses(chatId));
    return {
      version: s.version,
      form: `sketch:${numbersOf(s.data).mark}`,
      key: `weighed:${now.mark}`,
      data: now.data,
    };
  }

  /**
   * Whether the whole is proven as it stands: the newest answer to its checklist passed, for these
   * very shapes, places and highest masses. `weighed`: with the real masses of its parts, too.
   */
  private async holds(chatId: string, d: SketchData, weighed = false): Promise<boolean> {
    if (!d.proofs?.length) return true;
    const { rows } = await this.deps.pool.query<{ ok: boolean; checks: PartCheck[] }>(
      `SELECT ok, checks FROM sketch_proofs WHERE chat_id = $1 AND ${weighed ? 'key' : 'form'} = $2
        ORDER BY id DESC LIMIT 1`,
      [
        chatId,
        weighed
          ? `weighed:${numbersOf(d, await this.masses(chatId)).mark}`
          : `sketch:${numbersOf(d).mark}`,
      ],
    );
    const said = rows[0];
    return !!said?.ok && same(said.checks.map((c) => c.id).sort(), d.proofs.map(proofMark).sort());
  }

  /** The checklist of the whole against the runs somebody names for it. */
  async prove(
    chatId: string,
    botId: string,
    claims: Record<string, string>,
    evidence: PartEvidence[],
  ): Promise<{ error: string } | { version: number; checks: PartCheck[] }> {
    return this.inTurn(chatId, async () => {
      const s = await this.latest(chatId);
      const now = await this.numbers(chatId);
      if (!s || !now) return { error: 'There is no sketch in this room.' };
      if (!s.data.proofs?.length)
        return {
          error: 'The sketch says nothing the whole has to prove (proofs in write_sketch).',
        };
      const checks = judgeProofs(s.data.proofs, claims, evidence, now.key, 'sketch');
      const { proofs } = s.data;
      await this.deps.pool.query(
        `INSERT INTO sketch_proofs (chat_id, version, form, key, ok, checks, bot_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          chatId,
          s.version,
          now.form,
          now.key,
          checks.every((c) => c.ok),
          JSON.stringify(checks.map((c, k) => ({ ...c, id: proofMark(proofs[k] as Proof) }))),
          botId,
        ],
      );
      return { version: s.version, checks };
    });
  }

  /** The newest version the person approved. */
  async approved(chatId: string): Promise<SketchVersion | null> {
    const { rows } = await this.deps.pool.query<Row>(
      `SELECT * FROM sketches WHERE chat_id = $1 AND by_person ORDER BY version DESC LIMIT 1`,
      [chatId],
    );
    return rows[0] ? ofRow(rows[0]) : null;
  }

  /** The state of a room's sketch as the app shows it. */
  async state(chatId: string): Promise<SketchState | null> {
    const s = await this.latest(chatId);
    if (!s) return null;
    const { rows } = await this.deps.pool.query<Counts>(
      `SELECT ${COUNTS} FROM sketches s WHERE s.chat_id = $1 AND s.version = $2`,
      [chatId, s.version],
    );
    return stateOf(s, rows[0]);
  }

  /** The newest part of every slot that somebody handed one in for. */
  async parts(chatId: string): Promise<Map<string, SlotPart>> {
    const { rows } = await this.deps.pool.query<PartRow>(
      `SELECT DISTINCT ON (slot) p.*,
              COALESCE((SELECT x.status = 'fitted' FROM sketch_parts x
                         WHERE x.chat_id = p.chat_id AND x.slot = p.slot AND x.status <> 'rejected'
                         ORDER BY x.n DESC LIMIT 1), false) AS in_place
         FROM sketch_parts p WHERE chat_id = $1 ORDER BY slot, changed_at DESC, n DESC`,
      [chatId],
    );
    return new Map(rows.map((r) => [r.slot, ofPart(r)]));
  }

  private partFile(chatId: string, slot: string, n: number): string {
    return join(this.deps.dir, chatId, 'parts', slot, `${n}.step`);
  }

  /** The bench's answer to one job: parts tried in their slots, the sketch drawn with those that fit. */
  private async bench(
    chatId: string,
    version: number,
    data: SketchData,
    job: {
      real: Record<string, string>;
      fit: string[];
      draw: 'always' | 'fitting' | 'never' | 'package';
      place?: Record<string, Place>;
      /** Tried in their slots, but not put in: their proofs are not there. */
      hold?: string[];
      /** What is in a slot now, for the drawing if the new part does not go in. */
      old?: Record<string, string>;
    },
    keep: (from: string, name: string) => Promise<void>,
  ): Promise<BenchAnswer | { error: string }> {
    if (!this.deps.runner) return { error: 'There is no bench here to draw a sketch on.' };
    const at = join(this.deps.dir, chatId, `job-${version}-${Date.now()}`);
    await mkdir(at, { recursive: true });
    const slots = Object.keys(job.real);
    const named = Object.fromEntries(slots.map((s) => [s, `part-${s}.step`]));
    const old = Object.entries(job.old ?? {}).map(([s, path]) => ({
      s,
      name: `old-${s}.step`,
      path,
    }));
    await writeFile(join(at, 'sketch.json'), JSON.stringify(data), 'utf8');
    await writeFile(
      join(at, 'job.json'),
      JSON.stringify({
        ...job,
        real: named,
        ...(old.length ? { old: Object.fromEntries(old.map((o) => [o.s, o.name])) } : {}),
      }),
      'utf8',
    );
    try {
      const runner = this.deps.runner;
      const limits =
        job.draw === 'package'
          ? PACKAGE_LIMITS
          : { ...LIMITS, timeoutMs: LIMITS.timeoutMs + MORE_MS * Math.max(0, job.fit.length - 1) };
      const run = () =>
        runner.run({
          code: CODE,
          inputs: [
            ...['sketch.json', 'job.json'].map((name) => ({ name, hostPath: join(at, name) })),
            ...slots.map((s) => ({ name: named[s] ?? '', hostPath: job.real[s] ?? '' })),
            ...old.map((o) => ({ name: o.name, hostPath: o.path })),
          ],
          image: PROVEBENCH_IMAGE,
          limits,
        });
      const nap = napWatch();
      let result = await run().finally(nap.stop);
      if (result.status === 'timed_out' && nap.slept()) {
        await result.cleanup();
        result = await run();
      }
      try {
        const said = lastJson(result.stdout);
        if (result.status !== 'succeeded' || !said || said.error)
          return {
            error: String(
              said?.error ??
                `The bench ${result.status} while drawing it: ${result.stderr.trim().split('\n').at(-1)?.slice(0, 300) ?? ''}`,
            ),
          };
        for (const o of result.outputs)
          if (
            slots.some((s) => o.name === placedName(s)) ||
            (job.draw === 'package' ? PACKAGE_FILES : SKETCH_FILES).includes(o.name)
          )
            await keep(o.path, o.name);
        return said as unknown as BenchAnswer;
      } finally {
        await result.cleanup();
      }
    } finally {
      await rm(at, { recursive: true, force: true });
    }
  }

  /** The newest sketch of every chat of this person. */
  async list(ownerId: string | null): Promise<LabSketch[]> {
    const { rows } = await this.deps.pool.query<Row & Counts & { chat_title: string }>(
      `SELECT DISTINCT ON (s.chat_id) s.*, c.title AS chat_title, ${COUNTS}
         FROM sketches s JOIN chats c ON c.id = s.chat_id
        WHERE c.owner_id IS NOT DISTINCT FROM $1
        ORDER BY s.chat_id, s.version DESC`,
      [ownerId],
    );
    return rows
      .map((r) => ({ ...stateOf(ofRow(r), r), chatId: r.chat_id, chatTitle: r.chat_title }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** Draws and checks the sketch with this change and keeps it as the next version. */
  async write(
    chatId: string,
    botId: string,
    change: SketchChange,
    why: string,
  ): Promise<Written | { error: string }> {
    return this.inTurn(chatId, () => this.draw(chatId, botId, change, why));
  }

  /** One after the other: two changes at once would both build on the same version. */
  private async inTurn<T>(chatId: string, work: () => Promise<T>): Promise<T> {
    const turn = (this.busy.get(chatId) ?? Promise.resolve()).catch(() => undefined).then(work);
    this.busy.set(chatId, turn);
    try {
      return await turn;
    } finally {
      if (this.busy.get(chatId) === turn) this.busy.delete(chatId);
    }
  }

  private async draw(
    chatId: string,
    botId: string,
    change: SketchChange,
    why: string,
  ): Promise<Written | { error: string }> {
    const old = await this.latest(chatId);
    const before = old?.data ?? EMPTY;
    const data = changed(before, change);
    if (!data.title) return { error: 'The first sketch needs a title: what the thing is.' };
    if (!data.slots.length) return { error: 'A sketch needs at least one slot.' };
    const text = JSON.stringify(data);
    if (text.length > MAX_JSON) return { error: 'The sketch is too long to draw.' };
    if (old && same(old.data, data)) return { error: 'That changes nothing on the sketch.' };

    const version = (old?.version ?? 0) + 1;
    const dir = join(this.deps.dir, chatId, String(version));
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    let kept = false;
    try {
      // The real parts are tried again in the changed sketch; those whose task changed come out.
      const unfit: Record<string, string> = {};
      const real: Record<string, string> = {};
      for (const p of (await this.parts(chatId)).values()) {
        const from = await this.fitted(chatId, p.slot);
        if (!from) continue;
        // Against the version it was built to: two changes before one approval both count.
        const then = await this.deps.pool.query<{ data: SketchData }>(
          'SELECT data FROM sketches WHERE chat_id = $1 AND version = $2',
          [chatId, from.sketchVersion],
        );
        const reason = asksAnew(then.rows[0]?.data ?? before, data, p.slot);
        if (reason) unfit[p.slot] = reason;
        else real[p.slot] = this.partFile(chatId, p.slot, from.n);
      }
      const said = await this.bench(
        chatId,
        version,
        data,
        { real, fit: Object.keys(real), draw: 'always' },
        (path, name) => copyFile(path, join(dir, name)),
      );
      if ('error' in said) return said;
      if (!said.summary) return { error: 'The bench drew nothing.' };
      for (const [slot, f] of Object.entries(said.fits))
        if (!f.ok) unfit[slot] = reportText(f.checks);
      const summary = said.summary;
      const approved = await this.approved(chatId);
      const now = { data, summary };
      const big = approved ? bigChange(approved, now) : ['nobody has approved it yet'];
      const open = builtSlots(data).filter((s) => !hasList(s));
      if (approved && open.length)
        big.push(`no checklist yet for ${open.map((s) => String(s.name ?? s.id)).join(', ')}`);
      const status: SketchStatus = !big.length && !summary.checks_failed ? 'approved' : 'draft';
      const { rows } = await this.deps.pool.query<Row>(
        `INSERT INTO sketches (chat_id, version, status, data, summary, why, bot_id, unfit)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [
          chatId,
          version,
          status,
          text,
          JSON.stringify(summary),
          why.slice(0, 500),
          botId,
          JSON.stringify(unfit),
        ],
      );
      kept = true;
      await this.prune(chatId, version, approved?.version);
      const [row] = rows;
      if (!row) throw new Error('The sketch was not kept.');
      const back = status === 'approved' ? await this.settle(chatId) : [];
      await this.paint(chatId, 'drawn');
      const proven = data.proofs?.length ? { proven: await this.holds(chatId, data) } : {};
      return { sketch: { ...ofRow(row), ...proven }, big, back, ...affected(before, data) };
    } finally {
      if (!kept) await rm(dir, { recursive: true, force: true });
    }
  }

  /** The version of a slot's part that is in the sketch, if one is. */
  private async fitted(chatId: string, slot: string): Promise<SlotPart | null> {
    const { rows } = await this.deps.pool.query<PartRow>(
      `SELECT * FROM sketch_parts WHERE chat_id = $1 AND slot = $2 AND status <> 'rejected'
        ORDER BY n DESC LIMIT 1`,
      [chatId, slot],
    );
    return rows[0]?.status === 'fitted' ? ofPart(rows[0]) : null;
  }

  /** One finished part for its slot: see submitAll. */
  async submit(
    chatId: string,
    bot: { id: string; name: string; isMain: boolean },
    slot: string,
    step: Buffer,
    claims: Record<string, string>,
    evidence: PartEvidence[],
    place?: Place,
  ): Promise<Submitted> {
    const [got] = await this.submitAll(chatId, bot, [{ slot, step, claims, place }], evidence);
    return got ?? { error: 'Nothing was handed in.' };
  }

  /**
   * Finished parts for their slots, answered in the order they came. Reality judges each checklist
   * against its own checked runs, tries the parts in their slots, all in one run of the bench, and
   * only a part of which all passes replaces its slot: one that fails keeps no other out.
   */
  async submitAll(
    chatId: string,
    bot: { id: string; name: string; isMain: boolean },
    parts: HandedPart[],
    evidence: PartEvidence[],
  ): Promise<Submitted[]> {
    return this.inTurn(chatId, async () => {
      const s = await this.latest(chatId);
      const shut = !s
        ? 'There is no sketch in this room.'
        : s.status !== 'approved'
          ? `Version ${s.version} of the sketch is not approved: ${STATUS[s.status]}.`
          : s.proven === false
            ? `${UNPROVEN} No part goes in before that.`
            : '';
      if (!s || shut) return parts.map(() => ({ error: shut }));
      const out: (Submitted | undefined)[] = [];
      const ready: Tried[] = [];
      for (const p of parts) {
        const got = ready.some((x) => x.slot === p.slot)
          ? { error: `"${p.slot}" is named twice.` }
          : await this.received(chatId, bot, s, p, evidence);
        out.push('error' in got ? got : undefined);
        if (!('error' in got)) ready.push(got);
      }
      const said = ready.length ? await this.tryIn(chatId, bot, s, ready, evidence) : [];
      return out.map((x) => x ?? said.shift() ?? { error: 'The bench said nothing about it.' });
    });
  }

  /** What is wrong with handing this in at all, or the part, stored and its checklist judged. */
  private async received(
    chatId: string,
    bot: { name: string; isMain: boolean },
    s: SketchVersion,
    p: HandedPart,
    evidence: PartEvidence[],
  ): Promise<Tried | { error: string }> {
    const slot = builtSlots(s.data).find((x) => x.id === p.slot);
    if (!slot) return { error: `"${p.slot}" is not a slot somebody builds.` };
    const owner = typeof slot.builder === 'string' ? slot.builder : '';
    if (owner !== bot.name && !bot.isMain)
      return {
        error: owner
          ? `This slot is ${owner}'s.`
          : 'Nobody is named as its builder yet: ask the lead to write your name on it.',
      };
    const proofs = proofsOf(slot);
    if (typeof proofs === 'string' || !hasList(slot))
      return { error: 'This slot has no usable checklist yet: ask the lead for one.' };
    const sha = createHash('sha256').update(p.step).digest('hex');
    const { rows: earlier } = await this.deps.pool.query<PartRow>(
      'SELECT * FROM sketch_parts WHERE chat_id = $1 AND slot = $2 ORDER BY n DESC',
      [chatId, p.slot],
    );
    if ((await this.fitted(chatId, p.slot))?.sha === sha)
      return { error: 'This very part is in the sketch already.' };
    const n = (earlier[0]?.n ?? 0) + 1;
    const path = this.partFile(chatId, p.slot, n);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, p.step);
    return {
      slot: p.slot,
      name: String(slot.name ?? p.slot),
      path,
      n,
      sha,
      proven: judgeProofs(proofs, p.claims, evidence, shapeKey(p.step)),
      earlier,
      place: p.place,
    };
  }

  /** One run of the bench over these parts, and what became of each of them. */
  private async tryIn(
    chatId: string,
    bot: { id: string },
    s: SketchVersion,
    group: Tried[],
    evidence: PartEvidence[],
  ): Promise<Submitted[]> {
    const real: Record<string, string> = {};
    const old: Record<string, string> = {};
    for (const p of (await this.parts(chatId)).values()) {
      const f = await this.fitted(chatId, p.slot);
      if (f)
        (group.some((x) => x.slot === p.slot) ? old : real)[p.slot] = this.partFile(
          chatId,
          p.slot,
          f.n,
        );
    }
    for (const x of group) real[x.slot] = x.path;
    const shown = group.filter((x) => x.proven.every((c) => c.ok));
    const place = Object.fromEntries(group.flatMap((x) => (x.place ? [[x.slot, x.place]] : [])));
    const dir = join(this.deps.dir, chatId, String(s.version));
    const drawn = new Map<string, string>();
    const said = await this.bench(
      chatId,
      s.version,
      s.data,
      // Unproven, a part is still tried, so that the builder hears everything at once.
      {
        real,
        fit: group.map((x) => x.slot),
        draw: shown.length ? 'fitting' : 'never',
        hold: group.filter((x) => !shown.includes(x)).map((x) => x.slot),
        ...(Object.keys(old).length ? { old } : {}),
        ...(Object.keys(place).length ? { place } : {}),
      },
      async (from, name) => {
        const moved = group.find((x) => name === placedName(x.slot));
        if (moved) {
          await copyFile(from, moved.path);
          // From here on it lies where it belongs, also if it is tried again.
          moved.place = undefined;
          return;
        }
        await copyFile(from, join(dir, `new-${name}`));
        drawn.set(name, join(dir, `new-${name}`));
      },
    );
    const undraw = async () => {
      for (const p of drawn.values()) await rm(p, { force: true });
    };
    if ('error' in said) {
      await undraw();
      if (group.length > 1) return this.oneByOne(chatId, bot, s, group, evidence);
      for (const x of group) await rm(x.path, { force: true });
      return group.map(() => said);
    }
    const judged = group.map((x) => ({
      x,
      checks: [
        ...judgeMass(x.proven, evidence, said.fits[x.slot]?.mass_g ?? 0),
        ...(said.fits[x.slot]?.checks ?? []),
      ],
    }));
    const inside = judged.filter((j) => shown.includes(j.x) && said.fits[j.x.slot]?.ok);
    // The whole, with the parts in it, is checked once more: real parts against each other.
    const whole = (said.summary?.failed ?? []).map((x, k) => ({
      id: `whole_${k}`,
      ok: false,
      ...x,
    }));
    const good = inside.filter((j) => j.checks.every((c) => c.ok));
    if (inside.length > 1 && (whole.length || good.length < inside.length)) {
      // Which of them it is, is seen when they go in one after the other.
      await undraw();
      const again = await this.oneByOne(
        chatId,
        bot,
        s,
        inside.map((j) => j.x),
        evidence,
      );
      const byName = new Map(inside.map((j, k) => [j.x, again[k]]));
      const out: Submitted[] = [];
      for (const j of judged)
        out.push(
          byName.get(j.x) ??
            (await this.note(
              chatId,
              bot,
              s,
              j.x,
              j.checks,
              said.fits[j.x.slot]?.mass_g ?? 0,
              false,
            )),
        );
      await this.paint(chatId, again.some((a) => 'fitted' in a && a.fitted) ? 'real' : 'stands');
      return this.counted(chatId, s, out);
    }
    const went = new Set(said.summary && !whole.length ? good.map((j) => j.x) : []);
    for (const [name, from] of drawn)
      if (went.size) await rename(from, join(dir, name));
      else await rm(from, { force: true });
    const out: Submitted[] = [];
    for (const j of judged)
      out.push(
        await this.note(
          chatId,
          bot,
          s,
          j.x,
          inside.includes(j) ? [...j.checks, ...whole] : j.checks,
          said.fits[j.x.slot]?.mass_g ?? 0,
          went.has(j.x),
        ),
      );
    await this.paint(chatId, went.size ? 'real' : 'stands', bot.id);
    return this.counted(chatId, s, out);
  }

  private async oneByOne(
    chatId: string,
    bot: { id: string },
    s: SketchVersion,
    group: Tried[],
    evidence: PartEvidence[],
  ): Promise<Submitted[]> {
    const out: Submitted[] = [];
    for (const x of group) out.push(...(await this.tryIn(chatId, bot, s, [x], evidence)));
    return out;
  }

  /** Writes down what became of a part. */
  private async note(
    chatId: string,
    bot: { id: string },
    s: SketchVersion,
    x: Tried,
    checks: PartCheck[],
    massG: number,
    fitted: boolean,
  ): Promise<Submitted> {
    await this.deps.pool.query(
      `INSERT INTO sketch_parts (chat_id, slot, n, bot_id, sketch_version, status, checks, mass_g, sha)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        chatId,
        x.slot,
        x.n,
        bot.id,
        s.version,
        fitted ? 'fitted' : 'rejected',
        JSON.stringify(checks),
        massG,
        x.sha,
      ],
    );
    const back = x.earlier.findIndex((p) => p.status !== 'rejected');
    return {
      fitted,
      n: x.n,
      name: x.name,
      checks,
      massG,
      real: 0,
      of: 0,
      tries: fitted ? 0 : 1 + (back < 0 ? x.earlier.length : back),
    };
  }

  private async counted(chatId: string, s: SketchVersion, out: Submitted[]): Promise<Submitted[]> {
    const parts = await this.parts(chatId);
    const slots = builtSlots(s.data);
    const real = slots.filter((x) => parts.get(x.id)?.inPlace).length;
    return out.map((x) => ('error' in x ? x : { ...x, real, of: slots.length }));
  }

  /**
   * The finished thing as a package to build it from: the plan with every assembly step and a
   * drawing of every part, the parts list, the whole as STEP and each part as STEP and STL. Only
   * once every slot holds its real part; the parts themselves were proven when they went in.
   */
  async package(chatId: string): Promise<BuildPackage | { error: string }> {
    return this.inTurn(chatId, async () => {
      const s = await this.latest(chatId);
      if (!s) return { error: 'There is no sketch in this room.' };
      if (s.status !== 'approved')
        return {
          error: `Version ${s.version} of the sketch is not approved: ${STATUS[s.status]}.`,
        };
      const real: Record<string, string> = {};
      const runs: Record<string, string[]> = {};
      const open: string[] = [];
      for (const slot of builtSlots(s.data)) {
        const p = await this.fitted(chatId, slot.id);
        if (p) {
          real[slot.id] = this.partFile(chatId, slot.id, p.n);
          runs[slot.id] = [...new Set(p.checks.flatMap((c) => (c.task ? [c.task] : [])))];
        } else open.push(nameOf(s.data, slot.id));
      }
      if (open.length) return { error: `Not all of it is real yet: ${open.join(', ')}.` };
      if (!(await this.holds(chatId, s.data, true)))
        return {
          error:
            'Every part is real and weighed now, so what the whole has to prove is reckoned once more with their true masses: provebench with sketch: true, then prove_sketch.',
        };
      const dir = join(this.deps.dir, chatId, 'package');
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      const said = await this.bench(
        chatId,
        s.version,
        s.data,
        { real, fit: [], draw: 'package' },
        (from, name) => copyFile(from, join(dir, name)),
      );
      if ('error' in said) return said;
      if (!said.package) return { error: 'The bench packed nothing.' };
      const there = new Set(await readdir(dir));
      return {
        ...said.package,
        version: s.version,
        title: s.data.title,
        runs,
        files: PACKAGE_FILES.filter((n) => there.has(n)).map((name) => ({
          name,
          path: join(dir, name),
        })),
      };
    });
  }

  /** Takes out the real parts the newest approved version has no use for, and says which. */
  async settle(chatId: string): Promise<SentBack[]> {
    const { rows } = await this.deps.pool.query<Row>(
      'SELECT * FROM sketches WHERE chat_id = $1 ORDER BY version DESC LIMIT 1',
      [chatId],
    );
    const [r] = rows;
    if (r?.status !== 'approved') return [];
    const out: SentBack[] = [];
    for (const [slot, why] of Object.entries(r.unfit)) {
      const { rowCount } = await this.deps.pool.query(
        `UPDATE sketch_parts SET status = 'outdated', why = $3, changed_at = now()
          WHERE chat_id = $1 AND slot = $2 AND status = 'fitted'
            AND n = (SELECT max(n) FROM sketch_parts
                      WHERE chat_id = $1 AND slot = $2 AND status <> 'rejected')`,
        [chatId, slot, why],
      );
      const s = r.data.slots.find((x) => x.id === slot);
      if (rowCount)
        out.push({ slot, name: nameOf(r.data, slot), builder: String(s?.builder ?? ''), why });
    }
    if (out.length) await this.paint(chatId);
    return out;
  }

  /** Writes onto the drawn sketch where every slot stands: nothing is drawn again for it. */
  private async paint(chatId: string, news: SketchNews = 'stands', by?: string): Promise<void> {
    const s = await this.latest(chatId);
    if (!s) return;
    const path = join(this.deps.dir, chatId, String(s.version), 'scene.json');
    const scene = await readFile(path, 'utf8')
      .then((t) => JSON.parse(t) as { sketch?: { slots?: Json[] } })
      .catch(() => null);
    if (!scene?.sketch?.slots) return;
    const parts = await this.parts(chatId);
    for (const x of scene.sketch.slots) {
      if (x.divided) continue;
      const p = parts.get(String(x.id));
      if (x.state !== 'real') x.state = s.status === 'approved' && x.builder ? 'working' : 'sketch';
      x.progress = p
        ? {
            passed: p.checks.filter((c) => c.ok).length,
            total: p.checks.length,
            version: p.n,
            status: p.status,
            why: p.why,
            checks: p.checks.map(({ id, title, ok, detail }) => ({ id, title, ok, detail })),
          }
        : undefined;
    }
    await writeFile(`${path}.new`, JSON.stringify(scene), 'utf8');
    await rename(`${path}.new`, path);
    this.onChange?.(chatId, news, by);
  }

  /** Where the newest version lies, whose it is, and how it came to be. */
  async bundle(
    chatId: string,
  ): Promise<{ dir: string; botId: string; title: string; live: SketchLive } | null> {
    const { rows } = await this.deps.pool.query<{ bot_id: string | null; title: string }>(
      `SELECT bot_id, (SELECT f.data->>'title' FROM sketches f WHERE f.chat_id = $1 ORDER BY f.version LIMIT 1) AS title
         FROM sketches WHERE chat_id = $1 ORDER BY version DESC LIMIT 1`,
      [chatId],
    );
    const live = await this.live(chatId);
    const [r] = rows;
    if (!r?.bot_id || !live) return null;
    const dir = join(this.deps.dir, chatId, String(live.sketch.version));
    return { dir, botId: r.bot_id, title: r.title, live };
  }

  /** The rooms with an approved sketch in which this bot still has a part to build. */
  async buildsIn(botId: string): Promise<string[]> {
    const { rows } = await this.deps.pool.query<{ chat_id: string }>(
      `SELECT chat_id FROM (SELECT DISTINCT ON (s.chat_id) s.* FROM sketches s
         ORDER BY s.chat_id, s.version DESC) x
        WHERE status = 'approved' AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(x.data->'slots') p JOIN bots b ON b.name = p->>'builder'
           WHERE b.id::text = $1
             AND NOT COALESCE((SELECT k.status = 'fitted' FROM sketch_parts k
                                WHERE k.chat_id = x.chat_id AND k.slot = p->>'id' AND k.status <> 'rejected'
                                ORDER BY k.n DESC LIMIT 1), false))
        ORDER BY created_at`,
      [botId],
    );
    return rows.map((r) => r.chat_id);
  }

  /** The rooms whose sketch this bot drew and that are not all real yet. */
  async openOf(botId: string): Promise<string[]> {
    const { rows } = await this.deps.pool.query<Row & Counts>(
      `SELECT * FROM (SELECT DISTINCT ON (s.chat_id) s.*, ${COUNTS} FROM sketches s
         ORDER BY s.chat_id, s.version DESC) x WHERE bot_id = $1 ORDER BY touched_at`,
      [botId],
    );
    return rows.filter((r) => r.real < builtSlots(r.data).length).map((r) => r.chat_id);
  }

  /** What the 3D view reads again and again: a new `rev` for every change, and the last things that happened. */
  async live(chatId: string): Promise<SketchLive | null> {
    const s = await this.state(chatId);
    if (!s) return null;
    const { rows: events } = await this.deps.pool.query<{ at: Date; kind: string; text: string }>(
      `SELECT * FROM (
         SELECT created_at AS at, 'say' AS kind,
                CASE WHEN version = 1 THEN 'The sketch is drawn'
                     ELSE 'Version ' || version || ': ' || left(why, 120) END AS text
           FROM sketches WHERE chat_id = $1
         UNION ALL
         SELECT decided_at, 'say', 'Version ' || version || ' is approved'
           FROM sketches WHERE chat_id = $1 AND by_person AND decided_at IS NOT NULL
         UNION ALL
         SELECT p.changed_at,
                CASE p.status WHEN 'fitted' THEN 'real' ELSE 'back' END,
                COALESCE((SELECT x->>'name' FROM sketches k, jsonb_array_elements(k.data->'slots') x
                           WHERE k.chat_id = p.chat_id AND k.version = p.sketch_version AND x->>'id' = p.slot LIMIT 1), p.slot)
                || CASE p.status
                     WHEN 'fitted' THEN ' is in' || COALESCE(', built by ' || b.name, '')
                     WHEN 'outdated' THEN ' came out again'
                     ELSE ' went back' || COALESCE(' to ' || b.name, '') END
                || CASE WHEN p.status = 'outdated' THEN '' ELSE ': '
                     || (SELECT count(*) FROM jsonb_array_elements(p.checks) c WHERE (c->>'ok')::boolean)
                     || ' of ' || jsonb_array_length(p.checks) || ' checks' END
           FROM sketch_parts p LEFT JOIN bots b ON b.id::text = p.bot_id WHERE p.chat_id = $1
       ) e ORDER BY at DESC LIMIT 8`,
      [chatId],
    );
    const scene = await stat(join(this.deps.dir, chatId, String(s.version), 'scene.json')).catch(
      () => null,
    );
    return {
      format: 'provebench.live/1',
      who: '',
      state: 'working',
      rev: Math.round(scene?.mtimeMs ?? 0),
      events: events.reverse().map((e) => ({
        t: 0,
        at: e.at.toISOString(),
        text: e.text,
        kind: e.kind as 'say' | 'real' | 'back',
      })),
      sketch: { version: s.version, real: s.real, of: s.toBuild },
    };
  }

  private async prune(chatId: string, newest: number, approved?: number): Promise<void> {
    const at = join(this.deps.dir, chatId);
    for (const name of await readdir(at).catch(() => []))
      if (/^\d+$/.test(name) && Number(name) <= newest - KEEP && Number(name) !== approved)
        await rm(join(at, name), { recursive: true, force: true });
  }

  /** Puts the newest version before the person. */
  async propose(chatId: string, version: number): Promise<void> {
    await this.deps.pool.query(
      `UPDATE sketches SET status = 'waiting' WHERE chat_id = $1 AND version = $2`,
      [chatId, version],
    );
  }

  /**
   * The person's word on a version; false when it is not the one that waits for it. `away`: the
   * lead's own yes in a mission, when nobody is there to ask.
   */
  async decide(chatId: string, version: number, ok: boolean, away = false): Promise<boolean> {
    const { rowCount } = await this.deps.pool.query(
      `UPDATE sketches SET status = $3, by_person = $4, decided_at = now()
        WHERE chat_id = $1 AND version = $2 AND status = ANY($5)
          AND version = (SELECT max(version) FROM sketches WHERE chat_id = $1)`,
      [chatId, version, ok ? 'approved' : 'changes', ok, away ? ['draft', 'waiting'] : ['waiting']],
    );
    if (rowCount) await this.paint(chatId);
    return (rowCount ?? 0) > 0;
  }

  /** A file of a drawn version, or null when the bench wrote none by that name. */
  async file(chatId: string, version: number, name: string) {
    if (!SKETCH_FILES.includes(name)) return null;
    const { rowCount } = await this.deps.pool.query(
      'SELECT 1 FROM sketches WHERE chat_id = $1 AND version = $2',
      [chatId, version],
    );
    const dir = join(this.deps.dir, chatId, String(version));
    if (!rowCount || !(await readdir(dir).catch((): string[] => [])).includes(name)) return null;
    const at = await stat(join(dir, name));
    // A part that goes in redraws the same version: the tag says whether the file moved.
    return {
      tag: `"${Math.round(at.mtimeMs)}-${at.size}"`,
      open: () => createReadStream(join(dir, name)),
    };
  }
}

const stateOf = (s: SketchVersion, c?: Counts): SketchState => ({
  version: s.version,
  status: s.status,
  title: s.data.title,
  slots: s.summary.slots,
  interfaces: s.summary.interfaces,
  massG: s.summary.mass_g,
  sizeMm: s.summary.size_mm,
  passed: s.summary.checks_passed,
  failed: s.summary.checks_failed,
  why: s.why,
  real: c?.real ?? 0,
  toBuild: builtSlots(s.data).length,
  updatedAt: c?.touched_at.toISOString() ?? s.createdAt,
});

function lastJson(stdout: string): Json | null {
  try {
    return JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as Json;
  } catch {
    return null;
  }
}

// ── the bots' side ───────────────────────────────────────────────────────────

const item = (what: string, properties: Json, required: string[]) => ({
  type: 'array',
  description: what,
  items: { type: 'object', properties, required, additionalProperties: false },
});
const VEC = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };
const RING = {
  type: ['object', 'null'],
  description: 'n copies turned about the assembly’s Z axis: {n, start? (degrees), center? [x, y]}',
};

const PROOFS = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      what: { type: 'string', description: 'In the person’s words' },
      field: { type: 'string', description: 'The value the run reports, e.g. burst_margin' },
      min: { type: 'number' },
      max: { type: 'number' },
      target: { type: 'number' },
      tolerance: { type: 'number' },
      tolerancePercent: { type: 'number' },
      equals: { type: 'string' },
    },
    required: ['id', 'what', 'field'],
    additionalProperties: false,
  },
};

const WRITE: ToolSpec = {
  name: 'write_sketch',
  description:
    'Draws the sketch of what the team is going to build, or changes it: named slots, each with its place, the most space and mass its part may take, and the interfaces that join it to its neighbours. Units are mm and g, Z points up. Size it from a rough calculation first, and draw it in detail: every part somebody will build, buy or check has a slot of its own (a small rocket has 25 to 60), the ones inside others too. Slots may touch but never share space; hollow things (a skin, a tank, a case) are drawn hollow so that others fit inside. A slot with "in" is inside another: that one is then divided, its own shape is the space all of them stay in, and only the ones inside are built, so interfaces name them. An interface is one thing that belongs to two slots together; its points must lie on both. The bench draws every version at once and checks it: overlaps, both sides of every interface, that everything is held and hangs together, that nothing can turn on a single screw, masses and limits. Send only what is new or changed: items are matched by id and merged field by field, null takes a field away.',
  input_schema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'What the thing is, in a few words' },
      description: { type: 'string' },
      limits: {
        type: 'object',
        description: 'What the whole may not exceed',
        properties: { mass_g: { type: 'number' }, size_mm: VEC },
        additionalProperties: false,
      },
      proofs: {
        ...PROOFS,
        description:
          'What the whole has to prove before anybody builds a part, because no single part can: that it flies straight, does not tip, floats, stays cool, has enough thrust, flies long enough. Each with the goal a professional would set, margin included. It is reckoned on the sketch itself (provebench with sketch: true, two methods) and handed in with prove_sketch, again after every change',
      },
      no_proofs: {
        type: 'string',
        description:
          'Instead of proofs, only when nothing depends on the whole (a shelf bracket, a case): why each part’s own checklist is enough',
      },
      slots: item(
        'Slots to add or change',
        {
          id: { type: 'string', description: 'lower case, digits, _ and -' },
          name: { type: 'string' },
          in: { type: ['string', 'null'], description: 'The slot it is inside of' },
          job: { type: 'string', description: 'What the part has to do, in a few words' },
          shape: {
            type: 'object',
            description:
              'The space, drawn from z = 0 upwards about its own Z axis, by type: cylinder {d, h, bore?}; cone {d1 bottom, d2 top, h, wall?}; nose {d, h, wall?, tip? ogive|round}; tank {d, h, wall, dome?} closed with domed ends; bell {d_in, d_throat, d_exit, h, wall} a nozzle, exit at z = 0; box {size [x,y,z], wall?} with a wall open at the top; plate {outline [[x,y],…] or d, h, holes? [[x,y,d],…]}; pipe {path [[x,y,z],…], d, bore?}; profile {points [[r,z],…]} any turned shape. Any of them takes add and cut, lists of further shapes, each with its own at (and axis, turn) in the same frame: a case is a box with a wall, add a cylinder per screw post, cut a box where the plug goes in. A board is a plate, add a box over it for its parts',
            properties: { type: { type: 'string' } },
            required: ['type'],
          },
          at: { ...VEC, description: 'Where its z = 0 point goes' },
          axis: { ...VEC, description: 'Where its Z axis points; up when left out' },
          turn: { type: 'number', description: 'Degrees about its own axis' },
          ring: RING,
          row: { type: ['object', 'null'], description: 'n copies in a line: {n, step [x,y,z]}' },
          max_mass_g: { type: 'number', description: 'The most one piece may weigh' },
          material: {
            type: 'string',
            description:
              'As the bench knows it: aluminium, steel, stainless, titanium, brass, copper, inconel, cfrp, gfrp, fr4, abs, pla, nylon, graphite, plywood …',
          },
          density_g_cm3: {
            type: 'number',
            description: 'For a mix or a bought part (a battery, a filled board): its mean density',
          },
          proofs: {
            ...PROOFS,
            description:
              'The checklist: everything the finished part has to prove in the lab before it goes in, chosen for this very part (a tank: holds its pressure with margin, buckling; an injector: flow, heat, pressure; a board: rules met, temperature, timing). Put the margin into the number. The person sees and approves it. Each is one value that a checked lab run made on the finished part reports: a field of structural_fem (safety_factor, max_displacement_mm …), of the task that made it (a board’s), or for anything else a name of your own, which the builder computes two ways on the bench from the part itself.',
          },
          fit_only: {
            type: 'string',
            description:
              'Instead of proofs, only for a part that carries nothing and can fail at nothing (a spacer, a cover): why fitting is all it has to prove',
          },
          bought: {
            type: ['object', 'boolean'],
            description:
              'Of every part: false when somebody makes it, else what is bought. Reality looks the words up in the page and holds the numbers against the sketch. Draw it with its real sizes, flanges and ears included, and put screws only where its source gives it holes; where no source gives any, hold it by its body (a pocket it sits in, a clamp over it)',
            properties: {
              product: { type: 'string', description: 'Maker and type, as it is ordered' },
              source: {
                type: 'string',
                description:
                  'URL of the page or data sheet the team has read, or "person" when the person measured it and wrote it here',
              },
              size: {
                type: 'string',
                description: 'Its outer size word for word as the source says it',
              },
              holes: {
                type: 'string',
                description:
                  'Where its mounting holes are, word for word (their spacing or circle); needed for every bolts interface it has',
              },
              holes_source: {
                type: 'string',
                description: 'When that stands in another source, e.g. of a bracket made for it',
              },
            },
            required: ['product', 'source', 'size'],
            additionalProperties: false,
          },
          builder: { type: ['string', 'null'], description: 'Name of the teammate who builds it' },
        },
        ['id'],
      ),
      interfaces: item(
        'Interfaces to add or change. A part may be smaller than its space, so where it has to reach (a lid to the rim it closes, a board to its rail) put a fit or seal with points there',
        {
          id: { type: 'string' },
          name: { type: 'string' },
          kind: {
            type: 'string',
            enum: ['bolts', 'thread', 'fit', 'glue', 'weld', 'seal', 'pipe', 'cable', 'bearing'],
          },
          between: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 },
          at: { ...VEC, description: 'Its centre, in the plane where the two meet' },
          axis: { ...VEC, description: 'Normal of that plane; up when left out' },
          d: { type: 'number', description: 'Diameter it lies on: the bolt circle, the joint' },
          count: { type: 'integer', description: 'How many screws on it' },
          points: {
            type: 'array',
            items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
            description: 'Or each place, [x, y] in the plane',
          },
          size: { type: 'string', description: 'The thread, e.g. M5' },
          start: { type: 'number' },
          radial: { type: 'boolean', description: 'Screws go in from the side, through a wall' },
          to: { ...VEC, description: 'Its end on the second slot, when it runs across (a cable)' },
          ring: RING,
          turns: {
            type: 'string',
            description:
              'Only where the two move against each other in use: what drives the movement and what keeps them together. Without it two parts need two screws or more, or another interface that locks them: on one screw a part turns',
          },
          carries: { type: 'string', description: 'Load, pressure, current or data' },
          note: { type: 'string' },
        },
        ['id'],
      ),
      remove_slots: { type: 'array', items: { type: 'string' } },
      remove_interfaces: { type: 'array', items: { type: 'string' } },
      why: { type: 'string', description: 'What changes and why, one sentence' },
    },
    required: ['why'],
    additionalProperties: false,
  },
};

const PROPOSE: ToolSpec = {
  name: 'propose_sketch',
  description:
    'Puts the newest sketch before the person, in 3D in the chat and on the Lab page: they approve it or say what to change. Nobody builds before that. Only a sketch whose checks all pass can be proposed.',
  input_schema: {
    type: 'object',
    properties: {
      note: {
        type: 'string',
        description: 'Two or three plain sentences: what they see and what you decided for them',
      },
    },
    required: ['note'],
    additionalProperties: false,
  },
};

const READ: ToolSpec = {
  name: 'read_sketch',
  description:
    'Reads the sketch the team builds to: every slot in a line, or the full profile (place, space, highest mass, every interface with its place and what it carries) of the slots you name. Build to these numbers exactly.',
  input_schema: {
    type: 'object',
    properties: { slots: { type: 'array', items: { type: 'string' }, description: 'Slot ids' } },
    additionalProperties: false,
  },
};

const ASK: ToolSpec = {
  name: 'ask_sketch_change',
  description:
    'Asks the lead to change the sketch where your part cannot be built as drawn (it needs more room, more mass, another interface). An interface belongs to your neighbour as well: never change it on your own. Say what you need in numbers and why.',
  input_schema: {
    type: 'object',
    properties: {
      slot: { type: 'string' },
      change: { type: 'string', description: 'What should change, in numbers' },
      why: { type: 'string' },
    },
    required: ['slot', 'change', 'why'],
    additionalProperties: false,
  },
};

const HANDED = {
  slot: { type: 'string' },
  file: { type: 'string', description: 'Path of the STEP file on your computer' },
  task: {
    type: 'string',
    description:
      'Or the id of the lab task that made it: a bench (its model.step), a board checked with recheck_board or designed in the lab (its board.step)',
  },
  place: {
    type: 'object',
    description:
      'Only when the file is drawn about another origin than the slot (a board, a bought part): where its origin goes in the slot’s own frame. The file stays as it is, so its proofs still hold.',
    properties: {
      at: VEC,
      axis: { ...VEC, description: 'Where its Z axis points; up when left out' },
      turn: { type: 'number', description: 'Degrees about its own Z axis' },
    },
    additionalProperties: false,
  },
  proofs: {
    type: 'array',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Id on the checklist' },
        task: {
          type: 'string',
          description: 'Id of the lab task or bench run that reports it',
        },
      },
      required: ['id', 'task'],
      additionalProperties: false,
    },
  },
};

const SUBMIT: ToolSpec = {
  name: 'submit_part',
  description:
    'Hands in finished parts for their slots. Hand in everything that is ready in ONE call (parts): it is tried in one run, a minute or two for one part and hardly more for fifteen, and one that fails keeps no other out. For each name the STEP file (on your computer, or the lab task that made it) and, for every proof on the slot’s checklist, the lab run that proves it for THIS shape. Reality reads its own checked results, never your word, and a run counts only when this very file was in it: structural_fem with shape "part" and its path, a provebench run with the file in files, imported and put on the bench as it is (bench.twice("flow_kg_s", …) then reports flow_kg_s; both methods take their dimensions from the imported part, because Reality runs the script again on the part made a little different and refuses a number that does not move), or the lab task that made the file. A run of typed numbers proves nothing. Then it tries the part in its slot: inside its space, within its mass, a hole for every screw with material all round it and a way to put the screw in, touching what it joins. Everything passes: it replaces the slot. Anything fails: it comes back with the reasons and nothing changes. Draw the part like the slot’s shape: about the slot’s own Z axis, from z = 0 upwards, in mm, one part even when the slot has several copies. Change the shape and its proofs have to be run again. Hand in only what you would build into the real thing.',
  input_schema: {
    type: 'object',
    properties: {
      parts: {
        type: 'array',
        minItems: 1,
        maxItems: AT_ONCE,
        items: {
          type: 'object',
          properties: HANDED,
          required: ['slot'],
          additionalProperties: false,
        },
      },
    },
    required: ['parts'],
    additionalProperties: false,
  },
};

const PROVE: ToolSpec = {
  name: 'prove_sketch',
  description:
    'Proves what the sketch as a whole has to prove, before anybody builds: names the lab run for each point of its checklist. A run counts when it was made on this very version of the sketch: provebench with sketch: true, where both methods take shapes, places and masses from SKETCH (bench.twice("stability_cal", …, min=1.3) then reports stability_cal). Reality reads its own checked results and changes the sketch a little to see the number move. After a change of the sketch it has to be run again.',
  input_schema: {
    type: 'object',
    properties: {
      proofs: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Id on the checklist of the whole' },
            task: { type: 'string', description: 'Id of the lab task that reports it' },
          },
          required: ['id', 'task'],
          additionalProperties: false,
        },
      },
    },
    required: ['proofs'],
    additionalProperties: false,
  },
};

const PACKAGE: ToolSpec = {
  name: 'build_package',
  description:
    'Makes the package to build the finished thing from, and hands it to the person in the chat: buildplan.pdf (parts list, every assembly step in order, a drawing of every part), parts-list.csv, model.step and parts.zip (every part as STEP and STL). Reality makes it by itself when the last part goes in; call it again only after a later change. Every slot has to hold its real part.',
  input_schema: { type: 'object', properties: {}, additionalProperties: false },
};

/** The lead writes, everybody reads, and whoever builds asks and hands in. */
export const sketchTools = (lead: boolean, has: boolean): ToolSpec[] =>
  lead
    ? [WRITE, ...(has ? [PROVE, PROPOSE, READ, SUBMIT, PACKAGE] : [])]
    : has
      ? [READ, ASK, PROVE, SUBMIT]
      : [];

export const SKETCH_PRESENCE: Record<string, ['working' | 'reading', string]> = {
  write_sketch: ['working', 'draws the sketch'],
  prove_sketch: ['working', 'proves the sketch as a whole'],
  propose_sketch: ['working', 'shows you the sketch'],
  read_sketch: ['reading', 'reads the sketch'],
  ask_sketch_change: ['working', 'asks for a change to the sketch'],
  submit_part: ['working', 'hands in a part'],
  build_package: ['working', 'makes the build plan'],
};

const kg = (g: number) => (g >= 1000 ? `${+(g / 1000).toFixed(2)} kg` : `${+g.toFixed(1)} g`);
const nameOf = (d: SketchData, id: string) => String(d.slots.find((s) => s.id === id)?.name ?? id);
const STATUS: Record<SketchStatus, string> = {
  draft: 'a draft, not shown to the person yet',
  waiting: 'waiting for the person to approve it',
  approved: 'approved: build to it',
  changes: 'the person wants changes',
};

/** Where a part has to be for one interface, in the frame it is drawn in: what the bench will ask. */
function meetsText(m: Meets | undefined, i: SketchItem): string {
  const places = m?.holes ?? m?.at ?? [];
  if (!m || !places.length) return '';
  const at = `${places
    .slice(0, 12)
    .map((p) => JSON.stringify(p))
    .join(', ')}${places.length > 12 ? ` and ${places.length - 12} more` : ''}`;
  return m.holes
    ? `. In your part's own frame: a hole for ${String(i.size ?? 'the screw')} at ${at}${m.along ? ` along ${JSON.stringify(m.along)}` : ''}`
    : `. In your part's own frame it has to reach ${at}${i.kind === 'cable' ? ' (within 10 mm)' : ' (material there, or the rim of a hole round it)'}`;
}

/** One slot with everything its builder needs to know, as read_sketch gives it. */
export function profile(d: SketchData, id: string, meets?: SketchSummary['meets']): string {
  const s = d.slots.find((x) => x.id === id);
  if (!s) return `There is no slot "${id}".`;
  const joints = d.interfaces.filter((i) => pairOf(i).includes(id));
  return [
    `## ${nameOf(d, id)} (${id})`,
    JSON.stringify(without(s, 'id', 'name')),
    ...joints.map((i) => {
      const other = pairOf(i).find((x) => x !== id) ?? '';
      return `- shares ${i.id} with ${nameOf(d, other)} (${other}): ${JSON.stringify(without(i, 'id', 'between'))}${meetsText(
        meets?.[id]?.find((m) => m.id === i.id),
        i,
      )}`;
    }),
    ...(d.slots.some((x) => x.in === id)
      ? [
          `Divided into: ${d.slots
            .filter((x) => x.in === id)
            .map((x) => x.id)
            .join(', ')}`,
        ]
      : []),
  ].join('\n');
}

/** Where the part of a slot stands, in a few words. */
function standing(p: SlotPart | undefined): string {
  if (!p) return 'no part handed in yet';
  if (p.status === 'fitted') return `real part in place (version ${p.n}, ${kg(p.massG)})`;
  if (p.status === 'outdated') return `its part came out again: ${p.why}`;
  return `version ${p.n} went back. ${reportText(p.checks)}`;
}

const line = (d: SketchData, s: SketchItem) =>
  `- ${s.id}: ${nameOf(d, s.id)}${s.in ? `, in ${String(s.in)}` : ''}${typeof s.max_mass_g === 'number' ? `, at most ${kg(s.max_mass_g)}` : ''}, built by ${typeof s.builder === 'string' && s.builder ? s.builder : 'nobody yet'}`;

/** What the whole has to prove, and whether it does as it stands. */
const wholeLine = (s: SketchVersion): string =>
  `The whole has to prove: ${(s.data.proofs ?? []).map((p) => `${p.what} (${p.id}: ${p.field} ${goalOf(p)})`).join('; ')}. ${s.proven ? 'Proven for this version.' : UNPROVEN}`;

/** The sketch in a teammate's prompt: where it stands, and the profile of what it builds. */
export function sketchPrompt(
  s: SketchVersion,
  bot: { name: string; isMain: boolean },
  parts = new Map<string, SlotPart>(),
): string {
  const built = builtSlots(s.data);
  const real = built.filter((x) => parts.get(x.id)?.inPlace).length;
  const mine = s.data.slots.filter((x) => x.builder === bot.name).slice(0, 12);
  return `

# The sketch: ${s.data.title}, version ${s.version} (${STATUS[s.status]})
${s.summary.slots} slots, ${s.summary.interfaces} interfaces, at most ${kg(s.summary.mass_g)}, ${s.summary.size_mm.map((v) => Math.round(v)).join(' × ')} mm. Real parts in place: ${real} of ${built.length}. Last change: ${s.why || 'drawn'}${
    s.summary.checks_failed
      ? `\n${s.summary.checks_failed} of its checks fail: ${s.summary.failed
          .slice(0, 6)
          .map((f) => `${f.title} (${f.detail})`)
          .join('; ')}`
      : ''
  }${s.data.proofs?.length ? `\n${wholeLine(s)}` : ''}${
    bot.isMain
      ? '\nYou alone change it (write_sketch). When a teammate asks for a change, judge it by what it does to the neighbours.'
      : `\nYour parts go into slots of this sketch. Stay inside your slot's space and mass and keep its interfaces exactly; what you cannot keep, ask for with ask_sketch_change. A part goes in only when it is finished: every proof on its checklist passed in the lab for this very shape, and it fits. Then submit_part, all that is ready in one call.${
          mine.length
            ? `\n${mine.map((x) => `${profile(s.data, x.id, s.summary.meets)}\nStands: ${standing(parts.get(x.id))}`).join('\n')}`
            : ''
        }`
  }`;
}

export interface SketchToolCtx {
  chatId: string;
  bot: { id: string; name: string; isMain: boolean };
  team: { id: string; name: string; isMain: boolean }[];
  /** A mission runs and nobody is there to approve anything. */
  away: boolean;
  /** Shows the version to the person as a card that waits for them. */
  show: (s: SketchVersion, note: string) => Promise<void>;
  /** Tells the room, in a line everybody reads. */
  tell: (text: string) => Promise<void>;
  /** The bytes of a STEP file on the bot's computer or of a lab task of this room. */
  part: (from: { file?: string; task?: string }) => Promise<Buffer>;
  /** Where the research before the sketch stands; left out where nobody can do any. */
  research?: () => Promise<ResearchState>;
  /** The text of a page the team has read, or of what the person wrote (see bought.ts). */
  reads?: Reads;
  /** The room's checked lab results, the only thing a proof counts on. */
  evidence: (tasks: string[]) => Promise<PartEvidence[]>;
  /** Hands the finished package to the person. */
  deliver?: (made: BuildPackage) => Promise<void>;
}

/** Makes the package and hands it over; what the lead hears of it. */
async function handOver(board: SketchBoard, ctx: SketchToolCtx): Promise<ToolOutcome> {
  const made = await board.package(ctx.chatId);
  if ('error' in made) return { text: `No build plan: ${made.error}`, isError: true };
  await ctx.deliver?.(made);
  return {
    text: `The build package is in the chat: ${made.files.map((f) => f.name).join(', ')}. ${made.sheets} sheets, ${made.steps} assembly steps, ${made.parts} parts of ${made.kinds} kinds, ${kg(made.mass_g)}, ${made.checks_passed} checks passed${made.failed.length ? `, ${made.failed.length} failed: ${made.failed.map((f) => `${f.title} (${f.detail})`).join('; ')}` : ''}.`,
  };
}

/** What the room hears when a changed sketch takes real parts out again. */
export const sentBackText = (back: SentBack[]): string =>
  back
    .map(
      (b) =>
        `The real ${b.name} came out of the sketch again: ${b.why}${b.builder ? ` @${b.builder}: build it to the new version.` : ''}`,
    )
    .join('\n');

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/** {proof id: run id} as the model named them. */
const claimsOf = (v: unknown): Record<string, string> =>
  Object.fromEntries(
    (Array.isArray(v) ? (v as Json[]) : []).map((p) => [
      String(p?.id ?? ''),
      String(p?.task ?? ''),
    ]),
  );

/** What is still open about the whole of a sketch before anybody may build to it; else ''. */
const wholeOpen = (s: SketchVersion): string =>
  !hasList({ proofs: s.data.proofs, fit_only: s.data.no_proofs })
    ? 'Say what the whole has to prove (proofs of the sketch itself: flies straight, does not tip, thrust, flight time …), or no_proofs with the reason. It cannot be proposed without.'
    : s.data.proofs?.length && !s.proven
      ? UNPROVEN
      : '';

/** Items as the model sent them; the reason when one has no usable id. */
function items(v: unknown, what: string): SketchItem[] | string {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return `${what} is a list.`;
  for (const x of v as Json[])
    if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !ID.test(x.id))
      return `${what}: every entry needs an id of lower case letters, digits, _ or -.`;
  return v as SketchItem[];
}

/** Takes the parts a builder hands in, one or many, and says what became of each. */
async function handIn(board: SketchBoard, ctx: SketchToolCtx, input: Json): Promise<ToolOutcome> {
  const { chatId, bot, team } = ctx;
  const no = (text: string): ToolOutcome => ({ text, isError: true });
  // One part alone may be named without the list around it.
  const list = (Array.isArray(input.parts) ? input.parts : [input]) as Json[];
  if (!list.length) return no('Name at least one part.');
  if (list.length > AT_ONCE) return no(`At most ${AT_ONCE} parts at once.`);
  const handed: HandedPart[] = [];
  const wrong: { slot: string; error: string }[] = [];
  for (const p of list) {
    const slot = String(p?.slot ?? '');
    const file = String(p?.file ?? '').trim();
    const task = String(p?.task ?? '').trim();
    const place = p?.place == null ? null : PlaceShape.safeParse(p.place);
    if (!file && !task) {
      wrong.push({ slot, error: 'Name the STEP file on your computer, or the lab task.' });
      continue;
    }
    if (place && !place.success) {
      wrong.push({
        slot,
        error: 'place is {at: [x, y, z], axis: [x, y, z], turn: degrees}, each may be left out.',
      });
      continue;
    }
    try {
      const step = await ctx.part(file ? { file } : { task });
      handed.push({ slot, step, claims: claimsOf(p.proofs), place: place?.data });
    } catch (err) {
      wrong.push({
        slot,
        error: `The part could not be fetched: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
  const evidence = handed.length
    ? await ctx.evidence([...new Set(handed.flatMap((p) => Object.values(p.claims)))])
    : [];
  const got = handed.length ? await board.submitAll(chatId, bot, handed, evidence) : [];
  type Back = Exclude<Submitted, { error: string }>;
  const went: Back[] = [];
  const back: Back[] = [];
  got.forEach((g, k) => {
    if ('error' in g) wrong.push({ slot: handed[k]?.slot ?? '', error: g.error });
    else (g.fitted ? went : back).push(g);
  });
  const lead = team.find((b) => b.isMain && b.id !== bot.id);
  const handoff = new Set<string>();
  const said: string[] = [];

  const [one] = went;
  if (one) {
    const all = one.real === one.of;
    const lastPart = all && ctx.deliver ? lead : undefined;
    // It passes, but whoever sees the whole has to know: a lid too short closes nothing.
    const smaller = (g: Back) =>
      /It is smaller than its space: .*$/.exec(
        g.checks.find((c) => c.id === 'inside')?.detail ?? '',
      )?.[0];
    const standing = `${one.real} of ${one.of} parts are real now.`;
    const tail = all && lead && !lastPart ? ` @${lead.name}: all of it is real.` : '';
    await ctx.tell(
      went.length === 1
        ? `${bot.name} built the real ${one.name} (version ${one.n}, ${kg(one.massG)}): all ${one.checks.length} checks passed, it is in the sketch. ${standing}${smaller(one) ? ` ${smaller(one)}` : ''}${tail}`
        : `${bot.name} built ${went.length} real parts: ${went.map((g) => `${g.name} (${kg(g.massG)})`).join(', ')}. All checks passed, they are in the sketch. ${standing}${went
            .flatMap((g) => (smaller(g) ? [` ${g.name}: ${smaller(g)}`] : []))
            .join('')}${tail}`,
    );
    if (lastPart) {
      const pack = await handOver(board, ctx);
      await ctx.tell(
        `All of it is real. ${pack.text} @${lastPart.name}: ${pack.isError ? 'see what stands in the way, then build_package.' : 'look it through and tell the person what they have, how it was checked and what is still open.'}`,
      );
    }
    if (all && lead) handoff.add(lead.id);
    said.push(
      `${went.length === 1 ? `It is in. All ${one.checks.length} checks passed` : `These are in, with all checks passed: ${went.map((g) => g.name).join(', ')}`}; ${one.real} of ${one.of} parts are real. If this was your last slot, hand in your contract with submit_work.`,
    );
  }
  for (const g of back) {
    if (g.tries % 3 === 0 && lead) {
      handoff.add(lead.id);
      await ctx.tell(
        `The part for ${g.name} went back ${g.tries} times in a row. @${lead.name}: look whether the slot asks for something that cannot be built.\n${reportText(g.checks)}`,
      );
    }
    said.push(
      `${list.length > 1 ? `${g.name} is not built in` : 'Not built in'}: version ${g.n} goes back to you, the sketch is as it was.\n${reportText(g.checks)}`,
    );
  }
  if (back.length)
    said.push(
      `Correct ${back.length > 1 ? 'them' : 'it'}, run the proofs again for the new shape, and hand ${back.length > 1 ? 'them in again together' : 'it in again'}. If it cannot be done in this slot, use ask_sketch_change. Never spoil a part to please a check: where the check is wrong about a part that is right, say so to the lead.`,
    );
  for (const w of wrong) said.push(list.length > 1 ? `${w.slot || 'A part'}: ${w.error}` : w.error);
  return {
    text: said.join('\n'),
    ...(went.length ? {} : { isError: true }),
    ...(handoff.size ? { handoff: [...handoff] } : {}),
  };
}

/** Runs a sketch tool; undefined when the name is not one. */
export async function sketchTool(
  board: SketchBoard,
  ctx: SketchToolCtx,
  name: string,
  input: Json,
): Promise<ToolOutcome | undefined> {
  const { chatId, bot, team } = ctx;
  const no = (text: string): ToolOutcome => ({ text, isError: true });
  switch (name) {
    case 'write_sketch': {
      if (!bot.isMain)
        return no('Only the lead changes the sketch. Ask for it with ask_sketch_change.');
      // A sketch from memory looks as good as one from real designs, and the whole team builds to it.
      const research = ctx.research && !(await board.latest(chatId)) ? await ctx.research() : null;
      if (research === 'none')
        return no(
          'Research first, then draw: propose_team with before_sketch true and researchers only (one for a small thing, about four for a rocket). You are woken with the dossier and size the sketch from it.',
        );
      if (research === 'open')
        return no('The research is still under way. Wait: you are woken with the dossier.');
      const slots = items(input.slots, 'slots');
      const joints = items(input.interfaces, 'interfaces');
      if (typeof slots === 'string') return no(slots);
      for (const x of slots) {
        const p = x.proofs === null ? [] : proofsOf(x);
        if (typeof p === 'string') return no(`The checklist of ${x.id}: ${p}`);
        if (x.bought != null && !BoughtShape.safeParse(x.bought).success)
          return no(
            `${x.id}: bought is false, or {product, source, size, holes?, holes_source?}, each in words.`,
          );
      }
      if (typeof joints === 'string') return no(joints);
      const whole = proofsOf({ proofs: input.proofs ?? undefined });
      if (typeof whole === 'string') return no(`What the whole has to prove: ${whole}`);
      const got = await board.write(
        chatId,
        bot.id,
        {
          ...(typeof input.title === 'string' ? { title: input.title.slice(0, 120) } : {}),
          ...(typeof input.description === 'string'
            ? { description: input.description.slice(0, 600) }
            : {}),
          ...(input.limits && typeof input.limits === 'object'
            ? { limits: input.limits as SketchData['limits'] }
            : {}),
          ...(whole.length ? { proofs: whole } : {}),
          ...(typeof input.no_proofs === 'string'
            ? { noProofs: input.no_proofs.slice(0, 400) }
            : {}),
          slots,
          interfaces: joints,
          removeSlots: strings(input.remove_slots),
          removeInterfaces: strings(input.remove_interfaces),
        },
        typeof input.why === 'string' ? input.why : '',
      );
      if ('error' in got) return no(`Not drawn: ${got.error} The sketch is as it was.`);
      const { sketch: s, big } = got;
      const d = s.data;
      const sum = s.summary;
      const head = `Sketch version ${s.version}: ${sum.slots} slots, ${sum.interfaces} interfaces, at most ${kg(sum.mass_g)}, ${sum.size_mm.map((v) => Math.round(v)).join(' × ')} mm. ${sum.checks_passed} checks passed, ${sum.checks_failed} failed.`;
      const failed = sum.failed.map((f) => `- ${f.title}: ${f.detail}`);
      // Who builds something this touches hears of it, or builds to a sketch that is gone.
      const hit = [...got.slots, ...got.neighbours];
      if (got.back.length) await ctx.tell(sentBackText(got.back));
      const open = builtSlots(d).filter((x) => !hasList(x));
      const names = new Set(
        d.slots.filter((x) => hit.includes(x.id)).map((x) => String(x.builder ?? '')),
      );
      const told = s.version > 1 ? team.filter((b) => b.id !== bot.id && names.has(b.name)) : [];
      if (told.length && s.status === 'approved')
        await ctx.tell(
          `Sketch version ${s.version}: ${s.why} Changed: ${got.slots.map((x) => nameOf(d, x)).join(', ') || 'interfaces only'}. ${told.map((b) => `@${b.name}`).join(' ')}: check that your part still fits.`,
        );
      return {
        text: [
          head,
          ...(research === 'failed'
            ? [
                'The research before it ended without a dossier: tell the person that the numbers of this sketch are not looked up.',
              ]
            : []),
          ...failed,
          ...(open.length
            ? [
                `No checklist yet (proofs, or fit_only): ${open.map((x) => x.id).join(', ')}. It cannot be proposed without.`,
              ]
            : []),
          ...(ctx.reads ? await boughtOpen(d, ctx.reads) : []),
          ...(got.back.length ? [sentBackText(got.back)] : []),
          ...(sum.checks_failed ? [] : [wholeOpen(s)].filter(Boolean)),
          sum.checks_failed
            ? 'Correct what fails, then propose it.'
            : s.status === 'approved'
              ? `A small change: the person's approval still stands.${told.length ? ` Told: ${told.map((b) => b.name).join(', ')}.` : ''}`
              : `The person has to see it (${big.join('; ')}): propose_sketch.`,
        ].join('\n'),
        ...(told.length && s.status === 'approved' ? { handoff: told.map((b) => b.id) } : {}),
      };
    }

    case 'prove_sketch': {
      const claims = claimsOf(input.proofs);
      const got = await board.prove(
        chatId,
        bot.id,
        claims,
        await ctx.evidence(Object.values(claims)),
      );
      if ('error' in got) return no(got.error);
      const ok = got.checks.every((c) => c.ok);
      return ok
        ? {
            text: `Proven for version ${got.version}: ${got.checks.map((c) => `${c.title}: ${c.detail}`).join(' ')}`,
          }
        : no(
            `Not proven, nobody builds to it yet.\n${reportText(got.checks)}\nWhere the number misses its goal, change the sketch (${bot.isMain ? 'write_sketch' : 'ask_sketch_change'}), not the goal, and run it again.`,
          );
    }

    case 'propose_sketch': {
      if (!bot.isMain) return no('Only the lead proposes the sketch.');
      const s = await board.latest(chatId);
      if (!s) return no('There is no sketch yet: write_sketch first.');
      if (s.status === 'approved') return no('This version is approved already: go on with it.');
      if (s.summary.checks_failed)
        return no(
          `${s.summary.checks_failed} checks of the sketch fail:\n${s.summary.failed.map((f) => `- ${f.title}: ${f.detail}`).join('\n')}`,
        );
      const open = builtSlots(s.data).filter((x) => !hasList(x));
      if (open.length)
        return no(
          `Say first what each part has to prove before it goes in (proofs, or fit_only with the reason): ${open.map((x) => x.id).join(', ')}.`,
        );
      const guessed = ctx.reads ? await boughtOpen(s.data, ctx.reads) : [];
      if (guessed.length)
        return no(
          `Nobody can buy or screw on a part whose sizes are guessed:\n${guessed.map((x) => `- ${x}`).join('\n')}`,
        );
      const missing = wholeOpen(s);
      if (missing) return no(missing);
      if (ctx.away) {
        await board.decide(chatId, s.version, true, true);
        const back = await board.settle(chatId);
        if (back.length) await ctx.tell(sentBackText(back));
        return {
          text: 'Nobody is here to ask, so this version stands. Say in your report that you decided the sketch, and what you assumed.',
        };
      }
      await board.propose(chatId, s.version);
      const proven = (s.data.proofs ?? []).map((p) => `${p.what} (${goalOf(p)})`).join('; ');
      await ctx.show(
        s,
        [
          typeof input.note === 'string' ? input.note.slice(0, 800) : '',
          proven ? `✓ ${proven}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
      );
      return {
        text: 'Shown. Wait for the person: they approve it or say what to change.',
        waiting: true,
      };
    }

    case 'read_sketch': {
      const s = await board.latest(chatId);
      if (!s) return { text: 'There is no sketch in this room.' };
      const ids = strings(input.slots).slice(0, 30);
      const parts = await board.parts(chatId);
      return {
        text: [
          `${s.data.title}, version ${s.version} (${STATUS[s.status]}). Units are mm and g, Z points up.`,
          ...(ids.length
            ? ids.map(
                (id) =>
                  `${profile(s.data, id, s.summary.meets)}\nStands: ${standing(parts.get(id))}`,
              )
            : s.data.slots.map(
                (x) => `${line(s.data, x)}; ${standing(parts.get(x.id)).split('\n')[0]}`,
              )),
        ].join('\n'),
      };
    }

    case 'ask_sketch_change': {
      const s = await board.latest(chatId);
      if (!s) return no('There is no sketch in this room.');
      const slot = String(input.slot ?? '');
      if (!s.data.slots.some((x) => x.id === slot)) return no(`There is no slot "${slot}".`);
      const lead = team.find((b) => b.isMain);
      if (!lead) return no('There is no lead in this room to ask.');
      const near = s.data.interfaces
        .map(pairOf)
        .filter((p) => p.includes(slot))
        .map((p) => p.find((x) => x !== slot) ?? '');
      await ctx.tell(
        `${bot.name} asks for a change to the sketch at ${nameOf(s.data, slot)} (${slot}): ${String(input.change ?? '').slice(0, 500)} Because: ${String(input.why ?? '').slice(0, 500)}${near.length ? ` Its neighbours: ${[...new Set(near)].map((x) => nameOf(s.data, x)).join(', ')}.` : ''}`,
      );
      return {
        text: `Asked ${lead.name}. Until it is decided, work on what does not depend on it.`,
        handoff: [lead.id],
      };
    }

    case 'submit_part':
      return handIn(board, ctx, input);

    case 'build_package':
      if (!bot.isMain) return no('Only the lead hands over the package.');
      return handOver(board, ctx);

    default:
      return undefined;
  }
}
