"""
Circuits and signals: an RC low-pass, a series RLC band-pass and a fifth-order Butterworth
LC filter. Every response is solved by the bench (modified nodal analysis) and again by
ngspice, and the corner frequencies are checked against the textbook formulas.

    ./pb.sh build examples/circuits.py -o out/circuits
"""

import math

from provebench import Bench
from provebench.circuit import Circuit

bench = globals().get("bench") or Bench()
bench.title = "Circuits and signals"
bench.description = (
    "Three filters, each solved twice: by the bench's own nodal analysis and by ngspice. "
    "Bode plots, step responses and corner frequencies, checked against each other and the formulas."
)

# An RC low-pass: f_c = 1 / (2π R C).
rc = Circuit(bench, "rc", "RC low-pass", "1 kΩ and 100 nF: the simplest filter there is.")
rc.V("V1", "in", "0", ac=1, pulse=(0, 1, 0.2e-3))
rc.R("R1", "in", "out", 1e3)
rc.C("C1", "out", "0", 100e-9)
rc.ac("out", 10, 1e6)
rc.tran("out", 2e-3)
rc.cutoff("out", claim=1591.55, formula=1 / (2 * math.pi * 1e3 * 100e-9))
rc.build()

# A series RLC band-pass, output across R: f0 = 1 / (2π √(LC)), Q = √(L/C) / R.
bp = Circuit(bench, "rlc", "RLC band-pass", "10 mH, 25.33 nF and 100 Ω in series: a 10 kHz resonance, Q = 6.3.")
bp.V("V1", "in", "0", ac=1, pulse=(0, 1, 0.1e-3))
bp.L("L1", "in", "a", 10e-3)
bp.C("C1", "a", "out", 25.33e-9)
bp.R("R1", "out", "0", 100)
bp.ac("out", 100, 1e6)
bp.tran("out", 1.5e-3, steps=3000)
bp.build()

# A fifth-order Butterworth low-pass between 50 Ω ends: g_k = 2 sin((2k − 1)π / 10), that is
# 0.618, 1.618, 2, 1.618, 0.618 (taken exactly: the rounded table values move the corner 0.1 Hz).
fc, R0 = 10e3, 50.0
w = 2 * math.pi * fc
g = [2 * math.sin((2 * k - 1) * math.pi / 10) for k in range(1, 6)]
bw = Circuit(bench, "butter", "Butterworth LC filter", "Fifth order, 10 kHz, between 50 Ω source and load: flat, then −100 dB per decade.")
bw.V("V1", "src", "0", ac=1, pulse=(0, 1, 0.05e-3))
bw.R("Rs", "src", "n1", R0)
bw.C("C1", "n1", "0", g[0] / (w * R0))
bw.L("L2", "n1", "n2", g[1] * R0 / w)
bw.C("C3", "n2", "0", g[2] / (w * R0))
bw.L("L4", "n2", "out", g[3] * R0 / w)
bw.C("C5", "out", "0", g[4] / (w * R0))
bw.R("RL", "out", "0", R0)
bw.ac("out", 100, 1e6)
bw.tran("out", 0.6e-3, steps=3000)
bw.cutoff("out", claim=10e3, formula=fc)
bw.build()
