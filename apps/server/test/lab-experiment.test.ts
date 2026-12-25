import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerLabExperimentRoutes } from '../src/lab/experiment.ts';
import type { GateEntry, Voice } from '../src/lab/buyer.ts';
import type { Item, Need } from '../src/lab/opinions.ts';
import type { DockerRunner, RunRequest, RunResult } from '../src/sandbox/docker-runner.ts';

/** What a recipe declares when it would like to hear a second program. */
const need = (
  quantity: string,
  inputs: Record<string, string>,
  input: Record<string, string | number>,
) => ({
  quantity,
  unit: 'x',
  asks: 'a number, for a test of the route',
  inputs,
  proofs: [1, 2, 3].map((n) => ({
    name: `case ${n}`,
    input,
    expect: n,
    tolerance_pct: 1,
    source: 'a test',
  })),
});

const SPECS = {
  table: { id: 'table', title: 'Numbers you already have', fields: [] },
  fcc_dft: {
    id: 'fcc_dft',
    title: 'First principles against the crystal',
    computes: need('lattice_constant_A', { symbol: 'the metal' }, { symbol: 'Al' }),
    fields: [],
  },
};
const PAGE = {
  format: 'provebench.validation/1',
  generated: '2026-12-24T10:00:00Z',
  verdict: '6 of 7 comparisons against a measured or published value land inside both ranges.',
  headline: { cases: 9, against_world: 7, agree: 6, elsewhere: 2 },
  notes: [],
  runs: [],
};
const SUMMARY = {
  title: 'Which alloy resists compression best?',
  question: 'Which alloy resists compression best?',
  leader: 'alloy B',
  candidates: ['alloy B'],
  checks_passed: 6,
  checks_failed: 0,
};

/** A bench that writes what a run leaves behind, and remembers what it was asked. */
function fakeRunner(fail?: { stderr: string }, opts: { refuse?: string } = {}) {
  const calls: RunRequest[] = [];
  const runner: Pick<DockerRunner, 'run'> = {
    async run(req: RunRequest): Promise<RunResult> {
      calls.push(req);
      const dir = await mkdtemp(join(tmpdir(), 'fake-exp-'));
      const isPage = req.code.includes('provebench.validation');
      const isItems = req.code.includes('items_of');
      const quiet = req.code.includes('SPECS') || isItems;
      const bad =
        fail ??
        (isItems && opts.refuse ? { stderr: JSON.stringify({ error: opts.refuse }) } : undefined);
      const names =
        bad || quiet
          ? []
          : isPage
            ? ['validation.html']
            : ['scene.json', 'checks.json', 'cell.cif'];
      for (const name of names)
        await writeFile(
          join(dir, name),
          isPage ? '<!DOCTYPE html><h1>Validation</h1>' : `{"${name}": true}`,
          'utf8',
        );
      const said = isItems
        ? [{ symbol: 'Cu' }]
        : req.code.includes('SPECS')
          ? SPECS
          : isPage
            ? PAGE
            : SUMMARY;
      return {
        runId: 'r1',
        image: req.image ?? 'none',
        exitCode: bad ? 4 : 0,
        status: bad ? 'failed' : 'succeeded',
        stdout: bad ? '' : JSON.stringify(said),
        stderr: bad?.stderr ?? '',
        durationMs: 1,
        outputs: names.map((name) => ({ name, path: join(dir, name), sizeBytes: 12 })),
        outputErrors: [],
        workDir: dir,
        cleanup: () => rm(dir, { recursive: true, force: true }),
      } as RunResult;
    },
  };
  return { runner, calls };
}

const BODY = {
  recipe: 'table',
  question: 'Which alloy resists compression best?',
  hypothesis: 'The second one does',
  variants: [
    { name: 'alloy A', a: 310, b: 308 },
    { name: 'alloy B', a: 366, b: 364 },
  ],
};

