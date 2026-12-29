"""The kinds of result besides solids: numbers computed twice, live work, molecules and crystals."""

import json
import os

import jsonschema
import pytest

from provebench import Bench
from provebench.molecule import Crystal, Molecule

SCHEMA = json.load(open(os.path.join(os.path.dirname(__file__), "..", "..", "spec", "scene.schema.json")))


def _ok(scene) -> dict:
    jsonschema.validate(scene, SCHEMA)
    return {i["id"]: i for i in scene["checks"]["items"]}


def test_twice_passes_only_when_both_methods_and_the_claim_agree(tmp_path):
    b = Bench("t")
    b.twice("a", "agree", 1.0, 1.0 + 1e-12, method_a="x", method_b="y")
    b.twice("b", "disagree", 1.0, 1.01, method_a="x", method_b="y")
    b.twice("c", "claim off", 2.0, 2.0, method_a="x", method_b="y", claim=2.1)
    b.twice("d", "claim to its digits", 2.04, 2.04, method_a="x", method_b="y", claim=2.0)
    b.twice("e", "NaN", float("nan"), float("nan"), method_a="x", method_b="y")
    items = _ok(b.save(str(tmp_path)))
    assert items["a"]["ok"] and items["d"]["ok"]
    assert not items["b"]["ok"] and not items["c"]["ok"] and not items["e"]["ok"]
    assert items["a"]["values"]["unit"] == ""
    assert not os.path.exists(tmp_path / "model.glb")


def test_two_methods_that_both_give_the_claimed_number_agree(tmp_path):
    b = Bench("t")
    m = {"method_a": "by hand", "method_b": "on the model"}
    b.twice("stress", "stress", 1.71183, 1.71209, claim=1.712, **m)
    b.twice("unclaimed", "no claim, nothing to round to", 1.71183, 1.71209, **m)
    b.twice("strict", "asked for more", 1.71183, 1.71209, claim=1.712, rel=1e-6, **m)
    b.twice("one_off", "only one gives the claim", 1.7118, 1.7131, claim=1.712, **m)
    b.twice("coarse", "a coarse claim hides nothing", 1.6, 2.4, claim=2, **m)
    items = _ok(b.save(str(tmp_path)))
    assert {k for k, v in items.items() if v["ok"]} == {"stress"}
    assert "disagree by 0.015 %" in items["unclaimed"]["detail"]


def test_live_publishes_revisions_and_the_feed(tmp_path):
    b = Bench("live")
    live = b.live(str(tmp_path), who="Chemist")
    state = json.load(open(tmp_path / "live.json"))
    assert state["rev"] == 0 and state["state"] == "working" and state["format"] == "provebench.live/1"
    live.say("Building caffeine")
    Molecule(b, "caf", "Caffeine", smiles="CN1C=NC2=C1C(=O)N(C(=O)N2C)C").build()
    live.publish("Caffeine built")
    assert json.load(open(tmp_path / "scene.json"))["molecule"]["items"][0]["id"] == "caf"
    live.done("Finished")
    state = json.load(open(tmp_path / "live.json"))
    assert state["rev"] == 3 and state["state"] == "done"  # the molecule showed itself, then two publishes
    kinds = [e["kind"] for e in state["events"]]
    assert kinds[0] == "step" and "check" in kinds and kinds[-2:] == ["publish", "check"]


def test_a_molecule_is_measured_twice_and_refuses_a_bond_that_is_not_one(tmp_path):
    b = Bench("m")
    m = Molecule(b, "asp", "Aspirin", smiles="CC(=O)Oc1ccccc1C(=O)O")
    m.formula("C9H8O4")
    m.mass(180.16)
    assert 1.18 < m.bond("C2", "O1") < 1.26
    assert 115 < m.angle("C1", "C2", "O1") < 130
    with pytest.raises(ValueError, match="not bonded"):
        m.bond("C1", "O4")
    m.build()
    items = _ok(b.save(str(tmp_path)))
    assert all(i["ok"] for i in items.values()), [i for i in items.values() if not i["ok"]]
    assert {"asp_formula", "asp_mass", "asp_bonds", "asp_clash", "asp_inertia_A"} <= set(items)
    assert os.path.exists(tmp_path / "asp.mol") and os.path.exists(tmp_path / "asp.xyz")


