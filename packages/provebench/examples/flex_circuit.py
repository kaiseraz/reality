"""
A long branched flexible circuit, folded to fit a device: a board-to-board connector on a
steel stiffener, a sensor arm that climbs to its block, a branch with exposed copper that
drops down, a gentle rise along the trunk, and a 180° return with a jogged tail.
8 bend zones; every bend's inside radius is checked against the stackup's minimum.
Run: provebench build examples/flex_circuit.py -o out/flex_circuit
"""

from provebench.flex import Flex, Layer, Stackup

bench.title = "Flexible circuit"  # noqa: F821
bench.description = "Two-layer flex, 8 bend zones, folded to install; flat pattern as SVG, IDF and KiCad."

# 0.15 mm two-layer flex: 12 µm copper on a 2 mil polyimide core, coverlay on both sides.
stackup = Stackup([
    Layer("Top coverlay", "polyimide", 0.0125),
    Layer("Top adhesive", "adhesive", 0.025),
    Layer("Top copper", "copper", 0.012),
    Layer("Core polyimide", "polyimide", 0.051),
    Layer("Bottom copper", "copper", 0.012),
    Layer("Bottom adhesive", "adhesive", 0.025),
    Layer("Bottom coverlay", "polyimide", 0.0125),
])
fx = Flex(bench, "fpc", stackup=stackup, use="install")  # noqa: F821

# The trunk: connector end, a step, a long run with a gentle rise, the 180° return, a jogged tail.
trunk = fx.strip("trunk", start=(0, 0), heading=0, width=8)
trunk.straight(30)
trunk.bend(-90, r=2.0, name="B1").straight(6).bend(90, r=2.0, name="B2")
trunk.straight(70)
trunk.bend(30, r=3.0, name="B5").straight(40).bend(-30, r=3.0, name="B6")
trunk.straight(50)
trunk.bend(180, r=5.125, name="B7")
trunk.straight(30).turn(20).straight(14).turn(-20).straight(26)

# The sensor arm leaves to the left and climbs: up, then flat again higher up.
sensor = fx.branch("sensor", parent="trunk", at=62, side="left", width=6)
sensor.straight(18).bend(90, r=2.0, name="B3").straight(10).bend(-90, r=2.0, name="B4").straight(22)

# The copper branch leaves to the right and drops down to its contacts.
copper = fx.branch("copper", parent="trunk", at=96, side="right", width=6)
copper.straight(22).bend(-90, r=2.0, name="B8").straight(28)

# What sits on it.
fx.connector("trunk", at=12, pins=22, pitch=0.4, name="J1", part_number="B2B-22P-0.4")
fx.stiffener("trunk", at=(6, 18), material="steel", thickness=0.2, side="bottom", adhesive="conductive",
             name="Steel stiffener")
fx.component("sensor", at=sensor.length - 3.5, size=(3.6, 2.8, 1.0), name="U1", title="Sensor block",
             part_number="SENSOR-3628")
fx.stiffener("sensor", at=(sensor.length - 7, sensor.length), material="stainless", thickness=0.1, side="bottom",
             adhesive="pressure-sensitive", name="Tail stiffener", subtitle="0.10 mm stainless steel")
fx.contacts("copper", at=(copper.length - 6.5, copper.length - 0.5), count=12, pitch=0.45, name="Exposed copper")
fx.stiffener("copper", at=(copper.length - 7, copper.length), material="fr4", thickness=0.2, side="bottom",
             adhesive="non-conductive", name="FR4 stiffener", subtitle="Nonconductive adhesive")

fx.build()
