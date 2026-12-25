"""Experiments started from the app: values go in, never code, and the rules do not soften."""

import pytest

from provebench.recipes import MAX_VARIANTS, SPECS, items_of, run_recipe, summary_of

ALLOY = {
    "name": "alloy A",
    "a": 310.0,
    "b": 308.0,
    "method_a": "a fit of energy against volume",
    "method_b": "the curvature at the minimum",
    "model_a": "our own run",
    "model_b": "an ultrasonic measurement",
    "err": 2.0,
}
ASKED = {"recipe": "table", "question": "Which alloy holds up best?", "hypothesis": "B does"}


def test_every_recipe_says_what_form_to_draw():
    for id, spec in SPECS.items():
        assert spec["id"] == id
        assert spec["title"] and spec["about"] and spec["variant_label"]
        assert spec["best"] in ("max", "min")
        assert spec["fields"] and spec["fields"][0]["key"] == "name"
        for f in spec["fields"]:
            assert f["type"] in ("text", "number") and f["label"]


def test_a_recipe_that_does_not_exist_says_which_do(tmp_path):
    with pytest.raises(ValueError, match="fcc_spacing"):
        run_recipe({"recipe": "wishful", "variants": [ALLOY]}, str(tmp_path))


def test_an_experiment_needs_a_question_a_guess_and_variants(tmp_path):
    with pytest.raises(ValueError):
        run_recipe({**ASKED, "variants": []}, str(tmp_path))
    with pytest.raises(ValueError):
        run_recipe({**ASKED, "variants": [ALLOY] * (MAX_VARIANTS + 1)}, str(tmp_path))
    with pytest.raises(ValueError):
        run_recipe({"recipe": "table", "question": "", "hypothesis": "", "variants": [ALLOY]}, str(tmp_path))
    with pytest.raises(ValueError, match="alloy Z"):
        run_recipe({**ASKED, "expect": "alloy Z", "variants": [ALLOY]}, str(tmp_path))


def test_your_own_numbers_are_judged_like_anything_else(tmp_path):
    b = {**ALLOY, "name": "alloy B", "a": 366.0, "b": 364.0}
    scene, result = run_recipe(
        {
            **ASKED,
            "expect": "alloy B",
            "measures": "bulk modulus",
            "unit": "GPa",
            "best": "max",
            "variants": [
                {
                    **ALLOY,
                    "ref_value": 311.0,
                    "ref_err": 5.0,
                    "ref_source": "A. Author, Journal of Things 12, 345",
                    "ref_year": 2019,
                    "ref_locator": "10.1000/things.345",
                },
                b,
            ],
        },
        str(tmp_path),
    )
    s = summary_of(scene, result)
    assert s["leader"] == "alloy B" and s["supported"] is True
    assert s["candidates"] == ["alloy B"]  # it leads, two different models, nothing to hold it to
    assert s["independent"] is True and s["calibrated"] is True
    assert s["checks_failed"] == 0
    assert (tmp_path / "scene.json").exists()


def test_a_published_value_in_the_form_needs_its_year(tmp_path):
    with pytest.raises(ValueError, match="year"):
        run_recipe(
            {**ASKED, "variants": [{**ALLOY, "ref_value": 311.0, "ref_source": "A. Author"}]},
            str(tmp_path),
        )


def test_the_metals_recipe_fills_in_what_the_bench_already_knows(tmp_path):
    scene, result = run_recipe(
        {"recipe": "fcc_spacing", "expect": "nickel", "variants": [{"name": "nickel"}, {"name": "lead"}]},
        str(tmp_path),
    )
    s = summary_of(scene, result)
    assert s["leader"] == "nickel" and s["supported"] is True
    assert [v["status"] for v in s["variants"]] == ["known", "known"]
    assert s["candidates"] == [] and s["independent"] is True
    # The files it read are on the bench, digest and all.
    assert {e["file"] for e in scene["evidence"]["files"]} >= {
        "fcc_metals_bulk.csv",
        "fcc_metals_xray.csv",
    }


