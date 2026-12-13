"""
A mission, told as it happened: a bot is asked to cool a 15 W sensor pod overnight. It plans,
designs a heat sink, works out its fins two ways, simulates the warm-up two ways, and reports.
One claim comes from a datasheet and is shown as reported, not checked.

    ./pb.sh build examples/mission.py -o out/mission
    (examples/live_mission.py runs the same mission live, step by step.)
"""

import math
import time

import numpy as np
from build123d import Align, Box, Pos
from scipy.integrate import solve_ivp
from scipy.linalg import solve_banded

from provebench import Bench
from provebench.mission import Mission

bench = globals().get("bench") or Bench()
live = globals().get("live")
pace = globals().get("pace", 0.0)  # seconds between steps when run live


def publish(text):
    if live is not None:
        live.publish(text)
        time.sleep(pace)


bench.title = "Mission: cool the sensor pod"
bench.description = "Overnight mission of the thermal bot: a heat sink for a 15 W sensor pod, worked out and checked two ways."

m = Mission(bench, "Cool the sensor pod", who="Thermal bot", live=live,
            goal="Keep the processor junction below 85 °C at 15 W in 35 °C air, with the pod's fan.")
m.plan(["Heat sink geometry", "Fin efficiency, two ways", "Junction temperature", "Warm-up, two ways", "Fan noise"])
time.sleep(pace)

# ── 1 · geometry ─────────────────────────────────────────────────────────────
N, T, H, L, W, B = 9, 1.6, 28.0, 60.0, 60.0, 5.0
m.start(0)
m.note(0, f"Aluminium 6061, base {W:g} × {L:g} × {B:g} mm, {N} fins {T} mm thick, {H:g} mm tall")
sink = Box(W, L, B, align=(Align.CENTER, Align.CENTER, Align.MIN))
pitch = (W - T) / (N - 1)
for i in range(N):
    sink += Pos(-W / 2 + T / 2 + i * pitch, 0, B) * Box(T, L, H, align=(Align.CENTER, Align.CENTER, Align.MIN))
bench.add("heatsink", sink, name="Heat sink", group="sink", material="aluminium")
bench.add("pad", Pos(0, 0, -0.5) * Box(30, 30, 0.5, align=(Align.CENTER, Align.CENTER, Align.MIN)), name="Thermal pad",
          group="pod", material="adhesive")
bench.add("chip", Pos(0, 0, -2.5) * Box(25, 25, 2, align=(Align.CENTER, Align.CENTER, Align.MIN)), name="Processor",
          group="pod", material="epoxy")
bench.explode("heatsink", (0, 0, 1), 30)
bench.explode("chip", (0, 0, -1), 15)
mass = bench.annotate("Heat sink mass", "mass", ["heatsink"], claim=113.9)
m.finish(0, f"{N} fins, 113.9 g", checks=[mass], refs=["heatsink"])
publish("Heat sink drawn")

# ── 2 · fins ─────────────────────────────────────────────────────────────────
h, k = 40.0, 167.0  # W/m²K with the fan, W/mK for 6061
m.start(1)
mm = math.sqrt(2 * h / (k * T * 1e-3))
Hc = (H + T / 2) * 1e-3
eta_a = math.tanh(mm * Hc) / (mm * Hc)
n = 4001
x = np.linspace(0, Hc, n)
dx = x[1] - x[0]
ab = np.zeros((3, n))
ab[1, :] = -2 - (mm * dx) ** 2
ab[0, 1:] = 1
ab[2, :-1] = 1
ab[1, 0], ab[0, 1] = 1, 0
ab[2, -2] = 2
rhs = np.zeros(n)
rhs[0] = 1
theta = solve_banded((1, 1), ab, rhs)
eta_b = float(np.trapezoid(theta, x) / Hc)
m.note(1, "Fin as a 1-D rod with a corrected tip: tanh(mL)/mL, and a 4001-point finite-difference solve")
eta = bench.twice("fin_eta", "Fin efficiency", eta_a, eta_b, method_a="closed form tanh(mL)/(mL)",
                  method_b="finite differences on θ'' = m²θ, 4001 points", claim=0.925, rel=1e-6)
