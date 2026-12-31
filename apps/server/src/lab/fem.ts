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
const material = z.union(
  [
    z.enum(Object.keys(FEM_MATERIALS) as [string, ...string[]]),
    // A name beside the numbers is only a name.
    z.object({
      E_MPa: z.number().min(100).max(1_500_000),
      nu: z.number().min(0).max(0.49),
      density_kg_m3: z.number().min(10).max(25_000),
      yield_MPa: z.number().positive().max(10_000),
    }),
  ],
  {
    error: `one of ${Object.keys(FEM_MATERIALS).join(', ')}, or for any other material (a plastic, a wood) its own four numbers with a source: {E_MPa, nu, density_kg_m3, yield_MPa}`,
  },
);

const common = {
  material: material.default('steel_s355'),
  required_safety_factor: z.number().min(1).max(10).default(1.5),
  max_displacement_mm: z.number().positive().max(1000).optional(),
  /** Element size of the coarser mesh; the finer one is 1.6 times smaller. */
  mesh_mm: z.number().positive().max(500).optional(),
};

/** The largest part file a run takes (STEP or BREP text). */
export const MAX_GEOMETRY = 12_000_000;

/**
 * A face of a part, found by geometry: the plane at the part's lowest or highest x, y or z (or
 * at a coordinate), or every cylindrical face of a radius (the bore of a bolt hole).
 */
const FACE = z.union(
  [
    z
      .object({
        axis: z.enum(['x', 'y', 'z']),
        at: z.union([z.enum(['min', 'max']), z.number()]),
      })
      .strict(),
    z.object({ hole_radius_mm: z.number().positive().max(5000) }).strict(),
  ],
  {
    error:
      'a face is {axis: "x"|"y"|"z", at: "min"|"max"|<number in mm>} or {hole_radius_mm: <number>}',
  },
);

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
  z
    .object({
      shape: z.literal('part'),
      /** Filled in by run_simulation from from_task or path; a bot does not paste a file here. */
      geometry: z
        .object({
          format: z.enum(['step', 'brep']),
          text: z.string().min(50).max(MAX_GEOMETRY),
          source: z.string().max(300),
        })
        .strict()
        .optional(),
      from_task: z.string().max(80).optional(),
      path: z.string().max(500).optional(),
      part: z.string().max(200).optional(),
      part_index: z.number().int().min(0).max(500).default(0),
      fixed: z.array(FACE).min(1).max(10),
      loads: z
        .array(
          z
            .object({
              on: FACE,
              force_N: z.number().positive().max(1e8),
              direction: z.tuple([z.number(), z.number(), z.number()], {
                error: 'three numbers [x, y, z]; down is [0, 0, -1]',
              }),
            })
            .strict()
            .refine((l) => Math.hypot(...l.direction) > 1e-9, { message: 'direction is zero' }),
        )
        .min(1)
        .max(10),
      ...common,
    })
    .strict()
    .refine((p) => p.geometry, {
      message:
        'Name the part: from_task (a CAD lab task: turbofan, design_assembly, rocket_cad, cad_model) with part (its name in that task), or path (a .step/.stp/.brep file on your computer)',
    }),
]);

