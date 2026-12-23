"""
A routed Board on the bench: one part per layer of the stack and per component, artwork per
layer for the viewer, the checks, and the board for KiCad.

  layer_L1.svg …   the copper of each layer (pads, tracks, vias, plane fills), in mm
  board.kicad_pcb  footprints, tracks, vias and filled plane zones on 8 copper layers
  board.kicad_pro  the design rules, so KiCad's own DRC checks what we checked
"""

from __future__ import annotations

import json
import math

from shapely.geometry import MultiPolygon

from . import pcbcheck
from .pcbcheck import outline, plane_shape

STANDOFF = 0.05  # solder under a part: its terminals sit on the pads, the body above


def _layer_z(board):
    """Top and bottom z of each layer's slab (copper and the dielectric under it); the board's bottom is z = 0."""
    out, z = [], board.thickness
    for layer in board.layers:
        t = layer.copper + layer.below
        out.append((round(z, 6), round(z - t, 6)))
        z -= t
    return out


def _slab(board, top, bottom):
    from build123d import Circle, Pos, Rectangle, RectangleRounded, extrude

    W, H = board.size
    # A board with square corners has no radius to round.
    sk = RectangleRounded(W, H, board.corner) if board.corner > 0 else Rectangle(W, H)
    for x, y in board.holes:
        sk = sk - Pos(x, y) * Circle(board.hole_d / 2)
    return Pos(0, 0, bottom) * extrude(sk, top - bottom)


def _component_solids(board, c, z_face, up):
    """Body and terminals of a component in place. up = +1 on top, -1 on the bottom."""
    from build123d import Align, Box, Pos

    fp = c.fp
    L, Wd, Hh = fp.body
    if round(c.rot / 90) % 2:
        L, Wd = Wd, L
    x, y = c.at

    def block(cx, cy, w, d, z0, h):
        zb = z0 if up > 0 else z0 - h
        return Pos(cx, cy, zb) * Box(w, d, h, align=(Align.CENTER, Align.CENTER, Align.MIN))

    if fp.kind == "chip":
        # A chip part: ceramic body between two metal end caps, which sit at the ends of its long
        # axis — the one the part lies along once it is turned.
        ax = (1, 0) if not round(c.rot / 90) % 2 else (0, 1)
        cap = (L if ax[0] else Wd) * 0.22
        z0 = z_face + up * STANDOFF
        body = block(x, y, L - 2 * cap if ax[0] else L, Wd if ax[0] else Wd - 2 * cap, z0, Hh)
        ends = []
        for s in (-1, 1):
            cx, cy = x + s * ax[0] * (L / 2 - cap / 2), y + s * ax[1] * (Wd / 2 - cap / 2)
            ends.append(block(cx, cy, cap if ax[0] else L, Wd if ax[0] else cap, z_face, Hh + STANDOFF))
        return body, ends[0] + ends[1]
    # Packages: terminals as thin pads under the body.
    z0 = z_face + up * STANDOFF
    body = block(x, y, L, Wd, z0, Hh)
    term = None
    for p in fp.pads:
        px, py, w, h = c.pad_world(p)
        piece = block(px, py, w * 0.9, h * 0.9, z_face, STANDOFF)
        term = piece if term is None else term + piece
    return body, term


def _spread(board) -> float:
    return max(board.size) * 0.09


def _layer_json(board, i, layer, top, bottom) -> dict:
    return {
        "name": layer.name, "kind": layer.kind, "net": layer.net, "part": f"{board.id}_layer_{layer.name.lower()}",
        "top": top, "bottom": bottom, "copper": layer.copper, "dielectric": layer.below,
        "color": layer.color, "ink": layer.ink, "art": f"layer_{layer.name}.svg", "kicad": layer.kicad,
    }


