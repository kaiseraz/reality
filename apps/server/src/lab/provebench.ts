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

bench = Bench(P["title"], P.get("description") or "")
live = bench.live("/output", who=P.get("who") or "Bot")
script = "/tmp/bench_script.py"
with open(script, "w", encoding="utf-8") as f:
    f.write(P["script"])
try:
    runpy.run_path(script, init_globals={"bench": bench, "live": live, "INPUTS": INPUTS}, run_name="__provebench__")
except BaseException as e:
    live.fail("Stopped: %s" % e)
    raise
scene = live.done("%s: built and checked" % bench.title)

s = scene["checks"]["summary"]
items = scene["checks"]["items"]
write_csv("result.csv", ["check", "status", "method", "detail"],
          [[i.get("title", i["id"]), "passed" if i["ok"] else "failed", i.get("method", ""), i.get("detail", "")] for i in items])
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
    "failed": [i.get("title", i["id"]) for i in items if not i["ok"]][:20],
})
print("%s: %d parts, %d labels; checks %d passed, %d failed" % (bench.title, len(scene["parts"]), len(labels), s["passed"], s["failed"]))
for i in items:
    if not i["ok"]:
        print("  failed: %s: %s" % (i.get("title", i["id"]), i.get("detail", "")))
`;

export const PROVEBENCH_ENGINE: LabEngine = {
  name: 'provebench',
  domain: 'cad',
  title: 'Lab bench: build it and measure every number twice',
  description:
    'The lab bench: write Python that fills `bench` (build123d on OpenCascade for solids) and write onto it the numbers you claim; the bench measures each one twice (on the exact B-rep, and again on the mesh by fitting, sharing no code) and shows the work live in 3D: with your computer on, in Provebench on your desktop (its icon opens it again), the bundle files landing in ~/workspace/lab/<bench>/ where FreeCAD can open the STEP; otherwise in a lab window beside the computers. A claim is green only when both measurements agree with it. Script globals: bench, live (live.say("what you do now"), live.preview("step done")), INPUTS (folder with the files you named). Solids: from build123d import *; bench.add("name", solid, group="…", material="aluminium"); bench.annotate("Bore", "diameter", [face], claim=18.0) with a face from bench.face("name", type="cylinder", near=[x,y,z], radius=9) (bench.faces("name") lists them); kinds: "diameter", "radius", "distance", "angle", "length" (with axis="x"), "volume", "mass", "count". Other numbers: bench.twice("id", "title", value_a, value_b, method_a="…", method_b="…", claim=0.925) with two methods that share no code. Ready kinds: from provebench.drawing import Drawing (production drawing from the 3D model, every dimension measured), from provebench.buildplan import BuildPlan (the build plan of an assembly as one PDF: cover, parts list, assembly steps in the order of bench.explode with item balloons, and a production drawing of every kind of part: BuildPlan(bench, title="…", number="RK-100").build(), after giving each part an explode direction and order; a part built step by step with from provebench.history import History (h.extrude(Plane.XY * Circle(r), 6, label="Blank"), h.extrude(sketch, -6, cut=True, label="Bore"), h.revolve(profile_face), h.add/cut/keep(solid); bench.add("id", h, ...)) gets sheets showing how it is made, each step checked; sub-assemblies nest with bench.group("engine", name="Engine", parent="aft", explode=(0, 0, -1), distance=200), and the plan then builds the deepest first and lists the product structure), from provebench import standard as S (ISO screws, nuts, washers, O-rings, flanges, bent tubes, valves, regulators, standoffs, eyebolts as named Histories; S.fasten(bench, "prefix", points, size="M5", length=16, grip=8, axes=[...]) bolts a whole pattern, every screw needing a real hole), from provebench.pcb import Board, qfn, passive, connector, crystal (multilayer board, placed, routed, checked twice, KiCad file), from provebench.flex import Flex, Stackup (flex circuit with bend zones, IPC-2223 radii, flat pattern, IDF and KiCad), and molecules, simulations, circuits (ngspice), optics, data, quantum circuits, orbits, assemblies and missions (provebench.molecule, sim, circuit, optics, data, quantum, orbit, assembly, mission). libraries: ids from get_library, importable in the script. files: STEP, BREP or other text files on your computer (e.g. a part you drew in FreeCAD), copied into INPUTS: from build123d import import_step; part = import_step(INPUTS + "/part.step"). Reports parts, labels, checks passed and failed, and names every failed check. Not covered: whether the part is a good design or the board works on a bench; the bench checks that every number written is what the model has.',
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
    failed = [i.get("title", i["id"]) for i in scene["checks"]["items"] if not i["ok"]]
    verdict(not mismatches, s["passed"] + s["failed"], 0.0, mismatches + [{"failed_check": f} for f in failed[:5]],
            "Bundle measured again from its files: %d checks passed, %d failed%s" % (
                s["passed"], s["failed"], ("; failed: " + "; ".join(failed[:5])) if failed else ""))
`,
};
