"""
The sketch of a small liquid rocket, 3.4 m tall: what a team agrees on before anybody builds.
Every slot has a place, a space, a highest mass and its interfaces; the engine is divided further.

    python examples/rocket_sketch.py out/rocket-sketch
"""

import sys

from provebench.sketch import build, summary_of

OD, ID = 160, 156  # the skin
JOINTS = {"thrust_ring": 460, "ring_mid": 1200, "ring_ox": 2000, "ring_av": 2300, "bulkhead": 2540}


def skin(id, name, z0, z1, mass, job):
    return {"id": id, "name": name, "in": "airframe", "job": job, "material": "aluminium",
            "shape": {"type": "cylinder", "d": OD, "bore": ID, "h": z1 - z0}, "at": [0, 0, z0], "max_mass_g": mass}


def ring(id, name, z, bore, mass, holes=(), h=20, job=""):
    return {"id": id, "name": name, "in": "airframe", "job": job, "material": "aluminium", "max_mass_g": mass,
            "shape": {"type": "plate", "d": ID, "h": h, "holes": [*([[0, 0, bore]] if bore else []), *holes]},
            "at": [0, 0, z]}


def radial(id, a, b, z, count=12, size="M4"):
    return {"id": id, "kind": "bolts", "between": [a, b], "at": [0, 0, z], "d": ID, "count": count, "size": size,
            "radial": True, "carries": "holds the airframe together"}


