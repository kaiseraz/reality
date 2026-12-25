"""
Standard parts, made the way they are made and named the way they are bought: screws, bolts,
nuts and washers to ISO, O-rings, flanges, tubes bent along a path, tube nuts, clamps, valves,
standoffs, rivets, eyebolts. Each one is a History (provebench.history), so the build plan draws
how it is made, and carries its name and material.

    from provebench import standard as S
    bench.add("cap_screw_1", S.socket_screw("M5", 16), at=S.at((0, 0, 6), (0, 0, 1)), group="engine")
    S.fasten(bench, "inj", S.circle_points(40, 12, z=6), (0, 0, 1), size="M5", length=16, grip=12,
             group="engine")

Placement: every part is made about the Z axis. A screw's head sits on z = 0 and its shank
points down -Z; at(origin, axis) puts z = 0 on a surface point and +Z along the surface's outward
normal, so the shank goes into the material. Threads are not modelled: shanks are at their
nominal diameter, which the name says.
"""

from __future__ import annotations

import functools
import math

import numpy as np

from .history import History

# ISO 4762 socket head cap screws: head diameter dk, head height k, socket across flats s, socket depth t.
ISO4762 = {"M3": (5.5, 3.0, 2.5, 1.3), "M4": (7.0, 4.0, 3.0, 2.0), "M5": (8.5, 5.0, 4.0, 2.5),
           "M6": (10.0, 6.0, 5.0, 3.0), "M8": (13.0, 8.0, 6.0, 4.0), "M10": (16.0, 10.0, 8.0, 5.0)}
# ISO 4017 hex head screws: across flats s, head height k.
ISO4017 = {"M3": (5.5, 2.0), "M4": (7.0, 2.8), "M5": (8.0, 3.5), "M6": (10.0, 4.0), "M8": (13.0, 5.3),
           "M10": (16.0, 6.4)}
# ISO 4032 hex nuts: across flats s, height m.
ISO4032 = {"M3": (5.5, 2.4), "M4": (7.0, 3.2), "M5": (8.0, 4.7), "M6": (10.0, 5.2), "M8": (13.0, 6.8),
           "M10": (16.0, 8.4)}
# ISO 7089 plain washers: inner d1, outer d2, thickness h.
ISO7089 = {"M3": (3.2, 7.0, 0.5), "M4": (4.3, 9.0, 0.8), "M5": (5.3, 10.0, 1.0), "M6": (6.4, 12.0, 1.6),
           "M8": (8.4, 16.0, 1.6), "M10": (10.5, 20.0, 2.0)}


def _d(size: str) -> float:
    if size not in ISO4762:
        raise ValueError(f'Unknown thread size "{size}". Sizes: {", ".join(ISO4762)}.')
    return float(size[1:])


def _named(h: History, name: str, material: str) -> History:
    h.name, h.material = name, material
    return h


def _once(make):
    """A bought part is one solid, however often it is asked for: a thousand equal screws are one screw, placed."""
    kept = functools.lru_cache(maxsize=512)(make)

    @functools.wraps(make)
    def get(*args, **kw):
        h = kept(*args, **kw)
        own = History(h.name, h.material)  # steps the caller adds are his own
        own.steps = list(h.steps)
        return own

    return get


def _hexagon(s: float):
    """A hexagon of across-flats s, flats parallel to X."""
    from build123d import RegularPolygon

    return RegularPolygon(s / math.sqrt(3), 6, major_radius=True)


# ── placing ──────────────────────────────────────────────────────────────────


def at(origin=(0, 0, 0), axis=(0, 0, 1), x_dir=None):
    """A Location that puts a part's z = 0 at `origin` with its +Z along `axis`."""
    from build123d import Location, Plane

    z = np.asarray(axis, float)
    z = z / np.linalg.norm(z)
    x = np.asarray(x_dir if x_dir is not None else ((1, 0, 0) if abs(z[0]) < 0.9 else (0, 1, 0)), float)
    x = x - z * (x @ z)
    x = x / np.linalg.norm(x)
    return Location(Plane(origin=tuple(map(float, origin)), x_dir=tuple(x), z_dir=tuple(z)))


