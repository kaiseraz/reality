"""
LR-1: a pressure-fed liquid sounding rocket, 3.35 m tall, 200 mm in diameter, burning ethanol
and liquid oxygen. Built the way such a rocket is built, sub-assembly by sub-assembly:

  Rocket LR-1
  ├─ Aft section        skirt, thrust plate, engine, feed valves, four bolted fin assemblies
  │  ├─ Engine          chamber and nozzle with a phenolic liner, injector face plate with 28 orifices,
  │  │                  manifold with two inlets, spark igniter, two face seals, 8 bolts through all three
  │  ├─ Thrust plate    carries the engine on 4 screws, held in the skirt by 8 radial screws
  │  ├─ Feed valves     main fuel and LOX ball valves, lines to the manifold, tube nuts
  │  └─ Fin assembly ×4 fin, two brackets, three bolts through all three, screwed to the skirt
  ├─ Tank section       skin; LOX and fuel tanks, each a tube with two bulkheads sealed by two O-rings
  │  ├─ LOX tank        each and held by 12 radial screws each, port fittings, two carrier rings
  │  └─ Fuel tank
  ├─ Upper section      skin;
  │  ├─ Pressurant      helium bottle on two rings, regulator, tee, check valves, vent valve, lines
  │  ├─ Avionics bay    bulkheads on two rods, sled, flight computer, radio and GPS, batteries
  │  └─ Recovery        drogue, main parachute, shock cord
  ├─ Plumbing           the lines that run between the sections
  └─ Nose cone          cone, tip, shoulder; nylon shear pins
  Two couplers join the three sections, 16 screws each.

Every part is made step by step (provebench.history); fasteners, seals, tubes and valves are
standard parts (provebench.standard); every screw goes through a hole, and the interference check
proves that no two parts overlap. Threads, welds, wiring and the propellants are not modelled.

    ./pb.sh build examples/rocket.py -o out/rocket
"""

import math

import numpy as np
from build123d import Box, Circle, Plane, Polyline, Pos, Rot, Sphere, Spline, extrude, make_face

from provebench import Bench
from provebench import standard as S
from provebench.assembly import Assembly
from provebench.buildplan import BuildPlan
from provebench.history import History

bench = globals().get("bench") or Bench()
bench.title = "LR-1 liquid sounding rocket"
bench.description = (
    "A pressure-fed ethanol / liquid oxygen sounding rocket, 200 mm in diameter: engine with injector and "
    "liner, propellant tanks with sealed bulkheads, helium pressurisation, avionics and recovery, every "
    "part bolted through its holes. Sub-assemblies in four levels; mass and centre of gravity two ways."
)

R, R_IN = 100.0, 97.5  # airframe skin, CFRP
COUPLER_IN = 94.5
TANK_R, TANK_IN = 80.0, 77.0
LINE_R = 86.0  # where the lines run, between the tanks and the skin
TUBE = (6.35, 0.89)  # 1/4" stainless tube


# ── helpers ──────────────────────────────────────────────────────────────────


def named(h: History, name: str, material: str) -> History:
    h.name, h.material = name, material
    return h


def at_z(z):
    return Plane.XY.offset(z)


def holes_sketch(points, d, z):
    return at_z(z) * S._sum([Pos(p[0], p[1]) * Circle(d / 2) for p in points])


def radial_holes(r_out, depth, z_list, n, d, start=0.0):
    """Cylinders drilled radially inwards from r_out, `depth` deep, n per height (a solid to cut)."""
    return S._sum([extrude(Rot(0, 0, start + 360.0 * k / n) * Pos(r_out + 1, 0, z) * (Plane.YZ * Circle(d / 2)),
                           -(depth + 1)) for z in z_list for k in range(n)])


def radial_points(r, z, n, start=0.0):
    pts, axes = [], []
    for k in range(n):
        a = math.radians(start + 360.0 * k / n)
        pts.append((r * math.cos(a), r * math.sin(a), z))
        axes.append((math.cos(a), math.sin(a), 0.0))
    return pts, axes


def tube_part(ro, ri, z0, z1, name, material):
    h = History()
    h.extrude(at_z(z0) * Circle(ro), z1 - z0, label=f"Tube blank Ø{2 * ro:g}")
    h.extrude(at_z(z0) * Circle(ri), z1 - z0, cut=True, label=f"Bore Ø{2 * ri:g}")
    return named(h, name, material)


def profile(pts):
    """A closed outline in (radius, height), to revolve about Z."""
    return make_face(Plane.XZ * Polyline(*pts, close=True))


def rotate_point(p, a):
    c, s = math.cos(math.radians(a)), math.sin(math.radians(a))
    return (c * p[0] - s * p[1], s * p[0] + c * p[1], p[2])


SKIN_HOLES = {"aft": [], "tank": [], "upper": []}


