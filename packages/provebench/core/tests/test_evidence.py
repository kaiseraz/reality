"""Where a number came from: citations that can be followed, files that can be checked."""

import hashlib

import pytest

from provebench import Bench
from provebench.evidence import Source, as_source, source, table
from provebench.experiment import Experiment

ROWS = (
    "variant,value,err,kind,source,year,page\n"
    'nickel,2.48,0.02,literature,"CRC Handbook, 97th ed.",2016,"metallic radii"\n'
    'copper,2.56,0.02,literature,"CRC Handbook, 97th ed.",2016,"metallic radii"\n'
)


def write(tmp_path, name, text):
    p = tmp_path / name
    p.write_text(text, encoding="utf-8")
    return str(p)


def test_a_published_value_needs_a_year_and_something_to_look_it_up_by():
    s = source("C. Kittel, Solid State Physics, 8th ed.", year=2005, page="chapter 1")
    assert "2005" in s.text and "chapter 1" in s.text
    with pytest.raises(ValueError):
        source("everybody knows this")
    with pytest.raises(ValueError):
        source("C. Kittel, Solid State Physics", year=2005)
    with pytest.raises(ValueError):
        source("", year=2005, doi="10.1/x")
    with pytest.raises(ValueError):  # a shelf is not a locator
        source("C. Kittel", year=2005, shelf="third from the left")


def test_a_measurement_says_what_measured_it_and_when():
    s = source("our own rig", kind="measurement", instrument="a dial gauge", when="2026-11-02")
    assert s.kind == "measurement" and "dial gauge" in s.text
    with pytest.raises(ValueError):
        source("our own rig", kind="measurement", instrument="a dial gauge")
    with pytest.raises(ValueError):
        Source("x", kind="hearsay")


def test_a_source_survives_being_written_down_and_read_back():
    s = source("A. Author, Journal of Things", year=2019, doi="10.1000/x")
    again = as_source(s.as_dict())
    assert again.text == s.text and again.year == 2019


def test_a_table_is_read_twice_and_carries_its_digest(tmp_path):
    path = write(tmp_path, "refs.csv", "# a note about the file\n" + ROWS)
    t = table(path)
    assert len(t) == 2
    assert t.columns == ["variant", "value", "err", "kind", "source", "year", "page"]
    assert t.parsed_twice is True
    assert t.digest == hashlib.sha256(open(path, "rb").read()).hexdigest()
    assert t.comments == ["a note about the file"]
    assert t.numbers("value") == [2.48, 2.56]
    assert t.numbers("value", where={"variant": "copper"}) == [2.56]
    with pytest.raises(KeyError):
        t.column("nothing")
    bench = Bench("T")
    p = t.note_on(bench, "refs")
    assert p["sha256"] == t.digest and p["rows"] == 2
    assert next(n for n in bench.notes if n["id"] == "refs_file_read_twice")["ok"] is True
    assert bench.extras["evidence"]["files"][0]["file"] == "refs.csv"


def test_quoted_commas_read_the_same_way_by_both_parsers(tmp_path):
    t = table(write(tmp_path, "q.csv", 'a,b\n"one, two","he said ""hi"""\n'))
    assert t.parsed_twice is True
    assert t.rows == [{"a": "one, two", "b": 'he said "hi"'}]


def test_json_tables_are_read_too(tmp_path):
    t = table(write(tmp_path, "r.json", '[{"variant": "nickel", "value": 2.48}]'))
    assert t.rows[0]["variant"] == "nickel" and t.numbers("value") == [2.48]


def test_a_missing_file_says_so(tmp_path):
    with pytest.raises(FileNotFoundError):
        table(str(tmp_path / "not_here.csv"))


def experiment(bench):
    return Experiment(
        bench,
        "e",
        question="Which packs closest?",
        hypothesis="Nickel does",
        measures="spacing",
        unit="Å",
        best="min",
    )


def test_references_come_out_of_the_file_row_by_row(tmp_path):
    bench = Bench("T")
    exp = experiment(bench)
    for name, d in (("nickel", 2.4919), ("copper", 2.5538)):
        exp.variant(name).twice(
            d, d, method_a="weighed", method_b="diffracted",
            model_a="bulk density", model_b="X-ray diffraction", err=0.002,
        )
    used = exp.references_from(table(write(tmp_path, "refs.csv", ROWS)))
    assert used == 2
    result = exp.conclude()
    assert [v["status"] for v in result["variants"]] == ["known", "known"]
    assert result["independent"] is True
    assert result["evidence"][0]["rows"] == 2
    ref = result["variants"][0]["compared"][0]
    assert ref["cite"]["year"] == 2016 and "metallic radii" in ref["source"]
    assert next(n for n in bench.notes if n["id"] == "e_references_cover")["ok"] is True


