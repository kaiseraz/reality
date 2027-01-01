"""
A sketch: a thing that is not built yet, as named slots with a place, a space, a mass and the
interfaces that join them. It is what a team agrees on before anybody builds, and what the finished
parts replace one by one.

    from provebench.sketch import build
    bench = build({
        "title": "Two-part case",
        "slots": [
            {"id": "case", "name": "Case", "shape": {"type": "box", "size": [60, 40, 20], "wall": 2}, "max_mass_g": 40},
            {"id": "lid", "name": "Lid", "shape": {"type": "box", "size": [60, 40, 3]}, "at": [0, 0, 20], "max_mass_g": 12},
        ],
        "interfaces": [{"id": "lid_screws", "kind": "bolts", "between": ["case", "lid"], "at": [0, 0, 20],
                        "points": [[29, 19], [-29, 19], [29, -19], [-29, -19]], "size": "M2"}],
    })
    bench.save("out/case")

A slot's shape is the most space its part may take, in mm. It is drawn about its own Z axis from
z = 0 upwards, put with that point on `at` and Z along `axis`:

    cylinder  d, h, bore?                 tube with a bore
    cone      d1 (bottom), d2 (top), h, wall?
    nose      d, h, wall?, tip? (ogive | round)
    tank      d, h, wall, dome?           closed shell with domed ends
    bell      d_in, d_throat, d_exit, h, wall    nozzle, exit at z = 0
    box       size [x, y, z], wall?       with a wall: open at the top
    plate     outline [[x, y], …] or d, h, holes? [[x, y, d], …]
    pipe      path [[x, y, z], …], d, bore?
    profile   points [[r, z], …]          any turned shape

Any of them takes `add` and `cut`, lists of further shapes with a place of their own (at, axis, turn)
in the same frame: a case with posts for its board and an opening for a plug is a box with a wall,
four cylinders added and a box cut out. What is cut out is not the part's to fill.

`ring` {n, start?, center?} makes n copies turned about the assembly's Z axis, `row` {n, step} n
copies in a line. `in` puts a slot inside another: that one is then divided, its own shape is the
space all of them must stay in, and only the slots inside it are built.

An interface is one thing that belongs to two slots together, so its two sides cannot drift apart:
kind (bolts, thread, fit, glue, weld, seal, pipe, cable, bearing), between [a, b], where it is, and
what it carries. Its points are where the two meet: a circle of `count` on diameter `d`, `points` in
the plane, or `at` alone; `to` is its other end where it runs from one slot to the other (a cable).
`turns` says of one where the two are meant to move against each other, and what drives or holds them.

What is checked: no two slots share space; what is divided holds its slots; both sides of every
interface reach it, on the exact solids and again on their meshes; every slot, and every copy of
it, is held by an interface; it all hangs together; nothing can turn on a single screw; a screw can
be put in from one side once both its parts are real; and the masses fit the slots and the limit.
"""

from __future__ import annotations

import math
import re

import numpy as np

from . import kernel
from .bench import Bench
from .materials import MATERIALS

SHAPES = ("cylinder", "cone", "nose", "tank", "bell", "box", "plate", "pipe", "profile")
KINDS = {"bolts": "screws", "thread": "thread", "fit": "fit", "glue": "glued", "weld": "welded", "seal": "seal",
         "pipe": "pipe", "cable": "cable", "bearing": "bearing"}
STATES = ("sketch", "working", "real")
MAX_SLOTS, MAX_SOLIDS, MAX_INTERFACES = 300, 600, 600
MAX_PIECES = 60  # added to or cut out of one shape
REACH = 0.5  # mm a slot may miss its interface by
MESH_SLACK = 0.5  # mm more on the mesh, whose triangles cut the corners of round walls
HEAVIEST = 22.6  # g/cm³, osmium: nothing that fits a space weighs more
WHITE = "#f1f2f4"
_ID = re.compile(r"^[a-z0-9][a-z0-9_\-]{0,59}$")
_SIZE = re.compile(r"^M(\d+(?:\.\d+)?)$")


class SketchError(ValueError):
    """The sketch cannot be drawn as written."""


def _num(s: dict, key: str, where: str, default=None, zero=False) -> float:
    v = s.get(key, default)
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0 or (v == 0 and not zero):
        raise SketchError(f'{where}: "{key}" must be a {"" if zero else "positive "}number of mm.')
    return float(v)


def _vec(v, n: int, where: str) -> tuple:
    if not isinstance(v, (list, tuple)) or len(v) != n or not all(
            isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) for x in v):
        raise SketchError(f"{where} must be {n} numbers.")
    return tuple(float(x) for x in v)


# ── shapes ───────────────────────────────────────────────────────────────────


def _curve(f, n: int = 14) -> list[tuple]:
    return [f(k / n) for k in range(n + 1)]


