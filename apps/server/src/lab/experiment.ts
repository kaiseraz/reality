import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { mediaTypeOf } from '../artifacts/file-store.ts';
import type { DockerRunner } from '../sandbox/docker-runner.ts';
import { PROVEBENCH_IMAGE } from './provebench.ts';
import { SolverRefused, solveBeams, solveFcc } from './solver.ts';
import type { Buyer } from './buyer.ts';
import { Need, type Item } from './opinions.ts';

/**
 * Experiments a person starts from the lab page: a question, a guess, and the variants to
 * compare. The form is drawn from the recipes the bench itself declares, and what comes back
 * here is values only — never code. The bench runs the recipe, judges it by its own rules, and
 * the bundle is kept on disk beside the other artifacts so the run opens again as it was.
 */

const OLD_IMAGE =
  'The bench image is older than the bench itself, so it has no experiments to offer yet. Build it again: npm run bench:build';

const RECIPES_CODE = `import json, sys
try:
    from provebench.recipes import SPECS
except ImportError:
    print(json.dumps({"error": "${OLD_IMAGE}"}), file=sys.stderr)
    raise SystemExit(3)
print(json.dumps(SPECS))
`;

const RUN_CODE = String.raw`
import json, sys, traceback

try:
    from provebench.recipes import run_recipe, summary_of
except ImportError:
    print(json.dumps({"error": "${OLD_IMAGE}"}), file=sys.stderr)
    raise SystemExit(3)

with open("/input/run.json", encoding="utf-8") as fh:
    payload = json.load(fh)

try:
    scene, result = run_recipe(payload, "/output")
except Exception as e:
    traceback.print_exc()
    print(json.dumps({"error": "%s" % e}), file=sys.stderr)
    raise SystemExit(4)

print(json.dumps(summary_of(scene, result)))
`;

const VALIDATION_CODE = String.raw`
import json, sys

try:
    from provebench.validation import html_of, report
except ImportError:
    print(json.dumps({"error": "${OLD_IMAGE}"}), file=sys.stderr)
    raise SystemExit(3)

with open("/input/runs.json", encoding="utf-8") as fh:
    named = json.load(fh)

scenes = []
for entry in named:
    with open("/input/" + entry["file"], encoding="utf-8") as fh:
        scenes.append((entry["run"], json.load(fh)))

data = report(scenes)
with open("/output/validation.html", "w", encoding="utf-8") as fh:
    fh.write(html_of(data))
print(json.dumps(data))
`;

const VARIANT = z.record(z.string().max(60), z.union([z.string().max(400), z.number(), z.null()]));

const BODY = z
  .object({
    recipe: z.string().min(1).max(60),
    title: z.string().max(160).optional(),
    question: z.string().max(400).optional(),
    hypothesis: z.string().max(400).optional(),
    expect: z.string().max(120).optional(),
    measures: z.string().max(120).optional(),
    unit: z.string().max(24).optional(),
    best: z.enum(['max', 'min']).optional(),
    description: z.string().max(600).optional(),
    variants: z.array(VARIANT).min(1).max(24),
  })
  .strict();

export interface ExperimentRun {
  id: string;
  title: string;
  question: string;
  recipe: string;
  createdAt: string;
  files: string[];
  summary: Record<string, unknown>;
}

interface Deps {
  runner: Pick<DockerRunner, 'run' | 'imageExists'>;
  dir: string;
  /** Finds a second program for what a run is missing. Absent, a run has no second opinion. */
  buyer?: Pick<Buyer, 'opinions' | 'needs' | 'list' | 'buying'>;
}

/** Recipes the bench cannot answer alone: a solver runs first and its numbers go in. */
type Solver = 'gpaw' | 'fem';

function solverOf(recipes: unknown, id: string): Solver | undefined {
  const spec = (recipes as Record<string, { solver?: string } | undefined>)?.[id];
  const named = spec?.solver;
  return named === 'gpaw' || named === 'fem' ? named : undefined;
}

/** What the recipe would like to hear from a second program, with the exam it sets for it. */
function needOf(recipes: unknown, id: string): Need | undefined {
  const spec = (recipes as Record<string, { second_opinion_on?: unknown } | undefined>)?.[id];
  const need = Need.safeParse(spec?.second_opinion_on);
  return need.success ? need.data : undefined;
}

