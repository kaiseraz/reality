"""
The bench as MCP tools, for any agent. One bench per server process (one per agent session).

The agent models with build123d code (run_build123d), finds faces to point at (list_faces),
puts numbers on the model (annotate), says how it comes apart (set_explode), and saves: the
bundle is written and checked independently, and the result says what passed and what not.
Besides solids it can put molecules, simulations, circuits, optics, data, quantum circuits,
orbits, assemblies and missions on the bench, and work live (go_live, say, publish, finish).
"""

from __future__ import annotations

import os
import re
import traceback

from mcp.server.mcpserver import MCPServer

from . import materials as M
from .bench import Bench

INSTRUCTIONS = """\
provebench is a 3D lab. Build physical designs as solids with build123d, then save: every
number you put on the model is measured on the exact geometry and again, independently, on
the exported mesh. Units are millimetres, Z is up.

Work like this:
1. new_bench with a title.
2. run_build123d: model with build123d (already imported: from build123d import *) and put
   each solid on the bench with bench.add("id", solid, group=..., material=...). Place parts
   where they belong in the assembly. Parts must not overlap; leave clearance in holes.
3. list_faces for a part, to find the faces you want to measure (cylinders carry a radius).
4. annotate the numbers that matter (diameters, distances, lengths, mass) with the value you
   intend as claim. A label whose claim does not match the model shows as a mismatch.
5. set_explode for how parts come apart (direction, distance, stage order).
6. save. Read the failed checks and fix the model, then save again.

Flexible circuits, in run_build123d:
    from provebench.flex import Flex, Stackup
    fx = Flex(bench, "fpc", stackup=Stackup.two_layer(), use="install")
    trunk = fx.strip("trunk", start=(0, 0), heading=0, width=8)
    trunk.straight(14).bend(-90, r=2.0).straight(8).turn(90).straight(10)
    fx.branch("arm", parent="trunk", at=5, side="left", width=6).straight(12)
    fx.connector("trunk", at=7, pins=22); fx.stiffener("trunk", at=(1, 13), material="steel")
    fx.build()
Every bend's inside radius is checked against the minimum for the stackup, the flat pattern
must be one piece without overlap, nothing rigid may sit in a bend, and save writes the flat
pattern as flat.svg, flex.emn (IDF 3.0) and flex.kicad_pcb with the bundle.

Technical drawings of a part, in run_build123d:
    from provebench.drawing import Drawing
    d = Drawing(bench, "bracket", title="Rear bracket", number="RB-100", material="Aluminium 6061-T6")
    front, top = d.view("front"), d.view("top")
    d.section("section", "A", through=(0, 0, 40), normal=(0, -1, 0), on=top)
    d.step("Profile"); d.length(front, "Overall width", axis="x", claim=60)
    d.diameter(top, "Holes", bench.face("bracket", "cylinder", near=(22, 10, 4)), claim=6.6, count=2, thru=True)
    d.mass(); d.build()
Every number on the sheet is a label measured twice; save writes drawing.svg and drawing.pdf.

Circuit boards, in run_build123d:
    from provebench.pcb import Board, qfn, passive, connector
    pcb = Board(bench, "cm", size=(36, 36), holes=[(-15, -15), (15, 15)])
    pcb.place("U1", qfn(64, size=9.0), (-3, 2)); pcb.place("C1", passive("0402"), (-9.5, 4.5), rot=90)
    pcb.connect("SIG", "U1.5", "C1.1"); pcb.connect("GND", "U1.EP", "C1.2")
    pcb.build()
The board is routed on its signal layers (plane nets drop to their planes), and clearance,
shorts, open nets, drill spacing and plane islands are checked twice; save writes the layer
artwork, board.kicad_pcb and board.kicad_pro with the bundle.

Every number you compute yourself is reported through two independent methods:
    bench.twice("id", "What it is", value_a, value_b, method_a="…", method_b="…", unit="…", claim=12.3)
It passes only if both agree and your claim matches to the digits you wrote. Never compute both
values the same way: a formula and a simulation, a solver and a library, the kernel and the mesh.

More kinds of result, each checked two ways and shown in the viewer (all in run_build123d):
  Molecules, crystals   from provebench.molecule import Molecule, Crystal
      mol = Molecule(bench, "caffeine", "Caffeine", smiles="CN1C=NC2=C1C(=O)N(C(=O)N2C)C")
      mol.formula(claim="C8H10N4O2"); mol.mass(claim=194.19); mol.bond("C5", "O1", claim=1.227); mol.build()
      Crystal.rocksalt(bench, "nacl", "Rock salt", "Na", "Cl", a=5.64, formula="NaCl").build()
  Simulations           from provebench.sim import heat_plate, lennard_jones, oscillator
  Circuits (ngspice)    from provebench.circuit import Circuit
      c = Circuit(bench, "rc", "RC low-pass"); c.V("vin", "in", "0", ac=1, pulse=(0, 1, 1e-4))
      c.R("r1", "in", "out", 1e3); c.C("c1", "out", "0", 100e-9); c.ac("out", 10, 1e6); c.tran("out", 5e-3)
      c.cutoff("out", claim=1592); c.build()
  Optics                from provebench.optics import ThinFilm, Ring
  Data and statistics   from provebench.data import Data       (regression, compare, histogram)
  Quantum circuits      from provebench.quantum import QuantumCircuit
      QuantumCircuit(bench, "bell", "Bell pair", 2).h(0).cx(0, 1).probability("00", claim=0.5).build()
  Orbits                from provebench.orbit import Orbits
      o = Orbits(bench, "leo", "Station"); o.satellite("ISS", a_km=6798, e=0.0005, i_deg=51.6)
      o.period("ISS", claim=92.97); o.hohmann(6678, 42164, claim_dv=3.89); o.build(hours=6)
  Large assemblies      from provebench.assembly import Assembly   (after the parts are added)
      a = Assembly(bench, "rocket", "Rocket"); a.stage("Booster", ["stage1"]); a.mass(unit="kg"); a.build()
  Missions              from provebench.mission import Mission
      m = Mission(bench, "Cool the pod", goal="…", who="Thermal bot", live=live)
      m.plan(["Geometry", "Fins", "Report"]); m.start(0); m.note(0, "…"); m.finish(0, "…", checks=["id"])
      m.claim("Junction 63.4 °C", check="tj"); m.claim("Fan 22 dB(A)")   # no check: reported, not checked
      m.result("…"); m.build()
A claim without a check is shown as reported, not checked. Say so rather than invent a check.

Working live: go_live first, then say what you are doing and preview after each part or step:
whoever watches sees it at once (new parts fly in), its checks marked pending until the full
check, running behind, catches up. publish checks in full before showing; finish when done.
Simulations stream while they run: heat_plate(..., live=live), lennard_jones(..., live=live).
"""