def _profile(s: dict, where: str) -> list[tuple] | None:
    """The closed outline (radius, height) of a turned shape; None for one that is not turned."""
    t = s.get("type")
    if t == "profile":
        pts = [_vec(p, 2, f"{where}: a profile point") for p in s.get("points") or []]
        if len(pts) < 3 or any(r < 0 for r, _ in pts):
            raise SketchError(f"{where}: a profile needs 3 points or more, none at a negative radius.")
        return pts
    if t not in ("cylinder", "cone", "nose", "tank", "bell"):
        return None
    h = _num(s, "h", where)
    if t == "cylinder":
        r, b = _num(s, "d", where) / 2, _num(s, "bore", where, 0, zero=True) / 2
        if b >= r:
            raise SketchError(f"{where}: the bore must be smaller than the diameter.")
        return [(b, 0), (r, 0), (r, h), (b, h)]
    if t == "cone":
        a, b, w = _num(s, "d1", where, 0, zero=True) / 2, _num(s, "d2", where, 0, zero=True) / 2, _num(s, "wall", where, 0, zero=True)
        if max(a, b) <= 0:
            raise SketchError(f"{where}: a cone needs d1 or d2.")
        if not w:
            return _tidy([(0, 0), (a, 0), (b, h), (0, h)])
        if max(a, b) <= w:
            raise SketchError(f"{where}: the wall is thicker than the cone.")
        if min(a, b) > w:
            return [(a - w, 0), (a, 0), (b, h), (b - w, h)]
        # One end closes: the inside comes to its own point before the outside does.
        k = h * (max(a, b) - w) / abs(a - b)
        if a > b:
            return _tidy([(a - w, 0), (a, 0), (b, h), (0, h), (0, k)])
        return _tidy([(0, 0), (a, 0), (b, h), (b - w, h), (0, h - k)])
    w = _num(s, "wall", where, 0, zero=True)
    if t == "nose":
        r = _num(s, "d", where) / 2

        def outline(R: float, H: float) -> list[tuple]:
            if s.get("tip", "ogive") == "round":
                return _curve(lambda k: (R * math.cos(k * math.pi / 2), H * math.sin(k * math.pi / 2)))
            rho = (R * R + H * H) / (2 * R)
            return _curve(lambda k: (max(0.0, math.sqrt(max(0.0, rho * rho - (H * k) ** 2)) + R - rho), H * k))

        out = outline(r, h)
        out[-1] = (0.0, h)
        if not w:
            return _tidy([(0, 0), *out])
        if w >= min(r, h):
            raise SketchError(f"{where}: the wall is thicker than the nose.")
        inner = outline(r - w, h - w * (1 if s.get("tip") == "round" else h / r)) if h > w * h / r else []
        if not inner:
            raise SketchError(f"{where}: the wall is thicker than the nose.")
        inner[-1] = (0.0, inner[-1][1])
        return _tidy([*out, *reversed(inner)])
    if t == "tank":
        r, w = _num(s, "d", where) / 2, _num(s, "wall", where)
        dome = _num(s, "dome", where, min(r / 2, h / 2))
        if w >= min(r, dome) or 2 * dome > h + 1e-9:
            raise SketchError(f"{where}: a tank needs a wall thinner than its domes, and domes no taller than half of it.")

        def shell(R: float, D: float) -> list[tuple]:
            low = _curve(lambda k: (R * math.sin(k * math.pi / 2), dome - D * math.cos(k * math.pi / 2)), 10)
            top = _curve(lambda k: (R * math.cos(k * math.pi / 2), h - dome + D * math.sin(k * math.pi / 2)), 10)
            low[0], top[-1] = (0.0, dome - D), (0.0, h - dome + D)
            return [*low, *top]

        return _tidy([*shell(r, dome), *reversed(shell(r - w, dome - w))])
    # bell
    a, b, e, w = (_num(s, k, where) for k in ("d_in", "d_throat", "d_exit", "wall"))
    a, b, e = a / 2, b / 2, e / 2
    con = min(a - b, h * 0.4)
    if b >= min(a, e) or con <= 0:
        raise SketchError(f"{where}: the throat is the narrowest place of a bell.")
    length = h - con
    inside = [(b + (e - b) * (1 - (1 - k) ** 1.8), length * (1 - k)) for k in (1 - i / 14 for i in range(15))]
    inside.append((a, h))  # exit → throat → inlet
    return _tidy([*inside, *((r + w, z) for r, z in reversed(inside))])


def _tidy(pts) -> list[tuple]:
    """Without points that fall on the one before."""
    out: list[tuple] = []
    for r, z in pts:
        p = (float(r) if r > 1e-9 else 0.0, float(z))
        if not out or math.dist(out[-1], p) > 1e-6:
            out.append(p)
    if len(out) > 1 and math.dist(out[0], out[-1]) <= 1e-6:
        out.pop()
    return out


def _solid(s: dict, where: str):
    """The exact solid of a shape with what is added to it and cut out of it; its outline if it is only turned."""
    solid, outline = _basic(s, where)
    more = [(op, k, x) for op in ("add", "cut") for k, x in enumerate(s.get(op) or [], 1)]
    if not more:
        return solid, outline
    if len(more) > MAX_PIECES:
        raise SketchError(f"{where}: a shape takes at most {MAX_PIECES} pieces to add and cut.")
    for op, k, x in more:
        here = f"{where}: {op} {k}"
        if not isinstance(x, dict) or x.get("add") or x.get("cut"):
            raise SketchError(f"{here} is a plain shape with a place, not one made of others.")
        piece = _basic(x, here)[0].moved(_location(placement(x, here)))
        solid = solid + piece if op == "add" else solid - piece
    left = list(solid.solids())
    if len(left) != 1:
        raise SketchError(f"{where}: the shape falls into {len(left)} pieces; what is added has to overlap the rest." if left
                          else f"{where}: nothing is left of the shape.")
    return left[0], None


def placement(s: dict, where: str) -> np.ndarray:
    """Where `at`, `axis` and `turn` put a thing drawn about its own Z axis from z = 0."""
    m = np.eye(4)
    m[:3, :3] = _frame(_vec(s.get("axis", [0, 0, 1]), 3, f"{where}: axis"), float(s.get("turn", 0))).T
    m[:3, 3] = _vec(s.get("at", [0, 0, 0]), 3, f"{where}: at")
    return m


def _basic(s: dict, where: str):
    """One plain shape, about its own Z axis, and its outline if it is turned."""
    from build123d import Axis, Box, Cylinder, Plane, Polygon, Pos, extrude, revolve

    if not isinstance(s, dict) or s.get("type") not in SHAPES:
        raise SketchError(f'{where}: the shape\'s "type" is one of {", ".join(SHAPES)}.')
    t = s["type"]
    outline = _profile(s, where)
    if outline is not None:
        return revolve(Plane.XZ * Polygon(*outline, align=None), Axis.Z).solids()[0], outline
    if t == "box":
        x, y, z = _vec(s.get("size"), 3, f"{where}: size")
        if min(x, y, z) <= 0:
            raise SketchError(f"{where}: a box needs a size above zero.")
        body = Pos(0, 0, z / 2) * Box(x, y, z)
        w = _num(s, "wall", where, 0, zero=True)
        if w:
            if 2 * w >= min(x, y) or w >= z:
                raise SketchError(f"{where}: the wall is thicker than the box.")
            body = body - Pos(0, 0, w + z / 2) * Box(x - 2 * w, y - 2 * w, z)
        return body.solids()[0], None
    if t == "plate":
        h = _num(s, "h", where)
        if s.get("outline"):
            pts = [_vec(p, 2, f"{where}: an outline point") for p in s["outline"]]
            if len(pts) < 3:
                raise SketchError(f"{where}: an outline needs 3 points or more.")
            body = extrude(Plane.XY * Polygon(*pts, align=None), h)
        else:
            body = Pos(0, 0, h / 2) * Cylinder(_num(s, "d", where) / 2, h)
        for hole in s.get("holes") or []:
            x, y, d = _vec(hole, 3, f"{where}: a hole")
            body = body - Pos(x, y, h / 2) * Cylinder(d / 2, h + 2)
        return body.solids()[0], None
    from .standard import tube

    path = [_vec(p, 3, f"{where}: a path point") for p in s.get("path") or []]
    if len(path) < 2:
        raise SketchError(f"{where}: a path needs 2 points or more.")
    d = _num(s, "d", where)
    bore = _num(s, "bore", where, 0.75 * d)
    if bore >= d:
        raise SketchError(f"{where}: the bore must be smaller than the diameter.")
    return tube(path, d, (d - bore) / 2, _bend(path, d, where)).shape.solids()[0], None


