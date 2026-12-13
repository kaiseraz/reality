"""
The flat pattern of a flex circuit, for the people who lay it out and make it:

  flat.svg          the unfolded outline with bend zones, stiffeners and parts, to look at
  flex.emn / .emp   IDF 3.0 board and library: outline, bend zones and stiffeners as other
                    outlines, components placed (for the mechanical CAD side)
  flex.kicad_pcb    a KiCad board with the outline on Edge.Cuts and the bend lines, bend
                    zones and stiffeners on user layers, to start the layout from

Everything comes from the same walk as the 3D model, with every bend flat (k = 0).
"""

from __future__ import annotations

import math
from datetime import datetime, timezone

import numpy as np

OVERLAP = 0.01  # branches reach this far into their parent, so the outlines fuse


def _rect(f, length: float, width: float, s_back: float = 0.0) -> list[tuple[float, float]]:
    """Corners of a rectangle starting at frame f (flat, z = 0), along f.t, centred across."""
    p = f.p - f.t * s_back
    t, b = f.t, f.b
    # Counter-clockwise (seen from +Z), like the corner discs, so the faces fuse.
    pts = [p - b * width / 2, p + t * (length + s_back) - b * width / 2, p + t * (length + s_back) + b * width / 2, p + b * width / 2]
    return [(float(x[0]), float(x[1])) for x in pts]


def flat_pattern(flex) -> dict:
    """Outline polygon(s), bend zones, stiffeners and parts of the flex, unfolded, in mm."""
    from build123d import Circle, Plane, Polygon

    faces = []
    owner: list[tuple[str, int]] = []  # (strip, index of the piece along it)
    kinds: list[str] = []
    bends, mounts = [], []
    for strip in flex._order():
        strip._index()

        def add(face, _strip=strip.id, kind="piece"):
            kinds.append(kind)
            owner.append((_strip, sum(1 for o in owner if o[0] == _strip)))
            faces.append(face)

        f = strip.start_frame(0.0)
        first = True
        for op in strip.ops:
            if op.op == "straight":
                back = OVERLAP if (first and strip.parent) else 0.0
                add(Polygon(*_rect(f, op.length, strip.width, back), align=None))
                f.p = f.p + f.t * op.length
                first = False
            elif op.op == "turn":
                add(Plane(origin=tuple(f.p), x_dir=tuple(f.t), z_dir=(0, 0, 1)) * Circle(strip.width / 2), kind="corner")
                f.turn(op.deg)
            else:
                corners = _rect(f, op.length, strip.width)
                add(Polygon(*corners, align=None))
                mid0 = f.p + f.t * op.length / 2
                bends.append(
                    {
                        "name": op.name,
                        "deg": op.deg,
                        "r": op.r,
                        "allowance": op.length,
                        "zone": corners,
                        "line": [
                            (float((mid0 + f.b * strip.width / 2)[0]), float((mid0 + f.b * strip.width / 2)[1])),
                            (float((mid0 - f.b * strip.width / 2)[0]), float((mid0 - f.b * strip.width / 2)[1])),
                        ],
                    }
                )
                f.bend(op.deg, op.r, flex.thickness, 0.0)
                first = False
    for m in flex.mounts:
        strip = flex.strips[m.strip]
        f = strip.frame_at(m.s0, 0.0)
        width = strip.width
        if m.kind == "connector":
            width = m.cwidth + 1.0
        elif m.kind == "component":
            width = m.size[1]
        elif m.kind == "contacts":
            width = (m.count - 1) * m.pitch + m.finger_width
        angle = math.degrees(math.atan2(f.t[1], f.t[0]))
        c = f.p + f.t * (m.s1 - m.s0) / 2
        mounts.append(
            {
                "kind": m.kind,
                "name": m.name,
                "side": m.side,
                "outline": _rect(f, m.s1 - m.s0, width),
                "center": (float(c[0]), float(c[1])),
                "angle": angle,
                "part_number": getattr(m, "part_number", ""),
                "material": getattr(m, "material", ""),
                "thickness": getattr(m, "thickness", getattr(m, "cheight", 0.0)),
                "size": (m.s1 - m.s0, width),
            }
        )

    # Pieces that are not neighbours along a strip, and not a branch's first piece against its
    # parent, must not overlap: the flat pattern is cut from one sheet.
    parents = {s.id: s.parent for s in flex.strips.values()}
    overlaps = []
    for i in range(len(faces)):
        for j in range(i + 1, len(faces)):
            (si, ki), (sj, kj) = owner[i], owner[j]
            # Neighbours along a strip touch; so do the two straights on either side of a corner.
            if si == sj and (abs(ki - kj) <= 1 or (abs(ki - kj) == 2 and kinds[min(i, j) + 1] == "corner")):
                continue
            if (parents.get(sj) == si and kj == 0) or (parents.get(si) == sj and ki == 0):
                continue
            bi, bj = faces[i].bounding_box(), faces[j].bounding_box()
            if bi.max.X < bj.min.X or bj.max.X < bi.min.X or bi.max.Y < bj.min.Y or bj.max.Y < bi.min.Y:
                continue
            common = faces[i] & faces[j]
            area = sum(f.area for f in common.faces()) if common is not None else 0.0
            if area > 1e-4:
                overlaps.append({"a": f"{si}[{ki}]", "b": f"{sj}[{kj}]", "area": round(area, 4)})

    shape = faces[0]
    for x in faces[1:]:
        shape = shape + x
    outlines = [_wire_points(face.outer_wire()) for face in shape.faces()]
    holes = [_wire_points(w) for face in shape.faces() for w in face.inner_wires()]
    pts = np.array([p for o in outlines for p in o])
    return {
        "outlines": outlines,
        "holes": holes,
        "bends": bends,
        "mounts": mounts,
        "bounds": (pts.min(axis=0).tolist(), pts.max(axis=0).tolist()),
        "thickness": flex.thickness,
        "overlaps": overlaps,
        "area": round(sum(f.area for f in shape.faces()), 4),
    }


