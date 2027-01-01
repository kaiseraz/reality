"""A sketch: slots, the interfaces between them, and what the bench finds wrong with one."""

import copy
import importlib.util
import json
import os

import jsonschema
import pytest

from provebench.sketch import SketchError, build, summary_of

HERE = os.path.dirname(__file__)
SCHEMA = json.load(open(os.path.join(HERE, "..", "..", "spec", "scene.schema.json"), encoding="utf-8"))

CASE = {
    "title": "Sensor in a case",
    "slots": [
        {"id": "case", "name": "Case", "shape": {"type": "box", "size": [60, 40, 20], "wall": 2}, "max_mass_g": 40},
        {"id": "lid", "name": "Lid", "shape": {"type": "box", "size": [60, 40, 3]}, "at": [0, 0, 20], "max_mass_g": 12},
        {"id": "board", "name": "Board", "shape": {"type": "box", "size": [56, 36, 1.6]}, "at": [0, 0, 2], "max_mass_g": 10},
    ],
    "interfaces": [
        {"id": "lid_glue", "kind": "glue", "between": ["case", "lid"], "at": [0, 0, 20],
         "points": [[29, 19], [-29, 19], [29, -19], [-29, -19]]},
        {"id": "board_glue", "kind": "glue", "between": ["case", "board"], "at": [0, 0, 2],
         "points": [[20, 10], [-20, -10]]},
    ],
}


def case(**slots):
    s = copy.deepcopy(CASE)
    for x in s["slots"]:
        x.update(slots.get(x["id"], {}))
    return s


def failed(scene):
    return {c["id"] for c in scene["checks"]["items"] if not c["ok"]}


def test_a_sketch_that_holds_together_passes_and_fits_the_schema(tmp_path):
    scene = build(CASE).save(str(tmp_path))
    jsonschema.validate(scene, SCHEMA)
    said = summary_of(scene)
    assert failed(scene) == set() and said["checks_failed"] == 0
    assert (said["slots"], said["interfaces"], said["mass_g"]) == (3, 2, 62)
    assert said["size_mm"] == [60, 40, 23]
    assert all(s["state"] == "sketch" for s in scene["sketch"]["slots"])


def test_slots_that_share_space_are_found(tmp_path):
    scene = build(case(board={"shape": {"type": "box", "size": [58, 36, 1.6]}})).save(str(tmp_path))
    assert scene["checks"]["summary"]["failed"] >= 1
    assert any("board" in json.dumps(c).lower() for c in scene["checks"]["items"] if not c["ok"])


def test_an_interface_needs_both_of_its_sides(tmp_path):
    scene = build(case(lid={"at": [0, 0, 24]})).save(str(tmp_path))
    assert "joint_lid_glue" in failed(scene) and "joint_board_glue" not in failed(scene)


def test_a_slot_nothing_holds_is_found(tmp_path):
    s = case()
    s["interfaces"] = s["interfaces"][:1]
    assert {"held", "together"} <= failed(build(s).save(str(tmp_path)))


def test_a_mass_no_metal_reaches_and_a_missing_one_are_found(tmp_path):
    assert "masses" in failed(build(case(lid={"max_mass_g": 5000})).save(str(tmp_path / "a")))
    assert "masses" in failed(build(case(lid={"max_mass_g": None})).save(str(tmp_path / "b")))


def test_limits_hold_for_the_whole(tmp_path):
    s = case()
    s["limits"] = {"mass_g": 50, "size_mm": [60, 40, 22]}
    assert failed(build(s).save(str(tmp_path))) == {"limit_mass", "limit_size"}


def test_a_divided_slot_holds_the_ones_inside(tmp_path):
    def inside(z):
        s = case()
        s["slots"] += [{"id": "stack", "name": "Stack", "shape": {"type": "box", "size": [20, 20, 10]}, "at": [0, 0, 3.6]},
                       {"id": "cell", "name": "Cell", "in": "stack", "shape": {"type": "box", "size": [18, 18, 6]},
                        "at": [0, 0, z], "max_mass_g": 5}]
        s["interfaces"].append({"id": "cell_glue", "kind": "glue", "between": ["cell", "board"], "at": [0, 0, 3.6],
                                "points": [[5, 5], [-5, -5]]})
        return s
    assert failed(build(inside(3.6)).save(str(tmp_path / "in"))) == set()
    assert "space_stack" in failed(build(inside(9.6)).save(str(tmp_path / "out")))