def _bend(path: list[tuple], d: float, where: str) -> float:
    """The radius a pipe bends at: twice its diameter, or as much as its shortest straight leaves room for."""
    p = [np.array(x) for x in path]
    legs = [b - a for a, b in zip(p, p[1:])]
    if min(np.linalg.norm(x) for x in legs) < 1e-6:
        raise SketchError(f"{where}: two path points are the same.")
    tan = [0.0]  # what each corner takes from its legs, per mm of radius
    for a, b in zip(legs, legs[1:]):
        turn = math.acos(max(-1.0, min(1.0, float(a @ b) / float(np.linalg.norm(a) * np.linalg.norm(b)))))
        tan.append(math.tan(min(turn, 3.1) / 2))
    tan.append(0.0)
    r = min([2 * d, *(0.95 * float(np.linalg.norm(x)) / (a + b) for x, a, b in zip(legs, tan, tan[1:]) if a + b > 1e-6)])
    if r < 0.55 * d:
        raise SketchError(f"{where}: a corner of the path is too tight for a pipe of {d:g} mm; give its straights more length.")
    return r


# ── the mesh a sketch is drawn with ──────────────────────────────────────────


def _segments(r: float, whole: float) -> int:
    """How many sides a round shape is drawn with: few on small ones, so a sketch stays readable."""
    if r < whole * 0.004:
        return 8
    if r < whole * 0.012:
        return 12
    n = 2 * math.pi * r / (whole / 70)
    return 24 if n < 30 else 36 if n < 44 else 48


def _turned_mesh(outline: list[tuple], whole: float) -> tuple[np.ndarray, np.ndarray]:
    """A turned shape as even triangles: rings along the outline, their squares split to and fro."""
    n = _segments(max(r for r, _ in outline), whole)
    step = max(whole / 70, 2 * math.pi * max(r for r, _ in outline) / n)
    pts: list[tuple] = []
    for a, b in zip(outline, outline[1:] + outline[:1]):
        k = max(1, round(math.dist(a, b) / step))
        pts += [(a[0] + (b[0] - a[0]) * i / k, a[1] + (b[1] - a[1]) * i / k) for i in range(k)]
    v, ring = [], []
    for r, z in pts:
        ring.append((len(v), r <= 1e-9))
        v += [(0.0, 0.0, z)] if r <= 1e-9 else [
            (r * math.cos(2 * math.pi * j / n), r * math.sin(2 * math.pi * j / n), z) for j in range(n)]
    t = []
    for i, (a, pa) in enumerate(ring):
        b, pb = ring[(i + 1) % len(ring)]
        if pa and pb:
            continue
        for j in range(n):
            k = (j + 1) % n
            if pa:
                t.append((a, b + j, b + k))
            elif pb:
                t.append((a + j, b, a + k))
            elif (i + j) % 2:
                t += [(a + j, b + j, b + k), (a + j, b + k, a + k)]
            else:
                t += [(a + j, b + j, a + k), (a + k, b + j, b + k)]
    return np.array(v), np.array(t, dtype=int)


def _refined(v: np.ndarray, t: np.ndarray, step: float, limit: int = 4000) -> tuple[np.ndarray, np.ndarray]:
    """Triangles whose long edges are halved, on both sides alike, until none is longer than `step`."""
    v, t = [tuple(p) for p in v], [tuple(map(int, f)) for f in t]
    for _ in range(12):
        mid: dict[tuple, int] = {}

        def half(a: int, b: int):
            key = (min(a, b), max(a, b))
            if key not in mid:
                if math.dist(v[a], v[b]) <= step:
                    return None
                mid[key] = len(v)
                v.append(tuple((x + y) / 2 for x, y in zip(v[a], v[b])))
            return mid[key]

        out = []
        for a, b, c in t:
            m = [half(a, b), half(b, c), half(c, a)]
            cut = sum(x is not None for x in m)
            if cut == 0:
                out.append((a, b, c))
                continue
            while (cut == 1 and m[0] is None) or (cut == 2 and m[2] is not None):
                a, b, c = b, c, a
                m = m[1:] + m[:1]
            if cut == 1:
                out += [(a, m[0], c), (m[0], b, c)]
            elif cut == 2:
                out += [(m[0], b, m[1]), (a, m[0], m[1]), (a, m[1], c)]
            else:
                out += [(a, m[0], m[2]), (m[0], b, m[1]), (m[2], m[1], c), (m[0], m[1], m[2])]
        t = out
        if not mid or len(t) > limit:
            break
    return np.array(v), np.array(t, dtype=int)