def through_skin(section, pts, axes, d):
    """Remember where screws pass through a skin: its holes are drilled there."""
    SKIN_HOLES[section] += [(p, a, d) for p, a in zip(pts, axes)]


def radial_screws(prefix, section, r, z, n, start, group, order=0, size="M5", length=12):
    """Screws through a skin into the tapped rim of a ring inside it, with a washer under each head."""
    pts, axes = radial_points(r, z, n, start)
    through_skin(section, pts, axes, 5.5 if size == "M5" else 3.4)
    return S.fasten(bench, prefix, pts, size=size, length=length, group=group, order=order, axes=axes, explode=40)


# ── the tree of sub-assemblies ───────────────────────────────────────────────

bench.group("rocket", name="Rocket LR-1", color="#c9d8e8")
bench.group("aft", name="Aft section", parent="rocket", color="#72bfff", explode=(0, 0, -1), distance=450)
bench.group("engine", name="Engine", parent="aft", color="#ff9f6e", explode=(0, 0, -1), distance=260)
bench.group("thrust", name="Thrust plate", parent="aft", color="#7fe3f0", explode=(0, 0, 1), distance=120)
bench.group("valves", name="Feed valves", parent="aft", color="#5fd3a6", explode=(1, 0, 0), distance=160)
for k in range(4):
    a = math.radians(45 + 90 * k)
    bench.group(f"fin{k + 1}", name=f"Fin assembly {k + 1}", parent="aft", color="#f2b766",
                explode=(math.cos(a), math.sin(a), 0), distance=160)
bench.group("tanks", name="Tank section", parent="rocket", color="#a99cff")
bench.group("lox", name="LOX tank", parent="tanks", color="#7fb0ff", explode=(-1, 0, 0), distance=260)
bench.group("fuel", name="Fuel tank", parent="tanks", color="#ff7b8a", explode=(1, 0, 0), distance=260)
bench.group("upper", name="Upper section", parent="rocket", color="#5fd3a6", explode=(0, 0, 1), distance=450)
bench.group("press", name="Pressurant system", parent="upper", color="#c9a24a", explode=(-1, 0, 0), distance=240)
bench.group("avionics", name="Avionics bay", parent="upper", color="#2f6b4f", explode=(1, 0, 0), distance=260)
bench.group("fc", name="Flight computer", parent="avionics", color="#2f6b4f", explode=(0, 1, 0), distance=80)
bench.group("radio", name="Radio and GPS", parent="avionics", color="#2f6b4f", explode=(0, 1, 0), distance=80)
bench.group("recovery", name="Recovery", parent="upper", color="#e2733b", explode=(0, 1, 0), distance=260)
bench.group("plumbing", name="Plumbing", parent="rocket", color="#b8bec7", explode=(0, -1, 0), distance=300)
bench.group("nose", name="Nose cone", parent="rocket", color="#d9d3b4", explode=(0, 0, 1), distance=750)

# ── engine ───────────────────────────────────────────────────────────────────
# Nozzle exit at z = 0, throat Ø22 at z = 60, chamber Ø68 (Ø60 inside the liner), flange at z = 165..175.

INJ_BOLTS = S.circle_points(90, 8, start=22.5)
SEAL = (35.5, 38.5)  # face seal grooves: radius from, to; 3 deep

h = History()
h.revolve(profile([(0, 0), (33, 0), (14, 60), (35, 82), (37, 85), (37, 165), (55, 165), (55, 175), (0, 175)]),
          label="Chamber, throat, bell and flange blank")
h.revolve(profile([(0, -1), (30.317, -1), (11, 60), (30, 85), (34, 85), (34, 176), (0, 176)]), cut=True,
          label="Gas path and liner seat")
h.extrude(holes_sketch(INJ_BOLTS, 6.6, 165), 10, cut=True, label="8 bolt holes Ø6.6 on Ø90")
h.extrude(at_z(175) * (Circle(SEAL[1]) - Circle(SEAL[0])), -3, cut=True, label="Face seal groove")
bench.add("chamber", named(h, "Combustion chamber and nozzle", "stainless"), group="engine")

bench.add("liner", tube_part(34, 30, 85, 175, "Chamber liner", "phenolic"), group="engine")
bench.explode("liner", (0, 0, 1), 140, order=3)

OX, FUEL = S.circle_points(28, 12), S.circle_points(44, 16, start=11.25)
h = History()
h.extrude(at_z(175) * Circle(55), 12, label="Plate blank Ø110 × 12")
h.extrude(holes_sketch(INJ_BOLTS, 6.6, 175), 12, cut=True, label="8 bolt holes Ø6.6")
h.extrude(at_z(175) * Circle(5), 12, cut=True, label="Igniter port Ø10")
h.extrude(holes_sketch(OX, 1.5, 175), 12, cut=True, label="12 oxidiser orifices Ø1.5 on Ø28")
h.extrude(holes_sketch(FUEL, 1.2, 175), 12, cut=True, label="16 fuel orifices Ø1.2 on Ø44")
h.extrude(at_z(187) * (Circle(SEAL[1]) - Circle(SEAL[0])), -3, cut=True, label="Face seal groove")
bench.add("faceplate", named(h, "Injector face plate", "copper"), group="engine")
bench.explode("faceplate", (0, 0, 1), 90, order=2)

