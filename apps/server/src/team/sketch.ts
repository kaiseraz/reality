import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type pg from 'pg';
import type { LabSketch, SketchState, SketchStatus } from '@reality/schemas';
import type { ToolSpec } from '../chat/model.ts';
import type { ToolOutcome } from '../chat/tools.ts';
import { PROVEBENCH_IMAGE } from '../lab/provebench.ts';
import type { DockerRunner } from '../sandbox/docker-runner.ts';

/**
 * The sketch of a room: what the team is going to build, as named slots with a place, a space, a
 * highest mass and the interfaces that join them, before anybody builds. Only the lead writes it,
 * because an interface belongs to both of its neighbours and neither may move it alone; the bench
 * draws and checks every version (provebench.sketch), and the person approves it. A small change
 * afterwards keeps the approval, a big one asks again.
 */

type Json = Record<string, unknown>;
export interface SketchItem extends Json {
  id: string;
}
export interface SketchData {
  title: string;
  description: string;
  limits: { mass_g?: number; size_mm?: number[] };
  slots: SketchItem[];
  interfaces: SketchItem[];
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
}

export interface SketchVersion {
  chatId: string;
  version: number;
  status: SketchStatus;
  data: SketchData;
  summary: SketchSummary;
  why: string;
  createdAt: string;
}

/** What the bench writes of a sketch and the app may ask for; nothing else is ever served. */
export const SKETCH_FILES = ['scene.json', 'checks.json', 'model.glb', 'model.step'];
/** How many drawn versions stay on disk; what the older ones said stays in the database. */
const KEEP = 12;
const LIMITS = { timeoutMs: 280_000, memoryMb: 3072, cpus: 2 };
const MAX_JSON = 400_000;
const ID = /^[a-z0-9][a-z0-9_-]{0,59}$/;

const CODE = String.raw`
import json, sys

try:
    from provebench.sketch import SketchError, build, summary_of
except ImportError:
    print(json.dumps({"error": "The bench image is older than the bench itself. Build it again: npm run bench:build"}))
    raise SystemExit(3)

with open("/input/sketch.json", encoding="utf-8") as fh:
    data = json.load(fh)
try:
    scene = build(data).save("/output")
except SketchError as e:
    print(json.dumps({"error": str(e)}))
    raise SystemExit(4)
print(json.dumps(summary_of(scene)))
`;

export interface SketchChange {
  title?: string;
  description?: string;
  limits?: SketchData['limits'];
  slots?: SketchItem[];
  interfaces?: SketchItem[];
  removeSlots?: string[];
  removeInterfaces?: string[];
}

const EMPTY: SketchData = { title: '', description: '', limits: {}, slots: [], interfaces: [] };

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

/** The sketch after a change. What joined a removed slot to its neighbours goes with it. */
export function changed(old: SketchData, c: SketchChange): SketchData {
  const gone = new Set(c.removeSlots ?? []);
  const cut = new Set(c.removeInterfaces ?? []);
  const between = (i: SketchItem) => (Array.isArray(i.between) ? (i.between as unknown[]) : []);
  return {
    title: c.title?.trim() || old.title,
    description: c.description ?? old.description,
    limits: c.limits ?? old.limits,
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

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const pairOf = (i: SketchItem) => (Array.isArray(i.between) ? i.between.map(String) : []);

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
    ...without(s, 'builder', 'job', 'name'),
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
  // Dividing a slot is the team's own business; what the thing is made of at the top is not.
  const top = (d: SketchData) => d.slots.filter((s) => !s.in).map((s) => s.id);
  const [a, b] = [new Set(top(approved.data)), new Set(top(now.data))];
  const name = (d: SketchData, id: string) => String(d.slots.find((s) => s.id === id)?.name ?? id);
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
  created_at: Date;
}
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
}

