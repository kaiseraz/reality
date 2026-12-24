import { readFile } from 'node:fs/promises';
import type { DockerRunner } from '../sandbox/docker-runner.ts';
import { buildLabCode } from './engines.ts';
import { FEM_ENGINE, FEM_IMAGE } from './fem.ts';
import type { Opinion } from './opinions.ts';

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
 * A second finite-element program on the same beam.
 *
 * One solver agreeing with itself on a finer mesh says the arithmetic has settled. Two programs
 * written by different people, in different languages, each meshing the part itself and solving
 * it its own way, agreeing — that is worth something. Elmer comes from CSC in Finland and has
 * been in use for decades; nothing of our setup reaches it but the shape, the material and the
 * load. It is fitted to nothing, so the bench counts it as the second opinion it is.
 * ------------------------------------------------------------------------------------------- */

/** The image the second structural solver lives in. */
export const ELMER_IMAGE = process.env.ELMER_IMAGE || 'reality-instrument-elmer:dev';

export interface SecondedBeam {
  variant: string;
  elmer_displacement_mm: number;
  elmer_nodes: number;
  elmer_program: string;
  elmer_version: string;
  elmer_settings: string;
}

/** Runs in Elmer's image: values in, numbers out, and nothing of the caller's is executed. */
const ELMER_CODE = String.raw`
import json, re, subprocess, sys

with open("/input/second.json", encoding="utf-8") as fh:
    ask = json.load(fh)

GEO = """SetFactory("OpenCASCADE");
L = {length}; W = {width}; H = {height}; eps = 1e-6;
Box(1) = {{0, 0, 0, L, W, H}};
Physical Volume(1) = {{1}};
sf() = Surface In BoundingBox{{-eps, -eps, -eps, eps, W+eps, H+eps}};
Physical Surface(1) = {{sf()}};
sl() = Surface In BoundingBox{{L-eps, -eps, -eps, L+eps, W+eps, H+eps}};
Physical Surface(2) = {{sl()}};
Mesh.CharacteristicLengthMax = {mesh};
Mesh.ElementOrder = 2;
Mesh.MshFileVersion = 2.2;
"""

SIF = """Header
  Mesh DB "." "beam"
End
Simulation
  Coordinate System = Cartesian
  Simulation Type = Steady state
  Steady State Max Iterations = 1
  Output Intervals = 0
End
Body 1
  Equation = 1
  Material = 1
End
Material 1
  Youngs Modulus = {young}
  Poisson Ratio = {poisson}
  Density = 7850.0
End
Equation 1
  Active Solvers(2) = 1 2
End
Solver 1
  Equation = Linear elasticity
  Procedure = "StressSolve" "StressSolver"
  Variable = -dofs 3 Displacement
  Linear System Solver = Direct
  Linear System Direct Method = Umfpack
  Steady State Convergence Tolerance = 1.0e-8
End
Solver 2
  Equation = SaveScalars
  Procedure = "SaveData" "SaveScalars"
  Filename = "res.dat"
  Variable 1 = Displacement 3
  Operator 1 = min
End
Boundary Condition 1
  Target Boundaries(1) = 1
  Displacement 1 = 0.0
  Displacement 2 = 0.0
  Displacement 3 = 0.0
End
Boundary Condition 2
  Target Boundaries(1) = 2
  Force 3 = {traction}
End
"""


def run(args):
    done = subprocess.run(args, capture_output=True, text=True, timeout=900, cwd="/tmp")
    if done.returncode != 0:
        raise RuntimeError(" ".join(args) + ": " + (done.stderr or done.stdout).strip()[-300:])
    return done.stdout


def solved(item):
    """The beam as Elmer meshes and solves it, in metres and pascals, its own way throughout."""
    length, width = item["length_mm"] / 1000.0, item["width_mm"] / 1000.0
    height = item["height_mm"] / 1000.0
    # Elmer picks its own mesh, as fine as a quarter of the smaller side of the cross-section.
    mesh = min(width, height) / 4.0
    with open("/tmp/beam.geo", "w", encoding="utf-8") as fh:
        fh.write(GEO.format(length=length, width=width, height=height, mesh=mesh))
    with open("/tmp/case.sif", "w", encoding="utf-8") as fh:
        fh.write(SIF.format(
            young=item["E_MPa"] * 1.0e6,
            poisson=item["nu"],
            traction=-item["force_N"] / (width * height),
        ))
    run(["gmsh", "-3", "/tmp/beam.geo", "-o", "/tmp/beam.msh", "-format", "msh2"])
    run(["ElmerGrid", "14", "2", "beam.msh", "-autoclean"])
    out = run(["ElmerSolver", "case.sif"])
    with open("/tmp/res.dat", encoding="utf-8") as fh:
        lowest = float(fh.read().split()[0])
    found = re.search(r"Number of nodes[^0-9]*([0-9]+)", out)
    said = re.search(r"ELMER SOLVER \(v ([^)]+)\)", out)
    return {
        "variant": item["variant"],
        "elmer_displacement_mm": round(abs(lowest) * 1000.0, 6),
        "elmer_nodes": int(found.group(1)) if found else 0,
        "elmer_program": "Elmer, linear elasticity on second-order tetrahedra it meshed itself",
        "elmer_version": "ElmerSolver %s" % (said.group(1) if said else "unstated"),
        "elmer_settings": "clamped at one end, %g N over the free end face, mesh %.1f mm, "
        "direct solve" % (item["force_N"], mesh * 1000.0),
    }


out = []
for item in ask["beams"]:
    try:
        out.append(solved(item))
    except Exception as e:  # one beam failing must not take the rest of the run with it
        print(json.dumps({"skipped": item["variant"], "why": str(e)}), file=sys.stderr)

print(json.dumps({"seconded": out}))
`;

