import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { getLabEngine } from '../src/lab/engines.ts';
import {
  CalibrationInput,
  dockerfile,
  echoes,
  imageTag,
  INSTRUMENT_PARAMS,
  InstrumentFetch,
  judgeCase,
  preciseNumbers,
  pythonPaths,
  type CalibrationCase,
} from '../src/lab/instruments.ts';
import { LabPresets } from '../src/lab/plan.ts';
import type { CheckResult, StepResult } from '../src/orchestrator/graph.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { getCheck } from '../src/verification/checks.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

const hasDocker = (() => {
  try {
    execFileSync('docker', ['version', '--format', '{{.Server.Version}}'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const kase = (over: Partial<CalibrationCase> = {}): CalibrationCase => ({
  name: 'rc corner',
  program: 'summary({"fc_hz": run_the_instrument()})',
  reference: 'summary({"fc_hz": 159.15})',
  tolerance_pct: 0.5,
  source: 'fc = 1/(2 pi R C)',
  ...over,
});
const ran = (summary: unknown, ok = true) => ({ ok, summary, error: ok ? '' : 'Traceback' });

describe('instruments (spec)', () => {
  it('takes a check only as Python code, and says so to a bot that described it', () => {
    const base = { instrument: 'psi4', program: 'summary({"e": 1.0})  # long enough' };
    const prose = INSTRUMENT_PARAMS.safeParse({
      ...base,
      check: 'dipole_debye within 2% of 2.044 and hoh_angle_deg in [104.3,105]',
    });
    expect(prose.success).toBe(false);
    expect(prose.error?.issues[0]?.message).toMatch(/check is Python code, not a description/);
    const code = INSTRUMENT_PARAMS.safeParse({
      ...base,
      check: 'import math\n\ndef check(result):\n    return True, "ok"',
    });
    expect(code.success).toBe(true);
  });

  it('knows a reference that is the instrument talking to itself, and a formula that is not', () => {
    const seen = [-76.02705351276106, -0.320336594278575];
    expect(echoes('summary({"e": -76.0270535})', seen)).toEqual(['76.0270535']);
    expect(echoes('r = 1.5\nsummary({"e": 4 * (r**-12 - r**-6)})', seen)).toEqual([]);
    // Published values to five digits, and exact ones, are no echo.
    expect(echoes('summary({"e": -1.1167, "h": -0.5})', [-1.116714, -0.5])).toEqual([]);
    expect(preciseNumbers('E = -0.320336594278575, r = 1.5, n 12')).toEqual([0.320336594278575]);
  });

  it('builds from Debian main only, and refuses anything that is not a package name', () => {
    expect(dockerfile(['ngspice'])).toMatch(/FROM debian:bookworm-slim/);
    expect(dockerfile(['ngspice'])).toMatch(
      /install -y --no-install-recommends python3 python3-numpy ngspice/,
    );
    expect(dockerfile(['ngspice=39.3+ds-1'])).toMatch(/ngspice=39\.3\+ds-1/);
    for (const bad of ['ngspice; rm -rf /', 'ngspice && curl x', '$(id)', 'NGSPICE', '-o', 'a b'])
      expect(() => dockerfile([bad]), bad).toThrow(/Not a Debian package/);
    expect(
      InstrumentFetch.safeParse({ id: 'x', packages: ['ngspice'], purpose: 'circuits here' })
        .success,
    ).toBe(false);
    expect(
      InstrumentFetch.safeParse({
        id: 'ngspice',
        packages: ['ngspice|sh'],
        purpose: 'circuits here',
      }).success,
    ).toBe(false);
  });

  it('names an image by its packages, in any order', () => {
    expect(imageTag('quantum_espresso', ['b', 'a'])).toBe(imageTag('quantum_espresso', ['a', 'b']));
    expect(imageTag('quantum_espresso', ['a'])).toMatch(
      /^reality-instrument-quantum-espresso:[0-9a-f]{12}$/,
    );
  });

  it('asks for three different cases before it calibrates', () => {
    const two = {
      id: 'ngspice',
      cases: [kase(), kase({ name: 'case b', program: 'x'.repeat(30) })],
    };
    expect(CalibrationInput.safeParse(two).success).toBe(false);
    const same = { id: 'ngspice', cases: [kase(), kase({ name: 'b' }), kase({ name: 'c' })] };
    expect(CalibrationInput.safeParse(same).error?.message).toMatch(/different program/);
    const ok = {
      id: 'ngspice',
      cases: [
        kase(),
        kase({ name: 'case b', program: 'p'.repeat(30) }),
        kase({ name: 'case c', program: 'q'.repeat(30) }),
      ],
    };
    expect(CalibrationInput.safeParse(ok).success).toBe(true);
  });

  it('judges a case: a hit, a miss, a program that does not use the instrument, a broken reference', () => {
    const none = ran(undefined, false);
    expect(
      judgeCase(kase(), {
        instrument: ran({ fc_hz: 159.2 }),
        reference: ran({ fc_hz: 159.15 }),
        without: none,
      }),
    ).toMatchObject({ ok: true, keys: [{ key: 'fc_hz', instrument: 159.2, reference: 159.15 }] });
    expect(
      judgeCase(kase(), {
        instrument: ran({ fc_hz: 1000 }),
        reference: ran({ fc_hz: 159.15 }),
        without: none,
      }).problem,
    ).toMatch(/fc_hz: 1000 vs 159\.15/);
    expect(
      judgeCase(kase(), {
        instrument: ran({ fc_hz: 159.15 }),
        reference: ran({ fc_hz: 159.15 }),
        without: ran({ fc_hz: 159.15 }),
      }).problem,
    ).toMatch(/without the instrument/);
    expect(
      judgeCase(kase(), {
        instrument: ran({ f: 1 }),
        reference: ran({ fc_hz: 159.15 }),
        without: none,
      }).problem,
    ).toMatch(/has no fc_hz/);
    expect(
      judgeCase(kase(), {
        instrument: ran({ fc_hz: 1 }),
        reference: ran(undefined, false),
        without: none,
      }).problem,
    ).toMatch(/reference did not run/);
    expect(
      judgeCase(kase(), {
        instrument: ran({ fc_hz: 1 }),
        reference: ran({ label: 'x' }),
        without: none,
      }).problem,
    ).toMatch(/no numbers/);
  });

  it('finds where a package keeps its Python modules off the usual path', () => {
    const listing = [
      '/usr/bin/psi4',
      '/usr/lib/x86_64-linux-gnu/psi4/__init__.py',
      '/usr/lib/x86_64-linux-gnu/psi4/driver/__init__.py',
      '/usr/lib/x86_64-linux-gnu/psi4/driver/p4util/__init__.py',
      '/usr/lib/python3/dist-packages/qcelemental/__init__.py',
      '/usr/share/doc/psi4/copyright',
    ].join('\n');
    expect(pythonPaths(listing)).toEqual(['/usr/lib/x86_64-linux-gnu']);
    expect(pythonPaths('/usr/bin/ngspice\n/usr/share/ngspice/scripts/spinit')).toEqual([]);
  });

  it('is a lab engine with its own check, in the instrument domain', () => {
    const e = getLabEngine('instrument');
    expect(e?.instrument).toBe(true);
    expect(e?.check).toBe('instrument_checked');
    expect(getCheck('instrument_checked')?.needsResult).toBe(true);
    expect(e?.params.safeParse({ instrument: 'ngspice', program: 'x'.repeat(30) }).success).toBe(
      false,
    );
  });
});

/** The circuits ngspice is calibrated on: answers a circuit textbook gives without it. */
const spice = (netlist: string, measures: string[], keys: string[]) => `
import re
open("/tmp/c.cir", "w").write("""* calibration
${netlist}
.control
${measures.join('\n')}
.endc
.end
""")
out = subprocess.run(["ngspice", "-b", "/tmp/c.cir"], capture_output=True, text=True).stdout
got = {}
for k in ${JSON.stringify(keys)}:
    m = re.search(r"^" + k + r"\\s*=\\s*([-+0-9.eE]+)", out, re.M)
    got[k] = float(m.group(1)) if m else None
summary({k: v for k, v in got.items() if v is not None})
`;

/** One SCF energy from psi4, the way a calibration case or a run asks for it. */
const psi4 = (geometry: string, basis: string, reference: string, key: string) => `
import os, re
open("/tmp/m.in", "w").write("""
memory 500 mb
molecule {
${geometry}
}
set basis ${basis}
set reference ${reference}
set scf_type pk
energy('scf')
""")
subprocess.run(["psi4", "/tmp/m.in", "/tmp/m.out"], capture_output=True, text=True, env=dict(os.environ, HOME="/tmp"))
e = re.findall(r"Total Energy =\\s*(-?\\d+\\.\\d+)", open("/tmp/m.out").read())
summary({"${key}": float(e[-1])})
`;

/** A LAMMPS input in reduced Lennard-Jones units, run in batch; each key is printed as "key = v". */
const lammps = (setup: string, keys: Record<string, string>) => ({
  files: {
    'in.lj': [
      'units lj',
      'atom_style atomic',
      'atom_modify map array',
      setup,
      'mass 1 1.0',
      'pair_style lj/cut 2.5',
      'pair_coeff 1 1 1.0 1.0',
      'thermo_modify norm no',
      'run 0',
      ...Object.entries(keys).flatMap(([k, v]) => [
        `variable ${k} equal ${v}`,
        `print "${k} = \${${k}}"`,
      ]),
    ].join('\n'),
  },
  program: [
    'out = run(["lmp", "-in", "in.lj", "-log", "none"]).stdout',
    `summary({k: float(re.search(r"^" + k + r" = ([-+0-9.eE]+)", out, re.M).group(1)) for k in ${JSON.stringify(Object.keys(keys))}})`,
  ].join('\n'),
});
const dimer = (r: number) =>
  `boundary f f f\nregion box block -5 5 -5 5 -5 5\ncreate_box 1 box\ncreate_atoms 1 single 0 0 0\ncreate_atoms 1 single ${r} 0 0`;
/**
 * A least-squares fit in R: the rows go in as data.csv, lm() fits the formula, and the
 * coefficients come back in the order of `keys` with fifteen digits.
 */
const rFit = (header: string, rows: number[][], formula: string, keys: string[]) => ({
  files: {
    'data.csv': [header, ...rows.map((r) => r.join(','))].join('\n') + '\n',
    'fit.R': `d <- read.csv("data.csv")\nf <- lm(${formula}, data = d)\ncat(sprintf("%.15e", coef(f)), sep = "\\n")\n`,
  },
  program: [
    'b = [float(v) for v in run(["Rscript", "fit.R"]).stdout.split()]',
    `summary(dict(zip(${JSON.stringify(keys)}, b)))`,
  ].join('\n'),
});
// NIST StRD linear regression, https://www.itl.nist.gov/div898/strd/lls/lls.shtml
const NORRIS: [number, number][] = [
  [0.1, 0.2],
  [338.8, 337.4],
  [118.1, 118.2],
  [888.0, 884.6],
  [9.2, 10.1],
  [228.1, 226.5],
  [668.5, 666.3],
  [998.5, 996.3],
  [449.1, 448.6],
  [778.9, 777.0],
  [559.2, 558.2],
  [0.3, 0.4],
  [0.1, 0.6],
  [778.1, 775.5],
  [668.8, 666.9],
  [339.3, 338.0],
  [448.9, 447.5],
  [10.8, 11.6],
  [557.7, 556.0],
  [228.3, 228.1],
  [998.0, 995.8],
  [888.8, 887.6],
  [119.6, 120.2],
  [0.3, 0.3],
  [0.6, 0.3],
  [557.6, 556.8],
  [339.3, 339.1],
  [888.0, 887.2],
  [998.5, 999.0],
  [778.9, 779.0],
  [10.2, 11.1],
  [117.6, 118.3],
  [228.9, 229.2],
  [668.4, 669.1],
  [449.2, 448.9],
  [0.2, 0.5],
];
const LONGLEY: number[][] = [
  [60323, 83.0, 234289, 2356, 1590, 107608, 1947],
  [61122, 88.5, 259426, 2325, 1456, 108632, 1948],
  [60171, 88.2, 258054, 3682, 1616, 109773, 1949],
  [61187, 89.5, 284599, 3351, 1650, 110929, 1950],
  [63221, 96.2, 328975, 2099, 3099, 112075, 1951],
  [63639, 98.1, 346999, 1932, 3594, 113270, 1952],
  [64989, 99.0, 365385, 1870, 3547, 115094, 1953],
  [63761, 100.0, 363112, 3578, 3350, 116219, 1954],
  [66019, 101.2, 397469, 2904, 3048, 117388, 1955],
  [67857, 104.6, 419180, 2822, 2857, 118734, 1956],
  [68169, 108.4, 442769, 2936, 2798, 120445, 1957],
  [66513, 110.8, 444546, 4681, 2637, 121950, 1958],
  [68655, 112.6, 482704, 3813, 2552, 123366, 1959],
  [69564, 114.2, 502601, 3931, 2514, 125368, 1960],
  [69331, 115.7, 518173, 4806, 2572, 127852, 1961],
  [70551, 116.9, 554894, 4007, 2827, 130081, 1962],
];
const PONTIUS_Y = [
  0.11019, 0.21956, 0.32949, 0.43899, 0.54803, 0.65694, 0.76562, 0.87487, 0.98292, 1.09146, 1.20001,
  1.30822, 1.41599, 1.52399, 1.63194, 1.73947, 1.84646, 1.95392, 2.06128, 2.16844, 0.11052, 0.22018,
  0.32939, 0.43886, 0.54798, 0.65739, 0.76596, 0.87474, 0.983, 1.0915, 1.20004, 1.30818, 1.41613,
  1.52408, 1.63159, 1.73965, 1.84696, 1.95445, 2.06177, 2.16829,
];
/**
 * An equilibrium lattice constant from GPAW (plane waves, PBE): five strained cells around a
 * guess, an equation of state through their energies, and a from the volume at its minimum.
 */
const gpawLattice = (
  key: string,
  crystal: string,
  structure: string,
  guess: number,
  opts: { kpts: number; metal?: boolean } = { kpts: 4 },
) =>
  [
    'import numpy as np',
    'from ase.build import bulk',
    'from ase.eos import EquationOfState',
    'from gpaw import GPAW, PW',
    'vols, ens = [], []',
    `for a in ${guess} * np.linspace(0.97, 1.03, 5):`,
    `    at = bulk("${crystal}", "${structure}", a=a)`,
    `    at.calc = GPAW(mode=PW(350), xc="PBE", kpts=(${opts.kpts}, ${opts.kpts}, ${opts.kpts}), txt=None${opts.metal ? ', occupations={"name": "fermi-dirac", "width": 0.1}' : ''})`,
    '    ens.append(at.get_potential_energy())',
    '    vols.append(at.get_volume())',
    'v0, e0, B = EquationOfState(vols, ens).fit()',
    // Both fcc and diamond primitive cells hold a^3 / 4.
    `summary({"${key}": (4 * v0) ** (1 / 3), "info": {"v0": v0, "e0": e0}})`,
  ].join('\n');

const CASES: CalibrationCase[] = [
  {
    name: 'RC low-pass corner',
    program: spice(
      'V1 in 0 DC 0 AC 1\nR1 in out 1k\nC1 out 0 1u',
      ['ac dec 1000 10 100k', 'meas ac fc WHEN vdb(out)=-3.0103'],
      ['fc'],
    ),
    reference: 'summary({"fc": 1 / (2 * math.pi * 1e3 * 1e-6)})',
    tolerance_pct: 0.2,
    source: 'first-order low-pass: fc = 1/(2 pi R C)',
  },
  {
    name: 'series RLC resonance',
    program: spice(
      'V1 in 0 DC 0 AC 1\nL1 in a 10m\nC1 a b 1u\nR1 b 0 100',
      ['ac dec 1000 100 100k', 'meas ac f0 WHEN vp(b)=0'],
      ['f0'],
    ),
    reference: 'summary({"f0": 1 / (2 * math.pi * math.sqrt(10e-3 * 1e-6))})',
    tolerance_pct: 0.2,
    source: 'series resonance: f0 = 1/(2 pi sqrt(L C))',
  },
  {
    name: 'loaded divider',
    program: spice(
      'V1 in 0 DC 12\nR1 in out 4.7k\nR2 out 0 10k\nR3 out 0 22k',
      ['op', 'let vo = v(out)', 'print vo'],
      ['vo'],
    ),
    reference: 'rp = 1 / (1 / 10e3 + 1 / 22e3)\nsummary({"vo": 12 * rp / (4.7e3 + rp)})',
    tolerance_pct: 0.01,
    source: 'voltage divider with the load in parallel: Vo = V R2||R3 / (R1 + R2||R3)',
  },
];

describe.skipIf(!hasDocker)('instruments (database, Debian, sandbox)', () => {
  let runtime: Runtime;
  let presets: LabPresets;
  let pool: pg.Pool;
  let dir: string;
  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-inst-'));
    runtime = await createRuntime(
      loadConfig({ AUTH: 'off', DATABASE_URL: TEST_DATABASE_URL, ARTIFACT_DIR: dir }),
      { planner: new RuleBasedPlanner(), analyst: null, chatModel: null, log: { error: () => {} } },
    );
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    presets = new LabPresets(pool);
  }, 60_000);
  afterAll(async () => {
    await pool?.end();
    await runtime?.close();
    await rm(dir, { recursive: true, force: true });
  });

  const run = async (params: Record<string, unknown>) => {
    const task = await runtime.tasks.create('Simulate a circuit', { start: false });
    await presets.set(task.id, 'instrument', params);
    await runtime.tasks.start(task.id);
    await runtime.tasks.settled(task.id);
    await runtime.tasks.decide(task.id, { approved: true, by: 'user' });
    await runtime.tasks.settled(task.id);
    const detail = await runtime.tasks.get(task.id);
    const sim = ((detail?.state?.stepResults ?? []) as StepResult[]).find(
      (r) => r.stepId === 'simulate',
    );
    return {
      taskId: task.id,
      s: (sim?.summary ?? {}) as Record<string, unknown>,
      sim,
      checks: (detail?.state?.verification ?? []) as CheckResult[],
    };
  };

  const filter = {
    instrument: 'ngspice',
    program: spice(
      'V1 in 0 DC 0 AC 1\nR1 in out 3.3k\nC1 out 0 47n',
      ['ac dec 1000 10 1meg', 'meas ac fc WHEN vdb(out)=-3.0103', 'meas ac att WHEN vdb(out)=-20'],
      ['fc', 'att'],
    ),
    check: `
def check(r):
    fc = 1 / (2 * math.pi * 3.3e3 * 47e-9)
    if abs(r.get("fc", 0) - fc) > 0.005 * fc:
        return False, "corner %.1f Hz, the formula says %.1f Hz" % (r.get("fc", 0), fc)
    # A first-order filter is 20 dB down about a decade above its corner (sqrt(99) times).
    if abs(r.get("att", 0) - fc * math.sqrt(99)) > 0.01 * fc * math.sqrt(99):
        return False, "-20 dB at %.0f Hz, expected %.0f Hz" % (r.get("att", 0), fc * math.sqrt(99))
    return True, "corner %.1f Hz and -20 dB at %.0f Hz as a first-order filter has them" % (fc, fc * math.sqrt(99))
`,
  };

  it('refuses to run an instrument nobody fetched', async () => {
    const { sim } = await run(filter);
    expect(sim?.status).toBe('failed');
    expect(sim?.detail).toMatch(/No instrument ngspice: fetch_instrument/);
  }, 120_000);

  it('fetches ngspice from Debian and pins its version, but it counts for nothing yet', async () => {
    const got = await runtime.instruments.fetch(null, 'bot-a', {
      id: 'ngspice',
      packages: ['ngspice'],
      purpose: 'circuit simulation for filters',
      howto: 'ngspice -b c.cir with a .control block; meas prints name = value',
    });
    expect(got.ok, got.ok ? '' : got.reason).toBe(true);
    if (!got.ok) return;
    expect(got.instrument.pins[0]).toMatch(/^ngspice=\d+/);
    expect(got.instrument.status).toBe('fetched');
    const { sim } = await run(filter);
    expect(sim?.detail).toMatch(/is fetched.*calibrate_instrument first/);
    const bad = await runtime.instruments.fetch(null, 'bot-a', {
      id: 'nothing',
      packages: ['no-such-package-in-debian'],
      purpose: 'shows what Debian says',
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reason).toMatch(/Debian could not install it/);
  }, 900_000);

  it('fails a calibration whose answer is wrong or computed without the instrument', async () => {
    const wrong = {
      ...CASES[0]!,
      reference: 'summary({"fc": 1 / (1e3 * 1e-6)})',
      source: 'a wrong formula',
    };
    const itself = {
      ...CASES[1]!,
      program: 'summary({"f0": 1 / (2 * math.pi * math.sqrt(10e-3 * 1e-6))})  # no ngspice at all',
    };
    const out = await runtime.instruments.calibrate(null, 'ngspice', [wrong, itself, CASES[2]!]);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.instrument.status).toBe('failed');
    const [a, b, c] = out.instrument.calibration;
    expect(a?.problem).toMatch(/fc: 159\.155 vs 1000/);
    expect(b?.problem).toMatch(/without the instrument/);
    expect(c?.ok).toBe(true);
  }, 600_000);

  it('calibrates on textbook circuits, then a filter design counts once its check is proven', async () => {
    const out = await runtime.instruments.calibrate(null, 'ngspice', CASES);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.instrument.calibration.map((c) => [c.name, c.ok, c.problem ?? ''])).toEqual(
      CASES.map((c) => [c.name, true, '']),
    );
    expect(out.instrument.status).toBe('calibrated');
    for (const c of out.instrument.calibration)
      for (const k of c.keys) expect(k.dev_pct ?? 1).toBeLessThan(0.2);

    const { s, sim, checks } = await run(filter);
    expect(sim?.status, sim?.detail).toBe('done');
    expect(Number(s.fc)).toBeCloseTo(1 / (2 * Math.PI * 3.3e3 * 47e-9), 0);
    expect(s.instrument).toMatchObject({ id: 'ngspice', status: 'calibrated' });
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
    expect(checks[0]?.detail).toMatch(/corner 1026\.\d Hz/);
    expect(checks[0]?.detail).toMatch(/calibrated for RC low-pass corner: /);
    // What worked is kept for the bots after it: this version's interface, as it ran.
    const worked = await runtime.instruments.worked(null, 'ngspice');
    expect(worked).toHaveLength(1);
    expect(worked[0]?.program).toMatch(/ngspice", "-b"/);
  }, 600_000);

  it('does not count a run whose check passes anything, copies the result, or rejects it', async () => {
    const anything = await run({
      ...filter,
      check: 'def check(r):\n    return True, "looks fine"',
    });
    expect(anything.checks[0]?.status).toBe('failed');
    expect(anything.checks[0]?.detail).toMatch(/passes an empty result/);

    const copied = await run({
      ...filter,
      check: 'def check(r):\n    return abs(r.get("fc", 0) - 1026.13) < 1, "same as before"',
    });
    expect(copied.checks[0]?.status).toBe('failed');
    expect(copied.checks[0]?.detail).toMatch(
      /holds the result.s own numbers instead of judging them \(fc = 1026\.\d+ holds 1026\.13\)/,
    );
    expect(copied.checks[0]?.detail).toMatch(/a value from an earlier run is no reference/);

    // A program that writes its numbers itself proves nothing about the instrument, whatever
    // its check says.
    const written = await run({
      ...filter,
      program: 'summary({"fc": 1026.144, "att": 10202.3})',
    });
    expect(written.sim?.status).toBe('failed');
    expect(written.sim?.detail).toMatch(/fc, att without the instrument too/);

    // A target the person set in a mission is a reference, not a copy; a bound like 76.0 is no copy.
    const task = await runtime.tasks.create('Simulate a circuit', { start: false });
    await pool.query(
      "INSERT INTO chats (id, kind, title, bot_ids) VALUES ('c-known', 'group', 'filter', '{}')",
    );
    await pool.query(
      `INSERT INTO missions (id, chat_id, goal, criteria, hours, max_tasks, auto_approve, status, ends_at)
       VALUES ('m-known', 'c-known', 'A low-pass filter with its corner near 1026 Hz', $1, 1, 5, true, 'running', now() + interval '1 hour')`,
      [JSON.stringify([{ field: 'fc', target: 1026.14, tolerancePercent: 1 }])],
    );
    await pool.query("INSERT INTO chat_runs (chat_id, task_id) VALUES ('c-known', $1)", [task.id]);
    await presets.set(task.id, 'instrument', {
      ...filter,
      check: `
def check(r):
    fc = 1 / (2 * math.pi * 3.3e3 * 47e-9)
    if abs(r.get("fc", 0) - 1026.14) > 0.01 * 1026.14 or abs(r.get("fc", 0) - fc) > 0.005 * fc:
        return False, "corner off the target"
    if not (r.get("att", 0) > 1000.0):
        return False, "not 20 dB down"
    return abs(r["att"] - fc * math.sqrt(99)) < 0.01 * fc * math.sqrt(99), "corner on target, -20 dB a decade up"
`,
    });
    await runtime.tasks.start(task.id);
    await runtime.tasks.settled(task.id);
    await runtime.tasks.decide(task.id, { approved: true, by: 'user' });
    await runtime.tasks.settled(task.id);
    const onTarget = ((await runtime.tasks.get(task.id))?.state?.verification ??
      []) as CheckResult[];
    expect(onTarget[0]?.status, onTarget[0]?.detail).toBe('passed');

    const rejects = await run({
      ...filter,
      check: 'def check(r):\n    return abs(r.get("fc", 0) - 2000) < 1, "expected 2 kHz"',
    });
    expect(rejects.checks[0]?.status).toBe('failed');
    expect(rejects.checks[0]?.detail).toMatch(/rejects the result \(expected 2 kHz\)/);
    // The bot reading the result reads why its check failed, not only that it did.
    const card = await (
      runtime.chats.engine as unknown as { resultCard(id: string): Promise<{ lines: string[] }> }
    ).resultCard(rejects.taskId);
    expect(card.lines.join(' ')).toMatch(/Check failed \(\w+\): .*expected 2 kHz/);

    // Only the corner is judged: the -20 dB point would count for a mission unchecked.
    const half = await run({
      ...filter,
      check:
        'def check(r):\n    fc = 1 / (2 * math.pi * 3.3e3 * 47e-9)\n    return abs(r.get("fc", 0) - fc) < 0.005 * fc, "corner"',
    });
    expect(half.checks[0]?.status).toBe('failed');
    expect(half.checks[0]?.detail).toMatch(/does not look at att/);
  }, 600_000);

  it('rebuilds a dropped image from its pinned versions and calibrates it again before a run', async () => {
    const inst = await runtime.instruments.get(null, 'ngspice');
    if (!inst) throw new Error('no instrument');
    execFileSync('docker', ['image', 'rm', '-f', inst.image], { stdio: 'ignore' });
    const before = inst.calibratedAt;
    const { sim, checks } = await run(filter);
    expect(sim?.status, sim?.detail).toBe('done');
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
    const after = await runtime.instruments.get(null, 'ngspice');
    expect(after?.calibratedAt).not.toBe(before);
    expect(after?.status).toBe('calibrated');
  }, 900_000);

  it('works for another field the same way: psi4 hits exact and textbook energies, then a bond counts', async () => {
    const got = await runtime.instruments.fetch(null, 'bot-b', {
      id: 'psi4',
      packages: ['psi4'],
      purpose: 'quantum chemistry: SCF energies of small molecules',
    });
    expect(got.ok, got.ok ? '' : got.reason).toBe(true);
    const cases: CalibrationCase[] = [
      {
        name: 'hydrogen atom',
        program: psi4('0 2\nH 0 0 0', 'aug-cc-pv5z', 'uhf', 'e_h'),
        reference: 'summary({"e_h": -0.5})',
        tolerance_pct: 0.01,
        source: 'exact: -1/2 hartree for one electron around a proton',
      },
      {
        name: 'helium cation',
        program: psi4('1 2\nHe 0 0 0', 'aug-cc-pv5z', 'uhf', 'e_hep'),
        reference: 'summary({"e_hep": -2.0})',
        tolerance_pct: 0.01,
        source: 'exact: -Z^2/2 hartree for one electron, Z = 2',
      },
      {
        name: 'H2 minimal basis',
        program: psi4('units bohr\nH 0 0 0\nH 0 0 1.4', 'sto-3g', 'rhf', 'e_h2'),
        reference: 'summary({"e_h2": -1.1167})',
        tolerance_pct: 0.01,
        source:
          'Szabo and Ostlund, Modern Quantum Chemistry, table 3.11: RHF/STO-3G at R = 1.4 bohr',
      },
    ];
    const out = await runtime.instruments.calibrate(null, 'psi4', cases);
    expect(out.ok && out.instrument.status, out.ok ? out.instrument.note : out.reason).toBe(
      'calibrated',
    );

    // Its Python module imports directly, though Debian keeps it off the usual path.
    expect((await runtime.instruments.get(null, 'psi4'))?.pythonPaths).toContain(
      '/usr/lib/x86_64-linux-gnu',
    );
    const bond = await run({
      instrument: 'psi4',
      program: [
        'import psi4',
        'psi4.set_output_file("/tmp/p.out")',
        'psi4.geometry("units bohr\\nH 0 0 0\\nH 0 0 1.4")',
        'psi4.set_options({"basis": "cc-pvqz", "scf_type": "pk"})',
        'summary({"e_h2_hartree": psi4.energy("scf")})',
      ].join('\n'),
      check: `
def check(r):
    e = r.get("e_h2_hartree", 0)
    # Variational: above the exact energy of H2 (Kolos and Wolniewicz), and bound: below two H atoms.
    if not (-1.17447 < e < -1.0):
        return False, "E = %s hartree is outside (-1.17447, -1.0)" % e
    return True, "bound, and above the exact energy"
`,
    });
    expect(bond.sim?.status, bond.sim?.detail).toBe('done');
    expect(Number(bond.s.e_h2_hartree)).toBeCloseTo(-1.1335, 2);
    expect(bond.checks[0]?.status, bond.checks[0]?.detail).toBe('passed');

    // A bot looks at the interface of the version it has instead of guessing it.
    const look = await runtime.instruments.probe(
      null,
      'psi4',
      'import psi4\nprint(psi4.__version__)\nprint([n for n in dir(psi4.core) if "variable" in n.lower()][:8])\nraise ValueError("seen")',
    );
    expect(look.ok && look.printed).toMatch(/^1\.3/);
    expect(look.ok && look.printed).toMatch(/variable/);
    expect(look.ok && look.printed).toMatch(/ValueError: seen/);
  }, 900_000);

  it('works for molecular dynamics too: LAMMPS hits the Lennard-Jones law, then a crystal counts', async () => {
    const got = await runtime.instruments.fetch(null, 'bot-c', {
      id: 'lammps',
      packages: ['lammps'],
      purpose: 'molecular dynamics: energies and forces of particle systems',
    });
    expect(got.ok, got.ok ? '' : got.reason).toBe(true);
    const law =
      'the Lennard-Jones law U = 4(r^-12 - r^-6), F = 24(2 r^-13 - r^-7), in reduced units';
    const cases: CalibrationCase[] = [
      {
        name: 'pair energy at r = 1.5',
        ...lammps(dimer(1.5), { e_15: 'pe' }),
        reference: 'r = 1.5\nsummary({"e_15": 4 * (r**-12 - r**-6)})',
        tolerance_pct: 0.001,
        source: law,
      },
      {
        name: 'pair energy at the minimum',
        ...lammps(dimer(2 ** (1 / 6)), { e_min: 'pe' }),
        reference: 'summary({"e_min": -1.0})',
        tolerance_pct: 0.001,
        source: `${law}: the well depth is exactly one at r = 2^(1/6)`,
      },
      {
        name: 'repulsion at r = 1',
        ...lammps(dimer(1), { f_1: 'fx[2]' }),
        reference: 'r = 1.0\nsummary({"f_1": 24 * (2 * r**-13 - r**-7)})',
        tolerance_pct: 0.001,
        source: law,
      },
    ];
    const out = await runtime.instruments.calibrate(null, 'lammps', cases);
    expect(out.ok && out.instrument.status, out.ok ? out.instrument.note : out.reason).toBe(
      'calibrated',
    );

    // A crystal: the check sums the same law over the lattice itself, without LAMMPS.
    const crystal = lammps(
      'boundary p p p\nlattice fcc 1.0\nregion box block 0 4 0 4 0 4\ncreate_box 1 box\ncreate_atoms 1 box',
      { e_atom: 'pe/atoms' },
    );
    const fcc = await run({
      instrument: 'lammps',
      ...crystal,
      // What the check needs to recompute it, kept under info so it counts for nothing itself.
      program: `${crystal.program}\nsummary(dict(json.load(open("/output/summary.json")), info={"density": 1, "cutoff": 2.5}))`,
      check: `
def check(r):
    a = (4 / r["info"]["density"]) ** (1 / 3)
    rc = r["info"]["cutoff"]
    basis = [(0, 0, 0), (0.5, 0.5, 0), (0.5, 0, 0.5), (0, 0.5, 0.5)]
    e = 0.0
    for i in range(-3, 4):
        for j in range(-3, 4):
            for k in range(-3, 4):
                for b in basis:
                    d = math.sqrt(((i + b[0]) * a) ** 2 + ((j + b[1]) * a) ** 2 + ((k + b[2]) * a) ** 2)
                    if 0 < d < rc:
                        e += 0.5 * 4 * (d ** -12 - d ** -6)
    if abs(r.get("e_atom", 0) - e) > 1e-6 * abs(e):
        return False, "E/atom %s, the lattice sum gives %s" % (r.get("e_atom"), e)
    return True, "E/atom %.6f is the lattice sum of the Lennard-Jones law" % e
`,
    });
    expect(fcc.sim?.status, fcc.sim?.detail).toBe('done');
    expect(Number(fcc.s.e_atom)).toBeLessThan(-6);
    expect(fcc.checks[0]?.status, fcc.checks[0]?.detail).toBe('passed');

    // A number the instrument printed in a probe cannot come back as a calibration reference.
    const seen = await runtime.instruments.probe(
      null,
      'lammps',
      'print(run(["lmp", "-in", "in.lj", "-log", "none"]).stdout)',
      lammps(dimer(1.2), { e_12: 'pe' }).files,
    );
    const printed = seen.ok ? (/e_12 = (-?[0-9.]+)/.exec(seen.printed)?.[1] ?? '') : '';
    expect(printed).toMatch(/^-0\.\d{6,}/);
    const echoed = await runtime.instruments.calibrate(null, 'lammps', [
      ...cases.slice(0, 2),
      {
        name: 'pair energy at r = 1.2',
        ...lammps(dimer(1.2), { e_12: 'pe' }),
        reference: `summary({"e_12": ${printed}})`,
        tolerance_pct: 0.001,
        source: 'an independent scan',
      },
    ]);
    expect(echoed.ok && echoed.instrument.status).toBe('failed');
    expect(echoed.ok && echoed.instrument.note).toMatch(/a number this instrument printed before/);
  }, 900_000);

  // Opt-in: RUN_DFT_TESTS=1 (a 1.2 GB image from Debian, then about five minutes on two cpus).
  it.skipIf(process.env.RUN_DFT_TESTS !== '1')(
    'works for materials too: GPAW hits published PBE lattice constants, then a crystal counts',
    async () => {
      const got = await runtime.instruments.fetch(null, 'bot-d', {
        id: 'gpaw',
        packages: ['gpaw'],
        purpose: 'density functional theory: energies and lattice constants of crystals',
      });
      expect(got.ok, got.ok ? '' : got.reason).toBe(true);
      const table =
        'Haas, Tran and Blaha, Phys. Rev. B 79, 085104 (2009), table: PBE lattice constants';
      const cases: CalibrationCase[] = [
        {
          name: 'silicon, diamond structure',
          program: gpawLattice('a_si', 'Si', 'diamond', 5.47),
          reference: 'summary({"a_si": 5.469})',
          tolerance_pct: 1,
          source: table,
        },
        {
          name: 'diamond',
          program: gpawLattice('a_c', 'C', 'diamond', 3.57),
          reference: 'summary({"a_c": 3.574})',
          tolerance_pct: 1,
          source: table,
        },
        {
          name: 'aluminium, fcc',
          program: gpawLattice('a_al', 'Al', 'fcc', 4.04, { kpts: 6, metal: true }),
          reference: 'summary({"a_al": 4.040})',
          tolerance_pct: 1,
          source: table,
        },
      ];
      const out = await runtime.instruments.calibrate(null, 'gpaw', cases);
      expect(out.ok && out.instrument.status, out.ok ? out.instrument.note : out.reason).toBe(
        'calibrated',
      );

      // A crystal no calibration case is: germanium. Its check judges the lattice constant by the
      // volume the run kept, and by where PBE puts it (above experiment, 5.658 A, by 1 to 3 %).
      const ge = await run({
        instrument: 'gpaw',
        program: gpawLattice('lattice_constant_angstrom', 'Ge', 'diamond', 5.76),
        check: `
def check(r):
    a = r.get("lattice_constant_angstrom", 0)
    v0 = r.get("info", {}).get("v0", 0)
    if abs((4 * v0) ** (1 / 3) - a) > 1e-6:
        return False, "a does not follow from the volume"
    if not (5.658 * 1.01 < a < 5.658 * 1.03):
        return False, "a = %s is not where PBE puts germanium" % a
    return True, "a follows from the volume and PBE overestimates as it should"
`,
      });
      expect(ge.sim?.status, ge.sim?.detail).toBe('done');
      expect(ge.checks[0]?.status, ge.checks[0]?.detail).toBe('passed');
    },
    1_800_000,
  );

  it('works for statistics too: R hits NIST certified regressions, then a fit counts', async () => {
    const got = await runtime.instruments.fetch(null, 'bot-e', {
      id: 'rstats',
      packages: ['r-base-core'],
      purpose: 'statistics: least squares and models in R',
    });
    expect(got.ok, got.ok ? '' : got.reason).toBe(true);
    const nist = 'NIST StRD linear regression, certified values (itl.nist.gov/div898/strd)';
    const wampler = Array.from({ length: 21 }, (_, x) => [
      1 + x + x ** 2 + x ** 3 + x ** 4 + x ** 5,
      x,
    ]);
    const cases: CalibrationCase[] = [
      {
        name: 'Norris, a straight line (lower difficulty)',
        ...rFit('y,x', NORRIS, 'y ~ x', ['b0', 'b1']),
        reference: 'summary({"b0": -0.262323073774029, "b1": 1.00211681802045})',
        tolerance_pct: 1e-6,
        source: `${nist}: Norris`,
      },
      {
        name: 'Longley, six collinear predictors (higher difficulty)',
        ...rFit('y,x1,x2,x3,x4,x5,x6', LONGLEY, 'y ~ .', [
          'b0',
          'b1',
          'b2',
          'b3',
          'b4',
          'b5',
          'b6',
        ]),
        reference:
          'summary({"b0": -3482258.63459582, "b1": 15.0618722713733, "b6": 1829.15146461355})',
        tolerance_pct: 1e-5,
        source: `${nist}: Longley`,
      },
      {
        name: 'Wampler1, an exact fifth-degree polynomial',
        ...rFit('y,x', wampler, 'y ~ x + I(x^2) + I(x^3) + I(x^4) + I(x^5)', [
          'b0',
          'b1',
          'b2',
          'b3',
          'b4',
          'b5',
        ]),
        // y = 1 + x + ... + x^5 exactly, so every coefficient is one.
        reference: 'summary({"b0": 1.0, "b3": 1.0, "b5": 1.0})',
        tolerance_pct: 1e-5,
        source: `${nist}: Wampler1`,
      },
    ];
    const out = await runtime.instruments.calibrate(null, 'rstats', cases);
    expect(out.ok && out.instrument.status, out.ok ? out.instrument.note : out.reason).toBe(
      'calibrated',
    );

    // Pontius (load cell calibration): the check proves least squares without R. The residual
    // of the best fit stands at right angles to every column, so X^T r is zero up to rounding.
    const rows = PONTIUS_Y.map((y, i) => [y, 150_000 * ((i % 20) + 1)]);
    const fit = await run({
      instrument: 'rstats',
      ...rFit('y,x', rows, 'y ~ x + I(x^2)', ['b0', 'b1', 'b2']),
      check: `
def check(r):
    ys = ${JSON.stringify(PONTIUS_Y)}
    xs = [150000 * (i % 20 + 1) for i in range(len(ys))]
    b = [r.get("b0"), r.get("b1"), r.get("b2")]
    if any(not isinstance(v, (int, float)) for v in b):
        return False, "b0, b1 and b2 are not all there"
    res = [y - (b[0] + b[1] * x + b[2] * x * x) for x, y in zip(xs, ys)]
    ny = math.sqrt(sum(y * y for y in ys))
    for k in range(3):
        col = [x ** k for x in xs]
        g = sum(c * e for c, e in zip(col, res))
        if abs(g) > 1e-6 * math.sqrt(sum(c * c for c in col)) * ny:
            return False, "the residual is not orthogonal to x^%d (X^T r = %.3g): not the least-squares fit" % (k, g)
    return True, "the residual is orthogonal to 1, x and x^2: the least-squares fit"
`,
    });
    expect(fit.sim?.status, fit.sim?.detail).toBe('done');
    expect(fit.checks[0]?.status, fit.checks[0]?.detail).toBe('passed');
    // And it is the certified one.
    expect(Number(fit.s.b2)).toBeCloseTo(-0.316081871345029e-14, 22);
  }, 900_000);

  it('works for thermodynamics too: IAPWS-95 water hits NIST, then a steam state counts', async () => {
    const got = await runtime.instruments.fetch(null, 'bot-f', {
      id: 'iapws',
      packages: ['python3-iapws'],
      purpose: 'thermodynamics: properties of water and steam (IAPWS-95, IAPWS-IF97)',
    });
    expect(got.ok, got.ok ? '' : got.reason).toBe(true);
    // The NIST Chemistry WebBook evaluates IAPWS-95 with its own code (REFPROP), at nine digits.
    const webbook = 'NIST Chemistry WebBook, thermophysical properties of water (IAPWS-95)';
    const state = (T: number, P: number) => ({
      program: `from iapws import IAPWS95\nw = IAPWS95(T=${T}, P=${P})\nsummary({"rho": w.rho, "h": w.h, "s": w.s})`,
    });
    const cases: CalibrationCase[] = [
      {
        name: 'liquid water at 300 K and 0.1 MPa',
        ...state(300, 0.1),
        reference: 'summary({"rho": 996.556340, "h": 112.653680, "s": 0.393062434})',
        tolerance_pct: 1e-3,
        source: webbook,
      },
      {
        name: 'steam at 500 K and 1 MPa',
        ...state(500, 1),
        reference: 'summary({"rho": 4.53229427, "h": 2891.21830, "s": 6.82499438})',
        tolerance_pct: 1e-3,
        source: webbook,
      },
      {
        name: 'supercritical water at 700 K and 30 MPa',
        ...state(700, 30),
        reference: 'summary({"rho": 184.236786, "h": 2631.43982, "s": 5.17538061})',
        tolerance_pct: 1e-3,
        source: webbook,
      },
    ];
    const out = await runtime.instruments.calibrate(null, 'iapws', cases);
    expect(out.ok && out.instrument.status, out.ok ? out.instrument.note : out.reason).toBe(
      'calibrated',
    );

    // Steam at 5 MPa around 600 K: the check needs no steam table. At constant pressure
    // dh = T ds, so the enthalpy and entropy of two near states must agree with their temperature.
    const steam = await run({
      instrument: 'iapws',
      program: [
        'from iapws import IAPWS95',
        'a, b = IAPWS95(T=599.5, P=5), IAPWS95(T=600.5, P=5)',
        'summary({"h1": a.h, "s1": a.s, "h2": b.h, "s2": b.s, "info": {"T1": a.T, "T2": b.T, "P": 5}})',
      ].join('\n'),
      check: `
def check(r):
    try:
        dh, ds = r["h2"] - r["h1"], r["s2"] - r["s1"]
        t = (r["info"]["T1"] + r["info"]["T2"]) / 2
    except (KeyError, TypeError):
        return False, "h1, s1, h2, s2 and the two temperatures are not all there"
    if ds <= 0:
        return False, "the entropy does not rise with the temperature"
    if abs(dh / ds - t) > 1e-4 * t:
        return False, "dh/ds = %.6g K, but at constant pressure it must be T = %.6g K" % (dh / ds, t)
    if not 0 < dh / (r["info"]["T2"] - r["info"]["T1"]) < 20:
        return False, "the heat capacity is not that of steam"
    return True, "dh/ds = %.6g K is the temperature, as dh = T ds requires at constant pressure" % (dh / ds)
`,
    });
    expect(steam.sim?.status, steam.sim?.detail).toBe('done');
    expect(steam.checks[0]?.status, steam.checks[0]?.detail).toBe('passed');
  }, 900_000);

  it('works for astronomy too: ERFA hits the IAU definitions of time and rotation, then a sky counts', async () => {
    const got = await runtime.instruments.fetch(null, 'bot-g', {
      id: 'erfa',
      packages: ['python3-erfa'],
      purpose: 'astronomy: time scales and Earth rotation (the IAU SOFA routines)',
    });
    expect(got.ok, got.ok ? '' : got.reason).toBe(true);
    const cases: CalibrationCase[] = [
      {
        name: 'Julian date of 2000 January 1, 0h',
        program: 'import erfa\nd0, d = erfa.cal2jd(2000, 1, 1)\nsummary({"jd": float(d0 + d)})',
        reference: 'summary({"jd": 2451544.5})',
        tolerance_pct: 1e-9,
        source: 'the Julian date: J2000.0 is JD 2451545.0, at noon of 2000 January 1',
      },
      {
        name: 'Earth rotation angle at J2000.0',
        program: 'import erfa\nsummary({"era": float(erfa.era00(2451545.0, 0.0))})',
        reference: 'import math\nsummary({"era": 2 * math.pi * 0.7790572732640})',
        tolerance_pct: 1e-7,
        source: 'IAU 2000 Resolution B1.8: ERA = 2 pi (0.7790572732640 + 1.00273781191135448 Tu)',
      },
      {
        name: 'Greenwich mean sidereal time at 0h UT1 on 2000 January 1',
        program: 'import erfa\nsummary({"gmst": float(erfa.gmst82(2451544.5, 0.0))})',
        reference: [
          'import math',
          't = (2451544.5 - 2451545.0) / 36525',
          's = 24110.54841 + 8640184.812866 * t + 0.093104 * t**2 - 6.2e-6 * t**3',
          'summary({"gmst": (s % 86400) / 86400 * 2 * math.pi})',
        ].join('\n'),
        tolerance_pct: 1e-6,
        source: 'IAU 1982 GMST (Aoki et al., A&A 105, 359, 1982), at 0h UT1',
      },
    ];
    const out = await runtime.instruments.calibrate(null, 'erfa', cases);
    expect(out.ok && out.instrument.status, out.ok ? out.instrument.note : out.reason).toBe(
      'calibrated',
    );

    // Where the sky stands on three nights: the check needs no ERFA, the IAU definition does.
    const sky = await run({
      instrument: 'erfa',
      program: [
        'import erfa',
        'jd = [2460676.5, 2460800.25, 2461000.75]',
        'summary({**{"era_%d" % i: float(erfa.era00(d, 0.0)) for i, d in enumerate(jd)}, "info": {"jd": jd}})',
      ].join('\n'),
      check: `
def check(r):
    jd = r.get("info", {}).get("jd") or []
    if len(jd) != 3:
        return False, "the three dates are not under info"
    for i, d in enumerate(jd):
        v = r.get("era_%d" % i)
        if not isinstance(v, (int, float)):
            return False, "era_%d is missing" % i
        want = 2 * math.pi * ((0.7790572732640 + 1.00273781191135448 * (d - 2451545.0)) % 1.0)
        if abs(v - want) > 1e-9:
            return False, "era_%d = %.12f rad, the IAU definition gives %.12f" % (i, v, want)
    return True, "all three angles follow the IAU 2000 definition of the Earth rotation angle"
`,
    });
    expect(sky.sim?.status, sky.sim?.detail).toBe('done');
    expect(sky.checks[0]?.status, sky.checks[0]?.detail).toBe('passed');
  }, 900_000);

  it('takes input files as given, and says why the program failed', async () => {
    const netlist =
      'V1 in 0 DC 0 AC 1\nR1 in out 3.3k\nC1 out 0 47n\n.control\nac dec 1000 10 1meg\nmeas ac fc WHEN vdb(out)=-3.0103\nmeas ac att WHEN vdb(out)=-20\n.endc\n.end\n';
    const given = await run({
      ...filter,
      files: { 'f.cir': `* given as a file\n${netlist}` },
      program: [
        'out = subprocess.run(["ngspice", "-b", "f.cir"], capture_output=True, text=True).stdout',
        'v = {k: float(re.search(r"^" + k + r"\\s*=\\s*([-+0-9.eE]+)", out, re.M).group(1)) for k in ("fc", "att")}',
        'summary(v)',
      ].join('\n'),
    });
    expect(given.sim?.status, given.sim?.detail).toBe('done');
    expect(given.checks[0]?.status, given.checks[0]?.detail).toBe('passed');

    // A program that exits 3 is not an error by itself; parsing nothing from it is, and the error
    // says how the command ended.
    const broken = await run({
      ...filter,
      program: 'r = run(["sh", "-c", "echo boom >&2; exit 3"])\nsummary({"fc": float(r.stdout)})',
    });
    expect(broken.sim?.status).toBe('failed');
    expect(broken.sim?.detail).toMatch(/exit code 3/);
    expect(broken.sim?.detail).toMatch(/boom/);
    expect(broken.sim?.detail).toMatch(/this is ngspice=\S+: interfaces differ between versions/);
    expect(broken.sim?.detail).toMatch(/could not convert string to float/);
    expect(broken.sim?.detail).not.toMatch(/main\.py/);

    const diverged = await run({
      ...filter,
      program:
        'open("/tmp/solver.log", "w").write("step 11 ok\\nthe solver diverged at step 12\\n")\nraise ValueError("no result")',
    });
    expect(diverged.sim?.detail).toMatch(/diverged at step 12/);
    expect(diverged.sim?.detail).toMatch(/ValueError: no result/);

    // A name from another version: the error says which names this one has that look like it.
    const renamed = await run({ ...filter, program: 'summary({"fc": json.dumpz({})})' });
    expect(renamed.sim?.detail, renamed.sim?.detail).toMatch(
      /this version has no dumpz; its nearest names: dump, dumps/,
    );

    // A key that is not set: the error names the keys that are and look like it.
    const keyed = await run({
      ...filter,
      program: 'res = {"cutoff_hz": 1.0, "gain_db": 2.0}\nsummary({"fc": res["cutoff frequency"]})',
    });
    expect(keyed.sim?.detail, keyed.sim?.detail).toMatch(
      /cutoff frequency is not set here; what is set and looks like it: cutoff_hz/,
    );
  }, 600_000);
});