def test_a_metal_the_bench_has_no_table_for_says_what_it_needs(tmp_path):
    with pytest.raises(ValueError, match="unobtainium"):
        run_recipe({"recipe": "fcc_spacing", "variants": [{"name": "unobtainium"}]}, str(tmp_path))
    # Typed in by hand it runs, and has nothing published to be held against.
    scene, result = run_recipe(
        {
            "recipe": "fcc_spacing",
            "variants": [
                {"name": "nickel"},
                {
                    "name": "unobtainium",
                    "density_kg_m3": 9000,
                    "molar_mass_g_mol": 60,
                    "a_angstrom": 3.5,
                },
            ],
        },
        str(tmp_path),
    )
    row = next(v for v in result["variants"] if v["name"] == "unobtainium")
    assert row["status"] in ("no reference", "candidate", "not a candidate")
    assert row["refs"] == []


def test_the_dft_recipe_needs_the_solver(tmp_path):
    with pytest.raises(ValueError, match="answered by programs first"):
        run_recipe(
            {
                "recipe": "fcc_dft",
                "question": "Does it?",
                "hypothesis": "It does",
                "variants": [{"name": "copper"}],
            },
            str(tmp_path),
        )


def test_the_dft_recipe_holds_the_computation_against_the_crystal(tmp_path):
    solved = {
        "name": "copper",
        "voices": [
            {
                "value": 3.6411,
                "coarse": 3.6404,
                "program": "GPAW, density-functional theory with PBE",
                "version": "GPAW 22.8.0",
                "settings": "plane waves to 400 eV, 8^3 k-points",
                "settings_coarse": "plane waves to 340 eV, 6^3 k-points",
            }
        ],
    }
    scene, result = run_recipe(
        {
            "recipe": "fcc_dft",
            "question": "Does quantum mechanics get the spacing right?",
            "hypothesis": "It lands on the measured one",
            "variants": [solved],
        },
        str(tmp_path),
    )
    row = result["variants"][0]
    # The computed spacing of copper is known to come out high; the bench says so rather than
    # rounding it away, and the two numbers rest on different things.
    assert row["independent"] is True
    assert row["status"] == "disagrees with what is known"
    assert "GPAW" in row["models"][0]
    assert any(c["kind"] == "computation" for c in row["compared"])
    assert result["calibrated"] is True


def test_the_dft_recipe_takes_four_metals_at_most(tmp_path):
    with pytest.raises(ValueError, match="between 1 and 4"):
        run_recipe(
            {
                "recipe": "fcc_dft",
                "question": "Does it?",
                "hypothesis": "It does",
                "variants": [{"name": n} for n in ("copper", "nickel", "silver", "gold", "lead")],
            },
            str(tmp_path),
        )


BEAM = {
    "name": "slender 400x20x20",
    "length_mm": 400, "width_mm": 20, "height_mm": 20, "force_N": 500,
}
FIRST = {
    "value": 3.804341, "coarse": 3.803130,
    "program": "CalculiX, linear elasticity on second-order tetrahedra",
    "version": "CalculiX 2.20", "settings": "mesh 5.0 mm", "settings_coarse": "mesh 8.0 mm",
}
BEAM["voices"] = [FIRST]


def test_the_beam_recipe_works_both_formulas_out_itself(tmp_path):
    scene, result = run_recipe({"recipe": "beam_fem", "variants": [BEAM]}, str(tmp_path))
    one = result["variants"][0]
    kinds = {c["kind"]: c for c in one["compared"]}
    # FL³/3EI with I = 20·20³/12: the bench computes it, it is not handed in.
    assert round(kinds["analytic"]["value"], 4) == 3.8095
    assert kinds["analytic"]["cite"]["locators"]["theory"] == "Euler-Bernoulli beam theory"
    assert kinds["computation"]["value"] == FIRST["coarse"]
    assert one["status"] == "right for the model"
    # Nothing was measured, so nothing may be called known.
    assert result["calibrated"] is False
    assert result["candidates"] == []


