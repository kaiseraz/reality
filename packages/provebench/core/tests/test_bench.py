import json
import os

import pytest
from build123d import Align, Box, Cylinder, Pos

from provebench import Bench
from provebench.verify import verify_bundle


def plate_with_hole():
    return Box(40, 20, 5, align=(Align.CENTER, Align.CENTER, Align.MIN)) - Cylinder(4, 20)


def by_label(scene, label):
    return next(a for a in scene["annotations"] if a["label"] == label)


def test_true_claims_are_verified_by_both_methods(tmp_path):
    b = Bench("plate")
    b.add("plate", plate_with_hole(), material="aluminium")
    b.annotate("Hole", "diameter", b.face("plate", "cylinder", near=(4, 0, 2)), claim=8.0)
    b.annotate("Thickness", "distance", [b.face("plate", "plane", near=(10, 5, 0)), b.face("plate", "plane", near=(10, 5, 5))], claim=5)
    b.annotate("Width", "length", "plate", axis="x", claim=40)
    scene = b.save(str(tmp_path))
    for label in ("Hole", "Thickness", "Width"):
        a = by_label(scene, label)
        assert a["status"] == "verified", a
        assert a["mesh"] == pytest.approx(a["kernel"], abs=0.02)
    assert scene["checks"]["summary"]["failed"] == 0


def test_a_wrong_claim_shows_as_mismatch(tmp_path):
    b = Bench("plate")
    b.add("plate", plate_with_hole())
    b.annotate("Hole", "diameter", b.face("plate", "cylinder", near=(4, 0, 2)), claim=8.5)
    scene = b.save(str(tmp_path))
    a = by_label(scene, "Hole")
    assert a["status"] == "mismatch"
    assert "8.5" in a["reason"] and "8" in a["reason"]


def test_claim_tolerance_follows_the_digits_written(tmp_path):
    b = Bench("plate")
    b.add("plate", Box(10, 10, 5.72, align=(Align.CENTER, Align.CENTER, Align.MIN)))
    b.annotate("Coarse", "length", "plate", axis="z", claim=5.7)  # ±0.05: passes
    b.annotate("Fine", "length", "plate", axis="z", claim=5.70)  # same float: passes
    b.annotate("Too fine", "length", "plate", axis="z", claim=5.700, tolerance=0.001)
    scene = b.save(str(tmp_path))
    assert by_label(scene, "Coarse")["status"] == "verified"
    assert by_label(scene, "Too fine")["status"] == "mismatch"


def test_overlapping_parts_fail_the_interference_check(tmp_path):
    b = Bench("clash")
    b.add("a", Box(10, 10, 10))
    b.add("b", Pos(5, 0, 0) * Box(10, 10, 10))
    scene = b.save(str(tmp_path))
    item = next(i for i in scene["checks"]["items"] if i["id"] == "no_interference")
    assert not item["ok"] and set(item["refs"]) == {"a", "b"}


def test_touching_parts_do_not_clash(tmp_path):
    b = Bench("stack")
    b.add("a", Box(10, 10, 10, align=(Align.CENTER, Align.CENTER, Align.MIN)))
    b.add("b", Pos(0, 0, 10) * Box(10, 10, 10, align=(Align.CENTER, Align.CENTER, Align.MIN)))
    scene = b.save(str(tmp_path))
    assert next(i for i in scene["checks"]["items"] if i["id"] == "no_interference")["ok"]


def test_the_check_reads_only_the_bundle(tmp_path):
    """Tampering with the kernel's number in scene.json is caught by the mesh measurement."""
    b = Bench("plate")
    b.add("plate", plate_with_hole())
    b.annotate("Hole", "diameter", b.face("plate", "cylinder", near=(4, 0, 2)), claim=9.0)
    b.save(str(tmp_path))
    path = os.path.join(tmp_path, "scene.json")
    scene = json.load(open(path, encoding="utf-8"))
    scene["annotations"][0]["kernel"] = 9.0  # pretend the kernel agreed with the claim
    json.dump(scene, open(path, "w", encoding="utf-8"))
    again = verify_bundle(str(tmp_path))
    assert again["annotations"][0]["status"] == "unconfirmed"