const RUN_LIMITS = { timeoutMs: 240_000, memoryMb: 3072, cpus: 2 };
const PAGE_LIMITS = { timeoutMs: 120_000, memoryMb: 1024, cpus: 1 };
/** The newest runs the page is built from: enough to say something, few enough to stay quick. */
const PAGE_RUNS = 20;
/**
 * The page as it was last built, per person. Reading it back costs a container, so the build
 * itself is what is kept, not its result: the page and its numbers are asked for together, and
 * two requests one after the other must not start two containers.
 */
const pages = new Map<string, { at: number; built: Promise<BuiltPage> }>();
const PAGE_TTL = 30_000;
/** One run at a time per person: a bench run costs real seconds of the machine. */
const busy = new Set<string>();

export function registerLabExperimentRoutes(app: FastifyInstance, deps: Deps) {
  let recipes: Promise<unknown> | undefined;

  /** The recipes, as the bench declares them; undefined if the bench could not be asked. */
  const specs = async (): Promise<unknown> => {
    try {
      return await recipes;
    } catch {
      return undefined;
    }
  };

  /** What the bench can be asked, as the bench itself declares it: the form is drawn from this. */
  app.get('/api/lab/experiments/recipes', async (_req, reply) => {
    recipes ??= askRecipes(deps);
    try {
      return await recipes;
    } catch (e) {
      recipes = undefined; // the image may come back; do not cache a failure
      return reply.code(503).send({ error: 'no_bench', message: String((e as Error).message) });
    }
  });

  /**
   * The validation page, read out of the runs that are already on disk. Every house that sells
   * simulation writes one of these by hand, once, for the solver as a whole. This one is a
   * report of what the bench actually did, so it is only ever as good as the runs behind it.
   */
  app.get('/api/lab/validation', async (req, reply) => {
    try {
      // The page is only true of the runs that are there now, so no copy of it may be kept.
      void reply.header('cache-control', 'no-store');
      return (await validation(deps, who(req))).data;
    } catch (e) {
      return reply.code(503).send({ error: 'no_bench', message: String((e as Error).message) });
    }
  });

  app.get('/api/lab/validation.html', async (req, reply) => {
    try {
      const page = await validation(deps, who(req));
      return (
        reply
          .header('content-type', 'text/html; charset=utf-8')
          .header('x-content-type-options', 'nosniff')
          // The page carries its own style and nothing else; no script of any origin may run in it.
          .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'")
          .send(page.html)
      );
    } catch (e) {
      return reply.code(503).send({ error: 'no_bench', message: String((e as Error).message) });
    }
  });

  /** Which programs may speak here besides the bench's own, and what nobody can answer yet. */
  app.get('/api/lab/programs', async (req) => ({
    buying: deps.buyer?.buying ?? false,
    needs: (await deps.buyer?.needs(ownerOf(who(req)))) ?? [],
    offers: (await deps.buyer?.list(ownerOf(who(req)))) ?? [],
  }));

  app.get('/api/lab/experiments', async (req) => list(deps.dir, who(req)));

  app.post('/api/lab/experiments', async (req, reply) => {
    const asked = BODY.safeParse(req.body);
    if (!asked.success) {
      // Said here rather than left to the app, so the reason is the field that was wrong.
      const first = asked.error.issues[0];
      return reply.code(400).send({
        error: 'bad_request',
        message: `${first?.path.join('.') || 'body'}: ${first?.message}`,
      });
    }
    const body = asked.data;
    const me = who(req);
    if (busy.has(me)) return reply.code(429).send({ error: 'already_running' });
    busy.add(me);
    try {
      recipes ??= askRecipes(deps);
      const spec = await specs();
      const run = await start(
        deps,
        me,
        body,
        solverOf(spec, body.recipe),
        needOf(spec, body.recipe),
      );
      pages.delete(me);
      return run.ok ? run.run : reply.code(422).send({ error: 'refused', message: run.error });
    } finally {
      busy.delete(me);
    }
  });

  app.get('/api/lab/experiments/:id/:name', async (req, reply) => {
    const asked = z.object({ id: z.uuid(), name: z.string().max(80) }).safeParse(req.params);
    const run = asked.success ? await meta(deps.dir, asked.data.id) : undefined;
    const { id, name } = asked.success ? asked.data : { id: '', name: '' };
    // Only a file the run itself wrote is served, so a name can never leave the folder.
    if (!run || run.by !== who(req) || !run.files.includes(name)) {
      return reply.code(404).send({ error: 'not_found' });
    }
    return reply
      .header('content-type', mediaTypeOf(name))
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, max-age=60')
      .send(createReadStream(join(deps.dir, id, name)));
  });

  app.delete('/api/lab/experiments/:id', async (req, reply) => {
    const asked = z.object({ id: z.uuid() }).safeParse(req.params);
    const run = asked.success ? await meta(deps.dir, asked.data.id) : undefined;
    if (!asked.success || !run || run.by !== who(req)) {
      return reply.code(404).send({ error: 'not_found' });
    }
    await rm(join(deps.dir, asked.data.id), { recursive: true, force: true });
    pages.delete(who(req));
    return { deleted: asked.data.id };
  });
}

