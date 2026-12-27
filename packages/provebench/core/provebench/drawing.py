"""
Technical drawings from the 3D model.

A Drawing lays out views of one part on a sheet: orthographic views with hidden lines, a
section with hatching, isometric views, centre lines; then dimensions, hole callouts, datums
and geometric tolerances, a border with zones and a title block. It writes SVG and PDF.

Every number on the sheet is a label on the bench (kind diameter, distance, length, mass), so
it is measured twice like any other: on the B-rep and, independently, on the mesh. Each
dimension carries a balloon number; the viewer colours it by its check.

    d = Drawing(bench, "bracket", title="Rear bracket", number="RB-100", material="Aluminium 6061-T6")
    front = d.view("front", "Front")
    d.step("Overall size")
    d.length(front, "Overall width", axis="x", claim=60, side="bottom")
    d.hole(top, "Mounting holes", bench.face(...), claim=6.6, count=2, thru=True, cbore=(11, 4))
    d.build()
"""

from __future__ import annotations

import datetime as _dt
import math
from dataclasses import dataclass, field

import numpy as np

from . import kernel as K
from .bench import Bench

# ── sheet ────────────────────────────────────────────────────────────────────

SHEETS = {"A3": (420.0, 297.0), "A2": (594.0, 420.0), "A4": (297.0, 210.0)}
SCALES = [10, 5, 4, 3, 2.5, 2, 1.5, 1, 0.75, 0.5, 0.4, 0.25, 0.2, 0.1]

STYLE = {
    # name: (width mm, dash pattern mm or None)
    "visible": (0.5, None),
    "hidden": (0.25, (2.0, 1.2)),
    "center": (0.18, (8.0, 1.5, 1.2, 1.5)),
    "thin": (0.18, None),
    "dim": (0.18, None),
    "hatch": (0.13, None),
    "frame": (0.7, None),
    "border": (0.35, None),
    "cut": (0.35, (10.0, 1.5, 2.0, 1.5)),
    "cutend": (0.9, None),
}

# Helvetica advance widths (per 1000 em) for layout; others count as 556.
_W = {
    " ": 278, ".": 278, ",": 278, ":": 278, "-": 333, "/": 278, "(": 333, ")": 333, "×": 584, "±": 584,
    "°": 400, "Ø": 778, "1": 556, "I": 278, "i": 222, "l": 222, "j": 222, "t": 278, "f": 278, "r": 333,
    "m": 833, "w": 722, "M": 833, "W": 944, "A": 667, "B": 667, "C": 722, "D": 722, "E": 667, "F": 611,
    "G": 778, "H": 722, "K": 667, "L": 556, "N": 722, "O": 778, "P": 667, "Q": 778, "R": 722, "S": 667,
    "T": 611, "U": 722, "V": 667, "X": 667, "Y": 667, "Z": 611, "J": 500, "s": 500, "c": 500, "k": 500,
    "v": 500, "x": 500, "y": 500, "z": 500,
}
_BOLD = 1.07
SYMBOL_W = {"cbore": 1.0, "csk": 1.0, "depth": 0.75, "pos": 1.0, "flat": 1.0, "perp": 1.0, "par": 1.0,
            "circ": 1.0, "mmc": 0.95}


def text_width(s: str, size: float, bold: bool = False) -> float:
    w = 0.0
    for tok in _tokens(s):
        if tok[0] == "sym":
            w += SYMBOL_W[tok[1]] * size + 0.25 * size
        else:
            w += sum(_W.get(ch, 556) for ch in tok[1]) / 1000 * size * (_BOLD if bold else 1)
    return w


def _tokens(s: str) -> list[tuple[str, str]]:
    """Text with symbols: "{cbore} Ø11 {depth} 4" → text and symbol tokens."""
    out, i = [], 0
    while i < len(s):
        j = s.find("{", i)
        if j < 0:
            out.append(("text", s[i:]))
            break
        k = s.find("}", j)
        name = s[j + 1 : k] if k > 0 else ""
        if name in SYMBOL_W:
            if j > i:
                out.append(("text", s[i:j]))
            out.append(("sym", name))
            i = k + 1
        else:
            out.append(("text", s[i : j + 1]))
            i = j + 1
    return out


def fmt(v: float, decimals: int | None = None) -> str:
    """60 → "60", 6.6 → "6.6", with a fixed number of decimals when asked."""
    if decimals is not None:
        return f"{v:.{decimals}f}"
    s = f"{v:.3f}".rstrip("0").rstrip(".")
    return s or "0"


# ── display list ─────────────────────────────────────────────────────────────


@dataclass
class Item:
    kind: str  # path, text, circle, hatch
    data: dict


@dataclass
class Group:
    step: int
    check: str | None = None
    balloon: int | None = None
    role: str = ""
    items: list[Item] = field(default_factory=list)

    def path(self, pts, style="visible", closed=False, fill=None):
        if len(pts) >= 2:
            self.items.append(Item("path", {"pts": [(float(x), float(y)) for x, y in pts], "style": style,
                                            "closed": closed, "fill": fill}))

    def line(self, a, b, style="visible"):
        self.path([a, b], style)

    def circle(self, c, r, style="thin", fill=None, role=""):
        self.items.append(Item("circle", {"c": (float(c[0]), float(c[1])), "r": float(r), "style": style, "fill": fill,
                                          "role": role}))

    def text(self, x, y, s, size=3.5, anchor="start", rot=0.0, bold=False, color="#000"):
        self.items.append(Item("text", {"x": float(x), "y": float(y), "s": s, "size": size, "anchor": anchor,
                                        "rot": rot, "bold": bold, "color": color}))

    def hatch(self, rings, angle=45.0, spacing=1.6):
        self.items.append(Item("hatch", {"rings": [[(float(x), float(y)) for x, y in r] for r in rings],
                                         "angle": angle, "spacing": spacing}))

    def arrow(self, tip, direction, length=2.8, width=0.95):
        d = np.asarray(direction, float)
        d = d / (np.linalg.norm(d) or 1)
        n = np.array([-d[1], d[0]])
        t = np.asarray(tip, float)
        base = t - d * length
        self.path([t, base + n * width / 2, base - n * width / 2], "thin", closed=True, fill="#000")


# ── views ────────────────────────────────────────────────────────────────────

VIEWS = {
    # name: (direction to the viewer, up)
    "front": ((0, -1, 0), (0, 0, 1)),
    "back": ((0, 1, 0), (0, 0, 1)),
    "top": ((0, 0, 1), (0, 1, 0)),
    "bottom": ((0, 0, -1), (0, -1, 0)),
    "right": ((1, 0, 0), (0, 0, 1)),
    "left": ((-1, 0, 0), (0, 0, 1)),
    "iso": ((1, -1, 1), (0, 0, 1)),
    "iso2": ((-1, -1, 1), (0, 0, 1)),
    "iso3": ((1, 1, 1), (0, 0, 1)),
}


@dataclass
class View:
    name: str
    label: str
    n: np.ndarray  # towards the viewer
    up: np.ndarray
    kind: str = "ortho"  # ortho, iso, section
    hidden: bool = True
    scale_factor: float = 1.0  # relative to the sheet scale (isometric views are drawn smaller)
    section: dict | None = None
    visible_edges: list = field(default_factory=list)  # polylines in model mm (view plane)
    hidden_edges: list = field(default_factory=list)
    cut_rings: list = field(default_factory=list)
    bounds: tuple = ((0.0, 0.0), (0.0, 0.0))
    origin: tuple = (0.0, 0.0)  # sheet position of the view's model centre
    scale: float = 1.0
    used: dict = field(default_factory=lambda: {"top": 0.0, "bottom": 0.0, "left": 0.0, "right": 0.0})

    @property
    def x(self) -> np.ndarray:
        x = np.cross(self.up, self.n)
        return x / np.linalg.norm(x)

    @property
    def y(self) -> np.ndarray:
        return np.cross(self.n, self.x)

    def local(self, p, center) -> tuple[float, float]:
        d = np.asarray(p, float) - center
        return float(d @ self.x), float(d @ self.y)

    def sheet(self, uv) -> tuple[float, float]:
        """View-plane mm (y up) to sheet mm (y down)."""
        return self.origin[0] + uv[0] * self.scale, self.origin[1] - uv[1] * self.scale

    def box_sheet(self):
        (x0, y0), (x1, y1) = self.bounds
        a, b = self.sheet((x0, y0)), self.sheet((x1, y1))
        return min(a[0], b[0]), min(a[1], b[1]), max(a[0], b[0]), max(a[1], b[1])


