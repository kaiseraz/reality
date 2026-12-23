"""
Work that was made elsewhere, brought onto the bench: the files of a finished lab result become a
bench with parts, groups and checks, so it opens in the same viewer and is measured the same way.

    from provebench.adopt import adopt
    scene = adopt(card, "/input/files", "/output")

`card` is what the lab stored about the result: its title, description, engine, and the parameters
the engine was given. Nothing here trusts those numbers: what the card claims is measured against
the files, and whatever cannot be measured is named in the bundle as not judged.
"""

from __future__ import annotations

import json
import math
import os
import re

import numpy as np

from . import kernel
from .bench import Bench

# A bench shows parts one by one up to here; past it, parts of one name are shown together, so a
# fan with 22 identical blades stays one thing to look at.
ONE_BY_ONE = 200
# Up to this many solids the volume is measured on the drawn mesh as well; a bigger model would
# spend minutes on triangles nobody asked for.
MESH_CHECK = 120
# More solids than this and the bench does not read the model at all: writing a bundle of them
# takes many minutes, which is no way to open a result. The result keeps its own view and files.
READ_LIMIT = 400


# ── solids out of a STEP file ───────────────────────────────────────────────


def _leaves(shape) -> list:
    """Every solid of a STEP tree, with the label of the node it came from."""
    out: list = []

    def walk(node, name: str):
        label = (getattr(node, "label", "") or name or "").strip()
        children = list(getattr(node, "children", []) or [])
        if children:
            for child in children:
                walk(child, label)
            return
        for i, solid in enumerate(node.solids()):
            out.append((label or f"part_{len(out) + 1}", solid, i))

    walk(shape, "")
    return out


def _base(label: str) -> str:
    """The name a row of equal parts share: Fan_Blade_07 and Fan_Blade_08 are both fan_blade."""
    name = re.sub(r"[_-]?\d+$", "", label.strip()) or label.strip() or "part"
    name = re.sub(r"[^A-Za-z0-9]+", "_", name).strip("_").lower()
    return name or "part"


def _mesh_volume(shape) -> float:
    """The volume of the triangle mesh, by the divergence theorem: a method of its own."""
    verts, tris, _ = kernel.tessellate(shape)
    if len(tris) == 0:
        return 0.0
    a, b, c = verts[tris[:, 0]], verts[tris[:, 1]], verts[tris[:, 2]]
    return float(np.sum(np.einsum("ij,ij->i", a, np.cross(b, c))) / 6.0)


def _bbox(shape) -> tuple[np.ndarray, np.ndarray]:
    bb = shape.bounding_box()
    return np.array([bb.min.X, bb.min.Y, bb.min.Z]), np.array([bb.max.X, bb.max.Y, bb.max.Z])