export class SketchBoard {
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
    return rows[0] ? ofRow(rows[0]) : null;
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
    return s ? stateOf(s) : null;
  }

  /** The newest sketch of every chat of this person. */
  async list(ownerId: string | null): Promise<LabSketch[]> {
    const { rows } = await this.deps.pool.query<Row & { chat_title: string }>(
      `SELECT DISTINCT ON (s.chat_id) s.*, c.title AS chat_title
         FROM sketches s JOIN chats c ON c.id = s.chat_id
        WHERE c.owner_id IS NOT DISTINCT FROM $1
        ORDER BY s.chat_id, s.version DESC`,
      [ownerId],
    );
    return rows
      .map((r) => ({ ...stateOf(ofRow(r)), chatId: r.chat_id, chatTitle: r.chat_title }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** Draws and checks the sketch with this change and keeps it as the next version. */
  async write(
    chatId: string,
    botId: string,
    change: SketchChange,
    why: string,
  ): Promise<Written | { error: string }> {
    // One after the other: two changes at once would both build on the same version.
    const turn = (this.busy.get(chatId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.draw(chatId, botId, change, why));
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
    if (!this.deps.runner) return { error: 'There is no bench here to draw a sketch on.' };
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
    const hostPath = join(dir, 'sketch.json');
    await writeFile(hostPath, text, 'utf8');
    let kept = false;
    const result = await this.deps.runner.run({
      code: CODE,
      inputs: [{ name: 'sketch.json', hostPath }],
      image: PROVEBENCH_IMAGE,
      limits: LIMITS,
    });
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
        if (SKETCH_FILES.includes(o.name)) await copyFile(o.path, join(dir, o.name));
      const summary = said as unknown as SketchSummary;
      const approved = await this.approved(chatId);
      const now = { data, summary };
      const big = approved ? bigChange(approved, now) : ['nobody has approved it yet'];
      const status: SketchStatus = !big.length && !summary.checks_failed ? 'approved' : 'draft';
      const { rows } = await this.deps.pool.query<Row>(
        `INSERT INTO sketches (chat_id, version, status, data, summary, why, bot_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [chatId, version, status, text, JSON.stringify(summary), why.slice(0, 500), botId],
      );
      kept = true;
      await this.prune(chatId, version, approved?.version);
      const [row] = rows;
      if (!row) throw new Error('The sketch was not kept.');
      return { sketch: ofRow(row), big, ...affected(before, data) };
    } finally {
      await result.cleanup();
      if (!kept) await rm(dir, { recursive: true, force: true });
    }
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
    return createReadStream(join(dir, name));
  }
}

const stateOf = (s: SketchVersion): SketchState => ({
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
  updatedAt: s.createdAt,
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

const WRITE: ToolSpec = {
  name: 'write_sketch',
  description:
    'Draws the sketch of what the team is going to build, or changes it: named slots, each with its place, the most space and mass its part may take, and the interfaces that join it to its neighbours. Units are mm and g, Z points up. Size it from a rough calculation first, and draw it in detail: every part somebody will build, buy or check has a slot of its own (a small rocket has 25 to 60), the ones inside others too. Slots may touch but never share space; hollow things (a skin, a tank, a case) are drawn hollow so that others fit inside. A slot with "in" is inside another: that one is then divided, its own shape is the space all of them stay in, and only the ones inside are built, so interfaces name them. An interface is one thing that belongs to two slots together; its points must lie on both. The bench draws every version at once and checks it: overlaps, both sides of every interface, that everything is held and hangs together, masses and limits. Send only what is new or changed: items are matched by id and merged field by field, null takes a field away.',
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
              'The space, drawn from z = 0 upwards about its own Z axis, by type: cylinder {d, h, bore?}; cone {d1 bottom, d2 top, h, wall?}; nose {d, h, wall?, tip? ogive|round}; tank {d, h, wall, dome?} closed with domed ends; bell {d_in, d_throat, d_exit, h, wall} a nozzle, exit at z = 0; box {size [x,y,z], wall?} with a wall open at the top; plate {outline [[x,y],…] or d, h, holes? [[x,y,d],…]}; pipe {path [[x,y,z],…], d, bore?}; profile {points [[r,z],…]} any turned shape',
            properties: { type: { type: 'string' } },
            required: ['type'],
          },
          at: { ...VEC, description: 'Where its z = 0 point goes' },
          axis: { ...VEC, description: 'Where its Z axis points; up when left out' },
          turn: { type: 'number', description: 'Degrees about its own axis' },
          ring: RING,
          row: { type: ['object', 'null'], description: 'n copies in a line: {n, step [x,y,z]}' },
          max_mass_g: { type: 'number', description: 'The most one piece may weigh' },
          material: { type: 'string' },
          builder: { type: ['string', 'null'], description: 'Name of the teammate who builds it' },
        },
        ['id'],
      ),
      interfaces: item(
        'Interfaces to add or change',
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

/** The lead writes, everybody reads, and whoever builds asks. */
export const sketchTools = (lead: boolean, has: boolean): ToolSpec[] =>
  lead ? [WRITE, ...(has ? [PROPOSE, READ] : [])] : has ? [READ, ASK] : [];

export const SKETCH_PRESENCE: Record<string, ['working' | 'reading', string]> = {
  write_sketch: ['working', 'draws the sketch'],
  propose_sketch: ['working', 'shows you the sketch'],
  read_sketch: ['reading', 'reads the sketch'],
  ask_sketch_change: ['working', 'asks for a change to the sketch'],
};

const kg = (g: number) => (g >= 1000 ? `${+(g / 1000).toFixed(2)} kg` : `${+g.toFixed(1)} g`);
const nameOf = (d: SketchData, id: string) => String(d.slots.find((s) => s.id === id)?.name ?? id);
const STATUS: Record<SketchStatus, string> = {
  draft: 'a draft, not shown to the person yet',
  waiting: 'waiting for the person to approve it',
  approved: 'approved: build to it',
  changes: 'the person wants changes',
};

/** One slot with everything its builder needs to know, as read_sketch gives it. */
export function profile(d: SketchData, id: string): string {
  const s = d.slots.find((x) => x.id === id);
  if (!s) return `There is no slot "${id}".`;
  const joints = d.interfaces.filter((i) => pairOf(i).includes(id));
  return [
    `## ${nameOf(d, id)} (${id})`,
    JSON.stringify(without(s, 'id', 'name')),
    ...joints.map((i) => {
      const other = pairOf(i).find((x) => x !== id) ?? '';
      return `- shares ${i.id} with ${nameOf(d, other)} (${other}): ${JSON.stringify(without(i, 'id', 'between'))}`;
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

const line = (d: SketchData, s: SketchItem) =>
  `- ${s.id}: ${nameOf(d, s.id)}${s.in ? `, in ${String(s.in)}` : ''}${typeof s.max_mass_g === 'number' ? `, at most ${kg(s.max_mass_g)}` : ''}, built by ${typeof s.builder === 'string' && s.builder ? s.builder : 'nobody yet'}`;

/** The sketch in a teammate's prompt: where it stands, and the profile of what it builds. */
export function sketchPrompt(s: SketchVersion, bot: { name: string; isMain: boolean }): string {
  const mine = s.data.slots.filter((x) => x.builder === bot.name).slice(0, 12);
  return `

# The sketch: ${s.data.title}, version ${s.version} (${STATUS[s.status]})
${s.summary.slots} slots, ${s.summary.interfaces} interfaces, at most ${kg(s.summary.mass_g)}, ${s.summary.size_mm.map((v) => Math.round(v)).join(' × ')} mm. Last change: ${s.why || 'drawn'}${
    s.summary.checks_failed
      ? `\n${s.summary.checks_failed} of its checks fail: ${s.summary.failed
          .slice(0, 6)
          .map((f) => `${f.title} (${f.detail})`)
          .join('; ')}`
      : ''
  }${
    bot.isMain
      ? '\nYou alone change it (write_sketch). When a teammate asks for a change, judge it by what it does to the neighbours.'
      : `\nYour parts go into slots of this sketch. Stay inside your slot's space and mass and keep its interfaces exactly; what you cannot keep, ask for with ask_sketch_change.${
          mine.length ? `\n${mine.map((x) => profile(s.data, x.id)).join('\n')}` : ''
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
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/** Items as the model sent them; the reason when one has no usable id. */
function items(v: unknown, what: string): SketchItem[] | string {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return `${what} is a list.`;
  for (const x of v as Json[])
    if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !ID.test(x.id))
      return `${what}: every entry needs an id of lower case letters, digits, _ or -.`;
  return v as SketchItem[];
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
      const slots = items(input.slots, 'slots');
      const joints = items(input.interfaces, 'interfaces');
      if (typeof slots === 'string') return no(slots);
      if (typeof joints === 'string') return no(joints);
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
          ...failed,
          sum.checks_failed
            ? 'Correct what fails, then propose it.'
            : s.status === 'approved'
              ? `A small change: the person's approval still stands.${told.length ? ` Told: ${told.map((b) => b.name).join(', ')}.` : ''}`
              : `The person has to see it (${big.join('; ')}): propose_sketch.`,
        ].join('\n'),
        ...(told.length && s.status === 'approved' ? { handoff: told.map((b) => b.id) } : {}),
      };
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
      if (ctx.away) {
        await board.decide(chatId, s.version, true, true);
        return {
          text: 'Nobody is here to ask, so this version stands. Say in your report that you decided the sketch, and what you assumed.',
        };
      }
      await board.propose(chatId, s.version);
      await ctx.show(s, typeof input.note === 'string' ? input.note.slice(0, 800) : '');
      return {
        text: 'Shown. Wait for the person: they approve it or say what to change.',
        waiting: true,
      };
    }

    case 'read_sketch': {
      const s = await board.latest(chatId);
      if (!s) return { text: 'There is no sketch in this room.' };
      const ids = strings(input.slots).slice(0, 30);
      return {
        text: [
          `${s.data.title}, version ${s.version} (${STATUS[s.status]}). Units are mm and g, Z points up.`,
          ...(ids.length
            ? ids.map((id) => profile(s.data, id))
            : s.data.slots.map((x) => line(s.data, x))),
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

    default:
      return undefined;
  }
}
