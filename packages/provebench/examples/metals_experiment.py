"""
An experiment on the bench: which of these seven metals packs its atoms closest together?

Each metal is a variant. Its lattice constant is computed twice from the same pair potential, by
two methods that share nothing but the potential itself: a golden-section search over an explicit
lattice sum, and the sum's own minimum condition solved for the spacing. Each one is then held
against the lattice constant measured by X-ray diffraction, with both error ranges written out.

    pb run examples/metals_experiment.py -o out/metals_experiment

The potential is the Morse pair potential fitted by Girifalco and Weizer (1959) to the cohesive
energy, lattice constant and compressibility of each metal. It is a model, and the experiment says
so: agreement with the measured spacing is what the bench checks, metal by metal.
"""

import math

import numpy as np

from provebench import Bench
from provebench.experiment import Experiment
from provebench.molecule import Crystal

# alpha (1/Å), r0 (Å), D (eV), and the measured lattice constant (Å) of the fcc metal.
METALS = {
    "nickel": (1.4199, 2.780, 0.4205, 3.524),
    "copper": (1.3588, 2.866, 0.3429, 3.615),
    "aluminium": (1.1646, 3.253, 0.2703, 4.050),
    "silver": (1.3690, 3.115, 0.3323, 4.086),
    "lead": (1.1836, 3.733, 0.2348, 4.950),
    "calcium": (0.80535, 4.569, 0.1623, 5.580),
    "strontium": (0.73776, 4.988, 0.1513, 6.080),
}
# Every measured value here is from the same table, read at room temperature.
SOURCE = (
    "C. Kittel, Introduction to Solid State Physics, 8th ed., table 2.3 "
    "(cubic lattice constants at room temperature)"
)
SHELLS = 6
SYMBOL = {"nickel": "Ni", "copper": "Cu", "aluminium": "Al", "silver": "Ag", "lead": "Pb",
          "calcium": "Ca", "strontium": "Sr"}


def neighbours() -> np.ndarray:
    """Distances to every neighbour in an fcc lattice, in units of the lattice constant."""
    basis = [(0, 0, 0), (0.5, 0.5, 0), (0.5, 0, 0.5), (0, 0.5, 0.5)]
    out = []
    for i in range(-SHELLS, SHELLS + 1):
        for j in range(-SHELLS, SHELLS + 1):
            for k in range(-SHELLS, SHELLS + 1):
                for b in basis:
                    d = math.sqrt((i + b[0]) ** 2 + (j + b[1]) ** 2 + (k + b[2]) ** 2)
                    if 0 < d <= SHELLS - 0.5:
                        out.append(d)
    return np.array(sorted(out))


D_OVER_A = neighbours()
OFF: dict[str, float] = {}


def energy(a: float, al: float, r0: float, dd: float) -> float:
    """The lattice sum of the Morse potential, per atom, at spacing a."""
    r = D_OVER_A * a
    return 0.5 * float(np.sum(dd * (np.exp(-2 * al * (r - r0)) - 2 * np.exp(-al * (r - r0)))))


def by_search(al: float, r0: float, dd: float, lo: float, hi: float) -> float:
    """Method A: golden-section search for the lowest energy. It never looks at a derivative."""
    g = (math.sqrt(5) - 1) / 2
    x1, x2 = lo, hi
    for _ in range(240):
        c, d = x2 - g * (x2 - x1), x1 + g * (x2 - x1)
        if energy(c, al, r0, dd) < energy(d, al, r0, dd):
            x2 = d
        else:
            x1 = c
    return (x1 + x2) / 2