server = MCPServer("provebench", instructions=INSTRUCTIONS)
_state: dict = {"bench": Bench(), "ns": None, "live": None}
OUT_ROOT = os.environ.get("PROVEBENCH_OUT", "/work/out")


def _bench() -> Bench:
    return _state["bench"]


def _namespace() -> dict:
    if _state["ns"] is None:
        ns: dict = {}
        exec("from build123d import *", ns)  # noqa: S102 — the agent's modelling namespace
        _state["ns"] = ns
    _state["ns"]["bench"] = _bench()
    _state["ns"]["live"] = _state["live"]
    return _state["ns"]


def _slug(name: str | None) -> str:
    return re.sub(r"[^a-z0-9]+", "-", (name or _bench().title).lower()).strip("-") or "result"


@server.tool()
def new_bench(title: str, description: str = "") -> str:
    """Start an empty bench (forgets the previous one) with a title for the result."""
    _state["bench"] = Bench(title, description)
    _state["ns"] = None
    _state["live"] = None
    return f'New bench "{title}". Model with run_build123d and add parts with bench.add(...).'


@server.tool()
def run_build123d(code: str) -> dict:
    """
    Run build123d Python code. `bench` is the current bench; variables persist between calls.
    Add solids with bench.add(id, solid, name=None, group="main", material="generic", at=None).
    Materials: see the list in the result. `live` is the live session after go_live (or None).
    Returns the parts on the bench, or the error.
    """
    try:
        exec(code, _namespace())  # noqa: S102 — runs inside the provebench sandbox
    except Exception:  # noqa: BLE001
        return {"ok": False, "error": traceback.format_exc(limit=3), "bench": _bench().summary()}
    return {"ok": True, "bench": _bench().summary(), "materials": sorted(M.MATERIALS)}


@server.tool()
def list_faces(part: str, type: str | None = None) -> list[dict]:
    """
    The faces of a part, to refer to as "part#i": type (plane, cylinder, ...), centre, area,
    radius for cylinders, normal for planes, axis for cylinders. Filter with type.
    """
    return _bench().faces(part, type)


@server.tool()
def find_face(part: str, near: list[float], type: str | None = None, radius: float | None = None) -> str:
    """The face of a part that passes nearest to a point [x, y, z] (optionally of a type and radius)."""
    return _bench().face(part, type, tuple(near), radius)