def _wire_points(wire, per_arc: int = 10) -> list[tuple[float, float]]:
    """The wire as an ordered polygon (arcs sampled)."""
    from build123d import Edge
    from OCP.BRepTools import BRepTools_WireExplorer

    out: list[tuple[float, float]] = []
    exp = BRepTools_WireExplorer(wire.wrapped)
    while exp.More():
        e = Edge(exp.Current())
        n = 1 if e.geom_type.name == "LINE" else per_arc
        pts = [e.position_at(i / n) for i in range(n + 1)]
        pts = [(round(v.X, 4), round(v.Y, 4)) for v in pts]
        if out and math.dist(out[-1], pts[0]) > math.dist(out[-1], pts[-1]):
            pts.reverse()
        if out and math.dist(out[-1], pts[0]) < 1e-6:
            pts = pts[1:]
        out.extend(pts)
        exp.Next()
    if len(out) > 1 and math.dist(out[0], out[-1]) < 1e-6:
        out.pop()
    return out


# ── files ────────────────────────────────────────────────────────────────────


def write_svg(flex, flat: dict, path: str) -> None:
    (x0, y0), (x1, y1) = flat["bounds"]
    pad = 8.0
    w, h = x1 - x0 + 2 * pad, y1 - y0 + 2 * pad + 10

    def P(pts):  # flip y: SVG grows downwards
        return " ".join(f"{x - x0 + pad:.3f},{y1 - y + pad + 10:.3f}" for x, y in pts)

    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w:.2f} {h:.2f}" width="{w * 4:.0f}" height="{h * 4:.0f}" '
        'font-family="Inter, system-ui, sans-serif">',
        f'<rect width="{w:.2f}" height="{h:.2f}" fill="#ffffff"/>',
        f'<text x="{pad}" y="7" font-size="3.2" font-weight="600" fill="#1d2230">{_x(flex.bench.title)} — flat pattern</text>',
        f'<text x="{pad}" y="10.5" font-size="1.8" fill="#5b6275">{flex.thickness:g} mm, {flex.stackup.copper_layers} copper layers, '
        f'{len(flat["bends"])} bend zones, units mm</text>',
    ]
    for o in flat["outlines"]:
        out.append(f'<polygon points="{P(o)}" fill="#e7e6fb" stroke="#1d2230" stroke-width="0.12"/>')
    for hole in flat["holes"]:
        out.append(f'<polygon points="{P(hole)}" fill="#ffffff" stroke="#1d2230" stroke-width="0.12"/>')
    for bnd in flat["bends"]:
        out.append(f'<polygon points="{P(bnd["zone"])}" fill="#f0a35e" fill-opacity="0.75"/>')
        out.append(f'<polyline points="{P(bnd["line"])}" stroke="#a0521a" stroke-width="0.1" stroke-dasharray="0.6 0.4"/>')
        (ax, ay), (bx, by) = bnd["line"]
        out.append(
            f'<text x="{(ax + bx) / 2 - x0 + pad:.2f}" y="{y1 - (ay + by) / 2 + pad + 10 - 0.6:.2f}" font-size="1.4" '
            f'text-anchor="middle" fill="#7a3d10">{_x(bnd["name"])} {bnd["deg"]:g}° R{bnd["r"]:g}</text>'
        )
    for m in flat["mounts"]:
        style = {
            "stiffener": 'fill="none" stroke="#3b4252" stroke-width="0.12" stroke-dasharray="0.8 0.4"',
            "connector": 'fill="#2a2c33" fill-opacity="0.85" stroke="none"',
            "component": 'fill="#2a2c33" fill-opacity="0.85" stroke="none"',
            "contacts": 'fill="#d9a53f" stroke="none"',
        }[m["kind"]]
        out.append(f'<polygon points="{P(m["outline"])}" {style}/>')
        cx, cy = m["center"]
        out.append(
            f'<text x="{cx - x0 + pad:.2f}" y="{y1 - cy + pad + 10 + (3.2 if m["side"] == "bottom" else -2.2):.2f}" '
            f'font-size="1.3" text-anchor="middle" fill="#3b4252">{_x(m["name"])}{" (bottom)" if m["side"] == "bottom" else ""}</text>'
        )
    out.append("</svg>")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out))


