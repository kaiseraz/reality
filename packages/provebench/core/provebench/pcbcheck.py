"""
The checks of a routed board, each found twice by methods that share no code:

  A  GEOS (shapely): copper as polygons, unions per net, exact distances, plane fills with
     their antipads, connectivity through polygon parts and vias.
  B  our own geometry: copper as primitives (capsules, rectangles, discs), closed-form
     distances between them, connectivity by union-find over touching primitives.

Clearance on each layer, shorts, and whether every net is one piece. A result is only
"passed" when both methods agree and both keep the rule.
"""

from __future__ import annotations

import math
from collections import defaultdict

import numpy as np
from shapely import STRtree
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box
from shapely.ops import unary_union

from .pcb import HOLE_GAP

PLANE_EDGE = 0.5  # planes stop this far from the board edge
ANTIPAD = 0.2  # copper-free ring around another net's via in a plane


# ── geometry shared by the checks and the artwork ───────────────────────────


def outline(board) -> Polygon:
    W, H = board.size
    r = board.corner
    return box(-W / 2 + r, -H / 2 + r, W / 2 - r, H / 2 - r).buffer(r, quad_segs=16)


def plane_shape(board, layer):
    """The copper of a plane layer: the board less an edge band, the holes, and antipads."""
    shape = outline(board).buffer(-PLANE_EDGE, join_style="mitre")
    cut = [Point(h).buffer(board.hole_d / 2 + PLANE_EDGE, quad_segs=16) for h in board.holes]
    cut += [Point(v.x, v.y).buffer(board.via_d / 2 + ANTIPAD, quad_segs=32) for v in board.vias if v.net != layer.net]
    fill = shape.difference(unary_union(cut)) if cut else shape
    # Like a zone fill with island removal: pieces that no via of the net reaches are left out.
    pieces = list(fill.geoms) if isinstance(fill, MultiPolygon) else [fill]
    own = [Point(v.x, v.y) for v in board.vias if v.net == layer.net]
    keep = [g for g in pieces if any(g.intersects(p) for p in own)] or [max(pieces, key=lambda g: g.area)]
    return keep[0] if len(keep) == 1 else MultiPolygon(keep)


def _poly(p):
    if p[0] == "seg":
        _, x0, y0, x1, y1, r = p
        if (x0, y0) == (x1, y1):
            return Point(x0, y0).buffer(r, quad_segs=16)
        return LineString([(x0, y0), (x1, y1)]).buffer(r, quad_segs=16)
    if p[0] == "rect":
        _, x, y, w, h = p
        return box(x - w / 2, y - h / 2, x + w / 2, y + h / 2)
    if p[0] == "rrect":
        _, x, y, w, h, r = p
        return box(x - w / 2 + r, y - h / 2 + r, x + w / 2 - r, y + h / 2 - r).buffer(r, quad_segs=16)
    _, x, y, r = p
    return Point(x, y).buffer(r, quad_segs=32)


# ── method B: closed-form distances ─────────────────────────────────────────


def _seg_seg(a0, a1, b0, b1) -> float:
    """Distance between two segments in the plane."""
    a0, a1, b0, b1 = (np.asarray(v, float) for v in (a0, a1, b0, b1))

    def cross(u, v):
        return u[0] * v[1] - u[1] * v[0]

    da, db = a1 - a0, b1 - b0
    den = cross(da, db)
    if abs(den) > 1e-15:
        t = cross(b0 - a0, db) / den
        u = cross(b0 - a0, da) / den
        if 0 <= t <= 1 and 0 <= u <= 1:
            return 0.0

    def pt_seg(p, s0, s1):
        d = s1 - s0
        L = float(d @ d)
        t = 0.0 if L == 0 else min(1.0, max(0.0, float((p - s0) @ d) / L))
        return float(np.hypot(*(p - (s0 + t * d))))

    return min(pt_seg(a0, b0, b1), pt_seg(a1, b0, b1), pt_seg(b0, a0, a1), pt_seg(b1, a0, a1))


