"""
An experiment on the bench: which of these seven metals packs its atoms closest together?

The spacing of each metal is measured twice, by two routes that share no instrument, no table and
no theory: one weighs a lump of the metal (its bulk density and its atomic weight give the volume
one atom occupies), the other reads the crystal itself by X-ray diffraction. Both numbers come out
of files that ship with this example, digest and all. They are then held against a third, published
table — twice the metallic radius — which is where a value of this kind is usually looked up.

    pb run examples/metals_experiment.py -o out/metals_experiment

A pair potential is run as well, for the five metals Girifalco and Weizer fitted one to in 1959,
and it is reported for what it is: those parameters were fitted to the very spacing it is being
compared against, so agreement shows the fit was reproduced, not that anything was predicted.
"""

import math

import numpy as np

from provebench import Bench
from provebench.experiment import Experiment
from provebench.molecule import Crystal
from provebench.refs import shipped
N_A = 6.02214076e23  # per mole, exact since the 2019 redefinition of the mole
FCC = math.sqrt(2)  # nearest neighbours sit a/√2 apart in a face-centred cubic metal

# alpha (1/Å), r0 (Å) and well depth (eV) of the Morse potential, Girifalco & Weizer, Phys. Rev.
# 114, 687 (1959), fitted there to the cohesive energy, lattice constant and compressibility.
MORSE = {
    "nickel": (1.4199, 2.780, 0.4205),
    "copper": (1.3588, 2.866, 0.3429),
    "aluminium": (1.1646, 3.253, 0.2703),
    "silver": (1.3690, 3.115, 0.3323),
    "lead": (1.1836, 3.733, 0.2348),
}
SYMBOL = {"nickel": "Ni", "copper": "Cu", "aluminium": "Al", "silver": "Ag", "gold": "Au",
          "palladium": "Pd", "lead": "Pb"}
SHELLS = 6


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


def energy(a: float, al: float, r0: float, dd: float) -> float:
    """The lattice sum of the Morse potential, per atom, at spacing a."""
    r = D_OVER_A * a
    return 0.5 * float(np.sum(dd * (np.exp(-2 * al * (r - r0)) - 2 * np.exp(-al * (r - r0)))))


def by_search(al: float, r0: float, dd: float, lo: float, hi: float) -> float:
    """Golden-section search for the lowest energy. It never looks at a derivative."""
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
    """The spacing at which the forces cancel: dE/da written out term by term, root by bisection."""

    def force(a: float) -> float:
        r = D_OVER_A * a
        e1 = np.exp(-al * (r - r0))
        return 0.5 * float(np.sum(dd * (-2 * al) * (e1**2 - e1) * D_OVER_A))

    if force(lo) * force(hi) > 0:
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
    "Seven face-centred cubic metals. The distance between neighbouring atoms is measured twice "
    "over, once by weighing the metal and once by X-ray diffraction, and held against the "
    "published metallic radii. Every number is read from a file that carries its own source.",
)

bulk = shipped("fcc_metals_bulk.csv")
xray = shipped("fcc_metals_xray.csv")
radii = shipped("fcc_metals_radius.csv")

exp = Experiment(
    bench,
    "spacing",
    question="Which of these seven fcc metals packs its atoms closest together?",
    hypothesis="Nickel, the lightest of the transition metals here, packs closest",
    expect="nickel",
    field="materials",
    measures="distance between neighbouring atoms",
    unit="Å",
    best="min",
    recipe="examples/metals_experiment.py",
)

bulk.note_on(bench, "bulk")
xray.note_on(bench, "xray")

by_metal = {r["variant"]: r for r in bulk.rows}
a_xray = {r["variant"]: (float(r["a_angstrom"]), float(r["err_angstrom"])) for r in xray.rows}

for name, row in by_metal.items():
    rho = float(row["density_kg_m3"])
    mass = float(row["molar_mass_g_mol"])
    # One atom of a face-centred cubic metal fills a quarter of the cube: a³ = 4M / (ρ N_A).
    a_weighed = (4.0 * (mass * 1e-3) / (rho * N_A)) ** (1 / 3) * 1e10
    a_seen, a_err = a_xray[name]
    v = exp.variant(
        name,
        {"density_kg_m3": rho, "molar_mass_g_mol": mass, "a_xray_angstrom": a_seen},
        note=f"{SYMBOL[name]}, face-centred cubic",
    )
    v.twice(
        a_weighed / FCC,
        a_seen / FCC,
        method_a="the volume one atom fills, from the bulk density and the atomic weight",
        method_b="the lattice constant read by X-ray diffraction, divided by √2",
        model_a="bulk density and atomic weight, weighed (CRC, CIAAW)",
        model_b="X-ray diffraction of the crystal (Kittel)",
        err=a_err / FCC,
        rel=3e-3,
    )

used = exp.references_from(radii, value="value", err="err")

# The pair potential, for the five metals it was fitted to — and said plainly: it was fitted to
# this very spacing, so this is the fit being reproduced, not a prediction being tested.
off = {}
for name, (al, r0, dd) in MORSE.items():
    a_seen = a_xray[name][0]
    lo, hi = 0.86 * a_seen, 1.14 * a_seen
    a_search = by_search(al, r0, dd, lo, hi)
    a_force = by_force(al, r0, dd, lo, hi)
    bench.twice(
        f"morse_{name}",
        f"The Morse potential of {name} settles at one spacing",
        a_search,
        a_force,
        method_a="a golden-section search for the lowest energy of the lattice sum",
        method_b="the spacing at which the forces of the same sum cancel, by bisection",
        unit="Å",
        rel=1e-6,
    )
    off[name] = 100 * (a_search - a_seen) / a_seen

bench.note_check(
    "morse_reproduces_fit",
    "The fitted pair potential lands back on the spacing it was fitted to",
    max(abs(x) for x in off.values()) <= 1.0,
    "the lowest-energy spacing of the Morse sum against the diffraction value, metal by metal",
    "Girifalco and Weizer fitted these parameters to this very spacing in 1959, so agreement "
    "shows the fit was reproduced and nothing was predicted: "
    + " · ".join("%s %+.2f%%" % (n, x) for n, x in off.items()),
)

result = exp.conclude()

# The closest-packed metal, drawn as the cell it fills: something to turn, not only a number.
lead = next(v for v in result["variants"] if v["name"] == result["leader"])
el = SYMBOL[result["leader"]]
a_cell = lead["value"] * FCC
cell = Crystal(
    bench,
    "cell",
    "%s, one cubic cell of the closest-packed metal" % result["leader"],
    a=a_cell,
    basis=[(el, p) for p in [(0, 0, 0), (0.5, 0.5, 0), (0.5, 0, 0.5), (0, 0.5, 0.5)]],
    formula_units=4,
    structure="face-centred cubic, Fm-3m",
    formula=el,
    repeat=(2, 2, 2),
)
cell.nearest(el, el, claim=round(lead["value"], 4))
cell.volume(claim=round(a_cell**3, 3))
cell.build()

scene = bench.save("/output")
s = scene["checks"]["summary"]
print(
    "%s leads at %.4f A; %d references read; checks %d passed, %d failed; candidates: %s"
    % (
        result["leader"],
        lead["value"],
        used,
        s["passed"],
        s["failed"],
        ", ".join(result["candidates"]) or "none",
    )
)
for v in result["variants"]:
    print("  %-11s %.4f +- %.4f A  %s" % (v["name"], v["value"], v["err"], v["status"]))
