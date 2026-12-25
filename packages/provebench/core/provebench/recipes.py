"""
Experiments a person can start from the app, without writing a line of code.

A recipe is a question with a shape: which numbers it needs for each variant, how it computes
the answer twice, and what it holds the answer against. The app renders the form from the recipe
and sends back values only — never code — and the bench runs the recipe on them:

    from provebench.recipes import SPECS, run_recipe
    scene, result = run_recipe({"recipe": "fcc_spacing", "variants": [...]}, "/output")

Every recipe obeys the same rules as a hand-written experiment: two methods that rest on two
different things, references with a year and something to look them up by, and nothing called a
discovery. A recipe that cannot hold a variant against anything says so in the verdict.
"""

from __future__ import annotations

import math
from typing import Any, Callable

from .bench import Bench
from .evidence import as_source
from .experiment import Experiment
from .refs import shipped

N_A = 6.02214076e23
FCC = math.sqrt(2)

def beam_deflection(
    length: float, width: float, height: float, force: float, stiffness: float, poisson: float
) -> tuple[float, float]:
    """The tip of a cantilever by both formulas: Euler-Bernoulli, and Timoshenko with shear.

    N, mm and MPa go together: a millimetre comes out.
    """
    euler = force * length**3 / (3 * stiffness * (width * height**3 / 12))
    shear_modulus = stiffness / (2 * (1 + poisson))
    return euler, euler + force * length / ((5 / 6) * shear_modulus * width * height)


def bar_frequency(
    length: float, width: float, height: float, stiffness: float, density: float
) -> float:
    """The lowest bending frequency of a cantilever, in Hz, by Euler-Bernoulli: mm, MPa, kg/m³."""
    thin, long = min(width, height) * 1e-3, length * 1e-3
    return (
        1.8751040687**2 / (2 * math.pi)
        * math.sqrt(stiffness * 1e6 * thin**2 / (12 * density)) / long**2
    )


def column_load(length: float, width: float, height: float, stiffness: float) -> float:
    """The load in N that buckles a column clamped at its foot and free at its top, by Euler:
    mm and MPa."""
    thin, wide = min(width, height), max(width, height)
    return math.pi**2 * stiffness * wide * thin**3 / 12 / (4 * length**2)


def hole_stress(width: float, hole: float, pull: float) -> tuple[float, float]:
    """The stress at the edge of a round hole in a pulled plate, in MPa: Roark's fit to Howland's
    solution, and Heywood's formula. The pull is the one far from the hole."""
    share = hole / width
    fit = 3 - 3.14 * share + 3.667 * share**2 - 1.527 * share**3
    return fit * pull / (1 - share), (2 + (1 - share) ** 3) * pull / (1 - share)


def fin_excess(
    length: float, width: float, height: float, conductivity: float, film: float, excess: float
) -> float:
    """How far above the air the end of a cooling fin stays: heat along it, loss all round and
    at the end. mm, W/mK, W/m²K, K."""
    long, wide, high = length * 1e-3, width * 1e-3, height * 1e-3
    m = math.sqrt(film * 2 * (wide + high) / (conductivity * wide * high))
    end = film / (m * conductivity)
    return excess / (math.cosh(m * long) + end * math.sinh(m * long))


#: Handbook values at room temperature: E in MPa, Poisson's ratio, density in kg/m³, heat
#: conductivity in W/mK. They are inputs both programs and the theory share, so an error in one
#: of them moves all sides alike and cannot make them agree.
MATERIALS: dict[str, tuple[float, float, float, float]] = {
    "steel": (210000, 0.30, 7850, 50),
    "stainless": (193000, 0.29, 8000, 16),
    "aluminium": (70000, 0.33, 2700, 200),
    "titanium": (114000, 0.34, 4430, 7),
    "copper": (120000, 0.34, 8960, 390),
    "brass": (100000, 0.35, 8500, 115),
}


def _proof(name: str, inputs: dict, expect: float, source: str) -> dict:
    """One case of an entry exam. The answer is worked out by the theory, never typed in."""
    return {
        "name": name, "input": inputs, "expect": round(expect, 6), "tolerance_pct": 2,
        "source": source,
    }


def _beam_proof(name: str, length, width, height, force, stiffness, poisson) -> dict:
    return _proof(
        name,
        {
            "length_mm": length, "width_mm": width, "height_mm": height,
            "force_N": force, "E_MPa": stiffness, "nu": poisson,
        },
        beam_deflection(length, width, height, force, stiffness, poisson)[1],
        "Timoshenko beam theory, FL³/3EI + FL/(5/6·GA)",
    )


def _bar_proof(name: str, length, width, height, material) -> dict:
    stiffness, poisson, density, _ = MATERIALS[material]
    return _proof(
        name,
        {
            "length_mm": length, "width_mm": width, "height_mm": height,
            "E_MPa": stiffness, "nu": poisson, "density_kg_m3": density,
        },
        bar_frequency(length, width, height, stiffness, density),
        "Euler-Bernoulli beam theory, (1.8751²/2πL²)·√(EI/ρA)",
    )


def _column_proof(name: str, length, width, height, material) -> dict:
    stiffness, poisson, _, _ = MATERIALS[material]
    return _proof(
        name,
        {
            "length_mm": length, "width_mm": width, "height_mm": height,
            "E_MPa": stiffness, "nu": poisson,
        },
        column_load(length, width, height, stiffness),
        "Euler's column, π²EI/4L²",
    )


def _plate_proof(name: str, length, width, thickness, hole, pull, material) -> dict:
    stiffness, poisson, _, _ = MATERIALS[material]
    return _proof(
        name,
        {
            "length_mm": length, "width_mm": width, "thickness_mm": thickness, "hole_mm": hole,
            "pull_MPa": pull, "E_MPa": stiffness, "nu": poisson,
        },
        hole_stress(width, hole, pull)[0],
        "Howland's solution for a hole in a strip, as fitted in Roark's Formulas",
    )


def _fin_proof(name: str, length, width, height, material, film, excess) -> dict:
    conductivity = MATERIALS[material][3]
    return _proof(
        name,
        {
            "length_mm": length, "width_mm": width, "height_mm": height,
            "k_W_mK": conductivity, "h_W_m2K": film, "excess_K": excess,
        },
        fin_excess(length, width, height, conductivity, film, excess),
        "the fin equation with a cooled end, 1/(cosh mL + (h/mk)·sinh mL)",
    )