const EVERYONE = 'everyone';
const who = (req: { user?: { id: string } | null }): string => req.user?.id ?? EVERYONE;
/** The same person as the instruments know them: nobody in particular, when nobody signs in. */
const ownerOf = (by: string): string | null => (by === EVERYONE ? null : by);

/** One thing to compute, reduced to the inputs the need names. */
function asItem(row: object, need: Need): Item {
  const all = row as Record<string, string | number>;
  return Object.fromEntries(
    Object.keys(need.inputs).flatMap((k) => (all[k] === undefined ? [] : [[k, all[k]]])),
  ) as Item;
}

interface Stored extends ExperimentRun {
  by: string;
}

async function meta(dir: string, id: string): Promise<Stored | undefined> {
  try {
    return JSON.parse(await readFile(join(dir, id, 'run.json'), 'utf8')) as Stored;
  } catch {
    return undefined;
  }
}

async function list(dir: string, by: string): Promise<ExperimentRun[]> {
  let ids: string[];
  try {
    ids = (await readdir(dir, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return []; // nothing has been asked here yet
  }
  const runs: ExperimentRun[] = [];
  for (const id of ids) {
    const m = await meta(dir, id);
    // Whose run it is stays on disk and never goes out with it.
    if (m && m.by === by) {
      runs.push({
        id: m.id,
        title: m.title,
        question: m.question,
        recipe: m.recipe,
        createdAt: m.createdAt,
        files: m.files,
        summary: m.summary,
      });
    }
  }
  return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function askRecipes(deps: Deps): Promise<unknown> {
  return deps.runner
    .run({ code: RECIPES_CODE, image: PROVEBENCH_IMAGE, limits: { timeoutMs: 120_000 } })
    .then(async (r) => {
      await r.cleanup();
      if (r.status !== 'succeeded') throw new Error(reason(r.stderr, r.status));
      return JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '{}') as unknown;
    });
}

/**
 * Build the validation page from the runs this person has kept. The bench reads its own saved
 * scenes back: no number is recomputed here, and nothing that was not already judged can appear.
 */
function validation(deps: Deps, by: string): Promise<BuiltPage> {
  const fresh = pages.get(by);
  if (fresh && Date.now() - fresh.at < PAGE_TTL) return fresh.built;
  const built = buildPage(deps, by);
  pages.set(by, { at: Date.now(), built });
  // A build that failed is not worth keeping: the next ask tries again.
  built.catch(() => pages.delete(by));
  return built;
}

interface BuiltPage {
  data: unknown;
  html: string;
}

async function buildPage(deps: Deps, by: string): Promise<BuiltPage> {
  const runs = (await list(deps.dir, by))
    .filter((r) => r.files.includes('scene.json'))
    .slice(0, PAGE_RUNS);
  // One folder per person, named so that no user id of theirs is ever a path on disk.
  const key = createHash('sha256').update(by).digest('hex').slice(0, 32);
  const at = join(deps.dir, '.pages', key);
  await mkdir(at, { recursive: true });
  const named = runs.map((r, i) => ({ file: `scene-${i + 1}.json`, run: r.id, title: r.title }));
  const listing = join(at, 'runs.json');
  await writeFile(listing, JSON.stringify(named), 'utf8');
  const result = await deps.runner.run({
    code: VALIDATION_CODE,
    inputs: [
      { name: 'runs.json', hostPath: listing },
      ...runs.map((r, i) => ({
        name: `scene-${i + 1}.json`,
        hostPath: join(deps.dir, r.id, 'scene.json'),
      })),
    ],
    image: PROVEBENCH_IMAGE,
    limits: PAGE_LIMITS,
  });
  try {
    if (result.status !== 'succeeded') throw new Error(reason(result.stderr, result.status));
    const page = result.outputs.find((o) => o.name === 'validation.html');
    if (!page) throw new Error('The bench wrote no page.');
    return { data: parse(result.stdout) ?? {}, html: await readFile(page.path, 'utf8') };
  } finally {
    await result.cleanup();
  }
}

async function start(
  deps: Deps,
  by: string,
  body: z.infer<typeof BODY>,
  solver?: Solver,
  need?: Need,
): Promise<{ ok: true; run: ExperimentRun } | { ok: false; error: string }> {
  const id = randomUUID();
  const dir = join(deps.dir, id);
  await mkdir(dir, { recursive: true });
  let handed: unknown = body;
  if (solver) {
    // The physics is solved first, in the solver's own image; the bench then judges the numbers.
    const keep = async (name: string, text: string) => {
      const at = join(dir, name);
      await writeFile(at, text, 'utf8');
      return at;
    };
    try {
      const names = body.variants.map((v) => String(v.name ?? '').trim());
      // The physics first. Then the run says what it would like a second program on, and the
      // buyer finds whoever may speak. No recipe names a program, and none is named here.
      const solved: { variant: string }[] =
        solver === 'gpaw'
          ? await solveFcc(deps.runner, names, keep)
          : await solveBeams(deps.runner, body.variants, keep);
      // A second program is told what the first one was asked, and never what it answered.
      const items = need ? solved.map((row) => asItem(row, need)) : [];
      const { seconds, gate } =
        need && deps.buyer
          ? await deps.buyer.opinions(ownerOf(by), need, items)
          : { seconds: [], gate: [] };
      // What happened at the gate travels with the run: a program that failed a known case is
      // the most interesting thing on the page, and it must not vanish because it was skipped.
      if (gate.length) await keep('gate.json', JSON.stringify(gate, null, 2));
      const second = new Map(solved.map((row, n) => [row.variant, seconds[n] ?? []]));
      // The bench's own form takes no lists, so nobody can type a second opinion in.
      handed = {
        ...body,
        variants: body.variants.map((v) => {
          const name = String(v.name ?? '').trim();
          const also = second.get(name) ?? [];
          return {
            ...v,
            ...(solved.find((row) => row.variant === name) ?? {}),
            ...(also.length ? { second: also } : {}),
          };
        }),
      };
    } catch (e) {
      await rm(dir, { recursive: true, force: true });
      if (e instanceof SolverRefused) return { ok: false, error: e.message };
      throw e;
    }
  }
  const payload = join(dir, 'run.input.json');
  await writeFile(payload, JSON.stringify(handed), 'utf8');
  const result = await deps.runner.run({
    code: RUN_CODE,
    inputs: [{ name: 'run.json', hostPath: payload }],
    image: PROVEBENCH_IMAGE,
    limits: RUN_LIMITS,
  });
  try {
    if (result.status !== 'succeeded') {
      await rm(dir, { recursive: true, force: true });
      return { ok: false, error: reason(result.stderr, result.status) };
    }
    const files: string[] = [];
    for (const out of result.outputs) {
      await copyFile(out.path, join(dir, out.name));
      files.push(out.name);
    }
    if (!files.includes('scene.json')) {
      await rm(dir, { recursive: true, force: true });
      return { ok: false, error: 'The bench wrote no scene.' };
    }
    const summary = (parse(result.stdout) ?? {}) as Record<string, unknown>;
    const run: ExperimentRun = {
      id,
      title: String(summary.title ?? body.title ?? body.question ?? 'An experiment'),
      question: String(summary.question ?? body.question ?? ''),
      recipe: body.recipe,
      createdAt: new Date().toISOString(),
      files,
      summary,
    };
    await writeFile(join(dir, 'run.json'), JSON.stringify({ ...run, by }), 'utf8');
    return { ok: true, run };
  } finally {
    await result.cleanup();
  }
}

/** The reason the bench prints as JSON on its last line, or the tail of what it said. */
function reason(stderr: string, status: string): string {
  for (const line of stderr.trim().split('\n').slice(-4).reverse()) {
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && 'error' in parsed) {
        return String((parsed as { error: unknown }).error);
      }
    } catch {
      // Not the line with the reason on it.
    }
  }
  const tail = stderr.trim().split('\n').slice(-2).join(' ').slice(0, 300);
  return `The bench ${status} while running this experiment${tail ? `: ${tail}` : '.'}`;
}

function parse(stdout: string): unknown {
  try {
    return JSON.parse(stdout.trim().split('\n').at(-1) ?? '');
  } catch {
    return undefined;
  }
}