def bench_from_step(bench: Bench, path: str, *, material: str = "generic", group: str = "main") -> dict:
    """
    Read a STEP file onto the bench: one part per solid while there are few enough, else one part
    per row of equal parts. Returns what was read, and leaves the measurements as bench checks.
    """
    from build123d import Compound, import_step

    shape = import_step(path)
    leaves = _leaves(shape)
    if not leaves:
        raise ValueError(f'"{os.path.basename(path)}" holds no solid.')
    if len(leaves) > READ_LIMIT:
        raise ValueError(
            f'"{os.path.basename(path)}" has {len(leaves)} solids; this bench reads up to '
            f"{READ_LIMIT} of them. Its own files are still here to take away."
        )

    rows: dict[str, list] = {}
    for label, solid, _ in leaves:
        rows.setdefault(_base(label), []).append(solid)
    one_by_one = len(leaves) <= ONE_BY_ONE

    used: set[str] = set()
    for name, solids in rows.items():
        parts = [(f"{name}_{i + 1}" if len(solids) > 1 else name, [s]) for i, s in enumerate(solids)]
        if not one_by_one:
            parts = [(name, solids)]
        for pid, group_solids in parts:
            base_id = re.sub(r"[^a-z0-9_-]+", "_", pid.lower()).strip("_") or "part"
            pid = base_id
            n = 2
            while pid in used:
                pid = f"{base_id}_{n}"
                n += 1
            used.add(pid)
            body = group_solids[0] if len(group_solids) == 1 else Compound(children=list(group_solids))
            count = "" if len(group_solids) == 1 else f"{len(group_solids)} equal parts of this name, shown together"
            bench.add(pid, body, name=name.replace("_", " "), group=group, material=material, description=count)

    # The whole thing, measured twice. The box it fills: once as the kernel's bounding box, once
    # from the corner points of the solids themselves. Both are cheap on any size of model.
    whole = Compound(children=[solid for _, solid, _ in leaves]) if len(leaves) > 1 else leaves[0][1]
    lo, hi = _bbox(whole)
    corners = np.array([v for _, solid, _ in leaves for pair in (_bbox(solid),) for v in pair])
    own_lo, own_hi = corners.min(axis=0), corners.max(axis=0)
    for i, axis in enumerate("xyz"):
        bench.twice(
            f"size_{axis}",
            f"Overall size across {axis}",
            float(hi[i] - lo[i]),
            float(own_hi[i] - own_lo[i]),
            method_a="the bounding box of the whole model",
            method_b="the corners of every solid, taken together",
            unit="mm",
            rel=2e-3,
            abs_tol=0.02,
        )
    total = kernel.volume(whole)
    bench.twice(
        "volume_parts",
        "Volume of all the solids",
        total,
        sum(kernel.volume(solid) for _, solid, _ in leaves),
        method_a="the volume of the model as one shape",
        method_b="every solid measured on its own and added up",
        unit="mm³",
        rel=2e-3,
    )
    read = {
        "file": os.path.basename(path),
        "solids": len(leaves),
        "rows": {name: len(solids) for name, solids in rows.items()},
        "one_by_one": one_by_one,
    }
    # A third way, on the triangles that are drawn — but tessellating a big assembly costs minutes,
    # so past that size it is left out and said to be left out.
    if len(leaves) <= MESH_CHECK:
        bench.twice(
            "volume_mesh",
            "Volume again, from the mesh that is drawn",
            total,
            abs(_mesh_volume(whole)),
            method_a="the kernel's own volume of the solids",
            method_b="the divergence theorem over the triangles of the mesh",
            unit="mm³",
            rel=2e-2,
        )
    else:
        read["not_judged"] = (
            f"The volume is not measured on the mesh as well: {len(leaves)} solids are more than "
            f"the {MESH_CHECK} this bench tessellates a second time."
        )
    return read


# ── a board out of its KiCad file, with what the card says about it ─────────


def _read_json(path: str):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def _nets_of_design(design) -> dict[str, set[str]]:
    """The connections the design asks for: net name to the pins on it."""
    out: dict[str, set[str]] = {}
    for net in (design or {}).get("nets") or []:
        name = net.get("name") or net.get("net")
        pins = net.get("pins") or []
        if name and pins:
            out[str(name)] = {str(p) for p in pins}
    return out


def board_checks_from_card(bench: Bench, board, files_dir: str, card: dict) -> None:
    """
    What the result itself says about the board, checked or named: the connections the design
    asked for against the copper that is on the board, and the reports that came with it.
    """
    design = _read_json(os.path.join(files_dir, "design.json")) or {}
    asked = _nets_of_design(design) or _nets_of_design((card.get("params") or {}))
    if asked:
        built = {net: set(pins) for net, pins in board.nets.items()}
        missing = []
        for net, pins in asked.items():
            have = built.get(net)
            if have is None:
                missing.append(f"{net} is not on the board")
            elif pins - have:
                missing.append(f"{net}: {', '.join(sorted(pins - have))} not connected")
        extra = sorted(set(built) - set(asked))
        detail = "Every connection the design asks for is on the board." if not missing else "; ".join(missing[:6])
        if extra:
            detail += f" On the board as well: {', '.join(extra[:6])}."
        bench.note_check(
            "design_nets",
            f"The copper carries the {len(asked)} nets the design asks for",
            not missing,
            "the net list of the design against the pads read from the board file",
            detail,
        )

    drc = _read_json(os.path.join(files_dir, "kicad_drc.json"))
    if isinstance(drc, dict):
        violations = drc.get("violations")
        unconnected = drc.get("unconnected_items")
        n = len(violations) if isinstance(violations, list) else None
        u = len(unconnected) if isinstance(unconnected, list) else None
        if n is not None:
            bench.note_check(
                "kicad_drc",
                "KiCad's own design-rule check found nothing",
                n == 0 and (u or 0) == 0,
                "the report KiCad wrote when the board was made (kicad_drc.json)",
                f"{n} rule violations, {u if u is not None else 'unknown'} unconnected items.",
            )

    electrical = os.path.join(files_dir, "electrical_check.txt")
    if os.path.exists(electrical):
        with open(electrical, encoding="utf-8", errors="replace") as fh:
            text = fh.read(4000)
        ok = not re.search(r"\b(fail|failed|violation|error)\b", text, re.I)
        first = next((line.strip() for line in text.splitlines() if line.strip()), "")
        bench.note_check(
            "electrical",
            "The electrical check that came with the board passed",
            ok,
            "the report the lab wrote when the board was made (electrical_check.txt)",
            (first[:200] or "no text") + ("" if ok else " — the report names a failure."),
        )