/** Shapes, references and regions, restated in the check (written separately there). */
const FEM_BODY = String.raw`
import os, time, multiprocessing
# One thread for CalculiX. With several, this build now and then returns a wrong solution and exit
# code 0: one identical deck solved on 8 threads had support reactions of 749 N and 15546 N for a
# 500 N load in 2 of 162 runs; on one thread, 0 of 454. FreeCAD ignores OMP_NUM_THREADS and starts
# ccx with cpu_count() threads, so that is what has to say one. It is no slower in a 2-cpu sandbox.
os.environ["OMP_NUM_THREADS"] = "1"
multiprocessing.cpu_count = lambda: 1
sys.path[:0] = ["/usr/lib/freecad-python3/lib", "/usr/share/freecad/Ext", "/usr/share/freecad/Mod", "/usr/share/freecad/Mod/Fem"]
import contextlib, io
import FreeCAD, Part, ObjectsFem
from femmesh.gmshtools import GmshTools
from femtools import ccxtools

MATS = ${JSON.stringify(FEM_MATERIALS)}
M = MATS[P["material"]] if isinstance(P["material"], str) else P["material"]
E, NU, RHO, YIELD = float(M["E_MPa"]), float(M["nu"]), float(M["density_kg_m3"]), float(M["yield_MPa"])
G = E / (2 * (1 + NU))
S = P["shape"]

PART = None
FOUND = {}
if S == "part":
    g = P["geometry"]
    src = "/tmp/part." + ("stp" if g["format"] == "step" else "brep")
    open(src, "w").write(g["text"])
    whole = Part.Shape(); whole.read(src)
    solids = whole.Solids
    if not solids:
        raise RuntimeError("The file has no solid in it (%s)" % g["source"])
    if P["part_index"] >= len(solids):
        raise RuntimeError("The file has %d solids; part_index %d is not one" % (len(solids), P["part_index"]))
    PART = solids[P["part_index"]]
    if not PART.isValid():
        PART.fix(1e-6, 1e-6, 1e-6)

def unit(v):
    n = math.sqrt(sum(c * c for c in v))
    return [c / n for c in v]

def matches(f, sel, bb):
    """Whether a face is the one a selector names (see FACE in the engine's parameters)."""
    kind = f.Surface.__class__.__name__
    if "hole_radius_mm" in sel:
        r = float(sel["hole_radius_mm"])
        return kind == "Cylinder" and abs(f.Surface.Radius - r) <= 0.01 * max(1.0, r)
    a = "xyz".index(sel["axis"])
    lo, hi = (bb.XMin, bb.XMax) if a == 0 else (bb.YMin, bb.YMax) if a == 1 else (bb.ZMin, bb.ZMax)
    at = lo if sel["at"] == "min" else hi if sel["at"] == "max" else float(sel["at"])
    fb = f.BoundBox
    flo, fhi = (fb.XMin, fb.XMax) if a == 0 else (fb.YMin, fb.YMax) if a == 1 else (fb.ZMin, fb.ZMax)
    tol = 1e-4 * max(1.0, bb.DiagonalLength)
    return kind == "Plane" and abs(flo - at) <= tol and abs(fhi - at) <= tol

def reference():
    """The textbook answer, and where in the part it is compared."""
    if S == "part":
        applied = [sum(l["force_N"] * unit(l["direction"])[i] for l in P["loads"]) for i in range(3)]
        return {"stress": None, "stress_where": "peak away from the fixed faces (no textbook answer for a part)",
                "disp": None, "disp_where": None, "volume": PART.Volume, "applied": math.sqrt(sum(c * c for c in applied)),
                "applied_vector": applied}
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
    elif S == "tube":
        ri, ro, L = P["inner_radius_mm"], P["outer_radius_mm"], P["length_mm"]
        ring = Part.makeCylinder(ro, L).cut(Part.makeCylinder(ri, L))
        shape = ring.common(Part.makeBox(ro * 2, ro * 2, L))
    else:
        shape = PART.copy()
    part = doc.addObject("Part::Feature", "Part"); part.Shape = shape
    def faces(pred):
        return [(part, "Face%d" % (i + 1)) for i, f in enumerate(shape.Faces) if pred(f)]
    near = lambda a, b: abs(a - b) < 1e-6 * max(1.0, abs(b))
    an = ObjectsFem.makeAnalysis(doc, "Analysis")
    mat = ObjectsFem.makeMaterialSolid(doc, "Material")
    mat.Material = {"Name": "Lab material", "YoungsModulus": "%r MPa" % E, "PoissonRatio": "%r" % NU, "Density": "%r kg/m^3" % RHO}
    an.addObject(mat)
    if S == "part":
        bb = shape.BoundBox
        found = {}
        fixed = []
        for j, sel in enumerate(P["fixed"]):
            hit = faces(lambda f, s=sel: matches(f, s, bb))
            if not hit:
                raise RuntimeError("No face matches fixed[%d] %s; the part spans x %.2f..%.2f, y %.2f..%.2f, z %.2f..%.2f mm" % (
                    j, json.dumps(sel), bb.XMin, bb.XMax, bb.YMin, bb.YMax, bb.ZMin, bb.ZMax))
            fixed += hit; found["fixed[%d]" % j] = len(hit)
        fix = ObjectsFem.makeConstraintFixed(doc, "Fixed"); fix.References = fixed; an.addObject(fix)
        for j, l in enumerate(P["loads"]):
            hit = faces(lambda f, s=l["on"]: matches(f, s, bb))
            if not hit:
                raise RuntimeError("No face matches loads[%d].on %s; the part spans x %.2f..%.2f, y %.2f..%.2f, z %.2f..%.2f mm" % (
                    j, json.dumps(l["on"]), bb.XMin, bb.XMax, bb.YMin, bb.YMax, bb.ZMin, bb.ZMax))
            found["loads[%d]" % j] = len(hit)
            # FreeCAD takes a force's direction from an edge: a line drawn along it.
            d = unit(l["direction"])
            line = doc.addObject("Part::Line", "Dir%d" % j)
            line.X1, line.Y1, line.Z1 = 0, 0, 0
            line.X2, line.Y2, line.Z2 = d[0] * 100, d[1] * 100, d[2] * 100
            doc.recompute()
            load = ObjectsFem.makeConstraintForce(doc, "Load%d" % j)
            load.References = hit; load.Force = float(l["force_N"])
            load.Direction = (line, ["Edge1"]); load.Reversed = False
            an.addObject(load)
        FOUND.update(found)
    elif S in ("beam", "plate_hole"):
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

def whole_load(path, an):
    """
    Every force in the deck as large as it was asked for. FreeCAD gives each node of a face its
    share of the face's true area, but on the mesh a round face is a polygon and a little smaller:
    on the tip of a thin pin 15 N came out as 14.8 N, and no other shape or mesh of the part's
    builder could put that right.
    """
    want = {o.Name: float(o.Force) for o in an.Group if o.isDerivedFrom("Fem::ConstraintForce")}
    if not want:
        return
    lines = open(path).read().split("\n")
    at, name, block = {n: [] for n in want}, None, False
    for i, l in enumerate(lines):
        if l.startswith("**"):
            if l[2:].strip() in want: name = l[2:].strip()
        elif l.startswith("*"):
            block, name = l.upper().startswith("*CLOAD"), None
        elif block and name:
            v = l.split(",")
            if len(v) == 3: at[name].append((i, v[0], int(v[1]), float(v[2])))
    for n, rows in at.items():
        got = math.sqrt(sum(sum(r[3] for r in rows if r[2] == k) ** 2 for k in (1, 2, 3)))
        if got < 0.75 * want[n]:
            raise RuntimeError("The mesh is too coarse for a loaded face: only %.0f%% of its force is on it. Give a smaller mesh_mm, or put the force on a larger face." % (100 * got / want[n]))
        for i, node, dof, v in rows: lines[i] = "%s,%d,%.13E" % (node, dof, v * want[n] / got)
    open(path, "w").write("\n".join(lines))

# What CalculiX solves within its 3 GB, in a minute or two. The size of a mesh says little about
# it: eight screw holes in a small plate, each drawn round by twelve elements, took a mesh of
# 5 mm past 120 000 nodes, and the solver ended without a word.
MOST_NODES = 70000
# Where a mesh that came out past it is brought to: solved in under a minute, and as good to a per cent.
AIM_NODES = 45000

def solve(size, around=12, grow=1.0, straight=False):
    doc = FreeCAD.newDocument("lab%d" % int(size * 1000))
    part, an, shape = build(doc)
    solver = ObjectsFem.makeSolverCalculixCcxTools(doc, "Solver")
    solver.AnalysisType = "static"; solver.GeometricalNonlinearity = "linear"
    an.addObject(solver)
    mesh = ObjectsFem.makeMeshGmsh(doc, "Mesh"); mesh.Part = part
    mesh.ElementOrder = "2nd"
    def sized():
        mesh.CharacteristicLengthMax = size * grow
        if S == "part":
            mesh.MeshSizeFromCurvature = max(5, int(round(around / grow)))
            if straight:
                # Straight elements cannot turn inside out; twice as many draw a round wall as well.
                mesh.SecondOrderLinear = True
                mesh.MeshSizeFromCurvature = max(16, int(round(24 / grow)))
    sized()
    an.addObject(mesh)
    if S == "part":
        # How fine it may be is found on rough meshes. Straightening the elements takes most of the
        # time, and a turntable with six screw holes had it done three times over, for two meshes
        # that were thrown away: two and a half minutes before the solver had started.
        mesh.HighOrderOptimize = "None"
        for _ in range(4):
            doc.recompute()
            GmshTools(mesh).create_mesh()
            if mesh.FemMesh.NodeCount <= MOST_NODES or grow >= 3:
                break
            grow = min(3.0, grow * max(1.1, (mesh.FemMesh.NodeCount / AIM_NODES) ** 0.4))
            sized()
        # Bent to a small radius in a thin wall, a second-order tetrahedron turns inside out, and
        # CalculiX stops at the first one: the bent elements are straightened out again.
        mesh.HighOrderOptimize = "Elastic+Optimization"
    if S == "plate_hole":
        reg = ObjectsFem.makeMeshRegion(doc, mesh, size / 4, "Hole")
        reg.References = [(part, "Face%d" % (i + 1)) for i, f in enumerate(shape.Faces) if f.Surface.__class__.__name__ == "Cylinder"]
    doc.recompute()
    err = GmshTools(mesh).create_mesh()
    if mesh.FemMesh.NodeCount == 0:
        raise RuntimeError("Gmsh made no mesh: %s" % err)
    if S == "part" and mesh.FemMesh.NodeCount > MOST_NODES and grow < 3:
        FreeCAD.closeDocument(doc.Name)
        return solve(size, around, grow * 1.3, straight)
    fea = ccxtools.FemToolsCcx(an, solver)
    fea.purge_results(); fea.update_objects(); fea.setup_working_dir(); fea.setup_ccx()
    msg = fea.check_prerequisites()
    if msg:
        raise RuntimeError("The analysis is incomplete: %s" % msg)
    # The writer prints its own bookkeeping, which stood on the result card in place of the result.
    with contextlib.redirect_stdout(io.StringIO()):
        fea.write_inp_file()
    whole_load(fea.inp_file_name, an); fea.ccx_run(); fea.load_results()
    res = [o for o in doc.Objects if o.isDerivedFrom("Fem::FemResultObject")]
    if not res:
        # It ends without a word when its memory is full.
        if S == "part" and grow < 3:
            FreeCAD.closeDocument(doc.Name)
            return solve(size, around, grow * 1.5, straight)
        raise RuntimeError("CalculiX gave no result on %d nodes: most likely too many for its memory. Give a larger mesh_mm, or leave out what carries no load." % mesh.FemMesh.NodeCount)
    res = res[0]
    if not res.vonMises:
        said = (fea.ccx_stdout or "") + (fea.ccx_stderr or "")
        inside_out = "nonpositive jacobian" in said
        if inside_out and S == "part" and not straight:
            # It happens now and then to a part that went through an hour before: a fault of the
            # mesh, not of the part, so it is not the builder's to solve.
            FreeCAD.closeDocument(doc.Name)
            return solve(size, around, grow, True)
        why = "elements of the mesh are turned inside out" if inside_out else next((l.strip() for l in said.splitlines() if "ERROR" in l), "no reason given")
        raise RuntimeError("CalculiX could not solve the %.2f mm mesh: %s. Give a smaller mesh_mm, or simplify the shape where it is thin." % (size, why))
    fm = mesh.FemMesh
    # The nodes on the fixed faces: a clamp concentrates stress there that the part does not see.
    supports = set()
    for o in an.Group:
        if o.isDerivedFrom("Fem::ConstraintFixed"):
            for obj, subs in o.References:
                for sub in (subs if isinstance(subs, (list, tuple)) else [subs]):
                    supports.update(fm.getNodesByFace(obj.Shape.getElement(sub)))
    nodes = fm.Nodes
    out = []
    for n, d, vm in zip(res.NodeNumbers, res.DisplacementVectors, res.vonMises):
        x = nodes[n]
        out.append((n, x.x, x.y, x.z, d.x, d.y, d.z, vm, 1 if n in supports else 0))
    # All ten nodes: the ones in the middle of the edges carry the curve of a round wall.
    corners = [fm.getElementNodes(e)[:10] for e in fm.Volumes]
    base = os.path.splitext(fea.inp_file_name)[0]
    return out, base, corners, grow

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
    elif S == "part":
        free = [r for r in rows if not r[8]]
        c["stress"] = max(r[7] for r in free)
        c["disp"] = c["max_displacement_mm"]
        c["away"] = c["stress"]
    else:
        ri = P["inner_radius_mm"]
        bore = [r for r in rows if abs(math.hypot(r[1], r[2]) - ri) <= 1e-3 * ri]
        c["stress"] = sum(r[7] for r in bore) / len(bore)
        c["disp"] = sum((r[1] * r[4] + r[2] * r[5]) / math.hypot(r[1], r[2]) for r in bore) / len(bore)
        c["away"] = vm_max
    return c

def reactions(base):
    """CalculiX's own totals of the support reactions, from its .dat file (all fixed sets added)."""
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
                        v = [float(x) for x in parts[-3:]]
                    except ValueError:
                        continue
                    tot = v if tot is None else [a + b for a, b in zip(tot, v)]
                    break
    return tot

ref = reference()
if S == "part":
    auto = PART.BoundBox.DiagonalLength / 25
elif S == "beam":
    auto = min(P["width_mm"], P["height_mm"]) / 2.5
elif S == "plate_hole":
    auto = min(P["thickness_mm"] * 1.5, P["hole_diameter_mm"] / 2)
else:
    auto = (P["outer_radius_mm"] - P["inner_radius_mm"]) / 2
size = float(P.get("mesh_mm") or auto)
# CalculiX runs out of its 3 GB (no swap) past some 30 000 second-order tetrahedra on the finer
# mesh (a tetrahedron per size^3 / 6): a smaller size is raised to that, and the result says so.
model_volume = ref["volume"] / (4 if S == "tube" else 1)
# Nobody asked for the finest: half of that answers the same to a per cent or so, and in a third
# of the time (a drone's plate took five minutes at the limit).
floor = 1.6 * (6 * model_volume / (30000 if P.get("mesh_mm") else 15000)) ** (1 / 3)
mesh_limited = size < floor
size = max(size, floor)
t0 = time.time()
# The finer mesh first: how fine it could be decides how coarse the other one is, so the two
# always differ enough to say whether the answer has settled.
rows, base, corners, grown = solve(size / 1.6)
fine = compare(rows)
size *= grown
mesh_limited = mesh_limited or grown > 1
coarse_rows, coarse_base, _, _ = solve(size, 12 / 1.6 / grown)
coarse = compare(coarse_rows)
coarse_rf = reactions(coarse_base)
change = lambda a, b: abs(a - b) / max(abs(a), 1e-12) * 100
if S == "part" and change(fine["disp"], coarse["disp"]) > 4 and grown == 1 and time.time() - t0 < 200:
    # Not settled yet, and there is room for a finer one: that is the engine's to try, not a
    # fault of the part. What is already solved is never lost to it.
    try:
        finer_rows, finer_base, finer_corners, again = solve(size / 1.6 ** 2, 12 * 1.6)
    except Exception as e:
        print("A third, finer mesh could not be solved: %s" % e); again = 9
    if again < 1.3:
        coarse, coarse_rf, size = fine, reactions(base), size / 1.6
        rows, base, corners = finer_rows, finer_base, finer_corners
        fine = compare(rows)
stress_conv = change(fine["stress"], coarse["stress"])
# A part's peak stress sits at a corner the mesh refines without end, so a part is judged by its
# displacement converging; a textbook shape by the compared stress.
conv = change(fine["disp"], coarse["disp"]) if S == "part" else stress_conv
rf = reactions(base)
import shutil
shutil.copy(base + ".inp", "/output/model.inp")
if os.path.exists(base + ".dat"):
    shutil.copy(base + ".dat", "/output/ccx.dat")
write_csv("result.csv", ["node", "x_mm", "y_mm", "z_mm", "ux_mm", "uy_mm", "uz_mm", "von_mises_MPa", "support"], rows)
# Not a .csv: the lab stores those as tables, and the check reads it as a file.
write_csv("elements.txt", ["n%d" % (i + 1) for i in range(10)], corners)
mass = ref["volume"] * 1e-9 * RHO
judged = fine["away"] if S == "part" else fine["max_von_mises_MPa"]
sf = YIELD / judged
dev_s = None if ref["stress"] is None else (fine["stress"] - ref["stress"]) / ref["stress"] * 100
dev_d = None if ref["disp"] is None else (fine["disp"] - ref["disp"]) / ref["disp"] * 100
ok = sf >= P["required_safety_factor"] and (P.get("max_displacement_mm") is None or fine["max_displacement_mm"] <= P["max_displacement_mm"])
rf_mag = None if rf is None else math.sqrt(sum(v * v for v in rf))
# The supports have to push back with everything the load puts in, on both meshes: the coarse one
# becomes the error range. CalculiX has returned wrong solutions with exit code 0 (see the thread
# count at the top), and nothing else in its output says so.
for which, total in (("coarse", coarse_rf), ("fine", rf)):
    if ref["applied"] and total is not None:
        carried = math.sqrt(sum(v * v for v in total))
        adrift = abs(carried - ref["applied"]) / ref["applied"]
        if adrift > 0.02:
            raise RuntimeError(
                "on the %s mesh the supports carry %.1f N of the %.1f N put on the part, which is "
                "%.1f%% adrift: CalculiX returned a wrong solution, so there is no result"
                % (which, carried, ref["applied"], adrift * 100)
            )
def versions():
    """Which programs actually produced this, in their own words. A number is only repeatable
    when it says what solved it."""
    import subprocess
    got = {}
    try:
        got["calculix"] = subprocess.run(["ccx", "-v"], capture_output=True, text=True,
                                         timeout=20).stdout.split()[-1]
    except Exception:
        got["calculix"] = "unstated"
    try:
        got["freecad"] = ".".join(FreeCAD.Version()[:3])
    except Exception:
        got["freecad"] = "unstated"
    return got

out = {
    "shape": S, "material": P["material"] if isinstance(P["material"], str) else "custom",
    "E_MPa": E, "nu": NU, "density_kg_m3": RHO, "yield_MPa": YIELD,
    "nodes": len(rows), "elements": len(corners), "mesh_mm": size / 1.6, "coarse_mesh_mm": size, "mesh_limited": mesh_limited,
    "max_von_mises_MPa": fine["max_von_mises_MPa"], "max_von_mises_away_from_supports_MPa": fine["away"],
    "max_displacement_mm": fine["max_displacement_mm"],
    "safety_factor": sf, "safety_factor_basis": "peak von Mises away from the fixed faces" if S == "part" else "peak von Mises",
    "required_safety_factor": P["required_safety_factor"],
    "fem_stress_MPa": fine["stress"], "reference_stress_MPa": ref["stress"], "stress_compared": ref["stress_where"],
    "stress_deviation_pct": dev_s,
    "fem_displacement_mm": fine["disp"], "reference_displacement_mm": ref["disp"], "displacement_compared": ref["disp_where"],
    "displacement_deviation_pct": dev_d,
    "coarse_stress_MPa": coarse["stress"], "convergence_pct": conv, "stress_convergence_pct": stress_conv,
    # The coarse mesh's own compared displacement: what the bench needs to say how far the
    # answer still moves with the mesh, rather than taking a percentage on trust.
    "coarse_displacement_mm": coarse["disp"], "coarse_max_displacement_mm": coarse["max_displacement_mm"],
    "applied_load_N": ref["applied"], "reaction_N": rf_mag, "reaction_vector_N": rf,
    "volume_mm3": ref["volume"], "mass_kg": mass, "design_ok": bool(ok), "solve_s": time.time() - t0,
    "versions": versions(),
}
if S == "part":
    bb = PART.BoundBox
    out.update({"source": P["geometry"]["source"], "part_index": P["part_index"], "solids_in_file": len(solids),
                "faces_found": FOUND, "applied_vector_N": ref["applied_vector"],
                "extent_mm": [bb.XLength, bb.YLength, bb.ZLength]})
summary(out)
if S == "part":
    print("part from %s: peak von Mises %.1f MPa away from the fixed faces (%.1f MPa at them), safety factor %.2f (needs %.2f), max displacement %.4f mm, mass %.4f kg; displacement moves %.1f%% with the mesh, stress %.1f%% (%d nodes)" % (
        P["geometry"]["source"], fine["away"], fine["max_von_mises_MPa"], sf, P["required_safety_factor"], fine["max_displacement_mm"], mass, conv, stress_conv, len(rows)))
    # A plate pressed between its own faces holds anything: true, and no proof that it holds.
    if sf > 100:
        print("A safety factor of %.0f says the load hardly touches this part. Either it is far heavier than it need be, or this is not how it is loaded in use (bent, pulled at its screws, dropped): check fixed and loads before you call it strong." % sf)
else:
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
    'Computes a part by finite elements the way an engineer checks it: FreeCAD builds the solid with its supports and load, Gmsh meshes it into second-order tetrahedra, CalculiX solves it (linear static, small strains, linear-elastic material). Every run is solved on two meshes, so the result says how much it still moves with the mesh (convergence_pct), and is held to its textbook answer. Shapes: "beam" (cantilever, fixed at x=0, force_N down at the free end; compared with Timoshenko deflection and mid-span bending stress), "plate_hole" (plate in tension with a central hole, fixed at one end, force_N pulling the other; peak stress compared with Heywood\x27s Kt on the net section), "tube" (open-ended tube under internal pressure_MPa, a quarter by symmetry; bore stress and growth compared with Lame), and "part": a real part from a STEP or BREP, given as from_task (a CAD lab task id: turbofan, design_assembly, rocket_cad, cad_model) with part (its name there), or path (a .step or .brep on your computer); Reality fetches the file. A part has fixed: faces held still and loads: [{on, force_N, direction:[x,y,z]}] (the force spread over the face); a face is {axis:"x"|"y"|"z", at:"min"|"max"|<mm>} (the flat face at that side of the part) or {hole_radius_mm} (every bore of that radius, e.g. bolt holes). A part is judged by the peak stress away from its fixed faces and by its displacement converging (its sharp inner corners never converge in stress: give them fillets); its check balances the reactions against the forces and recomputes its volume from the mesh. Materials: steel_s355, stainless_304, aluminium_6061_t6, aluminium_2219_t87, titanium_ti6al4v, or {E_MPa, nu, density_kg_m3, yield_MPa}. Reports max_von_mises_MPa (the peak, including the stress concentrated at a clamped support, which grows with the mesh), max_von_mises_away_from_supports_MPa, max_displacement_mm, safety_factor (yield over the peak), mass_kg, design_ok (safety_factor >= required_safety_factor and, if given, max_displacement_mm kept). Lengths in mm, forces in N, stresses in MPa. Not covered: plasticity, buckling, contact between parts (a part is one solid), pressure loads on a part, fatigue, dynamics.',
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
table = rows("/input/result.csv")
nodes = [[num(r[k]) for k in ("x_mm", "y_mm", "z_mm", "ux_mm", "uy_mm", "uz_mm", "von_mises_MPa")] + [num(r.get("support", 0))] for r in table]
if len(nodes) < 1000:
    mismatches.append({"problem": "mesh too coarse to judge", "nodes": len(nodes)})
if len(nodes) != int(num(claim.get("nodes"))):
    mismatches.append({"problem": "node count", "listed": len(nodes), "claimed": claim.get("nodes")})
mag = lambda n: math.sqrt(n[3] ** 2 + n[4] ** 2 + n[5] ** 2)
vm = max(n[6] for n in nodes)
peak_d = max(mag(n) for n in nodes)
off("peak von Mises from the nodes", vm, claim.get("max_von_mises_MPa"))
off("peak displacement from the nodes", peak_d, claim.get("max_displacement_mm"))
if num(claim.get("convergence_pct")) > 5:
    mismatches.append({"problem": "the answer still moves with the mesh by more than 5%: give a smaller mesh_mm, or more material where the part is thinnest", "change_pct": claim.get("convergence_pct")})

def ccx_reactions():
    """The support reaction totals CalculiX printed, all fixed sets added."""
    tot = None
    try:
        lines = open("/input/ccx.dat").read().splitlines()
    except OSError:
        return None
    for i, l in enumerate(lines):
        if "total force" in l.lower():
            for nxt in lines[i + 1:i + 4]:
                try:
                    vals = [float(v) for v in nxt.split()[-3:]]
                except ValueError:
                    continue
                if len(vals) == 3:
                    tot = vals if tot is None else [a + b for a, b in zip(tot, vals)]
                    break
    return tot

dev_s = 0.0
if S == "part":
    # No textbook answer: the solid's volume from the mesh's own tetrahedra, the support reactions
    # against the forces as asked (not as claimed), and the judged stress from the nodes.
    xyz = {int(num(r["node"])): (num(r["x_mm"]), num(r["y_mm"]), num(r["z_mm"])) for r in table}
    vol = 0.0
    # Each element as the eight small ones between its corners and the middles of its edges. By the
    # corners alone a round wall is a coarse polygon: a sound thin tube came out 2% too small.
    SMALL = ((0, 4, 6, 7), (4, 1, 5, 8), (6, 5, 2, 9), (7, 8, 9, 3), (4, 5, 6, 8), (4, 6, 7, 8), (6, 5, 9, 8), (6, 9, 7, 8))
    for e in rows("/input/elements.txt"):
        at = [xyz[int(num(e["n%d" % (i + 1)]))] for i in range(10)]
        for k in SMALL:
            a, b, c, d = (at[i] for i in k)
            u = [b[i] - a[i] for i in range(3)]; v = [c[i] - a[i] for i in range(3)]; w = [d[i] - a[i] for i in range(3)]
            vol += abs(u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0])) / 6.0
    claimed_vol = num(claim.get("volume_mm3"))
    if abs(vol - claimed_vol) > 0.02 * claimed_vol:
        mismatches.append({"problem": "volume of the mesh is not the part's", "mesh_mm3": vol, "claimed_mm3": claimed_vol})
    off("mass", claimed_vol * 1e-9 * rho, claim.get("mass_kg"))
    applied = [0.0, 0.0, 0.0]
    for l in pp.get("loads") or []:
        dv = [num(x) for x in l["direction"]]; n = math.sqrt(sum(x * x for x in dv))
        for i in range(3): applied[i] += num(l["force_N"]) * dv[i] / n
    load = math.sqrt(sum(x * x for x in applied))
    tot = ccx_reactions()
    if tot is None:
        mismatches.append({"problem": "no support reactions in CalculiX's output"})
        balance = "reactions missing"
    else:
        rest = math.sqrt(sum((tot[i] + applied[i]) ** 2 for i in range(3)))
        if rest > 0.01 * load:
            mismatches.append({"problem": "reactions do not balance the forces", "reaction_N": tot, "forces_N": applied})
        balance = "reactions (%.1f, %.1f, %.1f) N balance the forces %.1f N" % (tot[0], tot[1], tot[2], load)
    free = [n for n in nodes if not n[7]]
    judged = max(n[6] for n in free)
    off("peak von Mises away from the fixed faces", judged, claim.get("max_von_mises_away_from_supports_MPa"))
    note = "part: %d nodes; mesh volume %.1f mm3 (part %.1f); %s; peak %.1f MPa away from the fixed faces, safety factor %.2f" % (
        len(nodes), vol, claimed_vol, balance, judged, fy / judged)
else:
    judged = vm
    G = E / (2.0 * (1.0 + nu))
    # The textbook answers, written again here.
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
    # CalculiX's own reaction totals must balance the load.
    balance = "no support reactions (symmetry planes)"
    if applied is not None:
        tot = ccx_reactions()
        if tot is None:
            mismatches.append({"problem": "no support reactions in CalculiX's output"})
            balance = "reactions missing"
        else:
            rf = math.sqrt(sum(v * v for v in tot))
            if abs(rf - applied) > 0.01 * applied:
                mismatches.append({"problem": "reactions do not balance the load", "reaction_N": rf, "load_N": applied})
            balance = "reactions %.1f N balance the load %.1f N" % (rf, applied)
    note = "%s: %d nodes; %s; FEM %.1f MPa against theory %.1f MPa (%.1f%%, allowed %d%%)%s; peak %.1f MPa, safety factor %.2f" % (
        S, len(nodes), balance, fem_s, ref_s, dev_s, tol,
        "" if ref_d is None else "; displacement %.4f mm against %.4f mm" % (fem_d, ref_d), vm, fy / vm)
off("safety factor", fy / judged, claim.get("safety_factor"))
ok = fy / judged >= num(claim.get("required_safety_factor")) and (pp.get("max_displacement_mm") is None or peak_d <= num(pp.get("max_displacement_mm")))
if bool(claim.get("design_ok")) != ok:
    mismatches.append({"problem": "design_ok", "expected": ok, "claimed": claim.get("design_ok")})
verdict(not mismatches, len(nodes), dev_s, mismatches, note)
`,
  limits: { timeoutMs: 300_000, memoryMb: 1024 },
};
