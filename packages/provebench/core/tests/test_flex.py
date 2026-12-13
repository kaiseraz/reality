import math
import os

import numpy as np
import pytest

from provebench import Bench
from provebench.flex import Flex, Stackup


def check(scene, prefix):
    return [i for i in scene["checks"]["items"] if i["id"].startswith(prefix)]


def simple(r=2.0, deg=90.0, use="install"):
    b = Bench("flex")
    fx = Flex(b, "f", stackup=Stackup.two_layer(), use=use)
    fx.strip("s", width=6).straight(10).bend(deg, r=r).straight(10)
    return b, fx


def test_a_bend_is_measured_twice_and_checked_against_the_minimum(tmp_path):
    b, fx = simple(r=2.0)
    fx.build()
    scene = b.save(str(tmp_path))
    label = next(a for a in scene["annotations"] if a["kind"] == "radius")
    assert label["status"] == "verified" and label["mesh"] == pytest.approx(2.0, abs=1e-3)
    rule = scene["rules"][0]
    assert rule["status"] == "verified" and rule["min"] == pytest.approx(12 * fx.thickness)
    assert scene["checks"]["summary"]["failed"] == 0


def test_a_bend_tighter_than_the_stackup_allows_fails(tmp_path):
    b, fx = simple(r=1.0)  # 2 copper layers: needs 12 × 0.116 = 1.392 mm
    fx.build()
    scene = b.save(str(tmp_path))
    rule = scene["rules"][0]
    assert rule["status"] == "mismatch" and "at least 1.392" in rule["reason"]
    # A flex that moves in use needs 100 × thickness.
    b2, fx2 = simple(r=2.0, use="dynamic")
    fx2.build()
    assert b2.save(str(tmp_path / "dyn"))["rules"][0]["status"] == "mismatch"


def test_the_fold_keeps_the_neutral_length():
    b, fx = simple(r=2.0)
    s = fx.strips["s"]
    h = fx.thickness
    allowance = (2.0 + h / 2) * math.pi / 2
    assert s.length == pytest.approx(20 + allowance)
    end_flat = s.frame_at(s.length, 0.0).p
    assert end_flat == pytest.approx([20 + allowance, 0, 0])
    end = s.frame_at(s.length, 1.0)
    # 10 along x, a quarter circle of radius R up, then 10 along z.
    R = 2.0 + h / 2
    assert end.p == pytest.approx([10 + R, 0, R + 10])
    assert end.t == pytest.approx([0, 0, 1])


def test_a_180_return_comes_back_above_itself():
    b = Bench()
    fx = Flex(b, "f")
    s = fx.strip("s", width=6).straight(10).bend(180, r=3.0).straight(10)
    end = s.frame_at(s.length)
    R = 3.0 + fx.thickness / 2
    assert end.p == pytest.approx([0, 0, 2 * R])
    assert end.t == pytest.approx([-1, 0, 0]) and end.n == pytest.approx([0, 0, -1])


def test_runs_and_bends_join_and_do_not_overlap(tmp_path):
    b, fx = simple(r=2.0)
    fx.build()
    from provebench.kernel import common_volume

    run0, bend, run1 = (b.parts[i].shape for i in ("f_s_run0", "f_s_b1", "f_s_run1"))
    assert run0.distance_to(bend) < 1e-6 and bend.distance_to(run1) < 1e-6
    assert common_volume(run0, bend) < 1e-6 and common_volume(bend, run1) < 1e-6


def test_nothing_rigid_may_sit_in_a_bend():
    b, fx = simple(r=2.0)
    with pytest.raises(ValueError, match="bend"):
        fx.stiffener("s", at=(8, 12))
    fx.stiffener("s", at=(1, 9))  # on the first straight: fine


def test_branches_leave_their_parent_at_its_edge():
    b = Bench()
    fx = Flex(b, "f")
    fx.strip("t", width=8).straight(30)
    br = fx.branch("b", parent="t", at=15, side="right", width=4)
    br.straight(5)
    f = br.start_frame()
    assert f.p == pytest.approx([15, -4, 0]) and f.t == pytest.approx([0, -1, 0])
    with pytest.raises(ValueError):
        fx.branch("c", parent="t", at=29, width=4)  # runs past the end of the straight


def test_a_flat_pattern_that_overlaps_itself_is_caught(tmp_path):
    b = Bench()
    fx = Flex(b, "f")
    fx.strip("s", width=6).straight(20).turn(90).straight(12).turn(90).straight(12).turn(90).straight(20)
    fx.build(labels=False)
    scene = b.save(str(tmp_path))
    flat = check(scene, "f_flat_pattern")[0]
    assert not flat["ok"] and "overlaps" in flat["detail"]


def test_the_example_builds_clean_with_its_files(tmp_path):
    import runpy

    b = Bench()
    root = os.path.join(os.path.dirname(__file__), "..", "..", "examples", "flex_circuit.py")
    runpy.run_path(root, init_globals={"bench": b})
    scene = b.save(str(tmp_path))
    assert scene["checks"]["summary"]["failed"] == 0, [i for i in scene["checks"]["items"] if not i["ok"]]
    assert len([p for p in scene["parts"] if p["group"] == "fpc_bends"]) == 8
    files = {f["file"] for f in scene["files"]["extra"]}
    assert files == {"flat.svg", "flex.emn", "flex.kicad_pcb"}
    kicad = open(tmp_path / "flex.kicad_pcb", encoding="utf-8").read()
    assert kicad.count('(layer "Edge.Cuts")') == 1 and "B7 180deg R5.125" in kicad
    idf = open(tmp_path / "flex.emn", encoding="ascii").read()
    assert ".BOARD_OUTLINE" in idf and "BEND_B7" in idf and '"J1"' in idf
    assert os.path.exists(tmp_path / "flex.emp")
    # Every mounted part is in the flex program, attached to the run it moves with.
    mounted = {p for m in scene["flex"]["mounts"] for p in m["parts"]}
    assert mounted and mounted <= {p["id"] for p in scene["parts"]}
    assert np.isclose(scene["flex"]["thickness"], 0.15)
    # The 180° return: 5.125 mm inside, (5.125 + 0.075) · π = 16.336 mm of flex.
    ret = [c for c in scene["flex"]["callouts"] if c["title"].startswith("180")]
    assert {c["subtitle"] for c in ret} == {"5.125 mm inside radius", "16.336 mm bend allowance"}
    assert {c["view"] for c in scene["flex"]["callouts"]} == {"top", "bottom"}


def test_flex_bundle_follows_the_schema(tmp_path):
    import json

    import jsonschema

    b, fx = simple(r=2.0)
    fx.stiffener("s", at=(1, 9))
    fx.build()
    here = os.path.dirname(__file__)
    schema = json.load(open(os.path.join(here, "..", "..", "spec", "scene.schema.json"), encoding="utf-8"))
    jsonschema.validate(b.save(str(tmp_path)), schema)
