import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerLabExperimentRoutes } from '../src/lab/experiment.ts';
import type { GateEntry, Second } from '../src/lab/buyer.ts';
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
  not_by: ['itself'],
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
    solver: 'gpaw',
    second_opinion_on: need('lattice_constant_A', { symbol: 'the metal' }, { symbol: 'Al' }),
    fields: [],
  },
  beam_fem: {
    id: 'beam_fem',
    title: 'A steel beam against the theory that built it',
    solver: 'fem',
    second_opinion_on: need(
      'tip_deflection_mm',
      { length_mm: 'length', E_MPa: 'stiffness' },
      { length_mm: 1, E_MPa: 2 },
    ),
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
/** What the structures engine writes when it has solved a beam on two meshes. */
const BEAM_SUMMARY = {
  shape: 'beam',
  E_MPa: 210000,
  nu: 0.3,
  nodes: 13241,
  mesh_mm: 5,
  coarse_mesh_mm: 8,
  fem_displacement_mm: 3.804341,
  coarse_displacement_mm: 3.80313,
  solve_s: 9.6,
  versions: { calculix: '2.20', freecad: '0.20.2' },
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
function fakeRunner(
  fail?: { stderr: string },
  opts: {
    solverImage?: boolean;
    solved?: unknown[];
  } = {},
): {
  runner: Pick<DockerRunner, 'run' | 'imageExists'>;
  calls: RunRequest[];
} {
  const calls: RunRequest[] = [];
  const runner = {
    imageExists: async (_name: string) => opts.solverImage !== false,
    async run(req: RunRequest): Promise<RunResult> {
      calls.push(req);
      const dir = await mkdtemp(join(tmpdir(), 'fake-exp-'));
      const asksForSpecs = req.code.includes('SPECS');
      const isSolver = req.code.includes('EquationOfState');
      const isBeam = req.code.includes('ccxtools');
      const isPage = req.code.includes('provebench.validation');
      const names = fail
        ? []
        : isPage
          ? ['validation.html']
          : isBeam
            ? ['summary.json']
            : asksForSpecs || isSolver
              ? []
              : ['scene.json', 'checks.json', 'cell.cif'];
      for (const name of names) {
        const body = isPage
          ? '<!DOCTYPE html><h1>Validation</h1>'
          : isBeam
            ? JSON.stringify(BEAM_SUMMARY)
            : `{"${name}": true}`;
        await writeFile(join(dir, name), body, 'utf8');
      }
      return {
        runId: 'r1',
        image: req.image ?? 'none',
        exitCode: fail ? 4 : 0,
        status: fail ? 'failed' : 'succeeded',
        stdout: fail
          ? ''
          : JSON.stringify(
              asksForSpecs
                ? SPECS
                : isPage
                  ? PAGE
                  : isSolver
                    ? { solved: opts.solved ?? [] }
                    : SUMMARY,
            ),
        stderr: fail?.stderr ?? '',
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

  const serve = async (
    fail?: { stderr: string },
    opts?: {
      solverImage?: boolean;
      solved?: unknown[];
    },
  ) => {
    const fake = fakeRunner(fail, opts);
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

describe('a recipe the bench cannot answer alone', () => {
  let app: FastifyInstance;
  let dir: string;

  const BEAM = {
    recipe: 'beam_fem',
    question: 'Does a solid-element solver get a beam right?',
    hypothesis: 'It lands on beam theory',
    variants: [{ name: 'slender', length_mm: 400, width_mm: 20, height_mm: 20, force_N: 500 }],
  };

  const DFT = {
    recipe: 'fcc_dft',
    question: 'Does quantum mechanics get the spacing right?',
    hypothesis: 'It lands on the measured one',
    variants: [{ name: 'copper' }],
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'reality-dft-'));
  });

  afterEach(async () => {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  });

  const serve = async (
    opts: { solverImage?: boolean; solved?: unknown[] },
    seconds: Second[][] = [],
    gate: GateEntry[] = [],
  ) => {
    const fake = fakeRunner(undefined, opts);
    const asked: { owner: string | null; need: Need; items: readonly Item[] }[] = [];
    app = Fastify();
    registerLabExperimentRoutes(app, {
      runner: fake.runner,
      dir,
      buyer: {
        buying: false,
        opinions: async (owner, need, items) => {
          asked.push({ owner, need, items });
          return { seconds, gate };
        },
        needs: async () => [],
        list: async () => [],
      },
    });
    await app.ready();
    return { ...fake, asked };
  };
  const COPPER = {
    variant: 'copper',
    symbol: 'Cu',
    a_coarse: 3.6404,
    a_fine: 3.6411,
    program: 'GPAW',
    version: 'GPAW 22.8.0',
    settings_coarse: 'coarse',
    settings_fine: 'fine',
    seconds: 290,
  };

  it('solves the physics first and hands the numbers to the bench', async () => {
    const fake = await serve({
      solved: [
        {
          variant: 'copper',
          symbol: 'Cu',
          a_coarse: 3.6404,
          a_fine: 3.6411,
          program: 'GPAW',
          version: 'GPAW 22.8.0',
          settings_coarse: 'coarse',
          settings_fine: 'fine',
          seconds: 290,
        },
      ],
    });
    const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: DFT });
    expect(res.statusCode).toBe(200);
    const solver = fake.calls.find((c) => c.code.includes('EquationOfState'));
    expect(solver?.image).toContain('gpaw');
    const bench = fake.calls.at(-1);
    expect(bench?.image).not.toContain('gpaw');
  });

  it('tells a second program what was asked and never what the first one answered', async () => {
    const fake = await serve({ solved: [COPPER] }, [
      [
        {
          value: 3.615,
          program: 'LAMMPS',
          version: '2021',
          settings: 'Cu_u3.eam',
          cite: 'LAMMPS',
          fitted_to: 'the measured lattice constant of copper',
        },
      ],
    ]);
    const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: DFT });
    expect(res.statusCode).toBe(200);
    expect(fake.asked[0]?.owner).toBeNull();
    expect(fake.asked[0]?.items).toEqual([{ symbol: 'Cu' }]);
    // What the bench is handed carries what the program was fitted to, not just its number.
    const sent = JSON.parse(
      await readFile(String(fake.calls.at(-1)?.inputs?.[0]?.hostPath), 'utf8'),
    ) as { variants: { second?: unknown[] }[] };
    expect(sent.variants[0]?.second).toMatchObject([
      { value: 3.615, fitted_to: 'the measured lattice constant of copper' },
    ]);
  });

  it('runs on without a second program, and keeps what happened at the gate', async () => {
    const miss = {
      id: 'lammps',
      name: 'LAMMPS',
      quantity: 'lattice_constant_A',
      image_id: 'sha256:1',
      ok: false,
      fitted_to: '',
      why: 'it missed case 1 by 9%',
      cases: [],
    };
    const fake = await serve({ solved: [COPPER] }, [[]], [miss]);
    const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: DFT });
    expect(res.statusCode).toBe(200);
    const sent = await readFile(String(fake.calls.at(-1)?.inputs?.[0]?.hostPath), 'utf8');
    expect(sent).not.toContain('"second"');
    const id = (res.json() as { id: string }).id;
    expect(JSON.parse(await readFile(join(dir, id, 'gate.json'), 'utf8'))).toEqual([miss]);
  });

  it('asks nobody for a recipe that wants no second opinion, and lets nobody type one in', async () => {
    const fake = await serve({});
    const plain = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: BODY });
    expect(plain.statusCode).toBe(200);
    expect(fake.asked).toEqual([]);
    const typed = {
      ...DFT,
      variants: [{ name: 'copper', second: [{ value: 3.615, program: 'trust me' }] }],
    };
    const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: typed });
    expect(res.statusCode).toBe(400);
  });

  it('says so in plain words when the solver image is not there', async () => {
    await serve({ solverImage: false });
    const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: DFT });
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toContain('not on this machine');
  });

  it('solves a beam in the structures image and hands the deflection to the bench', async () => {
    const fake = await serve({});
    const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: BEAM });
    expect(res.statusCode).toBe(200);
    const solved = fake.calls.find((c) => c.code.includes('ccxtools'));
    expect(solved?.image).toContain('fem');
    // The beam goes to the solver as values; the bench is asked afterwards, in its own image.
    expect(solved?.code).toMatch(/length_mm[^0-9]*400/);
    const bench = fake.calls.at(-1);
    expect(bench?.image).not.toContain('fem');
    expect(bench?.inputs?.[0]?.name).toBe('run.json');
  });

  it('hands the beam on as it was solved, by the inputs the recipe names', async () => {
    const fake = await serve({});
    await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: BEAM });
    expect(fake.asked[0]?.items).toEqual([{ length_mm: 400, E_MPa: 210000 }]);
  });

  it('says which programs speak here and what is missing', async () => {
    await serve({});
    const res = await app.inject({ url: '/api/lab/programs' });
    expect(res.json()).toEqual({ buying: false, needs: [], offers: [] });
  });

  it('refuses a block that is too stubby to be a beam', async () => {
    await serve({});
    const res = await app.inject({
      method: 'POST',
      url: '/api/lab/experiments',
      payload: {
        ...BEAM,
        variants: [{ name: 'a block', length_mm: 40, width_mm: 20, height_mm: 40, force_N: 500 }],
      },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toContain('a block');
    expect(res.json().message).toContain('not a beam');
  });

  it('says so when a beam is missing a measurement of itself', async () => {
    await serve({});
    const res = await app.inject({
      method: 'POST',
      url: '/api/lab/experiments',
      payload: { ...BEAM, variants: [{ name: 'half a beam', length_mm: 400, width_mm: 20 }] },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toContain('height mm');
  });

  it('refuses a crystal the solver has no datasets for', async () => {
    await serve({});
    const res = await app.inject({
      method: 'POST',
      url: '/api/lab/experiments',
      payload: { ...DFT, variants: [{ name: 'unobtainium' }] },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toContain('unobtainium');
  });
});
