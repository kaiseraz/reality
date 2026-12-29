"""
Whether a number comes out of a part or was typed in beside it. The bench script is run again on the
same part made a little different; a number computed from the part moves with it, by both of its
methods. One that stays the same to the last digit never looked at the part.

    python -m provebench.probe job.json   (see `main`; the bench runs it after the script)
"""

from __future__ import annotations

import json
import math
import os
import runpy
import shutil
import sys

from .bench import Bench
from .fit import read_part

# How much the part is changed: enough to see, too little to break a thin wall or a selector.
CHANGE = 0.01
# Two runs on the same part differ by less than this, a part changed by CHANGE moves a number more.
STILL = 1e-6


def _skin(shape):
    """Every face moved outwards a little: walls, bores and their ratios all change."""
    from build123d import Compound, Kind, offset

    done = []
    for s in shape.solids():
        d = CHANGE * 2 * s.volume / s.area
        grown = offset(s, amount=d, kind=Kind.INTERSECTION).solids()
        if len(grown) != 1 or not grown[0].is_valid or not s.volume < grown[0].volume < s.volume * (1 + 5 * CHANGE):
            raise ValueError("no clean skin")
        done.append(grown[0])
    return done[0] if len(done) == 1 else Compound(children=done)


def _bored(shape):
    """Every round hole and hollow a little wider: walls get thinner, whatever the outside does."""
    from build123d import Plane, Solid, Vector
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    from OCP.GeomAbs import GeomAbs_Cylinder
    from OCP.TopAbs import TopAbs_REVERSED

    holes: dict[tuple, list[float]] = {}
    for f in shape.faces():
        g = BRepAdaptor_Surface(f.wrapped)
        if g.GetType() != GeomAbs_Cylinder:
            continue
        c = g.Cylinder()
        # The outward normal looks at the axis: a hole, not a pin.
        if (f.wrapped.Orientation() == TopAbs_REVERSED) != c.Position().Direct():
            continue
        o, d = Vector(c.Axis().Location()), Vector(c.Axis().Direction())
        if (d.X, d.Y, d.Z) < (0, 0, 0):
            d = d * -1
        vs = [Vector(*v).dot(d) for v in (tuple(x) for x in f.vertices())]
        if not vs:
            continue
        foot = o - d * o.dot(d)
        key = tuple(round(x, 4) + 0.0 for x in (*foot, *d, c.Radius()))
        lo, hi, turn = holes.get(key, [math.inf, -math.inf, 0.0])
        holes[key] = [min(lo, *vs), max(hi, *vs), turn + abs(g.LastUParameter() - g.FirstUParameter())]
    cuts = []
    for (x, y, z, dx, dy, dz, radius), (lo, hi, turn) in holes.items():
        if turn < 2 * math.pi * 0.99 or hi - lo < 1e-6:
            continue  # a rounded inner corner
        d = Vector(dx, dy, dz)
        cuts.append(Solid.make_cylinder(radius * (1 + CHANGE), hi - lo, Plane(Vector(x, y, z) + d * lo, z_dir=d)))
    if not cuts:
        raise ValueError("no hole")
    out = shape.cut(*cuts)
    if not 0.5 * shape.volume < out.volume < shape.volume:
        raise ValueError("no clean bores")
    return out


def _larger(shape):
    return shape.scale(1 + CHANGE)


def _longer(shape):
    from build123d import scale

    return scale(shape, by=(1, 1, 1 + CHANGE))


WAYS = (("skin", _skin), ("bored", _bored), ("larger", _larger), ("longer", _longer))


class _Silent:
    """`live` for a run nobody watches."""

    def __getattr__(self, _name):
        return lambda *a, **k: {}


class _Bench(Bench):
    """A bench that finds the bore the script names by its radius, though it is a hair wider now."""

    def face(self, part, type=None, near=(0, 0, 0), radius=None):
        if radius is not None:
            there = [r["radius"] for r in self.faces(part, type) if "radius" in r]
            close = min(there, key=lambda r: abs(r - radius), default=None)
            if close is not None and abs(close - radius) <= max(0.1, 0.05 * radius):
                radius = close
        return super().face(part, type, near, radius)


# The sketch of the whole lies among the inputs under this name.
SKETCH = "sketch.json"


def _numbers(v, by: float):
    """The same shape with every length in it a little longer."""
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)):
        return v * by
    if isinstance(v, list):
        return [_numbers(x, by) for x in v]
    if isinstance(v, dict):
        return {k: x if k in ("axis", "turn", "ring", "row") else _numbers(x, by) for k, x in v.items()}
    return v


def _weighed(sketch: dict) -> None:
    n = max(1, len(sketch["slots"]))
    for k, s in enumerate(sketch["slots"], 1):
        for m in ("mass_g", "max_mass_g"):
            if isinstance(s.get(m), (int, float)):
                s[m] *= 1 + 2 * CHANGE * k / n


def _shaped(sketch: dict) -> None:
    for s in sketch["slots"]:
        if s.get("shape"):
            s["shape"] = _numbers(s["shape"], 1 + CHANGE)


