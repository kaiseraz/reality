"""Assemblies of many parts: equal parts are reckoned once and placed often, and still every one is judged."""

import json
import math
import os

import trimesh
from build123d import Box, Circle, Cylinder, Plane, Pos, Rot

from provebench import Bench
from provebench import standard as S
from provebench.adopt import bench_from_step
from provebench.live import _detach, _snapshot
from provebench.symmetry import Symmetry, about


def plate(n=36, missing=None, d=5.5):
    pts = [p for k, p in enumerate(S.circle_points(200, n)) if k != missing]
    return Plane.XY * Cylinder(120, 10) - [Pos(x, y, 0) * Cylinder(d / 2, 12) for x, y, _ in pts]


def bolted(n=36, missing=None, shift=None) -> Bench:
    b = Bench("bolted")
    b.group("whole", name="Whole")
    b.group("joint", name="Joint", parent="whole")
    b.add("plate", plate(n, missing), group="whole")
    pts = [(x + (shift[1] if shift and k == shift[0] else 0), y, z)
           for k, (x, y, z) in enumerate(S.circle_points(200, n, z=5))]
    S.fasten(b, "j", pts, size="M5", length=16, grip=10, group="joint")
    return b


def check(scene, id):
    return next(c for c in scene["checks"]["items"] if c["id"] == id)


def test_equal_parts_share_one_mesh_and_every_one_is_in_its_place(tmp_path):
    b = bolted()
    assert len(b.parts) == 1 + 4 * 36
    scene = b.save(str(tmp_path))
    assert scene["checks"]["summary"]["failed"] == 0
    glb = trimesh.load(os.path.join(tmp_path, "model.glb"), force="scene", process=False)
    assert len(glb.geometry) == 4 and len(glb.graph.nodes_geometry) == len(b.parts)  # plate, washer, screw, nut
    screw = next(p for p in scene["parts"] if p["id"] == "j_screw_7")
    assert screw["like"] == "j_screw_1" and "faces" not in screw
    assert len(check(scene, "mesh_j_screw_1")["refs"]) == 36


def test_one_bolt_out_of_place_is_found_among_many(tmp_path):
    scene = bolted(shift=(20, 1.0)).save(str(tmp_path))
    c = check(scene, "no_interference")
    assert not c["ok"] and "j_screw_21" in c["refs"]
    assert set(c["refs"]) == {"plate", "j_screw_21"}, c


def test_a_missing_hole_is_not_overlooked_for_symmetry(tmp_path):
    scene = bolted(missing=20).save(str(tmp_path))
    c = check(scene, "no_interference")
    assert not c["ok"] and set(c["refs"]) == {"plate", "j_screw_21"}, c


def test_a_turn_counts_only_when_it_keeps_the_solid():
    b = Bench("s")
    turn = lambda shape, deg: Symmetry(b.kinds.of(shape)[0]).keeps(about((0, 0, 0), (0, 0, 1), math.radians(deg)))  # noqa: E731
    assert turn(plate(), 10) and not turn(plate(), 7) and not turn(plate(missing=3), 10)
    assert turn(Box(10, 10, 5), 90) and not turn(Box(10, 11, 5), 90)
    chiral = Box(20, 20, 5) - Pos(8, 3, 2) * Box(2, 2, 2) - Pos(-3, 8, 2) * Box(2, 2, 2)
    assert not turn(chiral, 90) and not turn(chiral, 180)
    flat = Plane.XY * Cylinder(10, 5) - Pos(10, 0, 0) * Box(4, 20, 6)
    assert not turn(flat, 45)


def test_a_part_moved_in_the_mesh_alone_is_caught(tmp_path):
    from provebench.verify import verify_bundle

    bolted().save(str(tmp_path))
    path = os.path.join(tmp_path, "scene.json")
    scene = json.load(open(path, encoding="utf-8"))
    p = next(p for p in scene["parts"] if p["id"] == "j_nut_9")
    p["bounds"]["min"][0] += 1
    p["bounds"]["max"][0] += 1
    json.dump(scene, open(path, "w", encoding="utf-8"))
    c = check(verify_bundle(str(tmp_path)), "mesh_j_nut_1")
    assert not c["ok"] and c["refs"] == ["j_nut_9"]


def test_the_step_file_holds_the_tree_and_each_screw_once(tmp_path):
    from build123d import import_step

    b = bolted()
    b.save(str(tmp_path))
    root = import_step(os.path.join(tmp_path, "model.step"))
    whole = root.children[0]
    assert root.label == "bolted" and len(whole.children) == 2  # the plate and the joint
    assert len(root.solids()) == len(b.parts)
    assert abs(sum(s.volume for s in root.solids()) - sum(b.kinds.of(p.shape)[0].volume for p in b.parts.values())) < 1
    text = open(os.path.join(tmp_path, "model.step"), encoding="utf-8", errors="replace").read()
    assert text.count("MANIFOLD_SOLID_BREP(") == 4


def test_a_file_of_hundreds_of_equal_solids_is_read_one_by_one(tmp_path):
    b = Bench("many")
    ball = S.washer("M5")
    for k in range(600):
        b.add(f"w_{k}", ball, at=Pos(12 * (k % 25), 12 * (k // 25), 0) * Rot(0, 0, 7 * k))
    b.save(str(tmp_path))
    c = Bench("read")
    read = bench_from_step(c, os.path.join(tmp_path, "model.step"))
    assert read["solids"] == 600 and read["different"] == 1 and len(c.parts) == 600
    assert all(n["ok"] for n in c.notes), [n for n in c.notes if not n["ok"]]


def test_the_background_check_keeps_equal_parts_equal():
    b = bolted()
    snap = _snapshot(b)
    _detach(snap)
    assert len({id(snap.kinds.of(p.shape)[0]) for p in snap.parts.values()}) == 4
    for pid, p in b.parts.items():
        lo, hi = b.kinds.box(p.shape)
        slo, shi = snap.kinds.box(snap.parts[pid].shape)
        assert abs(lo - slo).max() < 1e-6 and abs(hi - shi).max() < 1e-6
    assert not snap.parts["plate"].shape.wrapped.IsPartner(b.parts["plate"].shape.wrapped)


def test_a_thin_turned_wall_gets_a_mesh_fine_enough_for_its_volume():
    from build123d import Axis, Polyline, make_face, revolve

    cone = revolve(make_face(Plane.XZ * Polyline((30, 0), (31, 0), (61, 60), (60, 60), close=True)), Axis.Z)
    k = Bench("c").kinds.of(cone)[0]
    assert abs(k.mesh_props[0] - k.volume) < 0.005 * k.volume


def test_steps_added_to_a_standard_part_stay_with_it():
    a = S.washer("M5")
    a.extrude(Plane.XY * Circle(1), 3, label="Pin")
    assert len(a.steps) == len(S.washer("M5").steps) + 1


def test_a_view_of_a_big_thing_leaves_out_specks_but_never_the_parts_being_fitted():
    from provebench.buildplan import BuildPlan

    b = Bench("long")
    b.group("whole", name="Whole")
    b.add("beam", Box(4000, 60, 60), group="whole")
    b.add("speck", Pos(0, 0, 32) * Box(4, 4, 4), group="whole")
    b.add("block", Pos(0, 0, 55) * Box(50, 50, 50), group="whole")
    plan = BuildPlan(b, title="Long")
    assert plan._drawn(b.parts) == ["beam", "block"]
    assert plan._drawn(b.parts, keep=["speck"]) == ["beam", "speck", "block"]
    assert plan._drawn([]) == []