def circle_points(diameter: float, n: int, *, z: float = 0.0, center=(0.0, 0.0), start: float = 0.0) -> list:
    """n points evenly on a circle (a bolt circle) in a plane z = const."""
    r = diameter / 2
    return [(center[0] + r * math.cos(math.radians(start + 360 * k / n)),
             center[1] + r * math.sin(math.radians(start + 360 * k / n)), z) for k in range(n)]


def radial_points(radius: float, n: int, z: float, start: float = 0.0) -> list[tuple]:
    """n (point, outward axis) pairs on a cylinder of `radius` at height z: radial screws through a wall."""
    out = []
    for k in range(n):
        a = math.radians(start + 360 * k / n)
        out.append(((radius * math.cos(a), radius * math.sin(a), z), (math.cos(a), math.sin(a), 0.0)))
    return out


# ── fasteners ────────────────────────────────────────────────────────────────


@_once
def socket_screw(size: str, length: float) -> History:
    """ISO 4762 socket head cap screw: head on z = 0..k, shank down to z = -length."""
    from build123d import Circle, Plane

    d = _d(size)
    dk, k, s, t = ISO4762[size]
    h = History()
    h.extrude(Plane.XY * Circle(dk / 2), k, label="Head")
    h.extrude(Plane.XY.offset(k) * _hexagon(s), -t, cut=True, label=f"Hex socket {s:g} mm")
    h.extrude(Plane.XY * Circle(d / 2), -length, label=f"Shank Ø{d:g} × {length:g}")
    return _named(h, f"Socket head cap screw ISO 4762 {size}×{length:g}", "stainless")


@_once
def hex_bolt(size: str, length: float) -> History:
    """ISO 4017 hex head screw: head on z = 0..k, shank down to z = -length."""
    from build123d import Circle, Plane

    d = _d(size)
    s, k = ISO4017[size]
    h = History()
    h.extrude(Plane.XY * _hexagon(s), k, label=f"Hex head {s:g} mm across flats")
    h.extrude(Plane.XY * Circle(d / 2), -length, label=f"Shank Ø{d:g} × {length:g}")
    return _named(h, f"Hex head screw ISO 4017 {size}×{length:g}", "stainless")


@_once
def hex_nut(size: str) -> History:
    """ISO 4032 hex nut on z = 0..m."""
    from build123d import Circle, Plane

    d = _d(size)
    s, m = ISO4032[size]
    h = History()
    h.extrude(Plane.XY * _hexagon(s), m, label=f"Hex bar {s:g} mm across flats")
    h.extrude(Plane.XY * Circle(d / 2), m, cut=True, label=f"Bore Ø{d:g}")
    return _named(h, f"Hex nut ISO 4032 {size}", "stainless")


@_once
def washer(size: str) -> History:
    """ISO 7089 plain washer on z = 0..h."""
    from build123d import Circle, Plane

    d1, d2, t = ISO7089[size]
    h = History()
    h.extrude(Plane.XY * Circle(d2 / 2), t, label=f"Disc Ø{d2:g} × {t:g}")
    h.extrude(Plane.XY * Circle(d1 / 2), t, cut=True, label=f"Hole Ø{d1:g}")
    return _named(h, f"Washer ISO 7089 {size}", "stainless")


@_once
def rivet(d: float, length: float) -> History:
    """A dome head rivet: dome on z = 0.., shank down to z = -length."""
    from build123d import Axis, Circle, Plane, Polyline, make_face, revolve

    h = History()
    # The dome ends in a small flat, so its mesh has no pole and closes.
    dome = [(math.cos(a) * d, math.sin(a) * d * 0.6) for a in np.linspace(0, math.radians(75), 6)]
    sketch = make_face(Plane.XZ * Polyline((0, 0), *dome, (0, dome[-1][1]), close=True))
    h.add(revolve(sketch, Axis.Z), label=f"Dome head Ø{2 * d:g}", sketch=sketch)
    h.extrude(Plane.XY * Circle(d / 2), -length, label=f"Shank Ø{d:g} × {length:g}")
    return _named(h, f"Dome head rivet Ø{d:g}×{length:g}", "aluminium")


