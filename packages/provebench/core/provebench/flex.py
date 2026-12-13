"""
Flexible circuits: strips that branch, turn in their plane and fold out of it.

A strip is a path of operations along its centre line:

    straight(L)          a flat piece of length L
    turn(deg)            a corner in the strip's own plane (positive turns left)
    bend(deg, r)         a fold out of the plane around an axis across the strip;
                         positive folds towards the top side; r is the inside radius

Arc length s along a strip is measured in the flat pattern: a bend takes up its bend
allowance there, (r + t/2)·|angle| at the neutral axis (the middle of the thickness t).
Branches leave a parent strip at an arc length, to its left or right.

Between two bends a strip is rigid: a "run". Every run and every bend becomes a part, and
what is mounted on a run (stiffeners with their adhesive, connectors, components, exposed
contacts) moves with it. The viewer folds and unfolds the circuit with the same walk.

Checks: each bend's inside radius against the minimum for the stackup (IPC-2223 rule of
thumb: 6×, 12×, 24× the thickness for one, two, more copper layers when the flex is bent
to install; 100× when it flexes in use), measured on the B-rep and again on the mesh; no
rigid part in a bend zone; and, by the bench, no two parts overlapping when folded.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from .bench import Bench

EPS = 1e-6

# Minimum inside bend radius as a multiple of the flex thickness (IPC-2223 rules of thumb).
BEND_FACTORS = {"install": {1: 6, 2: 12, 3: 24}, "dynamic": {1: 100, 2: 100, 3: 100}}
BEND_SOURCE = "IPC-2223 minimum bend radius rule of thumb"


# ── stackup ──────────────────────────────────────────────────────────────────


@dataclass
class Layer:
    name: str
    material: str
    thickness: float


@dataclass
class Stackup:
    layers: list[Layer]

    @property
    def thickness(self) -> float:
        return round(sum(layer.thickness for layer in self.layers), 6)

    @property
    def copper_layers(self) -> int:
        return sum(1 for layer in self.layers if layer.material == "copper")

    @staticmethod
    def one_layer() -> "Stackup":
        return Stackup(
            [
                Layer("Coverlay", "polyimide", 0.025),
                Layer("Adhesive", "adhesive", 0.025),
                Layer("Copper", "copper", 0.018),
                Layer("Base polyimide", "polyimide", 0.025),
            ]
        )

    @staticmethod
    def two_layer() -> "Stackup":
        return Stackup(
            [
                Layer("Top coverlay", "polyimide", 0.0125),
                Layer("Top adhesive", "adhesive", 0.015),
                Layer("Top copper", "copper", 0.018),
                Layer("Core polyimide", "polyimide", 0.025),
                Layer("Bottom copper", "copper", 0.018),
                Layer("Bottom adhesive", "adhesive", 0.015),
                Layer("Bottom coverlay", "polyimide", 0.0125),
            ]
        )

    def to_json(self) -> list[dict]:
        return [{"name": layer.name, "material": layer.material, "thickness": layer.thickness} for layer in self.layers]


# ── frames ───────────────────────────────────────────────────────────────────


def _rot(v: np.ndarray, axis: np.ndarray, ang: float) -> np.ndarray:
    a = axis / np.linalg.norm(axis)
    return v * math.cos(ang) + np.cross(a, v) * math.sin(ang) + a * np.dot(a, v) * (1 - math.cos(ang))


@dataclass
class Frame:
    """A point on a strip's centre line: p, the direction along the strip t, its top side n."""

    p: np.ndarray
    t: np.ndarray
    n: np.ndarray

    @property
    def b(self) -> np.ndarray:
        """Sideways, to the strip's left."""
        return np.cross(self.n, self.t)

    def copy(self) -> "Frame":
        return Frame(self.p.copy(), self.t.copy(), self.n.copy())

    def bend(self, deg: float, r: float, h: float, k: float = 1.0) -> np.ndarray | None:
        """Walk through a bend folded to the fraction k. Returns the bend's centre (None when flat)."""
        R = r + h / 2
        phi = math.radians(deg) * k
        if abs(phi) < 1e-9:
            self.p = self.p + self.t * R * abs(math.radians(deg))
            return None
        Rk = R / k
        c = self.p + self.n * math.copysign(Rk, phi)
        axis = np.cross(self.t, self.n)
        self.p = c + _rot(self.p - c, axis, phi)
        self.t = _rot(self.t, axis, phi)
        self.n = _rot(self.n, axis, phi)
        return c

    def turn(self, deg: float) -> None:
        self.t = _rot(self.t, self.n, math.radians(deg))

    def plane(self, offset: float = 0.0):
        from build123d import Plane

        return Plane(origin=tuple(self.p + self.n * offset), x_dir=tuple(self.t), z_dir=tuple(self.n))