def test_what_cannot_be_read_is_said_plainly():
    for change, says in [({"shape": {"type": "blob"}}, "type"), ({"shape": None}, "shape"), ({"in": "nowhere"}, "nowhere")]:
        with pytest.raises(SketchError, match=says):
            build(case(lid=change))
    s = case()
    s["interfaces"][0]["between"] = ["case", "roof"]
    with pytest.raises(SketchError, match="roof"):
        build(s)


def test_the_rocket_of_the_examples_holds(tmp_path):
    path = os.path.join(HERE, "..", "..", "examples", "rocket_sketch.py")
    spec = importlib.util.spec_from_file_location("rocket_sketch", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    scene = build(mod.SKETCH).save(str(tmp_path))
    said = summary_of(scene)
    assert said["checks_failed"] == 0, said["failed"]
    assert said["slots"] >= 24 and said["solids"] > said["slots"]
    # Copies share one mesh, and every one has its own place.
    k = scene["sketch"]
    assert len(k["place"]) == said["solids"] and len(k["meshes"]) == said["slots"]


# ── what one screw holds ─────────────────────────────────────────────────────


def _locked(tmp_path, screws, more=(), lid=None):
    """Two plates on each other, with these screws between them."""
    s = {"title": "Plates", "slots": [
        {"id": "base", "name": "Base", "shape": {"type": "box", "size": [60, 40, 5]}, "max_mass_g": 50},
        {"id": "lid", "name": "Lid", "shape": lid or {"type": "box", "size": [60, 40, 5]}, "at": [0, 0, 5], "max_mass_g": 50},
    ], "interfaces": [{"id": "s", "kind": "bolts", "between": ["base", "lid"], "at": [0, 0, 5], "size": "M3", **screws}, *more]}
    c = next(c for c in build(s).save(str(tmp_path))["checks"]["items"] if c["id"] == "locked")
    return c["ok"], c["detail"]


def test_one_screw_lets_two_parts_turn(tmp_path):
    ok, why = _locked(tmp_path, {})
    assert not ok and "Lid" in why and "Base" in why
    assert _locked(tmp_path, {"points": [[20, 0], [-20, 0]]})[0]
    assert _locked(tmp_path, {}, [{"id": "g", "kind": "glue", "between": ["base", "lid"], "at": [10, 10, 5]}])[0]
    assert _locked(tmp_path, {}, [{"id": "t", "kind": "bolts", "between": ["base", "lid"], "at": [20, 0, 5], "size": "M3"}])[0]
    assert _locked(tmp_path, {"turns": "a lever moved by hand"})[0]
    # A round foot may turn about its own middle: nothing changes by it. Beside it, it does.
    assert _locked(tmp_path, {}, lid={"type": "cylinder", "d": 20, "h": 5})[0]


def test_single_screws_in_several_places_hold_together(tmp_path):
    def frame(ends):
        slots = [{"id": "a", "shape": {"type": "box", "size": [100, 10, 5]}, "max_mass_g": 50},
                 {"id": "b", "shape": {"type": "box", "size": [10, 100, 5]}, "at": [0, 0, 5], "max_mass_g": 50},
                 {"id": "c", "shape": {"type": "plate", "outline": [[45, -5], [45, 5], [5, 45], [-5, 45], [-5, 35], [35, -5]], "h": 5},
                  "at": [0, 0, 10], "max_mass_g": 50},
                 {"id": "d", "shape": {"type": "box", "size": [8, 8, 5]}, "at": [40, 0, 5], "max_mass_g": 5}]
        j = [{"id": "ab", "between": ["a", "b"], "at": [0, 0, 5]}, {"id": "bc", "between": ["b", "c"], "at": [0, 40, 10]},
             {"id": "dc", "between": ["d", "c"], "at": [40, 0, 10]}]
        glue = {"id": "ad", "kind": "glue", "between": ["a", "d"], "at": [40, 0, 5]}
        s = {"title": "Triangle", "slots": slots, "interfaces": [*({**i, "kind": "bolts", "size": "M3"} for i in j[:ends]), glue]}
        return next(c for c in build(s).save(str(tmp_path))["checks"]["items"] if c["id"] == "locked")["ok"]

    assert frame(3)  # a triangle of three bars is stiff
    assert not frame(2)
