import { z } from 'zod';
import type { Check } from '../verification/checks.ts';
import type { LabEngine } from './engines.ts';
import { MAX_GEOMETRY } from './fem.ts';

/**
 * The lab bench (packages/provebench): a bot builds a part, an assembly, a board, a flex circuit, a
 * molecule, a circuit, an orbit… in Python on a `bench`, and writes onto it the numbers that
 * matter. The bench measures each number twice, on the exact geometry and again by an independent
 * method, and writes a scene bundle the lab window shows in 3D, live while the bot works. Libraries
 * a bot fetched (get_library) and files from its own computer come into the bench too, so whatever
 * they make is measured the same way.
 */

export const PROVEBENCH_IMAGE = process.env.PROVEBENCH_IMAGE ?? 'reality-provebench:dev';

/** A file from the bot's computer, fetched by Reality (never pasted by the bot). */
const benchFile = z.object({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/),
  text: z.string().max(MAX_GEOMETRY),
});

const PARAMS = z
  .object({
    title: z.string().min(1).max(120),
    description: z.string().max(600).default(''),
    script: z.string().min(1).max(200_000),
    /** Python libraries the bot fetched with get_library, mounted read-only for the script. */
    libraries: z.array(z.string().min(1).max(120)).max(8).default([]),
    /** Paths of STEP, BREP or other text files on the bot's computer, to measure on the bench. */
    files: z.array(z.string().min(1).max(400)).max(8).default([]),
    /** Filled in by run_simulation from `files`. */
    _files: z.array(benchFile).max(8).optional(),
    /** Keys of the room's team sheet this bench draws to: the dimensions the calculations gave. */
    sheet: z
      .array(z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,59}$/))
      .max(40)
      .default([]),
    /** Filled in by run_simulation from `sheet`: the values as the sheet holds them now. */
    _sheet: z
      .array(
        z.object({
          key: z.string(),
          value: z.number(),
          unit: z.string().max(40),
          checked: z.boolean(),
          version: z.number().int(),
        }),
      )
      .max(40)
      .optional(),
    /** The room's sketch lies on the bench as numbers, for what is reckoned about the whole. */
    sketch: z.boolean().default(false),
    /** Filled in by run_simulation when `sketch` is true: the version as it stands now. */
    _sketch: z
      .object({
        version: z.number().int(),
        form: z.string(),
        key: z.string(),
        data: z.record(z.string(), z.unknown()),
      })
      .optional(),
    /** Who works at the bench, for the live feed: filled in with the bot's name. */
    who: z.string().max(80).optional(),
  })
  .strict();

