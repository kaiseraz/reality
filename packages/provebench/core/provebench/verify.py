"""
The independent check. It reads only the bundle (scene.json and model.glb), never the
kernel's geometry, and measures every number again on the mesh, with other methods:

  radius / diameter   circle fitted to the face's points, around an axis found from its normals
  plane               plane fitted to the face's points (SVD)
  distance / angle    between those fitted features
  length              the mesh's extent
  volume / mass       the closed mesh's volume (divergence theorem)
  count               connected bodies in the mesh

A number is "verified" only when both measurements agree and the author's claim matches.
Run it again on any bundle: python -m provebench verify <dir>.
"""

from __future__ import annotations

import json
import math
import os

import numpy as np
import trimesh

from . import materials as M

# How closely the mesh measurement must agree with the kernel's.
AGREE = {
    "diameter": (0.02, 0.002),
    "radius": (0.01, 0.002),
    "distance": (0.02, 0.002),
    "length": (0.02, 0.001),
    "angle": (0.1, 0.0),
    "volume": (0.0, 0.01),
    "mass": (0.0, 0.01),
    "count": (0.0, 0.0),
}

METHOD = {
    "diameter": "circle fitted to the mesh around an axis from the face normals",
    "radius": "circle fitted to the mesh around an axis from the face normals",
    "distance": "between planes and axes fitted to the mesh",
    "angle": "between planes and axes fitted to the mesh",
    "length": "extent of the mesh",
    "volume": "volume of the closed mesh",
    "mass": "volume of the closed mesh × density",
    "count": "connected bodies in the mesh",
}


class _Mesh:
    def __init__(self, glb_path: str):
        scene = trimesh.load(glb_path, force="scene", process=False)
        self.meshes: dict[str, trimesh.Trimesh] = {}
        for node in scene.graph.nodes_geometry:
            transform, geom = scene.graph[node]
            m = scene.geometry[geom].copy()
            if not np.allclose(transform, np.eye(4)):
                m.apply_transform(transform)
            self.meshes[node] = m

    def part(self, pid: str) -> trimesh.Trimesh:
        if pid not in self.meshes:
            raise ValueError(f'The mesh has no part "{pid}".')
        return self.meshes[pid]


def _closed(m: trimesh.Trimesh) -> trimesh.Trimesh:
    c = trimesh.Trimesh(vertices=m.vertices.copy(), faces=m.faces.copy(), process=False)
    c.merge_vertices(digits_vertex=6)
    return c


# ── fitting ──────────────────────────────────────────────────────────────────


def _face_tris(scene: dict, mesh: _Mesh, ref: str):
    pid, idx = ref.split("#", 1)
    part = next((p for p in scene["parts"] if p["id"] == pid), None)
    if part is None:
        raise ValueError(f'No part "{pid}".')
    f = part["faces"][int(idx)]
    if f["count"] == 0:
        raise ValueError(f"{ref} has no triangles in the mesh.")
    m = mesh.part(pid)
    tris = m.faces[f["start"] : f["start"] + f["count"]]
    return f["type"], m.vertices, tris


def _fit(scene: dict, mesh: _Mesh, ref: str) -> dict:
    ftype, V, T = _face_tris(scene, mesh, ref)
    pts = V[np.unique(T.ravel())]
    a, b, c = V[T[:, 0]], V[T[:, 1]], V[T[:, 2]]
    cross = np.cross(b - a, c - a)
    area = np.linalg.norm(cross, axis=1)
    ok = area > 1e-12
    normals = cross[ok] / area[ok, None]
    w = area[ok]
    if ftype == "plane":
        centroid = ((a + b + c) / 3)[ok].T @ w / w.sum()
        _, _, vt = np.linalg.svd(pts - pts.mean(axis=0))
        n = vt[-1]
        if np.dot(n, normals.T @ w) < 0:
            n = -n
        return {"kind": "plane", "point": centroid, "normal": n}
    if ftype in ("cylinder", "cone", "torus"):
        cov = (normals * w[:, None]).T @ normals
        evals, evecs = np.linalg.eigh(cov)
        axis = evecs[:, 0]
        u = np.cross(axis, [1, 0, 0] if abs(axis[0]) < 0.9 else [0, 1, 0])
        u /= np.linalg.norm(u)
        v = np.cross(axis, u)
        x, y = pts @ u, pts @ v
        A = np.column_stack([x, y, np.ones_like(x)])
        sol, *_ = np.linalg.lstsq(A, x * x + y * y, rcond=None)
        cx, cy = sol[0] / 2, sol[1] / 2
        r = math.sqrt(max(sol[2] + cx * cx + cy * cy, 0.0))
        h = float(np.mean(pts @ axis))
        center = cx * u + cy * v + h * axis
        return {"kind": "axis", "point": center, "dir": axis, "radius": r if ftype == "cylinder" else None}
    if ftype == "sphere":
        A = np.column_stack([2 * pts, np.ones(len(pts))])
        sol, *_ = np.linalg.lstsq(A, (pts**2).sum(axis=1), rcond=None)
        center = sol[:3]
        return {"kind": "point", "point": center, "radius": math.sqrt(sol[3] + center @ center)}
    return {"kind": "point", "point": pts.mean(axis=0)}


