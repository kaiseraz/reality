"""The validation page: it may only count what the runs actually did."""

from provebench.validation import (
    cases_of,
    digits_for,
    html_of,
    missing_of,
    report,
)


def a_scene(*variants, question="Does it hold?", unit="Å"):
    return {
        "title": question,
        "created": "2026-12-24T09:00:00+00:00",
        "generator": "provebench 0.1.0",
        "experiments": {
            "items": [
                {
                    "question": question,
                    "hypothesis": "it lands on the measured one",
                    "field": "condensed matter",
                    "measures": "distance between neighbouring atoms",
                    "unit": unit,
                    "calibrated": True,
                    "independent": True,
                    "variants": list(variants),
                    "evidence": [
                        {
                            "file": "fcc_metals_xray.csv",
                            "sha256": "401da11db7457983" + "0" * 48,
                            "bytes": 440,
                            "rows": 7,
                            "source": {"text": "Kittel, 8th ed. · (2005) · page: chapter 1"},
                        }
                    ],
                }
            ]
        },
    }


def a_variant(name="nickel", value=2.4907, err=0.0016, *, refs=(), status="known"):
    return {
        "name": name,
        "value": value,
        "err": err,
        "status": status,
        "independent": True,
        "methods": ["the energy at five volumes", "X-ray diffraction"],
        "models": ["GPAW", "Kittel"],
        "compared": list(refs),
    }


def a_ref(kind="literature", value=2.4918, err=0.004, *, agrees=True, cite=None, off=None):
    said = cite or {
        "cite": "CRC Handbook, 97th ed.",
        "year": 2016,
        "kind": kind,
        "locators": {"page": "properties of the elements"},
    }
    return {
        "kind": kind,
        "value": value,
        "err": err,
        "agrees": agrees,
        "off": abs(2.4907 - value) if off is None else off,
        "room": 0.0016 + err,
        "source": said["cite"],
        "cite": said,
    }


def a_computation():
    return a_ref(
        kind="computation",
        value=2.4903,
        err=0.0004,
        cite={
            "cite": "Quantum ESPRESSO, the same crystal",
            "year": None,
            "kind": "computation",
            "locators": {
                "program": "Quantum ESPRESSO",
                "version": "7.2",
                "settings": "plane waves to 340 eV",
            },
        },
    )


def test_a_case_keeps_how_far_off_it_is_and_how_much_room_there_was():
    scene = a_scene(a_variant(refs=[a_ref()]))
    case = cases_of(scene)[0]
    assert case["variant"] == "nickel"
    assert round(case["off"], 4) == 0.0011
    assert round(case["room"], 4) == 0.0056
    assert case["agrees"] is True
    assert round(case["percent"], 3) == round(0.0011 / 2.4918 * 100, 3)


def test_a_second_program_is_not_the_world():
    scene = a_scene(a_variant(refs=[a_computation()]))
    case = cases_of(scene)[0]
    assert case["world"] is False
    assert case["worth"] == "computed elsewhere"
    head = report([("run", scene)])["headline"]
    assert head["against_world"] == 0
    assert head["elsewhere"] == 1


def test_a_page_with_only_another_program_says_so():
    data = report([("run", a_scene(a_variant(refs=[a_computation()])))])
    assert "was held against a measurement or a published value" in data["verdict"]
    assert data["headline"]["agree"] == 0


def test_a_source_without_a_year_is_shown_but_left_out_of_the_numbers():
    bare = a_ref(cite={"cite": "somebody said so", "year": None, "locators": {}})
    scene = a_scene(a_variant(refs=[bare]))
    case = cases_of(scene)[0]
    assert case["complete"] is False
    assert "year" in case["missing"]
    data = report([("run", scene)])
    assert data["headline"]["against_world"] == 0
    assert "left out of the numbers" in " ".join(data["notes"])
    assert "somebody said so" in html_of(data)


def test_a_computation_has_to_say_its_program_version_and_settings():
    assert missing_of({"kind": "computation", "locators": {"program": "GPAW"}}) == [
        "version",
        "settings",
    ]
    assert missing_of({"kind": "measurement", "locators": {}}) != []
    assert missing_of({"kind": "measurement", "locators": {"instrument": "a tape"}}) == []


def test_the_headline_counts_only_what_agreed_against_the_world():
    scene = a_scene(
        a_variant("nickel", refs=[a_ref(), a_computation()]),
        a_variant(
            "copper",
            2.5747,
            0.0094,
            refs=[a_ref(value=2.5538, agrees=False, off=0.0209)],
            status="disagrees",
        ),
    )
    head = report([("run", scene)])["headline"]
    assert head["cases"] == 3
    assert head["against_world"] == 2
    assert head["agree"] == 1
    assert head["elsewhere"] == 1
    assert head["widest_on"] == "copper"


