import { readFile } from 'node:fs/promises';
import type { DockerRunner } from '../sandbox/docker-runner.ts';
import { buildLabCode } from './engines.ts';
import { FEM_ENGINE, FEM_IMAGE } from './fem.ts';

/**
 * A real solver in front of the bench.
 *
 * Some recipes cannot be answered by arithmetic on published tables: they need a program that
 * solves the physics. That program lives in its own image, with its own data, and it runs before
 * the bench does — offline, no network, a fixed script that takes values and never code. What
 * comes back is numbers plus what it took to get them: the program, its version, its settings and
 * how long it ran. The bench then holds those numbers against the crystal and the literature, and
 * says in its own words that a second program agreeing is not the world agreeing.
 */

/** The image the lab's density-functional solver lives in; the tag is the instrument's own. */
export const GPAW_IMAGE = process.env.GPAW_IMAGE || 'reality-instrument-gpaw:7f9099a4d844';

/** Face-centred cubic metals the shipped PAW datasets cover. Nothing else is offered or run. */
export const FCC_METALS = [
  'aluminium',
  'nickel',
  'copper',
  'palladium',
  'silver',
  'gold',
  'lead',
] as const;

const SYMBOL: Record<string, string> = {
  aluminium: 'Al',
  aluminum: 'Al',
  nickel: 'Ni',
  copper: 'Cu',
  palladium: 'Pd',
  silver: 'Ag',
  gold: 'Au',
  lead: 'Pb',
};

/** A starting lattice constant per metal, in ångström: the equation of state is fitted around it. */
const START: Record<string, number> = {
  Al: 4.05,
  Ni: 3.52,
  Cu: 3.61,
  Pd: 3.89,
  Ag: 4.09,
  Au: 4.08,
  Pb: 4.95,
};

/**
 * Two settings, not one. The coarse grid and the finer one must land on the same answer; what
 * they differ by is the numerical error, and it goes into the error range rather than being
 * swept under it.
 */
const COARSE = { cutoff: 340, kpts: 6 };
const FINE = { cutoff: 400, kpts: 8 };

export interface SolvedVariant {
  variant: string;
  symbol: string;
  a_coarse: number;
  a_fine: number;
  program: string;
  version: string;
  settings_coarse: string;
  settings_fine: string;
  seconds: number;
}

/** Runs in the solver's image: values in, numbers out, and nothing of the caller's is executed. */
const GPAW_CODE = String.raw`
import json, sys, time

try:
    import gpaw
    from ase.build import bulk
    from ase.eos import EquationOfState
    from gpaw import GPAW, PW, FermiDirac
except ImportError as e:
    print(json.dumps({"error": "The solver image has no GPAW in it (%s)." % e}), file=sys.stderr)
    raise SystemExit(3)

with open("/input/solve.json", encoding="utf-8") as fh:
    ask = json.load(fh)


def lattice(symbol, a0, cutoff, kpts):
    """The equilibrium lattice constant, from the energy over five volumes around a0."""
    vols, enes = [], []
    for s in (0.96, 0.98, 1.00, 1.02, 1.04):
        at = bulk(symbol, "fcc", a=a0 * s)
        at.calc = GPAW(
            mode=PW(cutoff), xc="PBE", kpts=(kpts, kpts, kpts),
            occupations=FermiDirac(0.1), txt=None,
        )
        enes.append(at.get_potential_energy())
        vols.append(at.get_volume())
    v0, _e0, _B = EquationOfState(vols, enes, eos="birchmurnaghan").fit()
    return (4.0 * v0) ** (1.0 / 3.0)


out = []
for item in ask["variants"]:
    t0 = time.time()
    sym, a0 = item["symbol"], float(item["start"])
    coarse = lattice(sym, a0, ask["coarse"]["cutoff"], ask["coarse"]["kpts"])
    fine = lattice(sym, coarse, ask["fine"]["cutoff"], ask["fine"]["kpts"])
    out.append({
        "variant": item["variant"],
        "symbol": sym,
        "a_coarse": round(coarse, 5),
        "a_fine": round(fine, 5),
        "program": "GPAW, density-functional theory with PBE and projector-augmented waves",
        "version": "GPAW %s" % gpaw.__version__,
        "settings_coarse": "plane waves to %d eV, %d^3 k-points, Fermi smearing 0.1 eV, "
        "five volumes, Birch-Murnaghan" % (ask["coarse"]["cutoff"], ask["coarse"]["kpts"]),
        "settings_fine": "plane waves to %d eV, %d^3 k-points, Fermi smearing 0.1 eV, "
        "five volumes, Birch-Murnaghan" % (ask["fine"]["cutoff"], ask["fine"]["kpts"]),
        "seconds": round(time.time() - t0, 1),
    })

print(json.dumps({"solved": out}))
`;

