import json
import os
import runpy

import pytest

from provebench import Bench
from provebench.pcb import Board, Layer, passive, qfn
from provebench.pcbcheck import gap, outline, plane_shape


def four_layer():
    return [
        Layer("L1", "signal", 0.035, 0.2, kicad="F.Cu"),
        Layer("L2", "plane", 0.035, 1.0, net="GND", kicad="In1.Cu"),
        Layer("L3", "plane", 0.035, 0.2, net="3V3", kicad="In2.Cu"),
        Layer("L4", "signal", 0.035, 0.0, kicad="B.Cu"),
    ]


def small_board(bench=None):
    b = bench or Bench("small")
    pcb = Board(b, "pcb", size=(16, 12), layers=four_layer(), holes=[(-6, -4), (6, 4)], hole_d=2.0)
    pcb.place("U1", qfn(16, size=3.0), (-2, 0))
    pcb.place("R1", passive("0402"), (4, 2))
    pcb.place("C1", passive("0402"), (4, -2), side="bottom")
    pcb.connect("A", "U1.9", "R1.1")
    pcb.connect("B", "U1.10", "C1.1")
    pcb.connect("GND", "U1.EP", "R1.2", "C1.2")
    pcb.connect("3V3", "U1.1")
    return b, pcb


def test_gap_closed_form():
    assert gap(("seg", 0, 0, 1, 0, 0.1), ("seg", 0, 1, 1, 1, 0.1)) == pytest.approx(0.8)
    assert gap(("seg", 0, 0, 2, 0, 0.1), ("seg", 1, -1, 1, 1, 0.1)) == 0.0  # crossing
    assert gap(("rect", 0, 0, 2, 2), ("circ", 3, 0, 0.5)) == pytest.approx(1.5)
    assert gap(("rect", 0, 0, 2, 2), ("circ", 2, 2, 0.5)) == pytest.approx(2 ** 0.5 - 0.5)
    assert gap(("rect", 0, 0, 2, 2), ("rect", 0.5, 0, 0.2, 0.2)) == 0.0  # inside
    assert gap(("circ", 0, 0, 1), ("circ", 3, 4, 1)) == pytest.approx(3.0)


def test_a_small_board_routes_clean(tmp_path):
    b, pcb = small_board()
    pcb.build()
    scene = b.save(str(tmp_path))
    assert scene["checks"]["summary"]["failed"] == 0, [i for i in scene["checks"]["items"] if not i["ok"]]
    p = scene["pcb"]
    assert p["checks"]["open"] == {"geos": [], "own": []} and not p["checks"]["unrouted"]
    assert p["checks"]["clearance"]["geos"] >= 0.12 and p["checks"]["clearance"]["own"] >= 0.12
    assert abs(p["checks"]["clearance"]["geos"] - p["checks"]["clearance"]["own"]) < 1e-3
    assert [l["name"] for l in p["layers"]] == ["L1", "L2", "L3", "L4"]
    assert p["thickness"] == pytest.approx(4 * 0.035 + 1.4)
    ann = {a["label"]: a for a in scene["annotations"]}
    assert ann["Board thickness"]["status"] == "verified" and ann["Mounting hole"]["status"] == "verified"
    # Every part of the stack fans out upwards, the top one furthest.
    ex = {x["id"]: x["explode"] for x in scene["parts"]}
    assert ex["pcb_layer_l1"]["distance"] > ex["pcb_layer_l2"]["distance"] > ex["pcb_layer_l4"]["distance"] == 0
    for name in ["layer_L1.svg", "layer_L4.svg", "board.kicad_pcb", "board.kicad_pro"]:
        assert os.path.exists(tmp_path / name)
    kicad = open(tmp_path / "board.kicad_pcb", encoding="utf-8").read()
    assert kicad.count("(footprint ") == 3 + 2 and '(zone (net' in kicad and "(filled_polygon" in kicad
    assert json.load(open(tmp_path / "board.kicad_pro"))["net_settings"]["classes"][0]["clearance"] == 0.12


def test_a_short_is_found_by_both_methods():
    b, pcb = small_board()
    pcb.route()
    t = next(t for t in pcb.tracks if t.net == "A")
    # Lay net B's track on top of net A's.
    from provebench.pcb import Track

    pcb.tracks.append(Track("B", t.layer, list(t.pts), t.width))
    r = pcb.check()
    assert r["shorts"]["geos"] and r["shorts"]["own"]
    assert r["clearance"]["geos"] == 0 and r["clearance"]["own"] == 0


