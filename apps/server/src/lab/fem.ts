import { z } from 'zod';
import type { Check } from '../verification/checks.ts';
import type { LabEngine } from './engines.ts';

/**
 * The structures lab: a part computed by finite elements the way an engineer checks it.
 * FreeCAD builds the solid and its analysis (material, supports, loads), Gmsh meshes it into
 * second-order tetrahedra, CalculiX solves it. Every run is solved twice, on a mesh and on a
 * finer one, so the result says how far it still moves with the mesh. Each shape has a
 * textbook answer (Timoshenko beam, Kirsch/Heywood hole, Lamé tube) that the run is held to.
 */
export const FEM_IMAGE = process.env.FEM_IMAGE ?? 'reality-fem:dev';

/** Materials by name: E and yield in MPa, density in kg/m³. */
export const FEM_MATERIALS: Record<
  string,
  { E_MPa: number; nu: number; density_kg_m3: number; yield_MPa: number }
> = {
  steel_s355: { E_MPa: 210_000, nu: 0.3, density_kg_m3: 7850, yield_MPa: 355 },
  stainless_304: { E_MPa: 193_000, nu: 0.29, density_kg_m3: 8000, yield_MPa: 215 },
  aluminium_6061_t6: { E_MPa: 68_900, nu: 0.33, density_kg_m3: 2700, yield_MPa: 276 },
  aluminium_2219_t87: { E_MPa: 73_800, nu: 0.33, density_kg_m3: 2840, yield_MPa: 393 },
  titanium_ti6al4v: { E_MPa: 113_800, nu: 0.342, density_kg_m3: 4430, yield_MPa: 880 },
};

const mm = (max: number) => z.number().positive().max(max);
const material = z.union([
  z.enum(Object.keys(FEM_MATERIALS) as [string, ...string[]]),
  z
    .object({
      E_MPa: z.number().min(100).max(1_500_000),
      nu: z.number().min(0).max(0.49),
      density_kg_m3: z.number().min(10).max(25_000),
      yield_MPa: z.number().positive().max(10_000),
    })
    .strict(),
]);

const common = {
  material: material.default('steel_s355'),
  required_safety_factor: z.number().min(1).max(10).default(1.5),
  max_displacement_mm: z.number().positive().max(1000).optional(),
  /** Element size of the coarser mesh; the finer one is 1.6 times smaller. */
  mesh_mm: z.number().positive().max(500).optional(),
};

export const FEM_PARAMS = z.discriminatedUnion('shape', [
  z
    .object({
      shape: z.literal('beam'),
      length_mm: mm(5000).default(200),
      width_mm: mm(1000).default(20),
      height_mm: mm(1000).default(30),
      force_N: z.number().positive().max(1e8).default(1000),
      ...common,
    })
    .strict(),
  z
    .object({
      shape: z.literal('plate_hole'),
      length_mm: mm(5000).default(240),
      width_mm: mm(2000).default(60),
      thickness_mm: mm(500).default(5),
      hole_diameter_mm: mm(1000).default(20),
      force_N: z.number().positive().max(1e8).default(20_000),
      ...common,
    })
    .strict()
    .refine((p) => p.hole_diameter_mm < 0.8 * p.width_mm, {
      message: 'hole_diameter_mm must be below 0.8 x width_mm',
    })
    .refine((p) => p.length_mm >= 3 * p.width_mm, {
      message: 'length_mm must be at least 3 x width_mm, so the hole sits away from the ends',
    }),
  z
    .object({
      shape: z.literal('tube'),
      inner_radius_mm: mm(5000).default(40),
      outer_radius_mm: mm(5000).default(50),
      length_mm: mm(10_000).default(60),
      pressure_MPa: z.number().positive().max(2000).default(10),
      ...common,
    })
    .strict()
    .refine((p) => p.outer_radius_mm > p.inner_radius_mm * 1.01, {
      message: 'outer_radius_mm must be above inner_radius_mm',
    }),
]);