/** A solver run takes minutes, not seconds: five volumes twice over, for every variant. */
const SOLVER_LIMITS = { timeoutMs: 1_500_000, memoryMb: 4096, cpus: 2 };

export class SolverRefused extends Error {}

/**
 * Solves every variant named, in the solver's own image. Throws SolverRefused with words a person
 * can act on: an unknown metal, a missing image, a run that did not finish.
 */
export async function solveFcc(
  runner: Pick<DockerRunner, 'run' | 'imageExists'>,
  names: readonly string[],
  write: (name: string, text: string) => Promise<string>,
): Promise<SolvedVariant[]> {
  const variants = names.map((name) => {
    const symbol = SYMBOL[name.trim().toLowerCase()];
    if (!symbol) {
      throw new SolverRefused(
        `The solver has no crystal for "${name}". It knows ${FCC_METALS.join(', ')}.`,
      );
    }
    return { variant: name, symbol, start: START[symbol] };
  });

  if (!(await runner.imageExists(GPAW_IMAGE))) {
    throw new SolverRefused(
      `The solver image ${GPAW_IMAGE} is not on this machine, so nothing can be computed from ` +
        'first principles here.',
    );
  }

  const path = await write('solve.json', JSON.stringify({ variants, coarse: COARSE, fine: FINE }));
  const result = await runner.run({
    code: GPAW_CODE,
    inputs: [{ name: 'solve.json', hostPath: path }],
    image: GPAW_IMAGE,
    limits: SOLVER_LIMITS,
  });
  try {
    if (result.status !== 'succeeded') {
      throw new SolverRefused(solverReason(result.stderr, result.status));
    }
    const last = result.stdout.trim().split('\n').at(-1) ?? '';
    const parsed = JSON.parse(last) as { solved?: SolvedVariant[] };
    if (!parsed.solved?.length) throw new SolverRefused('The solver returned no numbers.');
    return parsed.solved;
  } catch (e) {
    if (e instanceof SolverRefused) throw e;
    throw new SolverRefused(`The solver's answer could not be read: ${(e as Error).message}`);
  } finally {
    await result.cleanup();
  }
}

function solverReason(stderr: string, status: string): string {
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
  if (status === 'timeout') {
    return 'The solver ran out of time. Ask it for fewer metals at once.';
  }
  const tail = stderr.trim().split('\n').slice(-2).join(' ').slice(0, 300);
  return `The solver ${status}${tail ? `: ${tail}` : '.'}`;
}

/* ---------------------------------------------------------------------------------------------
 * The second solver: a beam, solved as a solid.
 *
 * The structures lab already computes a part by finite elements for a bot. The bench asks it the
 * same question a textbook asks, and then checks the answer against the textbook itself. Nothing
 * of beam theory reaches the solver: it meshes a block, clamps one end, pushes on the other and
 * solves for displacements. What comes back is the deflection on two meshes, the material it
 * used, and which programs did it.
 * ------------------------------------------------------------------------------------------- */

/** A beam as the form asks for it. Everything in millimetres and newtons. */
export interface AskedBeam {
  name: string;
  length_mm: number;
  width_mm: number;
  height_mm: number;
  force_N: number;
  material?: string;
}

export interface SolvedBeam {
  variant: string;
  length_mm: number;
  width_mm: number;
  height_mm: number;
  force_N: number;
  fem_displacement_mm: number;
  coarse_displacement_mm: number;
  E_MPa: number;
  nu: number;
  nodes: number;
  mesh_mm: number;
  solve_s: number;
  program: string;
  version: string;
  settings: string;
  settings_coarse: string;
}