def _distance(a: dict, b: dict) -> float:
    def unit(v):
        return v / np.linalg.norm(v)

    if a["kind"] == "plane" and b["kind"] == "plane":
        return float(abs(np.dot(b["point"] - a["point"], unit(a["normal"]))))
    if a["kind"] == "axis" and b["kind"] == "axis":
        d1, d2 = unit(a["dir"]), unit(b["dir"])
        w = b["point"] - a["point"]
        c = np.cross(d1, d2)
        if np.linalg.norm(c) < 1e-3:
            return float(np.linalg.norm(w - np.dot(w, d1) * d1))
        return float(abs(np.dot(w, c)) / np.linalg.norm(c))
    kinds = {a["kind"], b["kind"]}
    if "plane" in kinds:
        pl, other = (a, b) if a["kind"] == "plane" else (b, a)
        return float(abs(np.dot(other["point"] - pl["point"], unit(pl["normal"]))))
    if "axis" in kinds:
        ax, pt = (a, b) if a["kind"] == "axis" else (b, a)
        d = unit(ax["dir"])
        w = pt["point"] - ax["point"]
        return float(np.linalg.norm(w - np.dot(w, d) * d))
    return float(np.linalg.norm(a["point"] - b["point"]))


def _angle(a: dict, b: dict) -> float:
    u = a["normal"] if a["kind"] == "plane" else a.get("dir")
    v = b["normal"] if b["kind"] == "plane" else b.get("dir")
    if u is None or v is None:
        raise ValueError("An angle needs planes or axes.")
    c = abs(float(np.dot(u, v) / (np.linalg.norm(u) * np.linalg.norm(v))))
    return math.degrees(math.acos(min(1.0, c)))


def _parts(scene: dict, refs: list[str]) -> list[dict]:
    out = []
    for r in refs:
        if r.startswith("@"):
            out += [p for p in scene["parts"] if p["group"] == r[1:]]
        else:
            out += [p for p in scene["parts"] if p["id"] == r.split("#")[0]]
    if not out:
        raise ValueError("No parts to measure.")
    return out


def measure(scene: dict, mesh: _Mesh, ann: dict) -> float:
    kind, refs = ann["kind"], ann["refs"]
    if kind in ("diameter", "radius"):
        f = _fit(scene, mesh, refs[0])
        if f.get("radius") is None:
            raise ValueError("No fitting method for this face's radius.")
        return 2 * f["radius"] if kind == "diameter" else f["radius"]
    if kind == "distance":
        return _distance(_fit(scene, mesh, refs[0]), _fit(scene, mesh, refs[1]))
    if kind == "angle":
        return _angle(_fit(scene, mesh, refs[0]), _fit(scene, mesh, refs[1]))
    parts = _parts(scene, refs)
    if kind == "length":
        k = "xyz".index(ann["axis"])
        return float(
            max(mesh.part(p["id"]).vertices[:, k].max() for p in parts)
            - min(mesh.part(p["id"]).vertices[:, k].min() for p in parts)
        )
    if kind in ("volume", "mass"):
        total = 0.0
        for p in parts:
            vol = abs(float(_closed(mesh.part(p["id"])).volume))
            if kind == "mass":
                m = M.mass_g(vol, p["material"])
                if m is None:
                    raise ValueError(f'{p["id"]} has no density.')
                total += m
            else:
                total += vol
        return total
    if kind == "count":
        return float(sum(len(_closed(mesh.part(p["id"])).split(only_watertight=False)) for p in parts))
    raise ValueError(kind)


def _agree(kind: str, a: float, b: float) -> bool:
    abs_tol, rel_tol = AGREE[kind]
    return abs(a - b) <= max(abs_tol, rel_tol * abs(a), 1e-9)


def _fmt(x: float | None) -> str:
    return "—" if x is None else f"{x:.4g}"


