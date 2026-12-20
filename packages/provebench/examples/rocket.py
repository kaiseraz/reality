"""
A two-stage rocket, 1.5 m tall: four-engine booster with fins, an upper stage, a payload
and a fairing in two halves. Shows a large assembly: staged exploded view, a section through
the tanks, a parts list counted from the model, and mass and centre of gravity two ways.

    ./pb.sh build examples/rocket.py -o out/rocket
"""

import math

from build123d import Align, Axis, Box, Cone, Cylinder, Plane, Polyline, Pos, Rot, Sphere, Spline, extrude, make_face, revolve

from provebench import Bench
from provebench.assembly import Assembly
from provebench.buildplan import BuildPlan

bench = globals().get("bench") or Bench()
bench.title = "Two-stage rocket"
bench.description = (
    "A 1.5 m sounding rocket in 27 parts: four-engine booster with fins, upper stage, payload and a split "
    "fairing. Parts list counted from the model; mass and centre of gravity computed two ways."
)

R = 50.0  # body radius, mm
WALL = 1.6
BOT = (Align.CENTER, Align.CENTER, Align.MIN)


def shell(r, h, z, wall=WALL):
    return Pos(0, 0, z) * (Cylinder(r, h, align=BOT) - Pos(0, 0, -1) * Cylinder(r - wall, h + 2, align=BOT))


def tank(r, h, z, wall=1.2):
    """A cylindrical tank with hemispherical ends, hollow, with a port through each dome."""
    def solid(rr, hh):
        return Cylinder(rr, hh, align=BOT) + Sphere(rr) + Pos(0, 0, hh) * Sphere(rr)
    body = h - 2 * r
    port = Pos(0, 0, -r - 5) * Cylinder(5, h + 10, align=BOT)
    return Pos(0, 0, z + r) * (solid(r, body) - solid(r - wall, body) - port)


def engine(throat, exit_r, length, z, x=0.0, y=0.0):
    """Chamber, throat and bell: cones, hollow."""
    ch = Pos(0, 0, length * 0.55) * Cylinder(throat * 1.8, length * 0.3, align=BOT)
    conv = Pos(0, 0, length * 0.45) * Cone(throat, throat * 1.8, length * 0.1, align=BOT)
    bell = Cone(exit_r, throat, length * 0.45, align=BOT)
    inner = Pos(0, 0, -1) * Cone(exit_r - 0.8, throat - 0.8, length * 0.45 + 1.0, align=BOT)
    return Pos(x, y, z) * (ch + conv + bell - inner)


def fin(angle):
    pts = [(R + 0.05, 0), (R + 55, 0), (R + 55, 40), (R + 0.05, 120)]
    f = extrude(make_face(Plane.XZ * Polyline(*pts, close=True)), 2.0, both=True)
    return Rot(0, 0, angle) * Pos(0, 0, 18) * f


def ogive(r, h, z):
    """The fairing: a cylinder skirt and an ogive nose, revolved, hollow; split in two halves."""
    def prof(rr, top):
        n = 24
        pts = [(rr * math.cos(0.5 * math.pi * k / n) ** 0.5, 60 + (top - 60) * math.sin(0.5 * math.pi * k / n)) for k in range(n + 1)]
        outline = Polyline((0, 0), (rr, 0), (rr, 60)) + Spline(*pts[:-1], (0.001, top)) + Polyline((0.001, top), (0, top), (0, 0))
        return revolve(make_face(Plane.XZ * outline), Axis.Z)
    s = prof(r, h) - Pos(0, 0, -0.01) * prof(r - WALL, h - WALL * 2)
    s = Pos(0, 0, z) * s
    half = Pos(0, -200, z - 10) * Box(400, 200, h + 20, align=(Align.CENTER, Align.MIN, Align.MIN))
    return s & half, s - half


# ── stage 1 ──────────────────────────────────────────────────────────────────
for k, (x, y) in enumerate([(22, 22), (-22, 22), (-22, -22), (22, -22)], start=1):
    bench.add(f"engine_{k}", engine(5, 14, 70, 0, x, y), name=f"Booster engine {k}", group="stage1", material="inconel")
    bench.explode(f"engine_{k}", (x, y, -60), 70, order=4)
bench.add("thrust_plate", Pos(0, 0, 70) * (Cylinder(R - WALL, 6, align=BOT)
          - sum((Pos(x, y, 0) * Cylinder(8.5, 20) for x, y in [(22, 22), (-22, 22), (-22, -22), (22, -22)]), start=Pos(0, 0, 0) * Cylinder(0.01, 0.01))),
          name="Thrust plate", group="stage1", material="aluminium")
