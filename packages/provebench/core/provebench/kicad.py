"""
A board someone else laid out, brought onto the bench: a KiCad board file becomes a Board like
any the bench builds itself, so the same checks run on it and it shows in the same 3D viewer.

    from provebench.kicad import board_from_kicad
    board = board_from_kicad(bench, "board.kicad_pcb", id="pcb", title="Power board")
    board.build()

What is read: the copper stack, the outline (Edge.Cuts), every footprint with its pads and nets,
the tracks and the vias. What is not: zone fills (a plane poured by KiCad), silkscreen and the
3D models of the parts. The checks that follow are the bench's own, computed twice on what was
read, and `board.imported` says what was left out so nothing claims more than it measured.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass

from .pcb import Board, Component, Footprint, Layer, Pad, Track, Via

# ── reading the file ────────────────────────────────────────────────────────

_TOKEN = re.compile(r'"((?:[^"\\]|\\.)*)"|([()])|([^\s()]+)')


@dataclass
class Node:
    """One (name …) form: its name and what follows, each a Node or a string."""

    name: str
    items: list

    def all(self, name: str) -> list["Node"]:
        return [i for i in self.items if isinstance(i, Node) and i.name == name]

    def first(self, name: str) -> "Node | None":
        for i in self.items:
            if isinstance(i, Node) and i.name == name:
                return i
        return None

    def values(self) -> list[str]:
        return [i for i in self.items if isinstance(i, str)]

    def value(self, n: int = 0, default: str = "") -> str:
        v = self.values()
        return v[n] if n < len(v) else default

    def number(self, default: float = 0.0, n: int = 0) -> float:
        try:
            return float(self.value(n))
        except ValueError:
            return default

    def numbers(self) -> list[float]:
        out = []
        for v in self.values():
            try:
                out.append(float(v))
            except ValueError:
                break
        return out


def parse(text: str) -> Node:
    """The s-expression of a KiCad file as nested Nodes."""
    stack: list[Node] = []
    root: Node | None = None
    expect_name = False
    for m in _TOKEN.finditer(text):
        quoted, paren, bare = m.group(1), m.group(2), m.group(3)
        if paren == "(":
            expect_name = True
            continue
        if paren == ")":
            if not stack:
                raise ValueError("A closing bracket without an opening one.")
            done = stack.pop()
            if stack:
                stack[-1].items.append(done)
            else:
                root = done
            continue
        token = quoted.replace('\\"', '"').replace("\\\\", "\\") if quoted is not None else bare
        if expect_name:
            stack.append(Node(token, []))
            expect_name = False
        elif stack:
            stack[-1].items.append(token)
    if root is None or stack:
        raise ValueError("The file ends inside a bracket: it is not a whole KiCad board.")
    return root


def read_board_file(path: str) -> Node:
    with open(path, encoding="utf-8") as fh:
        root = parse(fh.read())
    if root.name != "kicad_pcb":
        raise ValueError(f'"{path}" is not a KiCad board file (it starts with "{root.name}").')
    return root


# ── the stack ───────────────────────────────────────────────────────────────

# The copper layers KiCad knows, in order from the top. In1 to In30 fill the middle.
_COPPER = ["F.Cu", *(f"In{i}.Cu" for i in range(1, 31)), "B.Cu"]
# Signal layers alternate these inks so the stack reads apart in 3D, as the bench's own do.
_INK = ["#d9a441", "#3fb3a2", "#4aa3d8", "#a7c45a", "#8f86e6", "#53c2c8", "#6d9eea", "#d9a441"]
_DIELECTRIC = ["#1a4a46", "#123c44", "#14354a", "#2c3a22", "#2a2a4c", "#163a3f", "#22324c", "#183858"]


def _stack(root: Node, thickness: float, planes: dict[str, str]) -> list[Layer]:
    """The copper layers of the file, as bench layers: copper foil and the dielectric under it."""
    names = []
    for layer in (root.first("layers") or Node("layers", [])).items:
        if isinstance(layer, Node):
            # (0 "F.Cu" signal …): the name is the first string after the number.
            kicad = layer.value(0)
            if kicad in _COPPER:
                names.append(kicad)
    if not names:
        names = ["F.Cu", "B.Cu"]
    names.sort(key=_COPPER.index)
    n = len(names)
    foil = 0.035
    # The dielectric left over, shared evenly between the gaps; nothing under the last layer.
    gap = max((thickness - n * foil) / max(n - 1, 1), 0.01)
    out = []
    for i, kicad in enumerate(names):
        below = gap if i < n - 1 else 0.0
        net = planes.get(kicad, "")
        out.append(
            Layer(
                name=kicad.replace(".Cu", "").replace("In", "L"),
                kind="plane" if net else "signal",
                copper=foil,
                below=below,
                net=net,
                color=_DIELECTRIC[i % len(_DIELECTRIC)],
                ink=_INK[i % len(_INK)],
                kicad=kicad,
            )
        )
    return out


# ── the outline ─────────────────────────────────────────────────────────────


def _outline(root: Node) -> tuple[float, float, float, float, float]:
    """The board's extent from Edge.Cuts: centre x and y in the file, width, height, corner radius."""
    xs: list[float] = []
    ys: list[float] = []
    radii: list[float] = []
    for name in ("gr_line", "gr_arc", "gr_rect", "gr_circle", "gr_poly"):
        for g in root.all(name):
            if (g.first("layer") or Node("layer", [])).value() != "Edge.Cuts":
                continue
            pts: list[tuple[float, float]] = []
            for key in ("start", "mid", "end", "center"):
                p = g.first(key)
                if p:
                    nums = p.numbers()
                    if len(nums) >= 2:
                        pts.append((nums[0], nums[1]))
            poly = g.first("pts")
            if poly:
                for xy in poly.all("xy"):
                    nums = xy.numbers()
                    if len(nums) >= 2:
                        pts.append((nums[0], nums[1]))
            if name == "gr_circle" and len(pts) >= 2:
                r = math.dist(pts[0], pts[1])
                pts = [(pts[0][0] - r, pts[0][1] - r), (pts[0][0] + r, pts[0][1] + r)]
            if name == "gr_arc" and len(pts) == 3:
                radii.append(_arc_radius(*pts))
            for x, y in pts:
                xs.append(x)
                ys.append(y)
    if not xs:
        raise ValueError("The board has no outline on Edge.Cuts.")
    w, h = max(xs) - min(xs), max(ys) - min(ys)
    # A rounded corner shows up as a small arc; the bench draws one radius on all four.
    small = [r for r in radii if 0.05 < r <= min(w, h) / 4]
    corner = round(min(small), 3) if small else 0.0
    return (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, w, h, corner


def _arc_radius(start, mid, end) -> float:
    """The radius through three points; 0 when they are in a line."""
    (ax, ay), (bx, by), (cx, cy) = start, mid, end
    d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
    if abs(d) < 1e-12:
        return 0.0
    ux = ((ax**2 + ay**2) * (by - cy) + (bx**2 + by**2) * (cy - ay) + (cx**2 + cy**2) * (ay - by)) / d
    uy = ((ax**2 + ay**2) * (cx - bx) + (bx**2 + by**2) * (ax - cx) + (cx**2 + cy**2) * (bx - ax)) / d
    return math.dist((ax, ay), (ux, uy))


# ── footprints ──────────────────────────────────────────────────────────────

_KIND = [
    (r"QFN|DFN|LGA|BGA|VQFN", "qfn"),
    (r"SOIC|SOP|TSSOP|MSOP|SOT|TO-|DIP|QFP", "qfn"),
    (r"Crystal|XTAL|Oscillator", "crystal"),
    (r"PinHeader|Conn|Terminal|Jack|USB|Socket|Screw", "connector"),
    (r"R_\d|C_\d|L_\d|D_|LED_|_0402|_0603|_0805|_1206", "chip"),
]
# How tall a part stands when the file does not say: by its kind, in mm.
_HEIGHT = {"chip": 0.7, "qfn": 1.0, "crystal": 0.9, "connector": 2.5, "part": 1.2}
_COLOR = {"chip": "#b9a27a", "qfn": "#26282e", "crystal": "#c9ccd2", "connector": "#e8e2d4", "part": "#26282e"}


def _kind_of(library: str) -> str:
    for pattern, kind in _KIND:
        if re.search(pattern, library, re.I):
            return kind
    return "part"


def _drawn_on(fp: Node, suffix: str) -> tuple[list[float], list[float]]:
    """Every point of the lines and shapes a footprint draws on one of its layers."""
    xs: list[float] = []
    ys: list[float] = []
    for name in ("fp_line", "fp_rect", "fp_poly", "fp_circle"):
        for g in fp.all(name):
            if not (g.first("layer") or Node("layer", [])).value().endswith(suffix):
                continue
            points = [p.numbers() for key in ("start", "end", "center") if (p := g.first(key))]
            poly = g.first("pts")
            if poly:
                points += [xy.numbers() for xy in poly.all("xy")]
            for nums in points:
                if len(nums) >= 2:
                    xs.append(nums[0])
                    ys.append(nums[1])
    return xs, ys


def _body(fp: Node, kind: str, pads: list[Pad], rot: float) -> tuple[float, float, float]:
    """
    How big the part is, in its own frame (the bench turns it on the board): the outline KiCad
    draws on the fabrication layer is the body itself; else the courtyard, which keeps a distance
    around it. KiCad stores those lines as the part lies, so a quarter turn is taken back out.
    """
    xs, ys = _drawn_on(fp, ".Fab")
    shrink = 0.0
    if not xs:
        xs, ys = _drawn_on(fp, ".CrtYd")
        shrink = 0.5
    if xs and ys:
        w = max(max(xs) - min(xs) - shrink, 0.3)
        h = max(max(ys) - min(ys) - shrink, 0.3)
        if round(rot / 90) % 2:
            w, h = h, w
    elif pads:
        w = max(p.x + p.w / 2 for p in pads) - min(p.x - p.w / 2 for p in pads)
        h = max(p.y + p.h / 2 for p in pads) - min(p.y - p.h / 2 for p in pads)
        w, h = max(w, 0.3), max(h, 0.3)
    else:
        w = h = 1.0
    return round(w, 3), round(h, 3), _HEIGHT[kind]


def _pad_corner(pad: Node, shape: str, w: float, h: float) -> float:
    """
    How far KiCad rounds the corners of a pad, in mm: a circle or an oval is round all the way,
    a roundrect by its ratio of the shorter side (a quarter unless the pad says otherwise), and
    a plain rectangle not at all. A chamfered pad counts as the rounded one it nearly is.
    """
    short = min(w, h)
    if shape in ("circle", "oval"):
        return short / 2
    if shape in ("roundrect", "chamfered_rect"):
        ratio = pad.first("roundrect_rratio")
        return short * (ratio.number(0.25) if ratio else 0.25)
    return 0.0


def _pads(fp: Node, rot: float):
    """
    The copper pads of a footprint, the net on each, the holes it drills, and which of its pads go
    right through the board (those carry their net to every layer).
    """
    pads: list[Pad] = []
    nets: dict[str, str] = {}
    holes: list[tuple[float, float, float]] = []
    through: dict[str, float] = {}
    for i, pad in enumerate(fp.all("pad")):
        # The pieces of an exposed pad carry no number of their own; a name no pin can have
        # keeps them apart from the pins (two pads of one name would mix up their nets).
        name = pad.value(0) or f"#{i + 1}"
        # (pad "19" thru_hole circle …): first how it is fastened, then the shape of its copper.
        fastening = pad.value(1)
        shape_type = pad.value(2)
        at = pad.first("at")
        size = pad.first("size")
        if not at or not size:
            continue
        x, y = at.numbers()[0], at.numbers()[1]
        w, h = (size.numbers() + [0.0, 0.0])[:2]
        drill = pad.first("drill")
        layers = [str(v) for v in (pad.first("layers") or Node("layers", [])).values()]
        copper = any(layer.endswith(".Cu") or layer == "*.Cu" for layer in layers)
        if not copper:
            if drill or fastening == "np_thru_hole":
                # A hole with no copper in it: a mounting hole, drilled through the board.
                d = drill.numbers()[0] if drill and drill.numbers() else max(w, h)
                holes.append((x, -y, d))
            # Otherwise solder paste or mask alone: an opening in a stencil, not copper.
            continue
        # A pad's own turn is stored as the whole turn; the part's own is taken off here.
        own = (at.numbers()[2] if len(at.numbers()) > 2 else rot) - rot
        if round(own / 90) % 2:
            w, h = h, w
        pads.append(Pad(name, x, -y, max(w, 0.05), max(h, 0.05), corner=_pad_corner(pad, shape_type, w, h)))
        if drill and drill.numbers():
            through[name] = drill.numbers()[0]
        net = pad.first("net")
        if net:
            nets[name] = net.value(0) if not net.value(0).replace(".", "").isdigit() else net.value(1)
    return pads, nets, holes, through


# ── bringing it all onto the bench ──────────────────────────────────────────


def _zones(root: Node) -> tuple[dict[str, str], set[str]]:
    """
    The zones KiCad pours: which layer carries a single net over the whole board (such a layer can
    be drawn as a plane), and every net that is poured anywhere. The copper of a fill is not read
    here, so whether a poured net hangs together is not for this bench to judge.
    """
    by_layer: dict[str, set] = {}
    poured: set[str] = set()
    for zone in root.all("zone"):
        name = (zone.first("net_name") or Node("net_name", [])).value()
        if not name:
            continue
        poured.add(name)
        for layer_node in (*zone.all("layer"), *zone.all("layers")):
            for layer in layer_node.values():
                by_layer.setdefault(layer, set()).add(name)
    planes = {layer: next(iter(nets)) for layer, nets in by_layer.items() if len(nets) == 1}
    return planes, poured


def board_from_kicad(
    bench,
    path: str,
    *,
    id: str = "pcb",
    title: str = "",
    planes: bool = False,
) -> Board:
    """
    Read a KiCad board file onto the bench. The copper of a poured zone is not read, so by
    default every layer counts as a signal layer and the nets KiCad pours are named in
    `imported`. With `planes=True` a layer whose zone covers a single net is drawn as a plane:
    that fill is then the bench's own, not the one KiCad poured.
    """
    root = read_board_file(path)
    thickness = (root.first("general") or Node("general", [])).first("thickness")
    t = thickness.number() if thickness else 1.6
    one_net, poured_nets = _zones(root)
    poured = one_net if planes else {}
    layers = _stack(root, t, poured)
    by_kicad = {layer.kicad: layer for layer in layers}
    cx, cy, w, h, corner = _outline(root)

    components: list[Component] = []
    plated: list[tuple[str, float, float, float]] = []
    nets: dict[str, list[str]] = {}
    holes: list[tuple[float, float]] = []
    hole_d: list[float] = []
    for fp in root.all("footprint"):
        library = fp.value(0)
        at = fp.first("at")
        if not at or len(at.numbers()) < 2:
            continue
        x, y = at.numbers()[0], at.numbers()[1]
        # KiCad turns a part anticlockwise on a screen whose y points down: with y the other way
        # up, the same turn is the same angle, and the pads of the part turn with it.
        rot = at.numbers()[2] if len(at.numbers()) > 2 else 0.0
        side = "bottom" if (fp.first("layer") or Node("layer", [])).value().startswith("B.") else "top"
        ref = ""
        value = ""
        for prop in fp.all("property"):
            if prop.value(0) == "Reference":
                ref = prop.value(1)
            elif prop.value(0) == "Value":
                value = prop.value(1)
        pads, pad_nets, own_holes, through = _pads(fp, rot)
        for hx, hy, d in own_holes:
            a = math.radians(rot)
            px = x + math.cos(a) * hx - math.sin(a) * hy
            py = -y + math.sin(a) * hx + math.cos(a) * hy
            holes.append((round(px - cx, 4), round(py + cy, 4)))
            hole_d.append(d)
        if not ref or not pads:
            continue
        kind = _kind_of(library)
        fp_obj = Footprint(
            kind=kind,
            body=_body(fp, kind, pads, rot),
            pads=pads,
            name=library.split(":")[-1],
            color=_COLOR[kind],
        )
        comp = Component(ref=ref, fp=fp_obj, at=(round(x - cx, 4), round(-y + cy, 4)), rot=rot, side=side, value=value)
        components.append(comp)
        for pad_name, net in pad_nets.items():
            if net:
                nets.setdefault(net, []).append(f"{ref}.{pad_name}")
        # A pad with a hole through it is copper on every layer, so it carries its net down the
        # board like a via; the bench knows that kind of copper as one.
        for pad_name, d in through.items():
            net = pad_nets.get(pad_name)
            pad = next((p for p in pads if p.name == pad_name), None)
            if net and pad:
                px, py, _, _ = comp.pad_world(pad)
                plated.append((net, round(px, 4), round(py, 4), d))

    tracks: list[Track] = []
    net_names = {n.number(): n.value(1) for n in root.all("net")}
    for seg in root.all("segment"):
        start, end = seg.first("start"), seg.first("end")
        layer = (seg.first("layer") or Node("layer", [])).value()
        if not start or not end or layer not in by_kicad:
            continue
        net = net_names.get((seg.first("net") or Node("net", [])).number(), "")
        width = (seg.first("width") or Node("width", [])).number(0.2)
        tracks.append(
            Track(
                net=net,
                layer=by_kicad[layer].name,
                pts=[
                    (round(start.numbers()[0] - cx, 4), round(-start.numbers()[1] + cy, 4)),
                    (round(end.numbers()[0] - cx, 4), round(-end.numbers()[1] + cy, 4)),
                ],
                width=width,
            )
        )
    vias: list[Via] = []
    via_d = 0.6
    via_drill = 0.3
    for via in root.all("via"):
        at = via.first("at")
        if not at or len(at.numbers()) < 2:
            continue
        net = net_names.get((via.first("net") or Node("net", [])).number(), "")
        vias.append(Via(net=net, x=round(at.numbers()[0] - cx, 4), y=round(-at.numbers()[1] + cy, 4)))
        size, drill = via.first("size"), via.first("drill")
        if size:
            via_d = size.number(0.6)
        if drill:
            via_drill = drill.number(0.3)

    # Every plated hole of a pad joins the layers too: the bench holds those as vias.
    for net, px, py, _d in plated:
        vias.append(Via(net=net, x=px, y=py))
    widths = [tr.width for tr in tracks]
    track = round(min(widths), 3) if widths else 0.2
    clearance = _clearance(root)
    board = Board(
        bench,
        id,
        size=(round(w, 3), round(h, 3)),
        layers=layers,
        corner=corner,
        holes=holes,
        hole_d=round(min(hole_d), 3) if hole_d else 3.2,
        track=track,
        clearance=clearance,
        via_d=via_d,
        via_drill=via_drill,
        # The grid is for laying a board out; this one came laid out, so it only has to fit.
        grid=round(track + clearance, 4),
        title=title or bench.title,
    )
    board.components = {c.ref: c for c in components}
    board.nets = nets
    board.tracks = tracks
    board.vias = vias
    board._routed = True  # it was routed before it came here; nothing is laid out on the bench
    # The copper a zone pours is not read, so those nets are not judged as joined; a pin the
    # bench can see no copper at is listed as unrouted.
    board.unread_nets = sorted(poured_nets - set(poured.values()))
    board.unrouted = [u for u in _unrouted(board) if u.split(":")[0] not in board.unread_nets]
    board.imported = {
        "from": path.split("/")[-1],
        "generator": (root.first("generator") or Node("generator", [])).value() or "unknown",
        "version": (root.first("version") or Node("version", [])).value(),
        "layers": len(layers),
        "planes": sorted({layer.net for layer in layers if layer.kind == "plane"}),
        "poured_by_kicad": sorted(poured_nets),
        # Named so nothing later claims these were measured.
        "not_read": ["zone fills (poured copper)", "silkscreen", "the 3D models of the parts"],
        "plated_pads": len(plated),
        "as_built": ([f"{len(plated)} pads with a plated hole count as vias, each drilled {via_drill:g} mm"]
                     if plated else []),
    }
    return board


def _clearance(root: Node) -> float:
    """The smallest clearance the file sets; 0.15 mm when it says nothing."""
    found: list[float] = []
    for setup in root.all("setup"):
        for key in ("clearance", "min_clearance"):
            node = setup.first(key)
            if node:
                found.append(node.number(0.15))
    for rule in root.all("rule"):
        for c in rule.all("constraint"):
            if c.value(0) == "clearance":
                node = c.first("min")
                if node:
                    found.append(node.number(0.15))
    return round(min(found), 4) if found else 0.15


def _unrouted(board: Board) -> list[str]:
    """Nets whose pins no track or plane reaches: nothing of that net was drawn near the pin."""
    plane_nets = {layer.net for layer in board.layers if layer.kind == "plane"}
    out = []
    for net, pins in board.nets.items():
        if net in plane_nets or len(pins) < 2:
            continue
        touched = 0
        for pin in pins:
            ref, _, pad_name = pin.partition(".")
            comp = board.components.get(ref)
            pad = next((p for p in (comp.fp.pads if comp else []) if p.name == pad_name), None)
            if not comp or not pad:
                continue
            px, py, pw, ph = comp.pad_world(pad)
            reach = max(pw, ph) / 2 + 0.25
            near = any(
                tr.net == net and any(math.dist((x, y), (px, py)) <= reach + tr.width for x, y in tr.pts)
                for tr in board.tracks
            ) or any(v.net == net and math.dist((v.x, v.y), (px, py)) <= reach for v in board.vias)
            if near:
                touched += 1
        if touched < len(pins):
            out.append(f"{net}: {len(pins) - touched} of {len(pins)} pins")
    return out