for i, z in enumerate((173.5, 185.5), 1):
    bench.add(f"face_seal_{i}", S.o_ring(71, 3), at=S.at((0, 0, z)), group="engine")
    bench.explode(f"face_seal_{i}", (0, 0, 1), 60 + 30 * i, order=2)

MOUNT = S.circle_points(44, 4, start=45)
h = History()
h.extrude(at_z(187) * Circle(55), 12, label="Flange blank Ø110 × 12")
h.extrude(at_z(199) * Circle(32), 16, label="Manifold body Ø64")
for a, side in ((90, "Fuel"), (270, "LOX")):
    h.add(Rot(0, 0, a) * extrude(Pos(50, 0, 193) * (Plane.YZ * Circle(5.5)), 16), label=f"{side} inlet boss")
h.extrude(holes_sketch(INJ_BOLTS, 6.6, 187), 12, cut=True, label="8 bolt holes Ø6.6")
h.extrude(at_z(187) * Circle(5), 28, cut=True, label="Igniter bore Ø10")
for a, side in ((90, "Fuel"), (270, "LOX")):
    h.cut(Rot(0, 0, a) * extrude(Pos(67, 0, 193) * (Plane.YZ * Circle(2.5)), -47), label=f"{side} passage Ø5")
h.extrude(holes_sketch(MOUNT, 6.0, 215), -14, cut=True, label="4 tapped holes M6 × 14 for the thrust plate")
bench.add("manifold", named(h, "Injector manifold", "stainless"), group="engine")
bench.explode("manifold", (0, 0, 1), 120, order=1)

S.fasten(bench, "inj", [(x, y, 199) for x, y, _ in INJ_BOLTS], size="M6", length=40, grip=34, kind="hex",
         group="engine", order=0, explode=50)

h = History()
h.extrude(at_z(175.5) * Circle(4.5), 39.5, label="Electrode rod Ø9")
h.extrude(at_z(215) * S._hexagon(13), 6, label="Hex 13 AF")
h.extrude(at_z(221) * Circle(8), 29, label="Body Ø16")
h.extrude(at_z(250) * Circle(5), 12, label="Connector Ø10")
bench.add("igniter", named(h, "Spark igniter", "stainless"), group="engine")
bench.explode("igniter", (0, 0, 1), 200, order=0)

# ── thrust plate ─────────────────────────────────────────────────────────────

h = History()
h.extrude(at_z(215) * Circle(R_IN), 10, label="Plate blank Ø195 × 10")
h.extrude(at_z(215) * Circle(20), 10, cut=True, label="Igniter opening Ø40")
h.extrude(holes_sketch(MOUNT, 6.6, 215), 10, cut=True, label="4 engine mount holes Ø6.6")
h.extrude(holes_sketch(S.circle_points(120, 6), 30, 215), 10, cut=True, label="6 lightening holes Ø30")
h.extrude(holes_sketch([(0, LINE_R), (0, -LINE_R)], 12, 215), 10, cut=True, label="2 feed line holes Ø12")
h.cut(radial_holes(R_IN, 12.5, [220], 8, 5.0, 22.5), label="8 radial tapped holes M5")
bench.add("thrust_plate", named(h, "Thrust plate", "aluminium"), group="thrust")

S.fasten(bench, "mount", [(x, y, 225) for x, y, _ in MOUNT], size="M6", length=20, group="aft", order=1, explode=60)
radial_screws("thrust", "aft", R, 220, 8, 22.5, "aft", order=1)

# ── feed valves ──────────────────────────────────────────────────────────────

for name, y in (("fuel", LINE_R), ("lox", -LINE_R)):
    sign = 1 if y > 0 else -1
    bench.add(f"{name}_valve", S.ball_valve(6, 60, name="Main valve, ball, 6 mm bore"),
              at=S.at((0, y, 290), (1, 0, 0), x_dir=(0, 0, 1)), group="valves")
    bench.add(f"{name}_line_lower", S.tube([(0, y, 260), (0, y, 193), (0, sign * 66, 193)], *TUBE, bend_radius=8,
                                           name="Feed line, valve to manifold"), group="valves")
    bench.explode(f"{name}_line_lower", (0, 0, -1), 60, order=1)
    bench.add(f"{name}_nut_low", S.tube_nut(TUBE[0]), at=S.at((0, y, 260), (0, 0, -1)), group="valves")
    bench.add(f"{name}_nut_high", S.tube_nut(TUBE[0]), at=S.at((0, y, 320), (0, 0, 1)), group="valves")
    bench.explode(f"{name}_nut_low", (0, 0, -1), 30, order=0)
    bench.explode(f"{name}_nut_high", (0, 0, 1), 30, order=0)

