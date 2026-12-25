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


def _beam_proof(name: str, length, width, height, force, stiffness, poisson) -> dict:
    """One beam of the entry exam. The answer is worked out here, never typed in."""
    _, known = beam_deflection(length, width, height, force, stiffness, poisson)
    return {
        "name": name,
        "input": {
            "length_mm": length, "width_mm": width, "height_mm": height,
            "force_N": force, "E_MPa": stiffness, "nu": poisson,
        },
        "expect": round(known, 6),
        "tolerance_pct": 2,
        "source": "Timoshenko beam theory, FL³/3EI + FL/(5/6·GA)",
    }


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
        "solver": "gpaw",
        # What a second opinion would have to compute, and the exam it sits first. Which program
        # that is, is nobody's business here. The bench sets the exam, not whoever brings the
        # program: a stranger who picks his own questions has passed nothing. The three metals
        # are filled in below from the shipped X-ray table. A density functional is right about
        # a lattice constant to about two per cent, so asking for more than that would turn away
        # exactly the program this recipe is missing.
        "second_opinion_on": {
            "quantity": "lattice_constant_A",
            "unit": "Å",
            "asks": "the equilibrium lattice constant of a face-centred cubic metal, the edge of "
            "its cubic cell",
            "inputs": {"symbol": "the chemical symbol of the metal, e.g. Al"},
            "not_by": ["gpaw"],
            "proofs": [],
        },
        "about": (
            "The distance between neighbouring atoms, solved from quantum mechanics and then held "
            "against the crystal. GPAW computes the energy of the metal at five volumes and fits "
            "the equilibrium lattice constant, with no measured length anywhere in the "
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
            "This one really solves the physics, so it takes about five minutes per metal and at "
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
        "solver": "fem",
        "second_opinion_on": {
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
            "not_by": ["calculix", "ccx"],
            # Three beams no form suggests, in three materials: long, deep and flat.
            "proofs": [
                _beam_proof("a long steel beam, 500×25×25 mm", 500, 25, 25, 400, 210000, 0.3),
                _beam_proof("a deep aluminium beam, 240×16×30 mm", 240, 16, 30, 900, 70000, 0.33),
                _beam_proof("a flat titanium beam, 300×40×15 mm", 300, 40, 15, 150, 114000, 0.34),
            ],
        },
        "about": (
            "How far the free end of a clamped beam bends under a load at its tip. CalculiX "
            "solves the beam as a three-dimensional solid in second-order tetrahedra, on two "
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


def _second_opinions(v, row: dict, scale: float = 1.0, err: float = 0.0) -> None:
    """
    Every other program that spoke about this variant, whoever they are.

    They arrive in one shape, already examined: a value, an error range if the program knows
    one, what it is, and what it was fitted to if it was. A fit says so in its source, and the
    bench counts its agreement for nothing.
    """
    for got in row.get("second") or []:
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
        own = _num(got, "err")
        v.computed_elsewhere(value * scale, err=(err if own is None else own) * scale, source=source)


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
        a_fine, a_coarse = _num(row, "a_fine"), _num(row, "a_coarse")
        if a_fine is None or a_coarse is None:
            raise ValueError(
                f"{name} has no solved lattice constant. This recipe is answered by the solver "
                "first and the bench second; it cannot be run on typed-in numbers."
            )
        seen = known_xray.get(name.lower())
        if seen is None:
            raise ValueError(
                f"{name} has nothing measured to hold the computation against "
                f"({', '.join(sorted(known_xray))})."
            )
        a_seen = _num(seen, "a_angstrom")
        seen_err = _num(seen, "err_angstrom", 0.002) or 0.002
        grid = abs(a_fine - a_coarse)
        v = exp.variant(
            name,
            {
                "a_computed_angstrom": a_fine,
                "a_coarse_angstrom": a_coarse,
                "a_xray_angstrom": a_seen,
                "solver_seconds": _num(row, "seconds", 0.0),
            },
            note=str(row.get("settings_fine") or ""),
        )
        v.twice(
            a_fine / FCC,
            a_seen / FCC,
            method_a="the energy of the crystal at five volumes, fitted for its minimum",
            method_b="the lattice constant read by X-ray diffraction, divided by √2",
            model_a=str(row.get("program") or "a density-functional solver"),
            model_b="X-ray diffraction of the crystal (Kittel)",
            err=math.sqrt(grid**2 + seen_err**2) / FCC,
            rel=3e-3,
        )
        # The same number out of the coarse grid: a hold on the arithmetic, not on the world.
        v.computed_elsewhere(
            a_coarse / FCC,
            err=grid / FCC,
            source={
                "cite": "the same solver on a coarser grid",
                "kind": "computation",
                "program": str(row.get("program") or "a density-functional solver"),
                "version": str(row.get("version") or "unstated"),
                "settings": str(row.get("settings_coarse") or "unstated"),
            },
        )
        # Any other program that solved this metal, by the numbers and never by name.
        _second_opinions(v, row, scale=1 / FCC, err=grid)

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


def _beam_fem(payload: dict, bench: Bench, exp: Experiment) -> None:
    """
    A beam the solver computed, held against the theory the solver knows nothing about.

    The bench works both closed forms out itself rather than taking the solver's word for them:
    a comparison is only worth something when the two sides were arrived at apart.
    """
    for row in payload["variants"]:
        name = str(row.get("name", "")).strip()
        if not name:
            raise ValueError("Every beam needs a name.")
        fine, coarse = _num(row, "fem_displacement_mm"), _num(row, "coarse_displacement_mm")
        if fine is None or coarse is None:
            raise ValueError(
                f"{name} has no solved deflection. This recipe is answered by the solver first "
                "and the bench second; it cannot be run on typed-in numbers."
            )
        length = _num(row, "length_mm")
        width = _num(row, "width_mm")
        height = _num(row, "height_mm")
        force = _num(row, "force_N")
        stiffness = _num(row, "E_MPa")
        poisson = _num(row, "nu", 0.3) or 0.3
        if not all((length, width, height, force, stiffness)):
            raise ValueError(f"{name} is missing the beam itself: length, section, load and E.")
        # Both formulas, worked out here.
        euler, timoshenko = beam_deflection(length, width, height, force, stiffness, poisson)
        # What each side is worth: the solver, how far it still moved with the mesh; the theory,
        # the order of the terms it drops, which is the square of how stubby the beam is.
        mesh_move = abs(fine - coarse)
        # Two meshes that disagree by a large part of the answer have not converged on anything,
        # and the gap between them is what the bench would use as the error range — so the worse
        # the run, the wider the bars, and the more readily everything "agrees". A number like
        # that is not held against the world at all; it is sent back.
        if fine and mesh_move / abs(fine) > 0.05:
            raise ValueError(
                f"{name}: the two meshes are {mesh_move / abs(fine) * 100:.0f}% apart "
                f"({coarse:.4g} and {fine:.4g} mm), so the solve has not converged. A number "
                "whose error range is as wide as itself agrees with everything and says nothing."
            )
        stubby = (height / length) ** 2
        v = exp.variant(
            name,
            {
                "length_mm": length,
                "width_mm": width,
                "height_mm": height,
                "force_N": force,
                "E_MPa": stiffness,
                "nu": poisson,
                "nodes": _num(row, "nodes", 0.0),
                "mesh_mm": _num(row, "mesh_mm", 0.0),
                "solver_seconds": _num(row, "solve_s", 0.0),
            },
            note=str(row.get("settings") or ""),
        )
        v.twice(
            fine,
            timoshenko,
            method_a="a three-dimensional solid in second-order tetrahedra, solved for its displacements",
            method_b="beam theory with shear, worked out from the section and the load",
            model_a=str(row.get("program") or "a finite-element solver"),
            model_b="Timoshenko beam theory",
            err=math.sqrt(mesh_move**2 + (timoshenko * stubby) ** 2),
            rel=5e-3,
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
        v.computed_elsewhere(
            coarse,
            err=mesh_move,
            source={
                "cite": "the same solver on a coarser mesh",
                "kind": "computation",
                "program": str(row.get("program") or "a finite-element solver"),
                "version": str(row.get("version") or "unstated"),
                "settings": str(row.get("settings_coarse") or "unstated"),
            },
        )
        # Any other program that solved this beam its own way. When one that is fitted to
        # nothing agrees, that is worth something, and it is still not the world agreeing.
        _second_opinions(v, row, err=mesh_move)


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
    symbols = {"aluminium": "Al", "nickel": "Ni", "silver": "Ag"}
    try:
        rows = {r["variant"].lower(): r for r in shipped("fcc_metals_xray.csv").rows}
        SPECS["fcc_dft"]["second_opinion_on"]["proofs"] = [
            {
                "name": f"the lattice constant of {metal}",
                "input": {"symbol": symbol},
                "expect": float(rows[metal]["a_angstrom"]),
                "tolerance_pct": 2.5,
                "source": "X-ray diffraction, Kittel, Introduction to Solid State Physics, 8th ed.",
            }
            for metal, symbol in symbols.items()
        ]
    except Exception:  # no table, no exam; and nobody is admitted without one
        SPECS["fcc_dft"]["second_opinion_on"]["proofs"] = []


_fill_suggestions()
_fill_proofs()

RECIPES: dict[str, Callable[[dict, Bench, Experiment], None]] = {
    "fcc_spacing": _fcc_spacing,
    "fcc_dft": _fcc_dft,
    "beam_fem": _beam_fem,
    "table": _table,
}

MAX_VARIANTS = 24


def run_recipe(payload: dict, out_dir: str) -> tuple[dict, dict]:
    """Run one recipe on the values a person typed, and save the bench. No code is taken in."""
    rid = str(payload.get("recipe", "")).strip()
    spec = SPECS.get(rid)
    if spec is None:
        raise ValueError(f"There is no recipe called \"{rid}\". There is: {', '.join(SPECS)}.")
    variants = payload.get("variants") or []
    most = int(spec.get("max_variants") or MAX_VARIANTS)
    if not 1 <= len(variants) <= most:
        raise ValueError(f"An experiment runs between 1 and {most} variants, not {len(variants)}.")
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
