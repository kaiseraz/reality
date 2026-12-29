"""A number computed from a part moves with it; a typed one does not."""

import json
import os

import pytest
from build123d import Box, Cylinder, Pos, Rot, export_step, fillet

from provebench.probe import _bored, _skin, probe

GET = """
import math
from build123d import import_step
part = import_step(INPUTS + "/p.step")
bench.add("p", part)
bore = min((f for f in bench.faces("p", "cylinder")), key=lambda f: f["radius"])
wall = max(f["radius"] for f in bench.faces("p", "cylinder")) - bore["radius"]
"""


def run(tmp_path, script, was, solid=None):
    d = tmp_path / "in"
    d.mkdir(exist_ok=True)
    path = str(d / "p.step")
    export_step(solid or Cylinder(20, 100) - Cylinder(17, 200), path)
    before = open(path, "rb").read()
    s = tmp_path / "s.py"
    s.write_text(GET + script, encoding="utf-8")
    got = probe(str(s), str(d), "p.step", was)
    assert open(path, "rb").read() == before
    return got


def test_a_number_from_the_part_moves_and_a_typed_one_does_not(tmp_path):
    got = run(tmp_path, """
bench.twice("area", "Bore", math.pi * bore["radius"]**2, math.pi * (2 * bore["radius"])**2 / 4, method_a="r", method_b="d")
bench.twice("typed", "Bore", 907.92, 907.92, method_a="a", method_b="b")
bench.twice("half", "Bore", math.pi * bore["radius"]**2, 907.92, method_a="r", method_b="typed", rel=1e-3)
""", {"area": {"a": 907.92, "b": 907.92}, "typed": {"a": 907.92, "b": 907.92}, "half": {"a": 907.9202768874502, "b": 907.92}})
    assert got["moved"] == ["area"] and got["still"] == ["half", "typed"] and got["tried"] >= 2


def test_a_pressure_margin_moves_though_it_does_not_change_with_size(tmp_path):
    got = run(tmp_path, """
m = 276 * wall / (5 * bore["radius"])
bench.twice("margin", "Hoop", m, m, method_a="a", method_b="b")
""", {"margin": {"a": 276 * 3 / 85, "b": 276 * 3 / 85}})
    assert got["moved"] == ["margin"]


def test_a_bore_named_by_its_radius_is_found_and_a_script_that_stops_says_why(tmp_path):
    named = """
f = bench.face("p", type="cylinder", near=[17, 0, 0], radius=17)
v = [r for r in bench.faces("p") if r["ref"] == f][0]["radius"]
bench.twice("r", "Bore", v, v, method_a="a", method_b="b")
"""
    assert run(tmp_path, named, {"r": {"a": 17, "b": 17}})["moved"] == ["r"]
    got = run(tmp_path, 'assert abs(bore["radius"] - 17) < 1e-6, "not my part"', {"r": {"a": 17, "b": 17}})
    assert got["moved"] == [] and got["tried"] == 0 and "not my part" in got["why"]


def test_a_plate_with_holes_gets_a_skin():
    plate = Box(60, 40, 6)
    for x in (-20, 0, 20):
        plate -= Pos(x, 0, 0) * Cylinder(3, 20)
    radii = {round(f.radius, 3) for f in _skin(plate).faces() if f.geom_type.name == "CYLINDER"}
    assert len(radii) == 1 and 2.9 < radii.pop() < 3


def test_holes_get_wider_and_pins_and_rounded_corners_stay():
    b = Box(60, 40, 10) - Pos(0, 0, 5) * Box(40, 20, 10)
    b = fillet([e for e in b.edges() if abs(abs(e.center().X) - 20) < 1e-6 and abs(abs(e.center().Y) - 10) < 1e-6 and e.length > 4], 3)
    b = b - Pos(25, 15, 0) * Cylinder(2, 30) - Pos(-25, 0, 0) * Rot(90, 0, 0) * Cylinder(1.5, 60) + Pos(0, 0, 8) * Cylinder(4, 8)
    radii = sorted({round(f.radius, 4) for f in _bored(b).faces() if f.geom_type.name == "CYLINDER"})
    assert radii == [1.515, 2.02, 3.0, 4.0]
    with pytest.raises(ValueError):
        _bored(Box(1, 1, 1))


SKETCH = {"title": "Dart", "slots": [
    {"id": "body", "shape": {"type": "cylinder", "d": 50, "h": 800, "bore": 48}, "max_mass_g": 400},
    {"id": "tip", "shape": {"type": "cone", "d1": 50, "d2": 0, "h": 200}, "at": [0, 0, 800], "max_mass_g": 100},
    {"id": "fin", "shape": {"type": "box", "size": [60, 3, 100]}, "at": [55, 0, 50], "ring": {"n": 3}, "max_mass_g": 20},
], "interfaces": []}


def test_a_sketch_in_numbers_and_what_is_reckoned_from_it(tmp_path):
    from provebench.probe import probe_sketch, sketch_in

    (tmp_path / "sketch.json").write_text(json.dumps(SKETCH), encoding="utf-8")
    got = sketch_in(str(tmp_path))
    assert got["mass_g"] == 560 and got["slots"]["fin"]["count"] == 3
    z = (400 * 400 + 100 * 850 + 60 * got["slots"]["fin"]["centers"][0][2]) / 560
    assert got["center"][2] == pytest.approx(z) and abs(got["center"][0]) < 1e-9
    assert got["slots"]["tip"]["boxes"][0][1][2] == pytest.approx(1000)
    s = tmp_path / "s.py"
    s.write_text("""
c = SKETCH["center"][2]
bench.twice("cg", "Centre of mass", c, c, method_a="a", method_b="b")
bench.twice("typed", "Stability", 1.45, 1.45, method_a="a", method_b="b")
r = SKETCH["slots"]["body"]["shape"]["d"] / SKETCH["slots"]["fin"]["at"][0]
bench.twice("ratio", "No unit", r, r, method_a="a", method_b="b")
""", encoding="utf-8")
    was = {"cg": {"a": got["center"][2], "b": got["center"][2]}, "typed": {"a": 1.45, "b": 1.45}, "ratio": {"a": 50 / 55, "b": 50 / 55}}
    out = probe_sketch(str(s), str(tmp_path), was)
    assert out["moved"] == ["cg", "ratio"] and out["still"] == ["typed"]
    assert json.loads((tmp_path / "sketch.json").read_text(encoding="utf-8")) == SKETCH