const BODY = String.raw`
import os, runpy
from provebench.bench import Bench

INPUTS = "/tmp/inputs"
os.makedirs(INPUTS, exist_ok=True)
for f in P.get("_files") or []:
    with open(os.path.join(INPUTS, f["name"]), "w", encoding="utf-8") as out:
        out.write(f["text"])
if P.get("_sketch"):
    import json as _json
    with open(os.path.join(INPUTS, "sketch.json"), "w", encoding="utf-8") as out:
        _json.dump(P["_sketch"]["data"], out)

bench = Bench(P["title"], P.get("description") or "")
# The numbers the team computed, as the team sheet holds them: a dimension drawn with
# from_sheet carries the computed value as its claim, so the bench measures the drawing against
# the calculation, and the check measures it again on the mesh.
SHEET_ROWS = {e["key"]: e for e in P.get("_sheet") or []}
SHEET = {k: e["value"] for k, e in SHEET_ROWS.items()}
DRAWN = {}
def from_sheet(key, label, kind, refs, **kw):
    if key not in SHEET:
        raise KeyError('"%s" is not among the sheet values this bench asked for (sheet=[...]): %s' % (key, ", ".join(SHEET) or "none"))
    value = float(SHEET[key])
    kw.setdefault("tolerance", max(abs(value) * 1e-3, 0.01))
    a = bench.annotate(label, kind, refs, claim=value, note=("from the team sheet: %s" % key), **kw)
    DRAWN.setdefault(key, []).append(a)
    return a
SKETCH = None
if P.get("_sketch"):
    from provebench.probe import sketch_in
    SKETCH = sketch_in(INPUTS)
live = bench.live("/output", who=P.get("who") or "Bot")
script = "/tmp/bench_script.py"
with open(script, "w", encoding="utf-8") as f:
    f.write(P["script"])
try:
    runpy.run_path(script, init_globals={"bench": bench, "live": live, "INPUTS": INPUTS, "SHEET": SHEET, "from_sheet": from_sheet, "SKETCH": SKETCH}, run_name="__provebench__")
except BaseException as e:
    live.fail("Stopped: %s" % e)
    raise
scene = live.done("%s: built and checked" % bench.title)

s = scene["checks"]["summary"]
items = scene["checks"]["items"]
# Each sheet value against the drawing: drawn at all, and the kernel's measurement within its tolerance.
sheet = []
for key, e in SHEET_ROWS.items():
    drawn = DRAWN.get(key) or []
    worst = None
    for a in drawn:
        off = None if a.kernel is None else abs(a.kernel - float(e["value"]))
        if worst is None or off is None or (worst[1] is not None and off > worst[1]): worst = (a, off)
    if worst is None: status, measured, ann = "not drawn", None, None
    else:
        ann, off = worst
        measured = ann.kernel
        status = "matches" if off is not None and off <= ann.tolerance else "off"
    sheet.append({"key": key, "value": float(e["value"]), "unit": e["unit"], "checked": bool(e["checked"]), "version": e["version"],
                  "annotation": ann.id if ann else None, "label": ann.label if ann else None, "measured": measured,
                  "tolerance": ann.tolerance if ann else None, "status": status})
def lying(scene):
    steps = [f for f in P.get("_files") or [] if f["name"].lower().endswith((".step", ".stp"))]
    if not steps:
        return []
    from provebench.fit import on_bench
    return on_bench(scene, steps)
# Did a number computed twice come out of the file, or was it typed in beside it? The script runs
# again on the file made a little different: what was computed from it moves (provebench.probe).
def probed(files, twice):
    if not files or not twice:
        return {}
    import json, subprocess
    job = {"script": script, "inputs": INPUTS, "files": files, "was": twice, "sheet": SHEET, "path": sys.path,
           "keep": "/output", "out": "/tmp/probe.json"}
    with open("/tmp/probe_job.json", "w", encoding="utf-8") as f:
        json.dump(job, f)
    failed = {n: {"moved": [], "still": sorted(twice), "tried": 0, "why": "the second run took too long or stopped"} for n in files}
    try:
        ran = subprocess.run([sys.executable, "-m", "provebench.probe", "/tmp/probe_job.json"], timeout=420,
                             capture_output=True, text=True, errors="replace")
        if ran.returncode:
            print("probe:", ran.stderr[-1500:], file=sys.stderr)
            for v in failed.values():
                v["why"] = (ran.stderr.strip().splitlines() or ["it stopped"])[-1][:200]
        with open(job["out"], encoding="utf-8") as f:
            return json.load(f)
    except (subprocess.TimeoutExpired, OSError, ValueError):
        # Stopped half way it could not put the first run's files back.
        if os.path.isdir("/tmp/probe.json.keep"):
            from provebench.probe import put_back
            put_back("/tmp/probe.json.keep", "/output")
        return failed
LYING = lying(scene)
# A number that missed its goal is still that number: whoever asks for it is told how far off it is.
TWICE = {n["id"]: n["values"] for n in bench.notes if "values" in n and (n["ok"] or n["values"].get("sound"))}
PROBED = probed(LYING + (["sketch.json"] if P.get("_sketch") else []), TWICE)
GOALS = [n for n in bench.notes if n.get("values", {}).get("sound") is not None]
rows_out = [[i.get("title", i["id"]), "passed" if i["ok"] else "failed", i.get("method", ""), i.get("detail", "")] for i in items]
for r in sheet:
    rows_out.append(["Sheet: %s = %g %s" % (r["key"], r["value"], r["unit"]), "passed" if r["status"] == "matches" else "failed",
                     "dimension drawn from the team sheet, measured on the model",
                     "%s: %s%s" % (r["label"] or "not drawn", r["status"], "" if r["measured"] is None else " (measured %g)" % r["measured"])
                     + ("" if r["checked"] else "; the sheet value is only claimed, no checked lab task reports it")])
write_csv("result.csv", ["check", "status", "method", "detail"], rows_out)
labels = [a for a in scene["annotations"] if a.get("kind") != "note"]
summary({
    "title": bench.title,
    "parts": len(scene["parts"]),
    "labels": len(labels),
    "checks_passed": s["passed"],
    "checks_failed": s["failed"],
    "verified": s.get("verified", 0),
    "mismatch": s.get("mismatch", 0),
    "unconfirmed": s.get("unconfirmed", 0),
    "kinds": sorted(k for k in scene if k not in ("format", "title", "description", "parts", "annotations", "checks", "files", "groups", "explode", "units", "notes")),
    "failed": ([i.get("title", i["id"]) for i in items if not i["ok"]] + ["sheet %s %s" % (r["key"], r["status"]) for r in sheet if r["status"] != "matches"])[:20],
    # What a proof about a part stands on: the files that lie here as they are, and every number
    # computed twice whose two methods agreed.
    "on_bench": LYING,
    "twice": {k: v["a"] for k, v in TWICE.items()},
    "from_file": PROBED,
    "goals": len(GOALS),
    "goals_missed": [n["title"] for n in GOALS if not n["ok"]][:20],
    "sheet": sheet,
    "sheet_matched": sum(r["status"] == "matches" for r in sheet),
    "sheet_off": [r["key"] for r in sheet if r["status"] != "matches"],
})
print("%s: %d parts, %d labels; checks %d passed, %d failed" % (bench.title, len(scene["parts"]), len(labels), s["passed"], s["failed"]))
if TWICE and not GOALS:
    print("  no goal was set: passed means computed right, not good enough. Give bench.twice min= or max=, what the number has to reach.")
for r in sheet:
    if r["status"] != "matches":
        print("  sheet: %s = %g %s is %s in the drawing%s" % (r["key"], r["value"], r["unit"], r["status"], "" if r["measured"] is None else " (measured %g)" % r["measured"]))
for i in items:
    if not i["ok"]:
        print("  failed: %s: %s" % (i.get("title", i["id"]), i.get("detail", "")))
`;

