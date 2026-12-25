"""
A two-stage launch vehicle down to the last rivet: thousands of parts in five levels of
sub-assemblies (vehicle → stage → section → frame joint → bolt), every screw through a real hole.

It shows what a bench of this size needs from its author: each kind of part is made once and put
on the bench many times with at=, and the sub-assemblies form a tree. It is a model of how such a
vehicle is put together, not a design to build or fly.

    python examples/launch_vehicle.py out/launch_vehicle [--plan]
"""

import math
import sys

from build123d import Axis, Box, Circle, Cylinder, Plane, Polyline, Pos, Rot, make_face, revolve

from provebench import Bench
from provebench import standard as S
from provebench.assembly import Assembly
from provebench.history import History

R, WALL = 250.0, 3.0  # the skin: outside radius and thickness
RI = R - WALL
FLANGE_T, FLANGE_ID, BOLT_CIRCLE, BOLTS = 8.0, 440.0, 466.0, 36
STRINGERS, RIVETS = 24, 6
STRINGER_R = 246.9  # its flat back just touches the round skin


def named(h: History, name: str, material: str) -> History:
    h.name, h.material = name, material
    return h


def holes(points, d, z0, t):
    """Drills: one compound of cylinders to cut away at once."""
    return S._sum([Pos(x, y, z0 + t / 2) * Cylinder(d / 2, t + 2) for x, y, *_ in points])


# ── each kind of part, made once ─────────────────────────────────────────────


def ring(od, bore, t, name, bolts=True, material="aluminium"):
    h = History()
    h.extrude(Plane.XY * Circle(od / 2), t, label=f"Disc Ø{od:g} × {t:g}")
    if bore:
        h.extrude(Plane.XY * Circle(bore / 2), t, cut=True, label=f"Bore Ø{bore:g}")
    if bolts:
        h.cut(holes(S.circle_points(BOLT_CIRCLE, BOLTS), 6.6, 0, t), label=f"{BOLTS} holes Ø6.6")
    return named(h, name, material)


def rivet_heights(length):
    a, b = 40.0, length - 40.0
    return [a + (b - a) * k / (RIVETS - 1) for k in range(RIVETS)]


def skin(length):
    h = History()
    h.extrude(Plane.XY * Circle(R), length, label=f"Tube Ø{2 * R:g}")
    h.extrude(Plane.XY * Circle(RI), length, cut=True, label=f"Bore Ø{2 * RI:g}")
    drills = [S.at(p, ax) * Pos(0, 0, -4) * Cylinder(2.05, 14)
              for z in rivet_heights(length) for p, ax in S.radial_points(R, STRINGERS, z)]
    h.cut(S._sum(drills), label=f"{len(drills)} rivet holes Ø4.1")
    return named(h, f"Skin Ø{2 * R:g}×{length:g}", "aluminium")


def stringer(length):
    """Along Z, its back towards +X at x = 0."""
    n = length - 2 * FLANGE_T
    h = History()
    h.add(Pos(-1.5, 0, FLANGE_T + n / 2) * Box(3, 12, n), label="Strip 12×3")
    h.cut(S._sum([Pos(-1.5, 0, z) * Rot(0, 90, 0) * Cylinder(2.05, 6) for z in rivet_heights(length)]),
          label=f"{RIVETS} rivet holes")
    return named(h, f"Stringer {n:g}", "aluminium")


def turned(points, name, material, angle=360.0, start=0.0):
    sketch = make_face(Rot(0, 0, start) * (Plane.XZ * Polyline(*points, close=True)))
    h = History()
    h.revolve(sketch, Axis.Z, angle, label="Turned profile")
    return named(h, name, material)


def chamber():
    outer = [(45, -80), (45, -88), (30, -88), (30, -150), (12, -180), (26, -220), (40, -260), (48, -300)]
    inner = [(45, -300), (37, -260), (23, -220), (8, -180), (26, -148), (26, -80)]
    h = turned(outer + inner, "Combustion chamber and nozzle", "inconel")
    h.cut(holes(S.circle_points(78, 12), 4.5, -88, 8), label="12 holes Ø4.5")
    return h


def injector():
    h = History()
    h.extrude(Plane.XY.offset(-80) * Circle(45), 10, label="Disc Ø90 × 10")
    h.cut(holes(S.circle_points(78, 12), 4.5, -80, 10), label="12 holes Ø4.5")
    h.cut(holes(S.circle_points(36, 18) + S.circle_points(20, 10), 1.6, -80, 10), label="28 injector bores")
    return named(h, "Injector plate", "stainless")