def _placed(sketch: dict) -> None:
    for s in sketch["slots"]:
        if s.get("at"):
            s["at"] = _numbers(s["at"], 1 + CHANGE)


def probe_sketch(script: str, inputs: str, was: dict, sheet: dict | None = None) -> dict:
    """Which of the numbers `was` move with the sketch: its masses, its shapes, where things are."""
    path = os.path.join(inputs, SKETCH)
    with open(path, encoding="utf-8") as f:
        kept = f.read()
    moved: set[str] = set()
    tried, why = 0, ""
    try:
        for change in (_weighed, _shaped, _placed):
            if len(moved) == len(was):
                break
            other = json.loads(kept)
            change(other)
            with open(path, "w", encoding="utf-8") as f:
                json.dump(other, f)
            try:
                now = _values(script, inputs, sheet or {})
            except BaseException as e:  # noqa: BLE001 — SystemExit of a script too
                why = why or f"{type(e).__name__}: {e}"[:200]
                continue
            tried += 1
            moved |= {k for k in was if _moved(was[k], now.get(k))}
    finally:
        with open(path, "w", encoding="utf-8") as f:
            f.write(kept)
    return {"moved": sorted(moved), "still": sorted(set(was) - moved), "tried": tried, "why": why}


def sketch_in(inputs: str) -> dict | None:
    """The sketch in numbers (provebench.sketch.facts), when one lies among the inputs."""
    path = os.path.join(inputs, SKETCH)
    if not os.path.exists(path):
        return None
    from .sketch import facts

    with open(path, encoding="utf-8") as f:
        return facts(json.load(f))


def _values(script: str, inputs: str, sheet: dict) -> dict:
    bench = _Bench("probe")

    def from_sheet(key, label, kind, refs, **kw):
        return bench.annotate(label, kind, refs, **{k: v for k, v in kw.items() if k != "claim"})

    runpy.run_path(script, init_globals={"bench": bench, "live": _Silent(), "INPUTS": inputs, "SHEET": sheet,
                                         "from_sheet": from_sheet, "SKETCH": sketch_in(inputs)}, run_name="__provebench__")
    return {n["id"]: n["values"] for n in bench.notes if "values" in n}


def _moved(was: dict, now: dict | None) -> bool:
    def one(k):
        a, b = float(was[k]), float(now[k])
        return math.isfinite(b) and abs(a - b) > STILL * max(abs(a), abs(b), 1e-9)

    return now is not None and one("a") and one("b")


def probe(script: str, inputs: str, name: str, was: dict, sheet: dict | None = None) -> dict:
    """
    Which of the numbers `was` ({id: {a, b}}) move with the file `name` in `inputs`. The file is
    changed in place, since a script may name its path outright, and put back.
    """
    from build123d import export_step

    path = os.path.join(inputs, name)
    kept = open(path, "rb").read()
    part = read_part(path)
    moved: set[str] = set()
    tried, why = 0, ""
    try:
        for way, change in WAYS:
            if len(moved) == len(was):
                break
            try:
                export_step(change(part), path)
                if not all(s.is_valid for s in read_part(path).solids()):
                    continue
            except Exception:  # noqa: BLE001 — this shape cannot be changed this way; the next one
                continue
            try:
                now = _values(script, inputs, sheet or {})
            except BaseException as e:  # noqa: BLE001 — SystemExit of a script too
                why = why or f"{type(e).__name__}: {e}"[:200]
                continue
            tried += 1
            moved |= {k for k in was if _moved(was[k], now.get(k))}
    finally:
        with open(path, "wb") as f:
            f.write(kept)
    return {"moved": sorted(moved), "still": sorted(set(was) - moved), "tried": tried, "why": why}


def put_back(safe: str, keep: str) -> None:
    """What stood in `keep` before, and nothing else."""
    for e in os.scandir(keep):
        shutil.rmtree(e.path) if e.is_dir() and not e.is_symlink() else os.unlink(e.path)
    # Entry by entry: the folder itself may belong to somebody else, who sets its times.
    for e in os.scandir(safe):
        to = os.path.join(keep, e.name)
        shutil.copytree(e.path, to) if e.is_dir() else shutil.copy2(e.path, to)
    shutil.rmtree(safe)


def main(job_path: str) -> None:
    """
    job: {script, inputs, files, was, sheet, path, keep}. The result is written to job["out"].
    What the script writes a second time into `keep` is thrown away: the first run's files stand.
    """
    with open(job_path, encoding="utf-8") as f:
        job = json.load(f)
    sys.path[:] = job["path"]
    keep, safe = job["keep"], job["out"] + ".keep"
    shutil.copytree(keep, safe)
    out = {}
    try:
        for name in job["files"]:
            out[name] = (probe_sketch(job["script"], job["inputs"], job["was"], job["sheet"]) if name == SKETCH
                         else probe(job["script"], job["inputs"], name, job["was"], job["sheet"]))
    finally:
        put_back(safe, keep)
    with open(job["out"], "w", encoding="utf-8") as f:
        json.dump(out, f)


if __name__ == "__main__":
    main(sys.argv[1])
