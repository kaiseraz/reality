"""
Trying a finished part in its slot of a sketch, before it replaces the slot.

    from provebench.fit import fit, read_part
    checks = fit(sketch, "injector", read_part("injector.step"))

The part is drawn like the slot's shape: about the slot's own Z axis, from z = 0 upwards, in mm.
Four questions, each answered on the exact solids and, where a point or a hole is meant, again on
their mesh: is it one sound part; does it stay inside its space; does it weigh no more than it may;
and is every interface there, with a hole for every screw and material where two parts meet. Slots
share no space, so a part inside its own cannot run into a neighbour; the sketch drawn with the
real parts in it is checked for that once more.
"""

from __future__ import annotations

import math

import numpy as np
import trimesh

from . import kernel
from .sketch import (MESH_SLACK, REACH, SketchError, _copies, _frame, _interface, _location, _mesh_distance, _solid,
                     _solid_distance, _vec, density_of, mass_of)
from .verify import _closed

OFF_CENTRE = 0.25  # mm a hole may sit beside its place: a screw still goes through its clearance
STRAIGHT = 0.9995  # cosine between a hole and its screw, within 1.8°
MAX_SOLIDS = 400


def read_part(path: str):
    """The solids of a STEP file as one shape."""
    from build123d import Compound, import_step

    try:
        shape = import_step(path)
    except Exception as e:  # noqa: BLE001 — whatever the reader says, it is not a part
        raise SketchError(f"The file cannot be read as STEP ({type(e).__name__}).") from e
    solids = list(shape.solids()) if shape is not None else []
    if not solids:
        raise SketchError("There is no solid in the file.")
    if len(solids) > MAX_SOLIDS:
        raise SketchError(f"The file has {len(solids)} solids; a part of a slot has at most {MAX_SOLIDS}.")
    return solids[0] if len(solids) == 1 else Compound(children=solids)


def on_bench(scene: dict, files: list[dict]) -> list[str]:
    """
    Which of the STEP files handed to a bench lie on it as they are: a part of the scene has exactly
    the volume of the file, wherever it was put and however it was turned.
    """
    import os
    import tempfile

    there = [p["volume_mm3"] for p in scene["parts"]]
    out = []
    for f in files:
        if not f["name"].lower().endswith((".step", ".stp")):
            continue
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "part.step")
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(f["text"])
            try:
                v = kernel.volume(read_part(path))
            except SketchError:
                continue
        if any(abs(v - x) <= 1e-3 + 1e-6 * v for x in there):
            out.append(f["name"])
    return out


def _place(slot: dict, where: str) -> list[np.ndarray]:
    own = np.eye(4)
    own[:3, :3] = _frame(_vec(slot.get("axis", [0, 0, 1]), 3, f"{where}: axis"), float(slot.get("turn", 0))).T
    own[:3, 3] = _vec(slot.get("at", [0, 0, 0]), 3, f"{where}: at")
    return [m @ own for m in _copies(slot, where)]


def _outside(part, space) -> float:
    return kernel.volume(part) - sum(kernel.common_volume(x, space) for x in part.solids())


def _spot(p) -> str:
    return "[" + ", ".join(f"{round(float(x), 1) + 0.0:.1f}" for x in p) + "]"


def _gap(solid) -> np.ndarray | None:
    """Where the surface of a solid does not close: a point there, or None."""
    v, t, _ = kernel.tessellate(solid, linear=0.05)
    m = _closed(trimesh.Trimesh(vertices=v, faces=t, process=False))
    edges, n = np.unique(m.edges_sorted, axis=0, return_counts=True)
    odd = edges[n != 2]
    return None if not len(odd) else m.vertices[odd[0]].mean(axis=0)


class _Part:
    """What is asked of a part again and again: its mesh and its round faces."""

    def __init__(self, shape):
        self.shape = shape
        self.v, self.t, _ = kernel.tessellate(shape, linear=0.05)
        self.round = []
        for face in shape.faces():
            f = kernel.face_feature(face)
            if kernel.face_type(face) == "cylinder":
                self.round.append((face, f["point"], f["dir"] / np.linalg.norm(f["dir"]), f["radius"]))

    def reaches(self, p, rim: float) -> float:
        """How far a point is from the part: the worse of the solid and its mesh."""
        d = max(0.0, _solid_distance(self.shape, p) - rim)
        return max(d, max(0.0, _mesh_distance(self.v, self.t, p) - rim) - MESH_SLACK) if d <= REACH else d

    def bore(self, p, along, size: float, stud: bool) -> float | None:
        """How far beside its place the hole for a screw is; None when there is none near."""
        best = None
        for face, at, d, radius in self.round:
            if abs(d @ along) < STRAIGHT or not 0.75 * size <= 2 * radius <= 1.25 * size + 0.5:
                continue
            off = float(np.linalg.norm((p - at) - ((p - at) @ d) * d))
            if off > max(size, 3.0) or (best is not None and off >= best):
                continue
            on = p + (at - p) - ((at - p) @ d) * d  # the place, moved onto the hole's own axis
            if _solid_distance(face, on) > radius + REACH:
                continue  # in line with it, but elsewhere on the part
            if not stud and (_solid_distance(self.shape, on) < 0.6 * radius
                             or _mesh_distance(self.v, self.t, on) < 0.6 * radius):
                continue  # a pin, or a hole that something fills
            best = off
        return best