bench.add("aft_skirt", shell(R, 90, 0), name="Aft skirt", group="stage1", material="aluminium")
bench.add("fuel_tank_1", tank(R - 4, 230, 80), name="Booster fuel tank", group="stage1", material="aluminium")
bench.add("intertank_1", shell(R - WALL, 60, 300), name="Booster intertank", group="stage1", material="aluminium")
bench.add("lox_tank_1", tank(R - 4, 260, 315), name="Booster oxidiser tank", group="stage1", material="aluminium")
bench.add("skin_1", shell(R, 495, 90), name="Booster skin", group="stage1", material="cfrp")
for k in range(4):
    bench.add(f"fin_{k + 1}", fin(45 + 90 * k), name=f"Fin {k + 1}", group="fins", material="titanium")
    a = math.radians(45 + 90 * k)
    bench.explode(f"fin_{k + 1}", (math.cos(a), math.sin(a), 0), 90, order=4)
bench.explode("aft_skirt", (0, 0, -1), 140, order=4)
bench.explode("thrust_plate", (0, 0, -1), 90, order=4)
bench.explode("skin_1", (1, 0, 0), 160, order=3)
bench.explode("fuel_tank_1", (0, 0, -1), 40, order=4)
bench.explode("lox_tank_1", (0, 0, 1), 20, order=4)
bench.explode("intertank_1", (-1, 0, 0), 120, order=4)

# ── stage 2 ──────────────────────────────────────────────────────────────────
bench.add("interstage", shell(R, 110, 585), name="Interstage", group="stage2", material="cfrp")
bench.add("engine_upper", engine(6, 22, 90, 600), name="Upper-stage engine", group="stage2", material="inconel")
bench.add("fuel_tank_2", tank(R - 4, 170, 695), name="Upper fuel tank", group="stage2", material="aluminium")
bench.add("lox_tank_2", tank(R - 4, 170, 875), name="Upper oxidiser tank", group="stage2", material="aluminium")
bench.add("skin_2", shell(R, 360, 695), name="Upper-stage skin", group="stage2", material="cfrp")
bench.add("avionics", Pos(0, 0, 1055) * (Cylinder(R - WALL, 25, align=BOT) - Cylinder(18, 80)), name="Avionics ring",
          group="stage2", material="aluminium")
for k in range(3):
    a = math.radians(120 * k)
    bench.add(f"battery_{k + 1}", Pos(30 * math.cos(a), 30 * math.sin(a), 1080) * Box(18, 18, 26, align=BOT),
              name=f"Battery {k + 1}", group="stage2", material="steel")
    bench.explode(f"battery_{k + 1}", (math.cos(a), math.sin(a), 0.6), 70, order=2)
bench.explode("interstage", (-1, 0, 0), 150, order=3)
bench.explode("skin_2", (1, 0, 0), 160, order=2)
bench.explode("engine_upper", (0, 0, -1), 60, order=3)
bench.explode("fuel_tank_2", (0, 0, -1), 10, order=3)
bench.explode("avionics", (0, 0, 1), 40, order=2)

# ── payload and fairing ──────────────────────────────────────────────────────
bench.add("adapter", Pos(0, 0, 1106) * (Cone(R - WALL, 26, 30, align=BOT) - Cone(R - WALL - 2, 24, 30.01, align=BOT)),
          name="Payload adapter", group="payload", material="aluminium")
bench.add("satellite", Pos(0, 0, 1137) * Box(44, 44, 60, align=BOT), name="Payload (cubesat 3U)", group="payload", material="aluminium")
left, right = ogive(R, 360, 1055 + 25 + 26)
bench.add("fairing_left", left, name="Fairing half 1", group="fairing", material="cfrp")
bench.add("fairing_right", right, name="Fairing half 2", group="fairing", material="cfrp")
bench.explode("fairing_left", (0, -1, 0.15), 140, order=0)
bench.explode("fairing_right", (0, 1, 0.15), 140, order=0)
bench.explode("satellite", (0, 0, 1), 120, order=1)
bench.explode("adapter", (0, 0, 1), 60, order=1)

bench.group("stage1", name="Stage 1 (booster)", color="#72bfff")
bench.group("fins", name="Fins", color="#f2b766")
bench.group("stage2", name="Stage 2", color="#5fd3a6")
bench.group("payload", name="Payload", color="#ff7b8a")
bench.group("fairing", name="Fairing", color="#a99cff")

a = Assembly(bench, "rocket", "Two-stage rocket", description="Booster, upper stage, payload and fairing.")
a.stage("Booster with fins", ["stage1", "fins"])
a.stage("Upper stage", ["stage2"])
a.stage("Payload and fairing", ["payload", "fairing"])
a.mass(unit="kg")
rocket = a.build()

# The build plan: cover, parts list, assembly steps from the exploded view, a drawing per part, one PDF.
BuildPlan(bench, title="Two-stage rocket", number="RK-100", assembly=rocket).build()