/** Shapes, references and regions, restated in the check (written separately there). */
const FEM_BODY = String.raw`
import os, time
os.environ["OMP_NUM_THREADS"] = "2"
sys.path[:0] = ["/usr/lib/freecad-python3/lib", "/usr/share/freecad/Ext", "/usr/share/freecad/Mod", "/usr/share/freecad/Mod/Fem"]
import FreeCAD, Part, ObjectsFem
from femmesh.gmshtools import GmshTools
from femtools import ccxtools

MATS = ${JSON.stringify(FEM_MATERIALS)}
M = MATS[P["material"]] if isinstance(P["material"], str) else P["material"]
E, NU, RHO, YIELD = float(M["E_MPa"]), float(M["nu"]), float(M["density_kg_m3"]), float(M["yield_MPa"])
G = E / (2 * (1 + NU))
S = P["shape"]

def reference():
    """The textbook answer, and where in the part it is compared."""
    if S == "beam":
        L, b, h, F = P["length_mm"], P["width_mm"], P["height_mm"], P["force_N"]
        I = b * h ** 3 / 12
        return {"stress": F * (L / 2) * (h / 2) / I, "stress_where": "bending stress at mid-span (Euler-Bernoulli)",
                "disp": F * L ** 3 / (3 * E * I) + F * L / ((5 / 6) * G * b * h), "disp_where": "tip deflection (Timoshenko)",
                "volume": L * b * h, "applied": F}
    if S == "plate_hole":
        L, W, t, d, F = P["length_mm"], P["width_mm"], P["thickness_mm"], P["hole_diameter_mm"], P["force_N"]
        r = d / W
        kt = 3 - 3.14 * r + 3.667 * r ** 2 - 1.527 * r ** 3
        return {"stress": kt * F / ((W - d) * t), "stress_where": "peak stress at the hole, Kt %.3f on the net section (Heywood)" % kt,
                "disp": None, "disp_where": None, "volume": (L * W - math.pi * d ** 2 / 4) * t, "applied": F, "kt": kt}
    ri, ro, L, p = P["inner_radius_mm"], P["outer_radius_mm"], P["length_mm"], P["pressure_MPa"]
    k = (ro ** 2 + ri ** 2) / (ro ** 2 - ri ** 2)
    st, sr = p * k, -p
    return {"stress": math.sqrt(st ** 2 + sr ** 2 - st * sr), "stress_where": "von Mises at the bore, open ends (Lame)",
            "disp": ri * p / E * (k + NU), "disp_where": "radial growth of the bore (Lame, open ends)",
            "volume": math.pi * (ro ** 2 - ri ** 2) * L, "applied": None}

def build(doc):
    """The solid (a quarter of the tube, by symmetry), its supports and its load."""
    if S == "beam":
        shape = Part.makeBox(P["length_mm"], P["width_mm"], P["height_mm"])
    elif S == "plate_hole":
        L, W, t, d = P["length_mm"], P["width_mm"], P["thickness_mm"], P["hole_diameter_mm"]
        hole = Part.makeCylinder(d / 2, t * 3, FreeCAD.Vector(L / 2, W / 2, -t))
        shape = Part.makeBox(L, W, t).cut(hole)
    else:
        ri, ro, L = P["inner_radius_mm"], P["outer_radius_mm"], P["length_mm"]
        ring = Part.makeCylinder(ro, L).cut(Part.makeCylinder(ri, L))
        shape = ring.common(Part.makeBox(ro * 2, ro * 2, L))
    part = doc.addObject("Part::Feature", "Part"); part.Shape = shape
    def faces(pred):
        return [(part, "Face%d" % (i + 1)) for i, f in enumerate(shape.Faces) if pred(f)]
    near = lambda a, b: abs(a - b) < 1e-6 * max(1.0, abs(b))
    an = ObjectsFem.makeAnalysis(doc, "Analysis")
    mat = ObjectsFem.makeMaterialSolid(doc, "Material")
    mat.Material = {"Name": "Lab material", "YoungsModulus": "%r MPa" % E, "PoissonRatio": "%r" % NU, "Density": "%r kg/m^3" % RHO}
    an.addObject(mat)
    if S in ("beam", "plate_hole"):
        fix = ObjectsFem.makeConstraintFixed(doc, "Fixed")
        fix.References = [r for r in faces(lambda f: near(f.CenterOfMass.x, 0))]
        an.addObject(fix)
        load = ObjectsFem.makeConstraintForce(doc, "Load")
        load.References = faces(lambda f: near(f.CenterOfMass.x, P["length_mm"]))
        load.Force = float(P["force_N"])
        # Along the outward normal of the face named: down (-z) for the beam, along +x for the plate.
        load.Direction = faces(lambda f: near(f.CenterOfMass.z, 0) and abs(f.normalAt(0, 0).z) > 0.99)[0] if S == "beam" else load.References[0]
        load.Reversed = False
        an.addObject(load)
    else:
        for axis, name in ((0, "SymX"), (1, "SymY"), (2, "SymZ")):
            c = ObjectsFem.makeConstraintDisplacement(doc, name)
            c.References = faces(lambda f, a=axis: f.Surface.__class__.__name__ == "Plane" and near(f.CenterOfMass[a], 0) and abs(f.normalAt(0, 0)[a]) > 0.99)
            for i, ax in enumerate("xyz"):
                setattr(c, ax + "Free", i != axis); setattr(c, ax + "Fix", i == axis)
            an.addObject(c)
        pr = ObjectsFem.makeConstraintPressure(doc, "Pressure")
        pr.References = faces(lambda f: f.Surface.__class__.__name__ == "Cylinder" and near(f.Surface.Radius, P["inner_radius_mm"]))
        pr.Pressure = float(P["pressure_MPa"])
        pr.Reversed = False
        an.addObject(pr)
    return part, an, shape

def solve(size):
    doc = FreeCAD.newDocument("lab%d" % int(size * 1000))
    part, an, shape = build(doc)
    solver = ObjectsFem.makeSolverCalculixCcxTools(doc, "Solver")
    solver.AnalysisType = "static"; solver.GeometricalNonlinearity = "linear"
    an.addObject(solver)
    mesh = ObjectsFem.makeMeshGmsh(doc, "Mesh"); mesh.Part = part
    mesh.CharacteristicLengthMax = size; mesh.ElementOrder = "2nd"
    an.addObject(mesh)
    if S == "plate_hole":
        reg = ObjectsFem.makeMeshRegion(doc, mesh, size / 4, "Hole")
        reg.References = [(part, "Face%d" % (i + 1)) for i, f in enumerate(shape.Faces) if f.Surface.__class__.__name__ == "Cylinder"]
    doc.recompute()
    err = GmshTools(mesh).create_mesh()
    if mesh.FemMesh.NodeCount == 0:
        raise RuntimeError("Gmsh made no mesh: %s" % err)
    fea = ccxtools.FemToolsCcx(an, solver)
    fea.purge_results(); fea.update_objects(); fea.setup_working_dir(); fea.setup_ccx()
    msg = fea.check_prerequisites()
    if msg:
        raise RuntimeError("The analysis is incomplete: %s" % msg)
    fea.write_inp_file(); fea.ccx_run(); fea.load_results()
    res = [o for o in doc.Objects if o.isDerivedFrom("Fem::FemResultObject")]
    if not res:
        raise RuntimeError("CalculiX gave no result")
    res = res[0]
    nodes = mesh.FemMesh.Nodes
    out = []
    for n, d, vm in zip(res.NodeNumbers, res.DisplacementVectors, res.vonMises):
        x = nodes[n]
        out.append((n, x.x, x.y, x.z, d.x, d.y, d.z, vm))
    base = os.path.splitext(fea.inp_file_name)[0]
    return out, base, mesh.FemMesh.VolumeCount

def compare(rows):
    """The FEM numbers compared with the reference, in the same region of the part."""
    vm_max = max(r[7] for r in rows)
    disp = [math.sqrt(r[4] ** 2 + r[5] ** 2 + r[6] ** 2) for r in rows]
    c = {"max_von_mises_MPa": vm_max, "max_displacement_mm": max(disp)}
    if S == "beam":
        L, h = P["length_mm"], P["height_mm"]
        band = [r for r in rows if abs(r[1] - L / 2) <= 0.05 * L]
        # Each node near mid-span, scaled from its own lever arm to the one at mid-span.
        c["stress"] = max(r[7] * (L / 2) / (L - r[1]) for r in band)
        c["disp"] = max(d for r, d in zip(rows, disp) if r[1] >= L * (1 - 1e-6))
        c["away"] = max(r[7] for r in rows if r[1] >= h)
    elif S == "plate_hole":
        L, W = P["length_mm"], P["width_mm"]
        away = [r for r in rows if W / 2 <= r[1] <= L - W / 2]
        c["stress"] = max(r[7] for r in away); c["disp"] = None; c["away"] = c["stress"]
    else:
        ri = P["inner_radius_mm"]
        bore = [r for r in rows if abs(math.hypot(r[1], r[2]) - ri) <= 1e-3 * ri]
        c["stress"] = sum(r[7] for r in bore) / len(bore)
        c["disp"] = sum((r[1] * r[4] + r[2] * r[5]) / math.hypot(r[1], r[2]) for r in bore) / len(bore)
        c["away"] = vm_max
    return c

def reactions(base):
    """CalculiX's own totals of the support reactions, from its .dat file."""
    tot = None
    try:
        lines = open(base + ".dat").read().splitlines()
    except OSError:
        return None
    for i, l in enumerate(lines):
        if "total force" in l.lower():
            for nxt in lines[i + 1:i + 4]:
                parts = nxt.split()
                if len(parts) >= 3:
                    try:
                        tot = [float(v) for v in parts[-3:]]; break
                    except ValueError:
                        pass
    return tot

ref = reference()
auto = {"beam": min(P.get("width_mm", 1), P.get("height_mm", 1)) / 2.5,
        "plate_hole": min(P.get("thickness_mm", 1) * 1.5, P.get("hole_diameter_mm", 1) / 2),
        "tube": (P.get("outer_radius_mm", 2) - P.get("inner_radius_mm", 1)) / 2}[S]
size = float(P.get("mesh_mm") or auto)
# CalculiX runs out of its 3 GB (no swap) past some 30 000 second-order tetrahedra on the finer mesh (a
# tetrahedron per size^3 / 6): a smaller size is raised to that, and the result says so.
model_volume = ref["volume"] / (4 if S == "tube" else 1)
floor = 1.6 * (6 * model_volume / 30000) ** (1 / 3)
mesh_limited = size < floor
size = max(size, floor)
t0 = time.time()
coarse_rows, _, _ = solve(size)
coarse = compare(coarse_rows)
rows, base, elements = solve(size / 1.6)
fine = compare(rows)
conv = abs(fine["stress"] - coarse["stress"]) / max(abs(fine["stress"]), 1e-12) * 100
rf = reactions(base)
import shutil
shutil.copy(base + ".inp", "/output/model.inp")
if os.path.exists(base + ".dat"):
    shutil.copy(base + ".dat", "/output/ccx.dat")
write_csv("result.csv", ["node", "x_mm", "y_mm", "z_mm", "ux_mm", "uy_mm", "uz_mm", "von_mises_MPa"], rows)
mass = ref["volume"] * 1e-9 * RHO
sf = YIELD / fine["max_von_mises_MPa"]
dev_s = (fine["stress"] - ref["stress"]) / ref["stress"] * 100
dev_d = None if ref["disp"] is None else (fine["disp"] - ref["disp"]) / ref["disp"] * 100
ok = sf >= P["required_safety_factor"] and (P.get("max_displacement_mm") is None or fine["max_displacement_mm"] <= P["max_displacement_mm"])
rf_mag = None if rf is None else math.sqrt(sum(v * v for v in rf))
summary({
    "shape": S, "material": P["material"] if isinstance(P["material"], str) else "custom",
    "E_MPa": E, "nu": NU, "density_kg_m3": RHO, "yield_MPa": YIELD,
    "nodes": len(rows), "elements": elements, "mesh_mm": size / 1.6, "coarse_mesh_mm": size, "mesh_limited": mesh_limited,
    "max_von_mises_MPa": fine["max_von_mises_MPa"], "max_von_mises_away_from_supports_MPa": fine["away"],
    "max_displacement_mm": fine["max_displacement_mm"],
    "safety_factor": sf, "required_safety_factor": P["required_safety_factor"],
    "fem_stress_MPa": fine["stress"], "reference_stress_MPa": ref["stress"], "stress_compared": ref["stress_where"],
    "stress_deviation_pct": dev_s,
    "fem_displacement_mm": fine["disp"], "reference_displacement_mm": ref["disp"], "displacement_compared": ref["disp_where"],
    "displacement_deviation_pct": dev_d,
    "coarse_stress_MPa": coarse["stress"], "convergence_pct": conv,
    "applied_load_N": ref["applied"], "reaction_N": rf_mag,
    "mass_kg": mass, "design_ok": bool(ok), "solve_s": time.time() - t0,
})
print("%s in %s: max von Mises %.1f MPa, safety factor %.2f (needs %.2f), max displacement %.4f mm; %s %.1f MPa against %.1f MPa by theory (%+.1f%%), mesh change %.1f%% (%d nodes)%s" % (
    S, P["material"] if isinstance(P["material"], str) else "custom", fine["max_von_mises_MPa"], sf, P["required_safety_factor"],
    fine["max_displacement_mm"], ref["stress_where"], fine["stress"], ref["stress"], dev_s, conv, len(rows),
    "" if dev_d is None else "; %s %.4f mm against %.4f mm (%+.1f%%)" % (ref["disp_where"], fine["disp"], ref["disp"], dev_d)))
`;

