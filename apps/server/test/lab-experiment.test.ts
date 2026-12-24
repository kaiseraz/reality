import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerLabExperimentRoutes } from '../src/lab/experiment.ts';
import type { DockerRunner, RunRequest, RunResult } from '../src/sandbox/docker-runner.ts';

const SPECS = {
  table: { id: 'table', title: 'Numbers you already have', fields: [] },
  fcc_dft: {
    id: 'fcc_dft',
    title: 'First principles against the crystal',
    solver: 'gpaw',
    second_opinion_on: 'lattice_constant_A',
    fields: [],
  },
  beam_fem: {
    id: 'beam_fem',
    title: 'A steel beam against the theory that built it',
    solver: 'fem',
    second_opinion_on: 'tip_deflection_mm',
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
    relaxed?: unknown[];
    seconded?: unknown[];
    /** What the second programs answer their entry exam with; right, unless a test says otherwise. */
    proofCrystal?: number;
    proofBeam?: number;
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
      const isRelax = req.code.includes('box/relax');
      const isSecond = req.code.includes('ElmerSolver');
      // Which call this is: the gate's known case, or the run's own numbers.
      const asked = req.inputs?.[0]?.hostPath
        ? await readFile(String(req.inputs[0].hostPath), 'utf8').catch(() => '')
        : '';
      const isProof =
        (isRelax && asked.includes('aluminium')) || (isSecond && asked.includes('"proof"'));
      const names = fail
        ? []
        : isPage
          ? ['validation.html']
          : isBeam
            ? ['summary.json']
            : asksForSpecs || isSolver || isRelax || isSecond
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
                  : isSecond
                    ? {
                        seconded: isProof
                          ? [
                              {
                                variant: 'proof',
                                elmer_displacement_mm: opts.proofBeam ?? 3.801747,
                                elmer_nodes: 13141,
                                elmer_program: 'Elmer',
                                elmer_version: 'ElmerSolver 26.2',
                                elmer_settings: 'proof',
                              },
                            ]
                          : (opts.seconded ?? []),
                      }
                    : isRelax
                      ? {
                          relaxed: isProof
                            ? [
                                {
                                  variant: 'proof',
                                  symbol: 'Al',
                                  a_eam: opts.proofCrystal ?? 4.05,
                                  eam_err: 0.0001,
                                  eam_cite: 'proof',
                                  eam_program: 'LAMMPS',
                                  eam_version: 'LAMMPS 29 Sep 2021',
                                  eam_settings: 'proof',
                                  eam_fitted_to: 'measured lattice constants',
                                },
                              ]
                            : (opts.relaxed ?? []),
                        }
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
      relaxed?: unknown[];
      seconded?: unknown[];
      proofCrystal?: number;
      proofBeam?: number;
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

  const serve = async (opts: {
    solverImage?: boolean;
    solved?: unknown[];
    relaxed?: unknown[];
    seconded?: unknown[];
    proofCrystal?: number;
    proofBeam?: number;
  }) => {
    const fake = fakeRunner(undefined, opts);
    app = Fastify();
    registerLabExperimentRoutes(app, { runner: fake.runner, dir });
    await app.ready();
    return fake;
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

  it('asks a second program of another kind and passes on what it was fitted to', async () => {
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
      relaxed: [
        {
          variant: 'copper',
          symbol: 'Cu',
          a_eam: 3.615,
          eam_err: 0.0002,
          eam_cite: 'LAMMPS with the Cu u3 embedded-atom potential',
          eam_program: 'LAMMPS',
          eam_version: 'LAMMPS 29 Sep 2021',
          eam_settings: 'Cu_u3.eam, box/relax iso 0',
          eam_fitted_to: 'the measured lattice constant of copper',
        },
      ],
    });
    const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: DFT });
    expect(res.statusCode).toBe(200);
    const second = fake.calls.find((c) => c.code.includes('box/relax'));
    expect(second?.image).toContain('lammps');
    // What the bench is handed carries the admission, not just the number.
    const bench = fake.calls.at(-1);
    const sent = await readFile(String(bench?.inputs?.[0]?.hostPath), 'utf8');
    expect(sent).toContain('3.615');
    expect(sent).toContain('the measured lattice constant of copper');
  });

  it('runs on without a second program when this machine has none', async () => {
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
      relaxed: [],
    });
    const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: DFT });
    expect(res.statusCode).toBe(200);
    const sent = await readFile(String(fake.calls.at(-1)?.inputs?.[0]?.hostPath), 'utf8');
    expect(sent).not.toContain('a_eam');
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

  it('asks a second finite-element program and hands its number to the bench too', async () => {
    const fake = await serve({
      seconded: [
        {
          variant: 'slender',
          elmer_displacement_mm: 3.801747,
          elmer_nodes: 12044,
          elmer_program: 'Elmer, linear elasticity on second-order tetrahedra it meshed itself',
          elmer_version: 'ElmerSolver 26.2',
          elmer_settings: 'clamped at one end, mesh 5.0 mm, direct solve',
        },
      ],
    });
    const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: BEAM });
    expect(res.statusCode).toBe(200);
    const second = fake.calls.find((c) => c.code.includes('ElmerSolver'));
    expect(second?.image).toContain('elmer');
    const sent = await readFile(String(fake.calls.at(-1)?.inputs?.[0]?.hostPath), 'utf8');
    expect(sent).toContain('3.801747');
    expect(sent).toContain('ElmerSolver 26.2');
  });

  it('solves the beam anyway when the second program is not on this machine', async () => {
    const fake = await serve({ seconded: [] });
    const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: BEAM });
    expect(res.statusCode).toBe(200);
    const sent = await readFile(String(fake.calls.at(-1)?.inputs?.[0]?.hostPath), 'utf8');
    expect(sent).not.toContain('elmer_displacement_mm');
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