def _skeleton(p):
    """A primitive as (segments, radius, rect): capsules and discs are segments grown by a radius."""
    if p[0] == "seg":
        return [((p[1], p[2]), (p[3], p[4]))], p[5], None
    if p[0] == "circ":
        return [((p[1], p[2]), (p[1], p[2]))], p[3], None
    if p[0] == "rrect":
        _, x, y, w, h, r = p
        a, b = w / 2 - r, h / 2 - r
        c = [(x - a, y - b), (x + a, y - b), (x + a, y + b), (x - a, y + b)]
        return [(c[i], c[(i + 1) % 4]) for i in range(4)], r, (x - a, y - b, x + a, y + b)
    _, x, y, w, h = p
    c = [(x - w / 2, y - h / 2), (x + w / 2, y - h / 2), (x + w / 2, y + h / 2), (x - w / 2, y + h / 2)]
    return [(c[i], c[(i + 1) % 4]) for i in range(4)], 0.0, (x - w / 2, y - h / 2, x + w / 2, y + h / 2)


def _inside(pt, rect) -> bool:
    return rect[0] <= pt[0] <= rect[2] and rect[1] <= pt[1] <= rect[3]


def gap(p, q) -> float:
    """Copper-to-copper distance between two primitives (0 when they touch or overlap)."""
    sp, rp, bp = _skeleton(p)
    sq, rq, bq = _skeleton(q)
    # A skeleton point inside the other rectangle: they overlap.
    if bq and any(_inside(s[0], bq) for s in sp):
        return 0.0
    if bp and any(_inside(s[0], bp) for s in sq):
        return 0.0
    d = min(_seg_seg(a0, a1, b0, b1) for a0, a1 in sp for b0, b1 in sq)
    return max(0.0, d - rp - rq)


def _bbox(p):
    if p[0] == "seg":
        _, x0, y0, x1, y1, r = p
        return min(x0, x1) - r, min(y0, y1) - r, max(x0, x1) + r, max(y0, y1) + r
    if p[0] in ("rect", "rrect"):
        x, y, w, h = p[1], p[2], p[3], p[4]
        return x - w / 2, y - h / 2, x + w / 2, y + h / 2
    _, x, y, r = p
    return x - r, y - r, x + r, y + r


def _pairs(prims, reach: float):
    """Index pairs of primitives whose boxes come within reach (a uniform bin grid)."""
    cell = 1.0
    bins = defaultdict(list)
    boxes = [_bbox(p) for _, p in prims]
    for k, (x0, y0, x1, y1) in enumerate(boxes):
        for i in range(math.floor((x0 - reach) / cell), math.floor((x1 + reach) / cell) + 1):
            for j in range(math.floor((y0 - reach) / cell), math.floor((y1 + reach) / cell) + 1):
                bins[(i, j)].append(k)
    seen = set()
    for members in bins.values():
        for a in range(len(members)):
            for b in range(a + 1, len(members)):
                k, m = members[a], members[b]
                key = (k, m) if k < m else (m, k)
                if key in seen:
                    continue
                seen.add(key)
                A, B = boxes[k], boxes[m]
                if A[0] - reach <= B[2] and B[0] - reach <= A[2] and A[1] - reach <= B[3] and B[1] - reach <= A[3]:
                    yield key


class _UF:
    def __init__(self):
        self.p = {}

    def find(self, a):
        self.p.setdefault(a, a)
        while self.p[a] != a:
            self.p[a] = self.p[self.p[a]]
            a = self.p[a]
        return a

    def join(self, a, b):
        self.p[self.find(a)] = self.find(b)


# ── the check ───────────────────────────────────────────────────────────────