export const FEM_ENGINE: LabEngine = {
  name: 'structural_fem',
  domain: 'mechanics',
  title: 'Structural FEM (FreeCAD, CalculiX)',
  description:
    'Computes a part by finite elements the way an engineer checks it: FreeCAD builds the solid with its supports and load, Gmsh meshes it into second-order tetrahedra, CalculiX solves it (linear static, small strains, linear-elastic material). Every run is solved on two meshes, so the result says how much it still moves with the mesh (convergence_pct), and is held to its textbook answer. Shapes: "beam" (cantilever, fixed at x=0, force_N down at the free end; compared with Timoshenko deflection and mid-span bending stress), "plate_hole" (plate in tension with a central hole, fixed at one end, force_N pulling the other; peak stress compared with Heywood\x27s Kt on the net section), "tube" (open-ended tube under internal pressure_MPa, a quarter by symmetry; bore stress and growth compared with Lame). Materials: steel_s355, stainless_304, aluminium_6061_t6, aluminium_2219_t87, titanium_ti6al4v, or {E_MPa, nu, density_kg_m3, yield_MPa}. Reports max_von_mises_MPa (the peak, including the stress concentrated at a clamped support, which grows with the mesh), max_von_mises_away_from_supports_MPa, max_displacement_mm, safety_factor (yield over the peak), mass_kg, design_ok (safety_factor >= required_safety_factor and, if given, max_displacement_mm kept). Lengths in mm, forces in N, stresses in MPa. Not covered: plasticity, buckling, contact, fatigue, dynamics, parts from other tasks.',
  params: FEM_PARAMS as unknown as z.ZodType<Record<string, unknown>>,
  requires: [],
  check: 'structural_fem_recomputed',
  checkDescription:
    "CalculiX's own support reactions are read from its output and must balance the load; the peak stress, displacement and the compared values are recomputed from the nodal results; the textbook answer is recomputed with formulas written separately and the FEM must agree with it; mass and safety factor are recomputed and the mesh must have converged",
  body: FEM_BODY,
  image: FEM_IMAGE,
  limits: {
    cpus: 2,
    pids: 256,
    timeoutMs: 900_000,
    memoryMb: 3072,
    maxOutputBytes: 60 * 1024 * 1024,
    maxOutputFiles: 10,
    tmpMb: 1024,
  },
};