def add_stack(board) -> list[dict]:
    """The layer stack on the bench, one slab per copper layer, fanned upwards in the exploded view (once)."""
    b = board.bench
    pid = board.id
    out = []
    L = len(board.layers)
    spread = _spread(board)
    for g, name, color in ((f"{pid}_stack", "Layer stack", "#2f6b4f"), (f"{pid}_top", "Top components", "#26282e"),
                           (f"{pid}_bottom", "Bottom components", "#26282e"), (f"{pid}_terminals", "Terminals", "#c9ccd2")):
        if g not in b.groups:
            b.group(g, name=name, color=color)
    for i, (layer, (top, bottom)) in enumerate(zip(board.layers, _layer_z(board))):
        lj = _layer_json(board, i, layer, top, bottom)
        out.append(lj)
        part = lj["part"]
        if part in b.parts:
            continue
        what = f"{layer.name} · {'plane ' + layer.net if layer.kind == 'plane' else 'signal'}"
        b.add(part, _slab(board, top, bottom), name=what, group=f"{pid}_stack", material="fr4", color=layer.color,
              description=f"{layer.copper * 1000:g} µm copper on {layer.below:g} mm dielectric")
        b.explode(part, (0, 0, 1), round(spread * (L - 1 - i), 3), order=1)
    return out


def _comp_json(board, c) -> dict:
    return {"ref": c.ref, "value": c.value, "mark": c.mark, "kind": c.fp.kind, "package": c.fp.name,
            "side": c.side, "at": list(c.at), "rot": c.rot, "part": f"{board.id}_{c.ref.lower()}",
            "pins": len(c.fp.pads), "size": list(c.fp.body)}


def add_component(board, c) -> dict:
    """A placed component on the bench: body and terminals, on its side of the board (once)."""
    b = board.bench
    pid = board.id
    slug = f"{pid}_{c.ref.lower()}"
    if slug not in b.parts:
        up = 1 if c.side == "top" else -1
        t = board.thickness
        body, term = _component_solids(board, c, t if up > 0 else 0.0, up)
        mat = {"chip": "ceramic", "crystal": "stainless", "connector": "lcp"}.get(c.fp.kind, "epoxy")
        desc = f"{c.fp.name}{' · ' + c.value if c.value else ''}"
        spread, L = _spread(board), len(board.layers)
        lift = spread * (L - 1) + spread * 1.6 if up > 0 else spread * 1.6
        b.add(slug, body, name=f"{c.ref}{' · ' + c.value if c.value else ''}", group=f"{pid}_{c.side}", material=mat,
              color=c.fp.color, description=desc)
        b.add(f"{slug}_pins", term, name=f"{c.ref} terminals", group=f"{pid}_terminals",
              material="gold" if c.fp.lead == "gold" else "tin")
        for part in (slug, f"{slug}_pins"):
            b.explode(part, (0, 0, up), round(lift, 3), order=0 if up > 0 else 1)
    return _comp_json(board, c)


def _callouts(board) -> list[dict]:
    pid = board.id
    return [{"title": c.value or c.ref, "subtitle": f"{c.ref} · {c.fp.name}", "view": c.side, "part": f"{pid}_{c.ref.lower()}"}
            for c in board.components.values() if c.fp.kind in ("qfn", "connector", "crystal")]


def show_live(board, tracks=None, vias=None, routing: dict | None = None) -> None:
    """
    The board as it stands, for the live view: stack, the components placed so far and the copper
    routed so far, drawn by the viewer from this (the artwork files come with the full check).
    """
    b = board.bench
    layers = add_stack(board)
    comps = [add_component(board, c) for c in board.components.values()]
    tracks = board.tracks if tracks is None else tracks
    vias = board.vias if vias is None else vias
    W, H = board.size
    b.extras["pcb"] = {
        "id": board.id, "title": board.title, "size": [W, H], "thickness": board.thickness, "corner": board.corner,
        "holes": [list(h) for h in board.holes], "hole_d": board.hole_d, "layers": layers, "components": comps,
        "rules": {"track": board.track, "clearance": board.clearance, "via": board.via_d, "drill": board.via_drill},
        "stats": {"components": len(comps), "nets": len(board.nets), "tracks": len(tracks), "vias": len(vias),
                  "length_mm": 0, "pins": sum(len(c.fp.pads) for c in board.components.values())},
        "checks": None, "spread": _spread(board),
        "tracks": [{"net": tr.net, "layer": tr.layer, "w": tr.width,
                    "pts": [[round(x, 4), round(y, 4)] for x, y in tr.pts]} for tr in tracks],
        "vias": [[v.net, round(v.x, 4), round(v.y, 4)] for v in vias], "via_d": board.via_d,
        "pads": _pads(board), "callouts": _callouts(board), "live": routing or {"stage": "placing"},
    }