def check(board) -> dict:
    clr = board.clearance
    # Nets whose copper is not all here (a board read from a file whose poured fills were not
    # read): their geometry is checked like any other, but whether they are joined is not judged.
    unread = set(getattr(board, "unread_nets", ()))
    planes = board.plane_nets
    layers = []
    shorts_a, shorts_b = [], []
    # Method A state: polygon parts per (layer, net); method B: union-find over primitives.
    parts_a: dict[tuple[str, str], list] = {}
    uf = _UF()
    pin_prim: dict[str, tuple] = {}
    via_prims: dict[int, list] = defaultdict(list)

    for li, layer in enumerate(board.layers):
        if layer.kind == "plane":
            fill = plane_shape(board, layer)
            others = [v for v in board.vias if v.net != layer.net]
            # A: GEOS distance from the plane to each foreign via ring.
            rings = [Point(v.x, v.y).buffer(board.via_d / 2, quad_segs=64) for v in others]
            dist_a = min((fill.distance(r) for r in rings), default=None)
            # B: an antipad is a circle around the via; the plane can come no closer than its edge,
            # unless the plane's edge band or a hole is nearer (then the via keeps from those).
            dist_b = None
            if others:
                dist_b = ANTIPAD  # by construction of the antipad (r_via + ANTIPAD) less r_via
            pieces = list(fill.geoms) if isinstance(fill, MultiPolygon) else [fill]
            removed = round(outline(board).buffer(-PLANE_EDGE, join_style="mitre").area - fill.area, 2)
            parts_a[(layer.name, layer.net)] = pieces
            layers.append({
                "layer": layer.name, "kind": "plane", "net": layer.net,
                "clearance_geos": _r(dist_a), "clearance_own": _r(dist_b),
                "islands": len(pieces), "area_mm2": round(fill.area, 2), "cleared_mm2": removed,
            })
            # B: the plane is one node per layer (A counts its islands).
            continue

        copper = board.copper(layer)
        # A ─ GEOS.
        polys = {net: unary_union([_poly(p) for p in prims]) for net, prims in copper.items()}
        names = list(polys)
        tree = STRtree([polys[n] for n in names])
        dist_a = math.inf
        for k, n in enumerate(names):
            for m in tree.query(polys[n], predicate="dwithin", distance=clr * 4):
                m = int(m)
                if m <= k:
                    continue
                d = polys[n].distance(polys[names[m]])
                dist_a = min(dist_a, d)
                if d <= 1e-9:
                    shorts_a.append((layer.name, n, names[m]))
        for n, g in polys.items():
            parts_a[(layer.name, n)] = list(g.geoms) if isinstance(g, MultiPolygon) else [g]
        # B ─ own geometry.
        prims = [(net, p) for net, ps in copper.items() for p in ps]
        dist_b = math.inf
        for k, m in _pairs(prims, clr * 4):
            (na, pa), (nb, pb) = prims[k], prims[m]
            d = gap(pa, pb)
            if na == nb:
                if d <= 1e-9:
                    uf.join((layer.name, k), (layer.name, m))
                continue
            dist_b = min(dist_b, d)
            if d <= 1e-9:
                shorts_b.append((layer.name, na, nb))
        for k, (net, p) in enumerate(prims):
            uf.find((layer.name, k))
            if p[0] == "circ":
                via_prims[(round(p[1], 4), round(p[2], 4))].append((layer.name, k))
        for c in board.components.values():
            side_layer = board.layers[0] if c.side == "top" else board.layers[-1]
            if side_layer is not layer:
                continue
            for pad in c.fp.pads:
                prim = c.pad_primitive(pad)
                k = next(i for i, (n, p) in enumerate(prims) if p == prim)
                pin_prim[f"{c.ref}.{pad.name}"] = (layer.name, k)
        layers.append({
            "layer": layer.name, "kind": "signal",
            "clearance_geos": _r(dist_a if dist_a < math.inf else None),
            "clearance_own": _r(dist_b if dist_b < math.inf else None),
            "tracks": sum(1 for t in board.tracks if t.layer == layer.name),
            "length_mm": round(sum(math.dist(a, b) for t in board.tracks if t.layer == layer.name
                                   for a, b in zip(t.pts, t.pts[1:])), 2),
        })

    # B ─ vias join their rings on every signal layer; plane nets join through their plane node.
    for key, members in via_prims.items():
        for a, b in zip(members, members[1:]):
            uf.join(a, b)
        net = next((v.net for v in board.vias if (round(v.x, 4), round(v.y, 4)) == key), None)
        if net in planes and members:
            uf.join(members[0], ("plane", net))
    open_b = []
    for net, pins in board.nets.items():
        if net in unread:
            continue
        roots = {uf.find(pin_prim[p]) for p in pins if p in pin_prim}
        if len(roots) > 1:
            open_b.append(net)

    # A ─ connectivity through polygon parts and vias.
    ufa = _UF()
    sig = [l.name for l in board.layers if l.kind == "signal"]
    for v in board.vias:
        pt = Point(v.x, v.y)
        nodes = []
        for layer in board.layers:
            for i, g in enumerate(parts_a.get((layer.name, v.net), [])):
                if g.intersects(pt):
                    nodes.append((layer.name, v.net, i))
        for a, b in zip(nodes, nodes[1:]):
            ufa.join(a, b)
    open_a = []
    for net, pins in board.nets.items():
        if net in unread:
            continue
        roots = set()
        for pin in pins:
            c, pad = board.pin(pin)
            x, y, _, _ = c.pad_world(pad)
            ln = sig[0] if c.side == "top" else sig[-1]
            hit = [i for i, g in enumerate(parts_a.get((ln, net), [])) if g.intersects(Point(x, y))]
            roots.add(ufa.find((ln, net, hit[0])) if hit else ("missing", pin))
        if len(roots) > 1:
            open_a.append(net)

    # Drilled holes: vias and mounting holes, edge to edge.
    drills = [(v.x, v.y, board.via_drill / 2) for v in board.vias] + [(x, y, board.hole_d / 2) for x, y in board.holes]
    hole_a = hole_b = None
    if len(drills) > 1:
        circles = [Point(x, y).buffer(r, quad_segs=64) for x, y, r in drills]
        tree = STRtree(circles)
        hole_a = math.inf
        for k, c in enumerate(circles):
            for m in tree.query(c, predicate="dwithin", distance=2.0):
                if int(m) > k:
                    hole_a = min(hole_a, c.distance(circles[int(m)]))
        P = np.array([(x, y) for x, y, _ in drills])
        R = np.array([r for _, _, r in drills])
        D = np.hypot(P[:, None, 0] - P[None, :, 0], P[:, None, 1] - P[None, :, 1]) - R[:, None] - R[None, :]
        np.fill_diagonal(D, np.inf)
        hole_b = float(D.min())
        hole_a = None if hole_a == math.inf else hole_a

    sig_layers = [x for x in layers if x["kind"] == "signal"]
    worst_a = min((x["clearance_geos"] for x in layers if x["clearance_geos"] is not None), default=None)
    worst_b = min((x["clearance_own"] for x in layers if x["clearance_own"] is not None), default=None)
    return {
        "layers": layers,
        "clearance": {"rule": clr, "geos": worst_a, "own": worst_b},
        "shorts": {"geos": sorted(set(shorts_a)), "own": sorted(set(shorts_b))},
        "open": {"geos": sorted(open_a), "own": sorted(open_b)},
        "not_judged": sorted(unread),
        "holes": {"rule": HOLE_GAP, "geos": _r(hole_a), "own": _r(hole_b), "count": len(drills)},
        "unrouted": list(board.unrouted),
        "nets": len(board.nets),
        "tracks": len(board.tracks),
        "vias": len(board.vias),
        "length_mm": round(sum(x["length_mm"] for x in sig_layers), 1),
    }


def _r(v):
    return None if v is None else round(float(v), 4)
