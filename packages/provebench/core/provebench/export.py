"""Writes a bench as a scene bundle: model.glb, model.step, scene.json, checks.json."""

from __future__ import annotations

import json
import os
import time
from datetime import datetime, timezone

import numpy as np
import trimesh

from . import __version__, kernel, step
from . import materials as M
from .symmetry import Symmetry, same_place
from .verify import verify_bundle

INTERFERENCE_MM3 = 1e-3


def _auto_explode(bench) -> None:
    """Parts without an explode direction move away from the assembly's centre."""
    if not bench.parts:
        return
    boxes = {p.id: bench.kinds.box(p.shape) for p in bench.parts.values()}
    lo = np.min([b[0] for b in boxes.values()], axis=0)
    hi = np.max([b[1] for b in boxes.values()], axis=0)
    center = (lo + hi) / 2
    diag = float(np.linalg.norm(hi - lo)) or 10.0
    for p in bench.parts.values():
        if p.explode is not None:
            continue
        d = (boxes[p.id][0] + boxes[p.id][1]) / 2 - center
        if np.linalg.norm(d) < 1e-6 * diag:
            d = np.array([0.0, 0.0, 1.0])
        p.explode = {
            "dir": [round(float(x), 6) for x in d / np.linalg.norm(d)],
            "distance": round(0.35 * diag, 3),
            "order": 0,
        }


def _pairs(lo: np.ndarray, hi: np.ndarray):
    """Pairs of boxes that meet (touching counts), each once: a sweep along the longest axis."""
    k = int(np.argmax(hi.max(axis=0) - lo.min(axis=0)))
    order = np.argsort(lo[:, k], kind="stable")
    starts = lo[order, k]
    for n, i in enumerate(order):
        end = np.searchsorted(starts, hi[i, k], side="right")
        js = order[n + 1 : end]
        if len(js):
            meet = np.all((lo[js] <= hi[i]) & (hi[js] >= lo[i]), axis=1)
            for j in js[meet]:
                yield (int(i), int(j)) if i < j else (int(j), int(i))


def clashes(bench) -> tuple[list[tuple[str, str, float]], int]:
    """
    Every pair of parts that share volume, and how many pairs met. Each pair whose boxes meet is
    judged by a kernel boolean. Two equal parts placed the same way to each other are the same
    question, asked once (so are bolts a turn of the flange maps onto each other); and a part with many neighbours (a skin and its rivets) is cut with all
    of them in one operation: only when that finds shared volume are they taken one by one.
    """
    parts = list(bench.parts.values())
    kinds = [bench.kinds.of(p.shape) for p in parts]
    boxes = [k.box(at) for k, at in kinds]
    number = {}
    kn = [number.setdefault(id(k), len(number)) for k, _ in kinds]
    inv = [np.linalg.inv(at) for _, at in kinds]
    asked: dict = {}  # how two parts lie to each other → pairs that do
    for i, j in _pairs(np.array([b[0] for b in boxes]), np.array([b[1] for b in boxes])):
        if (kn[i], i) > (kn[j], j):
            i, j = j, i
        rel = np.round((inv[i] @ kinds[j][1])[:3], 5) + 0.0
        asked.setdefault((kn[i], kn[j], rel.tobytes()), []).append((i, j))
    # One example of each question, filed under the part with more faces. Where that part is
    # symmetric (a ring of holes and its bolts), the questions a turn of it makes equal are one.
    shape_of: dict[int, Symmetry] = {}
    examples: dict[tuple[int, int], list] = {}
    near: dict[int, list] = {}
    for key, same in list(asked.items()):
        i, j = same[0]
        big, small = (i, j) if kinds[i][0].faces >= kinds[j][0].faces else (j, i)
        a, b = (shape_of.setdefault(kn[x], Symmetry(kinds[x][0])) for x in (big, small))
        at = inv[big] @ kinds[small][1]
        known = examples.setdefault((kn[big], kn[small]), [])
        like = next((k for where, k in known if same_place(a, b, where, at)), None)
        if like is not None:
            asked[like] += asked.pop(key)
            continue
        if len(known) < 200:  # a part without symmetry has nothing to gain from more
            known.append((at, key))
        near.setdefault(big, []).append((small, key))
    found, pairs = [], sum(len(s) for s in asked.values())
    for big, todo in near.items():
        for n in range(0, len(todo), 64):
            few = todo[n : n + 64]
            if len(few) > 1:
                v = kernel.common_volume_many(parts[big].shape, [parts[s].shape for s, _ in few])
                if v is not None and v <= INTERFERENCE_MM3:
                    continue
            for s, key in few:
                v = kernel.common_volume(parts[big].shape, parts[s].shape)
                if v > INTERFERENCE_MM3:
                    found += [(min(i, j), max(i, j), v) for i, j in asked[key]]
    return [(parts[i].id, parts[j].id, v) for i, j, v in sorted(found)], pairs