# ── strips ───────────────────────────────────────────────────────────────────


@dataclass
class Op:
    op: str  # straight | turn | bend
    length: float = 0.0
    deg: float = 0.0
    r: float = 0.0
    name: str = ""
    s0: float = 0.0  # arc length where it starts
    run: int = 0  # the run it belongs to (straights and turns)
    part: str = ""


@dataclass
class Strip:
    flex: "Flex"
    id: str
    width: float
    start: tuple[float, float] = (0.0, 0.0)
    heading: float = 0.0
    parent: str | None = None
    at: float = 0.0
    side: str = "left"
    ops: list[Op] = field(default_factory=list)

    @property
    def length(self) -> float:
        """The strip's length in the flat pattern."""
        s = 0.0
        for op in self.ops:
            s += op.length if op.op in ("straight", "bend") else 0.0
        return s

    def _h(self) -> float:
        return self.flex.stackup.thickness

    def straight(self, length: float) -> "Strip":
        if length <= 0:
            raise ValueError("A straight needs a positive length.")
        self.ops.append(Op("straight", length=float(length)))
        return self

    def turn(self, deg: float) -> "Strip":
        """A corner in the strip's plane; positive turns left. The outside of the corner is rounded."""
        self.ops.append(Op("turn", deg=float(deg)))
        return self

    def bend(self, deg: float, r: float, name: str | None = None) -> "Strip":
        """Fold by deg (positive towards the top side) with inside radius r."""
        if r <= 0 or not 0 < abs(deg) <= 180:
            raise ValueError("A bend needs a radius > 0 and an angle between -180 and 180 (not 0).")
        n = sum(1 for s in self.flex.strips.values() for o in s.ops if o.op == "bend") + 1
        R = r + self._h() / 2
        self.ops.append(
            Op("bend", deg=float(deg), r=float(r), length=R * math.radians(abs(deg)), name=name or f"B{n}")
        )
        return self

    # where things are

    def _index(self) -> None:
        s, run = 0.0, 0
        for op in self.ops:
            op.s0 = s
            if op.op == "bend":
                run += 1
                op.run = -1
            else:
                op.run = run
            s += op.length if op.op in ("straight", "bend") else 0.0

    def start_frame(self, k: float = 1.0) -> Frame:
        if self.parent is None:
            a = math.radians(self.heading)
            return Frame(
                np.array([self.start[0], self.start[1], 0.0]),
                np.array([math.cos(a), math.sin(a), 0.0]),
                np.array([0.0, 0.0, 1.0]),
            )
        parent = self.flex.strips[self.parent]
        f = parent.frame_at(self.at, k)
        side = 1.0 if self.side == "left" else -1.0
        return Frame(f.p + f.b * side * parent.width / 2, f.b * side, f.n.copy())

    def frame_at(self, s: float, k: float = 1.0) -> Frame:
        """The frame at arc length s, with every bend folded to the fraction k."""
        self._index()
        f = self.start_frame(k)
        h = self._h()
        for op in self.ops:
            if op.op == "straight":
                if s <= op.s0 + op.length + EPS:
                    f.p = f.p + f.t * max(0.0, s - op.s0)
                    return f
                f.p = f.p + f.t * op.length
            elif op.op == "turn":
                f.turn(op.deg)
            else:
                if op.s0 + EPS < s < op.s0 + op.length - EPS:
                    raise ValueError(f"s = {s:g} on {self.id} is inside bend {op.name}.")
                f.bend(op.deg, op.r, h, k)
        if s > self.length + EPS:
            raise ValueError(f"{self.id} is only {self.length:.3f} mm long; s = {s:g} is past its end.")
        return f

    def run_at(self, s0: float, s1: float) -> int:
        """The run that holds [s0, s1] on one straight piece; error if it crosses a bend or a corner."""
        self._index()
        for op in self.ops:
            if op.op == "straight" and op.s0 - EPS <= s0 and s1 <= op.s0 + op.length + EPS:
                return op.run
        for op in self.ops:
            if op.op == "bend" and s0 < op.s0 + op.length - EPS and s1 > op.s0 + EPS:
                raise ValueError(f"[{s0:g}, {s1:g}] on {self.id} reaches into bend {op.name}: nothing rigid may sit in a bend.")
        raise ValueError(f"[{s0:g}, {s1:g}] on {self.id} is not on one straight piece.")