SLOTS = [
    # ── the engine, divided ──
    {"id": "engine", "name": "Engine", "shape": {"type": "cylinder", "d": ID, "h": 450}, "job": "1.5 kN for 12 s"},
    {"id": "nozzle", "name": "Nozzle", "in": "engine", "material": "graphite", "max_mass_g": 1500,
     "shape": {"type": "bell", "d_in": 90, "d_throat": 34, "d_exit": 96, "h": 170, "wall": 4}},
    {"id": "chamber", "name": "Combustion chamber", "in": "engine", "material": "inconel", "at": [0, 0, 170], "max_mass_g": 2600,
     "shape": {"type": "profile", "points": [[45, 0], [49, 0], [49, 145], [64, 145], [64, 160], [45, 160]]},
     "job": "burns ethanol and nitrous oxide at 25 bar"},
    {"id": "injector", "name": "Injector", "in": "engine", "material": "stainless", "at": [0, 0, 330], "max_mass_g": 2300,
     "shape": {"type": "cylinder", "d": 130, "h": 22}},
    {"id": "igniter", "name": "Igniter", "in": "engine", "at": [0, 0, 352], "max_mass_g": 60,
     "shape": {"type": "cylinder", "d": 16, "h": 40}},
    {"id": "fuel_valve", "name": "Fuel valve", "in": "engine", "at": [38, 0, 352], "max_mass_g": 420,
     "shape": {"type": "box", "size": [36, 36, 50]}},
    {"id": "ox_valve", "name": "Oxidiser valve", "in": "engine", "at": [-38, 0, 352], "max_mass_g": 420,
     "shape": {"type": "box", "size": [36, 36, 50]}},
    {"id": "strut", "name": "Thrust strut", "in": "engine", "at": [57, 0, 352], "ring": {"n": 4, "start": 45}, "max_mass_g": 70,
     "material": "aluminium", "shape": {"type": "cylinder", "d": 12, "h": 98}},
    # ── the airframe ──
    {"id": "airframe", "name": "Airframe"},
    skin("engine_bay", "Engine bay skin", 100, 460, 1100, "carries the fins"),
    skin("fuel_skin", "Fuel section skin", 460, 1200, 2200, "carries thrust past the fuel tank"),
    skin("ox_skin", "Oxidiser section skin", 1200, 2000, 2400, "carries thrust past the oxidiser tank"),
    skin("pressure_skin", "Pressure bay skin", 2000, 2300, 950, ""),
    skin("avionics_skin", "Avionics bay skin", 2300, 2540, 750, "lets the radio through"),
    skin("recovery_skin", "Recovery bay skin", 2540, 2900, 1100, "opens at the nose"),
    ring("aft_ring", "Aft ring", 100, 120, 300, h=12),
    ring("thrust_ring", "Thrust ring", 450, 96, 750, [[-71, 0, 9]], job="takes the engine's thrust into the skin"),
    ring("ring_mid", "Middle ring", 1190, 96, 700, [[71, 0, 7]]),
    ring("ring_ox", "Upper ring", 1990, 96, 700),
    ring("ring_av", "Avionics ring", 2290, 60, 900),
    ring("bulkhead", "Recovery bulkhead", 2530, 0, 1100, job="takes the parachutes' pull"),
    {"id": "fin", "name": "Fin", "in": "airframe", "material": "cfrp", "at": [80, 3, 120], "axis": [0, -1, 0],
     "ring": {"n": 4}, "max_mass_g": 260, "job": "keeps it stable",
     "shape": {"type": "plate", "outline": [[0, 0], [125, -45], [125, 55], [0, 250]], "h": 6}},
    {"id": "rail_button", "name": "Rail button", "in": "airframe", "at": [56.5685, 56.5685, 300], "axis": [1, 1, 0],
     "row": {"n": 2, "step": [0, 0, 1200]}, "max_mass_g": 20, "shape": {"type": "cylinder", "d": 20, "h": 12}},
    {"id": "nose_coupler", "name": "Nose coupler", "in": "airframe", "at": [0, 0, 2850], "max_mass_g": 260,
     "shape": {"type": "cylinder", "d": ID, "bore": 150, "h": 50}},
    {"id": "nose", "name": "Nose cone", "in": "airframe", "material": "gfrp", "at": [0, 0, 2900], "max_mass_g": 900,
     "shape": {"type": "nose", "d": OD, "h": 480, "wall": 2}},
    # ── tanks and what feeds the engine ──
    {"id": "tanks", "name": "Tanks and lines"},
    {"id": "fuel_tank", "name": "Fuel tank", "in": "tanks", "material": "aluminium", "at": [0, 0, 470], "max_mass_g": 3200,
     "shape": {"type": "tank", "d": 126, "h": 670, "wall": 3, "dome": 40}, "job": "7 l of ethanol at 35 bar"},
    {"id": "fuel_skirt", "name": "Fuel tank skirt", "in": "tanks", "material": "aluminium", "at": [0, 0, 470], "max_mass_g": 260,
     "shape": {"type": "cylinder", "d": 130, "bore": 126, "h": 80}},
    {"id": "fuel_collar", "name": "Fuel tank collar", "in": "tanks", "at": [0, 0, 1080], "max_mass_g": 130,
     "shape": {"type": "plate", "d": ID, "h": 6, "holes": [[0, 0, 126], [-71, 0, 9]]}},
    {"id": "ox_tank", "name": "Oxidiser tank", "in": "tanks", "material": "aluminium", "at": [0, 0, 1250], "max_mass_g": 3300,
     "shape": {"type": "tank", "d": 126, "h": 700, "wall": 3, "dome": 40}, "job": "8 l of nitrous oxide at 35 bar"},
    {"id": "ox_skirt", "name": "Oxidiser tank skirt", "in": "tanks", "material": "aluminium", "at": [0, 0, 1210], "max_mass_g": 340,
     "shape": {"type": "cylinder", "d": 130, "bore": 126, "h": 105}},
    {"id": "ox_collar", "name": "Oxidiser tank collar", "in": "tanks", "at": [0, 0, 1890], "max_mass_g": 130,
     "shape": {"type": "plate", "d": ID, "h": 6, "holes": [[0, 0, 126], [71, 0, 7]]}},
    {"id": "fuel_line", "name": "Fuel line", "in": "tanks", "material": "stainless", "max_mass_g": 60,
     "shape": {"type": "pipe", "path": [[38, 0, 402], [38, 0, 428], [0, 0, 444], [0, 0, 470]], "d": 12, "bore": 10}},
    {"id": "ox_line", "name": "Oxidiser line", "in": "tanks", "material": "stainless", "max_mass_g": 260,
     "shape": {"type": "pipe", "path": [[-38, 0, 402], [-38, 0, 420], [-71, 0, 438], [-71, 0, 1176], [0, 0, 1176], [0, 0, 1250]],
               "d": 8, "bore": 6}},
    # ── pressure ──
    {"id": "pressure", "name": "Pressure system"},
    {"id": "bottle", "name": "Nitrogen bottle", "in": "pressure", "material": "cfrp", "at": [0, 0, 2030], "max_mass_g": 1500,
     "shape": {"type": "tank", "d": 120, "h": 240, "wall": 6, "dome": 40}, "job": "2 l at 200 bar"},
    {"id": "cradle", "name": "Bottle cradle", "in": "pressure", "at": [0, 0, 2010], "max_mass_g": 260,
     "shape": {"type": "cylinder", "d": 126, "bore": 120, "h": 90}},
    {"id": "regulator", "name": "Pressure regulator", "in": "pressure", "at": [0, 0, 1950], "max_mass_g": 260,
     "shape": {"type": "box", "size": [34, 34, 30]}},
    {"id": "bottle_line", "name": "Bottle line", "in": "pressure", "at": [0, 0, 1980], "max_mass_g": 30,
     "shape": {"type": "cylinder", "d": 8, "bore": 5, "h": 50}},
    {"id": "fuel_pressure_line", "name": "Fuel pressure line", "in": "pressure", "max_mass_g": 160,
     "shape": {"type": "pipe", "path": [[17, 0, 1965], [71, 0, 1965], [71, 0, 1158], [0, 0, 1158], [0, 0, 1140]], "d": 6, "bore": 4}},
    # ── avionics ──
    {"id": "avionics", "name": "Avionics"},
    {"id": "sled", "name": "Avionics sled", "in": "avionics", "material": "gfrp", "at": [0, 0, 2310], "max_mass_g": 200,
     "shape": {"type": "box", "size": [100, 4, 210]}},
    {"id": "computer", "name": "Flight computer", "in": "avionics", "at": [0, 8, 2325], "max_mass_g": 120,
     "shape": {"type": "box", "size": [70, 12, 90]}, "job": "opens the valves, logs, fires the parachutes"},
    {"id": "radio", "name": "Radio", "in": "avionics", "at": [0, 7, 2435], "max_mass_g": 60,
     "shape": {"type": "box", "size": [50, 10, 60]}},
    {"id": "battery", "name": "Battery", "in": "avionics", "at": [0, -15, 2330], "max_mass_g": 420,
     "shape": {"type": "box", "size": [60, 26, 80]}},
    # ── recovery ──
    {"id": "recovery", "name": "Recovery"},
    {"id": "eye", "name": "Shock cord eye", "in": "recovery", "material": "steel", "at": [-50, 0, 2550], "max_mass_g": 60,
     "shape": {"type": "cylinder", "d": 14, "h": 18}},
    {"id": "charge", "name": "Ejection charge", "in": "recovery", "at": [50, 0, 2550], "max_mass_g": 40,
     "shape": {"type": "cylinder", "d": 26, "h": 18}},
    {"id": "main_chute", "name": "Main parachute", "in": "recovery", "material": "nylon_fabric", "at": [0, 0, 2570], "max_mass_g": 900,
     "shape": {"type": "cylinder", "d": 148, "h": 160}},
    {"id": "drogue", "name": "Drogue parachute", "in": "recovery", "material": "nylon_fabric", "at": [0, 0, 2735], "max_mass_g": 200,
     "shape": {"type": "cylinder", "d": 120, "h": 70}},
    {"id": "nose_plate", "name": "Nose plate", "in": "recovery", "at": [0, 0, 2936], "max_mass_g": 320,
     "shape": {"type": "plate", "d": 154, "h": 6}},
    {"id": "tracker", "name": "GPS tracker", "in": "recovery", "at": [0, 0, 2942], "max_mass_g": 110,
     "shape": {"type": "box", "size": [50, 30, 60]}},
]