def test_the_beam_recipe_gives_the_old_formula_the_error_its_assumptions_are_worth(tmp_path):
    # A stubby beam: Euler-Bernoulli drops shear, which is worth about (h/L)² of the answer.
    stocky = {**BEAM, "name": "stocky", "length_mm": 120, "height_mm": 40,
              "voices": [{**FIRST, "value": 0.014165, "coarse": 0.014145}]}
    scene, result = run_recipe({"recipe": "beam_fem", "variants": [stocky]}, str(tmp_path))
    kinds = {c["kind"]: c for c in result["variants"][0]["compared"]}
    assert kinds["analytic"]["err"] == pytest.approx(kinds["analytic"]["value"] * (40 / 120) ** 2)
    assert kinds["analytic"]["agrees"] is True
    assert result["variants"][0]["status"] == "right for the model"


def test_the_beam_recipe_refuses_numbers_that_were_typed_in(tmp_path):
    with pytest.raises(ValueError, match="answered by programs first"):
        run_recipe(
            {"recipe": "beam_fem", "variants": [{**BEAM, "voices": []}]},
            str(tmp_path),
        )


def test_an_embedded_atom_potential_comes_in_as_a_fitted_program(tmp_path):
    scene, summary = run_recipe(
        {
            "recipe": "fcc_dft",
            "question": "How closely do these metals pack their atoms?",
            "hypothesis": "the solver lands on the crystal",
            "variants": [
                {
                    "name": "copper",
                    "voices": [
                        {
                            "value": 3.6356,
                            "coarse": 3.6341,
                            "program": "GPAW, density-functional theory",
                            "version": "22.8.0",
                            "settings": "plane waves to 400 eV",
                            "settings_coarse": "plane waves to 340 eV",
                        },
                        {
                            "value": 3.615,
                            "err": 0.0005,
                            "cite": "LAMMPS with an embedded-atom potential",
                            "program": "LAMMPS",
                            "version": "29 Sep 2021",
                            "settings": "Cu_u3.eam, box/relax",
                            "fitted_to": "the measured lattice constant of copper",
                        }
                    ],
                }
            ],
        },
        str(tmp_path),
    )
    one = scene["experiments"]["items"][0]["variants"][0]
    fitted = [c for c in one["compared"] if c.get("fitted")]
    assert len(fitted) == 1
    assert "LAMMPS" in fitted[0]["source"]
    # This solver sits high of the crystal, so the fit disagrees, and the bench says what that
    # is worth: a program that cannot reproduce what it was tuned on is worth looking at.
    assert "cannot reproduce what it was tuned on" in one["why"]
    assert "fitted_to" in fitted[0]["source"]


def test_a_second_finite_element_program_counts_as_one(tmp_path):
    elmer = {
        "value": 3.801747,
        "program": "Elmer, linear elasticity on second-order tetrahedra",
        "version": "ElmerSolver 26.2",
        "settings": "clamped at one end, mesh 5.0 mm, direct solve",
    }
    scene, _ = run_recipe(
        {"recipe": "beam_fem", "variants": [{**BEAM, "voices": [FIRST, elmer]}]}, str(tmp_path)
    )
    one = scene["experiments"]["items"][0]["variants"][0]
    second = [c for c in one["compared"] if "Elmer" in c["source"]]
    assert len(second) == 1
    # The other program is nobody's own: it is neither the same solver nor fitted to anything.
    assert second[0]["same_program"] is False
    assert second[0]["fitted"] is False
    assert "Another program got the same number" in one["why"]


def test_a_beam_whose_meshes_disagree_is_sent_back(tmp_path):
    # What a solve cut short looks like: a third of the answer on one mesh.
    cut = {**BEAM, "voices": [{**FIRST, "value": 1.2431}]}
    with pytest.raises(ValueError, match="has not converged"):
        run_recipe({"recipe": "beam_fem", "variants": [cut]}, str(tmp_path))
    bare = {**BEAM, "voices": [{"value": 3.8, "program": "a program"}]}
    with pytest.raises(ValueError, match="nobody can say what its number is worth"):
        run_recipe({"recipe": "beam_fem", "variants": [bare]}, str(tmp_path))


