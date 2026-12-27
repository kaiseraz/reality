"""The package of a finished sketch: the order it goes together in, and what the person gets."""

import copy
import csv
import json
import os
import zipfile

import jsonschema
import numpy as np
import pytest
from build123d import Box, Cylinder, Pos

from provebench.bench import Bench
from provebench.fit import read_part
from provebench.package import order_of, package
from provebench.sketch import SketchError

HERE = os.path.dirname(__file__)
SCHEMA = json.load(open(os.path.join(HERE, "..", "..", "spec", "scene.schema.json"), encoding="utf-8"))

SKETCH = {
    "title": "Sensor in a case",
    "slots": [
        {"id": "unit", "name": "Unit"},
        {"id": "case", "in": "unit", "name": "Gehäuse", "shape": {"type": "box", "size": [60, 40, 20], "wall": 2},
         "material": "aluminium", "max_mass_g": 60},
        {"id": "lid", "in": "unit", "name": "Lid", "shape": {"type": "box", "size": [60, 40, 3]}, "at": [0, 0, 20],
         "material": "aluminium", "max_mass_g": 25},
        {"id": "board", "in": "unit", "name": "Board", "shape": {"type": "box", "size": [56, 36, 1.6]}, "at": [0, 0, 2],
         "material": "FR4 with parts", "density_g_cm3": 2.5, "max_mass_g": 10},
        {"id": "foot", "name": "Foot", "shape": {"type": "cylinder", "d": 6, "h": 5}, "at": [20, 10, -5], "material": "aluminium", "max_mass_g": 1},
    ],
    "interfaces": [
        {"id": "lid_glue", "kind": "glue", "between": ["case", "lid"], "at": [0, 0, 20],
         "points": [[29, 19], [-29, 19], [29, -19], [-29, -19]]},
        {"id": "board_glue", "kind": "glue", "between": ["case", "board"], "at": [0, 0, 2],
         "points": [[20, 10], [-20, -10]]},
        {"id": "foot_glue", "kind": "glue", "between": ["case", "foot"], "at": [20, 10, 0]},
    ],
}


def real():
    low = Pos(0, 0, 10)
    return {
        "case": low * Box(60, 40, 20) - Pos(0, 0, 11) * Box(56, 36, 18),
        "lid": Pos(0, 0, 1.5) * Box(60, 40, 3),
        "board": Pos(0, 0, 0.8) * Box(55, 35, 1.6),
        "foot": Pos(0, 0, 2.5) * Cylinder(3, 5),
    }


def box(lo, hi):
    return np.array(lo, float), np.array(hi, float)


def test_what_ends_up_inside_goes_on_before_what_closes_over_it():
    boxes = {"case": box([0, 0, 0], [60, 40, 20]), "lid": box([0, 0, 20], [60, 40, 23]), "board": box([2, 2, 2], [58, 38, 4])}
    order = order_of(["case", "lid", "board"], [("case", "lid"), ("case", "board")], boxes, {"case": 9})
    assert order == ["case", "board", "lid"]


def test_two_halves_close_only_once_what_they_hold_is_there():
    boxes = {"base": box([-5, -5, 0], [5, 5, 2]), "left": box([-5, -5, 2], [0, 5, 20]), "right": box([0, -5, 2], [5, 5, 20]),
             "load": box([-3, -3, 2], [3, 3, 12])}
    order = order_of(["base", "left", "right", "load"], [("base", "left"), ("base", "right"), ("base", "load")], boxes, {})
    assert order[0] == "base" and order.index("load") < max(order.index("left"), order.index("right"))


def test_an_island_and_a_ring_of_equals_still_get_an_order():
    boxes = {x: box([k, 0, 0], [k + 1, 1, 1]) for k, x in enumerate("abc")}
    assert sorted(order_of(list("abc"), [("a", "b")], boxes, {})) == ["a", "b", "c"]
    assert order_of(["a"], [], boxes, {}) == ["a"]
    # Built four times, the arms are not what everything else starts from.
    joined = [("arm", "hub"), ("arm", "top"), ("arm", "motor")]
    frame = {x: box([0, 0, k], [9, 9, k + 1]) for k, x in enumerate(["hub", "arm", "top", "motor"])}
    assert order_of(["arm", "hub", "top", "motor"], joined, frame, {}, {"arm", "motor"})[0] in ("hub", "top")


def test_the_package_of_a_finished_thing(tmp_path):
    out = str(tmp_path)
    told = package(SKETCH, real(), out)
    assert told["failed"] == []
    assert (told["parts"], told["kinds"]) == (4, 4)
    assert {"buildplan.pdf", "parts-list.csv", "model.step", "parts.zip", "scene.json", "model.glb"} <= set(os.listdir(out))
    assert not [f for f in os.listdir(out) if f.endswith(".svg")]
    scene = json.load(open(os.path.join(out, "scene.json"), encoding="utf-8"))
    jsonschema.validate(scene, SCHEMA)
    # The board goes in before the lid closes; the foot joins the finished unit.
    steps = [s["parts"] for s in told["order"]]
    assert steps.index(["board"]) < steps.index(["lid"])
    assert told["order"][-1]["parts"] == ["foot"] and told["order"][-1]["joins"] == ["unit"]
    # A part of its own density counts, and is listed under the name the sketch gave it.
    rows = list(csv.reader(open(os.path.join(out, "parts-list.csv"), encoding="utf-8")))
    assert any("FR4 with parts" in c for r in rows for c in r)
    assert told["mass_g"] == pytest.approx(55 * 35 * 1.6 / 1000 * 2.5 + (60 * 40 * 20 - 56 * 36 * 18 + 60 * 40 * 3 + np.pi * 9 * 5) / 1000 * 2.7, rel=2e-2)
    with zipfile.ZipFile(os.path.join(out, "parts.zip")) as z:
        names = z.namelist()
        assert "step/case-Gehaeuse.step" in names and "stl/lid.stl" in names and len(names) == 8
        z.extract("step/board.step", out)
    again = read_part(os.path.join(out, "step", "board.step"))
    assert abs(again.volume - 55 * 35 * 1.6) < 1e-3


def test_nothing_is_packed_while_a_slot_is_only_a_sketch(tmp_path):
    some = real()
    del some["lid"]
    with pytest.raises(SketchError):
        package(copy.deepcopy(SKETCH), some, str(tmp_path))
    assert os.listdir(str(tmp_path)) == []


def test_a_part_weighs_what_its_own_density_says(tmp_path):
    b = Bench("Own density")
    b.add("motor", Pos(0, 0, 5) * Cylinder(10, 10), density=5.0, made_of="bought motor")
    a = b.annotate("Mass", "mass", "motor")
    scene = b.save(str(tmp_path))
    jsonschema.validate(scene, SCHEMA)
    assert scene["checks"]["summary"]["failed"] == 0
    assert scene["parts"][0]["mass_g"] == pytest.approx(np.pi * 100 * 10 / 1000 * 5, rel=1e-3)
    assert scene["parts"][0]["made_of"] == "bought motor"
    assert a.kernel == pytest.approx(scene["parts"][0]["mass_g"], rel=1e-3)
    with pytest.raises(ValueError):
        b.add("wrong", Box(1, 1, 1), density=-1)
