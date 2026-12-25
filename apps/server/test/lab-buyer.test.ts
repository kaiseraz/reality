import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate.ts';
import { Buyer, type Attempt, type Step, type Supplier } from '../src/lab/buyer.ts';
import { ModelSupplier } from '../src/lab/buyer-model.ts';
import { imageTag, Instruments } from '../src/lab/instruments.ts';
import { Need, type Item } from '../src/lab/opinions.ts';
import type { ShelfItem } from '../src/lab/recorded.ts';
import type { RunRequest, RunResult } from '../src/sandbox/docker-runner.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

/** Twice x is the known answer, so a program is right when it doubles. */
const NEED = Need.parse({
  quantity: 'twice_x',
  unit: 'mm',
  asks: 'twice the number it is given, for a test',
  inputs: { x: 'the number' },
  proofs: [1, 2, 3].map((x) => ({
    name: `twice ${x}`,
    input: { x },
    expect: 2 * x,
    tolerance_pct: 1,
    source: 'arithmetic',
  })),
});
const SCRIPT = '# drives the program and reads what it computed, for a test';
const item = (over: Partial<ShelfItem> = {}): ShelfItem => ({
  quantity: 'twice_x',
  id: 'doubler',
  name: 'Doubler',
  packages: ['doubler'],
  image: 'reality-instrument-doubler:dev',
  purpose: 'Doubles numbers for a test.',
  basis: 'doubling by its own method',
  fitted_to: '',
  program: SCRIPT,
  ...over,
});

type Says = (x: number) => number | undefined;

/** Docker as far as the buyer sees it: images that exist, and what the program in each says. */
function world(programs: Record<string, Says>, alone: Says = () => undefined) {
  const calls: { image: string; items: Item[] }[] = [];
  const docker: string[][] = [];
  const removed = new Set<string>();
  const here = (image: string) => image in programs && !removed.has(image);
  const runner = {
    imageExists: async (image: string) => here(image),
    async run(req: RunRequest): Promise<RunResult> {
      // Before the first import, or the program has already started a thread for every core.
      expect(req.code.startsWith('import os\nfor _v in ("OMP_NUM_THREADS"')).toBe(true);
      const line = req.code.split('\n').find((l) => l.startsWith('P = json.loads('))!;
      const params = JSON.parse(JSON.parse(line.slice('P = json.loads('.length, -1)) as string) as {
        inputs: { items: Item[] };
      };
      const { items } = params.inputs;
      calls.push({ image: req.image ?? '', items });
      const says = req.image ? programs[req.image]! : alone;
      const answers = items.flatMap((it) => {
        const value = says(Number(it.x));
        return value === undefined ? [] : [{ variant: it.variant, value, version: '1.0' }];
      });
      const dir = await mkdtemp(join(tmpdir(), 'buyer-'));
      const path = join(dir, 'summary.json');
      await writeFile(path, JSON.stringify({ answers }));
      return {
        status: 'succeeded',
        stdout: '',
        stderr: '',
        outputs: [{ name: 'summary.json', path, sizeBytes: 1 }],
        cleanup: () => rm(dir, { recursive: true, force: true }),
      } as unknown as RunResult;
    },
  };
  const cli = async (args: string[]) => {
    docker.push(args);
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
    if (args[0] === 'build') {
      const tag = args[args.indexOf('-t') + 1]!;
      if (!(tag in programs)) return { code: 1, stdout: '', stderr: 'E: Unable to locate package' };
      removed.delete(tag);
      return ok('');
    }
    if (args[0] === 'images') return ok(Object.keys(programs).filter(here).join('\n'));
    if (args[0] === 'image' && args[1] === 'rm') {
      removed.add(args.at(-1)!);
      return ok('');
    }
    if (args[0] === 'image')
      return ok(args.includes('{{.Id}}') ? `id-${args.at(-1)}` : `id-${args.at(-1)} 1000000000`);
    return ok('');
  };
  return { runner, cli, calls, docker, removed };
}

let pool: pg.Pool;
beforeAll(async () => {
  await resetTestDatabase();
  pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
  await migrate(pool);
});
afterAll(async () => pool.end());
beforeEach(async () => {
  await pool.query('TRUNCATE instruments, instrument_needs, instrument_offers CASCADE');
});

function buyerIn(
  w: ReturnType<typeof world>,
  shelf: ShelfItem[],
  live?: Supplier,
  budgetBytes?: number,
) {
  const instruments = new Instruments({
    pool,
    sandbox: {} as never,
    dockerBin: 'docker',
    docker: w.cli,
    ...(budgetBytes ? { budgetBytes } : {}),
  });
  return {
    instruments,
    buyer: new Buyer({ pool, instruments, runner: w.runner, shelf, ...(live ? { live } : {}) }),
  };
}

