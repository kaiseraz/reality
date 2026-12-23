"""An experiment on the bench: what it measures, what it compares, and what it refuses to call new."""

import pytest

from provebench import Bench
from provebench.experiment import Experiment

SOURCE = "A. Author, Journal of Things 12, 345 (2019), table 2"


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
    v.twice(10.0, 10.4, method_a="by hand", method_b="by machine", err=0.3)
    # 0.3 of its own, and half of the 0.4 the two methods differ by, added in quadrature.
    assert v.err == pytest.approx((0.3**2 + 0.2**2) ** 0.5)
    assert v.agreed is False
    assert check(exp.bench, "e_a_value")["ok"] is False


def test_a_variant_that_matches_a_published_value_is_known_not_new():
    exp = experiment(expect="B")
    a = exp.variant("A")
    a.twice(5.0, 5.0, method_a="one way", method_b="another", err=0.1)
    a.literature(5.05, err=0.1, source=SOURCE)
    b = exp.variant("B")
    b.twice(9.0, 9.0, method_a="one way", method_b="another", err=0.1)
    b.literature(9.02, err=0.1, source=SOURCE)
    result = exp.conclude()
    assert result["leader"] == "B"
    assert result["supported"] is True
    assert result["candidates"] == []
    assert [v["status"] for v in result["variants"]] == ["known", "known"]
    assert check(exp.bench, "e_b_vs_literature_0")["ok"] is True
    assert SOURCE in check(exp.bench, "e_b_vs_literature_0")["detail"]
    assert check(exp.bench, "e_hypothesis")["ok"] is True


def test_a_value_outside_both_error_ranges_is_a_disagreement_worth_looking_at():
    exp = experiment()
    v = exp.variant("A")
    v.twice(5.0, 5.0, method_a="one way", method_b="another", err=0.05)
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
        a.twice(5.0, 5.0, method_a="one way", method_b="another", err=0.1)
        if ref_for_a:
            a.literature(5.02, err=0.1, source=SOURCE)
        b = exp.variant("B", {"knob": 2})
        b.twice(lead, lead if agree else lead * 1.2, method_a="one way", method_b="another", err=err)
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
    v.twice(5.0, 5.0, method_a="one way", method_b="another", err=0.05)
    v.measured([4.98, 5.04, 5.02, 5.00], source="our own rig, 4 runs")
    result = exp.conclude()
    ref = result["variants"][0]["compared"][0]
    assert ref["kind"] == "measurement" and ref["n"] == 4
    assert ref["value"] == pytest.approx(5.01)
    assert ref["agrees"] is True
    assert check(exp.bench, "e_a_measured_mean")["ok"] is True
    assert result["variants"][0]["status"] == "known"


def test_a_reference_without_a_source_is_refused():
    exp = experiment()
    v = exp.variant("A")
    v.twice(1.0, 1.0, method_a="one way", method_b="another")
    with pytest.raises(ValueError):
        v.literature(1.0, source="  ")
    with pytest.raises(ValueError):
        v.measured([1.0], source="")
    with pytest.raises(ValueError):
        v.measured([], source="our own rig")


def test_the_run_is_written_down_so_it_can_be_run_again():
    exp = experiment(recipe="examples/trial.py", best="min")
    for name, knob in (("A", 1), ("B", 2)):
        exp.variant(name, {"knob": knob}).twice(
            float(knob), float(knob), method_a="one way", method_b="another"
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
