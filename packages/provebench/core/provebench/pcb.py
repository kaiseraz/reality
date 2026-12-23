"""
Circuit boards: a layer stack, footprints, placement, routing, planes, and checks.

A Board is a rectangular multilayer PCB on the bench. Components are placed from footprints
(QFN, passives, crystals, connectors); nets connect their pins. route() lays the signal nets
on a grid with a maze router (A*, through vias between signal layers) and drops each plane
net's pins to its plane with a via. build() puts the board in 3D, one part per layer of the
stack (so the viewer can fan the stack out) and one per component, writes artwork per layer,
and checks the result:

  * every net is connected and no two nets touch, found twice: on GEOS polygons (shapely)
    and on the router's own grid;
  * the smallest clearance between copper of different nets on each layer, measured twice:
    with GEOS and with our own segment geometry, and held against the rule;
  * board size, thickness and holes as labels, measured on the B-rep and on the mesh.

It also writes the board for KiCad (footprints, tracks, vias, plane zones).
"""

from __future__ import annotations

import heapq
import math
from dataclasses import dataclass, field

import numpy as np

from .bench import Bench

# ── stack ────────────────────────────────────────────────────────────────────


@dataclass
class Layer:
    name: str
    kind: str  # signal or plane
    copper: float  # mm
    below: float  # dielectric under it, mm
    net: str = ""  # the net of a plane
    color: str = "#1d4d4a"  # the dielectric, as the viewer shows the layer
    ink: str = "#4fb8a8"  # the copper on it
    kicad: str = ""


def eight_layer(planes: dict[str, str] | None = None) -> list[Layer]:
    """1.6 mm, 8 copper layers: signal, GND, signal, power, power, signal, GND, signal."""
    planes = planes or {"L2": "GND", "L4": "3V3", "L5": "1V8", "L7": "GND"}
    spec = [
        ("L1", 0.035, 0.100, "#1a4a46", "#d9a441", "F.Cu"),
        ("L2", 0.0175, 0.250, "#123c44", "#3fb3a2", "In1.Cu"),
        ("L3", 0.0175, 0.200, "#14354a", "#4aa3d8", "In2.Cu"),
        ("L4", 0.0175, 0.325, "#2c3a22", "#a7c45a", "In3.Cu"),
        ("L5", 0.0175, 0.200, "#2a2a4c", "#8f86e6", "In4.Cu"),
        ("L6", 0.0175, 0.250, "#163a3f", "#53c2c8", "In5.Cu"),
        ("L7", 0.0175, 0.100, "#22324c", "#6d9eea", "In6.Cu"),
        ("L8", 0.035, 0.0, "#183858", "#d9a441", "B.Cu"),
    ]
    out = []
    for name, cu, below, color, ink, kicad in spec:
        kind = "plane" if name in planes else "signal"
        out.append(Layer(name, kind, cu, below, planes.get(name, ""), color, ink, kicad))
    return out


# ── footprints ───────────────────────────────────────────────────────────────


@dataclass
class Pad:
    name: str
    x: float  # in the footprint
    y: float
    w: float
    h: float
    # How far the corners are rounded, in mm: 0 is a sharp rectangle, half the shorter side a
    # full round pad. Copper reaches to the rounding, not into the corners of a square.
    corner: float = 0.0


@dataclass
class Footprint:
    kind: str
    body: tuple  # length x, width y, height z
    pads: list[Pad]
    name: str = ""
    color: str = "#26282e"
    lead: str = "tin"  # tin or gold: how the pads look