def _interference(bench) -> list[dict]:
    """Pairs of parts whose solids overlap (touching is fine)."""
    if len(bench.parts) < 2:
        return []
    found, pairs = clashes(bench)
    said = "; ".join(f"{a} and {b} share {v:.3f} mm³" for a, b, v in found[:60])
    if len(found) > 60:
        said += f"; and {len(found) - 60} more pairs"
    return [
        {
            "id": "no_interference",
            "title": "No two parts overlap",
            "ok": not found,
            "method": "B-rep boolean intersection of every pair whose boxes overlap (kernel only)",
            "detail": said or f"{len(bench.parts)} parts, {pairs} pairs that meet, no overlap.",
            "refs": sorted({x for a, b, _ in found for x in (a, b)}),
        }
    ]


def replace_file(src: str, dst: str, tries: int = 50) -> None:
    """
    os.replace, retried: on Windows a file being read (a viewer's dev server serving it) cannot
    be replaced for that moment.
    """
    for k in range(tries):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if k == tries - 1:
                raise
            time.sleep(0.1)


def _write_json(path: str, data) -> None:
    """Write JSON so a reader never sees half a file (a viewer may be watching)."""
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1, ensure_ascii=False)
    replace_file(tmp, path)


def _times(ids: list[str]) -> str:
    return f" ({len(ids)} equal parts)" if len(ids) > 1 else ""


