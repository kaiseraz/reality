"""
Simulations over time: heat leaving a plate, 125 argon-like atoms in a box, and a damped
spring. Each run is checked by a second, independent method: the exact solution as a series,
forces by finite differences and energy kept, the closed form and SciPy.

    ./pb.sh build examples/simulations.py -o out/simulations
"""

from provebench import Bench
from provebench.sim import heat_plate, lennard_jones, oscillator

bench = globals().get("bench") or Bench()
bench.title = "Simulations over time"
bench.description = (
    "A 100 mm aluminium-like plate cooling from 80 °C with its edges at 20 °C; 125 Lennard-Jones atoms in a "
    "periodic box; a damped mass on a spring. Every run checked by a second method."
)

heat_plate(bench, "plate", "Cooling plate", n=41, size=0.1, alpha=1.0e-4, t0=80, edge=20, t_end=12)
lennard_jones(bench, "argon", "Lennard-Jones fluid", n_side=5, steps=1500)
oscillator(bench, "spring", "Damped oscillator", m=1, k=40, c=0.8, x0=0.05, claim_period=0.9955)