def _joined(v: np.ndarray, t: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The kernel meshes every face alone: points that lie on each other become one."""
    size = float(np.ptp(v, axis=0).max()) or 1.0
    _, first, back = np.unique(np.round(v / (size * 1e-6)), axis=0, return_index=True, return_inverse=True)
    t = back.reshape(-1)[t]
    return v[first], t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 2] != t[:, 0])]


def _piped_mesh(path: list[tuple], d: float, bore: float, r: float, whole: float) -> tuple[np.ndarray, np.ndarray]:
    """A bent pipe as rings along its middle line, an outside and an inside, closed at both ends."""
    p = [np.array(x) for x in path]
    line = [p[0]]
    step = max(whole / 45, d)
    for i in range(1, len(p)):
        a, b = line[-1], p[i]
        u = (b - p[i - 1]) / np.linalg.norm(b - p[i - 1])
        bend = []
        if i < len(p) - 1:
            w = (p[i + 1] - b) / np.linalg.norm(p[i + 1] - b)
            turn = math.acos(max(-1.0, min(1.0, float(u @ w))))
            if turn > 1e-3:
                side = w - u * (u @ w)
                side /= np.linalg.norm(side)
                b = b - u * r * math.tan(turn / 2)
                k = max(2, round(turn / 0.5))
                bend = [b + u * r * math.sin(turn * j / k) + side * r * (1 - math.cos(turn * j / k)) for j in range(1, k + 1)]
        n = max(1, round(float(np.linalg.norm(b - a)) / step))
        line += [a + (b - a) * j / n for j in range(1, n + 1)] + bend
    n, m = 8, len(line)
    v = []
    x = _frame(line[1] - line[0])[0]
    for j, at in enumerate(line):
        along = line[min(j + 1, m - 1)] - line[max(j - 1, 0)]
        along /= np.linalg.norm(along)
        x = x - along * (x @ along)  # carried along, so the rings do not twist
        x /= np.linalg.norm(x)
        y = np.cross(along, x)
        for q in (d / 2, bore / 2):
            v += [at + (x * math.cos(2 * math.pi * k / n) + y * math.sin(2 * math.pi * k / n)) * q for k in range(n)]
    t = []

    def strip(a: int, b: int, flip: bool) -> None:
        for k in range(n):
            e = (k + 1) % n
            for tri in ((a + k, a + e, b + e), (a + k, b + e, b + k)):
                t.append(tri[::-1] if flip else tri)

    for j in range(m - 1):
        strip(2 * n * j, 2 * n * (j + 1), False)
        strip(2 * n * j + n, 2 * n * (j + 1) + n, True)
    strip(0, n, True)
    strip(2 * n * (m - 1), 2 * n * (m - 1) + n, False)
    return np.array(v), np.array(t, dtype=int)


def _drawn(solid, outline, shape: dict, whole: float) -> dict:
    """The mesh a slot is shown with: even triangles, coarse enough to read, points in its own place."""
    if outline is not None:
        v, t = _turned_mesh(outline, whole)
    elif shape["type"] == "pipe" and not (shape.get("add") or shape.get("cut")):
        d = float(shape["d"])
        path = [tuple(map(float, x)) for x in shape["path"]]
        v, t = _piped_mesh(path, d, float(shape.get("bore", 0.75 * d)), _bend(path, d, ""), whole)
    else:
        size = float(np.linalg.norm(np.ptp(np.array(kernel.Kind(solid).box(np.eye(4))), axis=0)))
        v, t = _joined(*kernel.tessellate(solid, 0.6, size * 0.004)[:2])
        longest = float(np.ptp(v, axis=0).max())
        v, t = _refined(v, t, max(whole / 45, longest / 14))
    a, b, c = v[t[:, 0]], v[t[:, 1]], v[t[:, 2]]
    if np.einsum("ij,ij->", a, np.cross(b, c)) < 0:
        t = t[:, ::-1]
    return {"p": [round(float(x), 3) for x in v.ravel()], "t": [int(x) for x in t.ravel()]}


# ── where things meet ────────────────────────────────────────────────────────


def _mesh_distance(v: np.ndarray, t: np.ndarray, p: np.ndarray) -> float:
    """From a point to a closed mesh, 0 inside it (its solid angle over all triangles says so)."""
    a, b, c = v[t[:, 0]] - p, v[t[:, 1]] - p, v[t[:, 2]] - p
    la, lb, lc = (np.linalg.norm(x, axis=1) for x in (a, b, c))
    if min(la.min(), lb.min(), lc.min()) < 1e-9:
        return 0.0
    det = np.einsum("ij,ij->i", a, np.cross(b, c))
    den = la * lb * lc + np.einsum("ij,ij->i", a, b) * lc + np.einsum("ij,ij->i", b, c) * la + np.einsum("ij,ij->i", c, a) * lb
    if abs(np.arctan2(det, den).sum()) > math.pi:  # 2π inside, 0 outside
        return 0.0
    from trimesh.triangles import closest_point

    tri = np.stack([a, b, c], axis=1)
    near = closest_point(tri, np.zeros((len(tri), 3)))
    return float(np.sqrt((near**2).sum(axis=1).min()))


def _solid_distance(shape, p) -> float:
    from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeVertex
    from OCP.BRepExtrema import BRepExtrema_DistShapeShape
    from OCP.gp import gp_Pnt

    d = BRepExtrema_DistShapeShape(shape.wrapped, BRepBuilderAPI_MakeVertex(gp_Pnt(*map(float, p))).Vertex())
    return float(d.Value()) if d.IsDone() else math.inf


def _frame(axis, turn: float = 0.0) -> np.ndarray:
    """x, y, z directions with z along `axis`, turned about it (degrees)."""
    z = np.asarray(axis, float)
    if np.linalg.norm(z) < 1e-9:
        raise SketchError("An axis must not be zero.")
    z = z / np.linalg.norm(z)
    x = np.array([1.0, 0, 0]) if abs(z[0]) < 0.9 else np.array([0, 1.0, 0])
    x = x - z * (x @ z)
    x /= np.linalg.norm(x)
    y = np.cross(z, x)
    a = math.radians(turn)
    return np.array([x * math.cos(a) + y * math.sin(a), y * math.cos(a) - x * math.sin(a), z])


def _copies(item: dict, where: str) -> list[np.ndarray]:
    """The placements a ring or a row makes of one thing, as matrices; one that does nothing without."""
    ring, row = item.get("ring"), item.get("row")
    if ring and row:
        raise SketchError(f"{where}: a ring or a row, not both.")
    if not ring and not row:
        return [np.eye(4)]
    n = (ring or row).get("n")
    if not isinstance(n, int) or isinstance(n, bool) or not 2 <= n <= 200:
        raise SketchError(f"{where}: n is a whole number from 2 to 200.")
    out = []
    for k in range(n):
        m = np.eye(4)
        if ring:
            a = math.radians(float(ring.get("start", 0)) + 360 * k / n)
            c = np.array([*_vec(ring.get("center", [0, 0]), 2, f"{where}: the ring's center"), 0.0])
            m[:3, :3] = [[math.cos(a), -math.sin(a), 0], [math.sin(a), math.cos(a), 0], [0, 0, 1]]
            m[:3, 3] = c - m[:3, :3] @ c
        else:
            m[:3, 3] = np.array(_vec(row.get("step"), 3, f"{where}: the row's step")) * k
        out.append(m)
    return out


def _location(m: np.ndarray):
    from build123d import Location, Plane

    return Location(Plane(origin=tuple(m[:3, 3]), x_dir=tuple(m[:3, 0]), z_dir=tuple(m[:3, 2])))


def _interface(i: dict, where: str) -> dict:
    """The points an interface has on each of its two slots, and how it reads."""
    axis = _frame(_vec(i.get("axis", [0, 0, 1]), 3, f"{where}: axis"))
    at = np.array(_vec(i.get("at"), 3, f"{where}: at"))
    size = str(i.get("size") or "")
    hole = float(_SIZE.match(size)[1]) if _SIZE.match(size) else 0.0
    d = _num(i, "d", where, 0, zero=True)
    count = i.get("count", 0)
    if not isinstance(count, int) or isinstance(count, bool) or not 0 <= count <= 200:
        raise SketchError(f"{where}: count is a whole number up to 200.")
    kind = i.get("kind")
    out = lambda a: axis[0] * math.cos(a) + axis[1] * math.sin(a)  # noqa: E731
    pts: list[np.ndarray] = []  # where they are
    around: list[np.ndarray] = []  # the edge of every hole: there has to be material there too
    if i.get("points"):
        flat = [_vec(p, 2, f"{where}: a point") for p in i["points"]]
        pts = [at + axis[0] * x + axis[1] * y for x, y in flat]
        count = len(pts)
    elif d and (count or kind != "bolts"):
        n = count or 12
        start = math.radians(float(i.get("start", 0)))
        pts = [at + out(start + 2 * math.pi * k / n) * d / 2 for k in range(n)]
    else:
        pts = [at]
    if kind == "bolts":
        if not hole:
            raise SketchError(f'{where}: screws need a "size" such as "M5".')
        for k, p in enumerate(pts):
            # Radial screws go through a wall: the plane of the hole is along the axis and round it.
            u, w = axis[0], axis[1]
            if i.get("radial"):
                r = (p - at) / max(np.linalg.norm(p - at), 1e-9)
                u, w = axis[2], np.cross(axis[2], r)
            around += [p + s * hole / 2 for s in (u, -u, w, -w)]
    ends = [pts + around, pts + around]
    if i.get("to") is not None:
        ends[1] = [np.array(_vec(i["to"], 3, f"{where}: to"))]
    places = _copies(i, where)
    # Where a screw goes through, and which way: a finished part has to have a hole there.
    bores = []
    if hole and (kind == "bolts" or (kind == "thread" and not d and i.get("to") is None)):
        for m in places:
            for p in pts:
                along = (p - at) / max(np.linalg.norm(p - at), 1e-9) if i.get("radial") else axis[2]
                bores.append((m[:3, :3] @ p + m[:3, 3], m[:3, :3] @ along))
    turned = [[m[:3, :3] @ p + m[:3, 3] for m in places for p in e] for e in ends]
    shown = [m[:3, :3] @ p + m[:3, 3] for m in places for p in (pts + (ends[1] if i.get("to") is not None else []))]
    n = count * len(places)
    text = {
        "bolts": f"{n or len(pts)} × {size}" + (f" on Ø{d:g}" if d else "") + (", radial" if i.get("radial") else ""),
        "thread": (f"{n or len(places)} × " if (n or len(places)) > 1 else "") + f"thread {size}".strip() + (f" Ø{d:g}" if d and not size else ""),
    }.get(kind, KINDS.get(kind, "") + (f" Ø{d:g}" if d else "") + (f" {size}" if size else ""))
    room = None
    if kind == "bolts" and len(pts) > 1:
        a = np.array(pts)
        gaps = np.linalg.norm(a[:, None] - a[None], axis=2) + np.eye(len(a)) * 1e9
        room = float(gaps.min())
    return {"ends": turned, "shown": shown, "text": text, "room": room, "hole": hole, "bores": bores}


def _holds(i: dict, pair: list, g: dict, met: list[list[int]]) -> tuple[list, list]:
    """What an interface does to the copies it lies on: which it holds fast, and which only by one screw."""
    a, b = pair
    if i["kind"] != "bolts" or i.get("radial") or i.get("turns"):
        n = len(met[0]) if len(met[0]) == len(met[1]) else 0
        both = zip(*met) if n else ((x, y) for x in met[0] for y in met[1])
        return [((a, x), (b, y)) for x, y in both if x >= 0 and y >= 0], []
    lines: dict[tuple, list] = {}
    each = len(met[0]) // max(1, len(_copies(i, "")))  # the centres of a place come first, then their rims
    screws = len(g["bores"]) // max(1, len(_copies(i, "")))
    for n, (p, along) in enumerate(g["bores"]):
        k = (n // screws) * each + n % screws
        if met[0][k] >= 0 and met[1][k] >= 0:
            lines.setdefault(((a, met[0][k]), (b, met[1][k])), []).append((p, along))
    firm, hinges = [], []
    for (x, y), on in lines.items():
        p, u = on[0]
        if any(np.linalg.norm(np.cross(q - p, u)) > 1 for q, _ in on[1:]):
            firm.append((x, y))
        else:
            hinges.append((x, y, p, u))
    return firm, hinges


def _turning(all_: set, firm: list, hinges: list, made: dict) -> list[tuple]:
    """
    The pairs of copies that can still turn round the one screw between them. Two parts with a screw
    each to a third are not free, and neither is a part held by single screws in three places: what
    is firm becomes one body, and the movements every screw leaves are solved together.
    """
    up = {x: x for x in all_}

    def root(x):
        while up[x] != x:
            up[x] = up[up[x]]
            x = up[x]
        return x

    for x, y in firm:
        up[root(x)] = root(y)
    # Two screws of two interfaces between the same bodies hold as two of one interface do.
    while True:
        between: dict[tuple, list] = {}
        for x, y, p, u in hinges:
            a, b = root(x), root(y)
            if a != b:
                between.setdefault((min(a, b), max(a, b)), []).append((p, u))
        locked = [k for k, on in between.items()
                  if any(np.linalg.norm(np.cross(on[0][1], u)) > 0.02 or np.linalg.norm(np.cross(p - on[0][0], u)) > 1 for p, u in on[1:])]
        if not locked:
            break
        for a, b in locked:
            up[root(a)] = root(b)
    size: dict = {}
    for x in all_:
        size[root(x)] = size.get(root(x), 0) + 1

    def harmless(x, p, u) -> bool:
        """A round thing that turns about its own middle and carries nothing (a button, a foot, a knob)."""
        solid, outline, places = made[x[0]]
        m = places[x[1]]
        return (size[root(x)] == 1 and outline is not None and abs(m[:3, 2] @ u) > 0.9999
                and float(np.linalg.norm(np.cross(m[:3, 3] - p, u))) < 0.1)

    free = [h for h in hinges if root(h[0]) != root(h[1]) and not harmless(h[0], *h[2:]) and not harmless(h[1], *h[2:])]
    out = []
    bodies = sorted({root(h[k]) for h in free for k in (0, 1)})
    for group in _islands(bodies, [(root(h[0]), root(h[1])) for h in free]):
        rest = [h for h in free if root(h[0]) in group]
        still = max(group, key=lambda x: size[x])
        at = {x: 6 * n for n, x in enumerate(x for x in group if x != still)}
        middle = np.mean([h[2] for h in rest], axis=0)
        scale = max([1.0, *(float(np.linalg.norm(h[2] - middle)) for h in rest)])
        rows = []
        for x, y, p, u in rest:
            for s in (-1.0, 1.0):  # two points of the screw stay where they are on both
                r = (p - middle) / scale + s * u
                m = np.zeros((3, 6 * (len(group) - 1)))
                v = np.hstack([np.eye(3), -np.array([[0, -r[2], r[1]], [r[2], 0, -r[0]], [-r[1], r[0], 0]])])
                for c, sign in ((root(x), 1), (root(y), -1)):
                    if c != still:
                        m[:, at[c]:at[c] + 6] += sign * v
                rows.append(m)
        _, s, vt = np.linalg.svd(np.vstack(rows), full_matrices=True)
        moves = vt[int((s > 1e-6).sum()):]
        spin = lambda c: moves[:, at[c] + 3:at[c] + 6] if c != still else np.zeros((len(moves), 3))  # noqa: B023, E731
        out += [(x, y) for x, y, _, _ in rest if len(moves) and np.abs(spin(root(x)) - spin(root(y))).max() > 1e-6]
    return out


def _way_in(part, p, along, size: float) -> bool:
    """Whether a screw can be pushed into a real part's hole at p from outside, coming against `along`."""
    from build123d import Cylinder

    m = np.eye(4)
    m[:3, :3] = _frame(along).T
    far = float(np.linalg.norm(np.ptp(np.array(kernel.Kind(part).box(np.eye(4))), axis=0))) * 2 + 10
    m[:3, 3] = np.asarray(p, float) + np.asarray(along, float) * far / 2
    return sum(kernel.common_volume(s, Cylinder(0.3 * size, far).solids()[0].moved(_location(m))) for s in part.solids()) < 0.05 * size**3


# ── building it ──────────────────────────────────────────────────────────────


def build(sketch: dict, real: dict | None = None) -> Bench:
    """
    The sketch as a bench: a part for every slot nobody has divided, its checks, and scene.sketch.
    `real` puts finished parts in their slots ({slot id: solid, in the slot's own frame}): they are
    shown and weighed instead of the slot, and held against each other. provebench.fit says first
    whether a part belongs there.
    """
    real = real or {}
    slots = [dict(s) for s in sketch.get("slots") or []]
    joints = [dict(i) for i in sketch.get("interfaces") or []]
    if not slots:
        raise SketchError("A sketch needs at least one slot.")
    if len(slots) > MAX_SLOTS or len(joints) > MAX_INTERFACES:
        raise SketchError(f"A sketch has at most {MAX_SLOTS} slots and {MAX_INTERFACES} interfaces.")
    by_id: dict[str, dict] = {}
    for s in slots:
        if not _ID.match(str(s.get("id"))):
            raise SketchError(f'Slot id "{s.get("id")}" must be lower case letters, digits, _ or -.')
        if s["id"] in by_id:
            raise SketchError(f'There are two slots "{s["id"]}".')
        by_id[s["id"]] = s
    for s in slots:
        seen, up = {s["id"]}, s.get("in")
        while up:
            if up not in by_id:
                raise SketchError(f'Slot "{s["id"]}" is in "{up}", which is not in the sketch.')
            if up in seen:
                raise SketchError(f'Slot "{s["id"]}" is inside itself.')
            seen.add(up)
            up = by_id[up].get("in")
    divided = {s["in"] for s in slots if s.get("in")}
    b = Bench(str(sketch.get("title") or "Sketch"), str(sketch.get("description") or ""))
    b.kinds.linear = 0.05  # spaces, not parts: finer than a tenth of what an interface may miss by
    top = "sketch"
    while top in by_id:
        top += "_"
    b.group(top, name=b.title)
    for s in slots:
        if s["id"] in divided:
            b.group(s["id"], name=s.get("name") or s["id"], parent=s.get("in") or top)

    solids: dict[str, list] = {}
    made: dict[str, tuple] = {}
    spaces: dict[str, object] = {}
    for s in slots:
        sid, where = s["id"], f'Slot "{s["id"]}"'
        if s.get("state", "sketch") not in STATES:
            raise SketchError(f"{where}: state is one of {', '.join(STATES)}.")
        if s.get("shape") is None:
            if sid in divided:
                continue
            raise SketchError(f"{where} needs a shape: the space its part may take.")
        try:
            solid, outline = _solid(s["shape"], where)
        except SketchError:
            raise
        except Exception as e:  # noqa: BLE001 — the kernel's own words help nobody here
            raise SketchError(f"{where}: this shape cannot be drawn ({type(e).__name__}); check its numbers.") from e
        own = placement(s, where)
        places = [m @ own for m in _copies(s, where)]
        if sid in divided:
            if len(places) > 1:
                raise SketchError(f"{where} is divided and copied: make the ring or row on the slots inside it.")
            spaces[sid] = solid.moved(_location(places[0]))
            continue
        made[sid] = (solid, outline, places)
        solids[sid] = [solid.moved(_location(m)) for m in places]
        if sum(map(len, solids.values())) > MAX_SOLIDS:
            raise SketchError(f"A sketch draws at most {MAX_SOLIDS} solids.")
        for k, shape in enumerate(solids[sid], 1):
            many = len(places) > 1
            look = {"color": WHITE}
            if sid in real:
                shape = real[sid].moved(_location(places[k - 1]))
                known = s.get("material") in MATERIALS
                look = {"material": s["material"] if known else "generic", "made_of": "" if known else str(s.get("material") or "")}
                if s.get("density_g_cm3") is not None or not known:
                    look["density"] = density_of(s)
            b.add(f"{sid}-{k}" if many else sid, shape, name=f'{s.get("name") or sid}{f" {k}" if many else ""}',
                  group=s.get("in") or top, description=str(s.get("job") or ""), **look)
    parts_of = {sid: ([f"{sid}-{k + 1}" for k in range(len(x))] if len(x) > 1 else [sid]) for sid, x in solids.items()}

    boxes = {p: b.kinds.box(x) for sid, all_ in solids.items() for p, x in zip(parts_of[sid], all_)}
    lo = np.min([x[0] for x in boxes.values()], axis=0)
    hi = np.max([x[1] for x in boxes.values()], axis=0)
    whole = float(np.linalg.norm(hi - lo))
    meshes = {sid: _drawn(solid, outline, by_id[sid]["shape"], whole) for sid, (solid, outline, _) in made.items()}
    place = {}
    for sid, (_, _, places) in made.items():
        for pid, m in zip(parts_of[sid], places):
            place[pid] = [sid, [round(float(x), 6) for x in m.T.ravel()]]  # column by column, as three.js reads it
    shells = _apart(b, boxes, lo, hi)

    # Divided slots hold what is in them.
    for sid, space in spaces.items():
        inside = [c for c in slots if c["id"] in solids and _within(c, sid, by_id)]
        out = []
        for c in inside:
            for shape in solids[c["id"]]:
                v = b.kinds.of(shape)[0].volume
                left = v - kernel.common_volume(shape, space)
                if left > max(1.0, 1e-4 * v):
                    out.append(f'{c.get("name") or c["id"]} sticks out by {left / 1000:.2f} cm³')
                    break
        b.note_check(f"space_{sid}", f'{by_id[sid].get("name") or sid} holds its slots', not out,
                     "volume of each slot inside the space (kernel only)", "; ".join(out) or f"{len(inside)} slots inside it.",
                     [p for c in inside for p in parts_of[c["id"]]])

    held, links, shown = {sid: set() for sid in solids}, [], []
    firm: list[tuple] = []  # copies that an interface holds fast to each other
    hinges: list[tuple] = []  # copies with a single screw between them: (one, other, a point, its axis)
    names: set[str] = set()
    for i in joints:
        iid, where = str(i.get("id")), f'Interface "{i.get("id")}"'
        if not _ID.match(iid) or iid in names:
            raise SketchError(f"{where}: ids are lower case letters, digits, _ or -, each used once.")
        names.add(iid)
        if i.get("kind") not in KINDS:
            raise SketchError(f'{where}: kind is one of {", ".join(KINDS)}.')
        pair = i.get("between")
        if not isinstance(pair, (list, tuple)) or len(pair) != 2 or pair[0] == pair[1]:
            raise SketchError(f"{where} is between two different slots.")
        for x in pair:
            if x not in by_id:
                raise SketchError(f'{where} names "{x}", which is not in the sketch.')
        g = _interface(i, where)
        met: list[list[int]] = [[], []]  # which copy of either slot each point lies on, -1 for none
        wrong = [f'{by_id[x].get("name") or x} is divided: name the slot inside it that carries this' for x in pair if x in divided]
        for side, x in enumerate(pair):
            if x in divided:
                continue
            # Named by one point, an open pipe is met at its rim, not in the middle of its bore.
            shape = by_id[x]["shape"]
            rim = float(shape.get("bore") or 0.75 * shape["d"] * (shape["type"] == "pipe")) / 2 if (
                len(g["ends"][side]) == 1 and shape["type"] in ("pipe", "cylinder") and shape.get("d")) else 0.0
            far = far_mesh = 0.0
            for p in g["ends"][side]:
                best = (math.inf, math.inf, -1)
                for k, shape in enumerate(solids[x]):
                    box = boxes[parts_of[x][k]]
                    if np.any(p < box[0] - 50 - REACH) or np.any(p > box[1] + 50 + REACH):
                        continue  # more than 5 cm off: how far exactly does not matter
                    d = max(0.0, _solid_distance(shape, p) - rim)
                    if d >= best[0]:
                        continue
                    kind, at = b.kinds.of(shape)
                    v, t, _ = kind.mesh
                    best = (d, max(0.0, _mesh_distance(v, t, at[:3, :3].T @ (p - at[:3, 3])) - rim), k)
                    if d <= REACH:
                        held[x].add(k)
                met[side].append(best[2] if best[0] <= REACH else -1)
                far, far_mesh = max(far, best[0]), max(far_mesh, best[1])
            if far > REACH or far_mesh > REACH + MESH_SLACK:
                miss = "more than 50" if math.isinf(far) else f"{max(far, far_mesh):.1f}"
                wrong.append(f'{by_id[x].get("name") or x} misses it by {miss} mm')
        if g["room"] is not None and g["room"] < 2 * g["hole"]:
            wrong.append(f'the holes are {g["room"]:.1f} mm apart, too close for {i.get("size")}')
        if met[0] and met[1]:
            fast, single = _holds(i, pair, g, met)
            firm += fast
            hinges += single
        if g["bores"] and all(x in real and len(solids.get(x, [])) == 1 for x in pair):
            both = [real[x].moved(_location(made[x][2][0])) for x in pair]
            blind = [p for p, along in g["bores"] if not any(all(_way_in(x, p, along * s, g["hole"]) for x in both) for s in (1, -1))]
            if blind:
                wrong.append(f'{len(blind)} of {len(g["bores"])} screws cannot be put in: the hole ends inside both parts, '
                             f'at {[round(float(c), 1) + 0.0 for c in blind[0]]}')
        title = f'{by_id[pair[0]].get("name") or pair[0]} ↔ {by_id[pair[1]].get("name") or pair[1]}: {g["text"]}'
        refs = [p for x in pair for p in parts_of.get(x, [])]
        b.note_check(f"joint_{iid}", title, not wrong, "both slots reach it: distance to the solids, and again to their meshes",
                     "; ".join(wrong) or f'Both sides meet within {REACH:g} mm.', refs)
        if not any(x in divided for x in pair):
            links.append(tuple(pair))
        shown.append({"id": iid, "name": i.get("name") or "", "kind": i["kind"], "text": g["text"], "between": list(pair),
                      "carries": i.get("carries") or "", "note": i.get("note") or "", "ok": not wrong,
                      "points": [[round(float(c), 3) for c in p] for p in g["shown"]]})

    loose = [f'{by_id[x].get("name") or x}{f" ({len(solids[x]) - len(k)} of {len(solids[x])})" if k else ""}'
             for x, k in held.items() if len(k) < len(solids[x])] if len(solids) > 1 else []
    b.note_check("held", "Every slot is held by an interface", not loose, "every copy of every slot reached by an interface",
                 f'Nothing holds {", ".join(loose[:20])}.' if loose else f"{len(solids)} slots, {len(joints)} interfaces.",
                 [p for x, k in held.items() for n, p in enumerate(parts_of[x]) if n not in k] if loose else [])
    islands = _islands(list(solids), links)
    b.note_check("together", "It all hangs together", len(islands) == 1, "the slots followed from interface to interface",
                 "One piece." if len(islands) == 1 else "Pieces that no interface joins: "
                 + " | ".join(", ".join(by_id[x].get("name") or x for x in g[:6]) for g in islands[:5]))

    turning = _turning({(x, k) for x in solids for k in range(len(solids[x]))}, firm, hinges, made)
    label = lambda c: f'{by_id[c[0]].get("name") or c[0]}{f" {c[1] + 1}" if len(solids[c[0]]) > 1 else ""}'  # noqa: E731
    b.note_check("locked", "Nothing turns on a single screw", not turning,
                 "the movements the screws leave free, from the axis of every single one",
                 "; ".join(f"{label(x)} can turn against {label(y)}: one screw is all that holds them" for x, y in turning[:12])
                 + ". Give the two a second screw where the part really has its holes, or another interface that locks them; "
                 "turns (what drives or holds it) only where they move against each other in use." if turning
                 else "Every part is held so that it stays as it is.",
                 sorted({parts_of[c[0]][c[1]] for pair in turning for c in pair}))

    total, allowed, absurd, unweighed = 0.0, 0.0, [], []
    out_slots = []
    for s in slots:
        sid = s["id"]
        row = {"id": sid, "name": s.get("name") or sid, "in": s.get("in"), "job": s.get("job") or "",
               "material": s.get("material") or "", "builder": s.get("builder") or "", "state": s.get("state", "sketch"),
               "divided": sid in divided, "parts": parts_of.get(sid, []),
               "proofs": s.get("proofs") or [], "fit_only": s.get("fit_only") or ""}
        if sid in solids:
            kind = b.kinds.of(solids[sid][0])[0]
            box = kind.box(np.eye(4))
            m = s.get("max_mass_g")
            row |= {"count": len(solids[sid]), "size": [round(float(x), 2) for x in box[1] - box[0]],
                    "volume_cm3": round(kind.volume / 1000, 3), "max_mass_g": m}
            if not isinstance(m, (int, float)) or isinstance(m, bool) or not m > 0:
                unweighed.append(row["name"])
            else:
                allowed += m * len(solids[sid])
                if sid in real:
                    row["mass_g"] = m = round(mass_of(s, real[sid]), 3)
                total += m * len(solids[sid])
                if m > HEAVIEST * kind.volume / 1000:
                    absurd.append(f'{row["name"]}: {m:g} g in {kind.volume / 1000:.2f} cm³')
        out_slots.append(row)
    b.note_check("masses", "Every slot has a mass that fits its space", not (absurd or unweighed),
                 "highest mass against the volume of the slot, at the density of the heaviest metal",
                 "; ".join([*(["No max_mass_g: " + ", ".join(unweighed[:20])] if unweighed else []), *absurd[:10]])
                 or f"{total / 1000:.3f} kg at most, all together.")
    limits = sketch.get("limits") or {}
    if limits.get("mass_g"):
        b.note_check("limit_mass", "Together within the mass limit", total <= limits["mass_g"], "sum over all slots and their copies",
                     f'{total / 1000:.3f} kg at most of {limits["mass_g"] / 1000:g} kg.')
    if limits.get("size_mm"):
        most = _vec(limits["size_mm"], 3, "limits.size_mm")
        b.note_check("limit_size", "Within the size limit", bool(np.all(hi - lo <= np.array(most) + 1e-6)), "box round all slots",
                     " × ".join(f"{x:.1f}" for x in hi - lo) + " mm of " + " × ".join(f"{x:g}" for x in most) + " mm.")
    b.extras["sketch"] = {"slots": out_slots, "interfaces": shown, "mass_g": round(total, 3), "allowed_g": round(allowed, 3),
                          "size": [round(float(x), 2) for x in hi - lo], "meshes": meshes, "place": place, "shells": shells}
    return b


def facts(sketch: dict) -> dict:
    """
    The sketch in numbers, for what is reckoned about the whole of it (does it fly straight, does it
    tip, does it float): every slot that is built with its count, its mass (of the real part once
    that is in, else the most it may weigh), where each copy has its centre of mass and its box, in
    the frame of the whole, and the mass and centre of all of it. A slot's own mass is taken as
    spread evenly over its space.
    """
    slots = sketch.get("slots") or []
    divided = {s["in"] for s in slots if s.get("in")}
    out, total, moment = {}, 0.0, np.zeros(3)
    for s in slots:
        if s["id"] in divided or s.get("shape") is None:
            continue
        where = f'Slot "{s["id"]}"'
        solid, _ = _solid(s["shape"], where)
        own = placement(s, where)
        c = np.array([*solid.center(), 1.0])
        places = [m @ own for m in _copies(s, where)]
        centers = [(m @ c)[:3] for m in places]
        boxes = [solid.moved(_location(m)).bounding_box() for m in places]
        mass = float(s.get("mass_g") or s.get("max_mass_g") or 0.0)
        for at in centers:
            total += mass
            moment += mass * at
        out[s["id"]] = {**s, "count": len(places), "mass_g": mass, "volume_mm3": float(solid.volume),
                        "centers": [[float(x) for x in at] for at in centers],
                        "boxes": [[[*map(float, tuple(b.min))], [*map(float, tuple(b.max))]] for b in boxes]}
    return {"title": sketch.get("title") or "", "limits": sketch.get("limits") or {}, "slots": out,
            "interfaces": sketch.get("interfaces") or [], "mass_g": total,
            "center": [float(x) for x in (moment / total if total else moment)]}


def density_of(slot: dict) -> float | None:
    """g/cm³ of what a slot is made of: its own figure (a mix, a bought part), or its material's."""
    d = slot.get("density_g_cm3")
    if isinstance(d, (int, float)) and not isinstance(d, bool) and 0 < d <= HEAVIEST:
        return float(d)
    m = MATERIALS.get(str(slot.get("material") or ""))
    return m.density_g_cm3 if m and m.density_g_cm3 > 0 else None


def mass_of(slot: dict, shape) -> float:
    return kernel.volume(shape) / 1000 * (density_of(slot) or 0.0)


def _within(slot: dict, of: str, by_id: dict) -> bool:
    up = slot.get("in")
    while up:
        if up == of:
            return True
        up = by_id[up].get("in")
    return False


def _islands(ids: list[str], links: list[tuple]) -> list[list[str]]:
    near: dict[str, set] = {x: set() for x in ids}
    for x, y in links:
        near[x].add(y)
        near[y].add(x)
    out, seen = [], set()
    for x in ids:
        if x in seen:
            continue
        todo, piece = [x], []
        while todo:
            y = todo.pop()
            if y in seen:
                continue
            seen.add(y)
            piece.append(y)
            todo += near[y]
        out.append(piece)
    return sorted(out, key=len, reverse=True)


def _apart(b: Bench, boxes: dict, lo: np.ndarray, hi: np.ndarray) -> list[str]:
    """
    Pulled apart: strung out along the longest side, and what lies round others off to the side.
    Returns the parts that lie round others.
    """
    k = int(np.argmax(hi - lo))
    side = 0 if k != 0 else 1
    mid, wide = (lo + hi) / 2, float((hi - lo)[side])
    ids = list(boxes)
    los, his = np.array([boxes[i][0] for i in ids]), np.array([boxes[i][1] for i in ids])
    # What lies wholly inside another's box is under it: the shells step aside to show it.
    under = np.all((los[:, None] >= los[None] - 1e-6) & (his[:, None] <= his[None] + 1e-6), axis=2)
    np.fill_diagonal(under, False)
    for n, pid in enumerate(ids):
        c = (los[n] + his[n]) / 2
        d = np.zeros(3)
        d[k] = (c - mid)[k] * 0.55
        off = c - mid
        off[k] = 0
        if under[:, n].sum() >= 1:
            d[side] -= 1.15 * wide * (1 + 0.6 * int(under[n].sum()))
        elif np.linalg.norm(off) > 0.05 * wide:
            d += off / np.linalg.norm(off) * 0.45 * wide
        size = float(np.linalg.norm(d))
        b.explode(pid, tuple(d) if size > 1e-6 else (0, 0, 1), size)
    return [pid for n, pid in enumerate(ids) if under[:, n].any()]


def summary_of(scene: dict) -> dict:
    """What a run says in one line of JSON: whether the sketch holds, and what does not."""
    s = scene["checks"]["summary"]
    k = scene["sketch"]
    return {
        "title": scene["title"],
        "slots": sum(not x["divided"] for x in k["slots"]),
        "solids": len(scene["parts"]),
        "interfaces": len(k["interfaces"]),
        "mass_g": k["allowed_g"],  # what was agreed, so that a light part is no change of the sketch
        "size_mm": k["size"],
        "checks_passed": s["passed"],
        "checks_failed": s["failed"],
        "failed": [{"title": i.get("title", i["id"]), "detail": i.get("detail", "")[:400]}
                   for i in scene["checks"]["items"] if not i["ok"]][:30],
    }
