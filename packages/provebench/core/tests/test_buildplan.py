import re

from build123d import Align, Box, Cylinder, Pos

from provebench import Bench
from provebench.assembly import Assembly
from provebench.buildplan import BuildPlan

BOT = (Align.CENTER, Align.CENTER, Align.MIN)


def tower():
    """A base plate, two posts on it and a cap: three steps, three kinds of part."""
    b = Bench("tower")
    b.add("base", Box(80, 40, 6, align=BOT), name="Base plate", group="frame", material="aluminium")
    for k, x in enumerate((-25, 25), start=1):
        b.add(f"post_{k}", Pos(x, 0, 6) * Cylinder(5, 60, align=BOT), name=f"Post {k}", group="frame",
              material="steel")
        b.explode(f"post_{k}", (0, 0, 1), 40, order=1)
    b.add("cap", Pos(0, 0, 66) * Box(70, 30, 5, align=BOT), name="Cap", group="top", material="aluminium")
    b.explode("cap", (0, 0, 1), 60, order=0)
    return b


def test_a_build_plan_has_cover_parts_list_steps_and_a_drawing_per_kind(tmp_path):
    b = tower()
    data = Assembly(b, "tower", "Tower").build()
    info = BuildPlan(b, title="Tower", number="TW-1", assembly=data).build()
    # The base goes on first (no explode: with its group), then the posts, then the cap.
    assert [s["parts"] for s in info["steps"]] == [["base", "post_1", "post_2"], ["cap"]]
    rows = {r["name"]: (r["qty"], r["drawing"]) for r in info["rows"]}
    assert sorted(rows) == ["Base plate", "Cap", "Post"] and rows["Post"][0] == 2
    assert sorted(d for _, d in rows.values()) == ["TW-1-01", "TW-1-02", "TW-1-03"]
    kinds = [s["kind"] for s in info["sheets"]]
    assert kinds == ["cover", "parts-list", "assembly-step", "assembly-step", "drawing", "drawing", "drawing"]
    scene = b.save(str(tmp_path))
    checks = {c["id"]: c for c in scene["checks"]["items"]}
    for id in info["checks"]:
        assert checks[id]["ok"], checks[id]
    assert scene["checks"]["summary"]["failed"] == 0
    # Every overall size and mass on the part drawings is measured twice and agrees.
    sizes = [a for a in scene["annotations"] if "overall" in a["label"] or a["label"] == "Mass"]
    assert len(sizes) == 3 * 4 and all(a["status"] == "verified" for a in sizes)
    pdf = open(tmp_path / "buildplan.pdf", "rb").read()
    assert pdf.startswith(b"%PDF-1.4") and pdf.rstrip().endswith(b"%%EOF")
    assert re.search(rb"/Count 7\b", pdf) and pdf.count(b"/Type /Page ") == 7
    # Each sheet says which one of the set it is, and the dash survives the PDF encoding.
    for n in range(1, 8):
        assert f"({n} / 7) Tj".encode() in pdf
    assert "Sheet 3–4".encode("cp1252") in pdf or "3–4".encode("cp1252") in pdf
    xref = int(re.search(rb"startxref\n(\d+)", pdf).group(1))
    assert pdf[xref : xref + 4] == b"xref"
    for s in info["sheets"]:
        assert (tmp_path / s["file"]).exists()


def test_a_part_on_no_step_or_two_rows_is_caught(tmp_path):
    b = tower()
    plan = BuildPlan(b, title="Tower", drawings=False)
    real = plan.steps
    plan.steps = lambda: [s for s in real() if s["parts"] != ["cap"]]  # a step lost
    plan.build()
    scene = b.save(str(tmp_path))
    checks = {c["id"]: c for c in scene["checks"]["items"]}
    assert not checks["buildplan_steps"]["ok"] and "cap" in checks["buildplan_steps"]["detail"]
    assert checks["buildplan_rows"]["ok"]