@server.tool()
def annotate(
    label: str,
    kind: str,
    refs: list[str],
    claim: float | None = None,
    tolerance: float | None = None,
    axis: str | None = None,
    note: str = "",
) -> dict:
    """
    Put a measured label on the model. kind and refs:
      diameter, radius   one cylinder or sphere face ["part#i"]
      distance           two faces: parallel planes, two axes, or an axis and a plane
      angle              two planes or axes (degrees)
      length             extent of parts or groups ("@group") along axis x, y or z
      volume, mass, count  of parts or groups
      note               text only
    claim is the value you intend; it is compared with the measurement (default tolerance:
    half a unit of the last digit you wrote).
    """
    a = _bench().annotate(label, kind, refs, claim=claim, tolerance=tolerance, axis=axis, note=note)
    out = {"id": a.id, "label": a.label, "measured": a.kernel, "claim": a.claim}
    if a.error:
        out["error"] = a.error
    elif a.claim is not None and a.kernel is not None and abs(a.claim - a.kernel) > (a.tolerance or 0):
        out["warning"] = f"The model measures {a.kernel:.4g}, not {a.claim:.4g}."
    return out


@server.tool()
def set_explode(part: str, direction: list[float], distance: float, order: int = 0) -> str:
    """How a part moves out in the exploded view: direction [x,y,z], distance in mm, stage order (0 first)."""
    _bench().explode(part, tuple(direction), distance, order)
    return f"{part} explodes {distance} mm along {direction}, stage {order}."


@server.tool()
def save(name: str | None = None) -> dict:
    """
    Write the scene bundle (model.glb, model.step, scene.json, checks.json) and run the
    independent check. Returns the folder, the summary and every failed check.
    """
    b = _bench()
    if not (b.parts or b.extras or b.notes):
        return {"ok": False, "error": "The bench is empty: add parts, or a result of another kind."}
    out = os.path.join(OUT_ROOT, _slug(name))
    scene = b.save(out)
    s = scene["checks"]["summary"]
    return {
        "ok": s["failed"] == 0,
        "folder": out,
        "summary": s,
        "failed": [i for i in scene["checks"]["items"] if not i["ok"]],
        "labels": [
            {"label": a["label"], "status": a["status"], "value": a["kernel"], "unit": a["unit"], "reason": a["reason"]}
            for a in scene["annotations"]
        ],
    }


@server.tool()
def go_live(who: str = "Bot", name: str | None = None) -> dict:
    """
    Work in front of whoever watches: the viewer opened on this bundle shows every publish as it
    happens, with what you say beside it. In run_build123d the session is `live`.
    """
    from .live import Live

    out = os.path.join(OUT_ROOT, _slug(name))
    _state["live"] = Live(_bench(), out, who)
    return {"ok": True, "folder": out, "bundle": os.path.basename(out)}


def _live():
    if _state["live"] is None:
        raise ValueError("Not live: call go_live first.")
    return _state["live"]


@server.tool()
def say(text: str, kind: str = "step") -> dict:
    """A line in the live feed: what you are doing now (kind: step, check, warn). Your own words, shown as such."""
    _live().say(text, kind)
    return {"ok": True}


@server.tool()
def preview(text: str | None = None) -> dict:
    """
    Show the bench as it stands, at once: the watcher sees new parts arrive. The kernel and mesh
    checks are pending and run behind you; your own bench.twice checks count already.
    """
    scene = _live().preview(text)
    s = scene["checks"]["summary"]
    return {"ok": s["failed"] == 0, "summary": s, "failed": [i for i in scene["checks"]["items"] if not i["ok"]]}


@server.tool()
def publish(text: str | None = None) -> dict:
    """Save the bundle as it stands, checked, so the watcher sees it. Returns the check summary and the failures."""
    scene = _live().publish(text)
    return {"ok": scene["checks"]["summary"]["failed"] == 0, "summary": scene["checks"]["summary"],
            "failed": [i for i in scene["checks"]["items"] if not i["ok"]]}


@server.tool()
def finish(text: str = "Done", failed: bool = False) -> dict:
    """End the live session: the last publish (or, with failed=True, stop with the reason in text)."""
    lv = _live()
    if failed:
        lv.fail(text)
        return {"ok": False, "state": "failed"}
    scene = lv.done(text)
    s = (scene.get("checks") or {}).get("summary", {})
    return {"ok": s.get("failed", 0) == 0, "state": "done", "summary": s}


def serve() -> None:
    server.run("stdio")