def by_force(al: float, r0: float, dd: float, lo: float, hi: float) -> float:
    """
    Method B: the spacing at which the forces cancel. dE/da is written out term by term and its
    root found by bisection, so nothing of method A is reused.
    """

    def force(a: float) -> float:
        r = D_OVER_A * a
        e1 = np.exp(-al * (r - r0))
        # dE/da = Σ d/dr [D(e^-2x - 2e^-x)] · (r/a)
        return 0.5 * float(np.sum(dd * (-2 * al) * (e1**2 - e1) * D_OVER_A))

    f_lo, f_hi = force(lo), force(hi)
    if f_lo * f_hi > 0:
        raise ValueError("the forces do not change sign over this range")
    for _ in range(200):
        mid = (lo + hi) / 2
        if force(lo) * force(mid) <= 0:
            hi = mid
        else:
            lo = mid
    return (lo + hi) / 2


bench = Bench(
    "Which of these metals packs its atoms closest?",
    "Seven fcc metals, each one's lattice constant computed twice from a Morse pair potential and "
    "held against the spacing measured by X-ray diffraction.",
)

exp = Experiment(
    bench,
    "spacing",
    question="Which of these seven fcc metals packs its atoms closest together?",
    hypothesis="Nickel, whose atoms sit nearest in the fitted potential, has the smallest spacing",
    expect="nickel",
    field="materials",
    measures="lattice constant",
    unit="Å",
    best="min",
    recipe="examples/metals_experiment.py",
)

for name, (al, r0, dd, a_exp) in METALS.items():
    lo, hi = 0.86 * a_exp, 1.14 * a_exp
    a_search = by_search(al, r0, dd, lo, hi)
    a_force = by_force(al, r0, dd, lo, hi)
    v = exp.variant(name, {"alpha_per_angstrom": al, "r0_angstrom": r0, "well_depth_eV": dd})
    # The error range of the model, not of the arithmetic: a Morse pair potential fitted to a
    # metal reproduces its spacing to about half a percent, and that is what is claimed here. The
    # arithmetic itself is far tighter, and the two methods above show it.
    v.twice(
        a_search,
        a_force,
        method_a="a golden-section search for the lowest energy of the lattice sum",
        method_b="the spacing at which the forces of the same sum cancel, by bisection",
        err=0.005 * a_exp,
    )
    v.literature(a_exp, err=0.005, source=SOURCE)
    OFF[name] = 100 * (a_search - a_exp) / a_exp

# How far off each metal is, in percent, so the widest error range cannot hide a bad one.
bench.note_check(
    "deviation",
    "Every computed spacing is within one percent of the measured one",
    max(abs(x) for x in OFF.values()) <= 1.0,
    "the computed spacing against the measured one, metal by metal",
    " · ".join("%s %+.2f%%" % (n, x) for n, x in OFF.items()),
)

result = exp.conclude()

# The closest-packed metal, drawn as the cell it fills: something to turn, not only a number.
lead = next(v for v in result["variants"] if v["name"] == result["leader"])
fcc = [(0, 0, 0), (0.5, 0.5, 0), (0.5, 0, 0.5), (0, 0.5, 0.5)]
el = SYMBOL[result["leader"]]
cell = Crystal(
    bench,
    "cell",
    "%s, one cubic cell of the closest-packed metal" % result["leader"],
    a=lead["value"],
    basis=[(el, p) for p in fcc],
    formula_units=4,
    structure="face-centred cubic, Fm-3m",
    formula=el,
    repeat=(2, 2, 2),
)
# The spacing the experiment settled on, measured again on the cell that is drawn.
cell.nearest(el, el, claim=round(lead["value"] / math.sqrt(2), 4))
cell.volume(claim=round(lead["value"] ** 3, 3))
cell.build()

scene = bench.save("/output")
s = scene["checks"]["summary"]
print(
    "%s leads at %.4f A; checks %d passed, %d failed; candidates: %s"
    % (
        result["leader"],
        lead["value"],
        s["passed"],
        s["failed"],
        ", ".join(result["candidates"]) or "none",
    )
)
for v in result["variants"]:
    print("  %-11s %.4f A  %s" % (v["name"], v["value"], v["status"]))
