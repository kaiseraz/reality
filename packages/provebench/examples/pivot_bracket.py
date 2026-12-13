"""
A pivot bracket in aluminium, the kind of part a mechanism hangs from: an eye with a stepped,
reamed bore and a tapered boss on one side, a narrow upper tab with a countersunk hole, and a
wide lower foot with a slot and two dowel holes. Its drawing has a front, right and top view,
section A-A through the bore, two isometric views, about two dozen dimensions with tolerances,
datums A, B, C and geometric tolerances; every number on the sheet measured twice on the model.
Run: provebench build examples/pivot_bracket.py -o out/pivot_bracket
"""

from build123d import Align, Box, Circle, Cone, Cylinder, Plane, Pos, Rectangle, Rot, SlotCenterToCenter, extrude, fillet

from provebench.drawing import Drawing

bench.title = "Pivot bracket"  # noqa: F821 — `bench` is provided by provebench
bench.description = "Aluminium pivot bracket: an Ø24 H7 bore 50 mm up on a tapered boss, a countersunk top tab and a doweled foot, with its drawing."

EYE_Z = 50.0  # the bore's axis
T = 12.0  # plate thickness, y from -6 to +6
TOP_Z = 95.0
HOLE_Z = 86.0  # countersunk hole in the upper tab
SLOT_Z = (16.0, 28.0)  # the slot's two centres
DOWEL_X, DOWEL_Z = 9.0, 7.0

# The profile in the front plane (x across, z up), filleted all round like a machined casting.
eye = Pos(0, EYE_Z) * Circle(24)
upper = Pos(0, (EYE_Z + TOP_Z) / 2) * Rectangle(16, TOP_Z - EYE_Z)
foot = Pos(0, EYE_Z / 2) * Rectangle(30, EYE_Z)
profile = eye + upper + foot
profile = fillet(profile.vertices(), 3)
body = extrude(Plane.XZ.offset(-T / 2) * profile, T)  # Plane.XZ's normal is -y: from y=+6 to y=-6

# The boss on the back: a cone from Ø44 to Ø34, then Ø34 to y = 26.
boss = Pos(0, T / 2, EYE_Z) * Rot(-90, 0, 0) * Cone(22, 17, 8, align=(Align.CENTER, Align.CENTER, Align.MIN))
boss += Pos(0, T / 2 + 8, EYE_Z) * Rot(-90, 0, 0) * Cylinder(17, 12, align=(Align.CENTER, Align.CENTER, Align.MIN))
part = body + boss

# Bore Ø24 through everything, counterbore Ø30 × 4 from the front face, C1 at the boss end.
part -= Pos(0, 0, EYE_Z) * Rot(90, 0, 0) * Cylinder(12, 80)
part -= Pos(0, -T / 2, EYE_Z) * Rot(-90, 0, 0) * Cylinder(15, 4, align=(Align.CENTER, Align.CENTER, Align.MIN))
part -= Pos(0, 26, EYE_Z) * Rot(90, 0, 0) * Cone(13, 12, 1, align=(Align.CENTER, Align.CENTER, Align.MIN))

# Upper tab: Ø6.6 through, countersunk 90° to Ø12 from the front.
part -= Pos(0, 0, HOLE_Z) * Rot(90, 0, 0) * Cylinder(3.3, 40)
part -= Pos(0, -T / 2, HOLE_Z) * Rot(-90, 0, 0) * Cone(6, 0, 6, align=(Align.CENTER, Align.CENTER, Align.MIN))

# Foot: a vertical slot 8 wide, centres 12 apart, and two Ø4 dowel holes.
slot = Plane.XZ.offset(-30) * Pos(0, sum(SLOT_Z) / 2) * SlotCenterToCenter(SLOT_Z[1] - SLOT_Z[0], 8, rotation=90)
part -= extrude(slot, 60)
for x in (-DOWEL_X, DOWEL_X):
    part -= Pos(x, 0, DOWEL_Z) * Rot(90, 0, 0) * Cylinder(2, 40)

bench.add("bracket", part, name="Pivot bracket", group="bracket", material="aluminium")  # noqa: F821

