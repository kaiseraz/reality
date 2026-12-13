"""
A rear bracket in aluminium: a base plate with two counterbored mounting holes and a slot, a
web, a rib behind it, and a horizontal boss with a chamfered bore. With its technical drawing:
front, top and right view, section A-A through the bore, two isometric views, dimensions, hole
callouts, datums A, B, C and geometric tolerances; every number on the sheet measured twice.
Run: provebench build examples/rear_bracket.py -o out/rear_bracket
"""

from build123d import Align, Box, Cone, Cylinder, Pos, Rot

from provebench.drawing import Drawing

bench.title = "Rear bracket"  # noqa: F821 — `bench` is provided by provebench
bench.description = "Aluminium bracket that carries an Ø18 bushing 40 mm above its mounting face, with its drawing."

BORE_Z = 40.0

plate = Box(60, 40, 8, align=(Align.CENTER, Align.CENTER, Align.MIN))
web = Pos(0, 0, 8) * Box(30, 12, BORE_Z - 8, align=(Align.CENTER, Align.CENTER, Align.MIN))
boss = Pos(0, 0, BORE_Z) * Rot(0, 90, 0) * Cylinder(15, 30)
rib = Pos(0, 6, 8) * Box(8, 14, 16, align=(Align.CENTER, Align.MIN, Align.MIN))

bracket = plate + web + boss + rib
bracket -= Pos(0, 0, BORE_Z) * Rot(0, 90, 0) * Cylinder(9, 40)
# 1 × 45° chamfers at both ends of the bore.
bracket -= Pos(14.5, 0, BORE_Z) * Rot(0, -90, 0) * Cone(10, 9, 1)
bracket -= Pos(-14.5, 0, BORE_Z) * Rot(0, 90, 0) * Cone(10, 9, 1)
for x in (-22, 22):
    bracket -= Pos(x, 10, 0) * Cylinder(3.3, 30)
    bracket -= Pos(x, 10, 6) * Cylinder(5.5, 4)  # counterbore Ø11, 4 deep
slot = Box(16, 6.6, 30) + Pos(-8, 0, 0) * Cylinder(3.3, 30) + Pos(8, 0, 0) * Cylinder(3.3, 30)
bracket -= Pos(0, -13, 0) * slot

bench.add("bracket", bracket, name="Rear bracket", group="bracket", material="aluminium")  # noqa: F821

f = bench.face  # noqa: F821
bore = f("bracket", "cylinder", near=(0, 0, BORE_Z + 9), radius=9)
boss_face = f("bracket", "cylinder", near=(0, 0, BORE_Z + 15), radius=15)
hole_l = f("bracket", "cylinder", near=(-22, 10 + 3.3, 2), radius=3.3)
hole_r = f("bracket", "cylinder", near=(22, 10 + 3.3, 2), radius=3.3)
cbore = f("bracket", "cylinder", near=(22, 10 + 5.5, 6), radius=5.5)
slot_l = f("bracket", "cylinder", near=(-8 - 3.3, -13, 2), radius=3.3)
slot_r = f("bracket", "cylinder", near=(8 + 3.3, -13, 2), radius=3.3)
bottom = f("bracket", "plane", near=(0, 0, 0))
left_face = f("bracket", "plane", near=(-30, 0, 4))
back_face = f("bracket", "plane", near=(0, 20, 4))
top_face = f("bracket", "plane", near=(26, -16, 8))

# On the 3D model: the numbers that matter most.
bench.annotate("Bore", "diameter", bore, claim=18.0)  # noqa: F821
bench.annotate("Bore height", "distance", [bore, bottom], claim=40.0)  # noqa: F821
bench.annotate("Hole spacing", "distance", [hole_l, hole_r], claim=44.0)  # noqa: F821

# ── the drawing ──────────────────────────────────────────────────────────────
d = Drawing(
    bench,  # noqa: F821
    "bracket",
    title="Rear bracket",
    number="RB-100",
    material="Aluminium 6061-T6",
    finish="Clear anodise, 10 µm",
    notes=["Deburr all edges.", "Bore Ø18 to be reamed.", "Every dimension is checked on the 3D model twice."],
)
front = d.view("front")
top = d.view("top")
right = d.view("right")
sec = d.section("section", "A", through=(0, 0, BORE_Z), normal=(0, -1, 0), on=top)
d.iso("iso", "Front iso", direction=(1, -1, 0.9))
d.iso("iso_back", "Rear iso", direction=(-1, 1.1, 0.8))

d.step("Front profile and slot")
d.length(front, "Overall width", axis="x", claim=60, side="bottom")
d.length(front, "Overall height", axis="z", claim=55, side="left")
d.distance(front, "Plate thickness", [bottom, top_face], claim=8, side="right")
d.length(top, "Overall depth", axis="y", claim=40, side="right")
d.distance(top, "Slot length", [slot_l, slot_r], claim=16, side="bottom")

d.step("Holes and bevels")
d.diameter(top, "Mounting holes", hole_r, claim=6.6, count=2, thru=True, cbore=(11, 4), angle=35, length=16,
           fcf=("pos", "Ø0.2{mmc}", "A", "B", "C"))
d.distance(top, "Hole spacing", [hole_l, hole_r], claim=44, side="top")
d.diameter(top, "Slot width", slot_l, claim=6.6, angle=215, length=12)

d.step("Bore diameters and depths")
d.diameter(right, "Bore", bore, claim=18, tol="H7", angle=40, length=22, fcf=("par", "0.02", "A"))
d.diameter(right, "Boss", boss_face, claim=30, angle=140, length=14)
d.distance(front, "Bore height", [bore, bottom], claim=40, side="left")
d.distance(sec, "Boss length", [f("bracket", "plane", near=(-15, 0, BORE_Z + 13)), f("bracket", "plane", near=(15, 0, BORE_Z + 13))],
           claim=30, side="top")

d.step("Datums A, B and C")
d.datum(right, "A", bottom, side="bottom", along=0.15)
d.datum(top, "B", left_face, side="left", along=0.2)
d.datum(right, "C", back_face, side="right", along=0.08)

d.step("Geometric tolerances")
d.fcf(right, bottom, "flat", "0.05", side="bottom")
d.fcf(front, top_face, "par", "0.05", "A", side="right", along=0.97, length=12)
d.note(sec, "2× C1", f("bracket", "cone", near=(15, 0, BORE_Z + 9.5)), angle=60, length=12)
d.mass()

d.build()