const IMG = 'reality-instrument-doubler:dev';

describe('the buyer', () => {
  it('finds a program, examines it, and only then asks it the run’s question', async () => {
    const w = world({ [IMG]: (x) => 2 * x * 1.002 });
    const { buyer } = buyerIn(w, [item()]);
    const got = await buyer.voices(null, NEED, [{ x: 10 }, { x: 20 }]);
    expect(got.voices.map((s) => s[0]?.value)).toEqual([20.04, 40.08]);
    expect(got.gate).toMatchObject([{ id: 'doubler', ok: true }]);
    expect(got.gate[0]?.cases).toHaveLength(3);
    // The exam in the program and without it, then the job.
    expect(w.calls.map((c) => c.image)).toEqual([IMG, '', IMG]);
    // Neither the exam nor the job says which it is, and the known answers are never sent.
    expect(w.calls[0]?.items).toEqual([1, 2, 3].map((x, n) => ({ x, variant: `case-${n + 1}` })));
    expect(await buyer.needs(null)).toMatchObject([
      { quantity: 'twice_x', status: 'open', note: 'Only Doubler answers it.' },
    ]);
  });

  it('examines once per build and script, not once per run', async () => {
    const w = world({ [IMG]: (x) => 2 * x });
    const { buyer } = buyerIn(w, [item()]);
    await buyer.voices(null, NEED, [{ x: 10 }]);
    await buyer.voices(null, NEED, [{ x: 10 }]);
    expect(w.calls).toHaveLength(4);
    // The script on the shelf changed: what passed before is not what would run now.
    const { buyer: later } = buyerIn(w, [item({ program: `${SCRIPT} better` })]);
    await later.voices(null, NEED, [{ x: 10 }]);
    expect(w.calls).toHaveLength(7);
    expect((await later.list(null))[0]?.runs).toBe(3);
  });

  it('refuses one that is right twice and wrong once', async () => {
    const w = world({ [IMG]: (x) => (x === 3 ? 7 : 2 * x) });
    const { buyer } = buyerIn(w, [item()]);
    const got = await buyer.voices(null, NEED, [{ x: 10 }]);
    expect(got.voices).toEqual([[]]);
    expect(got.gate[0]?.ok).toBe(false);
    expect(got.gate[0]?.why).toContain('missed twice 3 by 16.67%');
    expect(await buyer.needs(null)).toMatchObject([{ status: 'open' }]);
    // A miss stands: it is not asked again until it is another build or another script.
    const before = w.calls.length;
    await buyer.voices(null, NEED, [{ x: 10 }]);
    expect(w.calls).toHaveLength(before);
  });

  it('refuses a script that finds the answers without its program', async () => {
    const w = world({ [IMG]: (x) => 2 * x }, (x) => 2 * x);
    const { buyer } = buyerIn(w, [item()]);
    const got = await buyer.voices(null, NEED, [{ x: 10 }]);
    expect(got.voices).toEqual([[]]);
    expect(got.gate[0]?.why).toContain('works them out itself');
  });

  it('asks again when a program gave no number, but not for ever', async () => {
    const w = world({ [IMG]: () => undefined });
    const { buyer } = buyerIn(w, [item()]);
    for (let run = 0; run < 5; run++) await buyer.voices(null, NEED, [{ x: 10 }]);
    expect(w.calls.filter((c) => c.image === IMG)).toHaveLength(3);
  });

  it('lets no fitted program answer first, and says what it was fitted to', async () => {
    const other = 'reality-instrument-free:dev';
    const w = world({ [IMG]: (x) => 2 * x, [other]: (x) => 2 * x * 1.005 });
    const fitted = item({ fitted_to: 'measured doubles' });
    const { buyer } = buyerIn(w, [fitted]);
    const alone = await buyer.voices(null, NEED, [{ x: 10 }]);
    expect(alone.why).toContain('No program here could compute this');
    expect(alone.why).toContain('counts for nothing');
    const { buyer: later } = buyerIn(w, [
      fitted,
      item({ id: 'freebie', name: 'Free', image: other }),
    ]);
    const both = await later.voices(null, NEED, [{ x: 10 }]);
    expect(both.why).toBe('');
    // The fitted one is nearer on the exam, and still speaks second.
    expect(both.voices[0]?.map((v) => v.program.split(',')[0])).toEqual(['Free', 'Doubler']);
    expect(both.voices[0]?.[1]?.fitted_to).toBe('measured doubles');
    expect(await later.needs(null)).toMatchObject([
      { status: 'open', note: expect.stringContaining('Only Free answers it') },
    ]);
  });

  it('says the exam is probably wrong when strangers agree with each other and not with it', async () => {
    const other = 'reality-instrument-other:dev';
    const second = item({ id: 'other', name: 'Other', image: other });
    const agree = buyerIn(world({ [IMG]: (x) => 3 * x, [other]: (x) => 3.001 * x }), [
      item(),
      second,
    ]);
    expect((await agree.buyer.voices(null, NEED, [{ x: 10 }])).why).toContain(
      'exam itself is probably',
    );
    await pool.query('TRUNCATE instruments, instrument_needs, instrument_offers CASCADE');
    const apart = buyerIn(world({ [IMG]: (x) => 3 * x, [other]: (x) => 5 * x }), [item(), second]);
    expect((await apart.buyer.voices(null, NEED, [{ x: 10 }])).why).not.toContain('exam itself');
  });

  it('lets whoever did best on the exam answer first, and the next when that one goes', async () => {
    const near = 'reality-instrument-near:dev';
    const w = world({ [IMG]: (x) => 2 * x * 1.004, [near]: (x) => 2 * x * 1.001 });
    const { buyer, instruments } = buyerIn(w, [
      item(),
      item({ id: 'nearer', name: 'Nearer', image: near }),
    ]);
    const first = async () =>
      (await buyer.voices(null, NEED, [{ x: 10 }])).voices[0]?.map((v) =>
        Number(v.value.toFixed(6)),
      );
    expect(await first()).toEqual([20.02, 20.08]);
    expect(await buyer.needs(null)).toMatchObject([
      { status: 'met', note: expect.stringContaining('answer it') },
    ]);
    await instruments.withdraw(null, 'nearer');
    expect(await first()).toEqual([20.08]);
    expect(await buyer.needs(null)).toMatchObject([
      { status: 'open', note: expect.stringContaining('withdrawn') },
    ]);
  });

  it('downloads nothing while buying is off, and says what is missing', async () => {
    const w = world({});
    const { buyer } = buyerIn(w, [item()]);
    expect((await buyer.voices(null, NEED, [{ x: 10 }])).voices).toEqual([[]]);
    expect(buyer.buying).toBe(false);
    expect(w.docker.filter((a) => a[0] === 'build')).toEqual([]);
    expect(await buyer.needs(null)).toMatchObject([{ status: 'open', asked: 1 }]);
  });

  it('does not ask a program the person withdrew', async () => {
    const w = world({ [IMG]: (x) => 2 * x });
    const { buyer, instruments } = buyerIn(w, [item()]);
    await buyer.voices(null, NEED, [{ x: 10 }]);
    await instruments.withdraw(null, 'doubler');
    const got = await buyer.voices(null, NEED, [{ x: 10 }]);
    expect(got.voices).toEqual([[]]);
    expect(got.gate[0]?.why).toContain('withdrew');
  });

  it('takes a program a bot brings, after the same exam', async () => {
    const mine = 'reality-instrument-doubler:mine';
    const w = world({ [mine]: (x) => 2 * x });
    const { buyer, instruments } = buyerIn(w, []);
    const { id, name, basis, fitted_to, program } = item();
    const offer = { id, name, basis, fitted_to, program };
    expect(await buyer.offer(null, 'twice_x', offer)).toMatchObject({ ok: false });
    await buyer.voices(null, NEED, [{ x: 10 }]);
    const brief = await buyer.brief(null);
    expect(brief).toContain('twice_x');
    expect(brief).not.toContain('twice 3');
    await instruments.enrol(null, {
      id: 'doubler',
      image: mine,
      packages: ['doubler'],
      purpose: 'x',
    });
    expect(await buyer.offer(null, 'twice_x', offer)).toMatchObject({ ok: true });
    expect((await buyer.voices(null, NEED, [{ x: 10 }])).voices[0]?.[0]?.value).toBe(20);
    expect(await buyer.brief(null)).toContain('Only Doubler answers it');
  });
});