def write_bundle(bench, out_dir: str, preview: bool = False) -> dict:
    """
    Write the bundle and check it. With preview=True only what the viewer needs is written, fast:
    no STEP, no extra files, and the kernel and mesh checks are left pending (the bot's own
    two-way checks, already computed, are kept).
    """
    os.makedirs(out_dir, exist_ok=True)
    _auto_explode(bench)

    scene_mesh = trimesh.Scene()
    parts_json = []
    all_lo, all_hi = [], []
    first: dict[int, str] = {}  # a kind of solid → the first part of it, whose geometry the others share
    equal: dict[str, list[str]] = {}
    for p in bench.parts.values():
        kind, at = bench.kinds.of(p.shape)
        v, t, faces = kind.mesh
        vol = kind.volume
        lo, hi = (x.tolist() for x in kind.box(at))
        like = first.setdefault(id(kind), p.id)
        equal.setdefault(like, []).append(p.id)
        if like == p.id:
            scene_mesh.add_geometry(trimesh.Trimesh(vertices=v, faces=t, process=False), node_name=p.id, geom_name=p.id,
                                    transform=None if np.array_equal(at, np.eye(4)) else at)
        else:
            scene_mesh.graph.update(frame_to=p.id, matrix=at, geometry=like)
        all_lo.append(lo)
        all_hi.append(hi)
        mat = M.material(p.material)
        parts_json.append(
            {
                "id": p.id,
                "name": p.name,
                "group": p.group,
                "material": p.material,
                **({"density_g_cm3": p.density} if p.density else {}),
                **({"made_of": p.made_of} if p.made_of else {}),
                "color": p.color or mat.color,
                "description": p.description,
                "volume_mm3": round(vol, 4),
                **({"solids": n} if (n := len(p.shape.solids())) > 1 else {}),
                "mass_g": round(vol / 1000 * p.density_g_cm3, 4) if p.density_g_cm3 > 0 else None,
                "valid": None if preview else kind.valid,
                "bounds": {"min": [round(x, 4) for x in lo], "max": [round(x, 4) for x in hi]},
                **({"faces": faces} if like == p.id else {"like": like}),
                "explode": p.explode,
            }
        )
    has_geometry = bool(bench.parts)
    if has_geometry:
        glb = os.path.join(out_dir, "model.glb")
        scene_mesh.export(glb + ".tmp.glb")
        replace_file(glb + ".tmp.glb", glb)

    step_ok = has_geometry and not preview
    try:
        if not step_ok:
            raise ValueError("no solids")
        step.write(bench, os.path.join(out_dir, "model.step"))
    except Exception:  # noqa: BLE001 — the glb is the essential file; STEP is reported as missing
        step_ok = False

    kernel_checks = [
        {
            "id": f"valid_{p['id']}",
            "title": f"{p['name']} is a valid solid" + _times(equal[p["id"]]),
            "ok": bool(p["valid"]),
            "method": "OpenCascade BRepCheck (kernel only)",
            "refs": equal[p["id"]],
        }
        for p in parts_json
        if not preview and p["id"] in equal
    ] + ([] if preview else _interference(bench))

    annotations = []
    for a in bench.annotations:
        annotations.append(
            {
                "id": a.id,
                "label": a.label,
                "note": a.note,
                "kind": a.kind,
                "refs": a.refs,
                "axis": a.axis,
                "unit": {"diameter": "mm", "radius": "mm", "distance": "mm", "length": "mm", "angle": "°",
                         "volume": "mm³", "mass": "g", "count": "", "note": ""}[a.kind],
                "claim": a.claim,
                "tolerance": a.tolerance,
                "kernel": None if a.kernel is None else round(float(a.kernel), 6),
                "mesh": None,
                "status": "note" if a.kind == "note" else ("error" if a.error else "pending"),
                "reason": a.error or "",
                "anchor": a.anchor,
                **({} if getattr(a, "on_model", True) else {"on_model": False}),
            }
        )

    rules = [
        {
            "id": r.id,
            "label": r.label,
            "kind": r.kind,
            "refs": r.refs,
            "axis": r.axis,
            "min": r.min,
            "max": r.max,
            "source": r.source,
            "kernel": None if r.kernel is None else round(float(r.kernel), 6),
            "mesh": None,
            "status": "error" if r.error else "pending",
            "reason": r.error or "",
        }
        for r in bench.rules
    ]
    kernel_checks += [dict(n) for n in bench.notes]

    extra_files = []
    for label, filename, writer in [] if preview else bench.writers:
        try:
            writer(os.path.join(out_dir, filename))
            extra_files.append({"label": label, "file": filename})
        except Exception as e:  # noqa: BLE001 — a failed extra file is reported, not fatal
            kernel_checks.append(
                {"id": f"file_{filename}", "title": f"{label} written", "ok": False, "method": "export", "detail": str(e)}
            )

    scene = {
        "format": "provebench.scene/1",
        "title": bench.title,
        "description": bench.description,
        "units": "mm",
        "created": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "generator": f"provebench {__version__}",
        "files": {
            **({"glb": "model.glb"} if has_geometry else {}),
            **({"step": "model.step"} if step_ok else {}),
            "checks": "checks.json",
            **({"extra": extra_files} if extra_files else {}),
        },
        "bounds": {
            "min": [round(float(x), 4) for x in np.min(all_lo, axis=0)] if all_lo else [0, 0, 0],
            "max": [round(float(x), 4) for x in np.max(all_hi, axis=0)] if all_hi else [0, 0, 0],
        },
        "groups": list(bench.groups.values()),
        "parts": parts_json,
        "annotations": annotations,
        "rules": rules,
        "checks": {"summary": {}, "items": kernel_checks},
        **bench.extras,
    }
    if preview:
        # The bot's own checks count; everything the kernel and the mesh check is still to come.
        pending = sum(1 for a in annotations if a["kind"] != "note") + len(rules)
        pending += 2 * len(equal) + (1 if len(parts_json) > 1 else 0)
        passed = sum(1 for i in kernel_checks if i["ok"])
        scene["checks"]["summary"] = {"passed": passed, "failed": len(kernel_checks) - passed, "pending": pending,
                                      "preview": True}
        _write_json(os.path.join(out_dir, "scene.json"), scene)
        return scene
    _write_json(os.path.join(out_dir, "scene.json"), scene)
    return verify_bundle(out_dir)