#: What the app needs to draw the form, and what the bench needs to refuse a bad one.
SPECS: dict[str, dict] = {
    "fcc_spacing": {
        "id": "fcc_spacing",
        "title": "How closely do these metals pack their atoms?",
        "field": "materials",
        "about": (
            "Each metal's nearest-neighbour distance is worked out twice over: once from the bulk "
            "density and the atomic weight (a lump on a balance), once from the lattice constant "
            "read by X-ray diffraction. Both are then held against the published metallic radius. "
            "The three tables ship with the bench and carry their own sources."
        ),
        "measures": "distance between neighbouring atoms",
        "unit": "Å",
        "best": "min",
        "question": "Which of these metals packs its atoms closest together?",
        "hypothesis": "The metal with the smallest atoms packs closest",
        "variant_label": "metal",
        "from_table": "fcc_metals_bulk.csv",
        "fields": [
            {"key": "name", "label": "metal", "type": "text", "required": True},
            {"key": "density_kg_m3", "label": "density", "unit": "kg/m³", "type": "number", "min": 1},
            {"key": "molar_mass_g_mol", "label": "atomic weight", "unit": "g/mol", "type": "number", "min": 1},
            {"key": "a_angstrom", "label": "lattice constant", "unit": "Å", "type": "number", "min": 0.1},
        ],
        "note": (
            "Leave the numbers empty for a metal the bench already has a table for. A metal you "
            "type in yourself has nothing published to hold it against, and the verdict says so."
        ),
        # Filled in below from the shipped table, so the form offers what the bench actually has.
        "suggest": [],
    },
    "fcc_dft": {
        "id": "fcc_dft",
        "title": "First principles against the crystal",
        "field": "condensed matter",
        # What has to be computed before the bench can judge, by two programs if they can be had,
        # and the exam each sits first. Which programs those are is nobody's business here. The
        # bench sets the exam, not whoever brings the program: a stranger who picks his own
        # questions has passed nothing. The three metals are filled in below from the shipped
        # X-ray table. A density functional is right about a lattice constant to about two per
        # cent, so asking for more than that would turn away good programs.
        "computes": {
            "quantity": "lattice_constant_A",
            "unit": "Å",
            "asks": "the equilibrium lattice constant of a face-centred cubic metal, the edge of "
            "its cubic cell",
            "inputs": {"symbol": "the chemical symbol of the metal, e.g. Al"},
            "proofs": [],
        },
        "about": (
            "The distance between neighbouring atoms, solved from quantum mechanics and then held "
            "against the crystal. A program computes the lattice constant from the laws of the "
            "electrons, with no measured length anywhere in the "
            "calculation; the bench holds that number against the lattice constant read by X-ray "
            "diffraction and against the published metallic radius. Every metal is solved twice, "
            "on a coarse grid and a finer one, and what the two differ by becomes the error range."
        ),
        "measures": "distance between neighbouring atoms",
        "unit": "Å",
        "best": "min",
        "question": "Does quantum mechanics get the spacing of a metal right?",
        "hypothesis": "The computed spacing lands on the measured one, inside the error ranges",
        "variant_label": "metal",
        "fields": [
            {"key": "name", "label": "metal", "type": "text", "required": True},
        ],
        "note": (
            "This one really solves the physics, so it takes minutes per metal and at "
            "most four at a time. Only the metals below can be solved: the bench ships their "
            "datasets and their measured values."
        ),
        "max_variants": 4,
        "suggest": [],
    },
    "beam_fem": {
        "id": "beam_fem",
        "title": "A steel beam against the theory that built it",
        "field": "structural mechanics",
        "computes": {
            "quantity": "tip_deflection_mm",
            "unit": "mm",
            "asks": "how far the free end of a cantilever moves, clamped over one end face and "
            "loaded across its height over the other, solved as a three-dimensional "
            "linear-elastic solid",
            "inputs": {
                "length_mm": "length in mm, from the clamp to the free end",
                "width_mm": "width of the section in mm",
                "height_mm": "height of the section in mm, the direction of the load",
                "force_N": "total load on the free end face in N",
                "E_MPa": "Young's modulus in MPa",
                "nu": "Poisson's ratio",
            },
            # Three beams no form suggests, in three materials: long, deep and flat.
            "proofs": [
                _beam_proof("a long steel beam, 500×25×25 mm", 500, 25, 25, 400, 210000, 0.3),
                _beam_proof("a deep aluminium beam, 240×16×30 mm", 240, 16, 30, 900, 70000, 0.33),
                _beam_proof("a flat titanium beam, 300×40×15 mm", 300, 40, 15, 150, 114000, 0.34),
            ],
        },
        "about": (
            "How far the free end of a clamped beam bends under a load at its tip. Programs "
            "solve the beam as a three-dimensional solid, on two "
            "meshes, knowing nothing of beam theory; the bench works out the same deflection "
            "from Timoshenko's beam theory and holds the two against each other. Euler and "
            "Bernoulli's older formula, which throws shear away, comes in as a second closed "
            "form, and the coarser mesh as a third number. Nothing here was measured in a "
            "laboratory, so the run can say the solver is right about its model and must stop "
            "there."
        ),
        "measures": "deflection of the free end",
        "unit": "mm",
        "best": "min",
        "question": "Does a solid-element solver get a beam right?",
        "hypothesis": "The computed deflection lands on the one beam theory gives, inside the error ranges",
        "variant_label": "beam",
        "fields": [
            {"key": "name", "label": "beam", "type": "text", "required": True},
            {"key": "length_mm", "label": "length", "type": "number", "unit": "mm", "required": True},
            {"key": "width_mm", "label": "width", "type": "number", "unit": "mm", "required": True},
            {"key": "height_mm", "label": "height", "type": "number", "unit": "mm", "required": True},
            {"key": "force_N", "label": "load at the tip", "type": "number", "unit": "N", "required": True},
            {"key": "material", "label": "material (steel if empty)", "type": "text"},
        ],
        "note": (
            "Meshing and solving a beam twice takes a minute or two each, so at most three at a "
            "time. A short, deep beam is where the old formula starts to fail and the newer one "
            "holds: that is worth trying on purpose."
        ),
        "max_variants": 3,
        "suggest": [
            {"name": "slender 400×20×20", "length_mm": 400, "width_mm": 20, "height_mm": 20, "force_N": 500},
            {"name": "stocky 120×20×40", "length_mm": 120, "width_mm": 20, "height_mm": 40, "force_N": 500},
        ],
    },
    "bar_vibration": {
        "id": "bar_vibration",
        "title": "The tone of a clamped bar",
        "field": "vibration",
        "computes": {
            "quantity": "first_frequency_Hz",
            "unit": "Hz",
            "asks": "the lowest natural frequency of a bar clamped over one end face and free "
            "everywhere else, solved as a three-dimensional linear-elastic solid",
            "inputs": {
                "length_mm": "length in mm, from the clamp to the free end",
                "width_mm": "width of the section in mm",
                "height_mm": "height of the section in mm",
                "E_MPa": "Young's modulus in MPa",
                "nu": "Poisson's ratio",
                "density_kg_m3": "density in kg/m³",
            },
            "proofs": [
                _bar_proof("a long steel bar, 500×25×25 mm", 500, 25, 25, "steel"),
                _bar_proof("an aluminium bar, 300×18×12 mm", 300, 18, 12, "aluminium"),
                _bar_proof("a brass bar, 200×8×10 mm", 200, 8, 10, "brass"),
            ],
        },
        "about": (
            "How fast a bar swings when it is clamped at one end and struck. Programs solve it "
            "as a three-dimensional solid on two meshes; the bench works the same frequency out "
            "from beam theory, which knows nothing of meshes. Nothing was measured, so the run "
            "can say the programs are right about the model and must stop there."
        ),
        "measures": "lowest natural frequency",
        "unit": "Hz",
        "best": "max",
        "question": "Which bar rings highest?",
        "hypothesis": "The shorter bar rings higher, and the computed tone lands on beam theory",
        "variant_label": "bar",
        "fields": [
            {"key": "name", "label": "bar", "type": "text", "required": True},
            {"key": "length_mm", "label": "length", "type": "number", "unit": "mm", "required": True},
            {"key": "width_mm", "label": "width", "type": "number", "unit": "mm", "required": True},
            {"key": "height_mm", "label": "height", "type": "number", "unit": "mm", "required": True},
            {"key": "material", "label": "material (steel if empty)", "type": "text"},
        ],
        "note": f"Materials: {', '.join(MATERIALS)}. At most three bars at a time.",
        "max_variants": 3,
        "suggest": [
            {"name": "steel 400×20×20", "length_mm": 400, "width_mm": 20, "height_mm": 20, "material": "steel"},
            {"name": "aluminium 400×20×20", "length_mm": 400, "width_mm": 20, "height_mm": 20, "material": "aluminium"},
            {"name": "steel 250×20×10", "length_mm": 250, "width_mm": 20, "height_mm": 10, "material": "steel"},
        ],
    },
    "cooling_fin": {
        "id": "cooling_fin",
        "title": "How well a cooling fin sheds heat",
        "field": "heat transfer",
        "computes": {
            "quantity": "fin_end_excess_K",
            "unit": "K",
            "asks": "the mean temperature of the end face of a fin above the air around it, with "
            "the other end face held at a fixed temperature above the air and heat lost by "
            "convection from the four sides and the end face, steady state, in three dimensions",
            "inputs": {
                "length_mm": "length in mm, from the hot face to the end",
                "width_mm": "width of the section in mm",
                "height_mm": "thickness of the section in mm",
                "k_W_mK": "heat conductivity in W/mK",
                "h_W_m2K": "heat transfer coefficient in W/m²K",
                "excess_K": "temperature of the hot face above the air in K",
            },
            "proofs": [
                _fin_proof("an aluminium fin, 50×20×4 mm", 50, 20, 4, "aluminium", 60, 70),
                _fin_proof("a steel pin, 60×8×8 mm", 60, 8, 8, "steel", 30, 90),
                _fin_proof("a stainless bar, 70×12×10 mm", 70, 12, 10, "stainless", 20, 50),
            ],
        },
        "about": (
            "How hot the far end of a cooling fin stays. One end sits on something hot, air takes "
            "heat away all round. Programs solve the heat flow in three dimensions on two meshes; "
            "the bench works the same temperature out from the fin equation, which only looks "
            "along the length. A cool end means the fin conducts badly and its tip is wasted "
            "metal. Nothing was measured, so the run stops at being right about the model."
        ),
        "measures": "end of the fin above the air",
        "unit": "K",
        "best": "max",
        "question": "Which material keeps a cooling fin warm to its end?",
        "hypothesis": "The better conductor stays warmer at the end",
        "variant_label": "fin",
        "fields": [
            {"key": "name", "label": "fin", "type": "text", "required": True},
            {"key": "length_mm", "label": "length", "type": "number", "unit": "mm", "required": True},
            {"key": "width_mm", "label": "width", "type": "number", "unit": "mm", "required": True},
            {"key": "height_mm", "label": "thickness", "type": "number", "unit": "mm", "required": True},
            {"key": "h_W_m2K", "label": "cooling by the air", "type": "number", "unit": "W/m²K", "required": True},
            {"key": "excess_K", "label": "hot end above the air", "type": "number", "unit": "K", "required": True},
            {"key": "material", "label": "material (aluminium if empty)", "type": "text"},
        ],
        "note": (
            f"Materials: {', '.join(MATERIALS)}. Still air takes 5 to 25 W/m²K, a fan 25 to 250. "
            "At most three fins at a time."
        ),
        "max_variants": 3,
        "suggest": [
            {"name": m, "length_mm": 60, "width_mm": 20, "height_mm": 5, "h_W_m2K": 50, "excess_K": 60, "material": m}
            for m in ("copper", "aluminium", "stainless")
        ],
    },
    "column_buckling": {
        "id": "column_buckling",
        "title": "When a column buckles",
        "field": "stability",
        "computes": {
            "quantity": "critical_load_N",
            "unit": "N",
            "asks": "the lowest load, pressing lengthways and spread evenly over the free end "
            "face, at which a bar clamped over its other end face buckles, solved as a linear "
            "stability problem of a three-dimensional elastic solid",
            "inputs": {
                "length_mm": "length in mm, from the clamp to the free end",
                "width_mm": "width of the section in mm",
                "height_mm": "height of the section in mm",
                "E_MPa": "Young's modulus in MPa",
                "nu": "Poisson's ratio",
            },
            "proofs": [
                _column_proof("a long steel column, 500×25×25 mm", 500, 25, 25, "steel"),
                _column_proof("an aluminium strut, 300×18×12 mm", 300, 18, 12, "aluminium"),
                _column_proof("a brass rod, 200×8×10 mm", 200, 8, 10, "brass"),
            ],
        },
        "about": (
            "How much a slender column carries before it suddenly bows out sideways. Programs "
            "solve it as a three-dimensional solid on two meshes; the bench works the same load "
            "out from Euler's formula. Both know a perfectly straight column of a material that "
            "never yields, so a real one gives way earlier: this is an upper limit, not a "
            "permission."
        ),
        "measures": "buckling load",
        "unit": "N",
        "best": "max",
        "question": "Which column carries the most before it buckles?",
        "hypothesis": "Half the length carries four times as much, as Euler says",
        "variant_label": "column",
        "fields": [
            {"key": "name", "label": "column", "type": "text", "required": True},
            {"key": "length_mm", "label": "length", "type": "number", "unit": "mm", "required": True},
            {"key": "width_mm", "label": "width", "type": "number", "unit": "mm", "required": True},
            {"key": "height_mm", "label": "height", "type": "number", "unit": "mm", "required": True},
            {"key": "material", "label": "material (steel if empty)", "type": "text"},
        ],
        "note": f"Materials: {', '.join(MATERIALS)}. At least ten times as long as wide, at most three at a time.",
        "max_variants": 3,
        "suggest": [
            {"name": "steel 400×20×20", "length_mm": 400, "width_mm": 20, "height_mm": 20, "material": "steel"},
            {"name": "steel 200×20×20", "length_mm": 200, "width_mm": 20, "height_mm": 20, "material": "steel"},
            {"name": "aluminium 200×20×20", "length_mm": 200, "width_mm": 20, "height_mm": 20, "material": "aluminium"},
        ],
    },
    "holed_plate": {
        "id": "holed_plate",
        "title": "How much a hole weakens a plate",
        "field": "strength of materials",
        "computes": {
            "quantity": "hole_edge_stress_MPa",
            "unit": "MPa",
            "asks": "the stress along the pull at the edge of a round hole in the middle of a flat "
            "plate, at the point of the edge farthest to the side, as the mean over the thickness, "
            "with the plate pulled evenly at both ends, linear-elastic, in three dimensions",
            "inputs": {
                "length_mm": "length of the plate along the pull in mm",
                "width_mm": "width of the plate in mm",
                "thickness_mm": "thickness of the plate in mm",
                "hole_mm": "diameter of the hole in mm",
                "pull_MPa": "stress in the plate far from the hole in MPa",
                "E_MPa": "Young's modulus in MPa",
                "nu": "Poisson's ratio",
            },
            "proofs": [
                _plate_proof("a steel plate, 180×60×4 mm with a 9 mm hole", 180, 60, 4, 9, 80, "steel"),
                _plate_proof("an aluminium strip, 150×40×3 mm with a 12 mm hole", 150, 40, 3, 12, 40, "aluminium"),
                _plate_proof("a titanium strip, 120×30×2 mm with a 12 mm hole", 120, 30, 2, 12, 200, "titanium"),
            ],
        },
        "about": (
            "Why things crack at holes. Programs solve a pulled plate with a round hole in three "
            "dimensions on two meshes; the bench works the stress at the edge of the hole out "
            "from the published solution for a flat strip. Even a small hole triples the stress "
            "beside it. Nothing was measured, so the run stops at being right about the model."
        ),
        "measures": "stress at the edge of the hole",
        "unit": "MPa",
        "best": "min",
        "question": "How much does a hole weaken a plate?",
        "hypothesis": "Even a small hole about triples the stress beside it",
        "variant_label": "plate",
        "fields": [
            {"key": "name", "label": "plate", "type": "text", "required": True},
            {"key": "length_mm", "label": "length", "type": "number", "unit": "mm", "required": True},
            {"key": "width_mm", "label": "width", "type": "number", "unit": "mm", "required": True},
            {"key": "thickness_mm", "label": "thickness", "type": "number", "unit": "mm", "required": True},
            {"key": "hole_mm", "label": "hole across", "type": "number", "unit": "mm", "required": True},
            {"key": "pull_MPa", "label": "pull in the plate", "type": "number", "unit": "MPa", "required": True},
            {"key": "material", "label": "material (steel if empty)", "type": "text"},
        ],
        "note": f"Materials: {', '.join(MATERIALS)}. At most four plates at a time.",
        "max_variants": 4,
        "suggest": [
            {"name": f"{d} mm hole", "length_mm": 200, "width_mm": 50, "thickness_mm": 5, "hole_mm": d, "pull_MPa": 100, "material": "steel"}
            for d in (5, 10, 20)
        ],
    },
    "table": {
        "id": "table",
        "title": "Numbers you already have, judged the same way",
        "field": "",
        "about": (
            "Your own numbers, from any field. Each variant brings the same quantity worked out "
            "two ways, and what each way rests on. Two searches of one model count as one method "
            "and the bench says so. A published value needs its year and something to look it up "
            "by, or it is refused."
        ),
        "measures": "value",
        "unit": "",
        "best": "max",
        "question": "",
        "hypothesis": "",
        "variant_label": "variant",
        "fields": [
            {"key": "name", "label": "name", "type": "text", "required": True},
            {"key": "a", "label": "first value", "type": "number", "required": True},
            {"key": "b", "label": "second value", "type": "number", "required": True},
            {"key": "method_a", "label": "how the first was found", "type": "text", "required": True},
            {"key": "method_b", "label": "how the second was found", "type": "text", "required": True},
            {"key": "model_a", "label": "what the first rests on", "type": "text", "required": True},
            {"key": "model_b", "label": "what the second rests on", "type": "text", "required": True},
            {"key": "err", "label": "error you can account for", "type": "number", "min": 0},
            {"key": "ref_value", "label": "published value", "type": "number"},
            {"key": "ref_err", "label": "its error", "type": "number", "min": 0},
            {"key": "ref_source", "label": "where it is published", "type": "text"},
            {"key": "ref_year", "label": "year", "type": "number", "min": 1500, "max": 2200},
            {"key": "ref_locator", "label": "doi, isbn, url, page or table", "type": "text"},
        ],
    },
}


