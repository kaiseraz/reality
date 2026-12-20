# provebench

**A lab for AI agents. An agent builds a design, a molecule, a circuit, a simulation or an orbit, every number it reports is computed twice by independent methods, and you watch the work live and explore the result in 3D.**

An agent models parts with [build123d](https://github.com/gumyr/build123d) (OpenCascade), puts them together as an assembly, and writes the numbers that matter onto the model: a bore diameter, a hole spacing, a mass. provebench measures each of them on the exact B-rep geometry, then the independent check measures it again on the exported mesh, by fitting, without the kernel. A label is green only when both agree and the agent's claim matches. A wrong claim shows red, with both values.

The result is a **scene bundle**: a folder any tool can read, with the model for the screen (glTF), the model for CAD (STEP), and `scene.json` with parts, faces, the exploded view, labels and checks. The viewer opens it in the browser: orbit, pull the assembly apart in stages, cut it open, hide groups, hover a label to see the face it measures.

Licensed under Apache 2.0.

## What is in it

- **Core** (`core/`, Python): the bench, measurement on the B-rep, the independent mesh check, the bundle writer, a CLI.
- **MCP server** (`provebench mcp`): the bench as tools for any agent: `new_bench`, `run_build123d`, `list_faces`, `find_face`, `annotate`, `set_explode`, `save`, and for live work `go_live`, `say`, `preview`, `publish`, `finish`.
- **Kinds of result besides solids**: molecules and crystals, simulations over time, circuits and signals (with ngspice), optics and photonics, data and statistics, quantum circuits, orbits, large assemblies and missions. Each has its own view and tour in the viewer and a second, independent method for every number.
- **Viewer** (`viewer/`, TypeScript, three.js): `<provebench-viewer src="bundle/">` or `new ProvebenchViewer(el, { src })`. Explode slider with stages, section plane with a filled cut, labels as callouts in two columns with leader lines, face highlight on hover, parts by group with visibility, the checks with claim, kernel and mesh values, STEP and GLB downloads, turntable.
- **Format** (`spec/scene.schema.json`): `provebench.scene/1`.
- **Examples**: a rear bracket with its technical drawing, a bearing block assembly (10 parts, staged explosion, interference check), a spacer with wrong claims, a folded flex circuit, an 8-layer compute module, and one per kind of result: `molecules`, `simulations`, `circuits`, `optics`, `data`, `quantum`, `orbits`, `rocket` (LR-1, 475 parts), `mission` and `live_mission`.

## Technical drawings (milestone 2)

`provebench.drawing` turns a part into a production drawing: an A3 sheet with a border and zones, orthographic views with hidden lines, a full section with hatching and its cutting-plane line, isometric views, centre lines, dimensions, hole callouts (counterbore, countersink, depth), datums, feature control frames and a title block. It writes `drawing.svg` and `drawing.pdf` (vector, no extra libraries).

```python
from provebench.drawing import Drawing

d = Drawing(bench, "bracket", title="Rear bracket", number="RB-100", material="Aluminium 6061-T6")
front, top, right = d.view("front"), d.view("top"), d.view("right")
d.section("section", "A", through=(0, 0, 40), normal=(0, -1, 0), on=top)
d.iso("iso", "Front iso")

d.step("Front profile")                     # steps are how the viewer builds the sheet up
d.length(front, "Overall width", axis="x", claim=60)
d.distance(front, "Plate thickness", [bottom, top_face], claim=8, side="right")
d.step("Holes")
d.diameter(top, "Mounting holes", hole, claim=6.6, count=2, thru=True, cbore=(11, 4),
           fcf=("pos", "Ø0.2{mmc}", "A", "B", "C"))
d.datum(right, "A", bottom)
d.mass()                                    # in the title block, measured
d.build()
```

- **Every number on the sheet is checked.** Each dimension is a label on the bench (`on_model=False`): the kernel measures it on the B-rep, the independent check measures it on the mesh, and both must match the number written on the drawing. A wrong number is a failed check, not a pretty drawing.
- **Layout.** Third-angle projection, scale chosen from the standard series to fill the sheet; dimensions stack outward from each view; callouts keep clear of them.
- **In the viewer.** "Drawing" opens the sheet beside the part. Play builds it up step by step and zooms to what each step adds. Each balloon is coloured by its check; hover one for claim, kernel and mesh values. Wheel to zoom, drag to pan, PDF and SVG to download.

The example `examples/rear_bracket.py` draws front, top, right, section A-A and two isometric views with 13 checked dimensions, datums A, B, C and four geometric tolerances.
`examples/pivot_bracket.py` is a busier part — a stepped, reamed bore on a tapered boss, a countersunk tab, a slot and two dowel holes — with 20 dimensions and tolerances such as Ø24 H7 or 2× Ø4.000 +0.012/0, every one measured twice on the model.

### Build plans

`provebench.buildplan` makes the whole set for an assembly, as one PDF (and an SVG per sheet):

```python
from provebench.buildplan import BuildPlan

BuildPlan(bench, title="LR-1 liquid sounding rocket", number="LR-1").build()
```

- **Cover:** the assembled model, its mass and the contents of the set.
- **Parts list:** one row per kind of part, with item number, quantity, material, mass and drawing number.
- **Assembly steps:** in the order of the exploded view (what moves out last goes on first). Each step pulls its parts out along arrows with item balloons, onto what is already assembled, drawn thin.
- **Part drawings:** a production drawing of every row, with its views, overall sizes and mass. Each of those numbers is measured twice.

- **How each part is made:** for a part built with a `History`, the next sheets show its steps the way a CAD program keeps them. Each step shows the solid after it, the material it adds (thick) or cuts away (dashed), the sketch it starts from (true size, with its overall size), and how much volume it adds or removes.

```python
from build123d import Circle, Plane, Rectangle
from provebench.history import History

h = History()
h.extrude(Plane.XY * Rectangle(80, 40), 6, label="Base plate")
h.extrude(Plane.XY.offset(6) * Circle(10), 14, label="Boss")
h.extrude(Plane.XY.offset(20) * Circle(4), -20, cut=True, label="Bore")
bench.add("bracket", h, name="Bracket", material="aluminium")   # the part is the last step
```

Steps are `extrude` and `revolve` (from a sketch, `cut=True` to remove material), and `add`, `cut` and `keep` (with a solid).

The checks say:
- every part is on exactly one row and in exactly one step;
- every row has its drawing;
- every making step does what it says (an extrusion adds material, a cut removes some), and the last step is the part.

#### Sub-assemblies

A real product is not one heap of parts: the engine is put together on its own, then goes into the aft section, which goes onto the rocket. Groups nest:

```python
bench.group("rocket", name="Rocket LR-1")
bench.group("aft", name="Aft section", parent="rocket", explode=(0, 0, -1), distance=450)
bench.group("engine", name="Engine", parent="aft", explode=(0, 0, -1), distance=260)
```

With a tree, the build plan assembles the deepest sub-assemblies first. Each step says which sub-assembly it builds, at what level, and what it goes into. A step that joins finished sub-assemblies pulls each one in along its group's arrow. "Product structure" sheets list the tree, indented, with the item numbers and quantities in each sub-assembly. The parts list still counts each kind of part once, and a stage's mass includes the sub-assemblies inside it. The tree is checked: every parent exists, and there are no loops.

#### Standard parts

`provebench.standard` makes the parts nobody draws from scratch, each as a named History with its ISO size:
- fasteners: `socket_screw` (ISO 4762), `hex_bolt` (ISO 4017), `hex_nut` (ISO 4032), `washer` (ISO 7089), `rivet`, `eyebolt`, `standoff`;
- seals and flanges: `o_ring`, `flange` (with an O-ring groove);
- lines and valves: `tube` (bent along a path), `tube_nut`, `clamp`, `ball_valve`, `check_valve`, `regulator`, `pressure_sensor`.

`fasten` puts in a whole bolt pattern at once: a washer, a screw and, with a grip, a washer and nut on the far side. Each one moves out along its own axis in the exploded view.

```python
from provebench import standard as S

bench.add("seal", S.o_ring(71, 3), at=S.at((0, 0, 173.5)), group="engine")
S.fasten(bench, "inj", [(x, y, 199) for x, y, _ in S.circle_points(90, 8)], size="M6", length=40, grip=34,
         kind="hex", group="engine")
```

The interference check holds every screw to a real hole: a screw through a solid wall overlaps it, and the check fails.

`examples/rocket.py` is a pressure-fed ethanol and liquid-oxygen sounding rocket, LR-1: 3.35 m tall, 200 mm in diameter, 475 parts of 68 kinds in 20 sub-assemblies, 4 levels deep. It has an engine with an injector of 28 orifices, a phenolic liner and two face seals, held by 8 bolts. It has tanks with sealed, bolted bulkheads, a helium system with regulator and check valves, the feed lines, four bolted fin assemblies, an avionics bay with boards on standoffs, the recovery system and a nose cone. Its build plan has 199 sheets, and no two of its parts overlap; building and checking all of it takes about 6 minutes.

## Circuit boards in layers (milestone 3)

`provebench.pcb` places, routes and checks a multilayer board, and shows it the way a board is explained: the stack fanned out, every layer with its copper.

```python
from provebench.pcb import Board, connector, crystal, passive, qfn

pcb = Board(bench, "cm", size=(36, 36), holes=[(-15, -15), (15, -15), (15, 15), (-15, 15)], hole_d=2.7)
pcb.place("U1", qfn(64, size=9.0), (-3, 2), value="Processor")
pcb.place("U2", qfn(32, size=5.0), (10.5, 4), value="LPDDR4")
pcb.place("J1", connector(40), (2, -13), side="bottom")
pcb.connect("DQ0", "U1.48", "U2.1")
pcb.connect("GND", "U1.EP", "U2.EP", "J1.5")      # nets on a plane drop to it through vias
pcb.build()                                       # routes, checks, writes everything
```

- **Stack.** 8 copper layers by default (signal, GND, signal, 3V3, 1V8, signal, GND, signal; 1.6 mm). Each layer is a part, so the viewer can fan the stack out; each has its artwork (`layer_L1.svg` …) with pads, tracks, vias and plane fills with antipads.
- **Routing.** A maze router (A*, four signal layers, through vias) on a grid whose pitch is track plus clearance. Plane nets drop to their planes; nets that fail go first in the next pass, everything ripped up; the best pass is kept.
- **Checked twice.** Clearance on every layer, shorts, open nets, drill spacing and plane islands, once with GEOS polygons (shapely) and once with closed-form geometry of capsules, rectangles and discs plus union-find. Board size, thickness and the mounting holes are labels, measured on the B-rep and on the mesh.
- **KiCad.** `board.kicad_pcb` (footprints, tracks, vias, filled plane zones) and `board.kicad_pro` (the rules). KiCad's own DRC on the example: 0 violations, 0 unconnected items, a third check that shares nothing with ours.
- **In the viewer.** "▶ Tour" plays the board: assembled, the stack fans out with every layer named, one net glows through the layers (the boards turn to glass), the parts drop back in, top and bottom with callouts, then what was checked and the files.

The example `examples/compute_module.py` is a 36 × 36 mm compute module: processor, LPDDR4, QSPI flash, PMIC, crystal, status LED, 30 passives, and underneath an I²C EEPROM, USB ESD protection and a 40-pin board-to-board connector; 39 components, 60 nets, about 210 tracks and 155 vias, 189 checks, and 0 violations in KiCad's own DRC.

## Flexible circuits (milestone 4)

`provebench.flex` builds a flex circuit the way it is made and installed: strips that branch, turn in their plane and fold out of it, with what is mounted on them.

```python
from provebench.flex import Flex, Stackup

fx = Flex(bench, "fpc", stackup=Stackup.two_layer(), use="install")
trunk = fx.strip("trunk", start=(0, 0), heading=0, width=8)
trunk.straight(14).bend(-90, r=2.0, name="B1").straight(8).bend(90, r=2.0, name="B2")
trunk.straight(34).bend(180, r=5.725, name="B3").straight(20).turn(90).straight(10)
fx.branch("sensor", parent="trunk", at=42, side="left", width=6).straight(8).bend(90, r=2.0).straight(9)

fx.connector("trunk", at=7, pins=22, pitch=0.4, name="J1")
fx.stiffener("trunk", at=(1, 13), material="steel", thickness=0.2, side="bottom", adhesive="conductive")
fx.contacts("sensor", at=(1, 7), count=12)
fx.build()
```

- **Geometry.** Between two bends a strip is rigid (a run); each run and each bend is a part. A bend is the strip's cross-section revolved about an axis across it, so its inside face is an exact cylinder. Arc length is measured in the flat pattern, where a bend takes its allowance at the neutral axis, (r + t/2)·angle.
- **Checks.** Each bend's inside radius is measured twice and must be at least the minimum for the stackup (rule of thumb from IPC-2223: 6×, 12×, 24× the thickness for one, two, more copper layers when bent to install; 100× when it flexes in use). Nothing rigid may sit in a bend zone. The flat pattern must be one piece that does not overlap itself, because it is cut from one sheet. When folded, no two parts may overlap.
- **Files for layout and mechanics.** `flat.svg` (the unfolded outline with bend zones, stiffeners and parts), `flex.emn` / `flex.emp` (IDF 3.0: outline, bend zones and stiffeners as other outlines, placements), `flex.kicad_pcb` (outline on Edge.Cuts, bend lines and zones on user layers). The KiCad file opens in KiCad 9 and passes its DRC with no violations.
- **In the viewer.** A fold slider and a play button unfold the circuit to its flat pattern and fold it again. Runs and what is on them move rigidly, and bends keep their neutral length. At fold 1 you see exactly the checked model. The explode slider takes the stack apart: connector, flex, adhesive, stiffener.

The example `examples/flex_circuit.py` has 8 bend zones with a 180° return, a 22-pin board-to-board connector on a steel stiffener, a sensor branch, exposed contacts on FR4 and a stainless tail stiffener: 29 parts, 83 checks.

## Every kind of result, each number twice

A solid is one kind of result. The others go on the same bench, into the same bundle (`scene.json` under their own key), and the viewer shows each in its own way. Every number goes through `bench.twice(...)`: two methods that share no code, a claim checked to the digits it was written with, and NaN never passes.

| Kind | Shown as | Method A | Method B |
|---|---|---|---|
| Molecules, crystals | ball and stick, unit cells, measured bonds | RDKit formula, weight, geometry | own parser, atomic weights, vector maths; cKDTree vs brute force |
| Simulations | heat field, particles, springs on a clock | finite differences, RK4, force by gradient | Fourier series, closed form, central differences; SciPy |
| Circuits | schematic, Bode and step plots | own nodal solver (op, ac, transient) | ngspice |
| Optics | layer stacks, ring resonator, spectra | Abelès transfer matrices, closed-form ring | Rouard recursion, sum over 4000 round trips |
| Data | points around their fitted plane, groups, histograms | normal equations, sums of squares by hand | QR, SciPy, Welford |
| Quantum circuits | Bloch spheres, the circuit, outcome probabilities | gate by gate on the state vector | one unitary from Kronecker products |
| Orbits | planet, orbits, satellites on one clock, transfers | Kepler's equation, vis-viva | DOP853 integration of the two-body problem |
| Assemblies | parts list, stages, centre of gravity | B-rep volumes and centres | mesh volumes and centroids |

Something nobody checked, a datasheet figure say, may still be reported. It is then shown grey with a `·`, as **reported, not checked**, never with a tick.

## Live work and missions

`bench.live(out_dir, who)` lets anyone watch the work as it happens. Open the viewer on the bundle, even before the job starts: it waits, then shows every `publish()` (saved and checked like any save) under a LIVE badge, with what the bot `say()`s beside it, marked as its own words. When the job ends the badge reads FINISHED, or STOPPED with the reason.

**Everything is live, whatever it is.** Once a bench is live, every change shows by itself; the code doing the work asks for nothing. A part is *set in place*: it comes down onto its spot (up, for what sits underneath), fades in and settles, several one after another in the order they were made. A circuit board shows its stack first, then each component as it is placed, then the copper net by net in every routing pass, each new track growing from pin to pin, the net being routed glowing, with the pass and the count beside the feed. A flex circuit lays strip after strip and bend after bend; molecules, circuits, spectra, orbits, data and quantum circuits each appear when ready, their 3D growing into place. Showing never takes more than about a third of the time (the compute module: 48 s without, 63 s live), and the full check waits for a pause instead of competing with the work.

Any script can be watched this way: `provebench build <script> -o <dir> --live [--who NAME] [--pace S]` (`--pace` slows it down to watch). `node tools/record_live.mjs <bundle> --run "<build command>" [--fit 100]` films a live build from the empty bench on: the page opens, filming starts, then the bot. Start and end keep their real pace; with `--fit` a long middle (eight routing passes, say) is sped up to fit. Frames and their times are kept, so `--encode-only` makes the video again.

A **mission** (`provebench.mission.Mission`) tells a piece of work as it happened: the goal, the plan, each step with the bot's notes, the checks it produced and a curve, then the result, where every claim names the check that backs it. `examples/live_mission.py` runs the sensor-pod mission step by step: run it and open `?bundle=live_mission`.

## How a number on a solid is checked

| Label kind | Kernel (exact geometry) | Independent check (mesh only) |
|---|---|---|
| diameter, radius | the cylinder's analytic radius | axis from the face normals, circle fitted to its points |
| distance | between analytic planes and axes | between planes (SVD) and axes fitted to the mesh |
| angle | between analytic normals and axes | between fitted ones |
| length | optimal bounding box | extent of the mesh |
| volume, mass | B-rep volume integral × density | volume of the closed mesh × density |
| count | solids in the parts | connected bodies in the mesh |

Status of a label: **verified** (both agree and the claim matches), **mismatch** (the claim is not what the model has), **unconfirmed** (the two measurements disagree), **error** (could not be measured). A claim's tolerance is half a unit of its last digit (`5.7` allows ±0.05, `5.70` ±0.005) unless the agent gives one.

Each part is also checked: a valid solid (kernel), a closed mesh whose volume agrees with the kernel's (mesh), and no two parts overlap (kernel booleans).

`provebench verify <bundle>` runs the independent check again on any bundle; it reads nothing but the bundle's files.

## Quick start

Everything Python runs in Docker; nothing to install but Docker and Node 20+.

```bash
docker build -f docker/Dockerfile -t provebench:dev .

# build the examples into out/
./pb.sh build examples/rear_bracket.py   -o out/rear_bracket
./pb.sh build examples/pivot_bracket.py  -o out/pivot_bracket
./pb.sh build examples/bearing_block.py  -o out/bearing_block
./pb.sh build examples/claim_mismatch.py -o out/claim_mismatch
./pb.sh build examples/flex_circuit.py   -o out/flex_circuit
./pb.sh build examples/compute_module.py -o out/compute_module
for x in molecules simulations circuits optics data quantum orbits rocket mission; do
  ./pb.sh build examples/$x.py -o out/$x
done
./pb.sh build examples/live_mission.py -o out/live_mission   # live: open it while it runs
./pb.sh build examples/compute_module.py -o out/live_board --live --who "PCB bot" --pace 0.15   # any example, live

# look at them
cd viewer && npm install && npm run dev   # http://localhost:5180
```

Record a tour as a video (1080p, 30 fps; needs the dev server and an installed Chrome or Edge):

```bash
node tools/record.mjs compute_module   # out/videos/compute_module.mp4
node tools/record.mjs flex_circuit --size 1280x720
node tools/record.mjs rear_bracket     # a part with a drawing: the sheet built up step by step
node tools/shot.mjs compute_module out/still.png --tour 4   # one still, e.g. to check a look
```

The viewer plays the tour on its own clock, one frame per step, so the video is smooth however long a frame takes; ffmpeg in provebench:dev encodes it.

Run the tests: `./pb.sh` is the CLI; for pytest, `docker run --rm --entrypoint sh provebench:dev -c "cd /opt/provebench && python -m pytest core/tests"`.

## Use it from an agent (MCP)

Any MCP client can start the server in the container. For Claude Code, in `.mcp.json`:

```json
{
  "mcpServers": {
    "provebench": {
      "command": "docker",
      "args": ["run", "--rm", "-i", "--network", "none", "-v", "${PWD}/out:/work/out", "provebench:dev", "mcp"]
    }
  }
}
```

The server runs without network. The agent's build123d code runs inside the container, which is the sandbox; the bundles land in `out/`.

A session looks like this:

```text
new_bench("Rear bracket")
run_build123d("""
b = Box(60, 40, 8) + Pos(0, 0, 40) * Rot(0, 90, 0) * Cylinder(15, 30) - ...
bench.add("bracket", b, group="bracket", material="aluminium")
""")
find_face("bracket", near=[0, 0, 49], type="cylinder", radius=9)   -> "bracket#12"
annotate("Bore", "diameter", ["bracket#12"], claim=18.0)
save()   -> folder, summary, failed checks, every label's status
```

The server's instructions carry a recipe for each kind of result; a test runs those recipes as written and requires every claim in them to pass. Live, the same session reads:

```text
go_live("Thermal bot")                -> the bundle to open in the viewer
say("Sizing the fins")
run_build123d("...; bench.twice('eta', 'Fin efficiency', a, b, method_a=..., method_b=..., claim=0.925)")
preview("Fin 3 added")              -> shown at once; kernel and mesh checks pending, run behind
publish("Fins done")                  -> checks so far, and any that failed
finish("Heat sink checked")
```

Whoever watches sees the work as it happens: each preview shows at once, new parts are set in place and glow, changed parts glow, and checks not run yet stay grey ("Checking N…") until the full check, running in a background thread, catches up and colours them. Simulations stream the same way (`heat_plate(..., live=live)`, `lennard_jones(..., live=live)`): the frames so far, marked running. `examples/live_build.py` builds the LR-1 rocket part by part this way.

## Layout

```
core/provebench/   bench.py (agent API), kernel.py (B-rep), verify.py (independent check),
                   export.py (bundle), server.py (MCP), cli.py, materials.py, live.py,
                   drawing.py, pcb.py, flex.py, molecule.py, sim.py, circuit.py, optics.py,
                   data.py, quantum.py, orbit.py, assembly.py, mission.py
core/tests/        pytest
viewer/src/        viewer.ts, index.ts (web component), studio.ts (tours), style.css, main.ts (dev page)
viewer/src/kinds/  one view per kind of result, plot.ts (SVG plots), kit.ts
spec/              scene.schema.json
examples/          build123d scripts that fill `bench`
docker/            the image: Python 3.12, build123d 0.14, trimesh, MCP, RDKit, SciPy, ngspice
docs/adr/          decisions
```

## Roadmap

1. ✅ Foundation: mechanical parts and assemblies, visible and checked.
2. ✅ Technical drawings from the 3D model: views, section, dimensions, title block (SVG/PDF), each dimension checked on the model.
3. ✅ Circuit boards in layers: placed, routed and checked twice, the stack fanned out in 3D, KiCad board and rules.
4. ✅ Flexible circuits: bend zones, stiffeners, bend radius checks, fold and unfold in the viewer, IDF and KiCad export.
5. ✅ Presentation: tours with camera paths, callouts and checks; video export of the tours.
6. ✅ Every kind of result: molecules, simulations, circuits, optics, data, quantum, orbits, large assemblies, each number twice.
7. ✅ Live work and missions: watch a bot work, plan to result, claims tied to checks.
8. Integration into Reality as a lab engine and a chat view.