# ── fins ─────────────────────────────────────────────────────────────────────
# Each built at angle 0 (radial = X, across = Y), then turned to 45°, 135°, 225° and 315°.

FIN_BOLT_Z = (60, 150, 240)
FOOT_Z = (60, 180)
for k in range(4):
    ang = 45 + 90 * k
    turn = Rot(0, 0, ang)
    g = f"fin{k + 1}"
    h = History()
    h.extrude(make_face(Plane.XZ * Polyline((100, 20), (220, 110), (220, 200), (100, 280), close=True)), 2, both=True,
              label="Fin plate from its outline, 4 mm")
    h.cut(S._sum([extrude(Pos(113, 3, z) * (Plane.XZ * Circle(2.25)), 6) for z in FIN_BOLT_Z]), label="3 bolt holes Ø4.5")
    bench.add(f"fin_{k + 1}", named(h, "Fin", "gfrp").moved(turn), group=g)
    for s, side in ((1, "right"), (-1, "left")):
        b = History()
        b.add(Pos(112.5, s * 3.5, 140) * Box(25, 3, 220), label="Leg 25 × 3 × 220")
        b.add(Pos(101.5, s * 13.5, 140) * Box(3, 17, 220), label="Foot 17 × 3 × 220")
        b.cut(S._sum([extrude(Pos(113, s * 6, z) * (Plane.XZ * Circle(2.25)), 4 * s) for z in FIN_BOLT_Z]),
              label="3 bolt holes Ø4.5 in the leg")
        b.cut(S._sum([extrude(Pos(104, s * 14, z) * (Plane.YZ * Circle(2.25)), -5) for z in FOOT_Z]),
              label="2 screw holes Ø4.5 in the foot")
        pid = f"fin_{k + 1}_bracket_{side}"
        bench.add(pid, named(b, "Fin bracket", "aluminium").moved(turn), group=g)
        bench.explode(pid, rotate_point((0, s, 0), ang), 40, order=1)
        pts = [rotate_point((103, s * 14, z), ang) for z in FOOT_Z]
        axes = [rotate_point((1, 0, 0), ang)] * len(pts)
        through_skin("aft", pts, axes, 4.5)
        S.fasten(bench, f"fin_{k + 1}_foot_{side}", pts, size="M4", length=12, grip=8, washers=False,
                 group="aft", order=2, axes=axes, explode=30)
    S.fasten(bench, f"fin_{k + 1}_bolt", [rotate_point((113, 5, z), ang) for z in FIN_BOLT_Z], size="M4", length=16,
             grip=10, group=g, order=0, axes=[rotate_point((0, 1, 0), ang)] * 3, explode=30)

# ── tanks ────────────────────────────────────────────────────────────────────


def port_fitting(x, y, z, below: bool, plug=False):
    """A bulkhead port fitting (or a plug): hex outside the bulkhead, threaded stub in its hole."""
    h = History()
    h.extrude(at_z(0) * S._hexagon(14), 15, label="Hex 14 AF")
    h.extrude(at_z(15) * Circle(4), 12, label="Threaded stub Ø8")
    if not plug:
        h.extrude(at_z(0) * Circle(2.5), 27, cut=True, label="Bore Ø5")
    named(h, "Fill port plug" if plug else "Bulkhead port fitting", "stainless")
    return h.moved(S.at((x, y, z), (0, 0, 1 if below else -1)))


