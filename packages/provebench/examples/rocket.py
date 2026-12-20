"""
A two-stage rocket, 1.5 m tall: four-engine booster with fins, an upper stage, a payload
and a fairing in two halves. Shows a large assembly: staged exploded view, a section through
the tanks, a parts list counted from the model, and mass and centre of gravity two ways.
Every part is made the way a CAD program would make it (provebench.history): a sketch is
extruded or revolved, then material is added or cut away, and the build plan draws each step.

    ./pb.sh build examples/rocket.py -o out/rocket
"""

import math
from functools import reduce

from build123d import Align, Axis, Box, Circle, Plane, Polyline, Pos, Rectangle, Rot, Sphere, Spline, extrude, make_face

from provebench import Bench
from provebench.assembly import Assembly
from provebench.buildplan import BuildPlan
from provebench.history import History

bench = globals().get("bench") or Bench()
bench.title = "Two-stage rocket"
bench.description = (
    "A 1.5 m sounding rocket in 27 parts: four-engine booster with fins, upper stage, payload and a split "
    "fairing. Parts list counted from the model; mass and centre of gravity computed two ways."
)

R = 50.0  # body radius, mm
WALL = 1.6
FOUR = [(22, 22), (-22, 22), (-22, -22), (22, -22)]


def at(z, x=0.0, y=0.0):
    """The XY plane at a height (and centre): where a sketch is drawn."""
    return Plane((x, y, z))


def profile(pts, x=0.0, y=0.0, z=0.0):
    """A closed outline in (radius, height) about the vertical axis through (x, y), as a face to revolve."""
    return make_face(Pos(x, y, z) * (Plane.XZ * Polyline(*pts, close=True)))


def shell(r, h, z, wall=WALL):
    m = History()
    m.extrude(at(z) * Circle(r), h, label="Tube blank")
    m.extrude(at(z) * Circle(r - wall), h, cut=True, label=f"Bore to a {wall} mm wall")
    return m


def tank(r, h, z, wall=1.2):
    """A cylindrical tank with hemispherical ends, hollow, with a port through each dome."""
    body = h - 2 * r
    m = History()
    m.extrude(at(z + r) * Circle(r), body, label="Barrel")
    m.add(Pos(0, 0, z + r) * Sphere(r), label="Lower dome")
    m.add(Pos(0, 0, z + r + body) * Sphere(r), label="Upper dome")
    inner = (Pos(0, 0, z + r) * Sphere(r - wall) + Pos(0, 0, z + r + body) * Sphere(r - wall)
             + extrude_circle(r - wall, body, z + r))
    m.cut(inner, label=f"Hollow out to a {wall} mm wall")
    m.extrude(at(z - 5) * Circle(5), h + 10, cut=True, label="Port through each dome, Ø10")
    return m


def extrude_circle(r, h, z):
    return extrude(at(z) * Circle(r), h)


def engine(throat, exit_r, length, z, x=0.0, y=0.0):
    """Chamber, throat and bell, revolved; then the bell is hollowed."""
    L = length
    axis = Axis((x, y, z), (0, 0, 1))
    m = History()
    m.revolve(profile([(0, 0), (exit_r, 0), (throat, 0.45 * L), (throat * 1.8, 0.55 * L), (throat * 1.8, 0.85 * L),
                       (0, 0.85 * L)], x, y, z), axis, label="Chamber, throat and bell")
    m.revolve(profile([(0, -1), (exit_r - 0.8, -1), (throat - 0.8, 0.45 * L), (0, 0.45 * L)], x, y, z), axis, cut=True,
              label="Hollow the bell to 0.8 mm")
    return m


def fin(angle):
    pts = [(R + 0.05, 0), (R + 55, 0), (R + 55, 40), (R + 0.05, 120)]
    m = History()
    m.extrude(make_face(Plane.XZ * Polyline(*pts, close=True)), 2.0, both=True, label="Fin plate from its outline")
    return m.moved(Rot(0, 0, angle) * Pos(0, 0, 18))


