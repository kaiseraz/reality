"""
A compute module: an 8-layer board with a processor, memory, flash, a power IC, a crystal,
passives on both sides, series and pull-up resistors, a status LED, an EEPROM and USB ESD
protection underneath, and a board-to-board connector. Placed here, routed by the
bench, every gap and every connection checked twice, written for KiCad.

    provebench build examples/compute_module.py -o out/compute_module
"""

from provebench import Bench
from provebench.pcb import Board, connector, crystal, passive, qfn

bench = globals().get("bench") or Bench()
bench.title = "Compute module"
bench.description = (
    "A 36 × 36 mm, 8-layer compute module: processor, memory, flash and power IC on top, the "
    "board-to-board connector below. Routed on four signal layers between ground and supply planes."
)

pcb = Board(bench, "cm", size=(36, 36), holes=[(-15, -15), (15, -15), (15, 15), (-15, 15)], hole_d=2.7,
            title="CM-36")

# ── placement ────────────────────────────────────────────────────────────────
pcb.place("U1", qfn(64, size=9.0, height=0.9), (-3, 2), value="Processor",
          mark="PBX A64\nAPPLICATION CPU\nQFN-64 · 2650")
pcb.place("U2", qfn(32, size=5.0, height=0.8), (10.5, 4), value="LPDDR4",
          mark="LPDDR4\n4 Gb · 3733\n2648")
pcb.place("U3", qfn(16, size=3.0, height=0.75), (10.5, -5), value="QSPI flash",
          mark="NOR\n128 Mb")
pcb.place("U4", qfn(24, size=4.0, height=0.85), (-10, -10), value="PMIC",
          mark="PMIC\n4-RAIL\n2649")
pcb.place("Y1", crystal(), (-12, 6.5), value="24 MHz")
pcb.place("L1", passive("0805", height=1.0, color="#3a3d44"), (-4.5, -11.5), value="2.2 µH")
pcb.place("C30", passive("0805"), (-14.5, -6.5), rot=90, value="10 µF")
pcb.place("R1", passive("0402", color="#2b2d31"), (-6.5, -7.5), value="100 k")
pcb.place("C11", passive("0402"), (-14.5, 9), value="12 pF")
pcb.place("C12", passive("0402"), (-14.5, 4), value="12 pF")
decaps = {
    "C1": ((-9.5, 4.5), 90, "3V3"), "C2": ((-9.5, -0.5), 90, "1V8"),
    "C3": ((-5, 8.75), 0, "3V3"), "C4": ((-1, 8.75), 0, "1V8"),
    "C5": ((-6, -4.75), 0, "3V3"), "C6": ((0, -4.75), 0, "1V8"),
    "C7": ((15.5, 0.5), 90, "1V8"), "C8": ((14.75, 8.5), 90, "1V8"),
    "C9": ((13.75, -5), 90, "3V3"), "C10": ((-13.5, -10), 90, "3V3"),
}
for ref, (at, rot, _) in decaps.items():
    pcb.place(ref, passive("0402"), at, rot=rot, value="100 nF")
# Underneath: the connector and bulk capacitors under the processor.
pcb.place("J1", connector(40), (2, -13), side="bottom", value="B2B 40p")
under = {"C20": ((-5, 0.5), "1V8"), "C21": ((-1, 0.5), "1V8"), "C22": ((-5, 3.5), "3V3"), "C23": ((-1, 3.5), "3V3")}
for ref, (at, _) in under.items():
    pcb.place(ref, passive("0603"), at, side="bottom", value="4.7 µF")
# Series resistors on the flash bus, pull-ups on I²C, a status LED.
for k in range(4):
    pcb.place(f"R{10 + k}", passive("0402", color="#2b2d31"), (6.6, -3.2 - 1.2 * k), value="33 R")
pcb.place("R14", passive("0402", color="#2b2d31"), (-11.5, -5.6), value="4.7 k")
pcb.place("R15", passive("0402", color="#2b2d31"), (-11.5, -6.8), value="4.7 k")
pcb.place("R16", passive("0402", color="#2b2d31"), (2, 12.5), value="1 k")
pcb.place("D1", passive("0603", color="#3fbf6a"), (5, 12.5), value="LED")
# Underneath: the I²C EEPROM, ESD protection on USB, and decoupling under the memory.
small = dict(pitch=0.5, size=2.0, height=0.55, ep=0.6, pad_len=0.6)
pcb.place("U5", qfn(8, **small), (-9, -3), side="bottom", value="EEPROM", mark="EE\n64K")
pcb.place("U6", qfn(8, **small), (-4, -9), side="bottom", value="USB ESD", mark="ESD\n2CH")
mem_caps = {"C24": (8, 1.2), "C25": (13, 1.2), "C26": (8, 6.8), "C27": (13, 6.8)}
for ref, at in mem_caps.items():
    pcb.place(ref, passive("0402"), at, side="bottom", value="100 nF")

