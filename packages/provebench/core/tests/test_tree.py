from build123d import Circle, Plane

from provebench import Bench
from provebench import standard as S
from provebench.assembly import Assembly
from provebench.buildplan import BuildPlan
from provebench.history import History


def ring(od, bore, t, z, name, holes=0, bc=0.0):
    h = History()
    h.extrude(Plane.XY.offset(z) * Circle(od / 2), t, label="Blank")
    h.extrude(Plane.XY.offset(z) * Circle(bore / 2), t, cut=True, label="Bore")
    if holes:
        h.cut(_holes(bc, holes, z, t), label=f"{holes} holes")
    h.name, h.material = name, "aluminium"
    return h


def _holes(bc, n, z, t):
    from build123d import Pos, extrude

    sk = Plane.XY.offset(z) * S._sum([Pos(x, y) * Circle(2.75) for x, y, _ in S.circle_points(bc, n)])
    return extrude(sk, t)


def craft() -> Bench:
    """A craft: a tank (shell and two flanges, bolted) and an engine (plate and chamber), joined by a ring."""
    b = Bench("craft")
    b.group("craft", name="Craft")
    b.group("tank", name="Tank", parent="craft")
    b.group("tank_shell", name="Tank shell", parent="tank")
    b.group("engine", name="Engine", parent="craft", explode=(0, 0, -1), distance=80)
    b.add("shell", ring(60, 56, 100, 10, "Tank wall"), group="tank_shell")
    b.add("flange_low", ring(80, 56, 10, 0, "Tank flange", holes=6, bc=70), group="tank")
    b.add("flange_top", ring(80, 56, 10, 110, "Tank flange", holes=6, bc=70), group="tank")
    b.explode("flange_top", (0, 0, 1), 40, order=1)
    S.fasten(b, "top", S.circle_points(70, 6, z=120), (0, 0, 1), size="M5", length=16, group="tank", order=0)
    b.add("plate", ring(80, 20, 8, -30, "Injector plate"), group="engine")
    b.add("chamber", ring(40, 30, 40, -70, "Chamber"), group="engine")
    b.explode("chamber", (0, 0, -1), 30, order=0)
    b.add("adapter", ring(80, 56, 10, -20, "Adapter ring"), group="craft")
    return b


def test_sub_assemblies_go_together_first_deepest_first(tmp_path):
    b = craft()
    assert b.level("tank_shell") == 3 and b.subtree("craft") == ["craft", "tank", "tank_shell", "engine"]
    plan = BuildPlan(b, title="Craft", number="CR-1")
    steps = plan.steps()
    assert [(s["group"], s["joins"]) for s in steps] == [
        ("tank_shell", []), ("tank", ["tank_shell"]), ("tank", []), ("tank", []), ("engine", []), ("engine", []),
        ("craft", ["tank", "engine"])]
    assert steps[1]["parts"] == ["flange_low"] and steps[2]["parts"] == ["flange_top"]
    assert steps[3]["parts"] == [p for p in b.parts if p.startswith("top_")]
    assert steps[4]["parts"] == ["plate"] and steps[6]["parts"] == ["adapter"]
    info = plan.build()
    kinds = [s["kind"] for s in info["sheets"]]
    assert kinds[:3] == ["cover", "parts-list", "structure"]
    data = Assembly(b, "craft_mass", "Craft").stage("Tank", ["tank"]).build()
    tank = data["stages"][0]
    assert sorted(tank["parts"]) == sorted(p for p in b.parts if p not in ("plate", "chamber", "adapter"))
    scene = b.save(str(tmp_path))
    checks = {c["id"]: c for c in scene["checks"]["items"]}
    for id in info["checks"]:
        assert checks[id]["ok"], checks[id]
    assert "4 sub-assemblies in 3 levels" in checks["buildplan_tree"]["detail"]
    assert checks["no_interference"]["ok"], checks["no_interference"]
    pdf = open(tmp_path / "buildplan.pdf", "rb").read()
    assert b"SUB-ASSEMBLIES JOINED" in pdf and b"PRODUCT STRUCTURE" in pdf


def test_a_loop_in_the_tree_is_caught(tmp_path):
    b = craft()
    b.groups["craft"]["parent"] = "tank_shell"
    BuildPlan(b, title="Craft", drawings=False).build()
    scene = b.save(str(tmp_path))
    check = next(c for c in scene["checks"]["items"] if c["id"] == "buildplan_tree")
    assert not check["ok"] and "loop" in check["detail"]
