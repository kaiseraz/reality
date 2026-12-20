import math

from provebench import Bench
from provebench import standard as S


def every_part():
    return {
        "socket": S.socket_screw("M5", 16),
        "hex": S.hex_bolt("M6", 20),
        "nut": S.hex_nut("M5"),
        "washer": S.washer("M5"),
        "rivet": S.rivet(3.2, 8),
        "eye": S.eyebolt("M8"),
        "standoff": S.standoff("M3", 10),
        "oring": S.o_ring(40, 2.5),
        "flange": S.flange(120, 80, 8, 104, 12, 5.5, groove=(86, 3, 1.8)),
        "tube": S.tube([(0, 0, 0), (0, 0, 100), (60, 0, 160), (60, 0, 260)], 9.53, 0.89),
        "tube_nut": S.tube_nut(9.53),
        "clamp": S.clamp(9.53),
        "valve": S.ball_valve(8, 60),
        "check": S.check_valve(6, 40),
        "regulator": S.regulator(6),
        "sensor": S.pressure_sensor(),
    }


def test_every_standard_part_is_made_step_by_step_and_named():
    for key, h in every_part().items():
        assert h.steps and h.name and h.material, key
        assert h.problems(h.shape) == [], (key, h.problems(h.shape))
        assert h.shape.volume > 0, key


def test_iso_sizes_come_out_of_the_table():
    s = S.socket_screw("M5", 16)
    bb = s.shape.bounding_box()
    assert abs(bb.max.Z - 5.0) < 1e-6 and abs(bb.min.Z + 16) < 1e-6  # head k = 5 above, shank 16 below
    assert abs((bb.max.X - bb.min.X) - 8.5) < 1e-3  # head dk = 8.5
    assert s.name == "Socket head cap screw ISO 4762 M5×16"
    w = S.washer("M5")
    assert abs(w.shape.volume - math.pi * (5.0**2 - 2.65**2) * 1.0) < 1e-3
    nut = S.hex_nut("M8")
    bb = nut.shape.bounding_box()
    assert abs((bb.max.Y - bb.min.Y) - 13.0) < 1e-3 and abs(bb.max.Z - 6.8) < 1e-6  # 13 AF, m = 6.8


def test_fasten_puts_screws_washers_and_nuts_on_a_bolt_circle():
    b = Bench("joint")
    pts = S.circle_points(104, 12, z=8)
    ids = S.fasten(b, "flange", pts, (0, 0, 1), size="M5", length=20, grip=16, group="joint")
    assert len(ids) == 12 * 4
    screw = b.parts["flange_screw_1"]
    assert screw.name.startswith("Socket head cap screw ISO 4762 M5") and screw.material == "stainless"
    bb = screw.shape.bounding_box()
    assert abs(bb.min.Z - (8 + 1.0 - 20)) < 1e-6  # on the washer (1 mm), shank 20 down
    nut = b.parts["flange_nut_1"].shape.bounding_box()
    assert abs(nut.max.Z - (8 - 16 - 1.0)) < 1e-6  # under the clamped 16 mm and its washer
    assert b.parts["flange_nut_3"].explode["dir"] == [0.0, 0.0, -1.0]
