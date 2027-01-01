"""
Trying a finished part in its slot of a sketch, before it replaces the slot.

    from provebench.fit import fit, read_part
    checks = fit(sketch, "injector", read_part("injector.step"))

The part is drawn like the slot's shape: about the slot's own Z axis, from z = 0 upwards, in mm. One
drawn elsewhere (a board where its program put it) is `placed` first, turned and moved as it is.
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
from .sketch import (MESH_SLACK, REACH, SketchError, _copies, _interface, _location, _mesh_distance, _solid,
                     _solid_distance, density_of, mass_of, placement)
from .verify import _closed

OFF_CENTRE = 0.25  # mm a hole may sit beside its place: a screw still goes through its clearance
WALL = 0.2  # of a screw's size: so much material stays all round its hole, or it tears out
STRAIGHT = 0.9995  # cosine between a hole and its screw, within 1.8°
MAX_SOLIDS = 400
CABLE_GIVE = 10.0  # mm between a cable's end in the sketch and the plug on the part: a cable bends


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


def placed(shape, place: dict):
    """The same part put where it belongs in its slot: `at` is where the origin of its file goes."""
    if not isinstance(place, dict) or set(place) - {"at", "axis", "turn"}:
        raise SketchError("place takes at [x, y, z], axis [x, y, z] and turn (degrees).")
    return shape.moved(_location(placement(place, "place")))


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
    own = placement(slot, where)
    return [m @ own for m in _copies(slot, where)]


def _outside(part, space) -> float:
    return kernel.volume(part) - sum(kernel.common_volume(x, space) for x in part.solids())


def _sticking(part, space) -> str:
    """The biggest piece of a part that lies outside its space: how big, and where."""
    try:
        out = [x for s in part.solids() for x in (s - space).solids()]
        a, b = kernel.Kind(max(out, key=kernel.volume)).box(np.eye(4))
    except Exception:  # noqa: BLE001 — a boolean the kernel gives up on: the volume was said already
        return ""
    return f' {"The biggest piece" if len(out) > 1 else "It"} is {" × ".join(f"{x:.1f}" for x in b - a)} mm, from {_spot(a)} to {_spot(b)} in the slot\'s own frame.'


def _spot(p) -> str:
    return "[" + ", ".join(f"{round(float(x), 1) + 0.0:.1f}" for x in p) + "]"


def _gap(solid, touching: bool = False) -> np.ndarray | None:
    """
    Where the surface of a solid does not close: a point there, or None. Where two of its faces only
    just touch it does close, but such a wall cannot be made: that counts too unless `touching`.
    """
    v, t, _ = kernel.tessellate(solid, linear=0.05)
    m = _closed(trimesh.Trimesh(vertices=v, faces=t, process=False))
    edges, n = np.unique(m.edges_sorted, axis=0, return_counts=True)
    odd = edges[n % 2 == 1] if touching else edges[n != 2]
    return None if not len(odd) else m.vertices[odd[0]].mean(axis=0)


class _Part:
    """What is asked of a part again and again: its mesh and its round faces."""

    def __init__(self, shape):
        self.shape = shape
        self.solids = list(shape.solids())
        self.torn = False  # whether the last hole asked for had no material on one side
        self.v, self.t, faces = kernel.tessellate(shape, linear=0.05)
        self.round, self.walls = [], []  # round faces, and the points each one is meshed with
        for face, mesh in zip(shape.faces(), faces):
            f = kernel.face_feature(face)
            if kernel.face_type(face) == "cylinder":
                self.walls.append(self.v[np.unique(self.t[mesh["start"]:mesh["start"] + mesh["count"]])])
                self.round.append((face, f["point"], f["dir"] / np.linalg.norm(f["dir"]), f["radius"]))

    def hole_at(self, p) -> float:
        """
        The radius of a hole of the part that p lies in the middle of, or 0. Two parts that meet round
        a hole (a servo horn with the screw through it) meet at its rim: there is nothing to touch in
        the middle, and a part without the hole would be the wrong one.
        """
        best = 0.0
        size = np.sort(np.ptp(self.v, axis=0))
        for face, at, d, radius in self.round:
            if radius <= best or 4 * radius > size[1] or np.linalg.norm((p - at) - ((p - at) @ d) * d) > OFF_CENTRE:
                continue
            if _solid_distance(face, p) > radius + REACH:
                continue  # in line with it, but elsewhere on the part
            u = np.cross(d, np.eye(3)[int(np.argmin(np.abs(d)))])
            u /= np.linalg.norm(u)
            w = np.cross(d, u)
            # A hole has material all round it; a pin has air there.
            if all(_solid_distance(self.shape, p + (radius + 0.3) * s) <= REACH for s in (u, -u, w, -w)):
                best = radius
        return best

    def reaches(self, p, rim: float) -> float:
        """How far a point is from the part: the worse of the solid and its mesh."""
        d = max(0.0, _solid_distance(self.shape, p) - rim)
        return max(d, max(0.0, _mesh_distance(self.v, self.t, p) - rim) - MESH_SLACK) if d <= REACH else d

    def bore(self, p, along, size: float, stud: bool) -> float | None:
        """How far beside its place the hole for a screw is; None when there is none near."""
        best, self.torn = None, False
        for wall, (face, at, d, radius) in zip(self.walls, self.round):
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
            if not stud and not self._walled(wall, on, d, radius, size):
                self.torn = True
                continue
            best = off
        return best

    def _walled(self, wall, on, d, radius: float, size: float) -> bool:
        """Whether a hole has material all round it somewhere along its length: not a slit in an edge."""
        if not len(wall):
            return True
        z = (wall - on) @ d
        u = np.cross(d, np.eye(3)[int(np.argmin(np.abs(d)))])
        u /= np.linalg.norm(u)
        w = np.cross(d, u)
        r = radius + WALL * size
        ways = [u * math.cos(k * math.pi / 6) + w * math.sin(k * math.pi / 6) for k in range(12)]
        # Of a compound the kernel measures to the skin, of a solid it is 0 inside.
        filled = lambda p: any(_solid_distance(x, p) <= 0.02 for x in self.solids)  # noqa: E731
        return any(all(filled(on + d * h + r * s) for s in ways)
                   for h in z.min() + (z.max() - z.min()) * np.array([0.5, 0.2, 0.8]))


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
    # The small things on a part of several solids are bought (a plug on a board): their models only
    # have to be closed. The biggest one is what somebody makes.
    big = max(solids, key=kernel.volume)
    gap = next((g for g in (_gap(x, x is not big) for x in solids) if g is not None), None)
    say("sound", "It is a sound solid", not broken and not apart and gap is None,
        f"{broken} of {len(solids)} solids are broken." if broken else
        f"Its volume is {volume / 1000:.3f} cm³ on the solid but {by_mesh / 1000:.3f} on its mesh." if apart else
        f"Its surface does not close at {_spot(gap)}: two faces probably only just touch there. Leave a wall between them, or let them overlap." if gap is not None else
        f"{len(solids)} solid{'s' * (len(solids) != 1)}, {volume / 1000:.3f} cm³.")

    left = _outside(shape, space)
    far = 0.0
    for p in part.v[np.unique(part.t)] if len(part.v) <= 4000 else part.v[:: len(part.v) // 4000 + 1]:
        if left <= 1e-6 * volume:
            break
        d = _solid_distance(space, p)
        far = max(far, d)
    inside = left <= max(1.0, 1e-4 * volume) and far <= 0.05
    own, room = kernel.Kind(shape).box(np.eye(4)), kernel.Kind(space).box(np.eye(4))
    short = [f"{a:.1f} of {b:.1f} mm along {n}" for n, a, b in zip("xyz", own[1] - own[0], room[1] - room[0]) if b - a > max(1.0, 0.05 * b)]
    detail = "Nothing sticks out." + (f' It is smaller than its space: {", ".join(short)}.' if short else "")
    if not inside:
        detail = f"{left / 1000:.3f} cm³ is outside its space" + (f", by up to {far:.1f} mm." if far > 0.05 else ", where something was cut out of it.")
        detail += _sticking(shape, space)
        back = shape.moved(_location(np.linalg.inv(places[0])))
        if _outside(back, space) <= max(1.0, 1e-4 * volume):
            detail += " It is drawn at its place in the whole: draw it about its own axis from z = 0, as the slot's shape is."
        else:
            # Drawn somewhere else altogether: would it belong here if it were only moved?
            a, b = own, room
            mid = (b[0] + b[1] - a[0] - a[1]) / 2
            for z in (b[0][2] - a[0][2], mid[2], b[1][2] - a[1][2], 0.0):
                by = [round(float(x), 3) + 0.0 for x in (mid[0], mid[1], z)]
                if _outside(placed(shape, {"at": by}), space) <= max(1.0, 1e-4 * volume):
                    detail += f" The part itself has room: hand it in with place {{\"at\": {by}}} if that is where it belongs."
                    break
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
            best, mine, torn = None, False, False
            for m in places:
                q = m[:3, :3].T @ (p - m[:3, 3])
                if _solid_distance(space, q) > REACH:
                    continue  # another copy's
                mine = True
                off = part.bore(q, m[:3, :3].T @ along, g["hole"], i["kind"] == "thread")
                torn |= part.torn
                if off is not None and (best is None or off < best[0]):
                    best = (off, q)
                elif best is None:
                    wrong_at = q
            if not mine:
                continue
            n += 1
            if best is None:
                wrong.append(f"the one at {_spot(wrong_at)} breaks out of an edge: leave {WALL * g['hole']:.1f} mm of material or more all round it"
                             if torn else f"none at {_spot(wrong_at)}")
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
                    if d > REACH:
                        d = min(d, part.reaches(q, part.hole_at(q)))
                    if d < near:
                        near, q0 = d, q
                if near > worst:
                    worst, at = near, q0
            ok = worst <= (CABLE_GIVE if i["kind"] == "cable" else REACH)
            detail = ("They meet there." if worst <= REACH else f"The cable ends {worst:.1f} mm from the part, which it gives." if ok else
                      f"The part misses it by {worst:.1f} mm at {_spot(at)}.")
        say(f'joint_{i["id"]}', f'{other.get("name") or pair[1 - side]}: {g["text"]}', ok, detail)
    return {"ok": all(c["ok"] for c in checks), "mass_g": round(mass, 3), "checks": checks}


def meets(sketch: dict) -> dict:
    """
    Where every slot meets its neighbours, in the slot's own frame, as its part is drawn: {slot id:
    [{id, holes: [[x, y, z], …], along} or {id, at: [[x, y, z], …]}]}. What fit() asks of the part,
    said before it is built.
    """
    by_id = {s["id"]: s for s in sketch.get("slots") or []}
    divided = {s.get("in") for s in by_id.values()}
    out: dict[str, list] = {}
    for i in sketch.get("interfaces") or []:
        g = _interface(i, f'Interface "{i.get("id")}"')
        for side, sid in enumerate(i.get("between") or []):
            slot = by_id.get(sid)
            if slot is None or sid in divided:
                continue
            m = _place(slot, f'Slot "{sid}"')[0]
            space = _solid(slot["shape"], f'Slot "{sid}"')[0] if len(_copies(slot, "")) > 1 else None
            own = lambda p: m[:3, :3].T @ (p - m[:3, 3])  # noqa: B023, E731
            near = lambda q: space is None or _solid_distance(space, q) <= REACH  # noqa: B023, E731
            say = lambda q: [round(float(x), 2) + 0.0 for x in q]  # noqa: E731
            if g["bores"]:
                bores = [(own(p), m[:3, :3].T @ a) for p, a in g["bores"]]
                bores = [(q, a) for q, a in bores if near(q)]
                row = {"id": i["id"], "holes": [say(q) for q, _ in bores]}
                if bores and all(abs(a @ bores[0][1]) > STRAIGHT for _, a in bores):
                    row["along"] = say(bores[0][1])
            else:
                row = {"id": i["id"], "at": [say(q) for q in map(own, g["ends"][side]) if near(q)]}
            out.setdefault(sid, []).append(row)
    return out
