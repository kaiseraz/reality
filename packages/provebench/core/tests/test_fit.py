"""Finished parts tried in their slots: what belongs there goes in, everything else is sent back with a reason."""

import copy
import json
import math
import os

import jsonschema
import pytest
from build123d import Box, Compound, Cylinder, Pos, export_step

from provebench.fit import fit, meets, placed, read_part
from provebench.sketch import SketchError, build, summary_of
from provebench.standard import circle_points

SCHEMA = json.load(open(os.path.join(os.path.dirname(__file__), "..", "..", "spec", "scene.schema.json"), encoding="utf-8"))

# A flange on a tube, twelve screws; three feet round the tube; a stud on top.
SKETCH = {
    "title": "Flange",
    "slots": [
        {"id": "flange", "name": "Flange", "shape": {"type": "cylinder", "d": 90, "h": 10, "bore": 40}, "at": [0, 0, 100],
         "material": "aluminium", "max_mass_g": 140},
        {"id": "tube", "name": "Tube", "shape": {"type": "cylinder", "d": 90, "h": 100, "bore": 40}, "material": "steel",
         "max_mass_g": 4000},
        {"id": "foot", "name": "Foot", "shape": {"type": "box", "size": [20, 10, 30]}, "at": [55, 0, 0], "ring": {"n": 3},
         "material": "steel", "max_mass_g": 50},
    ],
    "interfaces": [
        {"id": "screws", "kind": "bolts", "between": ["flange", "tube"], "at": [0, 0, 100], "d": 70, "count": 12, "size": "M5"},
        {"id": "feet", "kind": "weld", "between": ["foot", "tube"], "at": [45, 0, 15], "axis": [1, 0, 0], "ring": {"n": 3}},
    ],
}


def flange(holes=12, d=5.5, shift=0.0, r=45, h=10):
    body = Pos(0, 0, h / 2) * (Cylinder(r, h) - Cylinder(20, h))
    for k, (x, y, _) in enumerate(circle_points(70, 12)):
        if k < holes:
            body -= Pos(x + (shift if k == 0 else 0), y, h / 2) * Cylinder(d / 2, h * 2)
    return body


def bad(got):
    return {c["id"]: c["detail"] for c in got["checks"] if not c["ok"]}


def test_a_part_that_belongs_goes_in():
    got = fit(SKETCH, "flange", flange())
    assert got["ok"], bad(got)
    assert got["mass_g"] == pytest.approx(math.pi * ((45**2 - 20**2) - 12 * 2.75**2) * 10 * 2.7e-3, abs=0.01)
    assert [c["id"] for c in got["checks"]] == ["sound", "inside", "mass", "joint_screws"]


def test_a_missing_hole_one_beside_its_place_and_a_wrong_size_are_named():
    missing = bad(fit(SKETCH, "flange", flange(holes=11)))["joint_screws"]
    assert "11 of 12" in missing and "none at" in missing
    assert "2.0 mm off" in bad(fit(SKETCH, "flange", flange(shift=2)))["joint_screws"]
    assert "0 of 12" in bad(fit(SKETCH, "flange", flange(d=8.5)))["joint_screws"]
    pins = flange(holes=0)
    assert "0 of 12" in bad(fit(SKETCH, "flange", pins))["joint_screws"]


def test_what_sticks_out_and_what_is_too_heavy_is_sent_back():
    out = bad(fit(SKETCH, "flange", flange(h=13)))
    assert "3.0 mm" in out["inside"] and "mass" in out
    s = copy.deepcopy(SKETCH)
    s["slots"][0]["material"] = "steel"
    assert set(bad(fit(s, "flange", flange()))) == {"mass"}
    s["slots"][0]["material"] = "unobtainium"
    assert "density" in bad(fit(s, "flange", flange()))["mass"]
    s["slots"][0]["density_g_cm3"] = 2.0
    assert fit(s, "flange", flange())["ok"]


def test_a_part_drawn_at_its_place_in_the_whole_is_told_so():
    assert "from z = 0" in bad(fit(SKETCH, "flange", Pos(0, 0, 100) * flange()))["inside"]


def test_copies_are_one_part_and_have_to_touch_what_they_are_welded_to():
    foot = Pos(0, 0, 15) * Box(20, 10, 30)
    assert fit(SKETCH, "foot", foot)["ok"], bad(fit(SKETCH, "foot", foot))
    short = Pos(4, 0, 15) * Box(12, 10, 30)
    assert "misses it by 8.0 mm" in bad(fit(SKETCH, "foot", short))["joint_feet"]