def _pads(board) -> list[list]:
    """Copper pads of the placed components: [layer index, x, y, w, h] (top layer 0, bottom the last)."""
    last = len(board.layers) - 1
    out = []
    for c in board.components.values():
        li = 0 if c.side == "top" else last
        for p in c.fp.pads:
            x, y, w, h = c.pad_world(p)
            out.append([li, round(x, 4), round(y, 4), round(w, 4), round(h, 4)])
    return out


def build(board) -> None:
    b = board.bench
    pid = board.id
    t = board.thickness
    L = len(board.layers)
    spread = _spread(board)
    layers_out = add_stack(board)
    comps_out = [add_component(board, c) for c in board.components.values()]

    # Labels: measured on the B-rep and on the mesh like any other.
    W, H = board.size
    stack = f"@{pid}_stack"
    b.annotate("Board width", "length", stack, axis="x", claim=W)
    b.annotate("Board length", "length", stack, axis="y", claim=H)
    b.annotate("Board thickness", "length", stack, axis="z", claim=round(t, 4), tolerance=0.002,
               note=f"{L} copper layers, {sum(1 for l in board.layers if l.kind == 'plane')} planes")
    if board.holes:
        top_part = layers_out[0]["part"]
        hx, hy = board.holes[0]
        face = b.face(top_part, "cylinder", near=(hx + board.hole_d / 2, hy, t - 0.01), radius=board.hole_d / 2)
        b.annotate("Mounting hole", "diameter", face, claim=board.hole_d, note=f"{len(board.holes)}× through all layers")

    # Copper checks, each by two methods.
    res = pcbcheck.check(board)
    rule = board.clearance
    for x in res["layers"]:
        a, o = x["clearance_geos"], x["clearance_own"]
        if a is None and o is None:
            continue
        ok = a is not None and o is not None and a >= rule - 1e-6 and o >= rule - 1e-6 and abs(a - o) <= 1e-3
        if x["kind"] == "signal":
            method = "GEOS polygon distance; closed-form capsule/rectangle/disc distance"
        else:
            method = "GEOS distance from the plane fill to each foreign via; antipad radius less via radius as built"
        b.note_check(f"{pid}_clearance_{x['layer'].lower()}",
                     f"{x['layer']}: copper of different nets keeps {rule:g} mm apart", ok, method,
                     f"Smallest gap {a if a is not None else '–'} mm (GEOS) · {o if o is not None else '–'} mm (own).")
    sa, so = res["shorts"]["geos"], res["shorts"]["own"]
    b.note_check(f"{pid}_shorts", "No two nets touch", not sa and not so, "GEOS polygons; own primitives",
                 "None found by either method." if not sa and not so else
                 "; ".join(f"{l}: {p} and {q}" for l, p, q in (sa or so)[:6]))
    oa, oo = res["open"]["geos"], res["open"]["own"]
    nets = res["nets"]
    # A net whose copper is not all here (a poured fill that was not read) is named, not judged.
    aside_nets = res.get("not_judged") or []
    ok = not oa and not oo and not res["unrouted"]
    title = (f"Every net is one piece of copper ({nets - len(aside_nets)} of {nets} nets)"
             if aside_nets else f"Every net is one piece of copper ({nets} nets)")
    detail = ("All pins of every net are joined, by both methods." if ok else
              f"Open (GEOS): {', '.join(oa) or 'none'}. Open (own): {', '.join(oo) or 'none'}. "
              f"Unrouted: {', '.join(res['unrouted']) or 'none'}.")
    if aside_nets:
        detail += (f" Not judged: {', '.join(aside_nets)}, whose copper is poured as a fill that"
                   " was not read from the file.")
    b.note_check(f"{pid}_connected", title, ok,
                 "GEOS polygon parts joined through vias; union-find over touching primitives", detail)
    h = res["holes"]
    if h["geos"] is not None:
        ok = h["geos"] >= h["rule"] - 1e-6 and h["own"] >= h["rule"] - 1e-6 and abs(h["geos"] - h["own"]) <= 1e-3
        b.note_check(f"{pid}_drills", f"Drilled holes keep {h['rule']:g} mm apart ({h['count']} holes)", ok,
                     "GEOS circle distance; closed form (centre distance less radii)",
                     f"Smallest gap {h['geos']} mm (GEOS) · {h['own']} mm (own).")
    planes = [x for x in res["layers"] if x["kind"] == "plane"]
    if planes:
        ok = all(x["islands"] == 1 for x in planes)
        b.note_check(f"{pid}_planes", "Each plane is one solid piece", ok, "GEOS: pieces of the fill that vias of the net reach",
                     ", ".join(f"{x['layer']} {x['net']}: {x['islands']} piece(s), {x['area_mm2']:g} mm²" for x in planes))

    b.extras["pcb"] = {
        "id": pid,
        "title": board.title,
        "size": [W, H],
        "thickness": t,
        "corner": board.corner,
        "holes": [list(h) for h in board.holes],
        "hole_d": board.hole_d,
        "layers": layers_out,
        "components": comps_out,
        "rules": {"track": board.track, "clearance": rule, "via": board.via_d, "drill": board.via_drill},
        "stats": {"components": len(comps_out), "nets": nets, "tracks": res["tracks"], "vias": res["vias"],
                  "length_mm": res["length_mm"], "pins": sum(len(c.fp.pads) for c in board.components.values())},
        "checks": res,
        "spread": spread,
        "tracks": [{"net": tr.net, "layer": tr.layer, "w": tr.width,
                    "pts": [[round(x, 4), round(y, 4)] for x, y in tr.pts]} for tr in board.tracks],
        "vias": [[v.net, round(v.x, 4), round(v.y, 4)] for v in board.vias],
        "via_d": board.via_d,
        "pads": _pads(board),
        "callouts": _callouts(board),
    }
    b.step(f"Board copper checked by two methods: {len(board.tracks)} tracks, {len(board.vias)} vias", force=True)
    for layer in board.layers:
        b.write_file(f"{layer.name} artwork (SVG)", f"layer_{layer.name}.svg",
                     lambda p, layer=layer: write_layer_svg(board, layer, p))
    b.write_file("KiCad board", "board.kicad_pcb", lambda p: write_kicad(board, p))
    b.write_file("KiCad project (rules)", "board.kicad_pro", lambda p: write_kicad_pro(board, p))


