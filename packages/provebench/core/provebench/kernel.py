"""
The kernel side: what the exact B-rep geometry (OpenCascade) says.

Measurements here read the analytic surfaces: a cylinder's radius from its definition, a
plane's normal from its equation. The independent check (verify.py) never calls this
module; it measures the same things again on the exported mesh by fitting.
"""

from __future__ import annotations

import math

import threading

import numpy as np
from OCP.BRep import BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.GeomAbs import (
    GeomAbs_BSplineSurface,
    GeomAbs_Cone,
    GeomAbs_Cylinder,
    GeomAbs_Plane,
    GeomAbs_Sphere,
    GeomAbs_Torus,
)
from OCP.GProp import GProp_GProps
from OCP.BRepGProp import BRepGProp
from OCP.TopAbs import TopAbs_REVERSED
from OCP.TopLoc import TopLoc_Location

LINEAR_DEFLECTION = 0.01  # mm
ANGULAR_DEFLECTION = 0.2  # rad

_TYPES = {
    GeomAbs_Plane: "plane",
    GeomAbs_Cylinder: "cylinder",
    GeomAbs_Cone: "cone",
    GeomAbs_Sphere: "sphere",
    GeomAbs_Torus: "torus",
    GeomAbs_BSplineSurface: "bspline",
}


def face_type(face) -> str:
    return _TYPES.get(BRepAdaptor_Surface(face.wrapped).GetType(), "other")


def _xyz(p) -> np.ndarray:
    return np.array([p.X(), p.Y(), p.Z()], dtype=float)


def face_feature(face) -> dict:
    """The analytic feature of a face: a plane (point, normal) or an axis (point, dir, radius)."""
    s = BRepAdaptor_Surface(face.wrapped)
    t = s.GetType()
    if t == GeomAbs_Plane:
        pl = s.Plane()
        n = _xyz(pl.Axis().Direction())
        if face.wrapped.Orientation() == TopAbs_REVERSED:
            n = -n
        return {"kind": "plane", "point": _xyz(pl.Location()), "normal": n}
    if t == GeomAbs_Cylinder:
        c = s.Cylinder()
        ax = c.Axis()
        return {"kind": "axis", "point": _xyz(ax.Location()), "dir": _xyz(ax.Direction()), "radius": c.Radius()}
    if t == GeomAbs_Sphere:
        sp = s.Sphere()
        return {"kind": "point", "point": _xyz(sp.Location()), "radius": sp.Radius()}
    if t == GeomAbs_Cone:
        c = s.Cone()
        ax = c.Axis()
        return {"kind": "axis", "point": _xyz(ax.Location()), "dir": _xyz(ax.Direction()), "radius": None}
    if t == GeomAbs_Torus:
        tor = s.Torus()
        ax = tor.Axis()
        return {
            "kind": "axis",
            "point": _xyz(ax.Location()),
            "dir": _xyz(ax.Direction()),
            "radius": tor.MinorRadius(),
            "major": tor.MajorRadius(),
        }
    return {"kind": "point", "point": face_center(face)}


def face_center(face) -> np.ndarray:
    props = GProp_GProps()
    BRepGProp.SurfaceProperties_s(face.wrapped, props)
    return _xyz(props.CentreOfMass())


def face_anchor(face) -> tuple[list[float], list[float]]:
    """A point on the face for a label, with the outward normal there."""
    if face_type(face) == "plane":
        p = face_center(face)
    else:
        p = _xyz_v(face.position_at(0.5, 0.5))
    n = _xyz_v(face.normal_at(face.position_at(0.5, 0.5)))
    return [round(float(x), 4) for x in p], [round(float(x), 4) for x in n]


def _xyz_v(v) -> np.ndarray:
    return np.array([v.X, v.Y, v.Z], dtype=float)


def line_distance(p1, d1, p2, d2) -> float:
    d1 = d1 / np.linalg.norm(d1)
    d2 = d2 / np.linalg.norm(d2)
    c = np.cross(d1, d2)
    w = p2 - p1
    if np.linalg.norm(c) < 1e-9:  # parallel axes
        return float(np.linalg.norm(w - np.dot(w, d1) * d1))
    return float(abs(np.dot(w, c)) / np.linalg.norm(c))


