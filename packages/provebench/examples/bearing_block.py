"""
A bearing block: the rear bracket bolted to a base plate, a brass bushing in its bore and a
steel shaft through it. Shows groups, a staged exploded view and the interference check.
Run: provebench build examples/bearing_block.py -o out/bearing_block
"""

from build123d import Align, Box, Cylinder, Pos, Rot

bench.title = "Bearing block"  # noqa: F821
bench.description = "Bracket, bushing and shaft on a base plate, held by two M6 bolts."

BORE_Z = 40.0
HOLES = [(-22, 10), (22, 10)]


def bracket():
    plate = Box(60, 40, 8, align=(Align.CENTER, Align.CENTER, Align.MIN))
    web = Pos(0, 0, 8) * Box(30, 12, BORE_Z - 8, align=(Align.CENTER, Align.CENTER, Align.MIN))
    boss = Pos(0, 0, BORE_Z) * Rot(0, 90, 0) * Cylinder(15, 30)
    rib = Pos(0, 0, 8) * Box(8, 36, 14, align=(Align.CENTER, Align.CENTER, Align.MIN))
    b = plate + web + boss + rib
    b -= Pos(0, 0, BORE_Z) * Rot(0, 90, 0) * Cylinder(9, 40)
    for x, y in HOLES:
        b -= Pos(x, y, 0) * Cylinder(3.3, 30)
    slot = Box(16, 6.6, 30) + Pos(-8, 0, 0) * Cylinder(3.3, 30) + Pos(8, 0, 0) * Cylinder(3.3, 30)
    return b - Pos(0, -13, 0) * slot


base = Pos(0, 0, -10) * Box(90, 60, 10, align=(Align.CENTER, Align.CENTER, Align.MIN))
for x, y in HOLES:
    base -= Pos(x, y, -10) * Cylinder(3.3, 30)

bushing = Pos(0, 0, BORE_Z) * Rot(0, 90, 0) * (Cylinder(9, 32) - Cylinder(6, 40))
shaft = Pos(0, 0, BORE_Z) * Rot(0, 90, 0) * Cylinder(6, 70)

bench.add("base", base, name="Base plate", group="base", material="steel")  # noqa: F821
bench.add("bracket", bracket(), name="Rear bracket", group="bracket", material="aluminium")  # noqa: F821
bench.add("bushing", bushing, name="Bushing", group="bearing", material="brass")  # noqa: F821
bench.add("shaft", shaft, name="Shaft Ø12", group="bearing", material="steel")  # noqa: F821

for n, (x, y) in enumerate(HOLES, start=1):
    washer = Pos(x, y, 8) * (Cylinder(6, 1.6, align=(Align.CENTER, Align.CENTER, Align.MIN)) - Cylinder(3.2, 5))
    bolt = Pos(x, y, 9.6) * (
        Cylinder(5, 4, align=(Align.CENTER, Align.CENTER, Align.MIN))
        + Cylinder(3, 30, align=(Align.CENTER, Align.CENTER, Align.MAX))
    )
    nut = Pos(x, y, -10) * (Cylinder(5.5, 5, align=(Align.CENTER, Align.CENTER, Align.MAX)) - Cylinder(3, 12))
    bench.add(f"washer_{n}", washer, name=f"Washer {n}", group="fasteners", material="steel")  # noqa: F821
    bench.add(f"bolt_{n}", bolt, name=f"Bolt M6 {n}", group="fasteners", material="stainless")  # noqa: F821
    bench.add(f"nut_{n}", nut, name=f"Nut M6 {n}", group="fasteners", material="steel")  # noqa: F821
    bench.explode(f"bolt_{n}", (0, 0, 1), 45, order=0)  # noqa: F821
    bench.explode(f"washer_{n}", (0, 0, 1), 28, order=0)  # noqa: F821
    bench.explode(f"nut_{n}", (0, 0, -1), 30, order=0)  # noqa: F821

bench.explode("shaft", (1, 0, 0), 70, order=1)  # noqa: F821
bench.explode("bushing", (-1, 0, 0), 40, order=1)  # noqa: F821
bench.explode("bracket", (0, 0, 1), 25, order=2)  # noqa: F821
bench.explode("base", (0, 0, -1), 15, order=2)  # noqa: F821

f = bench.face  # noqa: F821
bench.annotate("Shaft", "diameter", f("shaft", "cylinder", near=(0, 0, BORE_Z + 6)), claim=12.0)  # noqa: F821
bench.annotate("Bushing outside", "diameter", f("bushing", "cylinder", near=(0, 0, BORE_Z + 9), radius=9), claim=18.0)  # noqa: F821
bench.annotate("Axis height above base", "distance", [f("shaft", "cylinder", near=(0, 0, BORE_Z + 6)), f("base", "plane", near=(40, 25, -10))], claim=50.0)  # noqa: F821
bench.annotate("Fasteners", "count", "@fasteners", claim=6)  # noqa: F821
bench.annotate("Assembly mass", "mass", ["base", "bracket", "bushing", "shaft", "@fasteners"])  # noqa: F821
bench.annotate("Footprint length", "length", "base", axis="x", claim=90.0)  # noqa: F821