@dataclass
class Mount:
    """Something rigid on a run: its parts and where it sits."""

    kind: str
    name: str
    strip: str
    s0: float
    s1: float
    side: str
    parts: list[str] = field(default_factory=list)
    run: int = 0
    title: str = ""
    subtitle: str = ""
    views: tuple = ()


# ── the flex circuit ─────────────────────────────────────────────────────────


class Flex:
    def __init__(self, bench: Bench, id: str = "flex", *, stackup: Stackup | None = None, use: str = "install"):
        """use: "install" (bent once to fit) or "dynamic" (flexes in operation)."""
        if use not in BEND_FACTORS:
            raise ValueError('use must be "install" or "dynamic".')
        self.bench = bench
        self.id = id
        self.stackup = stackup or Stackup.two_layer()
        self.use = use
        self.strips: dict[str, Strip] = {}
        self.mounts: list[Mount] = []
        self.color = "#a9a6f2"
        self.bend_color = "#f0a35e"
        self._built = False

    @property
    def thickness(self) -> float:
        return self.stackup.thickness

    @property
    def min_bend_radius(self) -> float:
        factor = BEND_FACTORS[self.use][min(self.stackup.copper_layers, 3) or 1]
        return round(factor * self.thickness, 4)

    def strip(self, id: str, *, start=(0.0, 0.0), heading: float = 0.0, width: float = 8.0) -> Strip:
        """A strip that starts at a point in the XY plane, heading at an angle (degrees from +X)."""
        self._new_id(id)
        s = Strip(self, id, float(width), (float(start[0]), float(start[1])), float(heading))
        self.strips[id] = s
        return s

    def branch(self, id: str, *, parent: str, at: float, side: str = "left", width: float = 6.0) -> Strip:
        """A strip that leaves `parent` at arc length `at`, to its left or right side."""
        self._new_id(id)
        if parent not in self.strips:
            raise ValueError(f'No strip "{parent}".')
        if side not in ("left", "right"):
            raise ValueError('side must be "left" or "right".')
        p = self.strips[parent]
        p.run_at(at - width / 2, at + width / 2)  # the joint must be on one straight piece
        s = Strip(self, id, float(width), parent=parent, at=float(at), side=side)
        self.strips[id] = s
        return s

    def _new_id(self, id: str) -> None:
        if id in self.strips:
            raise ValueError(f'There is already a strip "{id}".')

    # ── mounted parts ────────────────────────────────────────────────────────

    def _mount(self, kind, name, strip, s0, s1, side, title=None, subtitle=None, views=None) -> Mount:
        if strip not in self.strips:
            raise ValueError(f'No strip "{strip}".')
        if side not in ("top", "bottom"):
            raise ValueError('side must be "top" or "bottom".')
        m = Mount(kind, name, strip, float(s0), float(s1), side)
        m.title, m.subtitle = title or "", subtitle or ""
        m.views = tuple(views) if views is not None else (side,)
        m.run = self.strips[strip].run_at(m.s0, m.s1)
        self.mounts.append(m)
        return m

    def stiffener(self, strip: str, at: tuple[float, float], *, material: str = "fr4", thickness: float = 0.2,
                  side: str = "bottom", adhesive: str = "pressure-sensitive", adhesive_thickness: float = 0.05,
                  name: str | None = None, title: str | None = None, subtitle: str | None = None,
                  views: tuple | None = None) -> Mount:
        """A stiffener over [s0, s1] of a strip, glued on with an adhesive layer."""
        n = sum(1 for m in self.mounts if m.kind == "stiffener") + 1
        name = name or f"Stiffener {n}"
        m = self._mount("stiffener", name, strip, at[0], at[1], side, title or name,
                        subtitle or f"{adhesive[:1].upper()}{adhesive[1:]} adhesive", views)
        m.material, m.thickness, m.adhesive, m.adhesive_thickness = material, float(thickness), adhesive, float(adhesive_thickness)
        return m

    def connector(self, strip: str, at: float, *, pins: int = 22, pitch: float = 0.4, side: str = "top",
                  width: float = 2.4, height: float = 0.9, name: str = "J1", part_number: str = "B2B",
                  title: str | None = None, subtitle: str | None = None, views: tuple | None = None) -> Mount:
        """A board-to-board connector centred at arc length `at`, pins in two rows along the strip."""
        length = (pins // 2 - 1) * pitch + 1.6
        m = self._mount("connector", name, strip, at - length / 2, at + length / 2, side, title or "Board-to-board",
                        subtitle or f"{name} \u00b7 {pins}-pin socket", views)
        m.pins, m.pitch, m.cwidth, m.cheight, m.part_number = int(pins), float(pitch), float(width), float(height), part_number
        if width + 1.0 > self.strips[strip].width:
            raise ValueError(f"{name} with its pins ({width + 1.0:g} mm) is wider than {strip} ({self.strips[strip].width:g} mm).")
        return m

    def component(self, strip: str, at: float, size: tuple[float, float, float], *, side: str = "top",
                  name: str = "U1", material: str = "lcp", part_number: str = "", title: str | None = None,
                  subtitle: str | None = None, views: tuple | None = None) -> Mount:
        """A component body (length along the strip, width across, height) centred at `at`."""
        m = self._mount("component", name, strip, at - size[0] / 2, at + size[0] / 2, side, title or name,
                        subtitle or f"{name} \u00b7 {size[0]:g} \u00d7 {size[1]:g} mm", views)
        m.size, m.material, m.part_number = tuple(float(x) for x in size), material, part_number or name
        return m

    def contacts(self, strip: str, at: tuple[float, float], *, count: int = 12, pitch: float = 0.5,
                 finger_width: float = 0.3, side: str = "top", name: str = "Contacts", title: str | None = None,
                 subtitle: str | None = None, views: tuple | None = None) -> Mount:
        """Exposed copper fingers (gold plated) over [s0, s1], `count` across the strip."""
        if (count - 1) * pitch + finger_width > self.strips[strip].width:
            raise ValueError(f"{count} fingers at {pitch:g} mm do not fit across {strip}.")
        m = self._mount("contacts", name, strip, at[0], at[1], side, title or name,
                        subtitle or f"{count} edge contacts", views)
        m.count, m.pitch, m.finger_width = int(count), float(pitch), float(finger_width)
        return m

    # ── building ─────────────────────────────────────────────────────────────

    def _order(self) -> list[Strip]:
        """Strips with every parent before its branches."""
        done: list[Strip] = []
        while len(done) < len(self.strips):
            for s in self.strips.values():
                if s not in done and (s.parent is None or self.strips[s.parent] in done):
                    done.append(s)
        return done

    def build(self, *, labels: bool = True) -> None:
        """Put the folded circuit on the bench: runs, bends and mounted parts, with labels and checks."""
        from build123d import Align, Box, Cylinder, Rectangle, Axis, revolve

        if self._built:
            raise ValueError("This flex is already built.")
        self._built = True
        b, h = self.bench, self.thickness
        b.group(f"{self.id}", name="Flex circuit", color=self.color)
        b.group(f"{self.id}_bends", name="Bend zones", color=self.bend_color)
        b.group(f"{self.id}_stiffeners", name="Stiffeners", color="#9aa1ab")
        b.group(f"{self.id}_parts", name="Components", color="#d9a53f")

        program = []
        for strip in self._order():
            strip._index()
            f = strip.start_frame(1.0)
            pieces, run, runs = [], 0, []

            def flush():
                nonlocal pieces
                if not pieces:
                    return
                solid = pieces[0]
                for x in pieces[1:]:
                    solid = solid + x
                pid = f"{self.id}_{strip.id}_run{run}"
                b.add(pid, solid.clean(), name=f"{strip.id} · run {run}", group=self.id, material="polyimide", color=self.color)
                b.explode(pid, (0, 0, 1), 0.0, order=0)
                runs.append({"index": run, "part": pid})
                pieces = []

            for op in strip.ops:
                if op.op == "straight":
                    box = Box(op.length, strip.width, h, align=(Align.MIN, Align.CENTER, Align.CENTER))
                    pieces.append(f.plane() * box)
                    f.p = f.p + f.t * op.length
                elif op.op == "turn":
                    pieces.append(f.plane() * Cylinder(strip.width / 2, h))
                    f.turn(op.deg)
                else:
                    flush()
                    start = f.copy()
                    c = f.bend(op.deg, op.r, h, 1.0)
                    from build123d import Plane

                    section = Plane(origin=tuple(start.p), x_dir=tuple(start.b), z_dir=tuple(start.t)) * Rectangle(strip.width, h)
                    axis_dir = np.cross(start.t, start.n)
                    if op.deg < 0:
                        axis_dir = -axis_dir
                    solid = revolve(section, Axis(tuple(c), tuple(axis_dir)), revolution_arc=abs(op.deg))
                    op.part = f"{self.id}_{strip.id}_{op.name.lower()}"
                    b.add(op.part, solid, name=f"Bend {op.name}", group=f"{self.id}_bends", material="polyimide",
                          color=self.bend_color, description=f"{op.deg:g}° bend, inside radius {op.r:g} mm")
                    b.explode(op.part, (0, 0, 1), 0.0, order=0)
                    run += 1
            flush()
            b.step(f"Strip {strip.id} laid: {len(runs)} run(s), {sum(1 for o in strip.ops if o.op == 'bend')} bend(s)",
                   force=True)
            program.append(
                {
                    "id": strip.id,
                    "width": strip.width,
                    "start": list(strip.start),
                    "heading": strip.heading,
                    "parent": strip.parent,
                    "at": strip.at,
                    "side": strip.side,
                    "ops": [
                        {k: v for k, v in {"op": o.op, "length": o.length, "deg": o.deg, "r": o.r, "name": o.name,
                                            "s0": o.s0, "run": o.run, "part": o.part}.items() if v not in ("", None)}
                        for o in strip.ops
                    ],
                    "runs": runs,
                }
            )

        mounts_json = []
        for m in self.mounts:
            self._build_mount(m)
            strip = self.strips[m.strip]
            run_part = f"{self.id}_{strip.id}_run{m.run}"
            mounts_json.append({"kind": m.kind, "name": m.name, "strip": m.strip, "s0": m.s0, "s1": m.s1,
                                "side": m.side, "run": m.run, "run_part": run_part, "parts": m.parts})

        b.extras["flex"] = {
            "id": self.id,
            "thickness": h,
            "stackup": self.stackup.to_json(),
            "use": self.use,
            "min_bend_radius": self.min_bend_radius,
            "strips": program,
            "mounts": mounts_json,
        }
        b.extras["flex"]["callouts"] = self._callouts()
        b.step(f"{len(self.mounts)} stiffener(s) and part(s) mounted; checking the bends", force=True)
        self._checks(labels)
        b.step("Flex rules checked: bend radii, strain, clearances", force=True)
        from .flexout import register_outputs

        register_outputs(self)

    def _callouts(self) -> list[dict]:
        """What a presentation names on the flat pattern, seen from the top and from the bottom."""
        out = []
        for m in self.mounts:
            part = m.parts[1] if m.kind == "stiffener" else m.parts[0]
            for v in m.views:
                out.append({"title": m.title, "subtitle": m.subtitle, "view": v, "part": part})
        for strip in self.strips.values():
            for op in strip.ops:
                if op.op == "bend" and abs(op.deg) == 180:
                    out.append({"title": "180\u00b0 return", "subtitle": f"{op.r:g} mm inside radius", "view": "top", "part": op.part})
                    out.append({"title": "180\u00b0 return", "subtitle": f"{op.length:.3f} mm bend allowance",
                                "view": "bottom", "part": op.part})
        return out

    def _build_mount(self, m: Mount) -> None:
        from build123d import Align, Box, Compound, Pos

        b, h = self.bench, self.thickness
        strip = self.strips[m.strip]
        f = strip.frame_at(m.s0, 1.0)
        sign = 1.0 if m.side == "top" else -1.0
        length = m.s1 - m.s0
        slug = f"{self.id}_{m.name.lower().replace(' ', '_')}"
        slug = "".join(ch for ch in slug if ch.isalnum() or ch in "_-")
        out = sign * f.n

        def on(offset, shape):
            """Place a shape built in the strip frame, `offset` from the strip's middle towards the side."""
            return f.plane(sign * offset) * shape

        def layer_box(thick, width=strip.width, size_len=length):
            align_z = Align.MIN if sign > 0 else Align.MAX
            return Box(size_len, width, thick, align=(Align.MIN, Align.CENTER, align_z))

        if m.kind == "stiffener":
            glue = on(h / 2, layer_box(m.adhesive_thickness))
            stiff = on(h / 2 + m.adhesive_thickness, layer_box(m.thickness))
            b.add(f"{slug}_adhesive", glue, name=f"{m.name} adhesive", group=f"{self.id}_stiffeners", material="adhesive",
                  description=m.adhesive)
            b.add(slug, stiff, name=m.name, group=f"{self.id}_stiffeners", material=m.material,
                  description=f"{m.thickness:g} mm {m.material}, {m.adhesive} adhesive")
            b.explode(f"{slug}_adhesive", tuple(out), 2.0, order=1)
            b.explode(slug, tuple(out), 4.5, order=1)
            m.parts = [f"{slug}_adhesive", slug]
        elif m.kind == "connector":
            body = on(h / 2, Pos(length / 2, 0, 0) * Box(length - 0.6, m.cwidth, m.cheight,
                                                          align=(Align.CENTER, Align.CENTER, Align.MIN if sign > 0 else Align.MAX)))
            pins = []
            for i in range(m.pins // 2):
                x = 0.8 + i * m.pitch
                for side in (1, -1):
                    pin = Pos(x, side * (m.cwidth / 2 + 0.25), 0) * Box(
                        0.2, 0.5, 0.15, align=(Align.CENTER, Align.CENTER, Align.MIN if sign > 0 else Align.MAX))
                    pins.append(on(h / 2, pin))
            b.add(slug, body, name=f"{m.name} connector", group=f"{self.id}_parts", material="lcp",
                  description=f"{m.pins}-pin board-to-board connector, {m.pitch:g} mm pitch ({m.part_number})")
            b.add(f"{slug}_pins", Compound(pins), name=f"{m.name} pins", group=f"{self.id}_parts", material="gold")
            b.explode(slug, tuple(out), 4.0, order=2)
            b.explode(f"{slug}_pins", tuple(out), 4.0, order=2)
            m.parts = [slug, f"{slug}_pins"]
        elif m.kind == "component":
            L, W, H = m.size
            body = on(h / 2, Pos(length / 2, 0, 0) * Box(L, W, H, align=(Align.CENTER, Align.CENTER,
                                                                       Align.MIN if sign > 0 else Align.MAX)))
            b.add(slug, body, name=m.name, group=f"{self.id}_parts", material=m.material,
                  description=f"{L:g} × {W:g} × {H:g} mm")
            b.explode(slug, tuple(out), 3.0, order=2)
            m.parts = [slug]
        elif m.kind == "contacts":
            span = (m.count - 1) * m.pitch
            fingers = [
                on(h / 2, Pos(0, -span / 2 + i * m.pitch, 0) * layer_box(0.035, m.finger_width))
                for i in range(m.count)
            ]
            b.add(slug, Compound(fingers), name=m.name, group=f"{self.id}_parts", material="gold",
                  description=f"{m.count} exposed copper contacts, {m.pitch:g} mm pitch")
            b.explode(slug, tuple(out), 1.5, order=2)
            m.parts = [slug]

    def _checks(self, labels: bool) -> None:
        b, h = self.bench, self.thickness
        rmin = self.min_bend_radius
        factor = BEND_FACTORS[self.use][min(self.stackup.copper_layers, 3) or 1]
        for strip in self.strips.values():
            for op in strip.ops:
                if op.op != "bend":
                    continue
                inner = b.face(op.part, "cylinder", near=tuple(strip.frame_at(op.s0).p), radius=op.r)
                title = f"{op.name}: {op.deg:g}° {'return' if abs(op.deg) == 180 else 'bend'}"
                if labels:
                    b.annotate(title, "radius", inner, claim=op.r, note=f"inside radius, {op.length:.3f} mm bend allowance")
                b.rule(f"{op.name}: inside radius ≥ {rmin:g} mm ({factor}× {h:g} mm)", "radius", inner, min=rmin,
                       source=f"{BEND_SOURCE}, {self.stackup.copper_layers} copper layer(s), {self.use}")
        # Nothing rigid in a bend: proven when the mounts were placed (run_at), recorded here.
        b.note_check(
            f"{self.id}_rigid_outside_bends",
            "No stiffener, connector or component sits in a bend zone",
            True,
            "arc lengths in the flat pattern (checked as each part was placed)",
            f"{len(self.mounts)} mounted parts, each on one straight piece.",
            [p for m in self.mounts for p in m.parts],
        )
        if labels:
            first = next(iter(self.strips.values()))
            run0 = f"{self.id}_{first.id}_run0"
            f = first.frame_at(min(1.0, first.ops[0].length / 2) if first.ops else 0.0)
            # Pick a point on the run's top and bottom faces away from mounts.
            top = b.face(run0, "plane", near=tuple(f.p + f.n * h / 2 + f.b * first.width * 0.45))
            bottom = b.face(run0, "plane", near=tuple(f.p - f.n * h / 2 + f.b * first.width * 0.45))
            b.annotate("Flex thickness", "distance", [top, bottom], claim=f"{h:g}",
                       note=" / ".join(f"{layer.name} {layer.thickness * 1000:g} µm" for layer in self.stackup.layers))
            for m in self.mounts:
                if m.kind == "connector":
                    b.annotate(f"{m.name} pins", "count", f"{m.parts[1]}", claim=m.pins,
                               note=f"{m.pins}-pin board-to-board, {m.pitch:g} mm pitch")
                if m.kind == "contacts":
                    b.annotate(m.name, "count", m.parts[0], claim=m.count, note="exposed copper")
                if m.kind == "stiffener":
                    sf = self.strips[m.strip].frame_at((m.s0 + m.s1) / 2)
                    out = sf.n if m.side == "top" else -sf.n
                    near = sf.b * self.strips[m.strip].width * 0.3
                    inner_face = b.face(m.parts[1], "plane", near=tuple(sf.p + near + out * (h / 2 + m.adhesive_thickness)))
                    outer_face = b.face(m.parts[1], "plane", near=tuple(sf.p + near + out * (h / 2 + m.adhesive_thickness + m.thickness)))
                    b.annotate(m.name, "distance", [inner_face, outer_face], claim=f"{m.thickness:g}",
                               note=f"{m.material}, {m.adhesive} adhesive")