def tank(prefix, z0, z1, ports_aft, ports_fwd, name, ring_z):
    """A tank: tube, aft and forward bulkheads with two O-rings and 12 radial screws each, two carrier rings."""
    screw_z = (z0 + 8, z1 - 8)
    grooves = ((z0 + 16, z0 + 23), (z1 - 16, z1 - 23))
    h = tube_part(TANK_R, TANK_IN, z0, z1, f"{name} wall", "aluminium")
    h.cut(radial_holes(TANK_R, 3.5, screw_z, 12, 5.5, 15), label="24 holes Ø5.5 for the bulkhead screws")
    bench.add(f"{prefix}_wall", h, group=prefix)
    for end, which in enumerate(("aft", "fwd")):
        pz = z0 if end == 0 else z1 - 30
        ports = ports_aft if end == 0 else ports_fwd
        out = -1 if end == 0 else 1
        b = History()
        b.extrude(at_z(pz) * Circle(TANK_IN), 30, label="Bulkhead blank Ø154 × 30")
        for gz in grooves[end]:
            b.extrude(at_z(gz - 1.5) * (Circle(TANK_IN + 1) - Circle(TANK_IN - 3)), 3, cut=True,
                      label=f"O-ring groove {abs(gz - pz - (0 if end == 0 else 30)):g} mm in")
        b.extrude(holes_sketch(ports, 8, pz), 30, cut=True, label=f"{len(ports)} port holes Ø8")
        b.cut(radial_holes(TANK_IN, 12, [screw_z[end]], 12, 5.0, 15), label="12 radial tapped holes M5")
        bench.add(f"{prefix}_bulkhead_{which}", named(b, f"{name} bulkhead", "aluminium"), group=prefix)
        bench.explode(f"{prefix}_bulkhead_{which}", (0, 0, out), 120, order=1)
        for i, gz in enumerate(grooves[end], 1):
            oid = f"{prefix}_oring_{which}_{i}"
            bench.add(oid, S.o_ring(148, 3), at=S.at((0, 0, gz)), group=prefix)
            bench.explode(oid, (0, 0, out), 60 + 20 * i, order=1)
        pts, axes = radial_points(TANK_R, screw_z[end], 12, 15)
        S.fasten(bench, f"{prefix}_{which}", pts, size="M5", length=10, washers=False, group=prefix, order=0,
                 axes=axes, explode=30)
        for j, (x, y) in enumerate(ports, 1):
            fid = f"{prefix}_{which}_port_{j}"
            if end == 0:
                bench.add(fid, port_fitting(x, y, pz - 15, True, plug=j > 1), group=prefix)
            else:
                bench.add(fid, port_fitting(x, y, pz + 45, False), group=prefix)
            bench.explode(fid, (0, 0, out), 50, order=0)
    for i, rz in enumerate(ring_z, 1):
        r = History()
        r.extrude(at_z(rz) * Circle(R_IN), 12, label="Ring blank Ø195 × 12")
        r.extrude(at_z(rz) * Circle(TANK_R), 12, cut=True, label="Bore Ø160 to fit the tank")
        r.extrude(holes_sketch([(0, LINE_R), (0, -LINE_R)], 10, rz), 12, cut=True, label="2 line holes Ø10")
        r.cut(radial_holes(R_IN, 10, [rz + 6], 6, 5.0, 0), label="6 radial tapped holes M5")
        bench.add(f"{prefix}_ring_{i}", named(r, "Tank carrier ring", "aluminium"), group=prefix)
        radial_screws(f"{prefix}_ring_{i}", "tank", R, rz + 6, 6, 0, "tanks", order=0)


tank("lox", 470, 1000, [(0, 0), (40, 0)], [(0, 0)], "LOX tank", (510, 948))
tank("fuel", 1100, 1650, [(0, 0), (40, 0)], [(0, 0), (40, 0)], "Fuel tank", (1150, 1595))

# ── pressurant system ────────────────────────────────────────────────────────

h = History()
h.extrude(at_z(1910) * Circle(55), 200, label="Barrel Ø110")
h.add(Pos(0, 0, 1910) * Sphere(55), label="Lower dome")
h.add(Pos(0, 0, 2110) * Sphere(55), label="Upper dome")
h.extrude(at_z(1840) * Circle(10), 20, label="Port boss Ø20")
h.extrude(at_z(2160) * Circle(10), 12, label="Blind boss Ø20")
h.extrude(at_z(1840) * Circle(2.5), 20, cut=True, label="Port bore Ø5")
bench.add("copv", named(h, "Helium bottle, carbon-overwrapped, 3 L", "cfrp"), group="press")
for i, rz in enumerate((1950, 2070), 1):
    r = History()
    r.extrude(at_z(rz) * Circle(R_IN), 10, label="Ring blank Ø195 × 10")
    r.extrude(at_z(rz) * Circle(55), 10, cut=True, label="Bore Ø110 to fit the bottle")
    r.extrude(holes_sketch(S.circle_points(150, 6, start=30), 28, rz), 10, cut=True, label="6 lightening holes Ø28")
    r.cut(radial_holes(R_IN, 10, [rz + 5], 6, 5.0, 0), label="6 radial tapped holes M5")
    bench.add(f"copv_ring_{i}", named(r, "Bottle carrier ring", "aluminium"), group="press")
    bench.explode(f"copv_ring_{i}", (0, 0, 1), 40 * i, order=1)
    radial_screws(f"copv_ring_{i}", "upper", R, rz + 5, 6, 0, "upper", order=1)