# ── artwork ─────────────────────────────────────────────────────────────────


def _path(poly) -> str:
    def ring(coords):
        pts = list(coords)
        return "M" + " L".join(f"{x:.3f} {-y:.3f}" for x, y in pts[:-1]) + " Z"

    polys = list(poly.geoms) if isinstance(poly, MultiPolygon) else [poly]
    return " ".join(ring(p.exterior.coords) + " " + " ".join(ring(i.coords) for i in p.interiors) for p in polys)


MASK = "#0d4a45"  # green solder mask on the outer layers
MASK_TINT = "#2a7a6c"  # copper seen through it


def write_layer_svg(board, layer, path: str) -> None:
    W, H = board.size
    i = board.layers.index(layer)
    ink = layer.ink
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{-W / 2:g} {-H / 2:g} {W:g} {H:g}" '
           f'width="{W * 40:g}" height="{H * 40:g}">']
    edge = outline(board)
    if i in (0, len(board.layers) - 1):
        out.append(f'<path d="{_path(edge)}" fill="{MASK}" fill-rule="evenodd"/>')
    out.append(f'<path d="{_path(edge)}" fill="none" stroke="{ink}" stroke-opacity="0.55" stroke-width="0.12"/>')
    if layer.kind == "plane":
        out.append(f'<path d="{_path(plane_shape(board, layer))}" fill="{ink}" fill-opacity="0.55" fill-rule="evenodd"/>')
        # Fine cross-hatch so the plane reads as copper, not paint.
        out.append(f'<path d="{_path(plane_shape(board, layer))}" fill="none" stroke="{ink}" stroke-width="0.08"/>')
    else:
        top = i == 0
        outer = i in (0, len(board.layers) - 1)
        # On the outer layers the tracks lie under the solder mask (a lighter tint of it) and only
        # the pads show bare, gold-plated copper.
        track_ink = MASK_TINT if outer else ink
        for t in board.tracks:
            if t.layer != layer.name:
                continue
            pts = " ".join(f"{x:.3f},{-y:.3f}" for x, y in t.pts)
            out.append(f'<polyline points="{pts}" fill="none" stroke="{track_ink}" stroke-width="{t.width:g}" '
                       'stroke-linecap="round" stroke-linejoin="round"/>')
        side = "top" if top else "bottom"
        if i in (0, len(board.layers) - 1):
            for c in board.components.values():
                if c.side != side:
                    continue
                for p in c.fp.pads:
                    x, y, w, h = c.pad_world(p)
                    out.append(f'<rect x="{x - w / 2:.3f}" y="{-y - h / 2:.3f}" width="{w:.3f}" height="{h:.3f}" '
                               f'rx="{min(w, h) * 0.15:.3f}" fill="{ink}"/>')
    outer = i in (0, len(board.layers) - 1)
    for v in board.vias:
        # Outer layers: vias are tented, so they show as small bumps in the mask.
        out.append(f'<circle cx="{v.x:.3f}" cy="{-v.y:.3f}" r="{board.via_d / 2:g}" fill="{MASK_TINT if outer else ink}"/>')
        out.append(f'<circle cx="{v.x:.3f}" cy="{-v.y:.3f}" r="{board.via_drill / 2:g}" fill="#0b1015"/>')
    for x, y in board.holes:
        out.append(f'<circle cx="{x:g}" cy="{-y:g}" r="{board.hole_d / 2 + 0.45:g}" fill="none" stroke="{ink}" '
                   'stroke-width="0.5"/>')
    if i in (0, len(board.layers) - 1):
        side = "top" if i == 0 else "bottom"
        for c in board.components.values():
            if c.side != side:
                continue
            L, Wd, _ = c.fp.body
            if round(c.rot / 90) % 2:
                L, Wd = Wd, L
            x, y = c.at
            out.append(f'<rect x="{x - L / 2 - 0.25:.3f}" y="{-y - Wd / 2 - 0.25:.3f}" width="{L + 0.5:.3f}" '
                       f'height="{Wd + 0.5:.3f}" fill="none" stroke="#f2f4f5" stroke-width="0.1" stroke-opacity="0.8"/>')
            size = 0.8 if L > 2.5 else 0.45
            ty = -y - Wd / 2 - 0.45
            tx = f"{x:.3f}"
            flip = f' transform="translate({2 * x:.3f} 0) scale(-1 1)"' if side == "bottom" else ""
            out.append(f'<text x="{tx}" y="{ty:.3f}" font-family="Helvetica, Arial, sans-serif" font-size="{size}" '
                       f'text-anchor="middle" fill="#f2f4f5" fill-opacity="0.85"{flip}>{c.ref}</text>')
        label = f"{board.title.upper()} · {layer.name}" if i == 0 else layer.name
        out.append(f'<text x="{-W / 2 + 1.6:g}" y="{H / 2 - 1.4:g}" font-family="Helvetica, Arial, sans-serif" '
                   f'font-size="0.9" fill="#f2f4f5" fill-opacity="0.7">{label}</text>')
    else:
        out.append(f'<text x="{W / 2 - 1.6:g}" y="{H / 2 - 1.4:g}" font-family="Helvetica, Arial, sans-serif" '
                   f'font-size="0.9" text-anchor="end" fill="{ink}" fill-opacity="0.9">{layer.name}'
                   f'{" · " + layer.net if layer.net else ""}</text>')
    out.append("</svg>")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out) + "\n")