def _edge_points(e, center, view: View) -> list[tuple[float, float]]:
    """An edge from the hidden-line projection as a polyline in view mm."""
    from build123d import GeomType

    if e.geom_type == GeomType.LINE:
        ts = [0.0, 1.0]
    else:
        n = max(8, min(96, int(e.length / 0.6) + 2))
        ts = np.linspace(0.0, 1.0, n)
    pts = []
    for t in ts:
        p = e.position_at(float(t))
        # The projection gives coordinates in the view plane already (x right, y up).
        pts.append((float(p.X), float(p.Y)))
    return pts


def _project_mesh(shape, view: View, center, hidden: bool = False, fine: bool = False):
    """
    The lines of a view by hidden-line removal on the mesh (OpenCascade's polygonal algorithm):
    for hundreds of parts, or a part with many holes, minutes faster than the exact one and as
    good to look at. Returns the visible polylines, or (visible, hidden) with hidden=True. The
    sizes on a drawing are measured on the model, never on these lines.
    """
    from OCP.BRepAdaptor import BRepAdaptor_Curve
    from OCP.BRepMesh import BRepMesh_IncrementalMesh
    from OCP.BRepTools import BRepTools
    from OCP.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pnt
    from OCP.HLRAlgo import HLRAlgo_Projector
    from OCP.HLRBRep import HLRBRep_PolyAlgo, HLRBRep_PolyHLRToShape
    from OCP.TopAbs import TopAbs_EDGE
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopoDS import TopoDS  # noqa: N811

    w = shape.wrapped
    bb = shape.bounding_box()
    diag = float(np.linalg.norm([bb.max.X - bb.min.X, bb.max.Y - bb.min.Y, bb.max.Z - bb.min.Z]))
    BRepMesh_IncrementalMesh(w, max(diag / (4000.0 if fine else 1500.0), 0.01), False, 0.15 if fine else 0.35, True)
    eye = np.asarray(center, float) + view.n * 1000.0
    ax = gp_Ax2()
    ax.SetAxis(gp_Ax1(gp_Pnt(*map(float, eye)), gp_Dir(*map(float, view.n))))
    ax.SetYDirection(gp_Dir(*map(float, view.up)))
    algo = HLRBRep_PolyAlgo()
    algo.Load(w)
    algo.Projector(HLRAlgo_Projector(ax))
    algo.Update()
    hlr = HLRBRep_PolyHLRToShape()
    hlr.Update(algo)
    # The polygonal algorithm measures from the world origin, the exact one from the point looked at.
    xd, yd = ax.XDirection(), ax.YDirection()
    c = np.asarray(center, float)
    du = float(c @ [xd.X(), xd.Y(), xd.Z()])
    dv = float(c @ [yd.X(), yd.Y(), yd.Z()])

    def lines(comps):
        out = []
        for comp in comps:
            if comp.IsNull():
                continue
            ex = TopExp_Explorer(comp, TopAbs_EDGE)
            while ex.More():
                crv = BRepAdaptor_Curve(TopoDS.Edge(ex.Current()))
                p, q = crv.Value(crv.FirstParameter()), crv.Value(crv.LastParameter())
                out.append([(p.X() - du, p.Y() - dv), (q.X() - du, q.Y() - dv)])
                ex.Next()
        return _join_segments(out)

    vis = lines([hlr.VCompound(), hlr.OutLineVCompound()] + ([hlr.Rg1LineVCompound()] if fine else []))
    hid = lines([hlr.HCompound(), hlr.OutLineHCompound()]) if hidden else []
    BRepTools.Clean_s(w)  # the mesh made here is not left on the parts
    return (vis, hid) if hidden else vis


def _join_segments(segs: list, digits: int = 4) -> list:
    """Chain line segments that share end points into polylines: fewer, longer paths."""
    key = lambda p: (round(p[0], digits), round(p[1], digits))  # noqa: E731
    ends: dict = {}
    for k, (a, b) in enumerate(segs):
        ends.setdefault(key(a), []).append(k)
        ends.setdefault(key(b), []).append(k)
    used = [False] * len(segs)
    out = []

    def grow(line):
        while True:
            nxt = next((k for k in ends.get(key(line[-1]), []) if not used[k]), None)
            if nxt is None:
                return
            used[nxt] = True
            a, b = segs[nxt]
            line.append(b if key(a) == key(line[-1]) else a)

    for k, (a, b) in enumerate(segs):
        if used[k]:
            continue
        used[k] = True
        line = [a, b]
        grow(line)
        line.reverse()
        grow(line)
        out.append(line)
    return out


# A part with more faces, or more free-form edges (where holes cut curved walls), than these is projected on
# its mesh: the exact hidden-line removal takes a minute or more on such a part.
MESH_FACES = 40
MESH_SPLINES = 8


def _project_shape(shape, view: View, center: np.ndarray):
    from build123d import Vector

    if len(shape.faces()) > MESH_FACES or sum(e.geom_type.name == "BSPLINE" for e in shape.edges()) > MESH_SPLINES:
        if view.hidden:
            return _project_mesh(shape, view, center, hidden=True, fine=True)
        return _project_mesh(shape, view, center, fine=True), []

    eye = center + view.n * 1000.0
    out = shape.drawing_view(Vector(*eye), Vector(*view.up), Vector(*center))
    vis = [_edge_points(e, center, view) for e in out.visible]
    hid = [_edge_points(e, center, view) for e in out.hidden] if view.hidden else []
    return vis, hid


def _bounds(polys):
    pts = np.array([p for poly in polys for p in poly]) if polys else np.zeros((1, 2))
    return (float(pts[:, 0].min()), float(pts[:, 1].min())), (float(pts[:, 0].max()), float(pts[:, 1].max()))


# ── the drawing ──────────────────────────────────────────────────────────────