def test_a_wrong_formula_claim_fails(tmp_path):
    b = Bench("m")
    m = Molecule(b, "w", "Water", xyz="O 0 0 0\nH 0.757 0.586 0\nH -0.757 0.586 0")
    m.formula("H2O2")
    m.build()
    items = _ok(b.save(str(tmp_path)))
    assert not items["w_formula"]["ok"]
    assert len(b.extras["molecule"]["items"][0]["bonds"]) == 2  # from the distances


def test_crystals_volume_density_and_neighbours(tmp_path):
    b = Bench("x")
    si = Crystal.diamond(b, "si", "Silicon", "Si", a=5.431)
    si.volume(claim=160.2)
    si.density(claim=2.329)
    si.nearest("Si", "Si", claim=2.352)
    si.build()
    salt = Crystal.rocksalt(b, "nacl", "Salt", "Na", "Cl", a=5.64)
    salt.nearest("Na", "Cl", claim=2.82)
    salt.density(claim=2.5)  # wrong: rock salt is 2.16
    salt.build()
    hexa = Crystal(b, "hex", "Hexagonal cell", a=3.0, c=5.0, gamma=120, basis=[("Zn", (0, 0, 0))])
    hexa.volume(claim=38.97)
    hexa.build()
    items = _ok(b.save(str(tmp_path)))
    assert items["si_volume"]["ok"] and items["si_density"]["ok"] and items["si_nn1"]["ok"]
    assert items["nacl_nn1"]["ok"] and items["nacl_formula"]["ok"] and not items["nacl_density"]["ok"]
    assert items["hex_volume"]["ok"]
    nn = [m for m in b.extras["molecule"]["items"][0]["measures"] if m["kind"] == "nn"][0]
    assert nn["coordination"] == 4
    assert "_cell_length_a 5.43100" in open(tmp_path / "si.cif").read()


def test_simulations_are_checked_a_second_way(tmp_path):
    from provebench.sim import heat_plate, lennard_jones, oscillator

    b = Bench("s")
    heat_plate(b, "plate", "Plate", n=21, t_end=5, frames=12)
    lennard_jones(b, "lj", "LJ", n_side=5, steps=200, frames=20)
    oscillator(b, "osc", "Spring", claim_period=0.9955)
    items = _ok(b.save(str(tmp_path)))
    assert all(i["ok"] for i in items.values()), [i for i in items.values() if not i["ok"]]
    sims = {s["id"]: s for s in b.extras["sim"]["items"]}
    assert len(sims["plate"]["field"]["frames"]) == len(sims["plate"]["times"])
    assert len(sims["lj"]["particles"]["frames"][0]) == 125 and sims["lj"]["time_unit"] == "τ"
    with pytest.raises(ValueError, match="cutoff"):
        lennard_jones(Bench("x"), "small", "Too small", n_side=3)


def test_a_wrong_period_claim_fails(tmp_path):
    from provebench.sim import oscillator

    b = Bench("s")
    oscillator(b, "osc", "Spring", claim_period=1.2)
    assert not _ok(b.save(str(tmp_path)))["osc_period"]["ok"]


def test_circuits_are_solved_by_the_bench_and_by_ngspice(tmp_path):
    import math

    from provebench.circuit import Circuit

    b = Bench("c")
    c = Circuit(b, "rc", "RC")
    c.V("V1", "in", "0", ac=1, pulse=(0, 1, 1e-4))
    c.R("R1", "in", "out", 1e3)
    c.C("C1", "out", "0", 100e-9)
    c.ac("out", 10, 1e6)
    c.tran("out", 1e-3)
    c.cutoff("out", claim=1591.55, formula=1 / (2 * math.pi * 1e-4))
    c.build()
    d = Circuit(b, "div", "Divider")
    d.V("V1", "in", "0", 10)
    d.R("R1", "in", "mid", 3e3)
    d.R("R2", "mid", "0", 1e3)
    d.L("L1", "mid", "x", 1e-3)
    d.R("R3", "x", "0", 1e3)
    d.cutoff("mid", claim=99)  # no AC sweep on this node: the claim fails rather than vanish
    res = d.build()
    items = _ok(b.save(str(tmp_path)))
    assert [i["id"] for i in items.values() if not i["ok"]] == ["div_fc_mid"]
    assert abs(res["op"]["mid"] - 10 * 500 / 3500) < 1e-9  # R2 ∥ R3 through the inductor
    assert {"rc_op", "rc_ac_out", "rc_tran_out", "rc_fc_out", "rc_fcf_out", "div_op"} <= set(items)
    assert "R1 in out 1000" in open(tmp_path / "rc.cir").read()


