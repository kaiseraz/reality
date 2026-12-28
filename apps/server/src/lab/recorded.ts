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

/** What both finite-element programs share: the shape as a mesh, and two meshes per answer. */
const SOLID = String.raw`
GEO = """SetFactory("OpenCASCADE");
L = {length}; W = {width}; H = {height}; eps = {eps};
Box(1) = {{0, 0, 0, L, W, H}};
Physical Volume(1) = {{1}};
sf() = Surface In BoundingBox{{-eps, -eps, -eps, eps, W+eps, H+eps}};
Physical Surface(1) = {{sf()}};
sl() = Surface In BoundingBox{{L-eps, -eps, -eps, L+eps, W+eps, H+eps}};
Physical Surface(2) = {{sl()}};
all() = Surface{{:}};
side() = all();
side() -= sf();
side() -= sl();
Physical Surface(3) = {{side()}};
Mesh.CharacteristicLengthMax = {mesh};
Mesh.ElementOrder = 2;
Mesh.MshFileVersion = 2.2;
"""

# A plate with a round hole, pulled lengthways. It is the same on both sides of three planes, so an
# eighth of it is enough: faces 1, 3 and 4 are those planes, face 2 is where it is pulled.
HOLED = """SetFactory("OpenCASCADE");
L = {length}/2; W = {width}/2; T = {thickness}/2; R = {hole}/2; eps = {eps};
Box(1) = {{0, 0, 0, L, W, T}};
Cylinder(2) = {{0, 0, -T, 0, 0, 3*T, R}};
BooleanDifference(3) = {{ Volume{{1}}; Delete; }}{{ Volume{{2}}; Delete; }};
Physical Volume(1) = {{3}};
a() = Surface In BoundingBox{{-eps, -eps, -eps, eps, W+eps, T+eps}};
Physical Surface(1) = {{a()}};
b() = Surface In BoundingBox{{L-eps, -eps, -eps, L+eps, W+eps, T+eps}};
Physical Surface(2) = {{b()}};
c() = Surface In BoundingBox{{-eps, -eps, -eps, L+eps, eps, T+eps}};
Physical Surface(3) = {{c()}};
d() = Surface In BoundingBox{{-eps, -eps, -eps, L+eps, W+eps, eps}};
Physical Surface(4) = {{d()}};
Field[1] = MathEval;
Field[1].F = Sprintf("%g + 0.35*Fabs(Sqrt(x*x+y*y)-%g)", {mesh}, R);
Background Field = 1;
Mesh.CharacteristicLengthExtendFromBoundary = 0;
Mesh.CharacteristicLengthMax = W/2;
Mesh.ElementOrder = 2;
Mesh.MshFileVersion = 2.2;
"""


def call(args, cwd):
    done = subprocess.run(args, capture_output=True, text=True, timeout=800, cwd=cwd)
    if done.returncode != 0:
        raise RuntimeError(" ".join(args) + ": " + (done.stderr or done.stdout).strip()[-300:])
    return done.stdout


def block(item, at, mesh, unit=1.0):
    """The shape as a gmsh mesh of second-order tetrahedra; a folder each, so no old answer is found."""
    os.makedirs(at)
    size = {k[:-3]: v * unit for k, v in item.items() if k.endswith("_mm")}
    with open(at + "/part.geo", "w") as fh:
        fh.write((HOLED if "hole_mm" in item else GEO).format(mesh=mesh * unit, eps=1e-3 * unit, **size))
    call(["gmsh", "-3", "part.geo", "-o", "part.msh", "-format", "msh2"], at)


def answer_all(solve, version):
    """Every item on two meshes: the finer one is the answer, the coarser one says how settled it is."""
    answers, skipped = [], []
    # A load that buckles and a tone settle on far fewer elements than a displacement or a stress.
    few, many = (1.6, 2.5) if INPUTS["quantity"] in ("critical_load_N", "first_frequency_Hz") else (2.5, 4.0)
    for n, item in enumerate(INPUTS["items"]):
        # What the mesh has to resolve: the thin way through a bar, or the edge of a hole.
        thin = item["hole_mm"] / 5 if "hole_mm" in item else min(item["width_mm"], item["height_mm"])
        # A wide flat bar meshed as fine as it is thin all over takes minutes and gigabytes, and
        # second-order elements bend right with two across: past this many the mesh stays coarser.
        least = 0.0 if "hole_mm" in item else (item["length_mm"] * item["width_mm"] * item["height_mm"] / 2000.0) ** (1 / 3.0)
        fine_mm = max(thin / many, least)
        coarse_mm = fine_mm * many / few
        try:
            coarse = solve(item, "/tmp/part%da" % n, coarse_mm)
            fine = solve(item, "/tmp/part%db" % n, fine_mm)
        except Exception as e:  # one failing must not take the others with it
            skipped.append({"variant": item["variant"], "why": str(e)[-300:]})
            continue
        how = "second-order tetrahedra, mesh %.2f mm"
        answers.append({
            "variant": item["variant"], "value": fine, "coarse": coarse, "version": version(),
            "settings": how % fine_mm, "settings_coarse": how % coarse_mm,
        })
    summary({"answers": answers, "skipped": skipped})
`;