@_once
def eyebolt(size: str) -> History:
    """DIN 580 style lifting eye: ring above z = 0, shank down."""
    from build123d import Circle, Plane, Pos, Rot, Torus

    d = _d(size)
    ring_r, wire = 2.2 * d, 0.9 * d
    h = History()
    h.extrude(Plane.XY * Circle(1.6 * d), wire, label="Collar")
    h.add(Pos(0, 0, wire + ring_r) * Rot(90, 0, 0) * Torus(ring_r, wire / 2), label="Eye")
    h.extrude(Plane.XY * Circle(d / 2), -2.5 * d, label=f"Shank {size}")
    return _named(h, f"Eyebolt {size}", "stainless")


@_once
def standoff(size: str, length: float, s: float | None = None) -> History:
    """A hex standoff, threaded through: z = 0..length."""
    from build123d import Circle, Plane

    d = _d(size)
    s = s or ISO4032[size][0]
    h = History()
    h.extrude(Plane.XY * _hexagon(s), length, label=f"Hex bar {s:g} AF")
    h.extrude(Plane.XY * Circle(d / 2), length, cut=True, label=f"Through bore {size}")
    return _named(h, f"Hex standoff {size}×{length:g}", "brass")


def fasten(bench, prefix: str, points: list, axis=(0, 0, 1), *, size: str = "M5", length: float = 16,
           grip: float | None = None, washers: bool = True, kind: str = "socket", group: str = "main",
           order: int = 0, explode: float = 30.0, axes: list | None = None) -> list[str]:
    """
    Screws at points on a surface, heads out along `axis` (or one axis per point in `axes`), each
    with a washer under the head; with `grip` (the thickness clamped), a washer and nut under it.
    Every one moves out along its axis in the exploded view. Returns the part ids.
    """
    ids = []
    w_t = ISO7089[size][2] if washers else 0.0
    for i, p in enumerate(points, 1):
        ax = np.asarray(axes[i - 1] if axes else axis, float)
        ax = ax / np.linalg.norm(ax)
        p = np.asarray(p, float)
        if washers:
            wid = f"{prefix}_washer_{i}"
            bench.add(wid, washer(size), at=at(p, ax), group=group)
            bench.explode(wid, tuple(ax), explode * 0.7, order=order)
            ids.append(wid)
        sid = f"{prefix}_screw_{i}"
        part = socket_screw(size, length) if kind == "socket" else hex_bolt(size, length)
        bench.add(sid, part, at=at(p + ax * w_t, ax), group=group)
        bench.explode(sid, tuple(ax), explode, order=order)
        ids.append(sid)
        if grip is not None:
            under = p - ax * grip
            if washers:
                wid = f"{prefix}_nut_washer_{i}"
                bench.add(wid, washer(size), at=at(under, -ax), group=group)
                bench.explode(wid, tuple(-ax), explode * 0.7, order=order)
                ids.append(wid)
            nid = f"{prefix}_nut_{i}"
            bench.add(nid, hex_nut(size), at=at(under - ax * w_t, -ax), group=group)
            bench.explode(nid, tuple(-ax), explode, order=order)
            ids.append(nid)
    return ids


# ── seals, flanges, tubes ────────────────────────────────────────────────────


@_once
def o_ring(inner_d: float, cs: float) -> History:
    """An O-ring (ISO 3601 sizes are inner diameter × cross-section), lying on z = 0."""
    from build123d import Axis, Circle, Plane, Pos, revolve

    h = History()
    sketch = Pos(inner_d / 2 + cs / 2, 0, 0) * (Plane.XZ * Circle(cs / 2))
    h.add(revolve(sketch, Axis.Z), label=f"Cross-section Ø{cs:g} revolved", sketch=sketch)
    return _named(h, f"O-ring {inner_d:g}×{cs:g}", "rubber")


