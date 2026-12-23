"""A board read from a KiCad file: what the bench makes of it, without drawing any solid."""

import math

import pytest

from provebench import Bench
from provebench.kicad import board_from_kicad, parse
from provebench.pcbcheck import _poly, gap

BOARD = """
(kicad_pcb
  (version 20240108)
  (generator "test")
  (general (thickness 1.6))
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (37 "F.SilkS" user) (44 "Edge.Cuts" user))
  (setup (clearance 0.2))
  (net 0 "")
  (net 1 "VCC")
  (net 2 "GND")
  (gr_line (start 10 10) (end 60 10) (layer "Edge.Cuts"))
  (gr_line (start 60 10) (end 60 50) (layer "Edge.Cuts"))
  (gr_arc (start 60 50) (mid 59.707 50.707) (end 59 51) (layer "Edge.Cuts"))
  (gr_line (start 59 51) (end 10 51) (layer "Edge.Cuts"))
  (footprint "Resistor_SMD:R_0603_1608Metric"
    (layer "F.Cu")
    (at 20 20)
    (property "Reference" "R1" (at 0 0 0) (layer "F.SilkS"))
    (property "Value" "10k" (at 0 0 0) (layer "F.Fab"))
    (fp_line (start -0.8 -0.4) (end 0.8 0.4) (layer "F.Fab"))
    (pad "1" smd roundrect (at -0.825 0) (size 0.8 0.95) (layers "F.Cu" "F.Mask" "F.Paste")
      (roundrect_rratio 0.25) (net 1 "VCC"))
    (pad "2" smd roundrect (at 0.825 0) (size 0.8 0.95) (layers "F.Cu" "F.Mask" "F.Paste")
      (roundrect_rratio 0.25) (net 2 "GND"))
  )
  (footprint "Resistor_SMD:R_0603_1608Metric"
    (layer "B.Cu")
    (at 30 40 90)
    (property "Reference" "R2" (at 0 0 0) (layer "B.SilkS"))
    (property "Value" "1k" (at 0 0 0) (layer "B.Fab"))
    (fp_line (start -0.4 -0.8) (end 0.4 0.8) (layer "B.Fab"))
    (pad "1" smd rect (at -0.825 0 90) (size 0.8 0.95) (layers "B.Cu" "B.Mask"))
    (pad "2" smd rect (at 0.825 0 90) (size 0.8 0.95) (layers "B.Cu" "B.Mask"))
  )
  (footprint "Connector:PinHeader_1x02"
    (layer "F.Cu")
    (at 40 30 0)
    (property "Reference" "J1" (at 0 0 0) (layer "F.SilkS"))
    (property "Value" "CONN" (at 0 0 0) (layer "F.Fab"))
    (fp_line (start -2.5 -1.5) (end 2.5 1.5) (layer "F.Fab"))
    (pad "1" thru_hole circle (at 0 0) (size 1.6 1.6) (drill 0.9) (layers "*.Cu" "*.Mask")
      (net 1 "VCC"))
    (pad "2" thru_hole circle (at 2.54 0) (size 1.6 1.6) (drill 0.9) (layers "*.Cu" "*.Mask")
      (net 2 "GND"))
    (pad "" np_thru_hole circle (at -3 0) (size 3.2 3.2) (drill 3.2) (layers "*.Mask"))
  )
  (segment (start 19.175 20) (end 19.175 30) (width 0.25) (layer "F.Cu") (net 1))
  (segment (start 19.175 30) (end 40 30) (width 0.25) (layer "F.Cu") (net 1))
  (segment (start 20.825 20) (end 42.54 20) (width 0.25) (layer "B.Cu") (net 2))
  (segment (start 42.54 20) (end 42.54 30) (width 0.25) (layer "B.Cu") (net 2))
  (via (at 20.825 20) (size 0.8) (drill 0.4) (layers "F.Cu" "B.Cu") (net 2))
  (zone (net 2) (net_name "GND") (layer "B.Cu") (fill yes))
)
"""


@pytest.fixture
def board(tmp_path):
    path = tmp_path / "board.kicad_pcb"
    path.write_text(BOARD, encoding="utf-8")
    return board_from_kicad(Bench("Imported"), str(path), title="Imported")