# ── KiCad ───────────────────────────────────────────────────────────────────


def _fracture(poly) -> list[list[tuple[float, float]]]:
    """
    Each polygon with holes as one outline, the way KiCad stores a filled zone: every hole is
    joined to the outline by a zero-width bridge running left from its leftmost point.
    """
    from shapely.geometry.polygon import orient

    out = []
    for p in (list(poly.geoms) if isinstance(poly, MultiPolygon) else [poly]):
        if p.is_empty or p.area < 1e-6:
            continue
        p = orient(p, 1.0)
        ring = [tuple(c) for c in list(p.exterior.coords)[:-1]]
        holes = []
        for h in p.interiors:
            pts = [tuple(c) for c in list(h.coords)[:-1]]
            k = min(range(len(pts)), key=lambda i: (pts[i][0], pts[i][1]))
            holes.append(pts[k:] + pts[:k])
        for hole in sorted(holes, key=lambda h: h[0][0]):
            px, py = hole[0]
            best, at = None, None
            n = len(ring)
            for i in range(n):
                (ax, ay), (bx, by) = ring[i], ring[(i + 1) % n]
                if (ay <= py < by) or (by <= py < ay):
                    x = ax + (py - ay) * (bx - ax) / (by - ay)
                    if x < px and (best is None or x > best):
                        best, at = x, i
            if at is None:
                raise ValueError("Could not join a hole of a plane to its outline.")
            q = (best, py)
            ring = ring[: at + 1] + [q] + hole + [hole[0], q] + ring[at + 1:]
        out.append(ring)
    return out