describe('buying, switched on', () => {
  const tagged = (id: string) => imageTag(id, [id]);
  const step = (id: string, over: object = {}): Step => ({
    kind: 'offer',
    id,
    name: id,
    packages: [id],
    purpose: 'Doubles numbers for a test.',
    basis: 'its own method',
    fitted_to: '',
    program: SCRIPT,
    ...over,
  });

  it('learns from each refusal and ends with a program that passed', async () => {
    const w = world({
      [tagged('wrong')]: (x) => 3 * x,
      [tagged('right')]: (x) => 2 * x,
      [tagged('also')]: (x) => 2 * x,
    });
    const heard: Attempt[][] = [];
    const steps = [step('missing'), step('wrong'), step('right'), step('right'), step('also')];
    const live: Supplier = {
      source: 'model',
      async next(_need, history) {
        heard.push([...history]);
        return steps[heard.length - 1] ?? null;
      },
    };
    const { buyer } = buyerIn(w, [], live);
    // Nobody answers yet, so there is nothing to show meanwhile: the run waits for the search.
    const first = await buyer.voices(null, NEED, [{ x: 10 }]);
    expect(first.voices[0]?.map((v) => v.value)).toEqual([20, 20]);
    expect(heard.at(-1)?.map((h) => h.said)).toEqual([
      expect.stringContaining('Unable to locate package'),
      expect.stringContaining('missed twice 1'),
      expect.stringContaining('it hit 3 of 3'),
      expect.stringContaining('cannot second itself'),
    ]);
    expect(await buyer.needs(null)).toMatchObject([
      { status: 'met', note: 'right and also answer it.' },
    ]);
    expect((await buyer.voices(null, NEED, [{ x: 10 }])).voices[0]?.[0]?.value).toBe(20);
    expect(heard).toHaveLength(5);
  });

  it('says so when the search breaks off, and the run is none the worse', async () => {
    const live: Supplier = {
      source: 'model',
      next: async () => {
        throw new Error('no credit left');
      },
    };
    const { buyer } = buyerIn(world({}), [], live);
    await buyer.voices(null, NEED, [{ x: 10 }]);
    await buyer.settled();
    expect(await buyer.needs(null)).toMatchObject([
      { status: 'open', note: expect.stringContaining('The search stopped: no credit left') },
    ]);
  });

  it('makes room by letting the longest unused go, never one it cannot build again', async () => {
    const w = world({
      [IMG]: (x) => 2 * x,
      [tagged('older')]: () => 0,
      [tagged('newer')]: () => 0,
      [tagged('latest')]: () => 0,
    });
    const { instruments } = buyerIn(w, [], undefined, 3e9);
    await instruments.enrol(null, {
      id: 'doubler',
      image: IMG,
      packages: ['doubler'],
      purpose: 'x',
    });
    for (const id of ['older', 'newer', 'latest']) {
      const got = await instruments.fetch(null, 'bot', {
        id,
        packages: [id],
        purpose: 'Fills the disk in a test.',
      });
      expect(got.ok).toBe(true);
    }
    expect([...w.removed]).toEqual([tagged('older')]);
    // The record stays, so it can be built again when somebody asks for it.
    expect((await instruments.get(null, 'older'))?.packages).toEqual(['older']);
  });

  it('builds a program again that was let go for room, before it shops for another', async () => {
    const w = world({ [tagged('right')]: (x) => 2 * x });
    const steps = [step('right')];
    let sold = 0;
    const live: Supplier = {
      source: 'model',
      next: async () => {
        const next = steps.shift() ?? null;
        if (next) sold += 1;
        return next;
      },
    };
    const { buyer } = buyerIn(w, [], live);
    await buyer.voices(null, NEED, [{ x: 10 }]);
    await buyer.settled();
    w.removed.add(tagged('right'));
    const { buyer: off } = buyerIn(w, []);
    await off.voices(null, NEED, [{ x: 10 }]);
    expect(await off.needs(null)).toMatchObject([
      { status: 'open', note: expect.stringContaining('not on this machine any more') },
    ]);
    await buyer.voices(null, NEED, [{ x: 10 }]);
    await buyer.settled();
    expect(sold).toBe(1);
    expect((await buyer.voices(null, NEED, [{ x: 10 }])).voices[0]?.[0]?.value).toBe(20);
  });

  it('asks the model in the need’s words and keeps the exam to itself', async () => {
    const asked: { system: string; user: string }[] = [];
    const replies = [
      { ...step('elk'), action: 'look', program: 'print(run(["elk", "--help"]).stdout) # look' },
      { ...step('elk'), action: 'offer' },
      { ...step('elk'), action: 'give_up' },
    ];
    const supplier = new ModelSupplier({
      call: async (req) => {
        asked.push(req);
        return { value: replies[asked.length - 1] } as never;
      },
    });
    expect(await supplier.next(NEED, [])).toMatchObject({ kind: 'look', id: 'elk' });
    const seen = { id: 'elk', kind: 'look' as const, program: 'x', ok: true, said: 'version 8' };
    expect(await supplier.next(NEED, [seen])).toMatchObject({
      kind: 'offer',
      basis: 'its own method',
    });
    expect(asked[1]?.user).toContain('version 8');
    expect(asked[0]?.user).toContain('twice the number it is given');
    expect(asked[0]?.user).not.toContain('twice 3');
    expect(await supplier.next(NEED, [seen])).toBeNull();
  });
});