def qfn(pins: int, pitch: float = 0.5, size: float = 7.0, height: float = 0.85, ep: float | None = None,
        pad_len: float = 0.8, pad_w: float = 0.25) -> Footprint:
    """A QFN: pins/4 per side, counted counter-clockwise from the top of the left side; an exposed pad EP."""
    n = pins // 4
    span = (n - 1) * pitch
    pads = []
    off = size / 2 - pad_len / 2 + 0.3
    for i in range(n):  # left, top to bottom
        pads.append(Pad(str(1 + i), -off, span / 2 - i * pitch, pad_len, pad_w))
    for i in range(n):  # bottom, left to right
        pads.append(Pad(str(1 + n + i), -span / 2 + i * pitch, -off, pad_w, pad_len))
    for i in range(n):  # right, bottom to top
        pads.append(Pad(str(1 + 2 * n + i), off, -span / 2 + i * pitch, pad_len, pad_w))
    for i in range(n):  # top, right to left
        pads.append(Pad(str(1 + 3 * n + i), span / 2 - i * pitch, off, pad_w, pad_len))
    e = ep if ep is not None else round(size * 0.55 * 4) / 4
    if e:
        pads.append(Pad("EP", 0, 0, e, e))
    return Footprint("qfn", (size, size, height), pads, f"QFN-{pins}")


def passive(size: str = "0402", height: float | None = None, color: str = "#b9a27a") -> Footprint:
    """A two-pad chip part: 0402, 0603, 0805."""
    dims = {"0402": (1.0, 0.5, 0.5, 0.6, 0.5), "0603": (1.6, 0.8, 0.75, 0.9, 0.8), "0805": (2.0, 1.25, 1.0, 1.0, 1.3)}
    L, W, pitch, pw, ph = dims[size]
    h = height if height is not None else W * 0.7
    return Footprint("chip", (L, W, h), [Pad("1", -pitch, 0, pw, ph), Pad("2", pitch, 0, pw, ph)], size, color)


def crystal(size=(3.2, 2.5)) -> Footprint:
    L, W = size
    px, py = L / 2 - 0.55, W / 2 - 0.45
    pads = [Pad("1", -px, -py, 1.0, 0.75), Pad("2", px, -py, 1.0, 0.75), Pad("3", px, py, 1.0, 0.75),
            Pad("4", -px, py, 1.0, 0.75)]
    return Footprint("crystal", (L, W, 0.8), pads, "XTAL-3225", "#c9ccd2")


def connector(pins: int, pitch: float = 0.5, rows: int = 2) -> Footprint:
    """A board-to-board connector: pins in two rows along x, odd pins in the lower row."""
    per = pins // rows
    span = (per - 1) * pitch
    pads = []
    for i in range(pins):
        col, row = i // rows, i % rows
        pads.append(Pad(str(i + 1), -span / 2 + col * pitch, (-1 if row == 0 else 1) * 1.6, 0.25, 0.9))
    return Footprint("connector", (span + 2.4, 2.6, 1.2), pads, f"B2B-{pins}", "#e8e2d4", "gold")


# ── placed components and nets ───────────────────────────────────────────────


@dataclass
class Component:
    ref: str
    fp: Footprint
    at: tuple
    rot: float
    side: str  # top or bottom
    value: str = ""
    mark: str = ""  # laser marking on the package, lines split by "\n"; default: the value

    def pad_primitive(self, pad: Pad):
        """
        The pad as a piece of copper: a disc when it is fully round, a rounded rectangle when its
        corners are, else a plain rectangle.
        """
        x, y, w, h = self.pad_world(pad)
        r = min(float(pad.corner), min(w, h) / 2)
        if r <= 1e-9:
            return ("rect", x, y, w, h)
        if abs(w - h) < 1e-9 and r >= w / 2 - 1e-9:
            return ("circ", x, y, w / 2)
        return ("rrect", x, y, w, h, round(r, 6))

    def pad_world(self, pad: Pad) -> tuple[float, float, float, float]:
        """Centre and size of a pad on the board (bottom-side parts are mirrored in x)."""
        x, y, w, h = pad.x, pad.y, pad.w, pad.h
        if self.side == "bottom":
            x = -x
        a = math.radians(self.rot)
        c, s = math.cos(a), math.sin(a)
        wx, wy = self.at[0] + c * x - s * y, self.at[1] + s * x + c * y
        if round(self.rot / 90) % 2:
            w, h = h, w
        return wx, wy, w, h