def write_kicad(board, path: str) -> None:
    def xy(x, y):
        return f"{x:.4f} {-y:.4f}"

    def pts(coords):
        return " ".join(f"(xy {xy(x, y)})" for x, y in list(coords)[:-1])

    names = [l.kicad for l in board.layers]
    net_ids = {n: k + 1 for k, n in enumerate(board.nets)}
    for v in board.vias:
        net_ids.setdefault(v.net, len(net_ids) + 1)
    ids = {"F.Cu": 0, "B.Cu": 31}
    ids.update({f"In{k}.Cu": k for k in range(1, 31)})
    out = [
        '(kicad_pcb (version 20240108) (generator "provebench") (generator_version "0.1")',
        f"  (general (thickness {board.thickness:.4f}) (legacy_teardrops no))",
        '  (paper "A4")',
        "  (layers",
    ]
    for l in board.layers:
        out.append(f'    ({ids[l.kicad]} "{l.kicad}" {"power" if l.kind == "plane" else "signal"})')
    out += [
        '    (34 "B.Paste" user) (35 "F.Paste" user)',
        '    (36 "B.SilkS" user "B.Silkscreen") (37 "F.SilkS" user "F.Silkscreen")',
        '    (38 "B.Mask" user) (39 "F.Mask" user)',
        '    (44 "Edge.Cuts" user) (46 "B.CrtYd" user "B.Courtyard") (47 "F.CrtYd" user "F.Courtyard")',
        '    (48 "B.Fab" user) (49 "F.Fab" user)',
        "  )",
        "  (setup",
        "    (stackup",
    ]
    for k, l in enumerate(board.layers):
        out.append(f'      (layer "{l.kicad}" (type "copper") (thickness {l.copper:g}))')
        if l.below:
            out.append(f'      (layer "dielectric {k + 1}" (type "{"prepreg" if k % 2 == 0 else "core"}") '
                       f'(thickness {l.below:g}) (material "FR4") (epsilon_r 4.5) (loss_tangent 0.02))')
    out += ["    )", "    (pad_to_mask_clearance 0)", "  )", '  (net 0 "")']
    for n, k in net_ids.items():
        out.append(f'  (net {k} "{n}")')
    # Outline and holes.
    edge = outline(board)
    out.append(f'  (gr_poly (pts {pts(edge.exterior.coords)}) (stroke (width 0.05) (type solid)) (fill none) (layer "Edge.Cuts"))')
    for k, (x, y) in enumerate(board.holes):
        out.append(f'  (footprint "provebench:MountingHole" (layer "F.Cu") (at {xy(x, y)})'
                   f' (property "Reference" "H{k + 1}" (at 0 -2.5 0) (layer "F.SilkS") (hide yes)'
                   ' (effects (font (size 0.8 0.8) (thickness 0.12))))'
                   f' (attr exclude_from_pos_files exclude_from_bom)'
                   f' (pad "" np_thru_hole circle (at 0 0) (size {board.hole_d:g} {board.hole_d:g}) (drill {board.hole_d:g})'
                   ' (layers "*.Cu" "*.Mask")))')
    # Footprints: pads at their places on the board, the footprint unrotated.
    for c in board.components.values():
        side = "F" if c.side == "top" else "B"
        cx, cy = c.at
        out.append(f'  (footprint "provebench:{c.fp.name}" (layer "{side}.Cu") (at {xy(cx, cy)})')
        out.append(f'    (property "Reference" "{c.ref}" (at 0 0 0) (layer "{side}.Fab")'
                   f' (effects (font (size 0.5 0.5) (thickness 0.08)){" (justify mirror)" if side == "B" else ""}))')
        out.append(f'    (property "Value" "{c.value or c.fp.name}" (at 0 0 0) (layer "{side}.Fab") (hide yes)'
                   ' (effects (font (size 0.5 0.5) (thickness 0.08))))')
        out.append("    (attr smd)")
        for p in c.fp.pads:
            x, y, w, h = c.pad_world(p)
            net = board.net_of(c.ref, p.name)
            net_s = f' (net {net_ids[net]} "{net}")' if net else ""
            out.append(f'    (pad "{p.name}" smd rect (at {x - cx:.4f} {-(y - cy):.4f}) (size {w:.4f} {h:.4f})'
                       f' (layers "{side}.Cu" "{side}.Paste" "{side}.Mask"){net_s})')
        out.append("  )")
    for t in board.tracks:
        kl = next(l.kicad for l in board.layers if l.name == t.layer)
        for a, b in zip(t.pts, t.pts[1:]):
            out.append(f'  (segment (start {xy(*a)}) (end {xy(*b)}) (width {t.width:g}) (layer "{kl}") (net {net_ids[t.net]}))')
    for v in board.vias:
        out.append(f'  (via (at {xy(v.x, v.y)}) (size {board.via_d:g}) (drill {board.via_drill:g}) '
                   f'(layers "F.Cu" "B.Cu") (net {net_ids[v.net]}))')
    for l in board.layers:
        if l.kind != "plane":
            continue
        fill = plane_shape(board, l)
        area = outline(board).buffer(-pcbcheck.PLANE_EDGE, join_style="mitre")
        out.append(f'  (zone (net {net_ids[l.net]}) (net_name "{l.net}") (layer "{l.kicad}") (hatch edge 0.5)')
        out.append(f"    (connect_pads yes (clearance {pcbcheck.ANTIPAD:g})) (min_thickness 0.1) (filled_areas_thickness no)")
        out.append("    (fill yes (thermal_gap 0.3) (thermal_bridge_width 0.3))")
        out.append(f"    (polygon (pts {pts(area.exterior.coords)}))")
        for ring in _fracture(fill):
            out.append(f'    (filled_polygon (layer "{l.kicad}") (pts {pts(ring + [ring[0]])}))')
        out.append("  )")
    out.append(")")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out) + "\n")