describe('the gate in front of a second program', () => {
  let app: FastifyInstance;
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'gate-'));
  });
  afterEach(async () => {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  });

  const serve = (opts: Parameters<typeof fakeRunner>[1]) => {
    const fake = fakeRunner(undefined, opts);
    app = Fastify();
    registerLabExperimentRoutes(app, { runner: fake.runner, dir });
    return app.ready().then(() => fake);
  };

  const DFT = {
    recipe: 'fcc_dft',
    question: 'Does quantum mechanics get the spacing right?',
    hypothesis: 'It lands on the measured one',
    variants: [{ name: 'copper' }],
  };
  const CRYSTAL = {
    variant: 'copper',
    symbol: 'Cu',
    a_eam: 3.615,
    eam_err: 0.0002,
    eam_cite: 'LAMMPS with the Cu u3 embedded-atom potential',
    eam_program: 'LAMMPS',
    eam_version: 'LAMMPS 29 Sep 2021',
    eam_settings: 'Cu_u3.eam, box/relax iso 0',
    eam_fitted_to: 'the measured lattice constant of copper',
  };
  const SOLVED = [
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
  ];

  it('asks a program for a case with a known answer before it takes its numbers', async () => {
    const fake = await serve({ solved: SOLVED, relaxed: [CRYSTAL] });
    const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: DFT });
    expect(res.statusCode).toBe(200);
    // Twice into the same image: the known case first, the run's own metal after it.
    const asked = fake.calls.filter((c) => c.code.includes('box/relax'));
    expect(asked.length).toBe(2);
    const first = await readFile(String(asked[0]?.inputs?.[0]?.hostPath), 'utf8');
    expect(first).toContain('aluminium');
    const sent = await readFile(String(fake.calls.at(-1)?.inputs?.[0]?.hostPath), 'utf8');
    expect(sent).toContain('3.615');
  });

  it('takes nothing from a program that misses the known answer, and writes down the miss', async () => {
    const fake = await serve({ solved: SOLVED, relaxed: [CRYSTAL], proofCrystal: 3.2 });
    const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: DFT });
    expect(res.statusCode).toBe(200);
    const sent = await readFile(String(fake.calls.at(-1)?.inputs?.[0]?.hostPath), 'utf8');
    expect(sent).not.toContain('a_eam');
    const id = (res.json() as { id: string }).id;
    const gate = JSON.parse(await readFile(join(dir, id, 'gate.json'), 'utf8')) as {
      id: string;
      ok: boolean;
      why: string;
    }[];
    expect(gate[0]?.id).toBe('lammps');
    expect(gate[0]?.ok).toBe(false);
    expect(gate[0]?.why).toContain('missed');
  });

  it('puts a program through the gate once per build, not once per run', async () => {
    const fake = await serve({ solved: SOLVED, relaxed: [CRYSTAL] });
    for (let run = 0; run < 2; run++) {
      const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: DFT });
      expect(res.statusCode).toBe(200);
    }
    // Two runs, three visits to the image: one exam, then a metal each time.
    expect(fake.calls.filter((c) => c.code.includes('box/relax')).length).toBe(3);
  });

  it('asks nobody when the recipe wants no second opinion', async () => {
    const fake = await serve({});
    const res = await app.inject({ method: 'POST', url: '/api/lab/experiments', payload: BODY });
    expect(res.statusCode).toBe(200);
    expect(fake.calls.some((c) => c.code.includes('box/relax'))).toBe(false);
    expect(fake.calls.some((c) => c.code.includes('ElmerSolver'))).toBe(false);
  });
});