# ── results that are numbers, not files ─────────────────────────────────────


def _num(d: dict, *keys, default=None):
    """The first of these keys that holds a number."""
    for key in keys:
        v = (d or {}).get(key)
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            return float(v)
    return default


def _gates(text: str):
    """A circuit written as text: "H 0; CX 0 1; RZ 1 0.5"."""
    out = []
    for piece in re.split(r"[;\n]+", text or ""):
        parts = piece.split()
        if not parts:
            continue
        name = parts[0].upper()
        nums = []
        for p in parts[1:]:
            try:
                nums.append(float(p))
            except ValueError:
                pass
        out.append((name, nums))
    return out


def _quantum(bench: Bench, title: str, params: dict, summary: dict) -> dict:
    from .quantum import QuantumCircuit

    preset = params.get("preset")
    text = params.get("circuit") or ""
    if preset == "bell":
        text = "H 0; CX 0 1"
    elif preset == "ghz":
        text = "H 0; CX 0 1; CX 1 2"
    gates = _gates(text)
    highest = max(
        (int(q) for name, nums in gates for q in nums[: _ARITY.get(name, 1)]),
        default=0,
    )
    n = int(params.get("qubits") or 0) or max(highest + 1, 1)
    qc = QuantumCircuit(bench, "circuit", title, n)
    for name, nums in gates:
        q = [int(v) for v in nums[: _ARITY.get(name, 1)]]
        angle = nums[_ARITY.get(name, 1) :]
        fn = getattr(qc, name.lower(), None)
        if fn is None:
            raise ValueError(f'The circuit has a gate the bench does not know: "{name}".')
        fn(*q, *angle)
    # What the result reported, as a claim on the bench: the bench computes it again, its own way.
    claimed = summary.get("probabilities") or summary.get("probability") or {}
    if isinstance(claimed, dict):
        for bits, value in list(claimed.items())[:8]:
            if isinstance(value, (int, float)):
                qc.probability(str(bits), claim=float(value))
    qc.build()
    return {"kind": "quantum", "qubits": n, "gates": len(gates), "claims": len(claimed or {})}


# How many qubits each gate names before its angle.
_ARITY = {"CX": 2, "CZ": 2, "SWAP": 2, "CP": 2}


def _ring(bench: Bench, title: str, params: dict, summary: dict) -> dict:
    from .optics import Ring

    centre = _num(params, "center_nm", default=1550.0)
    span = _num(params, "span_nm", default=20.0)
    k = _num(params, "power_coupling", default=0.006)
    ring = Ring(
        bench,
        "ring",
        title,
        radius_um=_num(params, "radius_um", default=20.0),
        n_eff=_num(params, "n_eff", default=2.4),
        n_g=_num(params, "n_g", default=4.2),
        r_self=math.sqrt(max(0.0, 1.0 - k)),
        loss_db_cm=_num(params, "loss_db_per_cm", default=2.0),
        wl=(centre - span / 2, centre + span / 2),
        points=int(_num(params, "points", default=8001)),
        wl0=centre,
    )
    ring.fsr(claim=_num(summary, "fsr_nm", "fsr"))
    ring.q(claim=_num(summary, "q_loaded", "q", "quality_factor"))
    ring.build()
    return {"kind": "optics", "radius_um": ring.R_um}