def _x(s: str) -> str:
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _loop(label: int, pts: list[tuple[float, float]]) -> list[str]:
    closed = pts + [pts[0]]
    return [f"{label} {x:.4f} {y:.4f} 0" for x, y in closed]


def write_idf(flex, flat: dict, path_emn: str) -> None:
    stamp = datetime.now(timezone.utc).strftime("%Y/%m/%d.%H:%M:%S")
    name = flex.bench.title.replace('"', "'")
    lines = [
        ".HEADER",
        f'BOARD_FILE 3.0 "provebench" {stamp} 1',
        f'"{name}" MM',
        ".END_HEADER",
        ".BOARD_OUTLINE UNOWNED",
        f"{flex.thickness:.4f}",
    ]
    for i, o in enumerate(flat["outlines"] + flat["holes"]):
        lines += _loop(i, o)
    lines.append(".END_BOARD_OUTLINE")
    for b in flat["bends"]:
        lines += [f'.OTHER_OUTLINE UNOWNED', f'BEND_{b["name"]} 0 TOP', *_loop(0, b["zone"]), ".END_OTHER_OUTLINE"]
    for m in flat["mounts"]:
        if m["kind"] == "stiffener":
            side = "TOP" if m["side"] == "top" else "BOTTOM"
            lines += [".OTHER_OUTLINE UNOWNED", f'STIFFENER_{m["name"].replace(" ", "_")} {m["thickness"]:.4f} {side}',
                      *_loop(0, m["outline"]), ".END_OTHER_OUTLINE"]
    lines.append(".PLACEMENT")
    for m in flat["mounts"]:
        if m["kind"] in ("connector", "component"):
            cx, cy = m["center"]
            side = "TOP" if m["side"] == "top" else "BOTTOM"
            pkg = (m["part_number"] or m["name"]).replace('"', "'")
            lines += [f'"{pkg}" "{pkg}" "{m["name"]}"', f"{cx:.4f} {cy:.4f} 0 {m['angle']:.3f} {side} PLACED"]
    lines.append(".END_PLACEMENT")
    with open(path_emn, "w", encoding="ascii", errors="replace") as fh:
        fh.write("\n".join(lines) + "\n")

    lib = [".HEADER", f'LIBRARY_FILE 3.0 "provebench" {stamp} 1', ".END_HEADER"]
    for m in flat["mounts"]:
        if m["kind"] in ("connector", "component"):
            L, W = m["size"]
            pkg = (m["part_number"] or m["name"]).replace('"', "'")
            corners = [(-L / 2, -W / 2), (L / 2, -W / 2), (L / 2, W / 2), (-L / 2, W / 2)]
            lib += [".ELECTRICAL", f'"{pkg}" "{pkg}" MM {m["thickness"]:.4f}', *_loop(0, corners), ".END_ELECTRICAL"]
    with open(path_emn[:-4] + ".emp", "w", encoding="ascii", errors="replace") as fh:
        fh.write("\n".join(lib) + "\n")