/** A beam has to be a beam: four times as long as it is deep, or theory has nothing to say. */
const SLENDEST = 2;

function askedBeam(row: Record<string, unknown>): AskedBeam {
  const name = String(row.name ?? '').trim();
  if (!name) throw new SolverRefused('Every beam needs a name.');
  const num = (key: string): number => {
    const got = Number(row[key]);
    if (!Number.isFinite(got) || got <= 0) {
      throw new SolverRefused(`${name} needs a ${key.replace(/_/g, ' ')} greater than zero.`);
    }
    return got;
  };
  const beam = {
    name,
    length_mm: num('length_mm'),
    width_mm: num('width_mm'),
    height_mm: num('height_mm'),
    force_N: num('force_N'),
    material: String(row.material ?? 'steel_s355'),
  };
  if (beam.length_mm < SLENDEST * beam.height_mm) {
    throw new SolverRefused(
      `${name} is ${beam.length_mm} mm long and ${beam.height_mm} mm deep, which is a block, ` +
        'not a beam. Beam theory has nothing to say about it, so there would be nothing to hold ' +
        'the solver against.',
    );
  }
  return beam;
}

export async function solveBeams(
  runner: Pick<DockerRunner, 'run' | 'imageExists'>,
  rows: readonly Record<string, unknown>[],
  write: (name: string, text: string) => Promise<string>,
): Promise<SolvedBeam[]> {
  const beams = rows.map(askedBeam);
  if (!(await runner.imageExists(FEM_IMAGE))) {
    throw new SolverRefused(
      `The structures image ${FEM_IMAGE} is not on this machine, so no beam can be solved here.`,
    );
  }
  const solved: SolvedBeam[] = [];
  for (const beam of beams) {
    // One beam, one container: the engine solves a single shape, on two meshes, by itself.
    const built = buildLabCode(FEM_ENGINE, {
      shape: 'beam',
      length_mm: beam.length_mm,
      width_mm: beam.width_mm,
      height_mm: beam.height_mm,
      force_N: beam.force_N,
      material: beam.material,
    });
    if ('error' in built) throw new SolverRefused(`${beam.name}: ${built.error}`);
    const result = await runner.run({
      code: built.code,
      image: FEM_IMAGE,
      limits: { timeoutMs: 900_000, memoryMb: 3072, cpus: 2, ...FEM_ENGINE.limits },
    });
    try {
      if (result.status !== 'succeeded') {
        throw new SolverRefused(solverReason(result.stderr, result.status));
      }
      const file = result.outputs.find((o) => o.name === 'summary.json');
      if (!file) throw new SolverRefused(`${beam.name}: the solver wrote no summary.`);
      const got = JSON.parse(await readFile(file.path, 'utf8')) as Record<string, number> & {
        versions?: Record<string, string>;
      };
      const need = (key: string): number => {
        const value = Number(got[key]);
        if (!Number.isFinite(value)) {
          throw new SolverRefused(`${beam.name}: the solver said nothing about ${key}.`);
        }
        return value;
      };
      const calculix = got.versions?.calculix ?? 'unstated';
      solved.push({
        variant: beam.name,
        length_mm: beam.length_mm,
        width_mm: beam.width_mm,
        height_mm: beam.height_mm,
        force_N: beam.force_N,
        fem_displacement_mm: need('fem_displacement_mm'),
        coarse_displacement_mm: need('coarse_displacement_mm'),
        E_MPa: need('E_MPa'),
        nu: need('nu'),
        nodes: need('nodes'),
        mesh_mm: need('mesh_mm'),
        solve_s: need('solve_s'),
        program:
          `CalculiX ${calculix}, linear static, small strains, linear-elastic, ` +
          'second-order tetrahedra meshed by Gmsh',
        version: `ccx ${calculix}, FreeCAD ${got.versions?.freecad ?? 'unstated'}`,
        settings: `clamped at one end, ${beam.force_N} N down at the free end, mesh ${need('mesh_mm')} mm, ${need('nodes')} nodes`,
        settings_coarse: `the same beam on a ${Number(got.coarse_mesh_mm ?? 0)} mm mesh`,
      });
    } finally {
      await result.cleanup();
    }
  }
  await write('solve.json', JSON.stringify({ solved }, null, 1));
  return solved;
}