def test_bundle_files_and_faces(tmp_path):
    b = Bench("plate")
    b.add("plate", plate_with_hole(), material="steel")
    scene = b.save(str(tmp_path))
    assert {"model.glb", "model.step", "scene.json", "checks.json"} <= set(os.listdir(tmp_path))
    part = scene["parts"][0]
    assert part["valid"] and part["mass_g"] == pytest.approx(part["volume_mm3"] * 7.85 / 1000)
    covered = sum(f["count"] for f in part["faces"])
    assert covered > 0 and {f["type"] for f in part["faces"]} == {"plane", "cylinder"}
    assert part["explode"]["distance"] > 0


def test_bad_inputs_explain_themselves():
    b = Bench()
    with pytest.raises(ValueError, match="lower case"):
        b.add("Plate", Box(1, 1, 1))
    b.add("p", Box(1, 1, 1))
    a = b.annotate("R", "radius", "p#0")
    assert a.error and "not a cylinder" in a.error


def test_a_material_the_table_lacks_keeps_its_name_and_gets_no_made_up_mass(tmp_path, capsys):
    b = Bench()
    b.add("printed", Box(10, 10, 10), material="PETG")
    b.add("alu", Box(10, 10, 10), at=Pos(20, 0, 0), material="Aluminum")
    b.add("odd", Box(10, 10, 10), at=Pos(40, 0, 0), material="Unobtainium")
    b.add("oak", Box(10, 10, 10), at=Pos(60, 0, 0), material="Oak", density=0.7)
    said = capsys.readouterr().out
    assert '"odd"' in said and "density" in said and '"oak"' not in said
    parts = {p["id"]: p for p in b.save(str(tmp_path))["parts"]}
    assert parts["printed"]["material"] == "petg" and parts["printed"]["mass_g"] == pytest.approx(1.27)
    assert parts["alu"]["material"] == "aluminium"
    assert parts["odd"]["made_of"] == "Unobtainium" and parts["odd"]["mass_g"] is None
    assert parts["oak"]["made_of"] == "Oak" and parts["oak"]["mass_g"] == pytest.approx(0.7)
    assert b.annotate("Mass", "mass", "odd").error


def test_trailing_zeros_do_not_widen_the_tolerance():
    b = Bench()
    b.add("p", Box(10, 10, 12))
    assert b.annotate("H", "length", "p", axis="z", claim=10.0).tolerance == 0.05
    assert b.annotate("N", "count", "p", claim=6).tolerance == 0.5
    assert b.annotate("S", "length", "p", axis="z", claim="12.00").tolerance == 0.005


def test_bundles_follow_the_published_schema(tmp_path):
    import jsonschema

    here = os.path.dirname(__file__)
    schema = json.load(open(os.path.join(here, "..", "..", "spec", "scene.schema.json"), encoding="utf-8"))
    b = Bench("plate")
    b.add("plate", plate_with_hole())
    b.annotate("Hole", "diameter", b.face("plate", "cylinder", near=(4, 0, 2)), claim=8.0)
    b.annotate("Width", "length", "plate", axis="x")
    b.rule("Hole at least 6", "diameter", b.face("plate", "cylinder", near=(4, 0, 2)), min=6)
    jsonschema.validate(b.save(str(tmp_path)), schema)


def test_a_number_computed_right_still_fails_when_it_misses_its_goal():
    from provebench.bench import Bench

    b = Bench("goals")
    say = {"method_a": "a", "method_b": "b"}
    b.twice("low", "Stability", 0.018, 0.018, min=1.3, unit="cal", **say)
    b.twice("good", "Stability", 1.62, 1.62, min=1.3, max=2.5, **say)
    b.twice("edge", "Edge", 0.1 + 0.2, 0.3, max=0.3, **say)
    b.twice("none", "No goal", 0.018, 0.018, **say)
    b.twice("apart", "Two answers", 1.0, 2.0, min=0, **say)
    ok = {n["id"]: n["ok"] for n in b.notes}
    assert ok == {"low": False, "good": True, "edge": True, "none": True, "apart": False}
    assert b.notes[0]["detail"].startswith("Goal missed: 0.018 cal, needed at least 1.3 cal.")
    assert [n["values"].get("sound") for n in b.notes] == [True, True, True, None, False]
    with pytest.raises(ValueError):
        b.twice("x", "x", 1, 1, min=3, max=2, **say)
