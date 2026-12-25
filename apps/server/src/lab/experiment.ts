import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { RecipeSpec } from '@reality/schemas';
import { z } from 'zod';
import { mediaTypeOf } from '../artifacts/file-store.ts';
import type { DockerRunner } from '../sandbox/docker-runner.ts';
import { PROVEBENCH_IMAGE } from './provebench.ts';
import type { Buyer, GateEntry } from './buyer.ts';
import { Need, type Item } from './opinions.ts';
import { itemsOf, type QuestionDesk } from './question.ts';

/**
 * Experiments a person starts from the lab page: a question, a guess, and the variants to
 * compare. The form is drawn from the recipes the bench itself declares, and what comes back
 * here is values only — never code. The bench runs the recipe, judges it by its own rules, and
 * the bundle is kept on disk beside the other artifacts so the run opens again as it was.
 *
 * Bots run the same experiments from a chat, through the same Bench, by the same rules.
 *
 * What the bench ships are examples. A question none of them fits gets an experiment of its own
 * (question.ts), which is listed, filled in and run like the others.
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

const ITEMS_CODE = String.raw`
import json, sys

try:
    from provebench.recipes import items_of
except ImportError:
    print(json.dumps({"error": "${OLD_IMAGE}"}), file=sys.stderr)
    raise SystemExit(3)

with open("/input/run.json", encoding="utf-8") as fh:
    payload = json.load(fh)

try:
    print(json.dumps(items_of(payload)))
except Exception as e:
    print(json.dumps({"error": "%s" % e}), file=sys.stderr)
    raise SystemExit(4)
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
  runner: Pick<DockerRunner, 'run'>;
  dir: string;
  /** Finds the programs that compute what a run needs. Absent, only arithmetic can be run. */
  buyer?: Pick<Buyer, 'voices' | 'needs' | 'list' | 'buying'>;
  /** Turns questions nobody foresaw into experiments. */
  questions?: Pick<QuestionDesk, 'ask' | 'specs' | 'needs' | 'plan' | 'forget' | 'open'>;
}

/** Every quantity the shipped recipes set an exam for. */
export const needsOf = (recipes: unknown): Need[] =>
  Object.keys((recipes as object | undefined) ?? {}).flatMap((id) => needOf(recipes, id) ?? []);