def test_one_precision_for_a_whole_column():
    assert digits_for([0.004, 0.0016, None]) == 4
    assert digits_for([0.2, 0.5]) == 2
    assert digits_for([None, 0]) == 4


def test_the_page_is_one_file_and_names_the_digest_it_read():
    page = html_of(report([("run", a_scene(a_variant(refs=[a_ref()])))]))
    assert page.startswith("<!DOCTYPE html>")
    assert "<script" not in page
    assert "sha256 401da11db7457983" in page
    assert "fcc_metals_xray.csv" in page


def test_the_page_never_calls_anything_validated_or_a_discovery():
    page = html_of(report([("run", a_scene(a_variant(refs=[a_ref()])))])).lower()
    for word in ("validated", "proven", "discovery", "state of the art"):
        assert word not in page


def test_a_bench_with_no_runs_still_makes_a_page():
    data = report([])
    assert data["headline"]["cases"] == 0
    assert "<h1>Validation</h1>" in html_of(data)


def an_analytic_ref(value=2.4890, err=0.0015, *, agrees=True):
    return {
        "kind": "analytic",
        "value": value,
        "err": err,
        "agrees": agrees,
        "off": abs(2.4907 - value),
        "room": 0.0016 + err,
        "source": "Euler-Bernoulli beam theory",
        "cite": {
            "cite": "Euler-Bernoulli beam theory",
            "year": None,
            "kind": "analytic",
            "locators": {"theory": "Euler-Bernoulli beam theory", "assumptions": "no shear"},
        },
    }


def test_a_closed_form_is_its_own_tier_between_the_world_and_another_program():
    scene = a_scene(a_variant(refs=[an_analytic_ref()]))
    case = cases_of(scene)[0]
    assert case["world"] is False
    assert case["exact"] is True
    assert case["worth"] == "closed form"
    head = report([("run", scene)])["headline"]
    assert (head["against_world"], head["against_theory"], head["elsewhere"]) == (0, 1, 0)
    assert head["theory_agree"] == 1


def test_a_page_held_up_only_by_formulas_says_what_that_is_worth():
    data = report([("run", a_scene(a_variant(refs=[an_analytic_ref()])))])
    assert "says the bench is right about the world" in data["verdict"]
    assert "comparison against a closed form holds" in data["verdict"]
    assert "closed form" in html_of(data)


def test_a_closed_form_has_to_name_its_theory_to_be_counted():
    bare = an_analytic_ref()
    bare["cite"]["locators"] = {"theory": "beam theory"}
    scene = a_scene(a_variant(refs=[bare]))
    assert cases_of(scene)[0]["missing"] == ["assumptions"]
    assert report([("run", scene)])["headline"]["against_theory"] == 0


def a_self_ref(value=2.4902, err=0.0004, *, program="GPAW 22.8.0, PBE"):
    return {
        "kind": "computation",
        "value": value,
        "err": err,
        "agrees": True,
        "off": abs(2.4907 - value),
        "room": 0.0016 + err,
        "same_program": True,
        "source": "the same solver on a coarser grid",
        "cite": {
            "cite": "the same solver on a coarser grid",
            "year": None,
            "kind": "computation",
            "locators": {"program": program, "version": "22.8.0", "settings": "340 eV"},
        },
    }


def test_the_same_solver_on_a_finer_grid_is_not_counted_as_another_program():
    scene = a_scene(a_variant(refs=[a_self_ref()]))
    case = cases_of(scene)[0]
    assert case["same_program"] is True
    assert case["worth"] == "the same solver"
    head = report([("run", scene)])["headline"]
    assert head["elsewhere"] == 0
    assert (head["self_convergence"], head["settled"]) == (1, 1)


def test_the_page_says_what_settling_on_a_finer_grid_is_worth():
    data = report([("run", a_scene(a_variant(refs=[a_self_ref()])))])
    assert "1 number stays put when its own solver" in data["verdict"]
    assert "the same solver" in html_of(data)


def a_fitted_ref(value=2.4907, *, agrees=True):
    return {
        "kind": "computation",
        "value": value,
        "err": 0.0005,
        "agrees": agrees,
        "off": abs(2.4907 - value),
        "room": 0.0021,
        "source": "LAMMPS with an embedded-atom potential",
        "cite": {
            "cite": "LAMMPS with an embedded-atom potential",
            "year": None,
            "kind": "computation",
            "locators": {
                "program": "LAMMPS",
                "version": "29 Sep 2021",
                "settings": "Ni_u3.eam, box/relax",
                "fitted_to": "the measured lattice constant of nickel",
            },
        },
    }


def test_a_program_fitted_to_the_number_is_counted_for_nothing():
    scene = a_scene(a_variant(refs=[a_fitted_ref()]))
    case = cases_of(scene)[0]
    assert case["worth"] == "fitted to this number"
    head = report([("run", scene)])["headline"]
    assert (head["fitted"], head["elsewhere"]) == (1, 0)


