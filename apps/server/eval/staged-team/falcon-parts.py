"""The bot's own drawing program: one part of the Falcon 9 model (1:72) in CadQuery, as a STEP file."""
import json, math, os
import cadquery as cq

A = json.loads(os.environ.get("TOOL_ARGS", "{}"))
OD, W = 50.8, 1.6
ID = OD - 2 * W


def cyl(d, h, z=0, x=0, y=0):
    return cq.Workplane("XY", origin=(x, y, z)).circle(d / 2).extrude(h)


def tube(h, d=OD, bore=ID):
    return cq.Workplane("XY").circle(d / 2).circle(bore / 2).extrude(h)


def turned(points):
    return cq.Workplane("XZ").polyline(points).close().revolve(360, (0, 0, 0), (0, 1, 0))


def bell(d_in, d_throat, d_exit, h, wall):
    if A.get("first_try"):
        return first_bell(d_in, d_throat, d_exit, h, wall)
    a, b, e = d_in / 2, d_throat / 2, d_exit / 2
    con = min(a - b, h * 0.4)
    inner = [(b + (e - b) * (1 - (1 - k) ** 1.8), (h - con) * (1 - k)) for k in [1 - i / 14 for i in range(15)]] + [(a, h)]
    return turned(inner + [(r + wall, z) for r, z in reversed(inner)])


def first_bell(d_in, d_throat, d_exit, h, wall):
    zt = 0.72 * h
    inner = [(d_exit / 2 * (1 - t) ** 0.62 + d_throat / 2 * (1 - (1 - t) ** 0.62), t * zt) for t in [i / 10 for i in range(11)]]
    inner += [(d_in / 2, h)]
    k = wall * 0.9
    return turned(inner + [(r + k, z) for r, z in reversed(inner)])


def stand():
    return cyl(A.get("stand_d", 120), 8).edges(">Z").chamfer(1.5).union(cyl(3.9, 48, 8))


def octaweb():
    plate = cyl(OD, 6)
    return plate.union(cyl(ID - .1, 8, 6).cut(cyl(ID - 6, 8, 6)))


def leg():
    # Wide at the hinge below, narrow above, a rib along the back, as the folded real one.
    body = cq.Workplane("XZ").polyline([(-7, 0), (7, 0), (4, 125), (0, 139), (-4, 125)]).close().extrude(-4)
    return body.translate((0, -2, 0))


def gridfin():
    fin = cq.Workplane("XY").box(17, 21, 3, centered=(True, True, False))
    for i in (-1.5, -.5, .5, 1.5):
        for j in range(4):
            fin = fin.cut(cq.Workplane("XY").box(3.2, 3.2, 3, centered=(True, True, False))
                          .translate((i * 4.0, -4.6 + j * 4.2, 0)))
    return fin


def tray():
    t = cyl(ID - .1, 3).cut(cyl(6, 3, 0, 0, 16))
    for x in (-11, 11):
        for y in (-5.2, 5.2):
            t = t.union(cyl(2.4, 3.5 + 3, 0, x, y))
    return t


def adapter():
    return turned([(20, -10), (ID / 2, -10), (ID / 2, 0), (25.4, 0), (36.1, 14), (34.4, 14), (34.4, 18), (0, 18), (0, 14), (28, 14), (20, 3)])


R = 36.1
OUT = [(R, 0), (R, 95), (34.6, 117), (30.6, 138), (23.8, 157), (14.5, 171), (4, 177), (0, 177)]
IN = [(0, 175.4), (3.6, 175.4), (13.6, 169.7), (22.5, 156), (29.1, 137.4), (33, 116.7), (R - 1.6, 95), (R - 1.6, 0)]


def fairing(side):
    return turned(OUT + IN).cut(cq.Workplane("XY").box(100, 50, 200, centered=(True, True, False)).translate((0, -25 * side, -5)))


def satellite():
    s = cq.Workplane("XY").box(30, 30, 56, centered=(True, True, False)).edges("|Z").chamfer(2)
    return s.union(cq.Workplane("XY").box(34, 1.6, 44, centered=(True, True, False)).translate((0, 0, 6))).union(cyl(16, 4, 56))


PARTS = {
    "stand": stand, "octaweb": octaweb, "leg": leg, "gridfin": gridfin, "board_tray": tray, "adapter": adapter, "satellite": satellite,
    "merlin": lambda: bell(7, 4.4, 10.8, 20, 1), "merlin_mid": lambda: bell(7, 4.4, 10.8, 20, 1), "mvac": lambda: bell(12, 8, 40, 48, 1.2),
    "rp1": lambda: tube(264), "lox": lambda: tube(277), "interstage": lambda: tube(95), "s2": lambda: tube(128),
    "ring_tanks": lambda: tube(24, ID, ID - 4), "ring_inter": lambda: tube(24, ID, ID - 4), "ring_stage": lambda: tube(24, ID, ID - 4),
    "s2_aft": lambda: cyl(ID - 4, 4), "fairing_a": lambda: fairing(1), "fairing_b": lambda: fairing(-1),
}
said = {}
os.makedirs(os.path.expanduser(A.get("dir", "~/workspace/parts")), exist_ok=True)
for name in A.get("parts") or list(PARTS):
    s = PARTS[name]().val()
    path = os.path.expanduser(A.get("dir", "~/workspace/parts") + f"/{name}.step")
    cq.exporters.export(cq.Workplane(s), path)
    said[name] = {"file": path, "volume_mm3": round(s.Volume(), 1), "solids": len(cq.Workplane(s).solids().vals()), "sound": s.isValid()}
print(json.dumps(said))
