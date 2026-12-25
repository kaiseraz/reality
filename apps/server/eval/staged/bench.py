"""The bot's STEP file on the bench: every part named again, the numbers that matter written on and measured twice."""
from build123d import import_step
from provebench.buildplan import BuildPlan

root = import_step(INPUTS + "/rocket.step")
solids = {}
def walk(node, label=""):
    label = node.label or label
    kids = list(node.children)
    if kids:
        for k in kids: walk(k, label)
    else: solids[label] = node
walk(root)
GROUPS = {
    "motor": ("motor_case", "nozzle", "grains", "motor_retainer"),
    "booster": ("lower_tube", "motor_tube", "ring_aft", "ring_mid", "ring_fwd", "fin_1", "fin_2", "fin_3", "rail_button_1", "rail_button_2", "main_parachute"),
    "electronics": ("coupler", "lid_aft", "lid_fwd", "rod_1", "rod_2", "nut_aft_1", "nut_aft_2", "nut_fwd_1", "nut_fwd_2", "eyebolt_aft", "eyebolt_fwd", "sled", "battery", "altimeter", "standoff_1", "standoff_2"),
    "nose": ("payload_tube", "drogue_parachute", "nose_cone"),
}
MATERIAL = {n: m for m, names in {
    "aluminium": ("motor_case", "motor_retainer"), "graphite": ("nozzle",), "propellant": ("grains",),
    "stainless": ("rod_1", "rod_2", "nut_aft_1", "nut_aft_2", "nut_fwd_1", "nut_fwd_2", "eyebolt_aft", "eyebolt_fwd"),
    "kraft": ("lower_tube", "payload_tube", "motor_tube", "coupler"), "plywood": ("ring_aft", "ring_mid", "ring_fwd", "lid_aft", "lid_fwd", "sled"),
    "gfrp": ("fin_1", "fin_2", "fin_3"), "fr4": ("altimeter",), "lipo": ("battery",), "abs": ("nose_cone",),
    "nylon": ("rail_button_1", "rail_button_2", "standoff_1", "standoff_2"), "nylon_fabric": ("main_parachute", "drogue_parachute"),
}.items() for n in names}
COLORS = {"lower_tube": "#e8e6e1", "payload_tube": "#e8e6e1", "nose_cone": "#d9482b", "fin_1": "#d9482b", "fin_2": "#d9482b", "fin_3": "#d9482b", "grains": "#6b5b4b", "battery": "#2f6db3", "altimeter": "#1f7a4d", "main_parachute": "#e0a526", "drogue_parachute": "#e0a526"}
bench.group("rocket", name="Rocket")
bench.group("motor", name="Motor", parent="rocket", explode=(0, 0, -1), distance=260)
bench.group("booster", name="Booster", parent="rocket")
bench.group("electronics", name="Electronics bay", parent="rocket", explode=(0, 0, 1), distance=260)
bench.group("nose", name="Nose", parent="rocket", explode=(0, 0, 1), distance=560)
for group, names in GROUPS.items():
    live.say("Puts the %s on the bench" % group)
    for n in names:
        bench.add(n, solids.pop(n), group=group, material=MATERIAL[n], color=COLORS.get(n))
if solids: raise SystemExit("Parts without a place: %s" % ", ".join(solids))
import math
out = lambda a: (math.cos(math.radians(a)), math.sin(math.radians(a)), 0)
for k, a in enumerate((0, 120, 240)): bench.explode("fin_%d" % (k + 1), out(a), 90, order=2)
for k in (1, 2): bench.explode("rail_button_%d" % k, out(60), 50, order=3)
bench.explode("motor_tube", (0, 0, -1), 330, order=1)
for n in ("ring_aft", "ring_mid", "ring_fwd"): bench.explode(n, (0, 0, -1), 180, order=1)
bench.explode("main_parachute", (0, 0, 1), 260, order=4)
bench.explode("nose_cone", (0, 0, 1), 120, order=1)
bench.explode("drogue_parachute", (1, 0, 0), 90, order=2)
bench.explode("lid_fwd", (0, 0, 1), 60, order=3); bench.explode("lid_aft", (0, 0, -1), 60, order=3)
bench.explode("motor_retainer", (0, 0, -1), 60, order=2); bench.explode("nozzle", (0, 0, -1), 30, order=1)
bench.annotate("Body outside", "diameter", [bench.face("payload_tube", type="cylinder", near=[27, 0, 650], radius=27)], claim=54.0)
bench.annotate("Motor mount bore", "diameter", [bench.face("motor_tube", type="cylinder", near=[19.2, 0, 100], radius=19.2)], claim=38.4)
bench.annotate("Fins", "count", ["fin_1", "fin_2", "fin_3"], claim=3)
bench.annotate("Length over all", "length", list(bench.parts), axis="z", claim=966.4)
bench.annotate("Lift-off mass", "mass", list(bench.parts))
bench.annotate("Fin thickness", "length", ["fin_1"], axis="y", claim=3.0)
bench.annotate("Motor case length", "length", ["motor_case"], axis="z", claim=160.0)
bench.annotate("Coupler length", "length", ["coupler"], axis="z", claim=150.0)
live.say("Draws the build plan")
BuildPlan(bench, title="Rocket 54", number="R54", drawn_by="Mira").build()
