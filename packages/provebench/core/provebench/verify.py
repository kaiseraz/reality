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
    """The meshes of the bundle: equal parts share one, placed by a matrix each."""

    def __init__(self, glb_path: str):
        scene = trimesh.load(glb_path, force="scene", process=False)
        self.geometry = scene.geometry
        self.nodes: dict[str, tuple[np.ndarray, str]] = {n: scene.graph[n] for n in scene.graph.nodes_geometry}
        self._placed: dict[str, trimesh.Trimesh] = {}
        self._closed: dict[str, tuple[float, bool]] = {}
        self._bodies: dict[str, int] = {}

    def node(self, pid: str) -> tuple[np.ndarray, str]:
        if pid not in self.nodes:
            raise ValueError(f'The mesh has no part "{pid}".')
        return self.nodes[pid]

    def part(self, pid: str) -> trimesh.Trimesh:
        """A part's mesh in its place."""
        at, geom = self.node(pid)
        if np.allclose(at, np.eye(4)):
            return self.geometry[geom]
        if pid not in self._placed:
            m = self.geometry[geom].copy()
            m.apply_transform(at)
            if len(self._placed) > 64:  # only the last few are asked for again
                self._placed.clear()
            self._placed[pid] = m
        return self._placed[pid]

    def bounds(self, pid: str) -> tuple[np.ndarray, np.ndarray]:
        at, geom = self.node(pid)
        v = self.geometry[geom].vertices @ at[:3, :3].T + at[:3, 3]
        return v.min(axis=0), v.max(axis=0)

    def rigid(self, pid: str) -> bool:
        """Whether the part is only turned and moved: then the volume of its mesh is its own."""
        r = self.node(pid)[0][:3, :3]
        return bool(np.allclose(r @ r.T, np.eye(3), atol=1e-6) and np.linalg.det(r) > 0)

    def volume(self, pid: str) -> tuple[float, bool]:
        """Volume of the closed mesh, and whether it is closed."""
        geom = self.node(pid)[1]
        if not self.rigid(pid):
            c = _closed(self.part(pid))
            return abs(float(c.volume)), bool(c.is_watertight)
        if geom not in self._closed:
            c = _closed(self.geometry[geom])
            self._closed[geom] = (abs(float(c.volume)), bool(c.is_watertight))
        return self._closed[geom]

    def closed_together(self, pid: str) -> bool:
        """
        Whether the mesh of several solids has no open edge. Where two of them lie on each other an
        edge has four triangles, which is no hole: every one is still met by one that runs back.
        """
        c = _closed(self.part(pid))
        there, n = np.unique(c.edges, axis=0, return_counts=True)
        back, m = np.unique(c.edges[:, ::-1], axis=0, return_counts=True)
        return bool(np.array_equal(there, back) and np.array_equal(n, m))

    def bodies(self, pid: str) -> int:
        geom = self.node(pid)[1]
        if geom not in self._bodies:
            self._bodies[geom] = len(_closed(self.geometry[geom]).split(only_watertight=False))
        return self._bodies[geom]


def _closed(m: trimesh.Trimesh) -> trimesh.Trimesh:
    c = trimesh.Trimesh(vertices=m.vertices.copy(), faces=m.faces.copy(), process=False)
    c.merge_vertices(digits_vertex=6)
    # Where a round face runs to a point the kernel puts a triangle of no size, two of its corners
    # the tip itself. Joined, it is a line; left in, the tip would read as a hole.
    f = c.faces
    c.update_faces((f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 2] != f[:, 0]))
    return c


# ── fitting ──────────────────────────────────────────────────────────────────


def _face_tris(scene: dict, mesh: _Mesh, ref: str):
    pid, idx = ref.split("#", 1)
    part = next((p for p in scene["parts"] if p["id"] == pid), None)
    if part is None:
        raise ValueError(f'No part "{pid}".')
    if "faces" not in part:  # the faces of the equal part whose geometry it shares
        part = next(p for p in scene["parts"] if p["id"] == part["like"])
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
        boxes = [mesh.bounds(p["id"]) for p in parts]
        return float(max(hi[k] for _, hi in boxes) - min(lo[k] for lo, _ in boxes))
    if kind in ("volume", "mass"):
        total = 0.0
        for p in parts:
            vol = mesh.volume(p["id"])[0]
            if kind == "mass":
                m = vol / 1000 * p["density_g_cm3"] if p.get("density_g_cm3") else M.mass_g(vol, p["material"])
                if m is None:
                    raise ValueError(f'{p["id"]} has no density.')
                total += m
            else:
                total += vol
        return total
    if kind == "count":
        return float(sum(mesh.bodies(p["id"]) for p in parts))
    raise ValueError(kind)


def _in_place(mesh: _Mesh, p: dict) -> bool:
    """Whether a part's mesh fills the box the kernel measured, and is only turned and moved there."""
    lo, hi = mesh.bounds(p["id"])
    a, b = np.array(p["bounds"]["min"]), np.array(p["bounds"]["max"])
    tol = 0.05 + 2e-3 * float(np.linalg.norm(b - a))
    return mesh.rigid(p["id"]) and bool(np.all(np.abs(lo - a) <= tol) and np.all(np.abs(hi - b) <= tol))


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

    equal: dict[str, list[dict]] = {}
    for p in scene["parts"]:
        equal.setdefault(p.get("like", p["id"]), []).append(p)
    for first, same in equal.items():
        p = same[0]
        vol, closed = mesh.volume(first)
        if not closed and p.get("solids", 1) > 1:
            closed = mesh.closed_together(first)
        agree = _agree("volume", p["volume_mm3"], vol)
        # Equal parts share one mesh, so what is left to check of each is where it is.
        astray = [q["id"] for q in same if not _in_place(mesh, q)]
        items.append(
            {
                "id": f"mesh_{p['id']}",
                "title": f"{p['name']}: closed mesh, volume recomputed"
                + (f", {len(same)} equal parts each in its place" if len(same) > 1 else ""),
                "ok": bool(closed and agree and not astray),
                "method": "mesh volume (divergence theorem) and the box of each part's mesh, against the kernel's",
                "detail": f"kernel {p['volume_mm3']:.4g} mm³, mesh {vol:.4g} mm³"
                + ("" if closed else ", mesh is not closed")
                + (f"; not where the kernel has it: {', '.join(astray[:20])}" if astray else ""),
                "refs": astray or [q["id"] for q in same],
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