@dataclass
class Track:
    net: str
    layer: str
    pts: list  # (x, y)
    width: float


@dataclass
class Via:
    net: str
    x: float
    y: float


# ── the board ────────────────────────────────────────────────────────────────


class Board:
    def __init__(self, bench: Bench, id: str = "pcb", *, size=(40.0, 40.0), layers: list[Layer] | None = None,
                 corner: float = 1.5, holes=(), hole_d: float = 3.2, track: float = 0.12, clearance: float = 0.12,
                 via_d: float = 0.6, via_drill: float = 0.3, grid: float = 0.25, mask: str = "#1f5b55",
                 title: str = ""):
        self.bench = bench
        self.id = id
        self.size = (float(size[0]), float(size[1]))
        self.layers = layers or eight_layer()
        self.corner = corner
        self.holes = [tuple(map(float, h)) for h in holes]
        self.hole_d = hole_d
        self.track = track
        self.clearance = clearance
        self.via_d = via_d
        self.via_drill = via_drill
        self.grid = grid
        self.mask = mask
        self.title = title or bench.title
        self.components: dict[str, Component] = {}
        self.nets: dict[str, list[str]] = {}
        self.tracks: list[Track] = []
        self.vias: list[Via] = []
        self.unrouted: list[str] = []
        self._routed = False
        if track + clearance > grid + 1e-9:
            raise ValueError(f"track + clearance ({track + clearance:g} mm) must fit the grid ({grid:g} mm).")

    @property
    def thickness(self) -> float:
        return round(sum(layer.copper + layer.below for layer in self.layers), 6)

    @property
    def signal_layers(self) -> list[Layer]:
        return [layer for layer in self.layers if layer.kind == "signal"]

    @property
    def plane_nets(self) -> dict[str, list[Layer]]:
        out: dict[str, list[Layer]] = {}
        for layer in self.layers:
            if layer.kind == "plane":
                out.setdefault(layer.net, []).append(layer)
        return out

    # ── authoring ────────────────────────────────────────────────────────────

    def place(self, ref: str, fp: Footprint, at, *, rot: float = 0.0, side: str = "top", value: str = "",
              mark: str = "") -> Component:
        if ref in self.components:
            raise ValueError(f'There is already a component "{ref}".')
        if side not in ("top", "bottom"):
            raise ValueError('side must be "top" or "bottom".')
        if rot % 90:
            raise ValueError("Rotate components by multiples of 90°.")
        c = Component(ref, fp, (float(at[0]), float(at[1])), float(rot), side, value, mark)
        W, H = self.size
        for p in fp.pads:
            x, y, w, h = c.pad_world(p)
            if abs(x) + w / 2 > W / 2 - 0.3 or abs(y) + h / 2 > H / 2 - 0.3:
                raise ValueError(f"{ref} pad {p.name} is off the board or too close to its edge.")
        self.components[ref] = c
        if self.bench._live is not None:  # live: the part appears on the board at once
            from . import pcbout

            self.bench.step(before=lambda: pcbout.show_live(self))
        return c

    def connect(self, net: str, *pins: str) -> None:
        """Pins as "U1.5"; a net may be given more pins by calling again."""
        for pin in pins:
            ref, _, pad = pin.partition(".")
            if ref not in self.components:
                raise ValueError(f'No component "{ref}" (pin {pin}).')
            if not any(p.name == pad for p in self.components[ref].fp.pads):
                raise ValueError(f'{ref} has no pin "{pad}".')
            for other, members in self.nets.items():
                if pin in members and other != net:
                    raise ValueError(f"{pin} is already on net {other}.")
            self.nets.setdefault(net, [])
            if pin not in self.nets[net]:
                self.nets[net].append(pin)

    def pin(self, pin: str) -> tuple[Component, Pad]:
        ref, _, name = pin.partition(".")
        c = self.components[ref]
        return c, next(p for p in c.fp.pads if p.name == name)

    def net_of(self, ref: str, pad: str) -> str | None:
        key = f"{ref}.{pad}"
        for n, members in self.nets.items():
            if key in members:
                return n
        return None

    # ── routing ──────────────────────────────────────────────────────────────

    def route(self, attempts: int = 8) -> None:
        """
        Route every signal net, and drop each plane-net pin to its plane through a via.
        The first pass drops to the planes first, the second routes the signals first; after
        that, whatever failed goes to the front (everything ripped up). The best pass is kept.
        """
        if self._routed:
            raise ValueError("This board is already routed.")
        self._routed = True
        planes = self.plane_nets
        drops = [("drop", net, pin) for net, members in self.nets.items() if net in planes for pin in members]
        spans = []
        for net, members in self.nets.items():
            if net in planes or len(members) < 2:
                continue
            pts = [self._pin_xy(m) for m in members]
            spans.append((max(abs(a[0] - b[0]) + abs(a[1] - b[1]) for a in pts for b in pts), net))
        signals = [("net", net, None) for _, net in sorted(spans)]
        order = drops + signals
        best = None
        self._attempts = attempts
        self.bench.step(f"Routing {len(signals)} signal nets and {len(drops)} pins down to their planes", force=True)
        for k in range(attempts):
            if k == 1 and best[1]:
                order = signals + drops
            if k:
                self.bench.step(f"Routing again (pass {k + 1} of up to {attempts}): {len(best[1])} left over, those first",
                                force=True)
            g, failed = self._route_once(order, k)
            if best is None or len(failed) < len(best[1]):
                best = (g, failed)
            if not failed:
                break
            if k >= 1:
                order = list(dict.fromkeys(failed + order))
        g, failed = best
        self._grid = g
        self.unrouted = [f"{n}: {p} to its plane" if kind == "drop" else f"{n}: {p}" for kind, n, p in failed]
        self.route_attempts = k + 1
        self.tracks, self.vias = g.export()
        if self.bench._live is not None:
            from . import pcbout

            left = f", {len(failed)} left unrouted" if failed else ""
            self.bench.step(f"Routed in {k + 1} pass{'es' if k else ''}: {len(self.tracks)} tracks, {len(self.vias)} vias{left}",
                            force=True, before=lambda: pcbout.show_live(self, routing={"stage": "routed"}))

    def _pin_xy(self, pin: str) -> tuple[float, float]:
        c, p = self.pin(pin)
        x, y, _, _ = c.pad_world(p)
        return x, y

    def _route_once(self, order, k: int = 0):
        g = _Grid(self)
        failed = []
        live = self.bench._live is not None
        if live:
            from . import pcbout

            def show(i, net):
                # The copper routed so far in this pass, drawn as it grows.
                def before():
                    tr, vi = g.export()
                    pcbout.show_live(self, tr, vi, routing={"stage": "routing", "pass": k + 1, "passes": self._attempts,
                                                           "done": i, "total": len(order), "net": net,
                                                           "failed": len(failed)})
                self.bench.step(before=before)
        for i, item in enumerate(order):
            kind, net, pin = item
            if kind == "drop":
                if not g.drop_to_plane(net, pin):
                    failed.append(item)
                if live:
                    show(i + 1, net)
                continue
            members = self.nets[net]
            done = [members[0]]
            rest = list(members[1:])
            while rest:
                # The pin nearest to what is already routed.
                rest.sort(key=lambda m: min(abs(self._pin_xy(m)[0] - self._pin_xy(d)[0]) +
                                            abs(self._pin_xy(m)[1] - self._pin_xy(d)[1]) for d in done))
                target = rest.pop(0)
                if not g.connect(net, target):
                    failed.append(("net", net, target))
                done.append(target)
            if live:
                show(i + 1, net)
        # A failed net goes to the front as a whole.
        return g, [("net", n, None) if k == "net" else (k, n, p) for k, n, p in failed]

    # ── checks ───────────────────────────────────────────────────────────────

    def copper(self, layer: Layer) -> dict[str, list]:
        """Copper on a signal layer by net: ("seg", x0, y0, x1, y1, r) / ("rect", x, y, w, h) / ("circ", x, y, r)."""
        out: dict[str, list] = {}
        i = self.layers.index(layer)
        top, bottom = i == 0, i == len(self.layers) - 1
        for c in self.components.values():
            if (c.side == "top" and not top) or (c.side == "bottom" and not bottom):
                continue
            for p in c.fp.pads:
                net = self.net_of(c.ref, p.name) or f"~{c.ref}.{p.name}"
                out.setdefault(net, []).append(c.pad_primitive(p))
        for t in self.tracks:
            if t.layer == layer.name:
                for a, b in zip(t.pts, t.pts[1:]):
                    out.setdefault(t.net, []).append(("seg", a[0], a[1], b[0], b[1], t.width / 2))
        for v in self.vias:
            out.setdefault(v.net, []).append(("circ", v.x, v.y, self.via_d / 2))
        return out

    def check(self) -> dict:
        """Clearance and connectivity, each found by two methods. Returns what was found."""
        from . import pcbcheck

        return pcbcheck.check(self)

    # ── 3D, artwork, files ───────────────────────────────────────────────────

    def build(self) -> None:
        """Route if needed, then put the board on the bench with its checks, artwork and files."""
        if not self._routed:
            self.route()
        from . import pcbout

        pcbout.build(self)


