"""A bot's own rocket in CadQuery: every part a named solid, one STEP file. Millimetres, z up from the tail."""
import json, math, os, sys
import cadquery as cq

A = json.loads(os.environ.get("TOOL_ARGS", "{}"))
OUT = os.path.expanduser(A.get("out", "~/workspace/rocket.step"))
OD, WALL = float(A.get("body_mm", 54)), 1.6
ID = OD - 2 * WALL
R = OD / 2


def tube(od, bore, z, h):
    return cq.Workplane("XY", origin=(0, 0, z)).circle(od / 2).circle(bore / 2).extrude(h)


def disc(od, z, h):
    return cq.Workplane("XY", origin=(0, 0, z)).circle(od / 2).extrude(h)


def rod(x, y, d, z, h):
    return cq.Workplane("XY", origin=(x, y, z)).circle(d / 2).extrude(h)


parts = {}
FINS = (0, 120, 240)
FIT = ID - 0.2
lower = tube(OD, ID, 0, 560)
for a in FINS:
    slot = cq.Workplane("XY").box(20, 3.2, 120.4, centered=(False, True, False)).translate((R - 8, 0, 19.8))
    lower = lower.cut(slot.rotate((0, 0, 0), (0, 0, 1), a))
parts["lower_tube"] = lower
parts["motor_tube"] = tube(40.6, 38.4, 0, 310)
for name, z in (("ring_aft", 8), ("ring_mid", 146), ("ring_fwd", 300)):
    parts[name] = tube(FIT, 40.8, z, 6)
parts["motor_case"] = tube(38, 34, -10, 160).union(disc(38, 146, 4))
nozzle = cq.Workplane("XZ").polyline([(5, 14), (12, -10), (16.9, -10), (16.9, 14)]).close().revolve(360, (0, 0, 0), (0, 1, 0))
parts["nozzle"] = nozzle
parts["grains"] = tube(33, 10, 20, 90)
parts["motor_retainer"] = tube(48, 38.2, -6, 6).edges(">Z or <Z").chamfer(0.6)
root, tip, span, sweep = 120, 55, 58, 60
for k, a in enumerate(FINS):
    pts = [(20.5, 20), (R + 0.1, 20), (R + span, 20 + sweep - 45), (R + span, 20 + sweep - 45 + tip), (R + 0.1, 140), (20.5, 140)]
    fin = cq.Workplane("XZ", origin=(0, 1.5, 0)).polyline(pts).close().extrude(3)
    fin = fin.faces(">X").edges("|Z").chamfer(1.0)
    parts["fin_%d" % (k + 1)] = fin.rotate((0, 0, 0), (0, 0, 1), a)
for k, z in enumerate((180, 440)):
    parts["rail_button_%d" % (k + 1)] = (cq.Workplane("YZ", origin=(R + 0.1, 0, z)).circle(3).extrude(4).faces(">X").workplane().circle(5.5).extrude(3)).rotate((0, 0, 0), (0, 0, 1), 60)
parts["main_parachute"] = disc(46, 335, 105).edges().fillet(6)
parts["coupler"] = tube(FIT, FIT - 3.2, 485, 150)
holes = [(19, 0), (-19, 0)]
def lid(z):
    return disc(FIT, z, 4).faces(">Z").workplane(origin=(0, 0, 0)).pushPoints(holes).hole(4.4).faces(">Z").workplane(origin=(0, 0, 0)).hole(5.2)
parts["lid_aft"], parts["lid_fwd"] = lid(481), lid(635)
for k, (x, y) in enumerate(holes):
    parts["rod_%d" % (k + 1)] = rod(x, y, 4, 472, 176)
    for end, z in (("aft", 477.6), ("fwd", 639.2)):
        parts["nut_%s_%d" % (end, k + 1)] = cq.Workplane("XY", origin=(x, y, z)).polygon(6, 7.8).circle(2.1).extrude(3.2)
def eye(z, up):
    s = 1 if up else -1
    ring = cq.Workplane("XZ", origin=(9, 0, z + s * 15)).circle(2).revolve(360, (-9, 0, 0), (-9, 1, 0)).rotate((0, 0, z + s * 15), (1, 0, z + s * 15), 90)
    return rod(0, 0, 5, z - (6 if up else 7), 13).union(ring)
parts["eyebolt_aft"], parts["eyebolt_fwd"] = eye(481, False), eye(639, True)
parts["sled"] = cq.Workplane("XY").box(30, 3, 130, centered=(True, True, False)).translate((0, 0, 494))
parts["battery"] = cq.Workplane("XY").box(22, 9, 42, centered=(True, False, False)).translate((0, -10.6, 500)).edges("|Z").fillet(1.5)
parts["altimeter"] = cq.Workplane("XY").box(13, 1.6, 25, centered=(True, False, False)).translate((0, 4.6, 560))
for k, (x, z) in enumerate(((-4.5, 563), (4.5, 582))):
    parts["standoff_%d" % (k + 1)] = cq.Workplane("XZ", origin=(x, 4.55, z)).circle(1.8).extrude(3.0)
parts["payload_tube"] = tube(OD, ID, 560.2, 200)
parts["drogue_parachute"] = disc(44, 668, 38).edges().fillet(5)
L, rho = 200.0, (R * R + 200.0 ** 2) / (2 * R)
def ogive(inset, z0, top):
    n = 40
    pts = [(math.sqrt(rho ** 2 - (z) ** 2) + R - rho - inset, 760.4 + z) for z in [z0 + (top - z0) * i / n for i in range(n + 1)]]
    return [(max(x, 0.0), z) for x, z in pts]
# The tip ends in a small flat: a point has no area, and a printer cannot make one.
tip_z = 196.0
curve = ogive(0, 0, tip_z)
outer = cq.Workplane("XZ").moveTo(0, 760.4).lineTo(R, 760.4).spline(curve[1:], includeCurrent=True).lineTo(0, curve[-1][1]).close().revolve(360, (0, 0, 0), (0, 1, 0))
shoulder = tube(FIT, FIT - 4, 712, 48.4)
parts["nose_cone"] = outer.cut(cq.Workplane("XY", origin=(0, 0, 760.4)).circle(FIT / 2 - 2).workplane(offset=110).circle(9).loft()).union(shoulder)

asm = cq.Assembly(name="rocket")
for name, w in parts.items():
    if not w.val().isValid():
        sys.exit("%s is not a valid solid" % name)
    asm.add(w, name=name)
os.makedirs(os.path.dirname(OUT), exist_ok=True)
asm.export(OUT)
print(json.dumps({"file": OUT, "parts": len(parts), "bytes": os.path.getsize(OUT)}))
