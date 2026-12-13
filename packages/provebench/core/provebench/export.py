"""Writes a bench as a scene bundle: model.glb, model.step, scene.json, checks.json."""

from __future__ import annotations

import json
import os
import time
from datetime import datetime, timezone
from itertools import combinations

import numpy as np
import trimesh

from . import __version__, kernel
from . import materials as M
from .verify import verify_bundle

INTERFERENCE_MM3 = 1e-3


def _auto_explode(bench) -> None:
    """Parts without an explode direction move away from the assembly's centre."""
    if not bench.parts:
        return
    boxes = {p.id: p.shape.bounding_box() for p in bench.parts.values()}
    lo = np.min([[b.min.X, b.min.Y, b.min.Z] for b in boxes.values()], axis=0)
    hi = np.max([[b.max.X, b.max.Y, b.max.Z] for b in boxes.values()], axis=0)
    center = (lo + hi) / 2
    diag = float(np.linalg.norm(hi - lo)) or 10.0
    for p in bench.parts.values():
        if p.explode is not None:
            continue
        b = boxes[p.id]
        c = np.array([(b.min.X + b.max.X) / 2, (b.min.Y + b.max.Y) / 2, (b.min.Z + b.max.Z) / 2])
        d = c - center
        if np.linalg.norm(d) < 1e-6 * diag:
            d = np.array([0.0, 0.0, 1.0])
        p.explode = {
            "dir": [round(float(x), 6) for x in d / np.linalg.norm(d)],
            "distance": round(0.35 * diag, 3),
            "order": 0,
        }


def _interference(bench) -> list[dict]:
    """Pairs of parts whose solids overlap (touching is fine). Kernel booleans, bounding boxes first."""
    items = []
    parts = list(bench.parts.values())
    boxes = {p.id: p.shape.bounding_box() for p in parts}

    def overlap(a, b):
        A, B = boxes[a.id], boxes[b.id]
        return not (
            A.max.X < B.min.X or B.max.X < A.min.X or A.max.Y < B.min.Y or B.max.Y < A.min.Y
            or A.max.Z < B.min.Z or B.max.Z < A.min.Z
        )

    clashes = []
    for a, b in combinations(parts, 2):
        if overlap(a, b):
            v = kernel.common_volume(a.shape, b.shape)
            if v > INTERFERENCE_MM3:
                clashes.append((a.id, b.id, v))
    if len(parts) > 1:
        items.append(
            {
                "id": "no_interference",
                "title": "No two parts overlap",
                "ok": not clashes,
                "method": "B-rep boolean intersection of every pair whose boxes overlap (kernel only)",
                "detail": "; ".join(f"{a} and {b} share {v:.3f} mm³" for a, b, v in clashes)
                or f"{len(parts)} parts, no overlap.",
                "refs": sorted({x for a, b, _ in clashes for x in (a, b)}),
            }
        )
    return items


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


def _geometry(bench, p):
    """Mesh, volume and box of a part, kept while the part's solid is the same object."""
    cache = bench.__dict__.setdefault("_geometry_cache", {})
    hit = cache.get(p.id)
    if hit is not None and hit[0] is p.shape:
        return hit[1]
    v, t, faces = kernel.tessellate(p.shape)
    bb = p.shape.bounding_box(optimal=True)
    out = (v, t, faces, kernel.volume(p.shape), [bb.min.X, bb.min.Y, bb.min.Z], [bb.max.X, bb.max.Y, bb.max.Z])
    cache[p.id] = (p.shape, out)
    return out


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
    for p in bench.parts.values():
        v, t, faces, vol, lo, hi = _geometry(bench, p)
        mesh = trimesh.Trimesh(vertices=v, faces=t, process=False)
        scene_mesh.add_geometry(mesh, node_name=p.id, geom_name=p.id)
        all_lo.append(lo)
        all_hi.append(hi)
        mat = M.material(p.material)
        parts_json.append(
            {
                "id": p.id,
                "name": p.name,
                "group": p.group,
                "material": p.material,
                "color": p.color or mat.color,
                "description": p.description,
                "volume_mm3": round(vol, 4),
                "mass_g": None if M.mass_g(vol, p.material) is None else round(M.mass_g(vol, p.material), 4),
                "valid": None if preview else kernel.is_valid(p.shape),
                "bounds": {"min": [round(x, 4) for x in lo], "max": [round(x, 4) for x in hi]},
                "faces": faces,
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
        from build123d import Compound, Color, export_step

        children = []
        for p in bench.parts.values():
            s = p.shape
            s.label = p.id
            s.color = Color(p.color or M.material(p.material).color)
            children.append(s)
        export_step(Compound(children=children, label=bench.title), os.path.join(out_dir, "model.step"))
    except Exception:  # noqa: BLE001 — the glb is the essential file; STEP is reported as missing
        step_ok = False

    kernel_checks = [
        {
            "id": f"valid_{p['id']}",
            "title": f"{p['name']} is a valid solid",
            "ok": bool(p["valid"]),
            "method": "OpenCascade BRepCheck (kernel only)",
            "refs": [p["id"]],
        }
        for p in parts_json
        if not preview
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
        pending += 2 * len(parts_json) + (1 if len(parts_json) > 1 else 0)
        passed = sum(1 for i in kernel_checks if i["ok"])
        scene["checks"]["summary"] = {"passed": passed, "failed": len(kernel_checks) - passed, "pending": pending,
                                      "preview": True}
        _write_json(os.path.join(out_dir, "scene.json"), scene)
        return scene
    _write_json(os.path.join(out_dir, "scene.json"), scene)
    return verify_bundle(out_dir)