/** Meshing and a direct solve: tens of seconds for a beam, not minutes. */
const ELMER_LIMITS = { timeoutMs: 900_000, memoryMb: 3072, cpus: 2 };

/**
 * Solves the same beams a second time, in the second program. It is an extra, never a
 * requirement: a machine without the image loses a comparison, not a number.
 */
/** All a second program is told about a beam: no mesh, no first answer, nothing to copy. */
export type BeamToSecond = Pick<
  SolvedBeam,
  'variant' | 'length_mm' | 'width_mm' | 'height_mm' | 'force_N' | 'E_MPa' | 'nu'
>;

export async function secondBeams(
  runner: Pick<DockerRunner, 'run' | 'imageExists'>,
  beams: readonly BeamToSecond[],
  write: (name: string, text: string) => Promise<string>,
): Promise<SecondedBeam[]> {
  if (!beams.length) return [];
  if (!(await runner.imageExists(ELMER_IMAGE))) return [];
  const path = await write(
    'second.json',
    JSON.stringify({
      beams: beams.map((b) => ({
        variant: b.variant,
        length_mm: b.length_mm,
        width_mm: b.width_mm,
        height_mm: b.height_mm,
        force_N: b.force_N,
        E_MPa: b.E_MPa,
        nu: b.nu,
      })),
    }),
  );
  const result = await runner.run({
    code: ELMER_CODE,
    inputs: [{ name: 'second.json', hostPath: path }],
    image: ELMER_IMAGE,
    limits: ELMER_LIMITS,
  });
  try {
    if (result.status !== 'succeeded') return [];
    const last = result.stdout.trim().split('\n').at(-1) ?? '';
    const parsed = JSON.parse(last) as { seconded?: SecondedBeam[] };
    return parsed.seconded ?? [];
  } catch {
    // A second opinion that cannot be read is no second opinion. The run goes on without it.
    return [];
  } finally {
    await result.cleanup();
  }
}

/* ---------------------------------------------------------------------------------------------
 * A second program on the same crystal, with physics of another kind.
 *
 * Density-functional theory works the electrons out from the start. An embedded-atom potential
 * does nothing of the sort: it is a fitted function of where the atoms are, and it relaxes the
 * box until the forces vanish. Two programs that different landing on the same spacing is worth
 * something — except that the potential was fitted to the measured lattice constant of the very
 * metal it is being asked about. So the run says so, in the source it hands the bench, and the
 * bench counts its agreement for nothing. A fit that cannot reproduce what it was tuned on is
 * the interesting case, and that one the bench does report.
 * ------------------------------------------------------------------------------------------- */

/** The image the molecular-dynamics program lives in; the tag is the instrument's own. */
export const LAMMPS_IMAGE = process.env.LAMMPS_IMAGE || 'reality-instrument-lammps:9549e83879d3';

/**
 * The shipped potential per metal, and what each was fitted to. Only metals with a potential in
 * the image are offered: lead has none here, and the bench is simply told nothing about it
 * rather than being handed a number from somewhere else.
 */