#: How far a shape may be from a cube of its own thickness before meshing it takes for ever.
MOST_CELLS = 40000


def _shape(row: dict, slender: float) -> dict:
    """The block a variant describes, refused here rather than after minutes of solving."""
    name = str(row.get("name", "")).strip()
    if not name:
        raise ValueError("Every variant needs a name.")
    size = {}
    for key in ("length_mm", "width_mm", "height_mm"):
        size[key] = _positive(row, key, name)
    length, across = size["length_mm"], max(size["width_mm"], size["height_mm"])
    if length < slender * across:
        raise ValueError(
            f"{name} is {length:g} mm long and {across:g} mm across, which is a block, not a "
            "bar. The theory has nothing to say about it, so there would be nothing to hold "
            "the programs against."
        )
    thin = min(size["width_mm"], size["height_mm"]) / 4
    if length * size["width_mm"] * size["height_mm"] / thin**3 > MOST_CELLS:
        raise ValueError(f"{name} is too long and thin to mesh here: make it shorter or thicker.")
    return size


def _positive(row: dict, key: str, name: str) -> float:
    got = _num(row, key)
    if got is None or not math.isfinite(got) or got <= 0:
        words = key.rsplit("_", 1)[0].replace("_", " ") if key != "h_W_m2K" else "cooling"
        raise ValueError(f"{name} needs a {words} greater than zero.")
    return got