class Drawing:
    def __init__(self, bench: Bench, part: str, *, title: str, number: str = "", material: str = "",
                 finish: str = "", revision: str = "A", sheet: str = "A3", scale: float | None = None,
                 drawn_by: str = "provebench", tolerances: str = "ISO 2768-m", notes: list[str] | None = None,
                 filename: str = "drawing"):
        if part not in bench.parts:
            raise ValueError(f'No part "{part}" on the bench.')
        self.bench = bench
        self.part = part
        self.shape = bench.parts[part].shape
        self.title = title
        self.number = number
        self.material = material or bench.parts[part].made_of or bench.parts[part].material
        self.finish = finish
        self.revision = revision
        self.size = SHEETS[sheet]
        self.sheet_name = sheet
        self.fixed_scale = scale
        self.drawn_by = drawn_by
        self.tolerances = tolerances
        self.notes = notes or []
        self.filename = filename
        bb = self.shape.bounding_box()
        self.center = np.array([(bb.min.X + bb.max.X) / 2, (bb.min.Y + bb.max.Y) / 2, (bb.min.Z + bb.max.Z) / 2])
        self.views: dict[str, View] = {}
        self.steps: list[str] = ["Views and section", "Sheet layout"]
        self._step = 2
        self._ops: list[tuple] = []  # (step, method, args)
        self.dims: list[dict] = []
        self.groups: list[Group] = []
        self.scale = 1.0
        self._built = False
        self._mass = None
        self.sheet_text = "1 / 1"  # a sheet of a larger set says which one

    # ── authoring ────────────────────────────────────────────────────────────

    def step(self, title: str) -> None:
        """Everything added after this belongs to a new step of the drawing (for presenting it)."""
        self.steps.append(title)
        self._step = len(self.steps)

    def view(self, name: str, label: str | None = None, *, direction=None, up=None, hidden: bool = True) -> View:
        """An orthographic view: front, back, top, bottom, left, right; or a direction of your own."""
        if name in self.views:
            raise ValueError(f'There is already a view "{name}".')
        n, u = VIEWS.get(name, (None, None))
        n = np.asarray(direction if direction is not None else n, float)
        u = np.asarray(up if up is not None else u, float)
        v = View(name, label or name.capitalize(), n / np.linalg.norm(n), u / np.linalg.norm(u), hidden=hidden)
        self.views[name] = v
        return v

    def iso(self, name: str = "iso", label: str = "Isometric", *, direction=(1, -1, 1), scale: float = 0.6) -> View:
        v = self.view(name, label, direction=direction, up=(0, 0, 1), hidden=False)
        v.kind, v.scale_factor = "iso", scale
        return v

    def section(self, name: str, letter: str, *, through, normal, look: str | None = None, on: View | None = None) -> View:
        """
        A full section: the part cut by the plane through `through` with `normal`, seen from the
        side the normal points to (the material behind the plane is kept). `on` is the view that
        shows the cutting-plane line.
        """
        n = np.asarray(normal, float)
        n = n / np.linalg.norm(n)
        up = np.array([0, 0, 1.0]) if abs(n[2]) < 0.9 else np.array([0, 1.0, 0])
        v = self.view(name, f"Section {letter}-{letter}", direction=n, up=up, hidden=False)
        v.kind = "section"
        v.section = {"letter": letter, "point": np.asarray(through, float), "normal": n, "on": on.name if on else None}
        return v

    def _op(self, method: str, **kw) -> None:
        self._ops.append((self._step, method, kw))

    def length(self, view: View, label: str, *, axis: str, claim: float | str, side: str = "bottom",
               tol: str = "", decimals: int | None = None) -> None:
        """The overall size of the part along x, y or z, dimensioned on a view."""
        a = self.bench.annotate(label, "length", self.part, axis=axis, claim=claim, on_model=False)
        self._op("length", view=view, ann=a, axis=axis, side=side, tol=tol, decimals=decimals)

    def distance(self, view: View, label: str, refs: list[str], *, claim: float | str, side: str = "bottom",
                 tol: str = "", decimals: int | None = None, orient: str | None = None) -> None:
        """A distance between two faces (planes or axes), dimensioned on a view."""
        a = self.bench.annotate(label, "distance", refs, claim=claim, on_model=False)
        self._op("distance", view=view, ann=a, refs=refs, side=side, tol=tol, decimals=decimals, orient=orient)

    def diameter(self, view: View, label: str, ref: str, *, claim: float | str, tol: str = "", count: int = 1,
                 thru: bool = False, depth: float | None = None, cbore: tuple | None = None,
                 csk: tuple | None = None, angle: float = 45.0, fcf: tuple | None = None, length: float = 14.0,
                 decimals: int | None = None) -> None:
        """
        A diameter (or a hole callout) with a leader: count×, THRU or depth, counterbore
        (Ø, depth), countersink (Ø, angle); fcf = (symbol, tolerance, datums...) for a
        feature control frame under it, e.g. ("pos", "Ø0.1{mmc}", "A", "B", "C").
        """
        a = self.bench.annotate(label, "diameter", ref, claim=claim, on_model=False)
        self._op("diameter", view=view, ann=a, ref=ref, tol=tol, count=count, thru=thru, depth=depth, cbore=cbore,
                 csk=csk, angle=angle, fcf=fcf, length=length, decimals=decimals)

    def radius(self, view: View, label: str, ref: str, *, claim: float | str, angle: float = 45.0,
               length: float = 10.0) -> None:
        a = self.bench.annotate(label, "radius", ref, claim=claim, on_model=False)
        self._op("radius", view=view, ann=a, ref=ref, angle=angle, length=length)

    def datum(self, view: View, letter: str, ref: str, *, side: str = "bottom", along: float = 0.3,
              length: float = 9.0) -> None:
        """A datum feature symbol on a face (seen edge-on in the view)."""
        self._op("datum", view=view, letter=letter, ref=ref, side=side, along=along, length=length)

    def fcf(self, view: View, ref: str, symbol: str, tolerance: str, *datums: str, side: str = "right",
            length: float = 10.0, along: float = 0.75) -> None:
        """A feature control frame with a leader to a face: flatness, perpendicularity, position…"""
        self._op("fcf", view=view, ref=ref, symbol=symbol, tolerance=tolerance, datums=datums, side=side, length=length,
                 along=along)

    def note(self, view: View, text: str, ref: str, *, angle: float = 45.0, length: float = 12.0) -> None:
        """A leader note on a face that is not a measured number (a chamfer, a finish, a thread)."""
        self._op("note", view=view, text=text, ref=ref, angle=angle, length=length)

    def mass(self, claim: float | str | None = None) -> None:
        """Put the mass (measured twice) in the title block."""
        self._mass = self.bench.annotate("Mass", "mass", self.part, claim=claim, on_model=False)

    # ── building ─────────────────────────────────────────────────────────────

    def build(self, *, files: bool = True) -> None:
        """
        Project the views, lay out the sheet, place the dimensions; the files are written on save.
        With files=False the sheet is only drawn (it is one sheet of a larger set, see buildplan).
        """
        if self._built:
            raise ValueError("This drawing is already built.")
        self._built = True
        if not self.views:
            raise ValueError("Add at least one view.")
        for v in self.views.values():
            shape = self.shape
            if v.kind == "section":
                shape = self._cut(v)
            if shape is None or getattr(shape, "is_empty", False) or not shape.faces():
                raise ValueError(f"View {v.name}: nothing to project (is the section plane through the part?).")
            v.visible_edges, v.hidden_edges = _project_shape(shape, v, self.center)
            v.bounds = _bounds(v.visible_edges + v.hidden_edges)
            if v.kind == "section":
                v.cut_rings = self._cut_rings(shape, v)
        self._layout()
        self.groups = []
        self._draw_sheet()
        for v in self.views.values():
            self._draw_view(v)
        for step, method, kw in self._ops:
            getattr(self, f"_draw_{method}")(step, **kw)
        for v in self.views.values():
            if v.kind == "section" and v.section["on"]:
                self._draw_cutting_plane(v)
        for v in self.views.values():
            self._draw_view_label(v)
        self._draw_title_block()
        if not files:
            return
        self.bench.extras["drawing"] = {
            "file": f"{self.filename}.svg",
            "pdf": f"{self.filename}.pdf",
            "title": self.title,
            "number": self.number,
            "sheet": self.sheet_name,
            "size": list(self.size),
            "scale": self.scale_text,
            "steps": self.steps,
            "dimensions": self.dims,
        }
        self.bench.write_file("Drawing (SVG)", f"{self.filename}.svg", self.write_svg)
        self.bench.write_file("Drawing (PDF)", f"{self.filename}.pdf", self.write_pdf)

    # section geometry

    def _cut(self, v: View):
        from build123d import Box, Location, Plane

        n = v.section["normal"]
        p = v.section["point"]
        bb = self.shape.bounding_box()
        big = 4 * max(bb.size.X, bb.size.Y, bb.size.Z) + 10
        # A half-space box behind the plane (opposite the normal), so the viewer looks at the cut face.
        plane = Plane(origin=tuple(p), z_dir=tuple(-n))
        half = plane * Box(big, big, big).moved(Location((0, 0, big / 2)))
        return self.shape & half

    def _cut_rings(self, cut, v: View):
        rings = []
        n, p = v.section["normal"], v.section["point"]
        for f in cut.faces():
            feat = K.face_feature(f)
            if feat["kind"] != "plane" or abs(abs(feat["normal"] @ n) - 1) > 1e-6:
                continue
            if abs((feat["point"] - p) @ n) > 1e-4:
                continue
            for w in [f.outer_wire(), *f.inner_wires()]:
                ring = []
                for e in w.edges():
                    pts = [e.position_at(float(t)) for t in (np.linspace(0, 1, 2) if e.geom_type.name == "LINE"
                                                              else np.linspace(0, 1, 32))]
                    ring.extend(v.local((q.X, q.Y, q.Z), self.center) for q in pts)
                rings.append(ring)
        return rings

    # layout

    def _layout(self) -> None:
        """
        Third-angle projection: the top view above the front view, the right view to its right,
        sections further right, isometric views in the free space at the top right.
        """
        W, H = self.size
        left, right, top, bottom = 20.0, W - 20.0, 20.0, H - 52.0
        vs = self.views

        def size(v, s):
            (x0, y0), (x1, y1) = v.bounds
            return (x1 - x0) * s * v.scale_factor, (y1 - y0) * s * v.scale_factor

        main = [vs[k] for k in ("front", "right", "left") if k in vs] + [v for v in vs.values() if v.kind == "section"]
        upper = [vs[k] for k in ("top",) if k in vs]
        isos = [v for v in vs.values() if v.kind == "iso"]
        others = [v for v in vs.values() if v not in main + upper + isos]
        main += others
        gap = 34.0

        def fits(s):
            w = sum(size(v, s)[0] for v in main) + gap * (len(main) + 1)
            h_main = max((size(v, s)[1] for v in main), default=0)
            h_up = max([size(v, s)[1] for v in upper] + [size(v, s)[1] for v in isos], default=0)
            iso_w = sum(size(v, s)[0] for v in isos) + gap * len(isos)
            up_w = sum(size(v, s)[0] for v in upper) + gap + (size(main[0], s)[0] if main else 0) * 0
            return w <= right - left and h_main + h_up + 3 * 20 <= bottom - top and up_w + iso_w <= right - left

        if self.fixed_scale:
            s = self.fixed_scale
        else:
            s = next((c for c in SCALES if fits(c)), SCALES[-1])
        self.scale = s
        for v in vs.values():
            v.scale = s * v.scale_factor
        h_main = max((size(v, s)[1] for v in main), default=0)
        h_up = max([size(v, s)[1] for v in upper] + [size(v, s)[1] for v in isos], default=0)
        free = (bottom - top) - h_main - h_up
        y_up = top + free * 0.3 + h_up / 2
        y_main = bottom - free * 0.32 - h_main / 2
        total_w = sum(size(v, s)[0] for v in main)
        g = ((right - left) - total_w) / (len(main) + 1)
        x = left + g
        for v in main:
            w, _ = size(v, s)
            (x0, y0), (x1, y1) = v.bounds
            v.origin = (x + w / 2 - (x0 + x1) / 2 * v.scale, y_main + (y0 + y1) / 2 * v.scale)
            x += w + g
        for v in upper:
            # Above the front view, aligned with it.
            front = vs.get("front") or main[0]
            (x0, y0), (x1, y1) = v.bounds
            v.origin = (front.origin[0], y_up + (y0 + y1) / 2 * v.scale)
        if isos:
            start = max((v.box_sheet()[2] for v in upper), default=left) + g
            room = right - start
            iso_w = sum(size(v, s)[0] for v in isos)
            gi = (room - iso_w) / (len(isos) + 1)
            x = start + gi
            for v in isos:
                w, _ = size(v, s)
                (x0, y0), (x1, y1) = v.bounds
                v.origin = (x + w / 2 - (x0 + x1) / 2 * v.scale, y_up + (y0 + y1) / 2 * v.scale)
                x += w + gi

    @property
    def scale_text(self) -> str:
        s = self.scale
        if s >= 1:
            return f"{fmt(s)}:1"
        return f"1:{fmt(1 / s)}"

    # ── drawing primitives on views ──────────────────────────────────────────

    def _group(self, step, check=None, balloon=None, role="") -> Group:
        g = Group(step, check, balloon, role)
        self.groups.append(g)
        return g

    def _draw_sheet(self) -> None:
        W, H = self.size
        g = self._group(2, role="sheet")
        g.path([(10, 10), (W - 10, 10), (W - 10, H - 10), (10, H - 10)], "frame", closed=True)
        g.path([(5, 5), (W - 5, 5), (W - 5, H - 5), (5, H - 5)], "border", closed=True)
        cols, rows = 8, 6
        for i in range(cols + 1):
            x = 10 + (W - 20) * i / cols
            if 0 < i < cols:
                g.line((x, 5), (x, 10), "border")
                g.line((x, H - 10), (x, H - 5), "border")
            if i < cols:
                xc = 10 + (W - 20) * (i + 0.5) / cols
                g.text(xc, 8.6, str(i + 1), 2.6, "middle", color="#333")
                g.text(xc, H - 6.4, str(i + 1), 2.6, "middle", color="#333")
        for j in range(rows + 1):
            y = 10 + (H - 20) * j / rows
            if 0 < j < rows:
                g.line((5, y), (10, y), "border")
                g.line((W - 10, y), (W - 5, y), "border")
            if j < rows:
                yc = 10 + (H - 20) * (j + 0.5) / rows + 0.9
                g.text(7.5, yc, "ABCDEF"[j], 2.6, "middle", color="#333")
                g.text(W - 7.5, yc, "ABCDEF"[j], 2.6, "middle", color="#333")
        # Centring marks.
        for x, y, dx, dy in ((W / 2, 5, 0, 1), (W / 2, H - 5, 0, -1), (5, H / 2, 1, 0), (W - 5, H / 2, -1, 0)):
            g.line((x, y), (x + dx * 10, y + dy * 10), "frame")

    def _draw_view(self, v: View) -> None:
        g = self._group(1, role=f"view:{v.name}")
        for poly in v.hidden_edges:
            g.path([v.sheet(p) for p in poly], "hidden")
        if v.cut_rings:
            g.hatch([[v.sheet(p) for p in r] for r in v.cut_rings], 45.0, 1.4)
        for poly in v.visible_edges:
            g.path([v.sheet(p) for p in poly], "visible" if v.kind != "iso" else "thin")
        if v.kind != "iso":
            self._center_lines(g, v)

    def _draw_view_label(self, v: View) -> None:
        """The view's name under it, below any dimensions on that side."""
        g = self._group(1, role=f"label:{v.name}")
        x0, y0, x1, y1 = v.box_sheet()
        cx = (x0 + x1) / 2
        y = y1 + v.used["bottom"] + 9
        g.text(cx, y, v.label.upper(), 3.0, "middle", bold=True)
        if v.kind == "section":
            g.text(cx, y + 4.2, f"SCALE {self.scale_text}", 2.4, "middle", color="#333")
        elif v.kind == "iso":
            g.text(cx, y + 4.2, "NOT TO SCALE", 2.2, "middle", color="#333")

    def _center_lines(self, g: Group, v: View) -> None:
        """Centre marks on holes seen end-on, axis lines on holes seen from the side."""
        seen = []
        shape = self.shape if v.kind != "section" else self._cut(v)
        for f in shape.faces():
            feat = K.face_feature(f)
            if feat["kind"] != "axis" or feat.get("radius") is None or "major" in feat:
                continue
            d = feat["dir"] / np.linalg.norm(feat["dir"])
            c = feat["point"]
            key = None
            if abs(d @ v.n) > 0.999:
                uv = v.local(c, self.center)
                key = ("end", round(uv[0], 3), round(uv[1], 3))
                r = feat["radius"]
                if key in seen:
                    continue
                seen.append(key)
                # Use the biggest circle on this axis.
                r = max([r] + [K.face_feature(o)["radius"] or 0 for o in shape.faces()
                               if K.face_feature(o)["kind"] == "axis" and K.face_feature(o).get("radius")
                               and abs(abs(K.face_feature(o)["dir"] @ v.n) - 1) < 1e-3
                               and np.allclose(v.local(K.face_feature(o)["point"], self.center), uv, atol=1e-3)])
                ext = 2.5 / v.scale
                p = v.sheet(uv)
                L = (r + ext) * v.scale
                g.line((p[0] - L, p[1]), (p[0] + L, p[1]), "center")
                g.line((p[0], p[1] - L), (p[0], p[1] + L), "center")
            elif abs(d @ v.n) < 1e-3:
                # Axis in the view plane: a line along it over the face's extent.
                ts = []
                for vert in f.vertices():
                    ts.append((np.array([vert.X, vert.Y, vert.Z]) - c) @ d)
                if not ts:
                    continue
                t0, t1 = min(ts), max(ts)
                a = v.local(c + d * t0, self.center)
                b = v.local(c + d * t1, self.center)
                key = ("side", round(a[0], 2), round(a[1], 2), round(b[0], 2), round(b[1], 2))
                if key in seen:
                    continue
                seen.append(key)
                pa, pb = np.array(v.sheet(a)), np.array(v.sheet(b))
                u = (pb - pa) / (np.linalg.norm(pb - pa) or 1)
                g.line(pa - u * 3, pb + u * 3, "center")

    # ── geometry helpers ─────────────────────────────────────────────────────

    def _face(self, ref: str):
        return self.bench._face(ref)

    def _face_points(self, ref: str, v: View) -> np.ndarray:
        """The face's vertices (and some edge points) in view mm."""
        f = self._face(ref)
        pts = []
        for e in f.edges():
            for t in np.linspace(0, 1, 9):
                q = e.position_at(float(t))
                pts.append(v.local((q.X, q.Y, q.Z), self.center))
        return np.array(pts)

    def _feature_uv(self, ref: str, v: View) -> tuple[np.ndarray, dict]:
        feat = K.face_feature(self._face(ref))
        return np.array(v.local(feat["point"], self.center)), feat

    # ── dimensions ───────────────────────────────────────────────────────────

    def _value_text(self, ann, tol: str, decimals: int | None, prefix: str = "") -> str:
        v = ann.claim if ann.claim is not None else ann.kernel
        return f"{prefix}{fmt(v, decimals)}{(' ' + tol) if tol else ''}"

    def _record(self, ann, text: str, view: View, g: Group) -> int:
        n = len(self.dims) + 1
        self.dims.append({"n": n, "label": ann.label, "annotation": ann.id, "check": f"ann_{ann.id}", "text": text,
                          "view": view.name, "kind": ann.kind, "claim": ann.claim, "step": g.step})
        g.check, g.balloon = f"ann_{ann.id}", n
        return n

    def _balloon(self, g: Group, c, n: int) -> None:
        g.circle(c, 2.6, "thin", fill="#fff", role="balloon")
        g.text(c[0], c[1] + 1.0, str(n), 2.7, "middle", bold=True)

    def _linear(self, step, view: View, ann, a_uv, b_uv, orient: str, side: str, text: str) -> None:
        """A linear dimension between two view points, horizontal or vertical, on one side of the view."""
        g = self._group(step)
        n = self._record(ann, text, view, g)
        a, b = np.array(view.sheet(a_uv)), np.array(view.sheet(b_uv))
        x0, y0, x1, y1 = view.box_sheet()
        step_out = 8.0
        view.used[side] += step_out
        off = view.used[side] + 2.0
        size = 3.2
        tw = text_width(text, size)
        if orient == "h":
            yl = (y1 + off) if side == "bottom" else (y0 - off)
            sgn = 1 if side == "bottom" else -1
            for p in (a, b):
                g.line((p[0], p[1] + sgn * 1.0), (p[0], yl + sgn * 1.8), "dim")
            lo, hi = sorted([a[0], b[0]])
            inside = hi - lo > tw + 7
            if inside:
                g.line((lo, yl), (hi, yl), "dim")
                g.arrow((lo, yl), (-1, 0))
                g.arrow((hi, yl), (1, 0))
                tx = (lo + hi) / 2
            else:
                g.line((lo - 6, yl), (hi + 6, yl), "dim")
                g.arrow((lo, yl), (1, 0))
                g.arrow((hi, yl), (-1, 0))
                tx = hi + 8 + tw / 2
            g.text(tx, yl - 1.0, text, size, "middle")
            self._balloon(g, (tx + tw / 2 + 4.2, yl - 2.2), n)
        else:
            xl = (x1 + off) if side == "right" else (x0 - off)
            sgn = 1 if side == "right" else -1
            for p in (a, b):
                g.line((p[0] + sgn * 1.0, p[1]), (xl + sgn * 1.8, p[1]), "dim")
            lo, hi = sorted([a[1], b[1]])
            inside = hi - lo > tw + 7
            if inside:
                g.line((xl, lo), (xl, hi), "dim")
                g.arrow((xl, lo), (0, -1))
                g.arrow((xl, hi), (0, 1))
                ty = (lo + hi) / 2
            else:
                g.line((xl, lo - 6), (xl, hi + 6), "dim")
                g.arrow((xl, lo), (0, 1))
                g.arrow((xl, hi), (0, -1))
                ty = lo - 8 - tw / 2
            g.text(xl - 1.0, ty, text, size, "middle", rot=-90)
            self._balloon(g, (xl - 2.2, ty - tw / 2 - 4.2), n)

    def _draw_length(self, step, view, ann, axis, side, tol, decimals):
        bb = self.shape.bounding_box()
        k = "xyz".index(axis)
        lo = np.array([bb.min.X, bb.min.Y, bb.min.Z])
        hi = lo.copy()
        hi[k] = [bb.max.X, bb.max.Y, bb.max.Z][k]
        # Measure at the edge of the part nearest the chosen side.
        a, b = np.array(view.local(lo, self.center)), np.array(view.local(hi, self.center))
        orient = "h" if abs(b[0] - a[0]) >= abs(b[1] - a[1]) else "v"
        (bx0, by0), (bx1, by1) = view.bounds
        if orient == "h":
            yy = by0 if side == "bottom" else by1
            a[1] = b[1] = yy
        else:
            xx = bx1 if side == "right" else bx0
            a[0] = b[0] = xx
        self._linear(step, view, ann, a, b, orient, side, self._value_text(ann, tol, decimals))

    def _draw_distance(self, step, view, ann, refs, side, tol, decimals, orient):
        fa, fb = (K.face_feature(self._face(r)) for r in refs)
        pa, pb = self._face_points(refs[0], view), self._face_points(refs[1], view)

        def anchor(feat, pts):
            # A point of the feature in the view: the axis (centre) or the plane's edge-on line.
            if feat["kind"] == "axis":
                return np.array(view.local(feat["point"], self.center))
            return pts.mean(axis=0)

        a, b = anchor(fa, pa), anchor(fb, pb)
        if orient is None:
            orient = "h" if abs(b[0] - a[0]) >= abs(b[1] - a[1]) else "v"
        # Start the extension lines at the extreme of each feature towards the dimension side.
        if orient == "h":
            for p, pts, feat in ((a, pa, fa), (b, pb, fb)):
                if feat["kind"] == "plane":
                    p[1] = pts[:, 1].min() if side == "bottom" else pts[:, 1].max()
        else:
            for p, pts, feat in ((a, pa, fa), (b, pb, fb)):
                if feat["kind"] == "plane":
                    p[0] = pts[:, 0].max() if side == "right" else pts[:, 0].min()
        self._linear(step, view, ann, a, b, orient, side, self._value_text(ann, tol, decimals))

    def _leader(self, g: Group, tip, angle: float, length: float, lines: list[str], n: int | None,
                fcf: tuple | None = None, view: View | None = None) -> None:
        """A leader from a point on a feature out at an angle, a shoulder, and the callout text."""
        tip = np.asarray(tip, float)
        d = np.array([math.cos(math.radians(angle)), -math.sin(math.radians(angle))])
        elbow = tip + d * length
        right = d[0] >= 0
        shoulder = elbow + np.array([4.0 if right else -4.0, 0])
        if view is not None:
            # Keep the text clear of the dimensions stacked beside the view.
            x0, y0, x1, y1 = view.box_sheet()
            if y0 - 4 <= elbow[1] <= y1 + 4:
                if right and view.used["right"] and shoulder[0] < x1 + view.used["right"] + 4:
                    shoulder[0] = x1 + view.used["right"] + 4
                if not right and view.used["left"] and shoulder[0] > x0 - view.used["left"] - 4:
                    shoulder[0] = x0 - view.used["left"] - 4
        g.line(tip, elbow, "dim")
        g.line(elbow, shoulder, "dim")
        g.arrow(tip, -d)
        size = 3.2
        widths = [text_width(s, size) for s in lines]
        w = max(widths)
        x = shoulder[0] + (1.2 if right else -1.2 - w)
        y = shoulder[1] - 1.0
        for i, s in enumerate(lines):
            self._rich_text(g, x, y + i * (size + 1.6), s, size)
        if n is not None:
            bx = x + w + 4.2 if right else x - 4.2
            self._balloon(g, (bx, y - size * 0.35), n)
        if fcf:
            self._fcf_box(g, x, y + len(lines) * (size + 1.6) - size + 0.4, fcf)

    def _rich_text(self, g: Group, x: float, y: float, s: str, size: float, anchor="start", bold=False) -> None:
        """Text with GD&T symbols, drawn left to right from x (baseline y)."""
        if anchor != "start":
            w = text_width(s, size, bold)
            x -= w / 2 if anchor == "middle" else w
        for kind, val in _tokens(s):
            if kind == "text":
                if val:
                    g.text(x, y, val, size, "start", bold=bold)
                    x += text_width(val, size, bold)
            else:
                x += 0.12 * size
                self._symbol(g, val, x, y, size)
                x += SYMBOL_W[val] * size + 0.13 * size

    def _symbol(self, g: Group, name: str, x: float, y: float, size: float) -> None:
        """GD&T and hole symbols as lines, so they look the same in SVG and PDF."""
        h = size * 0.72
        w = SYMBOL_W[name] * size
        top, bot = y - h, y
        if name == "cbore":  # ⌴
            g.path([(x, top), (x, bot), (x + w, bot), (x + w, top)], "thin")
            g.path([(x + w * 0.25, top), (x + w * 0.25, bot - h * 0.45), (x + w * 0.75, bot - h * 0.45),
                    (x + w * 0.75, top)], "thin")
        elif name == "csk":  # ⌵
            g.path([(x, top), (x + w / 2, bot), (x + w, top)], "thin")
        elif name == "depth":  # ↧
            g.line((x + w / 2, top), (x + w / 2, bot), "thin")
            g.line((x, bot), (x + w, bot), "thin")
            g.path([(x + w * 0.15, bot - h * 0.4), (x + w / 2, bot), (x + w * 0.85, bot - h * 0.4)], "thin")
        elif name == "pos":  # ⌖
            c = (x + w / 2, y - h / 2)
            g.circle(c, h * 0.36, "thin")
            g.line((c[0] - h / 2, c[1]), (c[0] + h / 2, c[1]), "thin")
            g.line((c[0], c[1] - h / 2), (c[0], c[1] + h / 2), "thin")
        elif name == "flat":  # ⏥
            g.path([(x + w * 0.25, top + h * 0.2), (x + w, top + h * 0.2), (x + w * 0.75, bot - h * 0.2),
                    (x, bot - h * 0.2)], "thin", closed=True)
        elif name == "perp":  # ⊥
            g.line((x + w / 2, top), (x + w / 2, bot), "thin")
            g.line((x, bot), (x + w, bot), "thin")
        elif name == "par":  # ∥
            g.line((x + w * 0.2, bot), (x + w * 0.5, top), "thin")
            g.line((x + w * 0.5, bot), (x + w * 0.8, top), "thin")
        elif name == "circ":  # ○
            g.circle((x + w / 2, y - h / 2), h * 0.45, "thin")
        elif name == "mmc":  # Ⓜ
            c = (x + w / 2, y - h / 2)
            g.circle(c, h * 0.55, "thin")
            g.text(c[0], c[1] + h * 0.3, "M", size * 0.62, "middle")

    def _fcf_box(self, g: Group, x: float, y: float, fcf: tuple) -> float:
        """A feature control frame from (x, y) top-left; returns its width."""
        symbol, tol, *datums = fcf
        size, hgt = 3.0, 5.2
        cells = [("sym", symbol)] + [("text", tol)] + [("text", d) for d in datums]
        x0 = x
        for kind, val in cells:
            w = (SYMBOL_W[val] * size + 2.6) if kind == "sym" else text_width(val, size) + 2.8
            g.path([(x, y), (x + w, y), (x + w, y + hgt), (x, y + hgt)], "thin", closed=True)
            if kind == "sym":
                self._symbol(g, val, x + 1.3, y + hgt - 1.25, size)
            else:
                self._rich_text(g, x + 1.4, y + hgt - 1.35, val, size)
            x += w
        return x - x0

    def _circle_tip(self, view: View, ref: str, angle: float) -> tuple[np.ndarray, float, dict]:
        uv, feat = self._feature_uv(ref, view)
        r = feat.get("radius") or 0.0
        d = np.array([math.cos(math.radians(angle)), math.sin(math.radians(angle))])
        n_dir = feat["dir"] / np.linalg.norm(feat["dir"])
        if abs(n_dir @ view.n) > 0.99:
            tip = view.sheet(uv + d * r)
        else:
            # Seen from the side: point at the outline of the cylinder (its silhouette line).
            pts = self._face_points(ref, view)
            ax = np.array([n_dir @ view.x, n_dir @ view.y])
            perp = np.array([-ax[1], ax[0]])
            proj = (pts - uv) @ perp
            tip = view.sheet(uv + perp * proj.max() + ax * ((pts - uv) @ ax).mean())
        return np.array(tip), r, feat

    def _draw_diameter(self, step, view, ann, ref, tol, count, thru, depth, cbore, csk, angle, fcf, length, decimals):
        g = self._group(step)
        tip, r, _ = self._circle_tip(view, ref, angle)
        main = f"{count}× " if count > 1 else ""
        main += self._value_text(ann, tol, decimals, "Ø")
        if thru:
            main += " THRU"
        elif depth:
            main += f" {{depth}} {fmt(depth)}"
        lines = [main]
        if cbore:
            lines.append(f"{{cbore}} Ø{fmt(cbore[0])} {{depth}} {fmt(cbore[1])}")
        if csk:
            lines.append(f"{{csk}} Ø{fmt(csk[0])} × {fmt(csk[1])}°")
        n = self._record(ann, " / ".join(lines), view, g)
        self._leader(g, tip, angle, length, lines, n, fcf, view)

    def _draw_radius(self, step, view, ann, ref, angle, length):
        g = self._group(step)
        tip, r, _ = self._circle_tip(view, ref, angle)
        text = f"R{fmt(ann.claim if ann.claim is not None else ann.kernel)}"
        n = self._record(ann, text, view, g)
        self._leader(g, tip, angle, length, [text], n, view=view)

    def _plane_edge(self, view: View, ref: str, side: str, along: float) -> tuple[np.ndarray, np.ndarray]:
        """A point on a face seen edge-on, at `along` (0…1) of its extent, and the outward direction."""
        pts = self._face_points(ref, view)
        feat = K.face_feature(self._face(ref))
        nrm = np.array([feat["normal"] @ view.x, feat["normal"] @ view.y])
        if np.linalg.norm(nrm) < 1e-6:
            nrm = {"bottom": np.array([0, -1.0]), "top": np.array([0, 1.0]), "left": np.array([-1.0, 0]),
                   "right": np.array([1.0, 0])}[side]
        nrm = nrm / np.linalg.norm(nrm)
        t = np.array([-nrm[1], nrm[0]])
        s = (pts @ t)
        p = pts[np.argmin(np.abs(s - (s.min() + (s.max() - s.min()) * along)))]
        p = p + nrm * ((pts - p) @ nrm).max()
        sheet_p = np.array(view.sheet(p))
        out = np.array([nrm[0], -nrm[1]])
        return sheet_p, out

    def _draw_datum(self, step, view, letter, ref, side, along, length):
        length = max(length, view.used.get(side, 0) + 8)
        g = self._group(step, role=f"datum:{letter}")
        p, out = self._plane_edge(view, ref, side, along)
        # Filled triangle on the face, a stem, and the letter in a box.
        t = np.array([-out[1], out[0]])
        g.path([p + t * 1.7, p - t * 1.7, p + out * 2.6], "thin", closed=True, fill="#000")
        end = p + out * (length - 3.0)
        g.line(p + out * 2.6, end, "thin")
        c = end + out * 3.0
        s = 6.0
        g.path([(c[0] - s / 2, c[1] - s / 2), (c[0] + s / 2, c[1] - s / 2), (c[0] + s / 2, c[1] + s / 2),
                (c[0] - s / 2, c[1] + s / 2)], "thin", closed=True, fill="#fff")
        g.text(c[0], c[1] + 1.3, letter, 3.6, "middle", bold=True)

    def _draw_fcf(self, step, view, ref, symbol, tolerance, datums, side, length, along):
        length = max(length, view.used.get(side, 0) + 8)
        g = self._group(step, role="fcf")
        feat = K.face_feature(self._face(ref))
        if feat["kind"] == "plane":
            p, out = self._plane_edge(view, ref, side, along)
        else:
            p, _, _ = self._circle_tip(view, ref, 30)
            out = np.array([0.7, -0.7])
        g.arrow(p, -out)
        elbow = p + out * length
        g.line(p, elbow, "dim")
        fcf = (symbol, tolerance, *datums)
        # Measure the frame first, then place it beside the elbow.
        probe = Group(0)
        w = self._fcf_box(probe, 0, 0, fcf)
        if out[0] >= 0:
            x = elbow[0]
        else:
            x = elbow[0] - w
        self._fcf_box(g, x, elbow[1] - 2.6, fcf)

    def _draw_note(self, step, view, text, ref, angle, length):
        g = self._group(step, role="note")
        pts = self._face_points(ref, view)
        c = pts.mean(axis=0)
        d = np.array([math.cos(math.radians(angle)), math.sin(math.radians(angle))])
        # The point of the face furthest out in the leader's direction, so the leader starts on its edge.
        tip = pts[np.argmax((pts - c) @ d)]
        self._leader(g, view.sheet(tip), angle, length, [text], None, view=view)

    def _draw_cutting_plane(self, v: View) -> None:
        on = self.views[v.section["on"]]
        g = self._group(1, role="cutting-plane")
        n, p = v.section["normal"], v.section["point"]
        # The plane's trace in the other view: a line through p along (n × on.n).
        d = np.cross(n, on.n)
        if np.linalg.norm(d) < 1e-6:
            return
        d = d / np.linalg.norm(d)
        (x0, y0), (x1, y1) = on.bounds
        ext = max(x1 - x0, y1 - y0)
        a = np.array(on.sheet(on.local(p - d * ext, self.center)))
        b = np.array(on.sheet(on.local(p + d * ext, self.center)))
        # Clip to the view box plus a margin.
        bx0, by0, bx1, by1 = on.box_sheet()
        u = (b - a) / np.linalg.norm(b - a)
        t_lo, t_hi = -1e9, 1e9
        for k, (lo, hi) in enumerate(((bx0 - 5, bx1 + 5), (by0 - 5, by1 + 5))):
            if abs(u[k]) > 1e-9:
                t0, t1 = sorted(((lo - a[k]) / u[k], (hi - a[k]) / u[k]))
                t_lo, t_hi = max(t_lo, t0), min(t_hi, t1)
        a, b = a + u * t_lo, a + u * t_hi
        g.line(a, b, "cut")
        # Arrows point the way the section is looked at (against n), seen in the other view.
        sight = np.array([-(n @ on.x), n @ on.y])
        if np.linalg.norm(sight) < 1e-6:
            sight = np.array([1.0, 0])
        sight = sight / np.linalg.norm(sight)
        for end, sgn in ((a, 1), (b, -1)):
            g.line(end, end + u * sgn * 5, "cutend")
            base = end + u * sgn * 2.5
            g.line(base - sight * 7, base, "thin")
            g.arrow(base, sight, 3.0, 1.2)
            lp = base - sight * 10
            g.text(lp[0], lp[1] + 1.6, v.section["letter"], 4.2, "middle", bold=True)

    # ── title block ──────────────────────────────────────────────────────────

    def _draw_title_block(self) -> None:
        W, H = self.size
        g = self._group(2, role="title-block")
        y0, y1 = H - 42.0, H - 10.0
        x_tb = W - 190.0
        g.path([(10, y0), (W - 10, y0)], "frame")
        # Notes boxes along the bottom, like a production drawing.
        boxes = [
            ("GENERAL TOLERANCES", [f"Unless otherwise specified: {self.tolerances}.",
                                    "Dimensions in millimetres. Break sharp edges 0.2 max."]),
            ("MATERIAL & FINISH", [self.material or "—", self.finish or "—"]),
            ("NOTES", self.notes[:3] or ["Every dimension is checked on the 3D model twice."]),
        ]
        bw = (x_tb - 10) / len(boxes)
        for i, (head, lines) in enumerate(boxes):
            x = 10 + i * bw
            if i:
                g.line((x, y0), (x, y1), "border")
            g.text(x + 2.5, y0 + 5, head, 2.4, bold=True)
            for k, s in enumerate(lines):
                for j, chunk in enumerate(_wrap(s, bw - 5, 2.4)):
                    g.text(x + 2.5, y0 + 10.5 + (k * 2 + j) * 3.4, chunk, 2.4, color="#222")
        g.line((x_tb, y0), (x_tb, y1), "frame")
        mass = ""
        if self._mass is not None:
            mv = self._mass.claim if self._mass.claim is not None else self._mass.kernel
            mass = f"{mv:.1f} g" if mv is not None else "—"
            self._record(self._mass, mass, next(iter(self.views.values())), g)
            g.role = "title-block"
        cells = [
            # (x, y, w, h, label, value, value size, bold)
            (x_tb, y0, 120, 14, "TITLE", self.title.upper(), 5.2, True),
            (x_tb + 120, y0, 60, 14, "DRAWING NO.", self.number or "—", 3.6, True),
            (x_tb, y0 + 14, 40, 9, "MATERIAL", _short(self.material, 14), 2.6, False),
            (x_tb + 40, y0 + 14, 30, 9, "MASS", mass or "—", 2.8, False),
            (x_tb + 70, y0 + 14, 25, 9, "SCALE", self.scale_text, 2.8, False),
            (x_tb + 95, y0 + 14, 25, 9, "SIZE", self.sheet_name, 2.8, False),
            (x_tb + 120, y0 + 14, 30, 9, "REV", self.revision, 2.8, False),
            (x_tb + 150, y0 + 14, 30, 9, "SHEET", self.sheet_text, 2.8, False),
            (x_tb, y0 + 23, 40, 9, "DRAWN", self.drawn_by, 2.6, False),
            (x_tb + 40, y0 + 23, 30, 9, "DATE", _dt.date.today().isoformat(), 2.5, False),
            (x_tb + 70, y0 + 23, 50, 9, "UNITS", "mm", 2.8, False),
            (x_tb + 120, y0 + 23, 60, 9, "PROJECTION", "", 2.8, False),
        ]
        for x, y, w, h, label, value, size, bold in cells:
            g.path([(x, y), (x + w, y), (x + w, y + h), (x, y + h)], "border", closed=True)
            g.text(x + 1.6, y + 3.0, label, 1.9, color="#444")
            if value:
                g.text(x + 1.6, y + h - 2.0, value, size, bold=bold)
        # Third-angle projection symbol.
        px, py = x_tb + 150, y0 + 27.5
        g.path([(px - 6, py - 2), (px + 1, py - 3.2), (px + 1, py + 3.2), (px - 6, py + 2)], "thin", closed=True)
        g.circle((px + 6, py), 3.2, "thin")
        g.circle((px + 6, py), 1.6, "thin")
        g.line((px - 8, py), (px + 11, py), "center")

    # ── writers ──────────────────────────────────────────────────────────────

    def write_svg(self, path: str) -> None:
        W, H = self.size
        out = [
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}mm" height="{H}mm" viewBox="0 0 {W} {H}" '
            f'data-scale="{self.scale_text}">',
            '<defs><pattern id="pb-hatch" patternUnits="userSpaceOnUse" width="1.4" height="1.4" '
            'patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="1.4" stroke="#000" stroke-width="0.13"/>'
            "</pattern></defs>",
            f'<rect width="{W}" height="{H}" fill="#fff"/>',
            '<g font-family="Helvetica, Arial, sans-serif" stroke-linecap="round" stroke-linejoin="round">',
        ]
        for g in self.groups:
            attrs = f' data-step="{g.step}"'
            if g.check:
                attrs += f' data-check="{g.check}" data-balloon="{g.balloon}"'
            if g.role:
                attrs += f' data-role="{_esc(g.role)}"'
            out.append(f"<g{attrs}>")
            for it in g.items:
                out.append(_svg_item(it))
            out.append("</g>")
        out.append("</g></svg>")
        with open(path, "w", encoding="utf-8") as f:
            f.write("\n".join(out))

    def write_pdf(self, path: str) -> None:
        write_pdf_pages(path, [(self.groups, self.size)], self.title)