def test_a_thread_is_a_hole_or_a_stud_on_its_axis():
    s = {"title": "Eye", "slots": [
        {"id": "plate", "name": "Plate", "shape": {"type": "box", "size": [40, 40, 10]}, "material": "steel", "max_mass_g": 200},
        {"id": "eye", "name": "Eye", "shape": {"type": "cylinder", "d": 20, "h": 20}, "at": [0, 0, 10], "material": "steel", "max_mass_g": 60}],
        "interfaces": [{"id": "t", "kind": "thread", "between": ["plate", "eye"], "at": [0, 0, 10], "size": "M8"}]}
    plate = Pos(0, 0, 5) * Box(40, 40, 10)
    assert "joint_t" in bad(fit(s, "plate", plate))
    assert fit(s, "plate", plate - Pos(0, 0, 5) * Cylinder(3.4, 10))["ok"]
    assert fit(s, "eye", Pos(0, 0, 10) * Cylinder(4, 20))["ok"]


def test_a_part_of_several_solids_is_read_from_its_file(tmp_path):
    two = Compound(children=[Pos(0, 0, 5) * Box(20, 10, 10), Pos(0, 0, 20) * Box(20, 10, 20)])
    path = str(tmp_path / "foot.step")
    export_step(two, path)
    got = fit(SKETCH, "foot", read_part(path))
    assert got["ok"], bad(got)
    (tmp_path / "x.step").write_text("nothing")
    with pytest.raises(SketchError):
        read_part(str(tmp_path / "x.step"))


def test_the_sketch_shows_and_weighs_the_real_parts(tmp_path):
    s = copy.deepcopy(SKETCH)
    s["slots"][0]["state"] = "real"
    s["slots"][2]["state"] = "real"
    before = summary_of(build(SKETCH).save(str(tmp_path / "a")))
    scene = build(s, {"flange": flange(), "foot": Pos(0, 0, 15) * Box(20, 10, 30)}).save(str(tmp_path / "b"))
    jsonschema.validate(scene, SCHEMA)
    after = summary_of(scene)
    assert after["checks_failed"] == 0, after["failed"]
    assert after["mass_g"] == before["mass_g"]
    assert scene["sketch"]["mass_g"] == pytest.approx(before["mass_g"] - (140 - 130.14) - 3 * (50 - 47.1), abs=0.6)
    parts = {p["id"]: p for p in scene["parts"]}
    assert parts["flange"]["material"] == "aluminium" and parts["foot-2"]["material"] == "steel"


def test_two_holes_that_only_just_touch_are_named_with_their_place():
    body = Pos(0, 0, 5) * Box(80, 40, 10) - Pos(-10, 0, 5) * Cylinder(10, 20) - Pos(10, 0, 5) * Cylinder(10, 20)
    s = {"title": "Plate", "slots": [{"id": "p", "name": "Plate", "shape": {"type": "box", "size": [80, 40, 10]},
                                      "material": "steel", "max_mass_g": 300}], "interfaces": []}
    assert "[0.0, 0.0," in bad(fit(s, "p", body))["sound"]
    assert fit(s, "p", Pos(0, 0, 5) * Box(80, 40, 10))["ok"]


def test_a_part_of_solids_that_lie_on_each_other_goes_in(tmp_path):
    s = copy.deepcopy(SKETCH)
    two = Compound(children=[Pos(0, 0, 5) * Box(20, 10, 10), Pos(0, 0, 20) * Box(20, 10, 20)])
    assert fit(s, "foot", two)["ok"], bad(fit(s, "foot", two))
    got = summary_of(build(s, {"foot": two}).save(str(tmp_path / "c")))
    assert got["checks_failed"] == 0, got["failed"]


def test_a_file_counts_as_on_the_bench_only_when_its_part_lies_there(tmp_path):
    from provebench.bench import Bench
    from provebench.fit import on_bench

    path = str(tmp_path / "f.step")
    export_step(flange(), path)
    files = [{"name": "f.step", "text": open(path, encoding="utf-8").read()}, {"name": "note.txt", "text": "x"}]
    b = Bench("With it")
    b.add("f", Pos(5, 0, 300) * read_part(path))
    assert on_bench(b.save(str(tmp_path / "a")), files) == ["f.step"]
    b = Bench("Another")
    b.add("f", flange(holes=11))
    assert on_bench(b.save(str(tmp_path / "b")), files) == []