def test_a_wrong_corner_claim_fails(tmp_path):
    from provebench.circuit import Circuit

    b = Bench("c")
    c = Circuit(b, "rc", "RC")
    c.V("V1", "in", "0", ac=1)
    c.R("R1", "in", "out", 1e3)
    c.C("C1", "out", "0", 100e-9)
    c.ac("out", 10, 1e6)
    c.cutoff("out", claim=1700)
    c.build()
    assert not _ok(b.save(str(tmp_path)))["rc_fc_out"]["ok"]


def test_optics_spectra_two_ways(tmp_path):
    from provebench.optics import Ring, ThinFilm

    b = Bench("o")
    ar = ThinFilm(b, "ar", "AR", n0=1.0, ns=1.52)
    ar.layer("MgF2", 1.38, 550 / (4 * 1.38))
    ar.reflectance(550, claim=1.26)
    ar.build()
    # A single quarter-wave MgF2 layer on glass: R = ((n0 ns − n²)/(n0 ns + n²))² = 1.26 %.
    m = ThinFilm(b, "m", "Mirror", wl=(450, 750))
    m.quarter_wave_mirror(2.35, 1.46, 6, 600)
    m.reflectance(600, claim=50)  # wrong on purpose
    m.build()
    r = Ring(b, "ring", "Ring", radius_um=10, n_eff=2.4, n_g=4.2, r_self=0.997, loss_db_cm=3)
    r.fsr(claim=9.08)
    r.q()
    r.build()
    items = _ok(b.save(str(tmp_path)))
    bad = sorted(i["id"] for i in items.values() if not i["ok"])
    assert bad == ["m_R600"], bad
    assert items["m_band"]["ok"] and items["ring_q"]["ok"] and items["ring_fsr"]["ok"]
    assert os.path.exists(tmp_path / "ring_spectrum.csv")


def test_statistics_two_ways(tmp_path):
    import numpy as np

    from provebench.data import Data

    rng = np.random.default_rng(1)
    x = rng.uniform(0, 10, 30)
    y = 2 + 3 * x + rng.normal(0, 1, 30)
    b = Bench("d")
    d = Data(b, "d", "D")
    fit = d.regression({"x": x}, y, claim={"x": 3.0})  # claimed to the digits written: 3.0 ± 0.05
    d.compare({"a": rng.normal(0, 1, 20), "b": rng.normal(1, 1, 20)})
    d.histogram(rng.normal(5, 2, 200))
    d.build()
    items = _ok(b.save(str(tmp_path)))
    assert abs(fit["coefs"][1]["value"] - 3) < 0.2
    assert {"d_se_0", "d_stat_1", "d_p_1", "d_mean_2", "d_sd_2"} <= set(items)
    assert all(i["ok"] for i in items.values() if i["id"] != "d_b0_1")


def test_quantum_two_simulations_and_the_bit_order(tmp_path):
    from provebench.quantum import QuantumCircuit

    b = Bench("q")
    QuantumCircuit(b, "flip", "Flip", 2).x(0).probability("10", claim=1).build()
    bell = QuantumCircuit(b, "bell", "Bell", 2).h(0).cx(0, 1).probability("00", claim=0.5).probability("01", claim=0.25)
    bell.build()
    q = QuantumCircuit(b, "qft", "QFT", 3).x(0).x(2).qft().probability("000", claim=0.125)
    data = q.build()
    items = _ok(b.save(str(tmp_path)))
    assert items["flip_p10"]["ok"] and items["bell_p00"]["ok"] and not items["bell_p01"]["ok"]
    assert items["qft_state"]["ok"] and items["qft_unitary"]["ok"]
    assert "entangled: qubits 0, 1" in items["bell_purity"]["detail"]
    assert len(data["steps"]) == len(data["gates"]) + 1
    assert "cx q[0],q[1];" in open(tmp_path / "bell.qasm").read()


