"""An experiment on the bench: what it measures, what it compares, and what it refuses to call new."""

import pytest

from provebench import Bench
from provebench.evidence import source
from provebench.experiment import Experiment

SOURCE = source("A. Author, Journal of Things 12, 345", year=2019, doi="10.1000/things.345", page="table 2")
RIG = source("our own rig, four runs", kind="measurement", instrument="the shop rig", when="2026-11-02")
TWO = {"model_a": "the rig", "model_b": "the published table"}


def experiment(bench=None, **kw):
    kw.setdefault("question", "Which of these holds the most?")
    kw.setdefault("hypothesis", "The second one holds the most")
    kw.setdefault("measures", "capacity")
    kw.setdefault("unit", "L")
    return Experiment(bench or Bench("Trial"), "e", field="materials", **kw)


def check(bench, id):
    return next(n for n in bench.notes if n["id"] == id)


def test_a_question_and_a_guess_are_required():
    with pytest.raises(ValueError):
        experiment(question=" ")
    with pytest.raises(ValueError):
        experiment(hypothesis="")
    with pytest.raises(ValueError):
        experiment(best="whatever")


def test_every_number_is_measured_twice_and_the_gap_widens_the_error():
    exp = experiment()
    v = exp.variant("A", {"knob": 1})
    v.twice(10.0, 10.4, method_a="by hand", method_b="by machine", **TWO, err=0.3)
    # 0.3 of its own, and half of the 0.4 the two methods differ by, added in quadrature.
    assert v.err == pytest.approx((0.3**2 + 0.2**2) ** 0.5)
    assert v.agreed is False
    assert check(exp.bench, "e_a_value")["ok"] is False


def test_a_variant_that_matches_a_published_value_is_known_not_new():
    exp = experiment(expect="B")
    a = exp.variant("A")
    a.twice(5.0, 5.0, method_a="one way", method_b="another", **TWO, err=0.1)
    a.literature(5.05, err=0.1, source=SOURCE)
    b = exp.variant("B")
    b.twice(9.0, 9.0, method_a="one way", method_b="another", **TWO, err=0.1)
    b.literature(9.02, err=0.1, source=SOURCE)
    result = exp.conclude()
    assert result["leader"] == "B"
    assert result["supported"] is True
    assert result["candidates"] == []
    assert [v["status"] for v in result["variants"]] == ["known", "known"]
    assert check(exp.bench, "e_b_vs_literature_0")["ok"] is True
    assert SOURCE.text in check(exp.bench, "e_b_vs_literature_0")["detail"]
    assert check(exp.bench, "e_hypothesis")["ok"] is True


def test_a_value_outside_both_error_ranges_is_a_disagreement_worth_looking_at():
    exp = experiment()
    v = exp.variant("A")
    v.twice(5.0, 5.0, method_a="one way", method_b="another", **TWO, err=0.05)
    v.literature(6.0, err=0.05, source=SOURCE)
    result = exp.conclude()
    assert result["variants"][0]["status"] == "disagrees with what is known"
    assert result["disagreements"] == ["A"]
    assert result["candidates"] == []
    assert check(exp.bench, "e_a_vs_literature_0")["ok"] is False


def test_a_candidate_needs_a_clear_lead_and_a_method_shown_to_work():
    """The one case the bench does call a candidate — and every reason it would not."""

    def run(*, lead=12.0, err=0.1, ref_for_a=True, agree=True):
        exp = experiment()
        a = exp.variant("A")
        a.twice(5.0, 5.0, method_a="one way", method_b="another", **TWO, err=0.1)
        if ref_for_a:
            a.literature(5.02, err=0.1, source=SOURCE)
        b = exp.variant("B", {"knob": 2})
        b.twice(lead, lead if agree else lead * 1.2, method_a="one way", method_b="another", **TWO, err=err)
        return exp.conclude()

    new = run()
    assert new["candidates"] == ["B"]
    assert new["leader"] == "B" and new["clear_lead"] is True
    assert "to be measured" in next(v for v in new["variants"] if v["name"] == "B")["why"]
    # Nothing of this run was held against anything: the method itself was never shown to work.
    assert run(ref_for_a=False)["candidates"] == []
    assert run(ref_for_a=False)["calibrated"] is False
    # A lead inside the error ranges is no lead.
    assert run(lead=5.15)["candidates"] == []
    assert run(lead=5.15)["clear_lead"] is False
    # Two methods that disagree leave the number itself unsettled.
    assert run(agree=False)["candidates"] == []