export const PROVEBENCH_ENGINE: LabEngine = {
  name: 'provebench',
  domain: 'cad',
  title: 'Lab bench: build it and measure every number twice',
  description:
    'The lab bench: write Python that fills `bench` (build123d on OpenCascade for solids) and write onto it the numbers you claim; the bench measures each one twice (on the exact B-rep, and again on the mesh by fitting, sharing no code) and shows the work live in 3D: with your computer on, in Provebench on your desktop (its icon opens it again), the bundle files landing in ~/workspace/lab/<bench>/ where FreeCAD can open the STEP; otherwise in a lab window beside the computers. A claim is green only when both measurements agree with it. Script globals: bench, live (live.say("what you do now"), live.preview("step done")), INPUTS (folder with the files you named), SHEET and from_sheet: name the team-sheet values the part is built to in sheet: ["body_diameter_mm", ...] and draw each with from_sheet(key, label, kind, refs) (bench.annotate with the sheet value as its claim, e.g. from_sheet("body_diameter_mm", "Body OD", "diameter", [face])); the check measures every one again on the mesh, so a drawing that is not the calculation, or a value never drawn, fails. What is reckoned about the whole of the room’s sketch (does it fly straight, does it tip, does it float, does it heat up): sketch: true, and SKETCH holds it in numbers, SKETCH["slots"][id] with shape, at, count, mass_g, centers and boxes (one per copy), and SKETCH["mass_g"] and SKETCH["center"] of all of it, in mm and g; take every dimension and mass from there, because Reality runs the script again on the sketch a little changed, then hand it in with prove_sketch. Solids: from build123d import *; bench.add("name", solid, group="…", material="aluminium"); equal parts: make the solid once and add it again at every place, bench.add(f"rivet_{i}", Pos(x, y, z) * rivet, …), so a real product with thousands of screws and rivets stays quick, and every one is still checked in its place; bench.annotate("Bore", "diameter", [face], claim=18.0) with a face from bench.face("name", type="cylinder", near=[x,y,z], radius=9) (bench.faces("name") lists them); kinds: "diameter", "radius", "distance", "angle", "length" (with axis="x"), "volume", "mass", "count". Other numbers: bench.twice("id", "title", value_a, value_b, method_a="…", method_b="…", claim=0.925, min=0.9) with two methods that share no code; min= and max= are the goal the number has to reach, and without one a green check only says it was computed right; both must give the claim to the digits it is written with (within 0.5 %), so claim what you know (1.71, not 1.71183), or set rel=… yourself. material= takes any name (steel, aluminium, pla, petg, abs, …); one the table lacks needs density=<g/cm³> to have a mass. Parts must not overlap: put a left and a right version side by side with at=Pos(…). Ready kinds: from provebench.drawing import Drawing (production drawing from the 3D model, every dimension measured), from provebench.buildplan import BuildPlan (the build plan of an assembly as one PDF: cover, parts list, assembly steps in the order of bench.explode with item balloons, and a production drawing of every kind of part: BuildPlan(bench, title="…", number="RK-100").build(), after giving each part an explode direction and order; a part built step by step with from provebench.history import History (h.extrude(Plane.XY * Circle(r), 6, label="Blank"), h.extrude(sketch, -6, cut=True, label="Bore"), h.revolve(profile_face), h.add/cut/keep(solid); bench.add("id", h, ...)) gets sheets showing how it is made, each step checked; sub-assemblies nest with bench.group("engine", name="Engine", parent="aft", explode=(0, 0, -1), distance=200), and the plan then builds the deepest first and lists the product structure), from provebench import standard as S (ISO screws, nuts, washers, O-rings, flanges, bent tubes, valves, regulators, standoffs, eyebolts as named Histories; S.fasten(bench, "prefix", points, size="M5", length=16, grip=8, axes=[...]) bolts a whole pattern, every screw needing a real hole), from provebench.pcb import Board, qfn, passive, connector, crystal (multilayer board, placed, routed, checked twice, KiCad file), from provebench.flex import Flex, Stackup (flex circuit with bend zones, IPC-2223 radii, flat pattern, IDF and KiCad), and molecules, simulations, circuits (ngspice), optics, data, quantum circuits, orbits, assemblies and missions (provebench.molecule, sim, circuit, optics, data, quantum, orbit, assembly, mission). Experiments: from provebench.experiment import Experiment — a question, a guess, and the variants that answer it: exp = Experiment(bench, "id", question="…", hypothesis="…", expect="<the variant the guess names>", measures="bulk modulus", unit="GPa", best="max", field="materials", recipe="<this script>"); v = exp.variant("name", {params}); v.twice(a, b, method_a="…", method_b="…", model_a="<what the first number rests on: the theory, the dataset, the instrument>", model_b="…", err=<the error you can account for>) measures it two ways and widens the error range by how far the methods differ — two searches of one model are one method, and the bench says so; v.literature(value, err=…, source=provebench.evidence.source("<author, work>", year=2019, doi=/isbn=/url=/page=/table="…")) and v.measured([points], source=source("<the rig>", kind="measurement", instrument="…", when="2026-11-02")) hold it against what is published and what was measured — a source without a year and without something to look it up by is refused, and so is a measurement that does not say what measured it and when. Whole tables of references come out of real files: from provebench.evidence import table; exp.references_from(table("refs.csv")) reads one row per variant (variant,value,err,kind,source,year,page), digests the file onto the bench and refuses a row whose citation is prose; provebench.refs.shipped("fcc_metals_xray.csv") opens the cited tables that ship with the bench. exp.conclude() ranks them, judges the guess, and says of every variant whether it is known, disagrees with what is known, or is a candidate — a candidate only when it leads by more than the error ranges, both methods agree and rest on two different things, nothing was there to hold it against, and other variants of the same run did match their references. Nothing is ever called a discovery. A number out of another program is held apart from a number out of the world: v.computed_elsewhere(value, err=…, source={"cite": "…", "kind": "computation", "program": "…", "version": "…", "settings": "…"}) is refused without the program, its version and its settings, and a run held up only by another program is never called known. Ready-made experiments a person can start from the lab page live in provebench.recipes (SPECS declares each form, run_recipe runs values, never code); a recipe that declares solver: "gpaw" has the physics solved before the bench sees it — the lab runs the density-functional solver in its own image, offline, and hands over the lattice constant it computed on two grids, so the grid itself becomes the error range. libraries: ids from get_library, importable in the script. files: STEP, BREP or other text files on your computer (e.g. a part you drew in FreeCAD), copied into INPUTS: from build123d import import_step; part = import_step(INPUTS + "/part.step"). Reports parts, labels, checks passed and failed, and names every failed check. Not covered: whether the part is a good design or the board works on a bench; the bench checks that every number written is what the model has.',
  params: PARAMS as unknown as z.ZodType<Record<string, unknown>>,
  requires: [],
  check: 'provebench_verified',
  checkDescription:
    'Opens the bundle the bench wrote and measures it again from its files alone (the mesh, without the kernel): every part closed and its volume recomputed, every label refitted, and the counts of passed and failed checks must be the ones the step reported.',
  body: BODY,
  image: PROVEBENCH_IMAGE,
  librariesLast: true,
  limits: {
    cpus: 2,
    pids: 256,
    timeoutMs: 900_000,
    memoryMb: 3072,
    maxOutputBytes: 200 * 1024 * 1024,
    maxOutputFiles: 60,
    tmpMb: 1024,
  },
};