def test_orbits_two_propagators(tmp_path):
    from provebench.orbit import Orbits

    b = Bench("o")
    o = Orbits(b, "e", "Earth")
    o.satellite("LEO", a_km=6778.137, e=0.0005, i_deg=51.6)
    o.satellite("HEO", a_km=26600, e=0.74, i_deg=63.4, argp_deg=270)
    o.period("LEO", claim=92.56)
    o.period("HEO", claim=700)  # wrong: 719.6
    o.hohmann(6678.137, 42164, claim_dv=3.89)
    with pytest.raises(ValueError, match="inside Earth"):
        o.satellite("Low", a_km=6000)
    o.build(hours=2, frames=40)
    items = _ok(b.save(str(tmp_path)))
    bad = sorted(i["id"] for i in items.values() if not i["ok"])
    assert bad == ["e_1_T"], bad
    assert items["e_h0_dv"]["ok"] and items["e_0_path"]["ok"] and items["e_1_vp"]["ok"]


def test_assembly_parts_list_mass_and_balance(tmp_path):
    from build123d import Box, Cylinder, Pos

    from provebench.assembly import Assembly

    b = Bench("a")
    b.add("plate", Box(100, 100, 10), name="Plate", group="base", material="steel")  # 785 g
    for k, x in enumerate((-30, 30), 1):
        b.add(f"post_{k}", Pos(x, 0, 30) * Cylinder(5, 50), name=f"Post {k}", group="posts", material="aluminium")
    a = Assembly(b, "a", "Stand")
    a.stage("Base", ["base"], claim=785).stage("Posts", ["posts"]).stage("Nothing", ["ghost"])
    a.mass(claim=900, unit="g")  # wrong: 785 + 2 × 10.6 g
    data = a.build()
    items = _ok(b.save(str(tmp_path)))
    assert items["a_s0"]["ok"] and items["a_s1"]["ok"] and items["a_bom"]["ok"] and items["a_cg"]["ok"]
    assert not items["a_mass"]["ok"] and not items["a_s2"]["ok"]
    assert [(r["name"], r["qty"]) for r in data["rows"]] == [("Plate", 1), ("Post", 2)]
    assert abs(data["cg"][0]) < 1e-6 and data["cg"][2] > 0
    assert "Post" in open(tmp_path / "a_bom.csv", encoding="utf-8").read()


def test_mission_story_and_live(tmp_path):
    import json

    from build123d import Box

    from provebench.mission import Mission

    b = Bench("m")
    live = b.live(str(tmp_path), who="Bot")
    m = Mission(b, "Job", goal="Make a block", live=live)
    m.plan(["Block", "Weigh", "Paint"])
    m.start(0)
    b.add("block", Box(10, 10, 10), material="steel")
    lab = b.annotate("Mass", "mass", ["block"], claim=7.85)
    m.finish(0, "made", checks=[lab], refs=["block"])
    live.publish("block")
    assert json.load(open(tmp_path / "scene.json", encoding="utf-8"))["mission"]["steps"][0]["state"] == "done"
    m.start(1)
    b.twice("w", "Weight", 7.85, 7.85, method_a="a", method_b="b", unit="g")
    m.finish(1, "7.85 g", checks=["w"])
    m.fail(2, "no paint")
    m.claim("Block weighs 7.85 g", check="w").claim("Looks nice")
    m.result("Made, not painted")
    live.done()
    scene = json.load(open(tmp_path / "scene.json", encoding="utf-8"))
    ms = scene["mission"]
    assert [s["state"] for s in ms["steps"]] == ["done", "done", "failed"]
    assert ms["steps"][0]["checks"] == ["ann_a1"]
    assert ms["claims"] == [{"text": "Block weighs 7.85 g", "check": "w"}, {"text": "Looks nice", "check": None}]
    ids = {c["id"]: c["ok"] for c in scene["checks"]["items"]}
    assert ids["ann_a1"] and ids["w"]
    feed = json.load(open(tmp_path / "live.json", encoding="utf-8"))
    assert feed["state"] == "done" and any("reported, not checked" in e["text"] for e in feed["events"])
    with pytest.raises(ValueError):
        m.start(7)