const CALCULIX = String.raw`
# One thread: on several, this program now and then returns a wrong answer without saying so.
os.environ["OMP_NUM_THREADS"] = "1"
os.environ["CCX_NPROC_EQUATION_SOLVER"] = "1"
FACES = [(0, 1, 2), (0, 3, 1), (1, 3, 2), (2, 3, 0)]


def read(at):
    """Nodes, tetrahedra and the triangles on each named face, out of the mesh file."""
    with open(at + "/part.msh") as fh:
        lines = fh.read().split("\n")
    n0, e0 = lines.index("$Nodes"), lines.index("$Elements")
    nodes = {}
    for l in lines[n0 + 2 : n0 + 2 + int(lines[n0 + 1])]:
        k, x, y, z = l.split()
        nodes[int(k)] = (float(x), float(y), float(z))
    tets, tris = [], {1: [], 2: [], 3: [], 4: []}
    for l in lines[e0 + 2 : e0 + 2 + int(lines[e0 + 1])]:
        v = [int(x) for x in l.split()]
        body = v[3 + v[2] :]
        if v[1] == 11:
            tets.append(body[:8] + [body[9], body[8]])  # the two programs number the last two the other way round
        elif v[1] == 9:
            tris[v[3]].append(body)
    return nodes, tets, tris


def shares(nodes, tris):
    """What part of a face each node stands for: a flat second-order triangle rests on its midsides."""
    out = {}
    for t in tris:
        a, b, c = (np.array(nodes[k]) for k in t[:3])
        area = 0.5 * float(np.linalg.norm(np.cross(b - a, c - a)))
        for k in t[3:]:
            out[k] = out.get(k, 0.0) + area / 3.0
    return out


def stress_at_hole(nodes, item, at):
    """The pull along the plate at the edge of the hole, meaned over the thickness."""
    r = item["hole_mm"] / 2.0
    edge = sorted((p[2], k) for k, p in nodes.items() if abs(p[0]) < 1e-4 and abs(p[1] - r) < 1e-4)
    got, reading = {}, False
    with open(at + "/part.frd") as fh:
        for l in fh:
            if l.startswith(" -4"):
                reading = "STRESS" in l
            elif reading and l.startswith(" -1"):
                got[int(l[3:13])] = float(l[13:25])
    z, s = [e[0] for e in edge], [got[e[1]] for e in edge]
    return sum((z[i + 1] - z[i]) * (s[i] + s[i + 1]) / 2 for i in range(len(z) - 1)) / (z[-1] - z[0])


def solve(item, at, mesh):
    block(item, at, mesh)
    nodes, tets, tris = read(at)
    held = sorted({k for t in tris[1] for k in t})
    end = shares(nodes, tris[2])
    total = sum(end.values())
    deck = ["*NODE, NSET=ALL"] + ["%d, %.9g, %.9g, %.9g" % (k, *p) for k, p in nodes.items()]
    deck += ["*ELEMENT, TYPE=C3D10, ELSET=PART"]
    for n, t in enumerate(tets):
        deck.append(", ".join(str(x) for x in [n + 1] + t))
    listed = lambda name, ks: ["*NSET, NSET=" + name] + ["%d," % k for k in ks]
    deck += listed("HELD", held) + listed("END", sorted(end))
    deck += ["*MATERIAL, NAME=M"]
    what = INPUTS["quantity"]
    if what == "fin_end_excess_K":
        deck += ["*CONDUCTIVITY", "%.9g" % (item["k_W_mK"] / 1000.0)]
    else:
        deck += ["*ELASTIC", "%.9g, %.9g" % (item["E_MPa"], item["nu"])]
        deck += ["*DENSITY", "%.9g" % (item.get("density_kg_m3", 7850.0) * 1e-12)]
    deck += ["*SOLID SECTION, ELSET=PART, MATERIAL=M"]
    if what == "fin_end_excess_K":
        side = {}
        for n, t in enumerate(tets):
            for f, ks in enumerate(FACES):
                side[frozenset(t[k] for k in ks)] = (n + 1, f + 1)
        film = item["h_W_m2K"] * 1e-6
        deck += ["*STEP", "*HEAT TRANSFER, STEADY STATE", "*BOUNDARY", "HELD, 11, 11, %.9g" % item["excess_K"], "*FILM"]
        for t in tris[2] + tris[3]:
            deck.append("%d, F%d, 0., %.9g" % (*side[frozenset(t[:3])], film))
        deck += ["*NODE PRINT, NSET=END", "NT", "*END STEP"]
    elif what == "first_frequency_Hz":
        deck += ["*STEP", "*FREQUENCY", "2", "*BOUNDARY", "HELD, 1, 3", "*END STEP"]
    elif what == "critical_load_N":
        deck += ["*STEP", "*BUCKLE", "1", "*BOUNDARY", "HELD, 1, 3", "*CLOAD"]
        deck += ["%d, 1, %.9g" % (k, -a / total) for k, a in end.items()] + ["*END STEP"]
    elif what == "hole_edge_stress_MPa":
        deck += ["*STEP", "*STATIC", "*BOUNDARY"]
        for face, axis in ((1, 1), (3, 2), (4, 3)):
            deck += ["%d, %d, %d" % (k, axis, axis) for k in sorted({k for t in tris[face] for k in t})]
        deck += ["*CLOAD"] + ["%d, 1, %.9g" % (k, item["pull_MPa"] * a) for k, a in end.items()]
        deck += ["*EL FILE", "S", "*END STEP"]
    else:
        deck += ["*STEP", "*STATIC", "*BOUNDARY", "HELD, 1, 3", "*CLOAD"]
        deck += ["%d, 3, %.9g" % (k, -item["force_N"] * a / total) for k, a in end.items()]
        deck += ["*NODE PRINT, NSET=END", "U", "*NODE PRINT, NSET=HELD, TOTALS=ONLY", "RF", "*END STEP"]
    with open(at + "/part.inp", "w") as fh:
        fh.write("\n".join(deck) + "\n")
    call(["ccx", "part"], at)
    if what == "hole_edge_stress_MPa":
        return stress_at_hole(nodes, item, at)
    with open(at + "/part.dat") as fh:
        said = fh.read()
    rows = [l.split() for l in said.split("\n")]
    if what == "first_frequency_Hz":
        first = next(r for r in rows if len(r) == 5 and r[0] == "1")
        return float(first[3])
    if what == "critical_load_N":
        return float(next(r for r in rows if len(r) == 2 and r[0] == "1")[1])
    if what == "fin_end_excess_K":
        got = {int(r[0]): float(r[1]) for r in rows if len(r) == 2 and r[0].isdigit()}
        return sum(got[k] * a for k, a in end.items()) / total
    # The supports have to carry what was put on, or the solve is not one.
    carried = next(r for r in rows if len(r) == 3 and not r[0].isdigit() and r[0] != "displacements")
    if abs(float(carried[2]) - item["force_N"]) > 0.02 * item["force_N"]:
        raise RuntimeError("the supports carry %s N of %g N" % (carried[2], item["force_N"]))
    got = {int(r[0]): float(r[3]) for r in rows if len(r) == 4 and r[0].isdigit()}
    return -sum(got[k] * a for k, a in end.items()) / total


def version():
    said = subprocess.run(["ccx", "-v"], capture_output=True, text=True).stdout
    return "CalculiX " + said.strip().split()[-1]


answer_all(solve, version)
`;