def dome(r, wall, height):
    """Half an ellipsoid shell on z = 0, open below, with a small flat port on top."""
    n = 14
    top = math.radians(86)
    out = [(r * math.cos(top * k / n), height * math.sin(top * k / n)) for k in range(n + 1)]
    ins = [((r - wall) * math.cos(top * k / n), (height - wall) * math.sin(top * k / n)) for k in range(n + 1)]
    return turned(out + ins[::-1], f"Tank dome Ø{2 * r:g}", "aluminium")


def fairing_half(length, name):
    n = 16
    out = [(R * math.sqrt(1 - (0.98 * k / n) ** 2), length * k / n) for k in range(n + 1)]
    ins = [((R - 4) * math.sqrt(1 - (0.98 * k / n) ** 2), (length - 4) * k / n) for k in range(n + 1)]
    return turned(out + ins[::-1], name, "cfrp", 180.0)


# ── the vehicle ──────────────────────────────────────────────────────────────


class Vehicle:
    def __init__(self, bench):
        self.b = bench
        self.kinds: dict = {}

    def kind(self, key, make):
        if key not in self.kinds:
            self.kinds[key] = make()
        return self.kinds[key]

    def joint(self, gid, parent, z, between=0.0):
        """The bolts of a frame joint at z: 36 screws, each with two washers and a nut."""
        self.b.group(gid, name="Frame joint", parent=parent)
        pts = S.circle_points(BOLT_CIRCLE, BOLTS, z=z + between + FLANGE_T)
        S.fasten(self.b, gid, pts, (0, 0, 1), size="M6", length=26 + between, grip=2 * FLANGE_T + between,
                 group=gid, explode=60)

    def section(self, gid, parent, name, z, length):
        """A stiffened shell from z to z + length: skin, two flanges, stringers and their rivets."""
        b = self.b
        b.group(gid, name=name, parent=parent)
        shell = f"{gid}_shell"
        b.group(shell, name=f"{name}: shell", parent=gid)
        b.add(f"{gid}_skin", self.kind(("skin", length), lambda: skin(length)), at=Pos(0, 0, z), group=shell)
        fl = self.kind("flange", lambda: ring(2 * RI, FLANGE_ID, FLANGE_T, "Frame flange"))
        b.add(f"{gid}_flange_low", fl, at=Pos(0, 0, z), group=shell)
        b.add(f"{gid}_flange_top", fl, at=Pos(0, 0, z + length - FLANGE_T), group=shell)
        b.explode(f"{gid}_flange_low", (0, 0, -1), 60, order=1)
        b.explode(f"{gid}_flange_top", (0, 0, 1), 60, order=1)
        stiff = f"{gid}_stringers"
        b.group(stiff, name=f"{name}: stringers", parent=shell)
        st = self.kind(("stringer", length), lambda: stringer(length))
        rv = self.kind("rivet", lambda: S.rivet(4, 6))
        for k in range(STRINGERS):
            a = 360 * k / STRINGERS
            ax = (math.cos(math.radians(a)), math.sin(math.radians(a)), 0)
            b.add(f"{gid}_stringer_{k + 1}", st, at=Pos(0, 0, z) * Rot(0, 0, a) * Pos(STRINGER_R, 0, 0), group=stiff)
            b.explode(f"{gid}_stringer_{k + 1}", tuple(-x for x in ax), 40, order=1)
        i = 0
        for h in rivet_heights(length):
            for p, ax in S.radial_points(R, STRINGERS, z + h):
                i += 1
                b.add(f"{gid}_rivet_{i}", rv, at=S.at(p, ax), group=stiff)
                b.explode(f"{gid}_rivet_{i}", ax, 60, order=0)

    def tank(self, gid, parent, name, z, length):
        """A pressure vessel hung in a section by two rings, with slosh baffles."""
        b, r = self.b, 200.0
        b.group(gid, name=name, parent=parent, explode=(1, 0, 0), distance=700)
        h = History()
        h.extrude(Plane.XY * Circle(r), length, label="Tube Ø400")
        h.extrude(Plane.XY * Circle(r - 3), length, cut=True, label="Bore Ø394")
        b.add(f"{gid}_wall", named(h, f"Tank wall Ø400×{length:g}", "aluminium"), at=Pos(0, 0, z), group=gid)
        d = self.kind("dome", lambda: dome(r, 3.0, 70.0))
        b.add(f"{gid}_dome_1", d, at=Pos(0, 0, z + length), group=gid)
        b.add(f"{gid}_dome_2", d, at=Pos(0, 0, z) * Rot(180, 0, 0), group=gid)
        b.explode(f"{gid}_dome_1", (0, 0, 1), 120, order=1)
        b.explode(f"{gid}_dome_2", (0, 0, -1), 120, order=1)
        hang = self.kind("hang", lambda: ring(487.0, 400, 8, "Tank support ring", bolts=False))
        for k, f in enumerate((0.15, 0.85), 1):
            b.add(f"{gid}_support_{k}", hang, at=Pos(0, 0, z + f * length), group=gid)
        baffle = self.kind("baffle", lambda: ring(394, 300, 2, "Slosh baffle", bolts=False))
        for k in range(4):
            b.add(f"{gid}_baffle_{k + 1}", baffle, at=Pos(0, 0, z + length * (k + 1) / 5), group=gid)

    def engine(self, gid, parent, name, x, y, z):
        """An engine hung under z."""
        b = self.b
        at = Pos(x, y, z)
        b.group(gid, name=name, parent=parent, explode=(0, 0, -1), distance=250)
        b.group(f"{gid}_thrust", name=f"{name}: thrust chamber", parent=gid)
        b.group(f"{gid}_feed", name=f"{name}: feed", parent=gid)
        g, f = f"{gid}_thrust", f"{gid}_feed"
        b.add(f"{gid}_chamber", self.kind("chamber", chamber), at=at, group=g)
        b.add(f"{gid}_injector", self.kind("injector", injector), at=at, group=g)
        b.explode(f"{gid}_chamber", (0, 0, -1), 120, order=1)
        S.fasten(b, f"{gid}_bolt", [(x + px, y + py, z - 70) for px, py, _ in S.circle_points(78, 12)], size="M4",
                 length=25, grip=18, group=g, explode=30)
        def gimbal():
            h = History()
            return named(h.add(Pos(0, 0, -10) * Box(40, 40, 20), label="Block 40×40×20"), "Gimbal block", "titanium")
        def pump():
            h = History()
            h.extrude(Plane.XY.offset(-70) * Circle(25), 50, label="Housing Ø50")
            h.extrude(Plane.XY.offset(-70) * Circle(12), 40, cut=True, label="Rotor bore")
            return named(h, "Turbopump", "aluminium")
        b.add(f"{gid}_gimbal", self.kind("gimbal", gimbal), at=at, group=f)
        b.add(f"{gid}_pump", self.kind("pump", pump), at=at, group=f)
        valve = self.kind("valve", lambda: S.check_valve(8, 30))
        for k, s in enumerate((1, -1), 1):
            b.add(f"{gid}_valve_{k}", valve, at=at * Pos(s * 40, 0, -45), group=f)
            b.explode(f"{gid}_valve_{k}", (s, 0, 0), 50)
        sensor = self.kind("sensor", lambda: S.pressure_sensor(3))
        b.add(f"{gid}_sensor", sensor, at=at * S.at((0, 25, -45), (0, 1, 0)), group=f)
        b.explode(f"{gid}_sensor", (0, 1, 0), 40)

    def avionics(self, gid, parent, z, between_z):
        """A deck clamped in the joint at between_z, with electronics boxes screwed on."""
        b = self.b
        b.group(gid, name="Avionics", parent=parent)
        spots = S.circle_points(300, 8)
        feet = [(x + sx * 32, y + sy * 32) for x, y, _ in spots for sx in (1, -1) for sy in (1, -1)]

        def deck():
            h = ring(2 * RI, 0, 10, "Avionics deck")
            h.cut(holes(feet, 4.5, 0, 10), label=f"{len(feet)} holes Ø4.5")
            return h

        def box():
            h = History()
            h.add(Pos(0, 0, 2) * Box(76, 76, 4), label="Foot plate")
            h.add(Pos(0, 0, 24) * Box(50, 50, 40), label="Housing")
            h.cut(holes([(sx * 32, sy * 32) for sx in (1, -1) for sy in (1, -1)], 4.5, 0, 4), label="4 holes Ø4.5")
            return named(h, "Electronics box", "aluminium")

        b.add(f"{gid}_deck", deck(), at=Pos(0, 0, between_z), group=gid)
        for k, (x, y, _) in enumerate(spots, 1):
            b.add(f"{gid}_box_{k}", self.kind("box", box), at=Pos(x, y, between_z + 10), group=gid)
            b.explode(f"{gid}_box_{k}", (0, 0, 1), 80, order=1)
        S.fasten(b, f"{gid}_bolt", [(x, y, between_z + 14) for x, y in feet], size="M4", length=20, grip=14, group=gid,
                 explode=40)