def _material(row: dict, usual: str) -> tuple[float, float, float, float]:
    asked = str(row.get("material") or usual).strip().lower()
    if asked not in MATERIALS:
        raise ValueError(f'There is no material "{asked}" here. There is: {", ".join(MATERIALS)}.')
    return MATERIALS[asked]


def _beam_item(row: dict) -> dict:
    # Twice as long as deep, or theory has nothing to say; how much it is worth is judged later.
    size = _shape(row, 2)
    stiffness, poisson, _, _ = _material(row, "steel")
    force = _positive(row, "force_N", str(row["name"]))
    return {**size, "force_N": force, "E_MPa": stiffness, "nu": poisson}


def _bar_item(row: dict) -> dict:
    size = _shape(row, 5)
    stiffness, poisson, density, _ = _material(row, "steel")
    return {**size, "E_MPa": stiffness, "nu": poisson, "density_kg_m3": density}


def _column_item(row: dict) -> dict:
    size = _shape(row, 10)
    stiffness, poisson, _, _ = _material(row, "steel")
    return {**size, "E_MPa": stiffness, "nu": poisson}


def _plate_item(row: dict) -> dict:
    name = str(row.get("name", "")).strip()
    if not name:
        raise ValueError("Every variant needs a name.")
    keys = ("length_mm", "width_mm", "thickness_mm", "hole_mm", "pull_MPa")
    size = {k: _positive(row, k, name) for k in keys}
    if not 0.05 <= size["hole_mm"] / size["width_mm"] <= 0.5:
        raise ValueError(f"{name}: the hole has to be between a twentieth and half of the width.")
    if size["length_mm"] < 2 * size["width_mm"]:
        raise ValueError(f"{name} has to be at least twice as long as wide, or its ends disturb the hole.")
    if not 0.1 <= size["thickness_mm"] / size["hole_mm"] <= 1:
        raise ValueError(
            f"{name}: the thickness has to be between a tenth of the hole and the hole itself. "
            "The published solution is one for thin plates."
        )
    stiffness, poisson, _, _ = _material(row, "steel")
    return {**size, "E_MPa": stiffness, "nu": poisson}