bench.add("regulator", S.regulator(6), at=S.at((0, 0, 1800), (1, 0, 0), x_dir=(0, 0, -1)), group="press")
bench.add("copv_line", S.tube([(0, 0, 1824), (0, 0, 1840)], *TUBE, name="Bottle to regulator"), group="press")
tee = History()
tee.add(Pos(0, 0, 1755) * Box(20, 20, 20), label="Block 20 × 20 × 20")
tee.extrude(at_z(1765) * Circle(2.5), -10, cut=True, label="Inlet bore Ø5")
tee.cut(extrude(Pos(10, 0, 1755) * (Plane.YZ * Circle(2.5)), -10), label="Fuel outlet bore Ø5")
tee.cut(extrude(Pos(0, -10, 1755) * (Plane.XZ * Circle(2.5)), -10), label="LOX outlet bore Ø5")
bench.add("tee", named(tee, "Pressurant tee", "stainless"), group="press")
bench.add("reg_line", S.tube([(0, 0, 1776), (0, 0, 1765)], *TUBE, name="Regulator to tee"), group="press")
bench.add("vent_valve", S.ball_valve(4, 40, name="Vent valve, normally open"),
          at=S.at((0, 0, 1685), (1, 0, 0), x_dir=(0, 0, 1)), group="press")
for name, (x, y) in (("fuel", (40, 0)), ("lox", (0, -LINE_R))):
    bench.add(f"{name}_check", S.check_valve(4, 40), at=S.at((x, y, 1720), (1, 0, 0), x_dir=(0, 0, 1)), group="press")
bench.add("fuel_press_line", S.tube([(10, 0, 1755), (40, 0, 1755), (40, 0, 1740)], *TUBE, bend_radius=8,
                                    name="Pressurant line, tee to check valve"), group="press")
bench.add("fuel_press_drop", S.tube([(40, 0, 1700), (40, 0, 1665)], *TUBE, name="Pressurant line to the fuel tank"),
          group="press")
bench.add("lox_press_line", S.tube([(0, -10, 1755), (0, -LINE_R, 1755), (0, -LINE_R, 1740)], *TUBE, bend_radius=8,
                                   name="Pressurant line, tee to check valve"), group="press")

# ── plumbing between the sections ────────────────────────────────────────────

bench.add("fuel_feed", S.tube([(0, 0, 1085), (0, 0, 1065), (0, LINE_R, 1065), (0, LINE_R, 320)], *TUBE, bend_radius=8,
                              name="Fuel feed line"), group="plumbing")
bench.add("lox_feed", S.tube([(0, -LINE_R, 320), (0, -LINE_R, 420), (0, 0, 420), (0, 0, 455)], *TUBE, bend_radius=8,
                             name="LOX feed line"), group="plumbing")
bench.add("lox_press", S.tube([(0, -LINE_R, 1700), (0, -LINE_R, 1035), (0, 0, 1035), (0, 0, 1015)], *TUBE,
                              bend_radius=8, name="Pressurant line to the LOX tank"), group="plumbing")

# ── avionics bay ─────────────────────────────────────────────────────────────

RODS = [(75, 0), (-75, 0)]
for i, bz in enumerate((2200, 2450), 1):
    b = History()
    b.extrude(at_z(bz) * Circle(R_IN), 10, label="Bulkhead blank Ø195 × 10")
    b.extrude(holes_sketch(RODS, 6.4, bz), 10, cut=True, label="2 rod holes Ø6.4")
    if i == 2:
        b.extrude(at_z(bz) * Circle(4), 10, cut=True, label="Tapped hole M8 for the eyebolt")
    b.cut(radial_holes(R_IN, 10, [bz + 5], 6, 5.0, 0), label="6 radial tapped holes M5")
    bench.add(f"av_bulkhead_{i}", named(b, "Avionics bulkhead", "aluminium"), group="avionics")
    bench.explode(f"av_bulkhead_{i}", (0, 0, -1 if i == 1 else 1), 60, order=1)
    radial_screws(f"av_bulkhead_{i}", "upper", R, bz + 5, 6, 0, "upper", order=1)
bench.add("eyebolt", S.eyebolt("M8"), at=S.at((0, 0, 2460)), group="avionics")
bench.explode("eyebolt", (0, 0, 1), 60, order=0)
for i, (x, y) in enumerate(RODS, 1):
    rod = History()
    rod.extrude(at_z(2185) * Pos(x, y) * Circle(3), 290, label="Rod Ø6 × 290")
    bench.add(f"av_rod_{i}", named(rod, "Threaded rod M6", "stainless"), group="avionics")
    bench.explode(f"av_rod_{i}", (0, 0, 1), 320, order=2)
    rail = tube_part(5, 3.2, 2210, 2450, "Sled rail", "nylon").moved(Pos(x, y, 0))
    bench.add(f"av_rail_{i}", rail, group="avionics")
    for end, (z, ax) in enumerate(((2200, -1), (2460, 1))):
        bench.add(f"av_rod_{i}_washer_{end}", S.washer("M6"), at=S.at((x, y, z), (0, 0, ax)), group="avionics")
        bench.add(f"av_rod_{i}_nut_{end}", S.hex_nut("M6"), at=S.at((x, y, z + ax * 1.6), (0, 0, ax)), group="avionics")
        bench.explode(f"av_rod_{i}_washer_{end}", (0, 0, ax), 30, order=0)
        bench.explode(f"av_rod_{i}_nut_{end}", (0, 0, ax), 45, order=0)