def pdf_content(groups, size) -> bytes:
    """The drawing operators of one sheet: its groups of paths, circles, texts and hatches."""
    W, H = size
    k = 72 / 25.4
    ops: list[str] = ["1 J 1 j"]

    def P(x, y):
        return f"{x * k:.2f} {(H - y) * k:.2f}"

    for g in groups:
        for it in g.items:
            d = it.data
            if it.kind == "path":
                w, dash = STYLE[d["style"]]
                ops.append(f"{w * k:.2f} w " + (f"[{' '.join(f'{x * k:.2f}' for x in dash)}] 0 d" if dash else "[] 0 d"))
                pts = d["pts"]
                seg = f"{P(*pts[0])} m " + " ".join(f"{P(*p)} l" for p in pts[1:])
                if d["closed"]:
                    seg += " h"
                if d["fill"]:
                    ops.append(("1 g " if d["fill"] == "#fff" else "0 g ") + seg + " B 0 g")
                else:
                    ops.append(seg + " S")
            elif it.kind == "circle":
                w, dash = STYLE[d["style"]]
                ops.append(f"{w * k:.2f} w " + (f"[{' '.join(f'{x * k:.2f}' for x in dash)}] 0 d" if dash else "[] 0 d"))
                cx, cy, r = d["c"][0], d["c"][1], d["r"]
                pts = [(cx + r * math.cos(a), cy + r * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 49)]
                seg = f"{P(*pts[0])} m " + " ".join(f"{P(*p)} l" for p in pts[1:]) + " h"
                if d["fill"]:
                    ops.append(("1 g " if d["fill"] == "#fff" else "0 g ") + seg + " B 0 g")
                else:
                    ops.append(seg + " S")
            elif it.kind == "text":
                s = d["s"]
                size = d["size"]
                w = text_width(s, size, d["bold"])
                dx = {"start": 0, "middle": -w / 2, "end": -w}[d["anchor"]]
                font = "/F2" if d["bold"] else "/F1"
                rot = math.radians(-d["rot"])  # SVG rotates clockwise with y down
                c, sn = math.cos(rot), math.sin(rot)
                x = d["x"] + dx * math.cos(math.radians(d["rot"]))
                y = d["y"] + dx * math.sin(math.radians(d["rot"]))
                gray = "0.2 g " if d["color"] not in ("#000", "#000000") else "0 g "
                ops.append(f"BT {gray}{font} {size * k:.2f} Tf {c:.4f} {sn:.4f} {-sn:.4f} {c:.4f} {P(x, y)} Tm "
                           f"({_pdf_str(s)}) Tj ET 0 g")
            elif it.kind == "hatch":
                rings = d["rings"]
                clip = " ".join(f"{P(*r[0])} m " + " ".join(f"{P(*p)} l" for p in r[1:]) + " h" for r in rings)
                xs = [p[0] for r in rings for p in r]
                ys = [p[1] for r in rings for p in r]
                x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
                lines = []
                sp = d["spacing"]
                span = (x1 - x0) + (y1 - y0)
                t = -span
                while t < span:
                    a = (x0 + t, y1)
                    b = (x0 + t + (y1 - y0), y0)
                    lines.append(f"{P(*a)} m {P(*b)} l")
                    t += sp * math.sqrt(2)
                ops.append(f"q {clip} W* n {STYLE['hatch'][0] * k:.2f} w [] 0 d " + " ".join(lines) + " S Q")
                # The outline of the cut face.
                for r in rings:
                    ops.append(f"{STYLE['visible'][0] * k:.2f} w [] 0 d {P(*r[0])} m " +
                               " ".join(f"{P(*p)} l" for p in r[1:]) + " h S")
    return "\n".join(ops).encode("cp1252", "replace")