def _fin_item(row: dict) -> dict:
    size = _shape(row, 2)
    name = str(row["name"])
    return {
        **size,
        "k_W_mK": _material(row, "aluminium")[3],
        "h_W_m2K": _positive(row, "h_W_m2K", name),
        "excess_K": _positive(row, "excess_K", name),
    }


#: Face-centred cubic metals with something measured to hold a computation against.
SYMBOLS = {
    "aluminium": "Al", "aluminum": "Al", "nickel": "Ni", "copper": "Cu", "palladium": "Pd",
    "silver": "Ag", "gold": "Au", "lead": "Pb",
}


def _crystal_item(row: dict) -> dict:
    name = str(row.get("name", "")).strip()
    if name.lower() not in SYMBOLS:
        raise ValueError(
            f'There is nothing measured here for "{name}". There is: '
            f"{', '.join(k for k in SYMBOLS if k != 'aluminum')}."
        )
    return {"symbol": SYMBOLS[name.lower()]}


def _answer(row: dict, name: str) -> tuple[dict, float, float | None, float]:
    """
    What the first program said: its value, the same on a coarser grid, and what it is worth.

    The programs arrive in one shape, already examined, the one that answers first at the head.
    """
    voices = row.get("voices") or []
    value = _num(voices[0], "value") if voices else None
    if value is None:
        raise ValueError(
            f"{name} has no computed value. This recipe is answered by programs first and by the "
            "bench second; it cannot be run on typed-in numbers."
        )
    coarse, own = _num(voices[0], "coarse"), _num(voices[0], "err")
    if coarse is None and own is None:
        raise ValueError(
            f"{name}: the program gave neither a coarser grid nor an error range, so nobody can "
            "say what its number is worth."
        )
    moved = 0.0 if coarse is None else abs(value - coarse)
    # Two grids that disagree by a large part of the answer have not converged on anything, and
    # the gap between them is what the bench uses as the error range: the worse the run, the
    # wider the bars, and the more readily everything "agrees". Such a number is sent back.
    if value and moved / abs(value) > 0.05:
        raise ValueError(
            f"{name}: the two meshes are {moved / abs(value) * 100:.0f}% apart "
            f"({coarse:.4g} and {value:.4g}), so the solve has not converged. A number whose "
            "error range is as wide as itself agrees with everything and says nothing."
        )
    return voices[0], value, coarse, max(moved, own or 0.0)


def _others(v, row: dict, scale: float, err: float) -> None:
    """
    The first program once more on its coarser grid, and every other program that spoke.

    The first says the arithmetic has settled, no more. A program that was fitted says so in its
    source, and the bench counts its agreement for nothing. None is known here by name.
    """
    first, *rest = row["voices"]
    coarse = _num(first, "coarse")
    if coarse is not None:
        v.computed_elsewhere(
            coarse * scale,
            err=err * scale,
            source={
                "cite": "the same solver on a coarser grid",
                "kind": "computation",
                "program": str(first.get("program") or "a solver"),
                "version": str(first.get("version") or "unstated"),
                "settings": str(first.get("settings_coarse") or "unstated"),
            },
        )
    for got in rest:
        value = _num(got, "value")
        if value is None:
            continue
        program = str(got.get("program") or "a second program")
        source = {
            "cite": str(got.get("cite") or program),
            "kind": "computation",
            "program": program,
            "version": str(got.get("version") or "unstated"),
            "settings": str(got.get("settings") or "unstated"),
        }
        if str(got.get("fitted_to") or "").strip():
            source["fitted_to"] = str(got["fitted_to"]).strip()
        ranges = [_num(got, "err"), None]
        if _num(got, "coarse") is not None:
            ranges[1] = abs(value - _num(got, "coarse"))
        known = [r for r in ranges if r is not None]
        v.computed_elsewhere(
            value * scale, err=(max(known) if known else err) * scale, source=source
        )


def _num(row: dict, key: str, default=None):
    v = row.get(key, "")
    if v is None or str(v).strip() == "":
        return default
    return float(v)


def _fcc_spacing(payload: dict, bench: Bench, exp: Experiment) -> None:
    bulk = shipped("fcc_metals_bulk.csv")
    xray = shipped("fcc_metals_xray.csv")
    radii = shipped("fcc_metals_radius.csv")
    bulk.note_on(bench, "bulk")
    xray.note_on(bench, "xray")
    known_bulk = {r["variant"].lower(): r for r in bulk.rows}
    known_xray = {r["variant"].lower(): r for r in xray.rows}
    for row in payload["variants"]:
        name = str(row.get("name", "")).strip()
        if not name:
            raise ValueError("Every variant needs a name.")
        have_b, have_x = known_bulk.get(name.lower()), known_xray.get(name.lower())
        rho = _num(row, "density_kg_m3", _num(have_b or {}, "density_kg_m3"))
        mass = _num(row, "molar_mass_g_mol", _num(have_b or {}, "molar_mass_g_mol"))
        a_seen = _num(row, "a_angstrom", _num(have_x or {}, "a_angstrom"))
        err = _num(have_x or {}, "err_angstrom", 0.002) if a_seen is not None else 0.0
        if rho is None or mass is None or a_seen is None:
            raise ValueError(
                f"{name} is not one of the metals the bench has a table for "
                f"({', '.join(sorted(known_bulk))}), so it needs its density, its atomic weight "
                "and its lattice constant typed in."
            )
        a_weighed = (4.0 * (mass * 1e-3) / (rho * N_A)) ** (1 / 3) * 1e10
        v = exp.variant(
            name,
            {"density_kg_m3": rho, "molar_mass_g_mol": mass, "a_xray_angstrom": a_seen},
            note="" if have_b else "typed in by hand, not from a table the bench ships",
        )
        v.twice(
            a_weighed / FCC,
            a_seen / FCC,
            method_a="the volume one atom fills, from the bulk density and the atomic weight",
            method_b="the lattice constant read by X-ray diffraction, divided by √2",
            model_a="bulk density and atomic weight, weighed (CRC, CIAAW)",
            model_b="X-ray diffraction of the crystal (Kittel)",
            err=err / FCC,
            rel=3e-3,
        )
    exp.references_from(radii, value="value", err="err")