def test_measured_data_comes_in_as_points_with_its_own_spread():
    exp = experiment()
    v = exp.variant("A")
    v.twice(5.0, 5.0, method_a="one way", method_b="another", **TWO, err=0.05)
    v.measured([4.98, 5.04, 5.02, 5.00], source=RIG)
    result = exp.conclude()
    ref = result["variants"][0]["compared"][0]
    assert ref["kind"] == "measurement" and ref["n"] == 4
    assert ref["value"] == pytest.approx(5.01)
    assert ref["agrees"] is True
    assert check(exp.bench, "e_a_measured_mean")["ok"] is True
    assert result["variants"][0]["status"] == "known"


def test_a_reference_without_a_source_anybody_can_follow_is_refused():
    exp = experiment()
    v = exp.variant("A")
    v.twice(1.0, 1.0, method_a="one way", method_b="another", **TWO)
    with pytest.raises(ValueError):
        v.literature(1.0, source="  ")
    with pytest.raises(ValueError):  # a line of prose is not a source: no year, nothing to find
        v.literature(1.0, source="everybody knows this one")
    with pytest.raises(ValueError):  # a year alone is not enough either
        v.literature(1.0, source="A. Author, Journal of Things", year=2019)
    with pytest.raises(ValueError):  # a measurement has to say what measured it, and when
        v.measured([1.0], source="our own rig")
    with pytest.raises(ValueError):
        v.measured([], source=RIG)
    with pytest.raises(ValueError):  # a published value is not a measurement
        v.measured([1.0], source=SOURCE)
    with pytest.raises(ValueError):  # and a measurement is not a published value
        v.literature(1.0, source=RIG)


def test_two_searches_of_one_model_are_not_two_methods():
    """The number may be right, but it was never checked — so nothing here is a candidate."""
    exp = experiment()
    a = exp.variant("A")
    a.twice(5.0, 5.0, method_a="one way", method_b="another", err=0.1, **TWO)
    a.literature(5.02, err=0.1, source=SOURCE)
    b = exp.variant("B")
    b.twice(
        12.0,
        12.0,
        method_a="a search over the model",
        method_b="the same model, differentiated",
        model_a="one pair potential",
        model_b="one pair potential",
        err=0.1,
    )
    result = exp.conclude()
    assert result["leader"] == "B" and result["clear_lead"] is True
    assert result["candidates"] == []
    assert result["independent"] is False
    row = next(v for v in result["variants"] if v["name"] == "B")
    assert row["status"] == "not a candidate"
    assert "same model" in row["why"]
    assert check(exp.bench, "e_two_models")["ok"] is False
    assert "one pair potential" in check(exp.bench, "e_two_models")["detail"]


def test_naming_no_model_at_all_counts_as_one_model():
    exp = experiment()
    v = exp.variant("A")
    v.twice(1.0, 1.0, method_a="one way", method_b="another")
    assert v.independent is False
    assert exp.conclude()["independent"] is False


def test_the_run_is_written_down_so_it_can_be_run_again():
    exp = experiment(recipe="examples/trial.py", best="min")
    for name, knob in (("A", 1), ("B", 2)):
        exp.variant(name, {"knob": knob}).twice(
            float(knob), float(knob), method_a="one way", method_b="another", **TWO
        )
    result = exp.conclude()
    assert result["leader"] == "A"  # best="min"
    assert result["repeat"] == {
        "recipe": "examples/trial.py",
        "variants": {"A": {"knob": 1}, "B": {"knob": 2}},
        "measures": "capacity",
        "unit": "L",
        "best": "min",
    }
    # And the same thing to look at: one ranking, in the order it was judged.
    item = exp.bench.extras["data"]["items"][0]
    view = item["views"][0]
    assert view["type"] == "ranking"
    assert [r["name"] for r in view["rows"]] == ["A", "B"]
    assert view["question"] == exp.question
    assert exp.bench.extras["experiments"]["items"][0]["question"] == exp.question


def test_nothing_to_conclude_without_a_measurement():
    exp = experiment()
    exp.variant("A")
    with pytest.raises(ValueError):
        exp.conclude()
    with pytest.raises(ValueError):
        exp.variant("A")


def test_a_closed_form_shows_the_solver_right_without_making_it_known():
    bench = Bench("A beam", "the deflection of a clamped beam")
    exp = Experiment(
        bench, "run", question="Does the solver get a beam right?",
        hypothesis="it lands on beam theory", measures="deflection", unit="mm", best="min",
    )
    v = exp.variant("slender", {})
    v.twice(
        3.8043, 3.8170,
        method_a="a solid in tetrahedra, solved for its displacements",
        method_b="beam theory with shear",
        model_a="CalculiX 2.20", model_b="Timoshenko beam theory", err=0.0096,
    )
    v.from_theory(
        3.8095, err=0.0095,
        source={
            "cite": "Euler-Bernoulli, FL³/3EI", "kind": "analytic",
            "theory": "Euler-Bernoulli beam theory", "assumptions": "slender, no shear",
        },
    )
    got = exp.conclude()
    one = got["variants"][0]
    assert one["status"] == "right for the model"
    assert "silent about the world" in one["why"]
    # A formula is not the world: nothing here may be called known or calibrated.
    assert got["calibrated"] is False
    assert got["candidates"] == []
    assert got["off_theory"] == []