const ELMER = String.raw`
HEAD = """Header
  Mesh DB "." "part"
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
Equation 1
  Active Solvers(%d) = %s
End
"""
SOLID = """Material 1
  Youngs Modulus = {young}
  Poisson Ratio = {nu}
  Density = {density}
End
Solver 1
  Equation = Linear elasticity
  Procedure = "StressSolve" "StressSolver"
  Variable = -dofs 3 Displacement
  Linear System Solver = Direct
  Linear System Direct Method = Umfpack
  Steady State Convergence Tolerance = 1.0e-8
{extra}End
"""
HELD = """Boundary Condition 1
  Target Boundaries(1) = 1
  Displacement 1 = 0.0
  Displacement 2 = 0.0
  Displacement 3 = 0.0
End
"""
# The three planes the holed plate is mirrored in.
MIRRORS = "".join(
    "Boundary Condition %d\n  Target Boundaries(1) = %d\n  Displacement %d = 0.0\nEnd\n" % c
    for c in ((1, 1, 1), (3, 3, 2), (4, 4, 3))
)
MODES = """  Eigen Analysis = True
  Eigen System Values = 2
  Eigen System Select = Smallest Magnitude
  Eigen System Convergence Tolerance = 1.0e-9
"""
BUCKLES = "  Stability Analysis = True\n"
STRESSES = "  Calculate Stresses = True\n"
EDGE = """Solver 2
  Equation = SaveLine
  Procedure = "SaveData" "SaveLine"
  Filename = "res.dat"
  Polyline Coordinates(2,3) = 0.0 {r} 0.0 0.0 {r} {t}
  Polyline Divisions(1) = 20
  Variable 1 = Stress_xx
End
"""
PUSH = """Boundary Condition 2
  Target Boundaries(1) = 2
  Force {axis} = {traction}
  Save Scalars = Logical True
End
"""
HEAT = """Material 1
  Heat Conductivity = {k_W_mK}
  Density = 1.0
End
Solver 1
  Equation = Heat Equation
  Procedure = "HeatSolve" "HeatSolver"
  Variable = Temperature
  Linear System Solver = Direct
  Linear System Direct Method = Umfpack
  Steady State Convergence Tolerance = 1.0e-8
End
Boundary Condition 1
  Target Boundaries(1) = 1
  Temperature = {excess_K}
End
Boundary Condition 2
  Target Boundaries(1) = 2
  Heat Transfer Coefficient = {h_W_m2K}
  External Temperature = 0.0
  Save Scalars = Logical True
End
Boundary Condition 3
  Target Boundaries(1) = 3
  Heat Transfer Coefficient = {h_W_m2K}
  External Temperature = 0.0
End
"""
MEAN = """Solver 2
  Equation = SaveScalars
  Procedure = "SaveData" "SaveScalars"
  Filename = "res.dat"
  Variable 1 = %s
  Operator 1 = boundary int mean
End
"""
SAID = [""]


def solve(item, at, mesh):
    """In metres and pascals, on its own mesh."""
    block(item, at, mesh, 1e-3)
    what, modes = INPUTS["quantity"], False
    if what == "fin_end_excess_K":
        case = HEAD % (2, "1 2") + HEAT.format(**item) + MEAN % "Temperature"
    else:
        modes = what in ("first_frequency_Hz", "critical_load_N")
        solid = SOLID.format(
            young=item["E_MPa"] * 1e6, nu=item["nu"], density=item.get("density_kg_m3", 7850.0),
            extra=(MODES if modes else "") + (BUCKLES if what == "critical_load_N" else "")
            + (STRESSES if what == "hole_edge_stress_MPa" else ""),
        )
        if what == "hole_edge_stress_MPa":
            case = HEAD % (2, "1 2") + solid + MIRRORS + PUSH.format(axis=1, traction=item["pull_MPa"] * 1e6)
            case += EDGE.format(r=item["hole_mm"] / 2e3, t=item["thickness_mm"] / 2e3)
        else:
            area = item["width_mm"] * item["height_mm"] * 1e-6
            case = HEAD % ((1, "1") if modes else (2, "1 2")) + solid + HELD
            if what == "critical_load_N":
                case += PUSH.format(axis=1, traction=-1.0 / area)
            elif not modes:
                case += PUSH.format(axis=3, traction=-item["force_N"] / area) + MEAN % "Displacement 3"
    with open(at + "/case.sif", "w") as fh:
        fh.write(case)
    call(["ElmerGrid", "14", "2", "part.msh", "-autoclean"], at)
    out = call(["ElmerSolver", "case.sif"], at)
    SAID[0] = out
    if modes:
        found = re.search(r"EigenSolve:\s+1:?\s+\(?\s*([0-9.E+-]+)", out)
        if not found:
            raise RuntimeError("no eigenvalue: " + "\n".join(l for l in out.split("\n") if "igen" in l)[-280:])
        got = float(found.group(1))
        return got if what == "critical_load_N" else math.sqrt(got) / (2 * math.pi)
    if what == "hole_edge_stress_MPa":
        with open(at + "/res.dat") as fh:
            rows = sorted([float(x) for x in l.split()][-4:] for l in fh if l.strip())
        rows.sort(key=lambda r: r[2])
        way = sum((b[2] - a[2]) * (a[3] + b[3]) / 2 for a, b in zip(rows, rows[1:]))
        return way / (rows[-1][2] - rows[0][2]) * 1e-6
    with open(at + "/res.dat") as fh:
        got = float(fh.read().split()[0])
    return got if what == "fin_end_excess_K" else -got * 1000.0


def version():
    said = re.search(r"ELMER SOLVER \(v ([^)]+)\)", SAID[0])
    return "ElmerSolver %s" % (said.group(1) if said else "unstated")


answer_all(solve, version)
`;