def _fcc_dft(payload: dict, bench: Bench, exp: Experiment) -> None:
    """Values from the solver, held against the crystal. The solver runs before the bench does."""
    xray = shipped("fcc_metals_xray.csv")
    bulk = shipped("fcc_metals_bulk.csv")
    radii = shipped("fcc_metals_radius.csv")
    xray.note_on(bench, "xray")
    bulk.note_on(bench, "bulk")
    known_xray = {r["variant"].lower(): r for r in xray.rows}
    known_bulk = {r["variant"].lower(): r for r in bulk.rows}
    for row in payload["variants"]:
        name = str(row.get("name", "")).strip()
        if not name:
            raise ValueError("Every variant needs a name.")
        first, a_fine, a_coarse, grid = _answer(row, name)
        seen = known_xray.get(name.lower())
        if seen is None:
            raise ValueError(
                f"{name} has nothing measured to hold the computation against "
                f"({', '.join(sorted(known_xray))})."
            )
        a_seen = _num(seen, "a_angstrom")
        seen_err = _num(seen, "err_angstrom", 0.002) or 0.002
        v = exp.variant(
            name,
            {
                "a_computed_angstrom": a_fine,
                **({} if a_coarse is None else {"a_coarse_angstrom": a_coarse}),
                "a_xray_angstrom": a_seen,
            },
            note=str(first.get("settings") or ""),
        )
        v.twice(
            a_fine / FCC,
            a_seen / FCC,
            method_a="the edge of the cubic cell as a program computed it, divided by √2",
            method_b="the lattice constant read by X-ray diffraction, divided by √2",
            model_a=str(first.get("program") or "a program"),
            model_b="X-ray diffraction of the crystal (Kittel)",
            err=math.sqrt(grid**2 + seen_err**2) / FCC,
            rel=3e-3,
        )
        _others(v, row, 1 / FCC, grid)

        # What the metal weighs, from tables that were measured rather than computed.
        have = known_bulk.get(name.lower())
        if have:
            rho, mass = _num(have, "density_kg_m3"), _num(have, "molar_mass_g_mol")
            if rho and mass:
                a_weighed = (4.0 * (mass * 1e-3) / (rho * N_A)) ** (1 / 3) * 1e10
                v.literature(
                    a_weighed / FCC,
                    err=0.004,
                    source=as_source(
                        {
                            "cite": "CRC Handbook of Chemistry and Physics, 97th ed., densities of "
                            "the elements; IUPAC/CIAAW standard atomic weights",
                            "year": 2016,
                            "page": "properties of the elements",
                            "url": "https://ciaaw.org/atomic-weights.htm",
                        }
                    ),
                )
    exp.references_from(radii, value="value", err="err")


def _table(payload: dict, bench: Bench, exp: Experiment) -> None:
    for row in payload["variants"]:
        name = str(row.get("name", "")).strip()
        if not name:
            raise ValueError("Every variant needs a name.")
        a, b = _num(row, "a"), _num(row, "b")
        if a is None or b is None:
            raise ValueError(f"{name} needs both of its numbers.")
        v = exp.variant(name, {k: row[k] for k in row if k != "name"})
        v.twice(
            a,
            b,
            method_a=str(row.get("method_a") or "the first way").strip(),
            method_b=str(row.get("method_b") or "the second way").strip(),
            model_a=str(row.get("model_a") or "").strip(),
            model_b=str(row.get("model_b") or "").strip(),
            err=_num(row, "err", 0.0),
        )
        ref = _num(row, "ref_value")
        if ref is not None:
            cite = {"cite": str(row.get("ref_source") or "").strip(), "year": row.get("ref_year")}
            loc = str(row.get("ref_locator") or "").strip()
            if loc:
                cite["doi" if loc.lower().startswith("10.") else "url" if "://" in loc else "page"] = loc
            v.literature(ref, err=_num(row, "ref_err", 0.0) or 0.0, source=as_source(cite))


def _against_theory(
    exp: Experiment, row: dict, item: dict, theory: float, worth: float, model: str, how: str
):
    """
    One solid, computed by a program and worked out by theory, held against each other.

    The bench works the theory out itself rather than taking a program's word for it: a
    comparison is only worth something when the two sides were arrived at apart. `worth` is what
    the theory's own assumptions cost, as a share of the value.
    """
    name = str(row.get("name", "")).strip()
    first, value, _, err = _answer(row, name)
    v = exp.variant(name, dict(item), note=str(first.get("settings") or ""))
    v.twice(
        value,
        theory,
        method_a="a three-dimensional solid, solved on a mesh",
        method_b=how,
        model_a=str(first.get("program") or "a program"),
        model_b=model,
        err=math.sqrt(err**2 + (theory * worth) ** 2),
        rel=5e-3,
    )
    return v, err


def _beam_fem(payload: dict, bench: Bench, exp: Experiment) -> None:
    for row in payload["variants"]:
        item = _beam_item(row)
        euler, timoshenko = beam_deflection(
            item["length_mm"], item["width_mm"], item["height_mm"],
            item["force_N"], item["E_MPa"], item["nu"],
        )
        # The order of the terms beam theory drops: the square of how stubby the beam is.
        stubby = (item["height_mm"] / item["length_mm"]) ** 2
        v, err = _against_theory(
            exp, row, item, timoshenko, stubby, "Timoshenko beam theory",
            "beam theory with shear, worked out from the section and the load",
        )
        v.from_theory(
            euler,
            err=euler * stubby,
            source={
                "cite": "Euler-Bernoulli beam theory, tip deflection of a cantilever, FL³/3EI",
                "kind": "analytic",
                "theory": "Euler-Bernoulli beam theory",
                "assumptions": "a slender beam, plane sections staying plane and normal, no "
                "shear deformation, small deflections, linear-elastic material",
            },
        )
        _others(v, row, 1.0, err)