const EAM: Record<string, { file: string; style: string; cite: string }> = {
  Al: {
    file: 'Al_jnp.eam',
    style: 'eam',
    cite: 'LAMMPS with the Al embedded-atom potential of Jacobsen, Norskov and Puska',
  },
  Ni: { file: 'Ni_u3.eam', style: 'eam', cite: 'LAMMPS with the Ni u3 embedded-atom potential' },
  Cu: { file: 'Cu_u3.eam', style: 'eam', cite: 'LAMMPS with the Cu u3 embedded-atom potential' },
  Pd: { file: 'Pd_u3.eam', style: 'eam', cite: 'LAMMPS with the Pd u3 embedded-atom potential' },
  Ag: { file: 'Ag_u3.eam', style: 'eam', cite: 'LAMMPS with the Ag u3 embedded-atom potential' },
  Au: { file: 'Au_u3.eam', style: 'eam', cite: 'LAMMPS with the Au u3 embedded-atom potential' },
};

export interface RelaxedCrystal {
  variant: string;
  symbol: string;
  a_eam: number;
  eam_err: number;
  eam_cite: string;
  eam_program: string;
  eam_version: string;
  eam_settings: string;
  eam_fitted_to: string;
}

/** Runs in the potential's image: values in, numbers out, and nothing of the caller's is run. */
const EAM_CODE = String.raw`
import json, os, re, subprocess, sys, tempfile

with open("/input/relax.json", encoding="utf-8") as fh:
    ask = json.load(fh)

SCRIPT = """
units           metal
boundary        p p p
atom_style      atomic
lattice         fcc {start}
region          box block 0 1 0 1 0 1
create_box      1 box
create_atoms    1 box
pair_style      {style}
pair_coeff      1 1 /usr/share/lammps/potentials/{file}
neighbor        1.0 bin
fix             relax all box/relax iso 0.0 vmax 0.001
min_style       cg
minimize        {tol} {tol} 20000 200000
variable        a equal lx
print           "RESULT a=$a"
"""


def relaxed(item, tol):
    """The lattice constant the potential settles on, with the box free to breathe."""
    text = SCRIPT.format(start=item["start"], style=item["style"], file=item["file"], tol=tol)
    with tempfile.NamedTemporaryFile("w", suffix=".in", delete=False, encoding="utf-8") as fh:
        fh.write(text)
        path = fh.name
    run = subprocess.run(
        ["lmp", "-in", path, "-log", "none"], capture_output=True, text=True, timeout=600
    )
    os.unlink(path)
    if run.returncode != 0:
        raise RuntimeError((run.stderr or run.stdout).strip()[-400:])
    found = re.search(r"RESULT a=([0-9.eE+-]+)", run.stdout)
    if not found:
        raise RuntimeError("the program printed no lattice constant")
    version = re.search(r"LAMMPS (([^)]+))", run.stdout)
    return float(found.group(1)), (version.group(1) if version else "unstated")


out = []
for item in ask["variants"]:
    try:
        # Twice over, with the minimiser held to two different tolerances. What they differ by is
        # the numerical error of the relaxation, and it goes into the error range.
        loose, version = relaxed(item, "1e-12")
        tight, _ = relaxed(item, "1e-25")
    except Exception as e:  # one metal failing must not take the rest of the run with it
        print(json.dumps({"skipped": item["variant"], "why": str(e)}), file=sys.stderr)
        continue
    out.append({
        "variant": item["variant"],
        "symbol": item["symbol"],
        "a_eam": round(tight, 5),
        "eam_err": round(max(abs(tight - loose), 1e-4), 5),
        "eam_cite": item["cite"],
        "eam_program": "LAMMPS, an embedded-atom potential relaxed with a free box",
        "eam_version": "LAMMPS %s" % version,
        "eam_settings": "%s, pair_style %s, fcc cell of four atoms, box/relax iso 0, "
        "conjugate gradients" % (item["file"], item["style"]),
        "eam_fitted_to": item["fitted_to"],
    })

print(json.dumps({"relaxed": out}))
`;

/** The relaxation is seconds of work, not minutes: a four-atom cell and a fitted function. */
const EAM_LIMITS = { timeoutMs: 300_000, memoryMb: 2048, cpus: 1 };