def feature_distance(a: dict, b: dict) -> float:
    """Distance between two features, the same rules as the mesh check uses."""
    ka, kb = a["kind"], b["kind"]
    if ka == "plane" and kb == "plane":
        n = a["normal"] / np.linalg.norm(a["normal"])
        if abs(abs(np.dot(n, b["normal"] / np.linalg.norm(b["normal"]))) - 1) > 1e-3:
            raise ValueError("The two planes are not parallel; measure an angle instead.")
        return float(abs(np.dot(b["point"] - a["point"], n)))
    if ka == "axis" and kb == "axis":
        return line_distance(a["point"], a["dir"], b["point"], b["dir"])
    if {ka, kb} == {"axis", "plane"}:
        ax, pl = (a, b) if ka == "axis" else (b, a)
        n = pl["normal"] / np.linalg.norm(pl["normal"])
        if abs(np.dot(n, ax["dir"] / np.linalg.norm(ax["dir"]))) > 1e-3:
            raise ValueError("The axis is not parallel to the plane.")
        return float(abs(np.dot(ax["point"] - pl["point"], n)))
    if ka == "axis" or kb == "axis":
        ax, pt = (a, b) if ka == "axis" else (b, a)
        d = ax["dir"] / np.linalg.norm(ax["dir"])
        w = pt["point"] - ax["point"]
        return float(np.linalg.norm(w - np.dot(w, d) * d))
    if ka == "plane" or kb == "plane":
        pl, pt = (a, b) if ka == "plane" else (b, a)
        n = pl["normal"] / np.linalg.norm(pl["normal"])
        return float(abs(np.dot(pt["point"] - pl["point"], n)))
    return float(np.linalg.norm(a["point"] - b["point"]))


def feature_angle(a: dict, b: dict) -> float:
    def direction(f):
        if f["kind"] == "plane":
            return f["normal"]
        if f["kind"] == "axis":
            return f["dir"]
        raise ValueError("An angle needs planes or axes.")

    u, v = direction(a), direction(b)
    c = abs(float(np.dot(u, v) / (np.linalg.norm(u) * np.linalg.norm(v))))
    return math.degrees(math.acos(min(1.0, c)))


def point_distance(face, point) -> float:
    """Shortest distance from a point to the face (its trimmed surface, not just its centre)."""
    from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeVertex
    from OCP.BRepExtrema import BRepExtrema_DistShapeShape
    from OCP.gp import gp_Pnt

    v = BRepBuilderAPI_MakeVertex(gp_Pnt(*[float(x) for x in point])).Vertex()
    d = BRepExtrema_DistShapeShape(face.wrapped, v)
    return float(d.Value()) if d.IsDone() else math.inf


def volume(shape) -> float:
    props = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape.wrapped, props)
    return float(props.Mass())


def common_volume(a, b) -> float:
    op = BRepAlgoAPI_Common(a.wrapped, b.wrapped)
    op.Build()
    if not op.IsDone():
        return 0.0
    props = GProp_GProps()
    BRepGProp.VolumeProperties_s(op.Shape(), props)
    return float(props.Mass())


# OpenCascade keeps a solid's triangulation inside the solid: meshing it in one thread while
# another reads it mixes the two (a live preview's background check does exactly that).
_MESH_LOCK = threading.RLock()


def tessellate(shape) -> tuple[np.ndarray, np.ndarray, list[dict]]:
    """
    Mesh the whole solid at once (so neighbouring faces share their edge points), then read
    it face by face: triangles are ordered by face, and each face records its range.
    """
    with _MESH_LOCK:
        return _tessellate(shape)


def _tessellate(shape) -> tuple[np.ndarray, np.ndarray, list[dict]]:
    BRepMesh_IncrementalMesh(shape.wrapped, LINEAR_DEFLECTION, False, ANGULAR_DEFLECTION, True)
    vertices: list[np.ndarray] = []
    triangles: list[np.ndarray] = []
    faces: list[dict] = []
    offset = 0
    tri_count = 0
    for i, face in enumerate(shape.faces()):
        loc = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face.wrapped, loc)
        if tri is None:
            faces.append({"i": i, "type": face_type(face), "start": tri_count, "count": 0})
            continue
        trsf = loc.Transformation()
        nodes = np.array(
            [_xyz(tri.Node(k).Transformed(trsf)) for k in range(1, tri.NbNodes() + 1)], dtype=float
        )
        tris = np.array([tri.Triangle(k).Get() for k in range(1, tri.NbTriangles() + 1)], dtype=np.int64) - 1
        if face.wrapped.Orientation() == TopAbs_REVERSED:
            tris = tris[:, [0, 2, 1]]
        vertices.append(nodes)
        triangles.append(tris + offset)
        faces.append({"i": i, "type": face_type(face), "start": tri_count, "count": int(len(tris))})
        offset += len(nodes)
        tri_count += len(tris)
    v = np.vstack(vertices) if vertices else np.zeros((0, 3))
    t = np.vstack(triangles) if triangles else np.zeros((0, 3), dtype=np.int64)
    return v, t, faces


def is_valid(shape) -> bool:
    v = shape.is_valid
    return bool(v() if callable(v) else v)
