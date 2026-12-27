"""The parts of a small quadcopter, drawn with CadQuery: one STEP file each in ~/workspace/parts."""
import json
import os

import cadquery as cq

args = json.loads(os.environ.get("TOOL_ARGS", "{}"))
out = os.path.expanduser(args.get("dir", "~/workspace/parts"))
os.makedirs(out, exist_ok=True)
S = 15.25


def holes(z=0):
    """Two screws for each of the four arms, seen from above."""
    import math
    pts = []
    for k in range(4):
        a = math.radians(45 + 90 * k)
        pts += [(r * math.cos(a), r * math.sin(a)) for r in (30, 40)]
    return pts


def hub():
    return cq.Workplane("XY").circle(46).extrude(4).faces(">Z").workplane().pushPoints(holes()).hole(3.2)


def arm():
    a = cq.Workplane("XY").box(115, 16, 8, centered=(True, True, False)).edges("|Z").fillet(4)
    a = a.faces(">Z").workplane(origin=(0, 0, 0)).pushPoints([(30 - 77.5, 0), (40 - 77.5, 0), (112 - 77.5, 0), (128 - 77.5, 0)]).hole(3.2)
    # A slot in the middle saves weight and leaves room for the cables. Too long at first: it broke into the screw.
    long = 76 if args.get("first_try") else 50
    return a.faces(">Z").workplane(origin=(-2, 0, 0)).slot2D(long, 5).cutThruAll()


def top():
    t = cq.Workplane("XY").circle(46).extrude(3)
    t = t.faces(">Z").workplane().pushPoints([(x, y) for x in (-S, S) for y in (-S, S)]).circle(3.5).extrude(5)
    t = t.faces("<Z").workplane(origin=(0, 0, 0)).pushPoints([(x, y) for x in (-S, S) for y in (-S, S)]).hole(3.2)
    return t.faces("<Z").workplane(origin=(0, 0, 0)).pushPoints([(x, -y) for x, y in holes()]).hole(3.2)


def motor():
    m = cq.Workplane("XY").circle(13.9).extrude(20)
    m = m.faces("<Z").workplane(origin=(0, 0, 0)).pushPoints([(-8, 0), (8, 0)]).hole(3.0, 5)
    return m.faces(">Z").workplane(origin=(0, 0, 20)).circle(2.45).extrude(10)


def prop():
    p = cq.Workplane("XY").circle(7).extrude(7)
    blade = cq.Workplane("XY").box(56, 12, 1.6, centered=(False, True, False)).edges("|Z and >X").fillet(5)
    for k in range(3):
        p = p.union(blade.rotate((0, 0, 0), (1, 0, 0), 12).translate((6, 0, 2.6)).rotate((0, 0, 0), (0, 0, 1), 120 * k))
    return p.faces(">Z").workplane(origin=(0, 0, 0)).hole(5)


def battery():
    return cq.Workplane("XY").box(74, 34, 28, centered=(True, True, False)).edges("|X").fillet(3)


def control():
    c = cq.Workplane("XY").box(36.5, 36.5, 1.6, centered=(True, True, False))
    c = c.faces(">Z").workplane(origin=(0, 0, 0)).pushPoints([(x, y) for x in (-S, S) for y in (-S, S)]).hole(3.2)
    return c.union(cq.Workplane("XY", origin=(0, 0, 1.6)).box(10, 10, 1.2, centered=(True, True, False))).union(
        cq.Workplane("XY", origin=(0, 14, 1.6)).box(9, 7, 3.2, centered=(True, True, False)))


def canopy():
    outer = cq.Workplane("XY").box(60, 60, 34, centered=(True, True, False)).edges("|Z").fillet(1.5)
    inner = cq.Workplane("XY", origin=(0, 0, 2)).box(56, 56, 32, centered=(True, True, False))
    return outer.cut(inner)


for name in args.get("parts") or ["hub", "arm", "top", "motor", "prop", "battery", "control", "canopy"]:
    solid = globals()[name]()
    path = os.path.join(out, f"{name}.step")
    cq.exporters.export(solid, path)
    print(name, round(solid.val().Volume() / 1000, 2), "cm3", path)