/** How close the FEM must come to the textbook answer, by shape: a hole's peak is the hardest. */
export const FEM_TOLERANCE_PCT = { beam: 5, plate_hole: 12, tube: 5 } as const;

export const FEM_CHECK: Check = {
  name: 'structural_fem_recomputed',
  description:
    "Reads CalculiX's support reactions from its .dat file and balances them against the load, recomputes peak stress, displacement and the compared values from the nodal results, recomputes the textbook answer with separately written formulas (Timoshenko, Heywood, Lame) and holds the FEM to it, recomputes mass and safety factor, and requires a converged mesh.",
  params: z.object({ step: z.string() }).passthrough() as unknown as z.ZodType<
    Record<string, unknown>
  >,
  needsResult: true,
  needsData: false,
  needsFiles: true,
  body: String.raw`
TOL = ${JSON.stringify(FEM_TOLERANCE_PCT)}
MATS = ${JSON.stringify(FEM_MATERIALS)}
claim = CLAIM or {}
mismatches = []
def off(name, expected, claimed, tol=1e-6):
    if expected is None and claimed is None: return
    if expected is None or claimed is None or abs(expected - num(claimed)) > tol * max(1.0, abs(expected)):
        mismatches.append({"problem": name, "expected": expected, "claimed": claimed})
S = claim.get("shape")
pp = P
m = pp.get("material", "steel_s355")
MAT = MATS[m] if isinstance(m, str) else m
E, nu, rho, fy = num(MAT["E_MPa"]), num(MAT["nu"]), num(MAT["density_kg_m3"]), num(MAT["yield_MPa"])
nodes = [[num(r[k]) for k in ("x_mm", "y_mm", "z_mm", "ux_mm", "uy_mm", "uz_mm", "von_mises_MPa")] for r in rows("/input/result.csv")]
if len(nodes) < 1000:
    mismatches.append({"problem": "mesh too coarse to judge", "nodes": len(nodes)})
if len(nodes) != int(num(claim.get("nodes"))):
    mismatches.append({"problem": "node count", "listed": len(nodes), "claimed": claim.get("nodes")})
mag = lambda n: math.sqrt(n[3] ** 2 + n[4] ** 2 + n[5] ** 2)
vm = max(n[6] for n in nodes)
off("peak von Mises from the nodes", vm, claim.get("max_von_mises_MPa"))
off("peak displacement from the nodes", max(mag(n) for n in nodes), claim.get("max_displacement_mm"))
off("safety factor", fy / vm, claim.get("safety_factor"))
# The textbook answers, written again here.
G = E / (2.0 * (1.0 + nu))
if S == "beam":
    L, b, h, F = num(pp.get("length_mm", 200)), num(pp.get("width_mm", 20)), num(pp.get("height_mm", 30)), num(pp.get("force_N", 1000))
    I = b * h * h * h / 12.0
    ref_s = F * L * h / (4.0 * I)
    ref_d = F * L ** 3 / (3.0 * E * I) + 6.0 * F * L / (5.0 * G * b * h)
    vol = L * b * h; applied = F
    fem_s = max(n[6] * (L / 2) / (L - n[0]) for n in nodes if abs(n[0] - L / 2) <= 0.05 * L)
    fem_d = max(mag(n) for n in nodes if n[0] >= L * (1 - 1e-6))
elif S == "plate_hole":
    L, W, t, d, F = (num(pp.get(k, v)) for k, v in (("length_mm", 240), ("width_mm", 60), ("thickness_mm", 5), ("hole_diameter_mm", 20), ("force_N", 20000)))
    r = d / W
    ref_s = (3.0 - 3.14 * r + 3.667 * r * r - 1.527 * r ** 3) * F / ((W - d) * t)
    ref_d = None; fem_d = None
    vol = (L * W - math.pi * d * d / 4.0) * t; applied = F
    fem_s = max(n[6] for n in nodes if W / 2 <= n[0] <= L - W / 2)
else:
    ri, ro, L, p = (num(pp.get(k, v)) for k, v in (("inner_radius_mm", 40), ("outer_radius_mm", 50), ("length_mm", 60), ("pressure_MPa", 10)))
    hoop = p * (ro * ro + ri * ri) / (ro * ro - ri * ri)
    ref_s = math.sqrt(hoop * hoop + p * p + hoop * p)
    ref_d = ri / E * (hoop + nu * p)
    vol = math.pi * (ro * ro - ri * ri) * L; applied = None
    bore = [n for n in nodes if abs(math.hypot(n[0], n[1]) - ri) <= 1e-3 * ri]
    fem_s = sum(n[6] for n in bore) / max(1, len(bore))
    fem_d = sum((n[0] * n[3] + n[1] * n[4]) / math.hypot(n[0], n[1]) for n in bore) / max(1, len(bore))
off("reference stress", ref_s, claim.get("reference_stress_MPa"))
off("reference displacement", ref_d, claim.get("reference_displacement_mm"))
off("compared stress from the nodes", fem_s, claim.get("fem_stress_MPa"))
off("compared displacement from the nodes", fem_d, claim.get("fem_displacement_mm"))
off("mass", vol * 1e-9 * rho, claim.get("mass_kg"))
tol = TOL.get(S, 5)
dev_s = abs(fem_s - ref_s) / ref_s * 100
if dev_s > tol:
    mismatches.append({"problem": "FEM stress off the textbook answer", "fem": fem_s, "theory": ref_s, "deviation_pct": dev_s, "allowed_pct": tol})
if ref_d is not None and abs(fem_d - ref_d) / ref_d * 100 > tol:
    mismatches.append({"problem": "FEM displacement off the textbook answer", "fem": fem_d, "theory": ref_d, "allowed_pct": tol})
if num(claim.get("convergence_pct")) > 5:
    mismatches.append({"problem": "mesh not converged", "change_pct": claim.get("convergence_pct")})
# CalculiX's own reaction totals must balance the load.
balance = "no support reactions (symmetry planes)"
if applied is not None:
    tot = None
    try:
        lines = open("/input/ccx.dat").read().splitlines()
        for i, l in enumerate(lines):
            if "total force" in l.lower():
                for nxt in lines[i + 1:i + 4]:
                    try:
                        vals = [float(v) for v in nxt.split()[-3:]]
                        if len(vals) == 3: tot = vals; break
                    except ValueError:
                        pass
    except OSError:
        pass
    if tot is None:
        mismatches.append({"problem": "no support reactions in CalculiX's output"})
        balance = "reactions missing"
    else:
        rf = math.sqrt(sum(v * v for v in tot))
        if abs(rf - applied) > 0.01 * applied:
            mismatches.append({"problem": "reactions do not balance the load", "reaction_N": rf, "load_N": applied})
        balance = "reactions %.1f N balance the load %.1f N" % (rf, applied)
ok = fy / vm >= num(claim.get("required_safety_factor")) and (pp.get("max_displacement_mm") is None or max(mag(n) for n in nodes) <= num(pp.get("max_displacement_mm")))
if bool(claim.get("design_ok")) != ok:
    mismatches.append({"problem": "design_ok", "expected": ok, "claimed": claim.get("design_ok")})
verdict(not mismatches, len(nodes), dev_s, mismatches,
        "%s: %d nodes; %s; FEM %.1f MPa against theory %.1f MPa (%.1f%%, allowed %d%%)%s; peak %.1f MPa, safety factor %.2f" % (
            S, len(nodes), balance, fem_s, ref_s, dev_s, tol,
            "" if ref_d is None else "; displacement %.4f mm against %.4f mm" % (fem_d, ref_d), vm, fy / vm))
`,
  limits: { timeoutMs: 300_000, memoryMb: 1024 },
};