COMPUTED = {k: s["computes"] for k, s in SPECS.items() if s.get("computes")}


def test_every_recipe_that_needs_programs_sets_their_exam_itself():
    assert set(COMPUTED) == {
        "fcc_dft", "beam_fem", "bar_vibration", "cooling_fin", "column_buckling", "holed_plate",
    }
    for rid, need in COMPUTED.items():
        assert len(need["proofs"]) >= 3
        row = SPECS[rid]["suggest"][0]
        asked = items_of({"recipe": rid, "variants": [{"name": row} if isinstance(row, str) else row]})
        for proof in need["proofs"]:
            # Asked in exactly the words a run asks in, so nobody can tell the exam from the job.
            assert set(proof["input"]) == set(need["inputs"]) == set(asked[0])
            assert proof["expect"] > 0 and proof["source"]
        assert asked[0] not in [p["input"] for p in need["proofs"]] or rid == "fcc_dft"


def test_no_recipe_knows_a_program_by_name():
    said = " ".join(str(s) for s in SPECS.values()).lower()
    for name in ("calculix", "ccx", "elmer", "gpaw", "lammps"):
        assert name not in said


def test_two_other_programs_are_both_heard(tmp_path):
    others = [
        {"value": 3.8017, "program": "Elmer", "version": "26.2", "settings": "its own mesh"},
        {"value": 3.8031, "program": "Aster", "version": "15", "settings": "its own mesh"},
    ]
    scene, _ = run_recipe(
        {"recipe": "beam_fem", "variants": [{**BEAM, "voices": [FIRST, *others]}]}, str(tmp_path)
    )
    said = " ".join(
        c["source"] for c in scene["experiments"]["items"][0]["variants"][0]["compared"]
    )
    assert "Elmer" in said and "Aster" in said


#: What the two programs really computed for these shapes.
REAL = [
    ("bar_vibration", {"length_mm": 400, "width_mm": 20, "height_mm": 20}, 104.5081, 104.509),
    (
        "cooling_fin",
        {"length_mm": 80, "width_mm": 8, "height_mm": 8, "material": "stainless",
         "h_W_m2K": 25, "excess_K": 60},
        12.0503, 12.0449,
    ),
    ("column_buckling", {"length_mm": 400, "width_mm": 20, "height_mm": 20}, 43205.18, 43205.4),
    (
        "holed_plate",
        {"length_mm": 200, "width_mm": 50, "thickness_mm": 5, "hole_mm": 10, "pull_MPa": 100},
        316.41, 316.54,
    ),
]


def test_every_solid_is_held_against_its_formulas(tmp_path):
    for rid, row, first, other in REAL:
        _hold(tmp_path / rid, rid, row, first, other)


def _hold(tmp_path, rid, row, first, other):
    voices = [
        {**FIRST, "value": first, "coarse": first * 1.0002},
        {"value": other, "coarse": other, "program": "Elmer", "version": "26.2"},
    ]
    variant = {"name": "one", **row, "voices": voices}
    _, result = run_recipe({"recipe": rid, "variants": [variant]}, str(tmp_path))
    got = result["variants"][0]
    assert got["status"] == "right for the model"
    assert got["independent"] is True
    wrong = {**variant, "voices": [{**voices[0], "value": first * 1.2, "coarse": first * 1.2}]}
    _, result = run_recipe({"recipe": rid, "variants": [wrong]}, str(tmp_path / "wrong"))
    assert result["variants"][0]["status"] != "right for the model"


