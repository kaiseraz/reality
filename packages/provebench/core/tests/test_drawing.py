import os
import re
import runpy

import pytest
from build123d import Align, Box, Cylinder, Pos

from provebench import Bench
from provebench.drawing import Drawing, _tokens, fmt, text_width


def block():
    b = Bench("block")
    s = Box(40, 20, 10, align=(Align.CENTER, Align.CENTER, Align.MIN)) - Pos(8, 0, 0) * Cylinder(3, 30)
    b.add("block", s, material="steel")
    return b


def test_every_dimension_on_the_sheet_is_measured_twice(tmp_path):
    b = block()
    d = Drawing(b, "block", title="Block", number="B-1")
    front, top = d.view("front"), d.view("top")
    d.step("Size")
    d.length(front, "Width", axis="x", claim=40)
    d.length(front, "Height", axis="z", claim=10, side="left")
    d.step("Hole")
    hole = b.face("block", "cylinder", near=(8, 3, 5), radius=3)
    d.diameter(top, "Hole", hole, claim=6, thru=True, fcf=("pos", "Ø0.1{mmc}", "A"))
    d.datum(front, "A", b.face("block", "plane", near=(0, 0, 0)))
    d.mass()
    d.build()
    scene = b.save(str(tmp_path))
    dr = scene["drawing"]
    assert dr["steps"] == ["Views and section", "Sheet layout", "Size", "Hole"]
    assert [x["label"] for x in dr["dimensions"]] == ["Width", "Height", "Hole", "Mass"]
    ann = {a["id"]: a for a in scene["annotations"]}
    for x in dr["dimensions"]:
        a = ann[x["annotation"]]
        assert a["status"] == "verified" and a["on_model"] is False, a
    svg = open(tmp_path / "drawing.svg", encoding="utf-8").read()
    for x in dr["dimensions"][:3]:
        assert f'data-check="{x["check"]}" data-balloon="{x["n"]}"' in svg
    assert svg.count('class="pb-balloon"') == 3
    pdf = open(tmp_path / "drawing.pdf", "rb").read()
    assert pdf.startswith(b"%PDF-1.4") and b"/Helvetica" in pdf and pdf.rstrip().endswith(b"%%EOF")
    assert b"(BLOCK) Tj" in pdf and "Ø6 THRU".encode("cp1252") in pdf
    # The xref offsets point at the objects.
    xref = int(re.search(rb"startxref\n(\d+)", pdf).group(1))
    assert pdf[xref : xref + 4] == b"xref"


def test_a_wrong_number_on_the_sheet_is_caught(tmp_path):
    b = block()
    d = Drawing(b, "block", title="Block")
    front = d.view("front")
    d.length(front, "Width", axis="x", claim=42)
    d.build()
    scene = b.save(str(tmp_path))
    a = next(a for a in scene["annotations"] if a["label"] == "Width")
    assert a["status"] == "mismatch"
    assert scene["checks"]["summary"]["failed"] == 1


def test_a_section_must_cut_the_part():
    b = block()
    d = Drawing(b, "block", title="Block")
    d.view("front")
    d.section("s", "A", through=(0, 500, 0), normal=(0, -1, 0))
    with pytest.raises(ValueError, match="nothing to project"):
        d.build()


def test_sections_are_hatched_and_the_plane_is_shown(tmp_path):
    b = block()
    d = Drawing(b, "block", title="Block")
    top = d.view("top")
    d.section("s", "A", through=(0, 0, 5), normal=(0, -1, 0), on=top)
    d.build()
    b.save(str(tmp_path))
    svg = open(tmp_path / "drawing.svg", encoding="utf-8").read()
    assert 'fill="url(#pb-hatch)"' in svg and 'data-role="cutting-plane"' in svg and "SECTION A-A" in svg


def test_text_helpers():
    assert _tokens("{cbore} Ø11 {depth} 4") == [("sym", "cbore"), ("text", " Ø11 "), ("sym", "depth"), ("text", " 4")]
    assert _tokens("{x}") == [("text", "{"), ("text", "x}")]
    assert fmt(60.0) == "60" and fmt(6.6) == "6.6" and fmt(18, 2) == "18.00"
    assert text_width("M", 10) > text_width("i", 10) > 0


def test_the_bracket_example_draws_clean(tmp_path):
    b = Bench()
    root = os.path.join(os.path.dirname(__file__), "..", "..", "examples", "rear_bracket.py")
    runpy.run_path(root, init_globals={"bench": b})
    scene = b.save(str(tmp_path))
    assert scene["checks"]["summary"]["failed"] == 0
    dr = scene["drawing"]
    assert len(dr["steps"]) == 7 and len(dr["dimensions"]) >= 12 and dr["scale"] == "1.5:1"
    assert {f["file"] for f in scene["files"]["extra"]} == {"drawing.svg", "drawing.pdf"}


def test_the_pivot_bracket_draws_clean(tmp_path):
    """The busier part: about twenty numbers with tolerances, every one measured twice."""
    b = Bench()
    root = os.path.join(os.path.dirname(__file__), "..", "..", "examples", "pivot_bracket.py")
    runpy.run_path(root, init_globals={"bench": b})
    scene = b.save(str(tmp_path))
    assert scene["checks"]["summary"]["failed"] == 0
    dims = scene["drawing"]["dimensions"]
    assert len(dims) >= 20 and len(scene["drawing"]["steps"]) == 7