def test_live_preview_then_checked_behind(tmp_path):
    import json
    import time

    from build123d import Box, Pos

    b = Bench("p")
    live = b.live(str(tmp_path), who="Bot")
    preview = live.preview
    live.preview = lambda *a, **kw: (preview(*a, **kw), setattr(live, "_cost", 0))[0]  # see the board test
    b.add("a", Box(10, 10, 10), material="steel")
    b.annotate("Mass", "mass", ["a"], claim=99)  # wrong (7.85 g): red only once checked
    b.twice("t", "Twice", 2.0, 2.0, method_a="x", method_b="y")
    s1 = live.preview("first block")
    assert s1["checks"]["summary"]["preview"] and s1["checks"]["summary"]["pending"] == 3
    assert [i["id"] for i in s1["checks"]["items"]] == ["t"]  # only the bot's own check, already computed
    assert s1["annotations"][0]["status"] == "pending"
    assert "step" not in s1["files"]
    b.add("b", Pos(20, 0, 0) * Box(10, 10, 10), material="steel")
    t = time.time()
    live.preview("second block")
    assert time.time() - t < 5
    assert live.wait(120)
    scene = json.load(open(tmp_path / "scene.json", encoding="utf-8"))
    assert "preview" not in scene["checks"]["summary"]
    assert {p["id"] for p in scene["parts"]} == {"a", "b"}  # the newest state was checked
    assert scene["annotations"][0]["status"] == "mismatch"
    assert scene["files"]["step"] == "model.step"
    feed = json.load(open(tmp_path / "live.json", encoding="utf-8"))
    assert feed["rev"] >= 3 and not feed["checking"]
    assert not (tmp_path / ".checking").exists()
    live.done("ok")
    assert json.load(open(tmp_path / "live.json", encoding="utf-8"))["state"] == "done"


def test_a_simulation_streams_while_it_runs(tmp_path):
    import json

    from provebench.sim import heat_plate

    b = Bench("s")
    live = b.live(str(tmp_path), who="Bot")
    seen = []
    real = live.preview

    def spy(text=None):
        scene = real(text)
        seen.append([(i["id"], i.get("running", False), len(i["times"])) for i in scene["sim"]["items"]])
        return scene

    live.preview = spy
    heat_plate(b, "plate", "Plate", n=21, t_end=5, frames=20, live=live, updates=4)
    assert len(seen) >= 3 and all(s[0][1] for s in seen)  # each preview: the run so far, marked running
    assert [s[0][2] for s in seen] == sorted(s[0][2] for s in seen)  # growing
    live.done("ok")
    items = json.load(open(tmp_path / "scene.json", encoding="utf-8"))["sim"]["items"]
    assert len(items) == 1 and not items[0].get("running") and len(items[0]["times"]) == 20


def test_a_live_bench_shows_every_change_by_itself(tmp_path, monkeypatch):
    """Once live, adding a part or finishing a result is shown without the bot asking."""
    import time as _time
    import types

    from build123d import Box

    from provebench import live as live_mod
    from provebench.molecule import Molecule

    clock = iter(range(0, 10 ** 9, 100))
    monkeypatch.setattr(live_mod, "time", types.SimpleNamespace(time=lambda: next(clock), strftime=_time.strftime,
                                                                sleep=lambda s: None))
    b = Bench("auto")
    live = b.live(str(tmp_path), who="Bot")
    b.add("a", Box(10, 10, 10))
    assert live.rev == 1 and json.load(open(tmp_path / "scene.json"))["parts"][0]["id"] == "a"
    b.add("b", Box(5, 5, 5), at=None)
    assert live.rev >= 2
    Molecule(b, "water", "Water", smiles="O").build()
    scene = json.load(open(tmp_path / "scene.json"))
    assert scene["molecule"]["items"][0]["title"] == "Water"
    assert any(e["text"] == "Ready: Water" for e in json.load(open(tmp_path / "live.json"))["events"])
    live.done()


def test_any_script_can_be_built_live(tmp_path):
    """provebench build --live: the script asks for nothing, yet it is shown while built and ends checked."""
    from provebench.cli import main

    script = tmp_path / "two_boxes.py"
    script.write_text("from build123d import Box, Pos\nbench.add('a', Box(10, 10, 10))\nbench.add('b', Box(5, 5, 5), at=Pos(20, 0, 0))\n")
    out = tmp_path / "out"
    assert main(["build", str(script), "-o", str(out), "--live", "--who", "Tester"]) == 0
    state = json.load(open(out / "live.json"))
    assert state["state"] == "done" and state["who"] == "Tester" and state["rev"] >= 2
    assert len(json.load(open(out / "scene.json"))["parts"]) == 2