def write_kicad(flex, flat: dict, path: str) -> None:
    def xy(pts):  # KiCad's y grows downwards
        return " ".join(f"(xy {x:.4f} {-y:.4f})" for x, y in pts)

    def stroke(w=0.05):
        return f'(stroke (width {w}) (type solid))'

    out = [
        "(kicad_pcb (version 20240108) (generator \"provebench\") (generator_version \"0.1\")",
        f"  (general (thickness {flex.thickness:.4f}) (legacy_teardrops no))",
        '  (paper "A4")',
        "  (layers",
        '    (0 "F.Cu" signal) (31 "B.Cu" signal)',
        '    (36 "B.SilkS" user "B.Silkscreen") (37 "F.SilkS" user "F.Silkscreen")',
        '    (38 "B.Mask" user) (39 "F.Mask" user)',
        '    (40 "Dwgs.User" user "User.Drawings") (41 "Cmts.User" user "User.Comments")',
        '    (44 "Edge.Cuts" user) (48 "B.Fab" user) (49 "F.Fab" user)',
        "  )",
        "  (setup (pad_to_mask_clearance 0))",
        '  (net 0 "")',
    ]
    for o in flat["outlines"] + flat["holes"]:
        out.append(f'  (gr_poly (pts {xy(o)}) {stroke(0.05)} (fill none) (layer "Edge.Cuts"))')
    for b in flat["bends"]:
        out.append(f'  (gr_poly (pts {xy(b["zone"])}) {stroke(0.02)} (fill none) (layer "Dwgs.User"))')
        (ax, ay), (bx, by) = b["line"]
        out.append(f'  (gr_line (start {ax:.4f} {-ay:.4f}) (end {bx:.4f} {-by:.4f}) {stroke(0.05)} (layer "Cmts.User"))')
        out.append(
            f'  (gr_text "{b["name"]} {b["deg"]:g}deg R{b["r"]:g}" (at {(ax + bx) / 2:.4f} {-(ay + by) / 2:.4f}) '
            '(layer "Cmts.User") (effects (font (size 0.8 0.8) (thickness 0.12))))'
        )
    for m in flat["mounts"]:
        layer = "F.Fab" if m["side"] == "top" else "B.Fab"
        out.append(f'  (gr_poly (pts {xy(m["outline"])}) {stroke(0.05)} (fill none) (layer "{layer}"))')
        cx, cy = m["center"]
        out.append(
            f'  (gr_text "{m["name"]}" (at {cx:.4f} {-cy:.4f}) (layer "{layer}") '
            f'(effects (font (size 0.6 0.6) (thickness 0.1)){" (justify mirror)" if m["side"] == "bottom" else ""}))'
        )
    out.append(")")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out) + "\n")


def register_outputs(flex) -> None:
    """Check the flat pattern now (one piece, no overlap) and write its files with the bundle."""
    fp = flat_pattern(flex)
    pieces = len(fp["outlines"])
    ok = pieces == 1 and not fp["overlaps"]
    detail = (
        f"One piece, {fp['area']:.1f} mm², {fp['bounds'][1][0] - fp['bounds'][0][0]:.1f} × "
        f"{fp['bounds'][1][1] - fp['bounds'][0][1]:.1f} mm."
        if ok
        else f"{pieces} separate piece(s); overlaps: "
        + (", ".join(f"{o['a']} and {o['b']} ({o['area']:g} mm²)" for o in fp["overlaps"]) or "none")
    )
    flex.bench.note_check(
        f"{flex.id}_flat_pattern",
        "The flat pattern is one piece and does not overlap itself",
        ok,
        "2D booleans on the unfolded outline (all bends flat)",
        detail,
    )
    flex.bench.extras["flex"]["flat"] = {
        "outline": fp["outlines"][0] if fp["outlines"] else [],
        "bends": [{"name": b["name"], "zone": b["zone"]} for b in fp["bends"]],
        "mounts": [{"kind": m["kind"], "side": m["side"], "outline": m["outline"]} for m in fp["mounts"]],
        "area_mm2": fp["area"],
    }

    def flat():
        return fp

    flex.bench.write_file("Flat pattern (SVG)", "flat.svg", lambda p: write_svg(flex, flat(), p))
    flex.bench.write_file("IDF 3.0 board", "flex.emn", lambda p: write_idf(flex, flat(), p))
    flex.bench.write_file("KiCad board outline", "flex.kicad_pcb", lambda p: write_kicad(flex, flat(), p))