def flange(od: float, bore: float, thickness: float, bolt_circle: float, holes: int, hole_d: float,
           *, groove: tuple | None = None, name: str = "Flange", material: str = "aluminium") -> History:
    """A ring flange on z = 0..thickness: blank, bore, bolt holes, and an O-ring groove (inner d, width, depth)."""
    from build123d import Circle, Plane, Pos

    h = History()
    h.extrude(Plane.XY * Circle(od / 2), thickness, label=f"Disc Ø{od:g} × {thickness:g}")
    h.extrude(Plane.XY * Circle(bore / 2), thickness, cut=True, label=f"Bore Ø{bore:g}")
    pts = circle_points(bolt_circle, holes, start=180 / holes)
    sketch = Plane.XY * _sum([Pos(x, y) * Circle(hole_d / 2) for x, y, _ in pts])
    h.extrude(sketch, thickness, cut=True, label=f"{holes} holes Ø{hole_d:g} on Ø{bolt_circle:g}")
    if groove:
        gi, gw, gd = groove
        ring = Plane.XY.offset(thickness) * (Circle(gi / 2 + gw) - Circle(gi / 2))
        h.extrude(ring, -gd, cut=True, label=f"O-ring groove {gw:g} × {gd:g}")
    return _named(h, name, material)


def tube(points: list, od: float, wall: float, bend_radius: float | None = None, *, name: str = "Tube",
         material: str = "stainless") -> History:
    """A tube bent along a polyline (corners rounded to bend_radius, default 3 × od), in place."""
    from build123d import Circle, FilletPolyline, Plane, Polyline, sweep

    pts = [tuple(map(float, p)) for p in points]
    r = bend_radius or 3 * od
    path = FilletPolyline(*pts, radius=r) if len(pts) > 2 else Polyline(*pts)
    d0 = np.subtract(pts[1], pts[0])
    plane = Plane(origin=pts[0], z_dir=tuple(d0 / np.linalg.norm(d0)))
    sketch = plane * (Circle(od / 2) - Circle(od / 2 - wall))
    h = History()
    length = sum(float(np.linalg.norm(np.subtract(b, a))) for a, b in zip(pts, pts[1:]))
    h.add(sweep(sketch, path=path), label=f"Tube Ø{od:g}×{wall:g} bent along its path"
          + (f" ({len(pts) - 2} bends, R{r:g})" if len(pts) > 2 else f", {length:.0f} mm"), sketch=sketch)
    return _named(h, name, material)


@_once
def tube_nut(tube_od: float) -> History:
    """A tube nut (AN/JIC style) on z = 0..length."""
    from build123d import Circle, Plane

    s = round(tube_od * 1.9 + 4)
    L = tube_od * 1.4 + 4
    h = History()
    h.extrude(Plane.XY * _hexagon(s), L * 0.6, label=f"Hex {s:g} AF")
    h.extrude(Plane.XY.offset(L * 0.6) * Circle(s / 2 * 0.95), L * 0.4, label="Threaded collar")
    h.extrude(Plane.XY * Circle(tube_od / 2 + 0.2), L, cut=True, label=f"Bore for Ø{tube_od:g} tube")
    return _named(h, f"Tube nut for Ø{tube_od:g} tube", "stainless")


@_once
def clamp(tube_od: float, width: float = 10.0, t: float = 1.2, hole: float = 5.3) -> History:
    """A P-clip: a band around the tube and a tab with a hole, tube along Z, tab towards -X."""
    from build123d import Box, Circle, Plane, Pos

    ro = tube_od / 2 + t
    h = History()
    h.extrude(Plane.XY * Circle(ro), width, label="Band blank")
    h.extrude(Plane.XY * Circle(tube_od / 2), width, cut=True, label=f"Bore Ø{tube_od:g}")
    h.add(Pos(-ro - 6, 0, width / 2) * Box(14, t * 2, width), label="Tab")
    h.cut(Pos(-ro - 8, 0, width / 2) * Box(hole, 10, hole), label=f"Hole {hole:g}")
    return _named(h, f"P-clip for Ø{tube_od:g} tube", "stainless")