# ── the routing grid ─────────────────────────────────────────────────────────

FREE, NOBODY = -1, -2
HOLE_GAP = 0.25  # drilled holes keep this far apart (edge to edge)


class _Grid:
    """
    A grid with the pitch of track + clearance: two tracks of different nets on neighbouring
    cells keep the clearance, so the router only has to keep cells, pad halos and via halos apart.
    """

    def __init__(self, board: Board):
        self.b = board
        g = board.grid
        W, H = board.size
        self.nx = int(math.floor(W / 2 / g))
        self.ny = int(math.floor(H / 2 / g))
        shape = (2 * self.nx + 1, 2 * self.ny + 1)
        self.sig = board.signal_layers
        self.L = len(self.sig)
        self.net_ids: dict[str, int] = {}
        self.occ = np.full((self.L, *shape), FREE, np.int32)  # copper on the cell
        self.trk = np.full((self.L, *shape), FREE, np.int32)  # who may lay a track here
        self.via = np.full((self.L, *shape), FREE, np.int32)  # who may put a via here
        self.drill = np.zeros(shape, bool)  # too close to another via's hole for any via
        self.paths: list[tuple[str, list[tuple[int, int, int]]]] = []
        self.via_cells: list[tuple[str, int, int]] = []
        self.pad_cells: dict[str, list[tuple[int, int, int]]] = {}
        self._done: dict[str, bool] = {}
        clr, r_t, r_v = board.clearance, board.track / 2, board.via_d / 2
        # Board edge and mounting holes: nobody.
        xs = (np.arange(shape[0]) - self.nx) * g
        ys = (np.arange(shape[1]) - self.ny) * g
        X, Y = np.meshgrid(xs, ys, indexing="ij")
        edge = (np.abs(X) > W / 2 - 0.4 - r_t) | (np.abs(Y) > H / 2 - 0.4 - r_t)
        edge_v = (np.abs(X) > W / 2 - 0.4 - r_v) | (np.abs(Y) > H / 2 - 0.4 - r_v)
        for hx, hy in board.holes:
            d = np.hypot(X - hx, Y - hy)
            edge |= d < board.hole_d / 2 + 0.4 + r_t
            edge_v |= d < board.hole_d / 2 + 0.4 + r_v
        self.trk[:, edge] = NOBODY
        self.via[:, edge_v] = NOBODY
        self.X, self.Y = X, Y
        # Pads: their own cells, and halos for the other nets.
        for c in board.components.values():
            li = 0 if c.side == "top" else self.L - 1
            for p in c.fp.pads:
                net = board.net_of(c.ref, p.name) or f"~{c.ref}.{p.name}"
                n = self.nid(net)
                x, y, w, h = c.pad_world(p)
                inside = (np.abs(X - x) <= w / 2 + 1e-9) & (np.abs(Y - y) <= h / 2 + 1e-9)
                cells = [(li, int(i), int(j)) for i, j in zip(*np.nonzero(inside))]
                if not cells:  # a pad smaller than the grid: its nearest cell
                    i, j = self.cell(x, y)
                    cells = [(li, i, j)]
                    inside = np.zeros_like(inside)
                    inside[i, j] = True
                self.pad_cells[f"{c.ref}.{p.name}"] = cells
                self._mark(self.occ[li], inside, n)
                self._mark(self.trk[li], self._rect_halo(x, y, w, h, r_t + clr), n)
                self._mark(self.via[li], self._rect_halo(x, y, w, h, r_v + clr), n)

    def nid(self, net: str) -> int:
        if net not in self.net_ids:
            self.net_ids[net] = len(self.net_ids)
        return self.net_ids[net]

    def cell(self, x: float, y: float) -> tuple[int, int]:
        g = self.b.grid
        return int(round(x / g)) + self.nx, int(round(y / g)) + self.ny

    def xy(self, i: int, j: int) -> tuple[float, float]:
        g = self.b.grid
        return (i - self.nx) * g, (j - self.ny) * g

    def pad_center(self, pin: str) -> tuple[float, float]:
        c, p = self.b.pin(pin)
        x, y, _, _ = c.pad_world(p)
        return x, y

    @staticmethod
    def _mark(arr: np.ndarray, mask: np.ndarray, n: int) -> None:
        cur = arr[mask]
        arr[mask] = np.where((cur == FREE) | (cur == n), n, NOBODY)

    def _rect_halo(self, x, y, w, h, m) -> np.ndarray:
        dx = np.maximum(np.abs(self.X - x) - w / 2, 0)
        dy = np.maximum(np.abs(self.Y - y) - h / 2, 0)
        return np.hypot(dx, dy) < m - 1e-9

    def _disc(self, x, y, r) -> np.ndarray:
        return np.hypot(self.X - x, self.Y - y) < r - 1e-9

    def ok_track(self, n: int, l: int, i: int, j: int) -> bool:
        o, t = self.occ[l, i, j], self.trk[l, i, j]
        return (o == FREE or o == n) and (t == FREE or t == n)

    def ok_via(self, n: int, i: int, j: int) -> bool:
        for l in range(self.L):
            o, v = self.occ[l, i, j], self.via[l, i, j]
            if not ((o == FREE or o == n) and (v == FREE or v == n)):
                return False
        return True

    # committing copper

    def _commit_cell(self, n: int, l: int, i: int, j: int) -> None:
        clr, r_t, r_v = self.b.clearance, self.b.track / 2, self.b.via_d / 2
        x, y = self.xy(i, j)
        cur = self.occ[l, i, j]
        self.occ[l, i, j] = n if cur in (FREE, n) else NOBODY
        # Another net's via must keep away from this track.
        lo_i, hi_i = max(0, i - 3), min(self.occ.shape[1], i + 4)
        lo_j, hi_j = max(0, j - 3), min(self.occ.shape[2], j + 4)
        sub = np.hypot(self.X[lo_i:hi_i, lo_j:hi_j] - x, self.Y[lo_i:hi_i, lo_j:hi_j] - y) < r_t + clr + r_v - 1e-9
        self._mark(self.via[l, lo_i:hi_i, lo_j:hi_j], sub, n)

    def _commit_via(self, n: int, i: int, j: int) -> None:
        clr, r_t, r_v = self.b.clearance, self.b.track / 2, self.b.via_d / 2
        x, y = self.xy(i, j)
        lo_i, hi_i = max(0, i - 4), min(self.occ.shape[1], i + 5)
        lo_j, hi_j = max(0, j - 4), min(self.occ.shape[2], j + 5)
        d = np.hypot(self.X[lo_i:hi_i, lo_j:hi_j] - x, self.Y[lo_i:hi_i, lo_j:hi_j] - y)
        self.drill[lo_i:hi_i, lo_j:hi_j] |= d < self.b.via_drill + HOLE_GAP - 1e-9
        for l in range(self.L):
            cur = self.occ[l, i, j]
            self.occ[l, i, j] = n if cur in (FREE, n) else NOBODY
            self._mark(self.trk[l, lo_i:hi_i, lo_j:hi_j], d < r_v + clr + r_t - 1e-9, n)
            self._mark(self.via[l, lo_i:hi_i, lo_j:hi_j], d < 2 * r_v + clr - 1e-9, n)

    def commit(self, net: str, path: list[tuple[int, int, int]]) -> None:
        n = self.nid(net)
        for k, (l, i, j) in enumerate(path):
            if k and path[k - 1][0] != l:
                self._commit_via(n, i, j)
                self.via_cells.append((net, i, j))
            self._commit_cell(n, l, i, j)
        self.paths.append((net, path))

    # searching

    def _passable(self, n: int):
        """Where net n may lay a track (per layer) and put a via, as nested lists for a fast search."""
        own_t = ((self.occ == FREE) | (self.occ == n)) & ((self.trk == FREE) | (self.trk == n))
        own_v = (((self.occ == FREE) | (self.occ == n)) & ((self.via == FREE) | (self.via == n))).all(axis=0) & ~self.drill
        return own_t.tolist(), own_v.tolist()

    def _search(self, net: str, sources: list[tuple[int, int, int]], is_target, h, box=None, via_cost=6.0,
                allow_via=True) -> list | None:
        n = self.nid(net)
        ok_t, ok_v = self._passable(n)
        best: dict[tuple[int, int, int], float] = {}
        came: dict[tuple[int, int, int], tuple[int, int, int] | None] = {}
        heap = []
        for s in sources:
            best[s] = 0.0
            came[s] = None
            heapq.heappush(heap, (h(s), 0.0, s))
        shape = self.occ.shape
        steps = 0
        while heap:
            f, gcost, cur = heapq.heappop(heap)
            if gcost > best.get(cur, 1e18) + 1e-9:
                continue
            if is_target(cur):
                path = [cur]
                while came[path[-1]] is not None:
                    path.append(came[path[-1]])
                return path[::-1]
            steps += 1
            if steps > 400000:
                return None
            l, i, j = cur
            prev = came[cur]
            moves = []
            for di, dj in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                a, b = i + di, j + dj
                if not (0 <= a < shape[1] and 0 <= b < shape[2]):
                    continue
                if box and not (box[0] <= a <= box[1] and box[2] <= b <= box[3]):
                    continue
                if not ok_t[l][a][b]:
                    continue
                cost = 1.0
                if prev is not None and prev[0] == l and (i - prev[1], j - prev[2]) != (di, dj):
                    cost += 0.4  # fewer bends
                moves.append(((l, a, b), cost))
            if allow_via and ok_v[i][j]:
                for l2 in range(self.L):
                    if l2 != l and ok_t[l2][i][j]:
                        moves.append(((l2, i, j), via_cost))
            for nxt, cost in moves:
                g2 = gcost + cost
                if g2 < best.get(nxt, 1e18) - 1e-9:
                    best[nxt] = g2
                    came[nxt] = cur
                    heapq.heappush(heap, (g2 + h(nxt), g2, nxt))
        return None

    def _net_cells(self, net: str) -> list[tuple[int, int, int]]:
        cells = []
        for p_net, path in self.paths:
            if p_net == net:
                cells.extend(path)
        return cells

    def connect(self, net: str, target: str) -> bool:
        """Route from everything of `net` already on the board (pads routed so far) to the pin `target`."""
        routed_pins = [m for m in self.b.nets[net] if self._done.get(m)]
        if not routed_pins:
            first = self.b.nets[net][0]
            self._done[first] = True
            routed_pins = [first]
        sources = list({c for pin in routed_pins for c in self.pad_cells[pin]} | set(self._net_cells(net)))
        tcells = set(self.pad_cells[target])
        tx, ty = self.pad_center(target)
        ti, tj = self.cell(tx, ty)
        tl = next(iter(tcells))[0]

        def h(s):
            return abs(s[1] - ti) + abs(s[2] - tj) + (3.0 if s[0] != tl else 0.0)

        # Search near the pins first, then the whole board.
        si = [s[1] for s in sources] + [ti]
        sj = [s[2] for s in sources] + [tj]
        m = 24
        box = (min(si) - m, max(si) + m, min(sj) - m, max(sj) + m)
        path = self._search(net, sources, lambda s: s in tcells, h, box) or self._search(net, sources, lambda s: s in tcells, h)
        if not path:
            return False
        self.commit(net, path)
        self._done[target] = True
        return True

    def drop_to_plane(self, net: str, pin: str) -> bool:
        """A short track from the pad to the nearest place a via fits, and the via."""
        cells = self.pad_cells[pin]
        c, p = self.b.pin(pin)
        x, y, w, hgt = c.pad_world(p)
        n = self.nid(net)
        big = p.w * p.h >= 1.5
        if big:
            # Thermal vias inside a big pad (an exposed pad): a few, on the grid, apart.
            placed = 0
            for l, i, j in sorted(cells, key=lambda s: (abs(self.xy(s[1], s[2])[0] - x) + abs(self.xy(s[1], s[2])[1] - y))):
                vx, vy = self.xy(i, j)
                if abs(vx - x) > w / 2 - 0.35 or abs(vy - y) > hgt / 2 - 0.35:
                    continue
                if self.ok_via(n, i, j) and not self.drill[i, j]:
                    self.commit(net, [(l, i, j), ((l + 1) % self.L if self.L > 1 else l, i, j)])
                    placed += 1
                    if placed >= 4:
                        break
            return placed > 0
        min_d = max(w, hgt) / 2 + self.b.via_d / 2 + 0.05
        _, ok_v0 = self._passable(n)

        def is_target(s):
            vx, vy = self.xy(s[1], s[2])
            return s[0] == cells[0][0] and math.hypot(vx - x, vy - y) >= min_d and ok_v0[s[1]][s[2]]

        path = self._search(net, cells, is_target, lambda s: 0.0, allow_via=False)
        if not path:
            return False
        last = path[-1]
        other = (last[0] + 1) % self.L if self.L > 1 else last[0]
        self.commit(net, path + [(other, last[1], last[2])])
        return True

    # out

    def export(self) -> tuple[list[Track], list[Via]]:
        tracks, vias = [], []
        for net, path in self.paths:
            run: list[tuple[int, int, int]] = []
            for k, cell in enumerate(path):
                if run and cell[0] != run[-1][0]:
                    tracks.extend(self._track(net, run))
                    run = []
                run.append(cell)
            tracks.extend(self._track(net, run))
        seen = set()
        for net, i, j in self.via_cells:
            if (i, j) not in seen:
                seen.add((i, j))
                x, y = self.xy(i, j)
                vias.append(Via(net, x, y))
        return [t for t in tracks if len(t.pts) >= 2], vias

    def _track(self, net: str, run: list[tuple[int, int, int]]) -> list[Track]:
        if len(run) < 2:
            return []
        pts = [self.xy(i, j) for _, i, j in run]
        # Keep corners only.
        out = [pts[0]]
        for a, b, c in zip(pts, pts[1:], pts[2:]):
            if (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) != 0:
                out.append(b)
        out.append(pts[-1])
        return [Track(net, self.sig[run[0][0]].name, out, self.b.track)]