def verify_bundle(out_dir: str) -> dict:
    path = os.path.join(out_dir, "scene.json")
    with open(path, encoding="utf-8") as f:
        scene = json.load(f)
    mesh = _Mesh(os.path.join(out_dir, scene["files"]["glb"])) if scene["files"].get("glb") else None

    items = [i for i in scene["checks"]["items"] if not i["id"].startswith(("mesh_", "ann_", "rule_"))]

    for p in scene["parts"]:
        closed = _closed(mesh.part(p["id"]))
        vol = abs(float(closed.volume))
        agree = _agree("volume", p["volume_mm3"], vol)
        items.append(
            {
                "id": f"mesh_{p['id']}",
                "title": f"{p['name']}: closed mesh, volume recomputed",
                "ok": bool(closed.is_watertight and agree),
                "method": "mesh volume (divergence theorem) against the kernel's volume",
                "detail": f"kernel {p['volume_mm3']:.4g} mm³, mesh {vol:.4g} mm³"
                + ("" if closed.is_watertight else ", mesh is not closed"),
                "refs": [p["id"]],
            }
        )

    counts = {"verified": 0, "mismatch": 0, "unconfirmed": 0}
    for ann in scene["annotations"]:
        if ann["kind"] == "note":
            ann["status"] = "note"
            continue
        if ann["kernel"] is None:
            ann["status"] = "error"
        else:
            try:
                ann["mesh"] = round(measure(scene, mesh, ann), 6)
            except Exception as e:  # noqa: BLE001
                ann["mesh"] = None
                ann["status"] = "unconfirmed"
                ann["reason"] = f"The mesh check could not measure it: {e}"
            if ann["mesh"] is not None:
                if not _agree(ann["kind"], ann["kernel"], ann["mesh"]):
                    ann["status"] = "unconfirmed"
                    ann["reason"] = f"Kernel {_fmt(ann['kernel'])} and mesh {_fmt(ann['mesh'])} disagree."
                elif ann["claim"] is not None and abs(ann["claim"] - ann["kernel"]) > ann["tolerance"]:
                    ann["status"] = "mismatch"
                    ann["reason"] = (
                        f"Claimed {_fmt(ann['claim'])} {ann['unit']}, measured {_fmt(ann['kernel'])} {ann['unit']}."
                    )
                else:
                    ann["status"] = "verified"
                    ann["reason"] = ""
        if ann["status"] in counts:
            counts[ann["status"]] += 1
        items.append(
            {
                "id": f"ann_{ann['id']}",
                "title": ann["label"],
                "ok": ann["status"] == "verified",
                "method": f"kernel B-rep, and {METHOD.get(ann['kind'], 'mesh')}",
                "detail": ann["reason"]
                or f"claim {_fmt(ann['claim'])}, kernel {_fmt(ann['kernel'])}, mesh {_fmt(ann['mesh'])} {ann['unit']}",
                "refs": ann["refs"],
            }
        )

    for rule in scene.get("rules", []):
        lo, hi = rule.get("min"), rule.get("max")
        bound = " and ".join(
            x for x in (f"at least {_fmt(lo)}" if lo is not None else "", f"at most {_fmt(hi)}" if hi is not None else "") if x
        )
        if rule["kernel"] is None:
            rule["status"] = "error"
        else:
            try:
                rule["mesh"] = round(measure(scene, mesh, rule), 6)
            except Exception as e:  # noqa: BLE001
                rule["mesh"] = None
                rule["status"] = "unconfirmed"
                rule["reason"] = f"The mesh check could not measure it: {e}"
            if rule["mesh"] is not None:
                inside = all(
                    (lo is None or v >= lo - 1e-9) and (hi is None or v <= hi + 1e-9)
                    for v in (rule["kernel"], rule["mesh"])
                )
                if not _agree(rule["kind"], rule["kernel"], rule["mesh"]):
                    rule["status"] = "unconfirmed"
                    rule["reason"] = f"Kernel {_fmt(rule['kernel'])} and mesh {_fmt(rule['mesh'])} disagree."
                elif not inside:
                    rule["status"] = "mismatch"
                    rule["reason"] = f"Measured {_fmt(rule['kernel'])}, must be {bound}."
                else:
                    rule["status"] = "verified"
                    rule["reason"] = f"Measured {_fmt(rule['kernel'])} (mesh {_fmt(rule['mesh'])}), {bound}."
        items.append(
            {
                "id": f"rule_{rule['id']}",
                "title": rule["label"],
                "ok": rule["status"] == "verified",
                "method": f"{rule.get('source') or 'rule'}; kernel B-rep and {METHOD.get(rule['kind'], 'mesh')}",
                "detail": rule["reason"],
                "refs": rule["refs"],
            }
        )

    passed = sum(1 for i in items if i["ok"])
    scene["checks"] = {
        "summary": {"passed": passed, "failed": len(items) - passed, **counts},
        "items": items,
    }
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(scene, f, indent=1, ensure_ascii=False)
    from .export import replace_file

    replace_file(tmp, path)
    with open(os.path.join(out_dir, "checks.json"), "w", encoding="utf-8") as f:
        json.dump(scene["checks"], f, indent=1, ensure_ascii=False)
    return scene