INTERFACES = [
    {"id": "nozzle_weld", "kind": "weld", "between": ["nozzle", "chamber"], "at": [0, 0, 170], "d": 94, "carries": "25 bar"},
    {"id": "chamber_bolts", "kind": "bolts", "between": ["chamber", "injector"], "at": [0, 0, 330], "d": 112, "count": 12,
     "size": "M6", "carries": "25 bar, 16 kN"},
    {"id": "igniter_thread", "kind": "thread", "between": ["injector", "igniter"], "at": [0, 0, 352], "size": "M10"},
    *({"id": f"{v}_bolts", "kind": "bolts", "between": ["injector", v], "at": [x, 0, 352], "size": "M4",
       "points": [[13, 13], [-13, 13], [13, -13], [-13, -13]], "carries": "35 bar"} for v, x in (("fuel_valve", 38), ("ox_valve", -38))),
    {"id": "strut_low", "kind": "thread", "between": ["injector", "strut"], "at": [57, 0, 352], "ring": {"n": 4, "start": 45},
     "size": "M6", "carries": "1.5 kN thrust"},
    {"id": "strut_top", "kind": "thread", "between": ["strut", "thrust_ring"], "at": [57, 0, 450], "ring": {"n": 4, "start": 45},
     "size": "M6", "carries": "1.5 kN thrust"},
    radial("aft_screws", "aft_ring", "engine_bay", 106, 8),
    *(radial(f"{r}_{side}", r, s, z + dz) for (r, z), (below, above) in zip(JOINTS.items(), [
        ("engine_bay", "fuel_skin"), ("fuel_skin", "ox_skin"), ("ox_skin", "pressure_skin"), ("pressure_skin", "avionics_skin"),
        ("avionics_skin", "recovery_skin")]) for side, s, dz in (("low", below, -5), ("top", above, 5))),
    {"id": "fin_root", "kind": "glue", "between": ["fin", "engine_bay"], "at": [80, 0, 240], "axis": [1, 0, 0],
     "points": [[0, -100], [0, 0], [0, 100]], "ring": {"n": 4}, "carries": "air loads"},
    *({"id": f"button_{n}", "kind": "bolts", "between": ["rail_button", s], "at": [56.5685, 56.5685, z], "axis": [1, 1, 0], "size": "M5"}
      for n, s, z in ((1, "engine_bay", 300), (2, "ox_skin", 1500))),
    {"id": "coupler_glue", "kind": "glue", "between": ["nose_coupler", "recovery_skin"], "at": [0, 0, 2875], "d": ID},
    {"id": "nose_fit", "kind": "fit", "between": ["nose", "nose_coupler"], "at": [0, 0, 2900], "d": ID,
     "carries": "comes off when the charge fires"},
    {"id": "fuel_weld", "kind": "weld", "between": ["fuel_tank", "fuel_skirt"], "at": [0, 0, 530], "d": 126},
    {"id": "fuel_seat", "kind": "bolts", "between": ["fuel_skirt", "thrust_ring"], "at": [0, 0, 470], "d": 128, "count": 8, "size": "M2"},
    {"id": "fuel_guide", "kind": "fit", "between": ["fuel_tank", "fuel_collar"], "at": [0, 0, 1083], "d": 126, "note": "slides as the tank grows"},
    radial("fuel_collar_screws", "fuel_collar", "fuel_skin", 1083, 6, "M3"),
    {"id": "ox_weld", "kind": "weld", "between": ["ox_tank", "ox_skirt"], "at": [0, 0, 1305], "d": 126},
    {"id": "ox_seat", "kind": "bolts", "between": ["ox_skirt", "ring_mid"], "at": [0, 0, 1210], "d": 128, "count": 8, "size": "M2"},
    {"id": "ox_guide", "kind": "fit", "between": ["ox_tank", "ox_collar"], "at": [0, 0, 1893], "d": 126},
    radial("ox_collar_screws", "ox_collar", "ox_skin", 1893, 6, "M3"),
    {"id": "fuel_in", "kind": "pipe", "between": ["fuel_line", "fuel_valve"], "at": [38, 0, 402], "d": 11, "carries": "0.4 kg/s ethanol"},
    {"id": "fuel_out", "kind": "pipe", "between": ["fuel_tank", "fuel_line"], "at": [0, 0, 470]},
    {"id": "ox_in", "kind": "pipe", "between": ["ox_line", "ox_valve"], "at": [-38, 0, 402], "d": 7, "carries": "0.6 kg/s nitrous oxide"},
    {"id": "ox_out", "kind": "pipe", "between": ["ox_tank", "ox_line"], "at": [0, 0, 1250]},
    {"id": "cradle_seat", "kind": "bolts", "between": ["cradle", "ring_ox"], "at": [0, 0, 2010], "d": 123, "count": 6, "size": "M2"},
    {"id": "bottle_fit", "kind": "fit", "between": ["bottle", "cradle"], "at": [0, 0, 2085], "d": 120},
    {"id": "bottle_out", "kind": "pipe", "between": ["bottle", "bottle_line"], "at": [0, 0, 2030], "carries": "200 bar"},
    {"id": "regulator_in", "kind": "pipe", "between": ["bottle_line", "regulator"], "at": [0, 0, 1980], "carries": "200 bar"},
    {"id": "regulator_ox", "kind": "thread", "between": ["regulator", "ox_tank"], "at": [0, 0, 1950], "carries": "35 bar"},
    {"id": "regulator_fuel", "kind": "pipe", "between": ["regulator", "fuel_pressure_line"], "at": [17, 0, 1965], "carries": "35 bar"},
    {"id": "fuel_pressure", "kind": "pipe", "between": ["fuel_pressure_line", "fuel_tank"], "at": [0, 0, 1140], "carries": "35 bar"},
    {"id": "sled_foot", "kind": "bolts", "between": ["sled", "ring_av"], "at": [0, 0, 2310], "points": [[40, 0], [-40, 0]], "size": "M3"},
    {"id": "computer_mount", "kind": "bolts", "between": ["computer", "sled"], "at": [0, 2, 2370], "axis": [0, 1, 0], "size": "M3",
     "points": [[31, 41], [-31, 41], [31, -41], [-31, -41]]},
    {"id": "radio_mount", "kind": "bolts", "between": ["radio", "sled"], "at": [0, 2, 2465], "axis": [0, 1, 0], "size": "M3",
     "points": [[21, 26], [-21, 26], [21, -26], [-21, -26]]},
    {"id": "battery_mount", "kind": "bolts", "between": ["battery", "sled"], "at": [0, -2, 2370], "axis": [0, 1, 0], "size": "M3",
     "points": [[26, 36], [-26, 36], [26, -36], [-26, -36]]},
    {"id": "power", "kind": "cable", "between": ["battery", "computer"], "at": [30, -15, 2370], "to": [35, 8, 2370], "carries": "12 V, 5 A"},
    {"id": "radio_cable", "kind": "cable", "between": ["computer", "radio"], "at": [0, 8, 2415], "to": [0, 8, 2435], "carries": "data"},
    *({"id": f"{v}_cable", "kind": "cable", "between": ["computer", v], "at": [0, 8, 2325], "to": [x, 18, 380], "carries": "opens the valve"}
      for v, x in (("fuel_valve", 38), ("ox_valve", -38))),
    {"id": "eye_thread", "kind": "thread", "between": ["eye", "bulkhead"], "at": [-50, 0, 2550], "size": "M10", "carries": "3 kN when the main opens"},
    {"id": "charge_mount", "kind": "bolts", "between": ["charge", "bulkhead"], "at": [50, 0, 2550], "points": [[9, 0], [-9, 0]], "size": "M3"},
    {"id": "main_cord", "kind": "cable", "between": ["main_chute", "eye"], "at": [-50, 0, 2570], "to": [-50, 0, 2568], "carries": "3 kN"},
    {"id": "drogue_cord", "kind": "cable", "between": ["drogue", "main_chute"], "at": [0, 0, 2735], "to": [0, 0, 2730], "carries": "pulls the main out"},
    {"id": "nose_cord", "kind": "cable", "between": ["nose_plate", "drogue"], "at": [0, 0, 2936], "to": [0, 0, 2805]},
    {"id": "nose_plate_glue", "kind": "glue", "between": ["nose_plate", "nose"], "at": [0, 0, 2939], "d": 154.4},
    {"id": "tracker_mount", "kind": "bolts", "between": ["tracker", "nose_plate"], "at": [0, 0, 2942], "size": "M3",
     "points": [[20, 10], [-20, 10], [20, -10], [-20, -10]]},
]

SKETCH = {
    "title": "Liquid rocket, sketch",
    "description": "3.4 m tall, 160 mm across, 1.5 kN: every slot with its space, its mass and what joins it to its neighbours.",
    "slots": SLOTS,
    "interfaces": INTERFACES,
    "limits": {"mass_g": 45000, "size_mm": [420, 420, 3500]},
}

if __name__ == "__main__":
    scene = build(SKETCH).save(sys.argv[1] if len(sys.argv) > 1 else "out/rocket-sketch")
    said = summary_of(scene)
    print({k: v for k, v in said.items() if k != "failed"})
    for f in said["failed"]:
        print("  failed:", f["title"], "—", f["detail"])