def _bar_vibration(payload: dict, bench: Bench, exp: Experiment) -> None:
    for row in payload["variants"]:
        item = _bar_item(row)
        length, across = item["length_mm"], max(item["width_mm"], item["height_mm"])
        thin = min(item["width_mm"], item["height_mm"])
        theory = bar_frequency(
            length, item["width_mm"], item["height_mm"], item["E_MPa"], item["density_kg_m3"]
        )
        # Shear and the turning of the sections, which this theory leaves out, and the clamp,
        # which keeps the bar from narrowing over about one width.
        worth = 2 * (thin / length) ** 2 + item["nu"] ** 2 * across / length
        v, err = _against_theory(
            exp, row, item, theory, worth, "Euler-Bernoulli beam theory",
            "the frequency equation of a clamped bar, worked out from section and material",
        )
        # Rayleigh's way to the same tone: a spring with 33/140 of the bar's mass on its end. An
        # energy estimate, about one and a half per cent high whatever the bar.
        inertia = item["width_mm"] * item["height_mm"] * thin**2 / 12 * 1e-12
        spring = 3 * item["E_MPa"] * 1e6 * inertia / (length * 1e-3) ** 3
        mass = item["density_kg_m3"] * length * item["width_mm"] * item["height_mm"] * 1e-9
        rayleigh = math.sqrt(spring / (33 / 140 * mass)) / (2 * math.pi)
        v.from_theory(
            rayleigh,
            err=rayleigh * (0.015 + worth),
            source={
                "cite": "Rayleigh's method: a bent bar as a spring carrying 33/140 of its mass",
                "kind": "analytic",
                "theory": "Rayleigh's energy method",
                "assumptions": "the bar swings in the shape it bends into under a load at its "
                "tip, which is nearly but not quite so and puts the tone about 1.5 per cent high",
            },
        )
        _others(v, row, 1.0, err)


def _column_buckling(payload: dict, bench: Bench, exp: Experiment) -> None:
    for row in payload["variants"]:
        item = _column_item(row)
        length, width, height = item["length_mm"], item["width_mm"], item["height_mm"]
        theory = column_load(length, width, height, item["E_MPa"])
        # Shear, which Euler leaves out, and the clamp, which holds the foot from spreading.
        shear = item["E_MPa"] / (2 * (1 + item["nu"])) * width * height * 5 / 6
        worth = theory / shear + item["nu"] ** 2 * max(width, height) / length
        v, err = _against_theory(
            exp, row, item, theory, worth, "Euler's theory of columns",
            "Euler's formula, worked out from section, length and stiffness",
        )
        # The energy of a column bent into a parabola: 2.5·EI/L² where Euler has π²/4.
        energy = theory * 2.5 / (math.pi**2 / 4)
        v.from_theory(
            energy,
            err=energy * (0.0135 + worth),
            source={
                "cite": "Timoshenko's energy method with a parabola for the bent shape, 2.5·EI/L²",
                "kind": "analytic",
                "theory": "Timoshenko's energy method",
                "assumptions": "the column bows out as a parabola, which is nearly but not quite "
                "so and puts the load about 1.3 per cent high; perfectly straight, never yielding",
            },
        )
        _others(v, row, 1.0, err)


def _holed_plate(payload: dict, bench: Bench, exp: Experiment) -> None:
    for row in payload["variants"]:
        item = _plate_item(row)
        howland, heywood = hole_stress(item["width_mm"], item["hole_mm"], item["pull_MPa"])
        # A fit through a flat solution, good to a per cent; the thickness costs about another.
        worth = 0.02
        v, err = _against_theory(
            exp, row, item, howland, worth, "Howland's solution for a strip with a hole",
            "the published stress concentration, from the hole's share of the width",
        )
        v.from_theory(
            heywood,
            err=heywood * worth,
            source={
                "cite": "Heywood's formula, 2 + (1 − d/W)³ on the stress beside the hole",
                "kind": "analytic",
                "theory": "Heywood's formula",
                "assumptions": "a thin plate much longer than wide, one round hole in its middle, "
                "linear-elastic material",
            },
        )
        _others(v, row, 1.0, err)


def _cooling_fin(payload: dict, bench: Bench, exp: Experiment) -> None:
    for row in payload["variants"]:
        item = _fin_item(row)
        theory = fin_excess(
            item["length_mm"], item["width_mm"], item["height_mm"],
            item["k_W_mK"], item["h_W_m2K"], item["excess_K"],
        )
        # The fin equation takes every section to be one temperature. What that costs is the
        # Biot number: how hard heat is to move across the fin against how hard it is to shed.
        half = max(item["width_mm"], item["height_mm"]) / 2000
        worth = item["h_W_m2K"] * half / item["k_W_mK"]
        v, err = _against_theory(
            exp, row, item, theory, worth, "the fin equation",
            "heat along the length only, lost to the air all round, worked out in closed form",
        )
        # Harper and Brown's way: a fin whose end sheds nothing, made longer by the area of that
        # end spread over its rim.
        area = item["width_mm"] * item["height_mm"] * 1e-6
        rim = 2 * (item["width_mm"] + item["height_mm"]) * 1e-3
        m = math.sqrt(item["h_W_m2K"] * rim / (item["k_W_mK"] * area))
        longer = item["excess_K"] / math.cosh(m * (item["length_mm"] * 1e-3 + area / rim))
        # Two sizes it neglects: the drop across the fin, and what is left of the end's own loss.
        v.from_theory(
            longer,
            err=max(longer * worth, abs(longer * (1 - math.cosh(m * area / rim)))),
            source={
                "cite": "Harper and Brown's corrected fin length, L + A/P with an insulated end",
                "kind": "analytic",
                "theory": "Harper and Brown's corrected length",
                "assumptions": "one temperature in every section, the end's loss moved to the "
                "sides, steady heat, a conductivity that does not change with temperature",
            },
        )
        _others(v, row, 1.0, err)


def _fill_suggestions() -> None:
    """What the form can offer: the metals the shipped table already holds."""
    try:
        have = sorted(r["variant"] for r in shipped("fcc_metals_bulk.csv").rows)
        SPECS["fcc_spacing"]["suggest"] = have
        SPECS["fcc_dft"]["suggest"] = have
    except Exception:  # a bench without its tables still answers the other recipes
        SPECS["fcc_spacing"]["suggest"] = []
        SPECS["fcc_dft"]["suggest"] = []


def _fill_proofs() -> None:
    """The crystal's entry exam: three metals the X-ray table holds, of three different sizes."""
    metals = ("aluminium", "nickel", "silver")
    try:
        rows = {r["variant"].lower(): r for r in shipped("fcc_metals_xray.csv").rows}
        SPECS["fcc_dft"]["computes"]["proofs"] = [
            {
                "name": f"the lattice constant of {metal}",
                "input": {"symbol": SYMBOLS[metal]},
                "expect": float(rows[metal]["a_angstrom"]),
                "tolerance_pct": 2.5,
                "source": "X-ray diffraction, Kittel, Introduction to Solid State Physics, 8th ed.",
            }
            for metal in metals
        ]
    except Exception:  # no table, no exam; and nobody is admitted without one
        SPECS["fcc_dft"]["computes"]["proofs"] = []


_fill_suggestions()
_fill_proofs()