def build(bench) -> None:
    v = Vehicle(bench)
    bench.group("vehicle", name="Launch vehicle")
    # Stage 1 from the bottom: engine section, thrust plate in the joint, two tank sections.
    bench.group("stage1", name="Stage 1", parent="vehicle", explode=(0, 0, -1), distance=1500)
    z = 0.0
    v.section("aft", "stage1", "Engine section", z, 420)
    z += 420
    plate = ring(2 * RI, 0, 10, "Thrust plate", material="titanium")
    bench.group("engines", name="Engines", parent="stage1", explode=(0, 0, -1), distance=600)
    bench.add("thrust_plate", plate, at=Pos(0, 0, z), group="engines")
    v.engine("engine_1", "engines", "Engine 1", 0, 0, z)
    for k, (x, y, _) in enumerate(S.circle_points(300, 8), 2):
        v.engine(f"engine_{k}", "engines", f"Engine {k}", x, y, z)
    v.joint("joint_a", "stage1", z, between=10)
    z += 10
    for gid, name in (("fuel1", "Fuel section"), ("lox1", "Oxygen section")):
        v.section(gid, "stage1", name, z, 900)
        v.tank(f"{gid}_tank", gid, name.replace("section", "tank"), z + 120, 660)
        z += 900
        v.joint(f"joint_{gid}", "stage1", z)
    # The interstage carries the second engine's bell; stage 2 sits on it.
    v.section("inter", "stage1", "Interstage", z, 420)
    z += 420
    bench.group("stage2", name="Stage 2", parent="vehicle")
    bench.group("engine2_group", name="Upper engine", parent="stage2", explode=(0, 0, -1), distance=300)
    bench.add("upper_plate", plate, at=Pos(0, 0, z), group="engine2_group", name="Thrust plate")
    v.engine("engine_u", "engine2_group", "Vacuum engine", 0, 0, z)
    v.joint("joint_b", "stage2", z, between=10)
    z += 10
    v.section("prop2", "stage2", "Propellant section", z, 900)
    v.tank("prop2_tank", "prop2", "Propellant tank", z + 120, 660)
    z += 900
    v.avionics("avionics", "stage2", z, z)
    v.joint("joint_c", "stage2", z, between=10)
    z += 10
    v.section("bay", "stage2", "Equipment bay", z, 420)
    z += 420
    # The fairing: two halves standing on the last flange.
    bench.group("nose", name="Payload fairing", parent="vehicle", explode=(0, 0, 1), distance=900)
    half = v.kind("fairing", lambda: fairing_half(1100, "Fairing half"))
    for k, a in enumerate((0, 180), 1):
        bench.add(f"fairing_{k}", half, at=Pos(0, 0, z) * Rot(0, 0, a), group="nose")
        bench.explode(f"fairing_{k}", (0, 1 if a == 0 else -1, 0), 400)


def main(out: str, plan: bool = False) -> dict:
    bench = Bench("Launch vehicle", "A two-stage launch vehicle down to the last rivet. It shows how the lab holds an "
                                    "assembly of thousands of parts; it is not a design to build or fly.")
    build(bench)
    bench.annotate("Height", "length", list(bench.parts), axis="z")
    a = Assembly(bench, "vehicle_mass", "Launch vehicle")
    a.stage("Stage 1", ["stage1"]).stage("Stage 2", ["stage2"]).stage("Payload fairing", ["nose"])
    data = a.build()
    if plan:
        from provebench.buildplan import BuildPlan

        BuildPlan(bench, title="Launch vehicle", number="LV-1", assembly=data).build()
    return bench.save(out)


if __name__ == "__main__":
    s = main(sys.argv[1] if len(sys.argv) > 1 else "out/launch_vehicle", "--plan" in sys.argv)
    print(len(s["parts"]), "parts;", s["checks"]["summary"])
    for c in s["checks"]["items"]:
        if not c["ok"]:
            print("FAILED", c["id"], c.get("detail", "")[:300])