def test_a_number_that_misses_its_own_closed_form_is_a_question_about_the_method():
    bench = Bench("A beam", "the deflection of a clamped beam")
    exp = Experiment(
        bench, "run", question="Does the solver get a beam right?",
        hypothesis="it lands on beam theory", measures="deflection", unit="mm", best="min",
    )
    v = exp.variant("wrong", {})
    v.twice(
        1.90, 1.91,
        method_a="a solid in tetrahedra", method_b="beam theory with shear",
        model_a="CalculiX 2.20", model_b="Timoshenko beam theory", err=0.01,
    )
    v.from_theory(
        3.81, err=0.01,
        source={
            "cite": "Euler-Bernoulli, FL³/3EI", "kind": "analytic",
            "theory": "Euler-Bernoulli beam theory", "assumptions": "slender, no shear",
        },
    )
    got = exp.conclude()
    assert got["variants"][0]["status"] == "misses the closed form"
    assert got["off_theory"] == ["wrong"]
    assert got["disagreements"] == []
    assert "not about the world" in got["variants"][0]["why"]


def test_a_closed_form_given_as_bare_prose_is_refused():
    bench = Bench("A beam", "the deflection of a clamped beam")
    exp = Experiment(bench, "run", question="q?", hypothesis="h", measures="deflection", unit="mm")
    v = exp.variant("slender", {})
    # The words alone say nothing about which theory it is, or what that theory throws away.
    with pytest.raises(ValueError, match="has to name its theory and assumptions"):
        v.from_theory(3.8, source="Euler-Bernoulli, FL³/3EI")


def test_a_solver_agreeing_with_itself_is_not_a_second_program():
    bench = Bench("A beam", "the deflection of a clamped beam")
    exp = Experiment(
        bench, "run", question="q?", hypothesis="h", measures="deflection", unit="mm", best="min",
    )
    v = exp.variant("slender", {})
    v.twice(
        3.8043, 3.8170,
        method_a="a solid in tetrahedra", method_b="beam theory with shear",
        model_a="CalculiX 2.20, second-order tetrahedra",
        model_b="Timoshenko beam theory", err=0.0096,
    )
    v.computed_elsewhere(
        3.8031, err=0.0012,
        source={
            "cite": "the same solver on a coarser mesh", "kind": "computation",
            "program": "CalculiX 2.20, second-order tetrahedra",
            "version": "ccx 2.20", "settings": "mesh 8 mm",
        },
    )
    one = exp.conclude()["variants"][0]
    assert one["compared"][0]["same_program"] is True
    assert "arithmetic settling" in one["why"]
    assert "Another program" not in one["why"]


def test_a_different_program_still_counts_as_one():
    bench = Bench("A metal", "the spacing of a metal")
    exp = Experiment(bench, "run", question="q?", hypothesis="h", measures="spacing", unit="Å")
    v = exp.variant("copper", {})
    v.twice(
        2.556, 2.556,
        method_a="plane waves", method_b="X-ray diffraction",
        model_a="GPAW 22.8.0, PBE", model_b="X-ray diffraction", err=0.002,
    )
    v.computed_elsewhere(
        2.557, err=0.002,
        source={
            "cite": "an embedded-atom potential", "kind": "computation",
            "program": "LAMMPS 29Sep2021", "version": "29Sep2021", "settings": "Cu_u3.eam",
        },
    )
    one = exp.conclude()["variants"][0]
    assert one["compared"][0]["same_program"] is False
    assert "Another program got the same number" in one["why"]


def test_a_program_fitted_to_the_very_number_is_told_its_agreement_is_worth_nothing():
    bench = Bench("A metal", "the spacing of a metal")
    exp = Experiment(bench, "run", question="q?", hypothesis="h", measures="spacing", unit="Å")
    v = exp.variant("copper", {})
    v.twice(
        2.5562, 2.5560,
        method_a="plane waves", method_b="X-ray diffraction",
        model_a="GPAW 22.8.0, PBE", model_b="X-ray diffraction", err=0.003,
    )
    v.computed_elsewhere(
        2.5562, err=0.0005,
        source={
            "cite": "LAMMPS with an embedded-atom potential", "kind": "computation",
            "program": "LAMMPS", "version": "29 Sep 2021", "settings": "Cu_u3.eam, box/relax",
            "fitted_to": "the measured lattice constant of copper",
        },
    )
    one = exp.conclude()["variants"][0]
    assert one["compared"][0]["fitted"] is True
    assert "worth nothing here" in one["why"]
    assert "wearing a program's name" in one["why"]
    assert "Another program got the same number" not in one["why"]

