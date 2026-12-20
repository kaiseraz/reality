import math
import re

from build123d import Box, Circle, Plane, Pos, Rectangle

from provebench import Bench
from provebench.buildplan import BuildPlan
from provebench.history import History


def bracket() -> History:
    """A plate, a boss on it, a bore through both and two holes: four steps."""
    h = History()
    h.extrude(Plane.XY * Rectangle(80, 40), 6, label="Base plate")
    h.extrude(Plane.XY.offset(6) * Circle(10), 14, label="Boss")
    h.extrude(Plane.XY.offset(20) * Circle(4), -20, cut=True, label="Bore")
    h.extrude(Plane.XY.offset(6) * (Pos(-30, 0) * Circle(3) + Pos(30, 0) * Circle(3)), -6, cut=True, label="Holes")
    return h


def test_each_step_keeps_the_solid_after_it_and_its_volume_change():
    h = bracket()
    assert [s.op for s in h.steps] == ["add", "add", "cut", "cut"]
    assert [s.what for s in h.steps] == ["Extrude 6 mm", "Extrude 14 mm", "Cut 20 mm", "Cut 6 mm"]
    plate = 80 * 40 * 6
    boss = math.pi * 10**2 * 14
    bore = math.pi * 4**2 * 20
    holes = 2 * math.pi * 3**2 * 6
    want = [plate, plate + boss, plate + boss - bore, plate + boss - bore - holes]
    for s, v in zip(h.steps, want):
        assert abs(s.volume - v) < 1e-3 * v, (s.label, s.volume, v)
    assert abs(h.steps[1].change - boss) < 1e-3 * boss and h.steps[2].change < 0
    assert h.problems(h.shape) == []


def test_a_part_on_the_bench_is_its_last_step_moved_with_it(tmp_path):
    b = Bench("bracket")
    p = b.add("bracket", bracket(), name="Bracket", material="aluminium", at=Pos(0, 0, 100))
    assert p.history is not None and len(p.history.steps) == 4
    assert abs(p.shape.bounding_box().min.Z - 100) < 1e-6
    assert abs(p.history.steps[0].shape.bounding_box().min.Z - 100) < 1e-6
    assert p.history.problems(p.shape) == []


def test_a_step_that_does_not_do_what_it_says_is_caught():
    h = History()
    h.extrude(Plane.XY * Rectangle(40, 40), 5, label="Plate")
    h.cut(Pos(0, 0, 50) * Box(5, 5, 5), label="Hole in the air")  # cuts nothing away
    h.add(Pos(0, 0, 2.5) * Box(10, 10, 2), label="Inside")  # adds nothing: it is inside the plate
    found = h.problems(h.shape)
    assert any("Hole in the air" in p and "cuts nothing" in p for p in found), found
    assert any("Inside" in p and "adds nothing" in p for p in found), found
    assert any("is not the part" in p for p in h.problems(Box(1, 1, 1)))


def test_the_build_plan_draws_how_each_part_is_made(tmp_path):
    b = Bench("bracket")
    b.add("bracket", bracket(), name="Bracket", group="frame", material="aluminium")
    b.add("pin", Pos(0, 0, 20) * Box(6, 6, 30), name="Pin", group="frame", material="steel")  # no history
    b.explode("pin", (0, 0, 1), 40, order=0)
    info = BuildPlan(b, title="Bracket", number="BR-1").build()
    kinds = [s["kind"] for s in info["sheets"]]
    assert kinds.count("making") == 1 and kinds[kinds.index("drawing") + 1] == "making"
    assert info["making"][0]["steps"][2]["label"] == "Bore"
    making = next(s for s in info["sheets"] if s["kind"] == "making")
    assert "how it is made" in making["title"]
    scene = b.save(str(tmp_path))
    checks = {c["id"]: c for c in scene["checks"]["items"]}
    assert checks["buildplan_making"]["ok"], checks["buildplan_making"]
    assert "4 steps" in checks["buildplan_making"]["detail"]
    pdf = open(tmp_path / "buildplan.pdf", "rb").read()
    n = len(info["sheets"])
    assert re.search(rf"/Count {n}\b".encode(), pdf)
    assert b"Base plate" in pdf and b"Extrude 14 mm" in pdf and b"SKETCH" in pdf


def test_a_wrong_making_step_fails_the_build_plan_check(tmp_path):
    b = Bench("plate")
    h = History()
    h.extrude(Plane.XY * Rectangle(40, 40), 5, label="Plate")
    h.cut(Pos(0, 0, 50) * Box(5, 5, 5), label="Hole in the air")
    b.add("plate", h, name="Plate", material="aluminium")
    BuildPlan(b, title="Plate").build()
    scene = b.save(str(tmp_path))
    check = next(c for c in scene["checks"]["items"] if c["id"] == "buildplan_making")
    assert not check["ok"] and "Hole in the air" in check["detail"]