describe('an experiment started from the lab page', () => {
  let app: FastifyInstance;
  let dir: string;

  const serve = async (fail?: { stderr: string }) => {
    const fake = fakeRunner(fail);
    app = Fastify();
    registerLabExperimentRoutes(app, { runner: fake.runner, dir });
    await app.ready();
    return fake;
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'reality-exp-'));
  });

  afterEach(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('asks the bench once what it can answer, and remembers', async () => {
    const fake = await serve();
    const first = await app.inject({ method: 'GET', url: '/api/lab/experiments/recipes' });
    const again = await app.inject({ method: 'GET', url: '/api/lab/experiments/recipes' });
    expect(first.json()).toEqual(SPECS);
    expect(again.json()).toEqual(SPECS);
    expect(fake.calls).toHaveLength(1);
  });

  it('runs the values, keeps the bundle, and lists it', async () => {
    const fake = await serve();
    const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: BODY });
    expect(res.statusCode).toBe(200);
    const run = res.json() as { id: string; files: string[]; summary: { leader: string } };
    expect(run.files).toContain('scene.json');
    expect(run.summary.leader).toBe('alloy B');
    // Values went to the bench, not code: the payload is a file it reads.
    const ran = fake.calls.find((c) => c.inputs?.some((i) => i.name === 'run.json'));
    expect(ran?.inputs?.[0]?.name).toBe('run.json');
    expect(ran?.code).not.toContain('alloy');

    const list = await app.inject({ method: 'GET', url: '/api/lab/experiments' });
    expect((list.json() as { id: string }[]).map((r) => r.id)).toEqual([run.id]);

    const file = await app.inject({ url: `/api/lab/experiments/${run.id}/scene.json` });
    expect(file.statusCode).toBe(200);
    expect(file.json()).toEqual({ 'scene.json': true });
  });

  it('serves no name the run did not write', async () => {
    await serve();
    const run = (
      await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: BODY })
    ).json() as { id: string };
    for (const name of ['run.json', 'run.input.json', 'elsewhere.json']) {
      const res = await app.inject({ url: `/api/lab/experiments/${run.id}/${name}` });
      expect(res.statusCode).toBe(404);
    }
  });

  it('gives back the reason the bench refused, in the bench’s own words', async () => {
    await serve({
      stderr: `Traceback…\n${JSON.stringify({ error: '"A. Author" needs the year it was published.' })}`,
    });
    const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: BODY });
    expect(res.statusCode).toBe(422);
    expect((res.json() as { message: string }).message).toContain('needs the year');
    // Nothing was kept from a run that did not finish.
    expect((await app.inject({ url: '/api/lab/experiments' })).json()).toEqual([]);
  });

  it('throws one away when asked', async () => {
    await serve();
    const run = (
      await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: BODY })
    ).json() as { id: string };
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/lab/experiments/${run.id}` })).statusCode,
    ).toBe(200);
    expect((await app.inject({ url: '/api/lab/experiments' })).json()).toEqual([]);
    expect(
      (await app.inject({ url: `/api/lab/experiments/${run.id}/scene.json` })).statusCode,
    ).toBe(404);
  });

  it('takes no experiment without variants, and no field it does not know', async () => {
    await serve();
    for (const payload of [
      { ...BODY, variants: [] },
      { ...BODY, script: 'print("hi")' },
      { ...BODY, recipe: '' },
    ]) {
      const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload });
      expect(res.statusCode).toBe(400);
    }
  });
  it('builds the validation page out of the runs that are on disk', async () => {
    const fake = await serve();
    await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: BODY });
    const res = await app.inject({ url: '/api/lab/validation' });
    expect(res.statusCode).toBe(200);
    expect(res.json().verdict).toContain('inside both ranges');
    const built = fake.calls.find((c) => c.code.includes('provebench.validation'));
    // The saved scene goes in as a file; the page is read out of it, never recomputed.
    expect(built?.inputs?.map((i) => i.name)).toEqual(['runs.json', 'scene-1.json']);
    expect(built?.inputs?.some((i) => i.hostPath.endsWith('scene.json'))).toBe(true);
  });

  it('serves the page as a page, with nothing in it allowed to run', async () => {
    await serve();
    await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: BODY });
    const res = await app.inject({ url: '/api/lab/validation.html' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.body).toContain('<h1>Validation</h1>');
  });

  it('keeps the page it built for a moment, and throws it away when a run arrives', async () => {
    const fake = await serve();
    await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: BODY });
    await app.inject({ url: '/api/lab/validation' });
    await app.inject({ url: '/api/lab/validation.html' });
    const built = () => fake.calls.filter((c) => c.code.includes('provebench.validation')).length;
    expect(built()).toBe(1);
    await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: BODY });
    await app.inject({ url: '/api/lab/validation' });
    expect(built()).toBe(2);
  });
});

describe('a recipe programs have to compute first', () => {
  let app: FastifyInstance;
  let dir: string;

  const DFT = {
    recipe: 'fcc_dft',
    question: 'Does quantum mechanics get the spacing right?',
    hypothesis: 'It lands on the measured one',
    variants: [{ name: 'copper' }],
  };
  const VOICE: Voice = {
    value: 3.6411,
    coarse: 3.6404,
    program: 'A solver',
    version: '1',
    settings: 'fine',
    cite: 'A solver',
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'reality-dft-'));
  });

  afterEach(async () => {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  });

  const serve = async (
    said: { voices?: Voice[][]; gate?: GateEntry[]; why?: string } = {},
    opts: { refuse?: string; nobody?: boolean } = {},
  ) => {
    const fake = fakeRunner(undefined, opts);
    const asked: { owner: string | null; need: Need; items: readonly Item[] }[] = [];
    app = Fastify();
    registerLabExperimentRoutes(app, {
      runner: fake.runner,
      dir,
      ...(opts.nobody
        ? {}
        : {
            buyer: {
              buying: false,
              voices: async (owner, need, items) => {
                asked.push({ owner, need, items });
                return { voices: [[VOICE]], gate: [], why: '', ...said };
              },
              needs: async () => [],
              list: async () => [],
            },
          }),
    });
    await app.ready();
    return { ...fake, asked };
  };
  const ask = (payload: object) =>
    app.inject({ method: 'POST', url: '/api/lab/experiments', payload });

  it('asks for what the recipe worked out, and hands every answer to the bench', async () => {
    const fitted = { ...VOICE, value: 3.615, fitted_to: 'the measured lattice constant' };
    const fake = await serve({ voices: [[VOICE, fitted]] });
    expect((await ask(DFT)).statusCode).toBe(200);
    expect(fake.asked).toMatchObject([
      { owner: null, need: { quantity: 'lattice_constant_A' }, items: [{ symbol: 'Cu' }] },
    ]);
    const sent = JSON.parse(
      await readFile(String(fake.calls.at(-1)?.inputs?.[0]?.hostPath), 'utf8'),
    ) as { variants: { name: string; voices: Voice[] }[] };
    expect(sent.variants).toEqual([{ name: 'copper', voices: [VOICE, fitted] }]);
  });

  it('spends no program on a variant the recipe could not judge', async () => {
    const fake = await serve({}, { refuse: 'There is nothing measured here for "copper".' });
    const res = await ask(DFT);
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toContain('nothing measured');
    expect(fake.asked).toEqual([]);
    expect((await app.inject({ url: '/api/lab/experiments' })).json()).toEqual([]);
  });

  it('says why when nobody may answer, and keeps nothing of the run', async () => {
    await serve({ voices: [[]], why: 'No program here could compute this. Nobody answers it.' });
    const res = await ask(DFT);
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toContain('Nobody answers it');
    expect((await app.inject({ url: '/api/lab/experiments' })).json()).toEqual([]);
  });

  it('says so when this machine has no way to ask a program at all', async () => {
    await serve({}, { nobody: true });
    expect((await ask(DFT)).statusCode).toBe(422);
  });

  it('keeps what happened at the gate with the run', async () => {
    const miss: GateEntry = {
      id: 'lammps',
      name: 'LAMMPS',
      quantity: 'lattice_constant_A',
      image_id: 'sha256:1',
      ok: false,
      fitted_to: '',
      why: 'it missed case 1 by 9%',
      cases: [],
    };
    await serve({ gate: [miss] });
    const { id } = (await ask(DFT)).json() as { id: string };
    expect(JSON.parse(await readFile(join(dir, id, 'gate.json'), 'utf8'))).toEqual([miss]);
  });

  it('asks nobody for a recipe that needs no program, and lets nobody type an answer in', async () => {
    const fake = await serve();
    expect((await ask(BODY)).statusCode).toBe(200);
    expect(fake.asked).toEqual([]);
    const typed = { ...DFT, variants: [{ name: 'copper', voices: [VOICE] }] };
    expect((await ask(typed)).statusCode).toBe(400);
  });

  it('says which programs speak here and what is missing', async () => {
    await serve();
    const res = await app.inject({ url: '/api/lab/programs' });
    expect(res.json()).toEqual({ buying: false, needs: [], offers: [] });
  });
});