def fairing(r, h, z):
    """The fairing: a cylinder skirt and an ogive nose, revolved, hollowed; then one half kept."""
    def prof(rr, top, dz=0.0):
        n = 24
        pts = [(rr * math.cos(0.5 * math.pi * k / n) ** 0.5, 60 + (top - 60) * math.sin(0.5 * math.pi * k / n))
               for k in range(n + 1)]
        outline = (Polyline((0, 0), (rr, 0), (rr, 60)) + Spline(*pts[:-1], (0.001, top))
                   + Polyline((0.001, top), (0, top), (0, 0)))
        return make_face(Pos(0, 0, z + dz) * (Plane.XZ * outline))

    half = Pos(0, -200, z - 10) * Box(400, 200, h + 20, align=(Align.CENTER, Align.MIN, Align.MIN))
    out = []
    for keep in (True, False):
        m = History()
        m.revolve(prof(r, h), label="Skirt and ogive nose, revolved")
        m.revolve(prof(r - WALL, h - WALL * 2, -0.01), cut=True, label=f"Hollow to a {WALL} mm wall")
        if keep:
            m.keep(half, label="Split: keep this half")
        else:
            m.cut(half, label="Split: cut the other half away")
        out.append(m)
    return out


def plate(r, t, z, holes, hole_r, label):
    m = History()
    m.extrude(at(z) * Circle(r), t, label=label)
    m.extrude(at(z) * reduce(lambda a, b: a + b, [Pos(x, y) * Circle(hole_r) for x, y in holes]), t, cut=True,
              label=f"{len(holes)} engine holes, Ø{2 * hole_r:g}" if len(holes) > 1 else f"Bore, Ø{2 * hole_r:g}")
    return m


def block(w, d, h, z, x=0.0, y=0.0, label="Block"):
    m = History()
    m.extrude(at(z, x, y) * Rectangle(w, d), h, label=label)
    return m


def adapter(r0, r1, h, z, wall=2.0):
    m = History()
    m.revolve(profile([(0, 0), (r0, 0), (r1, h), (0, h)], z=z), label="Cone, revolved")
    m.revolve(profile([(0, -0.01), (r0 - wall, -0.01), (r1 - wall, h + 0.01), (0, h + 0.01)], z=z), cut=True,
              label=f"Hollow to a {wall:g} mm wall")
    return m


# ── stage 1 ──────────────────────────────────────────────────────────────────
for k, (x, y) in enumerate(FOUR, start=1):
    bench.add(f"engine_{k}", engine(5, 14, 70, 0, x, y), name=f"Booster engine {k}", group="stage1", material="inconel")
    bench.explode(f"engine_{k}", (x, y, -60), 70, order=4)
bench.add("thrust_plate", plate(R - WALL, 6, 70, FOUR, 8.5, "Plate blank"), name="Thrust plate", group="stage1",
          material="aluminium")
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
bench.add("avionics", plate(R - WALL, 25, 1055, [(0, 0)], 18, "Ring blank"), name="Avionics ring",
          group="stage2", material="aluminium")
for k in range(3):
    a = math.radians(120 * k)
    bench.add(f"battery_{k + 1}", block(18, 18, 26, 1080, 30 * math.cos(a), 30 * math.sin(a), "Cell pack"),
              name=f"Battery {k + 1}", group="stage2", material="steel")
    bench.explode(f"battery_{k + 1}", (math.cos(a), math.sin(a), 0.6), 70, order=2)
bench.explode("interstage", (-1, 0, 0), 150, order=3)
bench.explode("skin_2", (1, 0, 0), 160, order=2)
bench.explode("engine_upper", (0, 0, -1), 60, order=3)
bench.explode("fuel_tank_2", (0, 0, -1), 10, order=3)
bench.explode("avionics", (0, 0, 1), 40, order=2)

# ── payload and fairing ──────────────────────────────────────────────────────
bench.add("adapter", adapter(R - WALL, 26, 30, 1106),
          name="Payload adapter", group="payload", material="aluminium")
bench.add("satellite", block(44, 44, 60, 1137, label="Cubesat body"), name="Payload (cubesat 3U)", group="payload", material="aluminium")
left, right = fairing(R, 360, 1055 + 25 + 26)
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