def write_pdf_pages(path: str, pages, title: str) -> None:
    """One PDF with a page per sheet: pages are (groups, (width, height) mm) in order."""
    k = 72 / 25.4
    n = len(pages)
    # 1 catalog, 2 pages, 3-4 fonts, then per page: page and its contents; info last.
    kids = " ".join(f"{5 + 2 * i} 0 R" for i in range(n))
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Kids [{kids}] /Count {n} >>".encode(),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    ]
    for i, (groups, size) in enumerate(pages):
        W, H = size
        content = pdf_content(groups, size)
        objs.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {W * k:.2f} {H * k:.2f}] "
                    f"/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents {6 + 2 * i} 0 R >>".encode())
        objs.append(b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"\nendstream")
    objs.append(f"<< /Title ({_pdf_str(title)}) /Producer (provebench) >>".encode("cp1252", "replace"))
    buf = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for i, o in enumerate(objs, 1):
        offsets.append(len(buf))
        buf += f"{i} 0 obj\n".encode() + o + b"\nendobj\n"
    xref = len(buf)
    buf += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    for off in offsets:
        buf += f"{off:010d} 00000 n \n".encode()
    buf += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R /Info {len(objs)} 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    with open(path, "wb") as f:
        f.write(bytes(buf))


# ── helpers ──────────────────────────────────────────────────────────────────