const GPAW = String.raw`
import gpaw
from ase.build import bulk
from ase.eos import EquationOfState
from gpaw import GPAW, PW, FermiDirac

# Where the search starts, in ångström. The energies decide where it ends.
START = {"Al": 4.0, "Ni": 3.5, "Cu": 3.6, "Pd": 3.9, "Ag": 4.1, "Au": 4.1, "Pb": 5.0}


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


HOW = "plane waves to %d eV, %d^3 k-points, Fermi smearing 0.1 eV, five volumes, Birch-Murnaghan"
answers, skipped = [], []
for item in INPUTS["items"]:
    try:
        coarse = lattice(item["symbol"], START[item["symbol"]], 340, 6)
        fine = lattice(item["symbol"], coarse, 400, 8)
    except Exception as e:  # one metal failing must not take the others with it
        skipped.append({"variant": item["variant"], "why": repr(e)[-300:]})
        continue
    answers.append({
        "variant": item["variant"], "value": round(fine, 5), "coarse": round(coarse, 5),
        "version": "GPAW %s" % gpaw.__version__,
        "settings": HOW % (400, 8), "settings_coarse": HOW % (340, 6),
    })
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

const FEM: readonly [quantity: string, basis: string][] = [
  ['tip_deflection_mm', 'linear elasticity'],
  ['first_frequency_Hz', 'linear elasticity, the lowest eigenvalue'],
  ['fin_end_excess_K', 'steady heat conduction'],
  ['critical_load_N', 'linear elasticity, the load that makes the stiffness vanish'],
  ['hole_edge_stress_MPa', 'linear elasticity'],
];

export const SHELF: readonly ShelfItem[] = [
  ...FEM.map(([quantity, basis]) => ({
    quantity,
    id: 'calculix',
    name: 'CalculiX',
    packages: ['calculix-ccx', 'gmsh'],
    image: process.env.FEM_IMAGE || 'reality-fem:dev',
    purpose: 'Finite elements by Dhondt and Wittig of MTU: solids, vibration, heat.',
    basis: `${basis}, in three dimensions on second-order tetrahedra`,
    fitted_to: '',
    program: `${SOLID}\n${CALCULIX}`,
  })),
  ...FEM.map(([quantity, basis]) => ({
    quantity,
    id: 'elmer',
    name: 'Elmer',
    packages: ['elmerfem-csc', 'gmsh'],
    image: process.env.ELMER_IMAGE || 'reality-instrument-elmer:dev',
    purpose: 'Finite elements by CSC in Finland: solids, heat, flow, each with its own solver.',
    basis: `${basis}, in three dimensions on second-order tetrahedra`,
    fitted_to: '',
    program: `${SOLID}\n${ELMER}`,
  })),
  {
    quantity: 'lattice_constant_A',
    id: 'gpaw',
    name: 'GPAW',
    packages: ['gpaw'],
    image: process.env.GPAW_IMAGE || 'reality-instrument-gpaw:7f9099a4d844',
    purpose: 'Quantum mechanics of solids and molecules, from the electrons up.',
    basis: 'density-functional theory with PBE and projector-augmented waves',
    fitted_to: '',
    program: GPAW,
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