BOARDS = {"fc": ((-50, 50, 2240, 2340), [(42, 2248), (-42, 2248), (42, 2332), (-42, 2332)]),
          "radio": ((-45, 45, 2350, 2430), [(37, 2356), (-37, 2356), (37, 2424), (-37, 2424)])}
HOLDER_SCREWS = [(20, 2385), (-20, 2385)]
sled = History()
sled.add(Pos(0, 0, 2324) * Box(140, 3, 228), label="Plate 140 × 228 × 3")
holes = [p for _, pts in BOARDS.values() for p in pts] + HOLDER_SCREWS
sled.cut(S._sum([extrude(Pos(x, 2, z) * (Plane.XZ * Circle(1.6)), 4) for x, z in holes]), label=f"{len(holes)} holes Ø3.2")
bench.add("sled", named(sled, "Avionics sled", "gfrp"), group="avionics")

for g, ((x0, x1, z0, z1), pts) in BOARDS.items():
    b = History()
    b.add(Pos((x0 + x1) / 2, 12.3, (z0 + z1) / 2) * Box(x1 - x0, 1.6, z1 - z0), label="Board, 1.6 mm FR4")
    b.cut(S._sum([extrude(Pos(x, 14, z) * (Plane.XZ * Circle(1.6)), 3) for x, z in pts]), label="4 mounting holes Ø3.2")
    chips = ([("Processor 14 × 14", 0, 2290, 14, 14, 1.6), ("IMU", -25, 2270, 5, 5, 1.0), ("Barometer", 25, 2270, 5, 3, 1.0),
              ("Flash memory", 0, 2260, 8, 6, 1.2), ("Connector", 0, 2325, 24, 6, 6.0)] if g == "fc" else
             [("Radio module", -15, 2390, 20, 16, 2.5), ("GPS module", 18, 2390, 16, 16, 2.0),
              ("Antenna connector", 30, 2415, 6, 6, 5.0)])
    for label, cx, cz, w, hh, t in chips:
        b.add(Pos(cx, 13.1 + t / 2, cz) * Box(w, t, hh), label=label)
    bench.add(f"{g}_board", named(b, "Flight computer board" if g == "fc" else "Radio and GPS board", "fr4"), group=g)
    for j, (x, z) in enumerate(pts, 1):
        bench.add(f"{g}_standoff_{j}", S.standoff("M3", 10), at=S.at((x, 1.5, z), (0, 1, 0)), group=g)
        bench.explode(f"{g}_standoff_{j}", (0, 1, 0), 10, order=1)
    S.fasten(bench, f"{g}_top", [(x, 13.1, z) for x, z in pts], (0, 1, 0), size="M3", length=6, washers=False,
             group=g, order=0, explode=20)
    S.fasten(bench, f"{g}_back", [(x, -1.5, z) for x, z in pts], (0, -1, 0), size="M3", length=6, washers=False,
             group="avionics", order=1, explode=20)

holder = History()
holder.add(Pos(0, -11.75, 2385) * Box(72, 20.5, 40), label="Block 72 × 20.5 × 40")
for z in (2375, 2395):
    holder.cut(extrude(Pos(-33, -12, z) * (Plane.YZ * Circle(9.3)), 66), label=f"Cell cradle Ø18.6, {z - 2365:g} mm up")
holder.cut(S._sum([extrude(Pos(x, -1.5, z) * (Plane.XZ * Circle(1.5)), 8) for x, z in HOLDER_SCREWS]),
           label="2 tapped holes M3")
bench.add("battery_holder", named(holder, "Battery holder", "nylon"), group="avionics")
for j, z in enumerate((2375, 2395), 1):
    cell = History()
    cell.extrude(Pos(-32.5, -12, z) * (Plane.YZ * Circle(9.25)), 65, label="Cell can Ø18.5 × 65")
    bench.add(f"cell_{j}", named(cell, "Li-ion cell 18650", "steel"), group="avionics")
    bench.explode(f"cell_{j}", (1, 0, 0), 120, order=0)
S.fasten(bench, "holder", [(x, 1.5, z) for x, z in HOLDER_SCREWS], (0, 1, 0), size="M3", length=8, washers=False,
         group="avionics", order=1, explode=20)

# ── recovery ─────────────────────────────────────────────────────────────────

for pid, name, r, z0, z1 in (("drogue", "Drogue parachute, packed", 40, 2515, 2635),
                             ("shock_cord", "Shock cord, Kevlar, bundled", 30, 2640, 2700),
                             ("main_chute", "Main parachute, packed", 60, 2705, 2835)):
    h = History()
    h.extrude(at_z(z0) * Circle(r), z1 - z0, label=f"Packed Ø{2 * r:g} × {z1 - z0:g}")
    bench.add(pid, named(h, name, "nylon_fabric"), group="recovery")
    bench.explode(pid, (0, 0, 1), 60, order=0)