@_once
def ball_valve(port: float, length: float, *, name: str | None = None, material: str = "stainless") -> History:
    """A two-way ball valve along X centred on the origin: body, bore, end ports, stem boss, stem."""
    from build123d import Box, Circle, Cylinder, Plane, Pos, Rot

    body = port * 2.4
    h = History()
    h.add(Box(length * 0.6, body, body), label="Body block")
    h.add(Rot(90, 0, 0) * Cylinder(body * 0.62, body), label="Ball housing")
    yz = Plane.YZ
    h.extrude(yz.offset(length * 0.3) * _hexagon(port * 2.0), length * 0.2, label="Outlet port, hex")
    h.extrude(yz.offset(-length * 0.3) * _hexagon(port * 2.0), -length * 0.2, label="Inlet port, hex")
    h.extrude(yz.offset(-length / 2) * Circle(port / 2), length, cut=True, label=f"Bore Ø{port:g}")
    h.extrude(Plane.XY.offset(body / 2) * Circle(port * 0.6), port * 1.2, label="Stem boss")
    h.add(Pos(length * 0.2, 0, body / 2 + port * 1.4) * Box(length * 0.6, port * 0.6, port * 0.4), label="Actuator handle")
    return _named(h, name or f"Ball valve, {port:g} mm bore", material)


@_once
def check_valve(port: float, length: float) -> History:
    """An inline check valve along X: hex body, two threaded ends, bore."""
    from build123d import Circle, Plane

    h = History()
    h.extrude(Plane.YZ.offset(-length * 0.25) * _hexagon(port * 2.6), length * 0.5, label="Hex body")
    h.extrude(Plane.YZ.offset(length * 0.25) * Circle(port * 0.95), length * 0.25, label="Outlet thread")
    h.extrude(Plane.YZ.offset(-length * 0.25) * Circle(port * 0.95), -length * 0.25, label="Inlet thread")
    h.extrude(Plane.YZ.offset(-length / 2) * Circle(port / 2), length, cut=True, label=f"Bore Ø{port:g}")
    return _named(h, f"Check valve, {port:g} mm bore", "stainless")


@_once
def regulator(port: float) -> History:
    """A pressure regulator: body block, bonnet, ports along X."""
    from build123d import Box, Circle, Plane

    h = History()
    h.add(Box(port * 5, port * 4, port * 4), label="Body block")
    h.extrude(Plane.XY.offset(port * 2) * Circle(port * 1.8), port * 3.5, label="Spring bonnet")
    h.extrude(Plane.XY.offset(port * 5.5) * _hexagon(port * 1.4), port * 1.2, label="Adjuster")
    h.extrude(Plane.YZ.offset(port * 2.5) * Circle(port * 0.9), port * 1.5, label="Outlet port")
    h.extrude(Plane.YZ.offset(-port * 2.5) * Circle(port * 0.9), -port * 1.5, label="Inlet port")
    h.extrude(Plane.YZ.offset(-port * 4) * Circle(port * 0.35), port * 8, cut=True, label="Flow bore")
    return _named(h, f"Pressure regulator, {port:g} mm ports", "brass")


@_once
def pressure_sensor(port: float = 6.0) -> History:
    """A pressure transducer on z = 0 upwards: port, hex, body, connector."""
    from build123d import Circle, Plane

    h = History()
    h.extrude(Plane.XY * Circle(port / 2 + 1), port, label="Threaded port")
    h.extrude(Plane.XY.offset(port) * _hexagon(port * 3), port * 1.2, label="Hex")
    h.extrude(Plane.XY.offset(port * 2.2) * Circle(port * 1.4), port * 4, label="Body")
    h.extrude(Plane.XY.offset(port * 6.2) * Circle(port), port * 1.5, label="Connector")
    return _named(h, "Pressure transducer", "stainless")


def _sum(items):
    """Shapes joined in one operation (one by one takes minutes for hundreds of holes)."""
    return items[0] + list(items[1:]) if len(items) > 1 else items[0]