def _esc(s: str) -> str:
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def _pdf_str(s: str) -> str:
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def _short(s: str, n: int) -> str:
    return s if len(s) <= n + 8 else s[: n + 7] + "…"


def _wrap(s: str, width: float, size: float) -> list[str]:
    words, lines, cur = s.split(), [], ""
    for w in words:
        t = f"{cur} {w}".strip()
        if text_width(t, size) > width and cur:
            lines.append(cur)
            cur = w
        else:
            cur = t
    if cur:
        lines.append(cur)
    return lines[:2] or [""]


def _svg_item(it: Item) -> str:
    d = it.data
    if it.kind == "path":
        w, dash = STYLE[d["style"]]
        pts = " ".join(f"{x:.3f},{y:.3f}" for x, y in d["pts"])
        tag = "polygon" if d["closed"] else "polyline"
        fill = d["fill"] or "none"
        da = f' stroke-dasharray="{" ".join(str(x) for x in dash)}"' if dash else ""
        return f'<{tag} points="{pts}" fill="{fill}" stroke="#000" stroke-width="{w}"{da} data-s="{d["style"]}"/>'
    if it.kind == "circle":
        w, dash = STYLE[d["style"]]
        cls = ' class="pb-balloon"' if d.get("role") == "balloon" else ""
        da = f' stroke-dasharray="{" ".join(str(x) for x in dash)}"' if dash else ""
        return (f'<circle cx="{d["c"][0]:.3f}" cy="{d["c"][1]:.3f}" r="{d["r"]:.3f}" fill="{d["fill"] or "none"}" '
                f'stroke="#000" stroke-width="{w}"{da}{cls}/>')
    if it.kind == "text":
        rot = f' transform="rotate({d["rot"]:g} {d["x"]:.3f} {d["y"]:.3f})"' if d["rot"] else ""
        weight = ' font-weight="bold"' if d["bold"] else ""
        return (f'<text x="{d["x"]:.3f}" y="{d["y"]:.3f}" font-size="{d["size"]}" text-anchor="{d["anchor"]}" '
                f'fill="{d["color"]}"{weight}{rot}>{_esc(d["s"])}</text>')
    if it.kind == "hatch":
        path = " ".join("M " + " L ".join(f"{x:.3f} {y:.3f}" for x, y in r) + " Z" for r in d["rings"])
        return (f'<path d="{path}" fill="url(#pb-hatch)" fill-rule="evenodd" stroke="#000" '
                f'stroke-width="{STYLE["visible"][0]}"/>')
    return ""