def test_parse_keeps_names_and_numbers():
    root = parse(BOARD)
    assert root.name == "kicad_pcb"
    assert root.first("general").first("thickness").number() == 1.6
    assert [n.value(1) for n in root.all("net")][1:] == ["VCC", "GND"]


def test_the_outline_gives_size_and_corner(board):
    assert board.size == (50.0, 41.0)
    assert board.corner == pytest.approx(1.0, abs=0.01)
    assert board.thickness == pytest.approx(1.6, abs=1e-6)


def test_every_part_comes_with_its_pads_and_nets(board):
    assert sorted(board.components) == ["J1", "R1", "R2"]
    r1 = board.components["R1"]
    assert r1.value == "10k"
    assert r1.fp.kind == "chip"
    assert r1.fp.body[:2] == (1.6, 0.8)
    # The fabrication outline is the body, turned back out of the board's frame: R2 lies across.
    assert board.components["R2"].fp.body[:2] == (1.6, 0.8)
    assert board.components["R2"].side == "bottom"
    assert board.net_of("R1", "1") == "VCC"
    assert sorted(board.nets) == ["GND", "VCC"]
    assert sorted(board.nets["VCC"]) == ["J1.1", "R1.1"]


def test_a_pad_is_round_when_the_file_says_so(board):
    j1 = board.components["J1"]
    pad = next(p for p in j1.fp.pads if p.name == "1")
    assert pad.corner == pytest.approx(0.8)
    assert j1.pad_primitive(pad)[0] == "circ"
    r1 = board.components["R1"]
    rounded = r1.pad_primitive(r1.fp.pads[0])
    assert rounded[0] == "rrect"
    assert rounded[5] == pytest.approx(0.2)


def test_a_hole_without_copper_is_a_hole_not_a_pad(board):
    assert len(board.holes) == 1
    assert board.holes[0] == (2.0, 0.5)
    assert board.hole_d == 3.2
    assert all(p.name for p in board.components["J1"].fp.pads)


def test_tracks_and_vias_come_over_with_the_board_centred(board):
    assert len(board.tracks) == 4
    assert {t.layer for t in board.tracks} == {"F", "B"}
    # The board's middle is the origin and y points up, as the bench holds a board.
    first = next(t for t in board.tracks if t.net == "VCC")
    assert first.pts[0] == (19.175 - 35, -(20 - 30.5))
    # One via of its own, and the two plated pads of the header.
    assert len(board.vias) == 3
    assert [v.net for v in board.vias].count("GND") == 2


def test_what_was_not_read_is_named(board):
    assert board.imported["generator"] == "test"
    assert board.imported["poured_by_kicad"] == ["GND"]
    assert board.unread_nets == ["GND"]
    assert "zone fills (poured copper)" in board.imported["not_read"]
    # A poured net is left out of the unrouted list: its copper was never read.
    assert not any(u.startswith("GND") for u in board.unrouted)


def test_the_pins_of_a_net_sit_on_its_copper(board):
    for net in ("VCC",):
        for pin in board.nets[net]:
            comp, pad = board.pin(pin)
            x, y, _, _ = comp.pad_world(pad)
            near = min(
                min(math.dist((x, y), p) for p in t.pts) for t in board.tracks if t.net == net
            )
            assert near < 0.5, f"{pin} of {net} has no copper of its own near it"


def test_a_rounded_pad_keeps_less_copper_than_a_square_one():
    # The corner a roundrect cuts away is room for a track; a square would claim it, and a board
    # read as squares would call a sound layout a short.
    square = ("rect", 0.0, 0.0, 1.6, 1.6)
    rounded = ("rrect", 0.0, 0.0, 1.6, 1.6, 0.4)
    track = ("seg", 0.9, 0.9, 3.0, 3.0, 0.15)
    assert gap(square, track) == pytest.approx(0.0, abs=1e-9)
    assert gap(rounded, track) == pytest.approx(0.157, abs=0.002)
    # Both methods say the same of it.
    assert _poly(rounded).distance(_poly(track)) == pytest.approx(gap(rounded, track), abs=1e-3)