def fit(sketch: dict, slot_id: str, shape) -> dict:
    """{ok, mass_g, checks: [{id, title, ok, detail}]} for a part in its slot."""
    by_id = {s["id"]: s for s in sketch.get("slots") or []}
    slot = by_id.get(slot_id)
    if slot is None:
        raise SketchError(f'There is no slot "{slot_id}".')
    if any(s.get("in") == slot_id for s in by_id.values()):
        raise SketchError(f'Slot "{slot_id}" is divided: the parts go into the slots inside it.')
    where = f'Slot "{slot_id}"'
    space, _ = _solid(slot["shape"], where)
    places = _place(slot, where)
    checks: list[dict] = []

    def say(id: str, title: str, ok: bool, detail: str) -> None:
        checks.append({"id": id, "title": title, "ok": bool(ok), "detail": detail})

    part = _Part(shape)
    solids = list(shape.solids())
    broken = sum(not kernel.is_valid(x) for x in solids)
    volume, by_mesh = kernel.volume(shape), kernel._mesh_props(part.v, part.t)[0]
    apart = abs(volume - by_mesh) > 0.02 * volume + 1
    gap = next((g for g in map(_gap, solids) if g is not None), None)
    say("sound", "It is a sound solid", not broken and not apart and gap is None,
        f"{broken} of {len(solids)} solids are broken." if broken else
        f"Its volume is {volume / 1000:.3f} cm³ on the solid but {by_mesh / 1000:.3f} on its mesh." if apart else
        f"Its surface does not close at {_spot(gap)}: two faces probably only just touch there. Leave a wall between them, or let them overlap." if gap is not None else
        f"{len(solids)} solid{'s' * (len(solids) != 1)}, {volume / 1000:.3f} cm³.")

    left = _outside(shape, space)
    far, spot = 0.0, None
    for p in part.v[np.unique(part.t)] if len(part.v) <= 4000 else part.v[:: len(part.v) // 4000 + 1]:
        if left <= 1e-6 * volume:
            break
        d = _solid_distance(space, p)
        if d > far:
            far, spot = d, p
    inside = left <= max(1.0, 1e-4 * volume) and far <= 0.05
    detail = "Nothing sticks out."
    if not inside:
        detail = f"{left / 1000:.3f} cm³ is outside its space" + (f", by up to {far:.1f} mm at {_spot(spot)} (in the slot's own frame)." if spot is not None else ".")
        back = shape.moved(_location(np.linalg.inv(places[0])))
        if _outside(back, space) <= max(1.0, 1e-4 * volume):
            detail += " It is drawn at its place in the whole: draw it about its own axis from z = 0, as the slot's shape is."
    say("inside", "It stays in its space", inside, detail)

    most, rho = slot.get("max_mass_g"), density_of(slot)
    mass = mass_of(slot, shape)
    say("mass", "It weighs no more than it may", rho is not None and bool(most) and mass <= most * (1 + 1e-6),
        f'No density is known for "{slot.get("material") or "no material"}": the lead has to give the slot a density_g_cm3.' if rho is None else
        f"{mass:.1f} g of at most {most:g} g, at {rho:g} g/cm³." if most else "The slot has no max_mass_g.")

    shape_of = slot["shape"]
    for i in sketch.get("interfaces") or []:
        pair = list(i.get("between") or [])
        if slot_id not in pair:
            continue
        side = pair.index(slot_id)
        other = by_id.get(pair[1 - side], {})
        g = _interface(i, f'Interface "{i.get("id")}"')
        wrong, n = [], 0
        for p, along in g["bores"]:
            best, mine = None, False
            for m in places:
                q = m[:3, :3].T @ (p - m[:3, 3])
                if _solid_distance(space, q) > REACH:
                    continue  # another copy's
                mine = True
                off = part.bore(q, m[:3, :3].T @ along, g["hole"], i["kind"] == "thread")
                if off is not None and (best is None or off < best[0]):
                    best = (off, q)
                elif best is None:
                    wrong_at = q
            if not mine:
                continue
            n += 1
            if best is None:
                wrong.append(f"none at {_spot(wrong_at)}")
            elif best[0] > OFF_CENTRE:
                wrong.append(f"the one at {_spot(best[1])} is {best[0]:.1f} mm off")
        if g["bores"]:
            what = f'{"threads" if i["kind"] == "thread" else "holes"} for {i.get("size")}'
            detail = f"{n - len(wrong)} of {n} {what}" + (": " + "; ".join(wrong[:6]) if wrong else "") + "."
            ok = n > 0 and not wrong
        else:
            rim = float(shape_of.get("bore") or 0.75 * shape_of["d"] * (shape_of["type"] == "pipe")) / 2 if (
                len(g["ends"][side]) == 1 and shape_of["type"] in ("pipe", "cylinder") and shape_of.get("d")) else 0.0
            worst, at = 0.0, None
            for p in g["ends"][side]:
                near, q0 = math.inf, None
                for m in places:
                    q = m[:3, :3].T @ (p - m[:3, 3])
                    d = part.reaches(q, rim)
                    if d < near:
                        near, q0 = d, q
                if near > worst:
                    worst, at = near, q0
            ok = worst <= REACH
            detail = "They meet there." if ok else f"The part misses it by {worst:.1f} mm at {_spot(at)}."
        say(f'joint_{i["id"]}', f'{other.get("name") or pair[1 - side]}: {g["text"]}', ok, detail)
    return {"ok": all(c["ok"] for c in checks), "mass_g": round(mass, 3), "checks": checks}