def _free(payload: dict, bench: Bench, exp: Experiment) -> None:
    """
    A question no recipe foresaw. The bench knows nothing about it, so it can only say what the
    programs said, how they did on the cases where the answer is known, and whether they agree.

    How far a program was off on those cases joins its error range: where nothing is known, that
    is the only measure there is of what its word is worth.
    """
    asked = payload["asked"]
    for n, exam in enumerate(asked.get("exams") or []):
        for m, case in enumerate(exam.get("cases") or []):
            if case.get("got") is None:
                continue
            bench.note_check(
                f"known_{n}_{m}",
                f"{exam['name']} on a known case: {case['name']}",
                bool(case["ok"]),
                "a case whose answer is known, computed before the question was asked",
                f"{case['got']:.6g} against {case['expected']:.6g} {exp.unit}, "
                f"{case['off_pct']:.2f}% off, {case['tolerance_pct']:g}% allowed · "
                f"source: {case['source']}",
            )
    theory = asked.get("theory")
    for row in payload["variants"]:
        name = str(row["name"])
        first, value, coarse, err = _answer(row, name)
        err = math.hypot(err, abs(value) * _num(first, "exam_off_pct", 0.0) / 100)
        v = exp.variant(name, dict(row["params"]), note=str(first.get("settings") or ""))
        said = str(first.get("program") or "a program")
        known = _num(row, "theory") if theory else None
        # A program tuned on the answer is heard, and is never the second of two.
        second = next(
            (g for g in row["voices"][1:]
             if _num(g, "value") is not None and not str(g.get("fitted_to") or "").strip()),
            None,
        )
        if second is not None:
            b = _num(second, "value")
            theirs = abs(b) * _num(second, "exam_off_pct", 0.0) / 100
            other = str(second.get("program") or "a second program")
            v.twice(
                value, b, method_a=f"computed by {said}", method_b=f"computed by {other}",
                model_a=said, model_b=other, err=math.hypot(err, theirs), rel=5e-3,
            )
        elif known is not None:
            v.twice(
                value, known, method_a=f"computed by {said}",
                method_b="worked out from the closed form", model_a=said,
                model_b=str(theory["source"]),
                err=math.hypot(err, abs(known) * float(theory["off_pct"]) / 100), rel=5e-3,
            )
        else:
            # One program and nothing to hold it against: twice over, and one method all the same.
            v.twice(
                value, value if coarse is None else coarse, method_a=f"computed by {said}",
                method_b="the same program on a coarser grid", model_a=said, model_b=said,
                err=err, rel=5e-3,
            )
        if known is not None:
            v.from_theory(
                known,
                err=abs(known) * float(theory["off_pct"]) / 100,
                source={
                    "cite": str(theory["source"]), "kind": "analytic",
                    "theory": str(theory["source"]), "assumptions": str(theory["assumptions"]),
                },
            )
        _others(v, row, 1.0, err)


RECIPES: dict[str, Callable[[dict, Bench, Experiment], None]] = {
    "fcc_spacing": _fcc_spacing,
    "fcc_dft": _fcc_dft,
    "beam_fem": _beam_fem,
    "bar_vibration": _bar_vibration,
    "cooling_fin": _cooling_fin,
    "column_buckling": _column_buckling,
    "holed_plate": _holed_plate,
    "asked": _free,
    "table": _table,
}

#: What each variant is in numbers, for the programs that compute it.
ITEMS: dict[str, Callable[[dict], dict]] = {
    "fcc_dft": _crystal_item,
    "beam_fem": _beam_item,
    "bar_vibration": _bar_item,
    "cooling_fin": _fin_item,
    "column_buckling": _column_item,
    "holed_plate": _plate_item,
}

MAX_VARIANTS = 24


def items_of(payload: dict) -> list[dict]:
    """What the programs are asked, or a refusal in plain words, before any of them starts."""
    spec, variants = _asked(payload)
    names = [str(v.get("name", "")).strip() for v in variants]
    if len(set(names)) < len(names):
        raise ValueError("Every variant needs a name of its own.")
    return [ITEMS[spec["id"]](v) for v in variants]


def _asked(payload: dict) -> tuple[dict, list[dict]]:
    """The recipe a payload names and its variants, if it has a number of them the recipe takes."""
    rid = str(payload.get("recipe", "")).strip()
    spec = SPECS.get(rid)
    if rid == "asked" and payload.get("asked"):
        # Made for this question by the app, which checked it; nobody's form can send one.
        spec = {"id": rid, **payload["asked"]}
    if spec is None:
        raise ValueError(f"There is no recipe called \"{rid}\". There is: {', '.join(SPECS)}.")
    variants = payload.get("variants") or []
    most = int(spec.get("max_variants") or MAX_VARIANTS)
    if not 1 <= len(variants) <= most:
        raise ValueError(f"An experiment runs between 1 and {most} variants, not {len(variants)}.")
    return spec, variants


def run_recipe(payload: dict, out_dir: str) -> tuple[dict, dict]:
    """Run one recipe on the values a person typed, and save the bench. No code is taken in."""
    spec, variants = _asked(payload)
    rid = spec["id"]
    question = str(payload.get("question") or spec["question"]).strip()
    hypothesis = str(payload.get("hypothesis") or spec["hypothesis"]).strip()
    if not question or not hypothesis:
        raise ValueError("An experiment starts with a question and a guess, both written out.")
    title = str(payload.get("title") or question).strip()
    bench = Bench(title, str(payload.get("description") or spec["about"]))
    expect = str(payload.get("expect") or "").strip() or None
    exp = Experiment(
        bench,
        "run",
        question=question,
        hypothesis=hypothesis,
        expect=expect,
        field=str(payload.get("field") or spec["field"]),
        measures=str(payload.get("measures") or spec["measures"]),
        unit=str(payload.get("unit") if payload.get("unit") is not None else spec["unit"]),
        best=str(payload.get("best") or spec["best"]),
        recipe=f"provebench.recipes:{rid}",
    )
    if expect and not any(str(v.get("name", "")).strip() == expect for v in variants):
        raise ValueError(f'The guess names "{expect}", which is not one of the variants.')
    RECIPES[rid](payload, bench, exp)
    result = exp.conclude()
    scene = bench.save(out_dir)
    return scene, result


def summary_of(scene: dict, result: dict) -> dict[str, Any]:
    s = scene["checks"]["summary"]
    return {
        "title": scene["title"],
        "question": result["question"],
        "leader": result["leader"],
        "clear_lead": result["clear_lead"],
        "supported": result["supported"],
        "independent": result["independent"],
        "calibrated": result["calibrated"],
        "candidates": result["candidates"],
        "disagreements": result["disagreements"],
        "off_theory": result.get("off_theory", []),
        "checks_passed": s["passed"],
        "checks_failed": s["failed"],
        "variants": [
            {"name": v["name"], "value": v["value"], "err": v["err"], "status": v["status"]}
            for v in result["variants"]
        ],
    }