# A printed case with four posts for its board and an opening for the plug; the board with a header through it.
POSTS = [(21, 11), (-21, 11), (21, -11), (-21, -11)]
BOX = {
    "title": "Box",
    "slots": [
        {"id": "case", "name": "Case", "material": "abs", "max_mass_g": 40,
         "shape": {"type": "box", "size": [56, 36, 18], "wall": 2,
                   "add": [{"type": "cylinder", "d": 6, "h": 5, "at": [x, y, 1]} for x, y in POSTS],
                   "cut": [{"type": "box", "size": [4, 12, 7], "at": [-27, 0, 6]}]}},
        {"id": "board", "name": "Board", "density_g_cm3": 2, "max_mass_g": 20, "at": [0, 0, 6],
         "shape": {"type": "plate", "outline": [[-25, -15], [25, -15], [25, 15], [-25, 15]], "h": 1.6,
                   "add": [{"type": "box", "size": [50, 14, 9], "at": [0, 0, 1.6]}, {"type": "box", "size": [4, 10, 3], "at": [10, 0, -3]}]}},
    ],
    "interfaces": [{"id": "screws", "kind": "bolts", "between": ["case", "board"], "at": [0, 0, 6], "points": [list(p) for p in POSTS], "size": "M2.5"}],
}


def case(opening=True, bore=1.05):
    body = Pos(0, 0, 9) * Box(56, 36, 18) - Pos(0, 0, 11) * Box(52, 32, 18)
    for x, y in POSTS:
        body = body + Pos(x, y, 3.5) * Cylinder(3, 5) - Pos(x, y, 4.5) * Cylinder(bore, 3)
    return body - Pos(-27, 0, 9.5) * Box(4, 12, 7) if opening else body


def board(shift=0.0):
    """As a layout program leaves it: about a corner of its page, y downwards, a header through it."""
    body = Pos(0, 0, 0.8) * Box(50, 30, 1.6)
    for k, (x, y) in enumerate(POSTS):
        body -= Pos(x + shift * (k == 0), y, 0.8) * Cylinder(1.35, 3)
    # The model of a bought plug, two of whose blocks meet in one edge.
    plug = Pos(-20, 0, 3) * Box(4, 4, 2) + Pos(-16, 4, 3) * Box(4, 4, 2)
    return Pos(125, -115, 0) * Compound(children=[*body.solids(), *plug.solids(), *(Pos(10, 0, 3) * Box(2, 8, 11)).solids()])


def test_a_space_with_posts_and_an_opening_is_drawn_and_kept():
    got = summary_of(_scene(BOX))
    assert got["checks_failed"] == 0, got["failed"]
    assert fit(BOX, "case", case())["ok"], bad(fit(BOX, "case", case()))
    shut = bad(fit(BOX, "case", case(opening=False)))["inside"]
    assert "cut out of it" in shut and "2.0 × 12.0 × 7.0 mm" in shut, shut
    assert "short" not in shut and "44.0 of 56.0 mm along x" in fit(BOX, "case", case() & Pos(0, 0, 9) * Box(44, 40, 20))["checks"][1]["detail"]
    s = copy.deepcopy(BOX)
    s["slots"][0]["shape"]["add"][0]["at"] = [100, 0, 0]
    with pytest.raises(SketchError, match="2 pieces"):
        build(s)
    s["slots"][0]["shape"]["add"] = [{"type": "box", "size": [5, 5, 5], "add": [{"type": "box", "size": [1, 1, 1]}]}]
    with pytest.raises(SketchError, match="plain shape"):
        build(s)


def _scene(sketch, real=None):
    import tempfile

    with tempfile.TemporaryDirectory() as d:
        return build(sketch, real).save(d)


def test_a_board_goes_in_as_its_program_drew_it():
    lost = bad(fit(BOX, "board", board()))
    assert '"at": [-125.0, 115.0' in lost["inside"], lost
    there = placed(board(), {"at": [-125, 115, 0]})
    assert fit(BOX, "board", there)["ok"], bad(fit(BOX, "board", there))
    off = bad(fit(BOX, "board", placed(board(1), {"at": [-125, 115, 0]})))
    assert list(off) == ["joint_screws"] and "1.0 mm off" in off["joint_screws"]
    after = summary_of(_scene(BOX, {"board": there, "case": case()}))
    assert after["checks_failed"] == 0, after["failed"]
    with pytest.raises(SketchError):
        placed(board(), {"by": 3})