# ── nose cone: a tangent ogive, 450 long ─────────────────────────────────────

NOSE_Z, NOSE_L, TIP_Z = 2900.0, 450.0, 3310.0
RHO = (R**2 + NOSE_L**2) / (2 * R)


def ogive_r(z):
    x = NOSE_Z + NOSE_L - z  # from the tip
    return math.sqrt(RHO**2 - (NOSE_L - x) ** 2) + R - RHO


def curved(pts, z_low, z_high):
    """A closed outline in (radius, height): up the axis side, along a smooth curve through pts, back."""
    edges = Polyline((0, z_low), pts[0]) + Spline(*pts) + Polyline(pts[-1], (0, z_high), (0, z_low))
    return make_face(Plane.XZ * edges)


zs = [NOSE_Z + (TIP_Z - NOSE_Z) * k / 24 for k in range(25)]
nose = History()
nose.revolve(curved([(ogive_r(z), z) for z in zs], NOSE_Z, TIP_Z), label="Ogive shell blank")
zi = [NOSE_Z - 1 + (TIP_Z - 5 - NOSE_Z + 1) * k / 24 for k in range(25)]
nose.revolve(curved([(ogive_r(max(z, NOSE_Z)) - 3, z) for z in zi], NOSE_Z - 1, zi[-1]), cut=True,
             label="Hollow to a 3 mm wall")
bench.add("nose_cone", named(nose, "Nose cone", "gfrp"), group="nose")
zt = [TIP_Z + (NOSE_Z + NOSE_L - 0.5 - TIP_Z) * k / 12 for k in range(13)]
tip = History()
tip.revolve(curved([(ogive_r(z), z) for z in zt], TIP_Z, zt[-1]), label="Tip, revolved")
bench.add("nose_tip", named(tip, "Nose tip", "aluminium"), group="nose")
bench.explode("nose_tip", (0, 0, 1), 60, order=0)
sh = tube_part(R_IN, COUPLER_IN, 2840, 2900, "Nose shoulder", "gfrp")
sh.cut(radial_holes(R_IN, 6, [2870], 4, 3.0, 45), label="4 tapped holes M3 for the shear pins")
bench.add("nose_shoulder", sh, group="nose")
pts, axes = radial_points(R, 2870, 4, 45)
through_skin("upper", pts, axes, 3.4)
for pid in S.fasten(bench, "shear_pin", pts, size="M3", length=8, washers=False, group="rocket", order=0, axes=axes,
                    explode=30):
    bench.parts[pid].name, bench.parts[pid].material = "Shear pin, nylon screw M3×8", "nylon"

# ── couplers and skins ───────────────────────────────────────────────────────

for i, (zc, low, high) in enumerate(((400, "aft", "tank"), (1800, "tank", "upper")), 1):
    c = tube_part(R_IN, COUPLER_IN, zc - 60, zc + 60, "Section coupler", "aluminium")
    c.cut(radial_holes(R_IN, 3.5, [zc - 30, zc + 30], 8, 5.0, 22.5), label="16 radial tapped holes M5")
    bench.add(f"coupler_{i}", c, group="rocket")
    radial_screws(f"coupler_{i}_low", low, R, zc - 30, 8, 22.5, "rocket", order=1)
    radial_screws(f"coupler_{i}_high", high, R, zc + 30, 8, 22.5, "rocket", order=1)

for section, (z0, z1, name, group) in {"aft": (0, 400, "Aft skirt", "aft"),
                                       "tank": (400, 1800, "Tank section skin", "tanks"),
                                       "upper": (1800, 2900, "Upper section skin", "upper")}.items():
    h = tube_part(R, R_IN, z0, z1, name, "cfrp")
    holes = SKIN_HOLES[section]
    cyl = [extrude(Plane(origin=tuple(np.asarray(p, float) - np.asarray(a, float) * 12), z_dir=tuple(map(float, a)))
                   * Circle(d / 2), 16) for p, a, d in holes]
    h.cut(S._sum(cyl), label=f"{len(holes)} holes for the screws through it")
    bench.add(f"skin_{section}", h, group=group)

# ── the whole ────────────────────────────────────────────────────────────────

a = Assembly(bench, "rocket", "LR-1", description="Aft section, tank section, upper section, plumbing and nose.")
a.stage("Aft section", ["aft"])
a.stage("Tank section", ["tanks"])
a.stage("Upper section", ["upper"])
a.stage("Plumbing and nose cone", ["plumbing", "nose"])
a.mass(unit="kg")
rocket = a.build()

BuildPlan(bench, title="LR-1 liquid sounding rocket", number="LR-1", assembly=rocket).build()