def _thin_film(bench: Bench, title: str, params: dict, summary: dict) -> dict:
    from .optics import ThinFilm

    film = ThinFilm(
        bench,
        "stack",
        title,
        n0=_num(params, "n_incident", default=1.0),
        ns=_num(params, "n_substrate", default=1.52),
    )
    mirror = params.get("mirror") or {}
    layers = params.get("layers") or summary.get("layers") or []
    if mirror:
        film.quarter_wave_mirror(
            nH=_num(mirror, "high_n", "high", default=2.35),
            nL=_num(mirror, "low_n", "low", default=1.46),
            pairs=int(_num(mirror, "pairs", default=10)),
            wl0=_num(mirror, "center_nm", default=550.0),
        )
    else:
        for i, layer in enumerate(layers):
            n = _num(layer, "n", "index", "refractive_index")
            d = _num(layer, "thickness_nm", "d_nm", "thickness")
            if n is None or d is None:
                raise ValueError("The layers of this stack do not say their index and thickness.")
            film.layer(str(layer.get("material") or layer.get("name") or f"layer {i + 1}"), n, d)
    for point in (summary.get("reflectance") or [])[:6]:
        if isinstance(point, dict):
            wl = _num(point, "wl_nm", "wavelength_nm")
            if wl is not None:
                film.reflectance(wl, claim=_num(point, "r", "reflectance", "value"))
    film.build()
    return {"kind": "optics", "layers": len(film.layers)}


def _molecule(bench: Bench, title: str, params: dict, summary: dict) -> dict:
    from .molecule import Molecule

    smiles = params.get("smiles") or summary.get("smiles")
    if not smiles:
        raise ValueError("This result does not say which molecule it is (no SMILES).")
    mol = Molecule(bench, "molecule", title, smiles=str(smiles), seed=int(_num(params, "seed", default=42)))
    mol.build()
    return {"kind": "molecule", "smiles": str(smiles), "atoms": len(mol.els)}


_FCC = [(0, 0, 0), (0, 0.5, 0.5), (0.5, 0, 0.5), (0.5, 0.5, 0)]


def _crystal(bench: Bench, title: str, params: dict, summary: dict) -> dict:
    from .molecule import Crystal

    element = str(params.get("element") or summary.get("element") or "").strip()
    a = _num(summary, "a0_angstrom", "a0", "lattice_constant_a")
    if not element or a is None:
        raise ValueError("This result does not say its element and lattice constant.")
    crystal = Crystal(
        bench,
        "crystal",
        title,
        a=a,
        basis=[(element, p) for p in _FCC],
        formula_units=4,
        structure="face-centred cubic, Fm-3m",
        repeat=(2, 2, 2),
    )
    crystal.build()
    # The lattice constant is the one the result reported: the cell is drawn to it, not re-derived.
    bench.note_check(
        "lattice_reported",
        "The cell is drawn at the lattice constant the result reported",
        True,
        "the result's own number, drawn — not recomputed here",
        f"a = {a:.4f} Å for {element}, face-centred cubic.",
    )
    return {"kind": "crystal", "element": element, "a": a}


def _facts(bench: Bench, title: str, card: dict) -> dict:
    """
    A result with nothing to draw: its numbers on the bench as they were reported, said to be
    reported. Nothing here claims to have checked them.
    """
    from .sim import Simulation

    summary = card.get("summary") or {}
    sim = Simulation(bench, "result", title, "The numbers this result reported.")
    shown = 0
    for key, value in summary.items():
        if isinstance(value, bool) or isinstance(value, (int, float)):
            sim.fact(key.replace("_", " "), f"{value:g}" if not isinstance(value, bool) else str(value))
            shown += 1
        elif isinstance(value, str) and len(value) <= 120:
            sim.fact(key.replace("_", " "), value)
            shown += 1
        if shown >= 40:
            break
    for name, series in (summary.get("series") or {}).items() if isinstance(summary.get("series"), dict) else []:
        xs = series.get("t") or series.get("x") or []
        ys = series.get("v") or series.get("y") or []
        if len(xs) == len(ys) and 1 < len(xs) <= 20_000:
            sim.series(str(name), xs, ys, unit=str(series.get("unit") or ""))
    sim.build()
    bench.note_check(
        "reported_only",
        "These numbers are the result's own, not measured again here",
        True,
        "read from the result as it was stored",
        f"{shown} values from the engine \"{card.get('engine')}\". The bench has no model of this "
        "kind of result, so it drew none and checked none.",
    )
    return {"kind": "facts", "values": shown}