/** What the recipe needs computed before it can judge, with the exam it sets for whoever does it. */
function needOf(recipes: unknown, id: string): Need | undefined {
  const spec = (recipes as Record<string, { computes?: unknown } | undefined>)?.[id];
  const need = Need.safeParse(spec?.computes);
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

/** How long a bot waits for the bench while the same person's other run is on it. */
const BENCH_WAIT_MS = 10 * 60_000;

export type BenchAnswer =
  { ok: true; run: ExperimentRun; gate: GateEntry[] } | { ok: false; error: string };

/** The bench as the lab page and the bots use it: what it can be asked, and one run at a time. */
export class Bench {
  private recipes: Promise<unknown> | undefined;
  private readonly deps: Deps;
  constructor(deps: Deps) {
    this.deps = deps;
  }

  /** The recipes the bench ships, as it declares them. */
  async shipped(): Promise<object> {
    this.recipes ??= askRecipes(this.deps);
    try {
      return (await this.recipes) as object;
    } catch (e) {
      this.recipes = undefined; // the image may come back; do not cache a failure
      throw e;
    }
  }

  /** Everything this person can run: their own questions and what ships. */
  async specs(ownerId: string | null): Promise<Record<string, RecipeSpec>> {
    return {
      ...(await this.deps.questions?.specs(ownerId)),
      ...((await this.shipped()) as Record<string, RecipeSpec>),
    };
  }

  /** Every quantity there is an exam for already, so none is planned twice. */
  async known(ownerId: string | null): Promise<Need[]> {
    const shipped = await this.shipped().catch(() => undefined);
    return [...needsOf(shipped), ...((await this.deps.questions?.needs(ownerId)) ?? [])];
  }

  /** Runs one experiment now; undefined when another of this person's is on the bench. */
  async run(ownerId: string | null, body: z.infer<typeof BODY>): Promise<BenchAnswer | undefined> {
    const me = ownerId ?? EVERYONE;
    if (busy.has(me)) return undefined;
    busy.add(me);
    try {
      const need = needOf(await this.shipped().catch(() => undefined), body.recipe);
      const run = await start(this.deps, me, body, need);
      pages.delete(me);
      return run;
    } finally {
      busy.delete(me);
    }
  }

  /** The same, for a bot: it waits for its turn, and what it sends is checked like a form. */
  async runFor(ownerId: string | null, raw: unknown, pauseMs = 2000): Promise<BenchAnswer> {
    const body = BODY.safeParse(raw);
    if (!body.success)
      return {
        ok: false,
        error: body.error.issues
          .slice(0, 5)
          .map((i) => `${i.path.join('.') || 'input'}: ${i.message}`)
          .join('; '),
      };
    for (const until = Date.now() + BENCH_WAIT_MS; ;) {
      const got = await this.run(ownerId, body.data);
      if (got) return got;
      if (Date.now() > until)
        return { ok: false, error: 'The bench is busy with another run. Try again later.' };
      await new Promise((r) => setTimeout(r, pauseMs));
    }
  }
}

export function registerLabExperimentRoutes(app: FastifyInstance, deps: Deps & { bench?: Bench }) {
  const bench = deps.bench ?? new Bench(deps);

  /** What the bench can be asked, as the bench itself declares it: the form is drawn from this. */
  app.get('/api/lab/experiments/recipes', async (req, reply) => {
    try {
      return await bench.specs(ownerOf(who(req)));
    } catch (e) {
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

  /** A question in a person's own words, made into an experiment they can look over and run. */
  app.post('/api/lab/questions', async (req, reply) => {
    const asked = z.object({ question: z.string().trim().min(8).max(1000) }).safeParse(req.body);
    if (!asked.success)
      return reply.code(400).send({
        error: 'bad_request',
        message: 'Write the question out, in at most 1000 letters.',
      });
    if (!deps.questions)
      return reply.code(503).send({ error: 'no_bench', message: 'There is no bench here to ask.' });
    const me = who(req);
    if (busy.has(me)) return reply.code(429).send({ error: 'already_running' });
    busy.add(me);
    try {
      const known = await bench.known(ownerOf(me));
      const got = await deps.questions.ask(ownerOf(me), asked.data.question, known);
      return got.ok ? got.spec : reply.code(422).send({ error: 'refused', message: got.reason });
    } catch (e) {
      return reply.code(502).send({
        error: 'no_model',
        message: `The model gave no plan: ${(e as Error).message.slice(0, 300)}`,
      });
    } finally {
      busy.delete(me);
    }
  });

  app.delete('/api/lab/questions/:id', async (req, reply) => {
    const { id } = z.object({ id: z.string().max(60) }).parse(req.params);
    return (await deps.questions?.forget(ownerOf(who(req)), id))
      ? { deleted: id }
      : reply.code(404).send({ error: 'not_found' });
  });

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
    const run = await bench.run(ownerOf(who(req)), asked.data);
    if (!run) return reply.code(429).send({ error: 'already_running' });
    return run.ok ? run.run : reply.code(422).send({ error: 'refused', message: run.error });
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
  need?: Need,
): Promise<BenchAnswer> {
  let spoke: GateEntry[] = [];
  const id = randomUUID();
  const dir = join(deps.dir, id);
  await mkdir(dir, { recursive: true });
  let handed: unknown = body;
  const plan = await deps.questions?.plan(ownerOf(by), body.recipe);
  need = plan?.need ?? need;
  if (need) {
    // The physics is computed first, by whoever may; the bench then judges the numbers.
    const refuse = async (error: string) => {
      await rm(dir, { recursive: true, force: true });
      return { ok: false as const, error };
    };
    try {
      if (!deps.buyer) return await refuse('There is no program here that could compute this.');
      // The recipe says what each variant is in numbers, and refuses one it could not judge,
      // before anybody spends minutes on it.
      const own = plan ? itemsOf(plan, body.variants) : undefined;
      if (own && 'error' in own) return await refuse(own.error);
      const asked = own
        ? { items: own.rows.map((r) => r.params) }
        : await askItems(deps, dir, body);
      if ('error' in asked) return await refuse(asked.error);
      const { voices, gate, why } = await deps.buyer.voices(ownerOf(by), need, asked.items);
      spoke = gate;
      // What happened at the gate travels with the run: a program that failed a known case is
      // the most interesting thing on the page, and it must not vanish because it was skipped.
      if (gate.length)
        await writeFile(join(dir, 'gate.json'), JSON.stringify(gate, null, 2), 'utf8');
      if (why) return await refuse(why);
      // The bench's own form takes no lists, so nobody can type an answer in.
      handed =
        plan && own
          ? {
              ...body,
              recipe: 'asked',
              asked: {
                field: plan.field,
                about: plan.about,
                measures: plan.measures,
                unit: plan.need.unit,
                best: plan.best,
                question: plan.question,
                hypothesis: plan.hypothesis,
                ...(plan.theory ? { theory: plan.theory } : {}),
                exams: gate.filter((g) => g.ok).map(({ name, cases }) => ({ name, cases })),
              },
              variants: own.rows.map((r, n) => ({ ...r, voices: voices[n] })),
            }
          : { ...body, variants: body.variants.map((v, n) => ({ ...v, voices: voices[n] })) };
    } catch (e) {
      await rm(dir, { recursive: true, force: true });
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
    return { ok: true, run, gate: spoke };
  } finally {
    await result.cleanup();
  }
}

/** Every variant as the numbers a program is given, worked out and checked by the recipe itself. */
async function askItems(
  deps: Deps,
  dir: string,
  body: z.infer<typeof BODY>,
): Promise<{ items: Item[] } | { error: string }> {
  const hostPath = join(dir, 'asked.json');
  await writeFile(hostPath, JSON.stringify(body), 'utf8');
  const result = await deps.runner.run({
    code: ITEMS_CODE,
    inputs: [{ name: 'run.json', hostPath }],
    image: PROVEBENCH_IMAGE,
    limits: PAGE_LIMITS,
  });
  try {
    if (result.status !== 'succeeded') return { error: reason(result.stderr, result.status) };
    const items = z
      .array(z.record(z.string(), z.union([z.string(), z.number()])))
      .safeParse(parse(result.stdout));
    if (!items.success || items.data.length !== body.variants.length)
      return { error: 'The bench did not say what to compute.' };
    return { items: items.data };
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