REFUSED = [
    ("column_buckling", {"name": "stump", "length_mm": 90, "width_mm": 20, "height_mm": 20}, "not a bar"),
    ("holed_plate", {"name": "ring", "length_mm": 200, "width_mm": 50, "thickness_mm": 5, "hole_mm": 45, "pull_MPa": 9}, "half of the width"),
    ("holed_plate", {"name": "brick", "length_mm": 200, "width_mm": 50, "thickness_mm": 30, "hole_mm": 10, "pull_MPa": 9}, "thin plates"),
    ("beam_fem", {"name": "a block", "length_mm": 40, "width_mm": 20, "height_mm": 40, "force_N": 5}, "not a bar"),
    ("beam_fem", {"name": "half", "length_mm": 400, "width_mm": 20}, "height"),
    ("beam_fem", {"name": "", "length_mm": 400}, "name"),
    ("bar_vibration", {"name": "foil", "length_mm": 400, "width_mm": 60, "height_mm": 1}, "too long and thin"),
    ("bar_vibration", {"name": "odd", "length_mm": 400, "width_mm": 20, "height_mm": 20, "material": "cheese"}, "cheese"),
    ("cooling_fin", {"name": "still", "length_mm": 50, "width_mm": 10, "height_mm": 5, "excess_K": 60}, "cooling"),
    ("fcc_dft", {"name": "unobtainium"}, "unobtainium"),
]


def test_what_cannot_be_judged_is_refused_before_anybody_solves_it():
    for rid, row, why in REFUSED:
        with pytest.raises(ValueError, match=why):
            items_of({"recipe": rid, "variants": [row]})


def _asked(theory=None, voices=None, exams=None):
    spec = {
        "field": "circuits", "about": "A filter.", "measures": "corner frequency", "unit": "Hz",
        "best": "max", "question": "Which filter lets most through?", "hypothesis": "The small one",
        "exams": exams or [],
    }
    if theory:
        spec["theory"] = {"source": "a textbook", "assumptions": "ideal parts", "off_pct": 1}
    row = {"name": "one", "params": {"R_ohm": 1000}, "voices": voices}
    if theory:
        row["theory"] = theory
    return {"recipe": "asked", "asked": spec, "variants": [row]}


def test_a_question_nobody_foresaw_is_judged_by_what_there_is(tmp_path):
    one = {"value": 100.0, "coarse": 100.1, "program": "Spice", "version": "1", "exam_off_pct": 0.5}
    two = {**one, "value": 100.2, "program": "Qucs"}
    status = lambda p, at: run_recipe(p, str(tmp_path / at))[1]["variants"][0]
    both = status(_asked(100.3, [one, two]), "a")
    assert both["status"] == "right for the model" and both["independent"] is True
    assert both["err"] >= 0.5  # what it was off on the known cases stays in the range
    assert status(_asked(150.0, [one, two]), "b")["status"] == "misses the closed form"
    # Two programs and no formula: they agree, and nobody calls that known.
    alone = status(_asked(None, [one, two]), "c")
    assert alone["independent"] is True and "Another program" in alone["why"]
    # One program is one method, however often it is run, and a fitted one is no second.
    assert status(_asked(None, [one]), "d")["independent"] is False
    assert status(_asked(None, [one, {**two, "fitted_to": "the answer"}]), "e")["independent"] is False


def test_the_exam_stands_on_the_bench_with_its_sources(tmp_path):
    one = {"value": 100.0, "coarse": 100.1, "program": "Spice", "version": "1"}
    case = {"name": "a plain RC", "source": "Horowitz", "expected": 159.0, "got": 159.2,
            "off_pct": 0.13, "tolerance_pct": 2, "ok": True}
    exams = [{"name": "Spice", "cases": [case]}]
    scene, _ = run_recipe(_asked(None, [one], exams), str(tmp_path))
    assert "Horowitz" in str(scene["checks"])


def test_nobody_can_send_the_bench_a_plan_of_their_own(tmp_path):
    with pytest.raises(ValueError, match="no recipe called"):
        run_recipe({"recipe": "asked", "variants": [{"name": "x"}]}, str(tmp_path))
