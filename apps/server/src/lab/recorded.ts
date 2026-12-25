import type { Proposal, Supplier } from './buyer.ts';

/**
 * The shelf: programs somebody has already bought once, with the way to drive them written down.
 *
 * This is what stands in for the shop while nothing may be downloaded and no model may be asked.
 * It is not a list of tools the bench has. A shelf entry has no rights: it is looked at only when
 * a run is missing something, it goes through the same door as a program that arrived a minute
 * ago, and it is set aside the same way when it misses. Taking an entry out breaks nothing; the
 * bench then says what it is missing.
 */

export interface ShelfItem extends Proposal {
  quantity: string;
  /** Where the program already is on this machine. Never fetched from here. */
  image: string;
}

const ELMER = String.raw`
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


def call(args, cwd):
    done = subprocess.run(args, capture_output=True, text=True, timeout=800, cwd=cwd)
    if done.returncode != 0:
        raise RuntimeError(" ".join(args) + ": " + (done.stderr or done.stdout).strip()[-300:])
    return done.stdout


def solved(item, at):
    """The beam as Elmer meshes and solves it, in metres and pascals, its own way throughout."""
    os.makedirs(at)  # a folder each: a solve that writes nothing must not find an older answer
    length, width = item["length_mm"] / 1000.0, item["width_mm"] / 1000.0
    height = item["height_mm"] / 1000.0
    mesh = min(width, height) / 4.0
    with open(at + "/beam.geo", "w") as fh:
        fh.write(GEO.format(length=length, width=width, height=height, mesh=mesh))
    with open(at + "/case.sif", "w") as fh:
        fh.write(SIF.format(
            young=item["E_MPa"] * 1.0e6,
            poisson=item["nu"],
            traction=-item["force_N"] / (width * height),
        ))
    call(["gmsh", "-3", "beam.geo", "-o", "beam.msh", "-format", "msh2"], at)
    call(["ElmerGrid", "14", "2", "beam.msh", "-autoclean"], at)
    out = call(["ElmerSolver", "case.sif"], at)
    with open(at + "/res.dat") as fh:
        lowest = float(fh.read().split()[0])
    said = re.search(r"ELMER SOLVER \(v ([^)]+)\)", out)
    return {
        "variant": item["variant"],
        "value": abs(lowest) * 1000.0,
        "version": "ElmerSolver %s" % (said.group(1) if said else "unstated"),
        "settings": "clamped at one end, %g N over the free end face, mesh %.1f mm, "
        "direct solve" % (item["force_N"], mesh * 1000.0),
    }


answers, skipped = [], []
for n, item in enumerate(INPUTS["items"]):
    try:
        answers.append(solved(item, "/tmp/beam%d" % n))
    except Exception as e:  # one beam failing must not take the others with it
        skipped.append({"variant": item["variant"], "why": str(e)[-300:]})
summary({"answers": answers, "skipped": skipped})
`;

const LAMMPS = String.raw`
# The potentials this package ships, each with the length to start from. Lead has none.
SHIPPED = {
    "Al": ("Al_jnp.eam", 4.0, "the Al embedded-atom potential of Jacobsen, Norskov and Puska"),
    "Ni": ("Ni_u3.eam", 3.6, "the Ni u3 embedded-atom potential"),
    "Cu": ("Cu_u3.eam", 3.7, "the Cu u3 embedded-atom potential"),
    "Pd": ("Pd_u3.eam", 3.8, "the Pd u3 embedded-atom potential"),
    "Ag": ("Ag_u3.eam", 4.0, "the Ag u3 embedded-atom potential"),
    "Au": ("Au_u3.eam", 4.0, "the Au u3 embedded-atom potential"),
}
SCRIPT = """
units           metal
boundary        p p p
atom_style      atomic
lattice         fcc {start}
region          box block 0 1 0 1 0 1
create_box      1 box
create_atoms    1 box
pair_style      eam
pair_coeff      1 1 /usr/share/lammps/potentials/{file}
neighbor        1.0 bin
fix             relax all box/relax iso 0.0 vmax 0.001
min_style       cg
minimize        {tol} {tol} 20000 200000
variable        a equal lx
print           "RESULT a=$a"
"""


def relaxed(file, start, tol):
    """The lattice constant the potential settles on, with the box free to breathe."""
    with open("/tmp/relax.in", "w") as fh:
        fh.write(SCRIPT.format(start=start, file=file, tol=tol))
    done = run(["lmp", "-in", "/tmp/relax.in", "-log", "none"], timeout=600)
    found = re.search(r"RESULT a=([0-9.eE+-]+)", done.stdout)
    if done.returncode != 0 or not found:
        raise RuntimeError((done.stderr or done.stdout).strip()[-300:])
    version = re.search(r"LAMMPS \(([^)]+)\)", done.stdout)
    return float(found.group(1)), (version.group(1) if version else "unstated")


answers, skipped = [], []
for item in INPUTS["items"]:
    if item["symbol"] not in SHIPPED:
        skipped.append({"variant": item["variant"], "why": "no potential for " + item["symbol"]})
        continue
    file, start, cite = SHIPPED[item["symbol"]]
    try:
        # Twice over, the minimiser held to two tolerances: what they differ by is the
        # numerical error of the relaxation.
        loose, version = relaxed(file, start, "1e-12")
        tight, _ = relaxed(file, start, "1e-25")
    except Exception as e:
        skipped.append({"variant": item["variant"], "why": str(e)[-300:]})
        continue
    answers.append({
        "variant": item["variant"],
        "value": round(tight, 5),
        "err": round(max(abs(tight - loose), 1e-4), 5),
        "version": "LAMMPS %s" % version,
        "settings": "%s, fcc cell of four atoms, box/relax iso 0, conjugate gradients" % file,
        "cite": "LAMMPS with " + cite,
        "fitted_to": "the measured lattice constant of " + item["symbol"],
    })
summary({"answers": answers, "skipped": skipped})
`;

export const SHELF: readonly ShelfItem[] = [
  {
    quantity: 'tip_deflection_mm',
    id: 'elmer',
    name: 'Elmer',
    packages: ['elmerfem-csc', 'gmsh'],
    image: process.env.ELMER_IMAGE || 'reality-instrument-elmer:dev',
    purpose: 'Finite elements by CSC in Finland: solids, heat, flow, each with its own solver.',
    basis: 'linear elasticity on second-order tetrahedra it meshed itself',
    fitted_to: '',
    program: ELMER,
  },
  {
    quantity: 'lattice_constant_A',
    id: 'lammps',
    name: 'LAMMPS',
    packages: ['lammps'],
    image: process.env.LAMMPS_IMAGE || 'reality-instrument-lammps:9549e83879d3',
    purpose: 'Molecular dynamics: atoms moving under a potential fitted to what was measured.',
    basis: 'an embedded-atom potential relaxed until the forces vanish',
    fitted_to: 'measured lattice constants of the metals it carries potentials for',
    program: LAMMPS,
  },
];

/** Hands out what the shelf has for a need, each entry once. */
export function shelfSupplier(shelf: readonly ShelfItem[] = SHELF): Supplier {
  return {
    source: 'shelf',
    async next(need, history) {
      const item = shelf.find(
        (s) => s.quantity === need.quantity && !history.some((h) => h.id === s.id),
      );
      return item ? { kind: 'offer', ...item } : null;
    },
  };
}