SERVO = {"title": "Servo", "slots": [
    {"id": "servo", "name": "Servo", "shape": {"type": "box", "size": [40, 20, 40]}, "material": "steel", "max_mass_g": 400},
    {"id": "horn", "name": "Horn", "shape": {"type": "cylinder", "d": 24, "h": 5}, "at": [10, 0, 40], "material": "aluminium", "max_mass_g": 10},
    {"id": "board", "name": "Board", "shape": {"type": "box", "size": [30, 30, 20]}, "at": [0, 60, 0], "material": "fr4", "max_mass_g": 40}],
    "interfaces": [
        {"id": "axle", "kind": "thread", "between": ["servo", "horn"], "at": [10, 0, 40]},
        {"id": "wire", "kind": "cable", "between": ["servo", "board"], "at": [0, 10, 10], "to": [0, 45, 15]}]}


def test_parts_that_meet_round_a_hole_meet_at_its_rim():
    horn = Pos(0, 0, 2.5) * (Cylinder(12, 5) - Cylinder(1.25, 5))
    assert fit(SERVO, "horn", horn)["ok"], bad(fit(SERVO, "horn", horn))
    assert fit(SERVO, "horn", Pos(0, 0, 2.5) * Cylinder(12, 5))["ok"]
    servo = Pos(0, 0, 20) * Box(40, 20, 40)
    assert fit(SERVO, "servo", servo - Pos(10, 0, 38) * Cylinder(1.25, 6))["ok"]
    # Too low to reach it, with the hole or without; a pin that ends below it; a ring round nothing.
    for body in (Pos(0, 0, 3.5) * (Cylinder(12, 3) - Cylinder(1.25, 3)),
                 Pos(0, 0, 3.5) * Cylinder(12, 3),
                 Pos(0, 0, 3.5) * Cylinder(3, 3),
                 Pos(0, 0, 2.5) * (Cylinder(12, 5) - Cylinder(10, 5))):
        assert "joint_axle" in bad(fit(SERVO, "horn", body))


def test_a_cable_gives_a_little_and_no_more():
    low = fit(SERVO, "board", Pos(0, 0, 4) * Box(30, 30, 8))
    assert low["ok"], bad(low)
    assert "7.0 mm from the part" in next(c["detail"] for c in low["checks"] if c["id"] == "joint_wire")
    assert "joint_wire" in bad(fit(SERVO, "board", Pos(0, 0, 1) * Box(30, 30, 2)))


def test_where_a_part_meets_its_neighbours_is_said_in_its_own_frame():
    got = meets(SERVO)
    assert got["horn"] == [{"id": "axle", "at": [[0, 0, 0]]}]
    assert got["board"] == [{"id": "wire", "at": [[0, -15, 15]]}]
    flange_ = meets(SKETCH)["flange"][0]
    assert len(flange_["holes"]) == 12 and flange_["holes"][0] == [35, 0, 0] and flange_["along"] == [0, 0, 1]
    # Of a slot with three copies, the one place each of them has.
    assert meets(SKETCH)["foot"] == [{"id": "feet", "at": [[-10, 0, 15]]}]


# ── can it really be screwed on ──────────────────────────────────────────────


PLATES = {"title": "Plates", "slots": [
    {"id": "base", "name": "Base", "shape": {"type": "box", "size": [60, 40, 10]}, "material": "pla", "max_mass_g": 50},
    {"id": "lid", "name": "Lid", "shape": {"type": "box", "size": [60, 40, 10]}, "at": [0, 0, 10], "material": "pla", "max_mass_g": 50},
], "interfaces": [{"id": "s", "kind": "bolts", "between": ["base", "lid"], "at": [0, 0, 10], "points": [[28, 0], [-20, 0]], "size": "M3"}]}


def _block(x, z=0.0, h=10.0):
    body = Pos(0, 0, 5) * Box(60, 40, 10)
    for at in (x, -20):
        body -= Pos(at, 0, z + h / 2) * Cylinder(1.7, h)
    return body


def test_a_hole_that_breaks_out_of_the_edge_holds_nothing():
    why = bad(fit(PLATES, "base", _block(28)))["joint_s"]
    assert "breaks out of an edge" in why
    sketch = copy.deepcopy(PLATES)
    sketch["interfaces"][0]["points"][0] = [26, 0]
    assert "joint_s" not in bad(fit(sketch, "base", _block(26)))


def test_a_screw_needs_a_way_in(tmp_path):
    sketch = copy.deepcopy(PLATES)
    sketch["interfaces"][0]["points"][0] = [20, 0]
    of = lambda base, lid: next(c for c in build(sketch, {"base": base, "lid": lid}).save(str(tmp_path))["checks"]["items"]  # noqa: E731
                                if c["id"] == "joint_s")
    assert of(_block(20, 2, 8), _block(20))["ok"]
    shut = of(_block(20, 2, 8), _block(20, 0, 8))
    assert not shut["ok"] and "cannot be put in" in shut["detail"]