def write_kicad_pro(board, path: str) -> None:
    pro = {
        "board": {
            "design_settings": {
                "rules": {
                    "min_clearance": board.clearance,
                    "min_track_width": board.track,
                    "min_via_diameter": board.via_d,
                    "min_through_hole_diameter": board.via_drill,
                    "min_via_annular_width": round((board.via_d - board.via_drill) / 2 - 0.01, 3),
                    "min_copper_edge_clearance": 0.3,
                    "min_hole_clearance": 0.2,
                    "min_hole_to_hole": 0.2,
                },
                "rule_severities": {"lib_footprint_issues": "ignore", "lib_footprint_mismatch": "ignore",
                                    "missing_courtyard": "ignore", "silk_overlap": "ignore",
                                    "silk_over_copper": "ignore", "silk_edge_clearance": "ignore"},
            }
        },
        "meta": {"filename": "board.kicad_pro", "version": 1},
        "net_settings": {
            "classes": [{
                "name": "Default", "clearance": board.clearance, "track_width": board.track,
                "via_diameter": board.via_d, "via_drill": board.via_drill,
                "microvia_diameter": 0.3, "microvia_drill": 0.1, "diff_pair_width": board.track,
                "diff_pair_gap": board.clearance, "diff_pair_via_gap": 0.25,
                "wire_width": 6, "bus_width": 12, "line_style": 0, "schematic_color": "rgba(0, 0, 0, 0.000)",
                "pcb_color": "rgba(0, 0, 0, 0.000)",
            }],
            "meta": {"version": 3},
        },
    }
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(pro, fh, indent=2)