def test_an_open_net_is_found_by_both_methods():
    b, pcb = small_board()
    pcb.route()
    pcb.tracks = [t for t in pcb.tracks if t.net != "A"]
    r = pcb.check()
    assert "A" in r["open"]["geos"] and "A" in r["open"]["own"]


def test_planes_clear_foreign_vias():
    b, pcb = small_board()
    pcb.route()
    gnd = pcb.layers[1]
    fill = plane_shape(pcb, gnd)
    from shapely.geometry import Point

    for v in pcb.vias:
        d = fill.distance(Point(v.x, v.y).buffer(pcb.via_d / 2, quad_segs=64))
        if v.net == "GND":
            assert fill.contains(Point(v.x, v.y))
        else:
            assert d >= 0.199
    assert fill.within(outline(pcb))


def test_authoring_errors():
    b = Bench()
    pcb = Board(b, "pcb", size=(10, 10), layers=four_layer())
    with pytest.raises(ValueError, match="off the board"):
        pcb.place("U1", qfn(16, size=3.0), (4.5, 0))
    pcb.place("R1", passive("0402"), (0, 0))
    with pytest.raises(ValueError, match="no pin"):
        pcb.connect("A", "R1.3")
    pcb.connect("A", "R1.1")
    with pytest.raises(ValueError, match="already on net"):
        pcb.connect("B", "R1.1")
    with pytest.raises(ValueError, match="must fit the grid"):
        Board(b, "pcb2", size=(10, 10), track=0.2, clearance=0.1, grid=0.25)


def test_the_compute_module_example(tmp_path):
    b = Bench()
    root = os.path.join(os.path.dirname(__file__), "..", "..", "examples", "compute_module.py")
    runpy.run_path(root, init_globals={"bench": b})
    scene = b.save(str(tmp_path))
    assert scene["checks"]["summary"]["failed"] == 0
    p = scene["pcb"]
    assert len(p["layers"]) == 8 and p["stats"]["nets"] == 60 and p["stats"]["components"] == 39
    assert not p["checks"]["unrouted"] and all(l["islands"] == 1 for l in p["checks"]["layers"] if l["kind"] == "plane")


def test_a_live_board_shows_itself_while_it_is_built(tmp_path, monkeypatch):
    """Nothing in the board code asks to be shown: a live bench shows the stack, each part placed and the copper as it is routed."""
    import time as _time
    import types

    from provebench import live as live_mod

    clock = iter(range(0, 10 ** 9, 100))  # every step far apart: nothing held back
    monkeypatch.setattr(live_mod, "time", types.SimpleNamespace(time=lambda: next(clock), strftime=_time.strftime,
                                                                sleep=lambda s: None))
    b = Bench("small")
    live = b.live(str(tmp_path), who="PCB bot")
    shown = []
    preview = live.preview

    def spy(text=None, **kw):
        scene = preview(text, **kw)
        live._cost = 0  # the fake clock makes showing look slow; nothing is to be held back here
        p = scene.get("pcb") or {}
        shown.append((len(scene["parts"]), (p.get("live") or {}).get("stage"), len(p.get("components", [])),
                      len(p.get("tracks", [])), len(p.get("vias", []))))
        return scene

    live.preview = spy
    b, pcb = small_board(b)
    pcb.build()
    scene = live.done("Board built")
    stages = [s[1] for s in shown]
    assert stages[0] in (None, "placing") and "routing" in stages and "routed" in stages
    placed = [s[2] for s in shown if s[1] == "placing"]
    assert placed == sorted(placed) and placed[-1] == 3 and len(set(placed)) == 3  # one part after another
    routed = [s[3] + s[4] for s in shown if s[1] == "routing"]
    assert len(set(routed)) > 2 and routed[-1] > routed[0]  # the copper grows net by net
    assert "live" not in scene["pcb"] and scene["pcb"]["checks"] is not None  # the built board, checked in full
    assert scene["checks"]["summary"]["failed"] == 0 and not scene["checks"]["summary"].get("preview")
    state = json.load(open(tmp_path / "live.json"))
    assert state["state"] == "done" and any("Routing" in e["text"] for e in state["events"])