_BY_ENGINE = {
    "quantum_circuit": _quantum,
    "ring_resonator": _ring,
    "thin_film": _thin_film,
    "molecule": _molecule,
    "fcc_crystal": _crystal,
}


def bench_from_params(bench: Bench, card: dict) -> dict:
    """
    A result that left no file: built again on the bench from the numbers it was given, and the
    numbers it reported put on it as claims, so the bench measures them itself. For a kind the
    bench cannot build, its numbers are shown as reported and nothing is claimed about them.
    """
    engine = str(card.get("engine") or "")
    params = card.get("params") or {}
    summary = card.get("summary") or {}
    title = str(card.get("title") or "Result")
    build = _BY_ENGINE.get(engine)
    if build is None:
        return _facts(bench, title, card)
    try:
        return build(bench, title, params, summary)
    except Exception as e:  # noqa: BLE001
        # Whatever the reason — a missing number, a gate the bench does not know — the result is
        # still shown, with the reason it could not be built again.
        read = _facts(bench, title, card)
        read["not_rebuilt"] = f"{type(e).__name__}: {e}"
        bench.note_check(
            "rebuild_failed",
            "The bench could not build this result again from its numbers",
            False,
            f"provebench's own model of {engine}",
            str(e)[:300],
        )
        return read


# ── the way in ──────────────────────────────────────────────────────────────


def _first(files_dir: str, *names: str) -> str | None:
    for name in names:
        path = os.path.join(files_dir, name)
        if os.path.exists(path):
            return path
    return None


def _any_step(files_dir: str) -> str | None:
    steps = sorted(f for f in os.listdir(files_dir) if f.lower().endswith((".step", ".stp")))
    # A board's own STEP is read from the board file instead, where the nets are.
    steps = [f for f in steps if f not in ("board.step",)]
    return os.path.join(files_dir, steps[0]) if steps else None


def adopt(card: dict, files_dir: str, out_dir: str) -> dict:
    """
    Read a finished lab result onto a bench and write the bundle to `out_dir`. The way in is
    chosen by the files that are there: a KiCad board file makes a board, a STEP file makes an
    assembly. Raises when nothing here can read the result.
    """
    title = str(card.get("title") or "Result")
    bench = Bench(title, str(card.get("description") or ""))
    read: dict = {"engine": card.get("engine"), "domain": card.get("domain")}

    pcb = _first(files_dir, "board.kicad_pcb", "stage_1_placed.kicad_pcb")
    step = _any_step(files_dir)
    if pcb:
        from .kicad import board_from_kicad

        board = board_from_kicad(bench, pcb, title=title)
        board.build()
        board_checks_from_card(bench, board, files_dir, card)
        read["kind"] = "pcb"
        read["board"] = board.imported
        read["size_mm"] = list(board.size)
        read["components"] = len(board.components)
    elif step:
        read["kind"] = "assembly"
        read["step"] = bench_from_step(bench, step)
    else:
        # A result that is numbers: built again on the bench from the numbers it was given.
        read.update(bench_from_params(bench, card))

    bench.extras["adopted"] = read
    scene = bench.save(out_dir)
    return scene


def summary_of(scene: dict, read: dict) -> dict:
    """A short account of what was read and how it fared, for the lab to store with the result."""
    checks = scene.get("checks") or {}
    s = checks.get("summary") or {}
    return {
        "kind": read.get("kind"),
        "parts": len(scene.get("parts") or []),
        "checks_passed": s.get("passed", 0),
        "checks_failed": s.get("failed", 0),
        "failed": [i.get("title", i.get("id")) for i in (checks.get("items") or []) if not i.get("ok")][:20],
        "not_read": (read.get("board") or {}).get("not_read") or [],
    }


def _g(x: float) -> str:
    return f"{x:.6g}" if isinstance(x, (int, float)) and not math.isnan(x) else str(x)