# ── nets ─────────────────────────────────────────────────────────────────────
# Processor pins: left 1–16 top to bottom, bottom 17–32 left to right, right 33–48 bottom to top,
# top 49–64 right to left.
for i in range(8):
    pcb.connect(f"DQ{i}", f"U1.{48 - i}", f"U2.{1 + i}")  # U1 right (upper half) to U2 left
    pcb.connect(f"DQ{8 + i}", f"U1.{40 - i}", f"U2.{9 + i}")  # U1 right (lower half) to U2 bottom
for i in range(4):
    pcb.connect(f"CA{i}", f"U1.{49 + i}", f"U2.{32 - i}")  # U1 top to U2 top, nearest first
    pcb.connect(f"CA{4 + i}", f"U1.{53 + i}", f"U2.{24 - i}")  # around U2 to its right side
for k, name in enumerate(["QSPI_CLK", "QSPI_D0", "QSPI_D1", "QSPI_CS"]):
    pcb.connect(name, f"U1.{29 + k}", f"R{10 + k}.1")
    pcb.connect(f"{name}_R", f"R{10 + k}.2", f"U3.{1 + k}")
pcb.connect("XTAL_IN", "U1.4", "Y1.4", "C11.2")
pcb.connect("XTAL_OUT", "U1.5", "Y1.2", "C12.2")
for k in range(8):
    pcb.connect(f"GPIO{k}", f"U1.{6 + k}", f"J1.{22 + 2 * k}")
pcb.connect("UART_TX", "U1.14", "J1.38")
pcb.connect("UART_RX", "U1.15", "J1.40")
pcb.connect("USB_DP", "U1.17", "J1.19", "U6.1")
pcb.connect("USB_DM", "U1.18", "J1.21", "U6.2")
pcb.connect("SD_CLK", "U1.26", "J1.23")
pcb.connect("SD_CMD", "U1.27", "J1.25")
pcb.connect("SD_D0", "U1.28", "J1.27")
pcb.connect("PMIC_EN", "U1.21", "U4.20")
pcb.connect("I2C_SDA", "U1.22", "U4.21", "R14.2", "U5.1")
pcb.connect("I2C_SCL", "U1.23", "U4.22", "R15.2", "U5.2")
pcb.connect("LED", "U1.59", "R16.1")
pcb.connect("LED_A", "R16.2", "D1.1")
pcb.connect("VBUS", "J1.1", "J1.2", "J1.3", "J1.4", "U4.1", "U4.2", "C30.2")
pcb.connect("SW", "U4.8", "U4.9", "L1.1")
pcb.connect("FB", "U4.12", "R1.2")

ground = ["U1.2", "U1.16", "U1.19", "U1.25", "U1.57", "U1.64", "U1.EP", "U2.17", "U2.18", "U2.25", "U2.27", "U2.EP",
          "U3.5", "U3.14", "U3.EP", "U4.3", "U4.4", "U4.5", "U4.EP", "Y1.1", "Y1.3", "C11.1", "C12.1", "C30.1"]
ground += [f"J1.{k}" for k in (5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20, 39)]
ground += [f"{ref}.2" for ref in decaps] + [f"{ref}.2" for ref in under] + [f"{ref}.2" for ref in mem_caps]
ground += ["D1.2", "U5.4", "U5.EP", "U6.4", "U6.EP"]
pcb.connect("GND", *ground)
pcb.connect("3V3", "U1.1", "U1.20", "U1.58", "U3.6", "U3.13", "U4.13", "U4.14", "L1.2", "R1.1", "R14.1", "R15.1", "U5.8",
            *[f"{r}.1" for r, (_, _, n) in decaps.items() if n == "3V3"], *[f"{r}.1" for r, (_, n) in under.items() if n == "3V3"])
pcb.connect("1V8", "U1.3", "U1.24", "U1.63", "U2.19", "U2.20", "U2.26", "U2.28", "U4.17", "U4.18",
            *[f"{r}.1" for r in mem_caps],
            *[f"{r}.1" for r, (_, _, n) in decaps.items() if n == "1V8"], *[f"{r}.1" for r, (_, n) in under.items() if n == "1V8"])

pcb.build()