/** The libraries a bench run asks for, mounted next to what the engine itself requires. */
export const benchLibraries = (params: unknown): string[] => {
  const libs = (params as { libraries?: unknown } | undefined)?.libraries;
  return Array.isArray(libs) ? libs.filter((l): l is string => typeof l === 'string') : [];
};

export const PROVEBENCH_CHECK: Check = {
  name: 'provebench_verified',
  description:
    'Measures the bench bundle again from its own files, without the CAD kernel (closed meshes and their volumes, labels refitted on the mesh), and requires the passed and failed counts the step reported.',
  params: z.object({ step: z.string() }).passthrough() as unknown as z.ZodType<
    Record<string, unknown>
  >,
  needsResult: true,
  needsData: false,
  needsFiles: true,
  image: PROVEBENCH_IMAGE,
  limits: { timeoutMs: 600_000, memoryMb: 3072, cpus: 2, pids: 256, tmpMb: 1024 },
  body: String.raw`
import os
from provebench.verify import verify_bundle
claim = CLAIM or {}
mismatches = []
if not os.path.exists("/input/scene.json"):
    verdict(False, 0, 0.0, [{"problem": "the bench wrote no scene.json"}], "No bundle to check")
else:
    # The bundle is read-only here; verify writes its verdict beside it, so it checks a copy.
    import shutil
    shutil.copytree("/input", "/tmp/bundle")
    scene = verify_bundle("/tmp/bundle")
    s = scene["checks"]["summary"]
    for key, mine in (("checks_passed", s["passed"]), ("checks_failed", s["failed"])):
        if claim.get(key) != mine:
            mismatches.append({"problem": key, "reported": claim.get(key), "recomputed": mine})
    # Drawn against the calculation: every sheet value the bench asked for is a label on the
    # model whose mesh measurement is the sheet value, within the label's tolerance.
    anns = {a["id"]: a for a in scene.get("annotations", [])}
    reported = {r["key"]: r for r in claim.get("sheet") or []}
    for e in P.get("_sheet") or []:
        r = reported.get(e["key"])
        a = anns.get((r or {}).get("annotation") or "")
        if a is None:
            mismatches.append({"problem": "sheet value not drawn", "key": e["key"], "value": e["value"]}); continue
        got = a.get("mesh") if a.get("mesh") is not None else a.get("kernel")
        tol = float(a.get("tolerance") or max(abs(float(e["value"])) * 1e-3, 0.01))
        if got is None or abs(float(got) - float(e["value"])) > tol * 1.5:
            mismatches.append({"problem": "drawn dimension is not the computed one", "key": e["key"], "sheet": e["value"], "drawn": got, "label": a.get("label")})
        elif r.get("status") != "matches":
            mismatches.append({"problem": "the step called a matching dimension off", "key": e["key"], "reported": r.get("status")})
    # The files the step says lay on the bench, looked for again among the parts of the bundle.
    if claim.get("on_bench"):
        from provebench.fit import on_bench
        lay = on_bench(scene, P.get("_files") or [])
        if sorted(lay) != sorted(claim["on_bench"]):
            mismatches.append({"problem": "files on the bench", "reported": claim["on_bench"], "recomputed": lay})
    items = {i["id"]: i for i in scene["checks"]["items"]}
    for key, value in (claim.get("twice") or {}).items():
        v = (items.get(key) or {}).get("values")
        if not v or not (items[key]["ok"] or v.get("sound")) or v.get("a") != value:
            mismatches.append({"problem": "a number computed twice", "key": key, "reported": value, "recomputed": (v or {}).get("a")})
    # Computed right and still not good enough: a run that misses its own goal is no passed run.
    for i in scene["checks"]["items"]:
        v = i.get("values") or {}
        if v.get("min") is None and v.get("max") is None:
            continue
        low = v.get("min") is not None and any(x < v["min"] - 1e-6 * (1 + abs(v["min"])) for x in (v["a"], v["b"]))
        high = v.get("max") is not None and any(x > v["max"] + 1e-6 * (1 + abs(v["max"])) for x in (v["a"], v["b"]))
        if low or high:
            mismatches.append({"problem": "goal missed", "key": "%s is %.4g, needed %s" % (i.get("title", i["id"]), v["a"], " and ".join(
                (["at least %.4g" % v["min"]] if v.get("min") is not None else []) + (["at most %.4g" % v["max"]] if v.get("max") is not None else [])))})
    failed = [i.get("title", i["id"]) for i in scene["checks"]["items"] if not i["ok"]]
    verdict(not mismatches, s["passed"] + s["failed"], 0.0, mismatches + [{"failed_check": f} for f in failed[:5]],
            "Bundle measured again from its files: %d checks passed, %d failed%s%s%s" % (
                s["passed"], s["failed"], ("; failed: " + "; ".join(failed[:5])) if failed else "",
                ("; %d sheet values measured against the drawing" % len(P.get("_sheet") or [])) if P.get("_sheet") else "",
                "".join("; %s: %s" % (m["problem"], m.get("key", "")) for m in mismatches if "problem" in m)))
`,
};