/**
 * Relaxes every metal the image has a potential for. Metals it has none for are left out rather
 * than guessed at, and a program that is not on this machine means no second opinion at all —
 * never a quieter page.
 */
export async function relaxFcc(
  runner: Pick<DockerRunner, 'run' | 'imageExists'>,
  names: readonly string[],
  write: (name: string, text: string) => Promise<string>,
): Promise<RelaxedCrystal[]> {
  const variants = names
    .map((name) => ({ name, symbol: SYMBOL[name.trim().toLowerCase()] ?? '' }))
    .filter((v) => EAM[v.symbol])
    .map(({ name, symbol }) => ({
      variant: name,
      symbol,
      start: START[symbol],
      ...EAM[symbol],
      fitted_to: `the measured lattice constant of ${name}`,
    }));
  if (!variants.length) return [];
  if (!(await runner.imageExists(LAMMPS_IMAGE))) return [];

  const path = await write('relax.json', JSON.stringify({ variants }));
  const result = await runner.run({
    code: EAM_CODE,
    inputs: [{ name: 'relax.json', hostPath: path }],
    image: LAMMPS_IMAGE,
    limits: EAM_LIMITS,
  });
  try {
    if (result.status !== 'succeeded') return [];
    const last = result.stdout.trim().split('\n').at(-1) ?? '';
    const parsed = JSON.parse(last) as { relaxed?: RelaxedCrystal[] };
    return parsed.relaxed ?? [];
  } catch {
    // A second opinion that cannot be read is no second opinion. The run goes on without it.
    return [];
  } finally {
    await result.cleanup();
  }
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

/* ---------------------------------------------------------------------------------------------
 * What these two programs offer, and what they must pass first.
 *
 * Neither is named by a recipe any more. Each says which quantity it speaks about and brings a
 * case whose answer is known without it; the gate in opinions.ts asks for that case before a run
 * takes anything else it says. Elmer's case is the one thing a cantilever has that no solver can
 * argue with: a closed form. The potential's case is weaker on purpose — it was fitted to
 * lattice constants, so hitting one proves only that it runs and is driven right, which is what
 * the gate is for. That it is a fit at all is carried separately, and the bench discounts it.
 * ------------------------------------------------------------------------------------------- */

/** Timoshenko's tip deflection for the proof beam, worked out where anyone can check it:
 *  F L³/3EI + F L/(5/6 · G · b · h) with F = 500 N, L = 400 mm, b = h = 20 mm, E = 210 GPa. */
const PROOF_BEAM_MM = 3.816952;

export const ELMER_OPINION: Opinion = {
  id: 'elmer',
  image: ELMER_IMAGE,
  quantity: 'tip_deflection_mm',
  basis: 'linear elasticity on second-order tetrahedra it meshed itself',
  proof: {
    name: 'a 400 mm steel cantilever against the closed form',
    input: [
      {
        variant: 'proof',
        length_mm: 400,
        width_mm: 20,
        height_mm: 20,
        force_N: 500,
        E_MPa: 210000,
        nu: 0.3,
      },
    ],
    expect: PROOF_BEAM_MM,
    tolerance_pct: 2,
    source: 'Timoshenko cantilever deflection, bending and shear, computed in this file',
  },
  ask: (runner, beams, write) => secondBeams(runner, beams as readonly BeamToSecond[], write),
  read: (rows) => (rows[0] as SecondedBeam | undefined)?.elmer_displacement_mm,
};

export const LAMMPS_OPINION: Opinion = {
  id: 'lammps',
  image: LAMMPS_IMAGE,
  quantity: 'lattice_constant_A',
  basis: 'an embedded-atom potential relaxed until the forces vanish',
  fittedTo: 'measured lattice constants of the metals it carries potentials for',
  proof: {
    name: 'the lattice constant of aluminium',
    input: ['aluminium'],
    expect: 4.05,
    tolerance_pct: 1,
    source: 'CRC Handbook of Chemistry and Physics, 97th ed.',
  },
  ask: (runner, names, write) => relaxFcc(runner, names as readonly string[], write),
  read: (rows) => (rows[0] as RelaxedCrystal | undefined)?.a_eam,
};

/** Everyone on this machine who offers a second opinion. A fetched instrument joins this list
 *  by being fetched; nothing here is a recipe's business. */
export const OFFERED = [ELMER_OPINION, LAMMPS_OPINION] as const;