f = bench.face  # noqa: F821
bore = f("bracket", "cylinder", near=(0, 12, EYE_Z + 12), radius=12)
cbore = f("bracket", "cylinder", near=(0, -T / 2 + 2, EYE_Z + 15), radius=15)
boss_cyl = f("bracket", "cylinder", near=(0, 20, EYE_Z + 17), radius=17)
eye_out = f("bracket", "cylinder", near=(-24, 0, EYE_Z), radius=24)
hole = f("bracket", "cylinder", near=(0, 2, HOLE_Z + 3.3), radius=3.3)
slot_lo = f("bracket", "cylinder", near=(0, 0, SLOT_Z[0] - 4), radius=4)
slot_hi = f("bracket", "cylinder", near=(0, 0, SLOT_Z[1] + 4), radius=4)
dowel_l = f("bracket", "cylinder", near=(-DOWEL_X, 0, DOWEL_Z + 2), radius=2)
dowel_r = f("bracket", "cylinder", near=(DOWEL_X, 0, DOWEL_Z + 2), radius=2)
bottom = f("bracket", "plane", near=(0, 0, 0))
top = f("bracket", "plane", near=(0, 0, TOP_Z))
front_face = f("bracket", "plane", near=(12, -T / 2, 20))
back_face = f("bracket", "plane", near=(12, T / 2, 10))
boss_end = f("bracket", "plane", near=(15, 26, EYE_Z))
cb_floor = f("bracket", "plane", near=(0, -T / 2 + 4, EYE_Z + 13.5))
foot_l = f("bracket", "plane", near=(-15, 0, 10))
foot_r = f("bracket", "plane", near=(15, 0, 10))
tab_l = f("bracket", "plane", near=(-8, 0, 80))
tab_r = f("bracket", "plane", near=(8, 0, 80))

# On the 3D model: the numbers that matter most.
bench.annotate("Bore", "diameter", bore, claim=24.0)  # noqa: F821
bench.annotate("Bore height", "distance", [bore, bottom], claim=50.0)  # noqa: F821
bench.annotate("Overall height", "length", "bracket", axis="z", claim=95.0)  # noqa: F821

# ── the drawing ──────────────────────────────────────────────────────────────
d = Drawing(
    bench,  # noqa: F821
    "bracket",
    title="Pivot bracket",
    number="PB-240",
    material="Aluminium 6082-T6",
    finish="Hard anodise, 25 µm",
    tolerances="Linear ±0.1, angles ±0.5°, unless stated. ISO 2768-f.",
    notes=["Break sharp edges 0.2 max.", "Bore Ø24 H7 reamed after anodise.",
           "Every dimension is checked on the 3D model twice."],
)
front = d.view("front")
right = d.view("right")
topv = d.view("top")
sec = d.section("section", "A", through=(0, 0, EYE_Z), normal=(1, 0, 0), on=front)
d.iso("iso", "Front iso", direction=(1, -1.2, 0.8))
d.iso("iso_back", "Rear iso", direction=(-1, 1.3, 0.7))

d.step("Outline and tabs")
d.length(front, "Overall height", axis="z", claim=95, side="left")
d.length(front, "Eye width", axis="x", claim=48, side="top")
d.distance(front, "Foot width", [foot_l, foot_r], claim=30, side="bottom")
d.distance(topv, "Tab width", [tab_l, tab_r], claim=16, side="bottom")
d.length(right, "Overall depth", axis="y", claim=32, side="bottom")
d.distance(right, "Plate thickness", [front_face, back_face], claim=12, side="top", tol="±0.05", decimals=2)

d.step("Bore and boss")
d.diameter(front, "Bore", bore, claim=24, tol="H7", angle=20, length=36, fcf=("perp", "0.02", "A"))
d.diameter(front, "Counterbore", cbore, claim=30, depth=4, angle=145, length=26)
d.radius(front, "Eye", eye_out, claim=24, angle=165, length=12)
d.diameter(sec, "Boss", boss_cyl, claim=34, angle=40, length=14)
d.distance(sec, "Boss length", [back_face, boss_end], claim=20, side="top")
d.distance(front, "Bore height", [bore, bottom], claim=50, side="right", tol="±0.02", decimals=2)

d.step("Holes and slot")
d.diameter(front, "Top hole", hole, claim=6.6, thru=True, csk=(12, 90), angle=40, length=18)
d.distance(sec, "Hole to bore", [hole, bore], claim=36, side="left", tol="±0.05", decimals=2)
d.diameter(front, "Dowel holes", dowel_r, claim=4, count=2, tol="+0.012/0", thru=True, decimals=3, angle=-30, length=16,
           fcf=("pos", "Ø0.02", "A", "B", "C"))
d.distance(front, "Dowel spacing", [dowel_l, dowel_r], claim=18, side="bottom", tol="±0.01", decimals=2)
d.distance(front, "Dowel height", [dowel_l, bottom], claim=7, side="right", orient="z")
d.diameter(front, "Slot width", slot_lo, claim=8, angle=-150, length=12)
d.distance(sec, "Slot centres", [slot_lo, slot_hi], claim=12, side="left")

d.step("Datums A, B and C")
d.datum(right, "A", front_face, side="left", along=0.15)
d.datum(right, "B", bottom, side="bottom", along=0.5)
d.datum(topv, "C", foot_l, side="left", along=0.5)

d.step("Geometric tolerances")
d.fcf(right, front_face, "flat", "0.02", side="left", along=0.85)
d.fcf(topv, foot_r, "perp", "0.05", "A", side="right", along=0.5, length=12)
d.fcf(sec, boss_end, "par", "0.03", "A", side="right", along=0.5)
d.note(sec, "C1", f("bracket", "cone", near=(0, 25.5, EYE_Z + 12.5)), angle=30, length=12)
d.mass()

d.build()