def test_the_page_says_why_a_fit_agreeing_proves_nothing():
    data = report([("run", a_scene(a_variant(refs=[a_fitted_ref()])))])
    assert "1 comparison is against a program that was fitted" in data["verdict"]
    assert "counted for nothing" in data["verdict"]
    assert "fitted to this number" in html_of(data)


def test_the_page_writes_out_what_it_is_missing():
    scene = {
        "title": "First principles against the crystal",
        "experiments": {
            "items": [
                {
                    "question": "Does quantum mechanics get the spacing of a metal right?",
                    "measures": "distance between neighbouring atoms",
                    "unit": "Å",
                    "variants": [
                        {
                            "name": "copper",
                            "value": 3.6411,
                            "err": 0.0007,
                            "compared": [
                                {
                                    "kind": "measurement",
                                    "value": 3.615,
                                    "err": 0.001,
                                    "agrees": False,
                                    "source": "CRC Handbook, 97th ed.",
                                    "cite": {
                                        "text": "CRC Handbook, 97th ed.",
                                        "year": 2016,
                                        "kind": "measurement",
                                        "locators": {
                                            "instrument": "X-ray diffraction",
                                            "when": "2016",
                                        },
                                    },
                                },
                                {
                                    "kind": "computation",
                                    "value": 3.615,
                                    "err": 0.0002,
                                    "agrees": True,
                                    "source": "LAMMPS with an embedded-atom potential",
                                    "cite": {
                                        "text": "LAMMPS",
                                        "year": 2021,
                                        "kind": "computation",
                                        "locators": {
                                            "program": "LAMMPS",
                                            "version": "29 Sep 2021",
                                            "settings": "Cu_u3.eam, box/relax iso 0",
                                            "fitted_to": "the measured lattice constant of copper",
                                        },
                                    },
                                },
                            ],
                        }
                    ],
                }
            ]
        },
    }
    data = report([("run-1", scene)])
    want = data["wanted"]
    assert len(want) == 1
    assert want[0]["quantity"] == "distance between neighbouring atoms"
    assert "fitted" in want[0]["why"]
    assert want[0]["not_fitted_to"] == "the measured lattice constant of copper"
    # The order carries the exam with it, so nobody has to invent one later.
    assert want[0]["proof"]["expect"] == 3.615
    page = html_of(data)
    assert "What this bench is still missing" in page
    assert "must not be fitted to" in page


def test_a_question_a_second_program_already_answered_is_not_wanted():
    scene = {
        "title": "A beam",
        "experiments": {
            "items": [
                {
                    "question": "Does a solid-element solver get a beam right?",
                    "measures": "tip deflection",
                    "unit": "mm",
                    "variants": [
                        {
                            "name": "slender",
                            "value": 3.8043,
                            "err": 0.0013,
                            "compared": [
                                {
                                    "kind": "computation",
                                    "value": 3.8017,
                                    "err": 0.002,
                                    "agrees": True,
                                    "source": "Elmer, linear elasticity",
                                    "cite": {
                                        "text": "Elmer",
                                        "year": 2026,
                                        "kind": "computation",
                                        "locators": {
                                            "program": "Elmer",
                                            "version": "26.2",
                                            "settings": "second-order tetrahedra",
                                        },
                                    },
                                }
                            ],
                        }
                    ],
                }
            ]
        },
    }
    assert report([("run-1", scene)])["wanted"] == []


def test_one_run_finding_a_second_program_answers_it_for_the_others():
    def scene(with_elmer: bool) -> dict:
        compared = [
            {
                "kind": "analytic",
                "value": 3.8095,
                "err": 0.0095,
                "agrees": True,
                "source": "Euler-Bernoulli beam theory",
                "cite": {
                    "text": "Euler-Bernoulli",
                    "kind": "analytic",
                    "locators": {"theory": "beam theory", "assumptions": "small strains"},
                },
            }
        ]
        if with_elmer:
            compared.append(
                {
                    "kind": "computation",
                    "value": 3.8017,
                    "err": 0.002,
                    "agrees": True,
                    "source": "Elmer, linear elasticity",
                    "cite": {
                        "text": "Elmer",
                        "kind": "computation",
                        "locators": {
                            "program": "Elmer",
                            "version": "26.2",
                            "settings": "second-order tetrahedra",
                        },
                    },
                }
            )
        return {
            "title": "A beam",
            "experiments": {
                "items": [
                    {
                        "question": "Does a solid-element solver get a beam right?",
                        "measures": "tip deflection",
                        "unit": "mm",
                        "variants": [
                            {"name": "slender", "value": 3.8043, "err": 0.0013, "compared": compared}
                        ],
                    }
                ]
            },
        }

    # The older run had nobody to check it; the newer one did. The bench is not missing a program.
    data = report([("old", scene(False)), ("new", scene(True))])
    assert data["wanted"] == []