m.finish(1, f"η = {eta:.4f}", checks=["fin_eta"],
         plot={"x": (x * 1000)[::40].tolist(), "y": (theta * (85 - 35))[::40].tolist(),
               "xLabel": "height up the fin (mm)", "yLabel": "above air (K)", "title": "Fin temperature at 50 K base"})
publish("Fin efficiency checked")

# ── 3 · junction ─────────────────────────────────────────────────────────────
P, Tamb, Rjc, Rcs = 15.0, 35.0, 0.8, 0.3
m.start(2)
Af = 2 * L * Hc * 1e-3
Ab = (W * L - N * T * L) * 1e-6
R_a = 1 / (h * (Ab + N * Af * eta_a))
R_b = 1 / (h * (Ab + N * Af * eta_b))
m.note(2, f"Junction to case {Rjc} K/W and pad {Rcs} K/W from the datasheets; sink to air from the fins")
bench.twice("r_sa", "Heat sink to air", R_a, R_b, method_a="closed-form fin efficiency", method_b="finite-difference fin efficiency",
            unit="K/W", claim=0.794, rel=1e-6)
tj = bench.twice("tj", "Junction temperature at 15 W", Tamb + P * (Rjc + Rcs + R_a), Tamb + P * (Rjc + Rcs + R_b),
                 method_a="P · (R_jc + R_cs + R_sa) + T_air, closed form", method_b="the same with the finite-difference R_sa",
                 unit="°C", claim=63.4, rel=1e-6)
m.finish(2, f"T_j = {tj:.1f} °C, {85 - tj:.1f} K below the limit", checks=["r_sa", "tj"])
publish("Junction temperature")

# ── 4 · warm-up ──────────────────────────────────────────────────────────────
m.start(3)
C = 113.9184e-3 * 896 + 40.0  # J/K: the sink, and the pod's 40 J/K
Rt = Rjc + Rcs + R_a
tau = Rt * C
sol = solve_ivp(lambda t, y: [(P - (y[0] - Tamb) / Rt) / C], (0, 3000), [Tamb], method="RK45", rtol=1e-10, atol=1e-10,
                dense_output=True)
tt = np.linspace(0, 3000, 3001)
yy = sol.sol(tt)[0]
target = Tamb + 0.95 * P * Rt
t95_b = float(np.interp(target, yy, tt))
m.note(3, f"Lumped model: C = {C:.0f} J/K, τ = {tau:.0f} s")
t95 = bench.twice("t95", "Time to 95 % of the final temperature", tau * math.log(20) / 60, t95_b / 60,
                  method_a="τ ln 20, closed form", method_b="RK45 integration, crossing interpolated", unit="min",
                  claim=13.4, rel=1e-5)
m.finish(3, f"95 % after {t95:.1f} min", checks=["t95"],
         plot={"x": (tt[::30] / 60).tolist(), "y": yy[::30].tolist(), "xLabel": "time (min)", "yLabel": "junction (°C)",
               "title": "Warm-up at 15 W"})
publish("Warm-up simulated")

# ── 5 · fan ──────────────────────────────────────────────────────────────────
m.start(4)
m.note(4, "Fan: 40 mm, 5000 rpm; noise from the maker's datasheet, not measured here")
m.finish(4, "22 dB(A) at 1 m, per datasheet")

m.claim(f"Junction {tj:.1f} °C at 15 W, limit 85 °C", check="tj")
m.claim("Heat sink 113.9 g, aluminium 6061", check=mass)
m.claim("Fins 92.5 % efficient", check="fin_eta")
m.claim(f"Warm to 95 % in {t95:.1f} min", check="t95")
m.claim("Fan noise 22 dB(A) at 1 m")
m.result(f"The heat sink keeps the junction at {tj:.1f} °C, {85 - tj:.1f} K under the limit. Fan noise is the maker's figure.")
m.build()