def test_a_row_without_a_source_is_refused_by_name(tmp_path):
    bench = Bench("T")
    exp = experiment(bench)
    exp.variant("nickel").twice(2.49, 2.49, method_a="a", method_b="b", model_a="x", model_b="y")
    bad = write(tmp_path, "bad.csv", "variant,value\nnickel,2.48\n")
    with pytest.raises(ValueError, match="no source"):
        exp.references_from(table(bad))
    worse = write(tmp_path, "worse.csv", 'variant,value,source\nnickel,2.48,"a book"\n')
    with pytest.raises(ValueError, match="nickel"):
        exp.references_from(table(worse))


def test_measured_points_can_come_out_of_a_file(tmp_path):
    bench = Bench("T")
    exp = experiment(bench)
    v = exp.variant("nickel")
    v.twice(2.49, 2.49, method_a="a", method_b="b", model_a="x", model_b="y", err=0.01)
    rig = source("the shop rig", kind="measurement", instrument="a dial gauge", when="2026-11-02")
    path = write(tmp_path, "runs.csv", "variant,d\nnickel,2.48\nnickel,2.50\nnickel,2.49\ncopper,3.0\n")
    v.measured_from(table(path, source=rig), "d")
    ref = v.refs[0]
    assert ref["kind"] == "measurement" and ref["n"] == 3
    assert ref["value"] == pytest.approx(2.49)
    assert "dial gauge" in ref["source"]
    with pytest.raises(ValueError):  # a file with no source cannot stand in for one
        v.measured_from(table(path), "d", where={"variant": "copper"})


def test_a_file_may_carry_its_own_data_columns_too(tmp_path):
    bench = Bench("T")
    exp = experiment(bench)
    exp.variant("nickel").twice(
        2.48, 2.48, method_a="a", method_b="b", model_a="x", model_b="y", err=0.02
    )
    path = write(
        tmp_path,
        "refs.csv",
        "variant,value,err,kind,source,year,page,temperature_K,measured_on\n"
        'nickel,2.48,0.02,literature,"CRC Handbook, 97th ed.",2016,"metallic radii",293,a goniometer\n',
    )
    assert exp.references_from(table(path)) == 1
    assert "metallic radii" in exp.variants[0].refs[0]["source"]
    assert "293" not in exp.variants[0].refs[0]["source"]


def test_a_number_out_of_a_program_has_to_say_which_program():
    s = source(
        "GPAW run of fcc copper",
        kind="computation",
        program="GPAW with PBE",
        version="22.8.0",
        settings="plane waves to 400 eV, 8^3 k-points",
    )
    assert s.kind == "computation"
    assert "22.8.0" in s.text
    with pytest.raises(ValueError, match="run it again"):
        source("GPAW run of fcc copper", kind="computation", program="GPAW with PBE")


def test_a_computed_value_is_not_a_published_one(tmp_path):
    bench = Bench("T")
    exp = experiment(bench)
    v = exp.variant("copper")
    v.twice(2.5746, 2.5562, method_a="a", method_b="b", model_a="DFT", model_b="X-ray", err=0.001)
    v.computed_elsewhere(
        2.5742,
        err=0.0005,
        source={
            "cite": "the same solver on a coarser grid",
            "kind": "computation",
            "program": "GPAW with PBE",
            "version": "22.8.0",
            "settings": "plane waves to 340 eV, 6^3 k-points",
        },
    )
    out = exp.conclude()
    row = out["variants"][0]
    # Another program agreeing is said out loud, and it is not the world agreeing.
    assert row["status"] != "known"
    assert "not the world agreeing" in row["why"]
    with pytest.raises(ValueError, match="which program"):
        v.computed_elsewhere(2.57, source={"cite": "somebody's spreadsheet", "year": 2024, "page": "3"})


def test_a_closed_form_has_to_name_its_theory_and_what_it_assumes():
    with pytest.raises(ValueError, match="closed form"):
        source("FL³/3EI", kind="analytic", theory="Euler-Bernoulli beam theory")
    got = source(
        "FL³/3EI",
        kind="analytic",
        theory="Euler-Bernoulli beam theory",
        assumptions="slender, no shear",
    )
    assert got.kind == "analytic"
    assert "theory: Euler-Bernoulli beam theory" in got.text
    assert "assumptions: slender, no shear" in got.text
