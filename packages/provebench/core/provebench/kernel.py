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
from OCP.BRepTools import BRepTools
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
MESH_VOLUME = 0.004  # a mesh whose volume is further off than this is made finer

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


def tessellate(shape, angular: float = ANGULAR_DEFLECTION, linear: float = LINEAR_DEFLECTION) -> tuple[np.ndarray, np.ndarray, list[dict]]:
    """
    Mesh the whole solid at once (so neighbouring faces share their edge points), then read
    it face by face: triangles are ordered by face, and each face records its range.
    """
    with _MESH_LOCK:
        return _tessellate(shape, angular, linear)


def _tessellate(shape, angular: float, linear: float) -> tuple[np.ndarray, np.ndarray, list[dict]]:
    if angular != ANGULAR_DEFLECTION or linear != LINEAR_DEFLECTION:
        BRepTools.Clean_s(shape.wrapped)  # else the coarser mesh it has is kept
    BRepMesh_IncrementalMesh(shape.wrapped, linear, False, angular, True)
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


# ── equal parts, reckoned once ───────────────────────────────────────────────


def _mesh_props(v: np.ndarray, t: np.ndarray) -> tuple[float, np.ndarray]:
    """Volume and centroid of a closed mesh: signed tetrahedra from its middle."""
    if not len(t):
        return 0.0, np.zeros(3)
    o = v.mean(axis=0)
    a, b, c = v[t[:, 0]] - o, v[t[:, 1]] - o, v[t[:, 2]] - o
    vol = np.einsum("ij,ij->i", a, np.cross(b, c)) / 6.0
    total = float(vol.sum())
    return total, o + (vol[:, None] * (a + b + c) / 4.0).sum(axis=0) / (total or 1.0)


class Kind:
    """
    One solid, wherever it is placed. A rocket has thousands of screws but a few dozen kinds of
    them: mesh, volume, centre and validity belong to the solid and are found once, here in its own
    place; only its box depends on how it is turned.
    """

    def __init__(self, shape, linear: float = LINEAR_DEFLECTION):
        self.shape = shape  # at its own origin
        self.linear = linear  # how far its mesh may cut a corner, mm
        self.boxes: dict = {}
        self._done: dict = {}

    def _once(self, what, make):
        if what not in self._done:
            self._done[what] = make()
        return self._done[what]

    @property
    def mesh(self):
        """
        Vertices, triangles and the faces' triangle ranges. Where the triangles cut the corners of a
        thin turned wall (a nozzle, a dome) so far that its volume is off, they are made finer.
        """

        def make():
            m = tessellate(self.shape, linear=self.linear)
            for angular in (ANGULAR_DEFLECTION / 2, ANGULAR_DEFLECTION / 4):
                if abs(_mesh_props(m[0], m[1])[0] - self.volume) <= MESH_VOLUME * self.volume:
                    break
                m = tessellate(self.shape, angular, self.linear)
            return m

        return self._once("mesh", make)

    @property
    def volume(self) -> float:
        return self._once("volume", lambda: volume(self.shape))

    @property
    def valid(self) -> bool:
        return self._once("valid", lambda: is_valid(self.shape))

    @property
    def faces(self) -> int:
        return self._once("faces", lambda: len(self.shape.faces()))

    @property
    def center(self) -> np.ndarray:
        """The B-rep's centre of mass."""

        def make():
            props = GProp_GProps()
            BRepGProp.VolumeProperties_s(self.shape.wrapped, props)
            return _xyz(props.CentreOfMass())

        return self._once("center", make)

    @property
    def mesh_props(self) -> tuple[float, np.ndarray]:
        """Volume and centroid of the mesh."""
        return self._once("mesh_props", lambda: _mesh_props(*self.mesh[:2]))

    def box(self, at: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """The tight box of the solid placed by the 4×4 matrix `at`: found once per way it is turned."""
        key = tuple(np.round(at[:3, :3], 9).ravel() + 0.0)
        if key not in self.boxes:
            turned = _turned(self.shape, at)
            bb = turned.bounding_box(optimal=True)
            self.boxes[key] = (np.array([bb.min.X, bb.min.Y, bb.min.Z]), np.array([bb.max.X, bb.max.Y, bb.max.Z]))
        lo, hi = self.boxes[key]
        return lo + at[:3, 3], hi + at[:3, 3]


class Kinds:
    """The kinds of solid on a bench. Two parts are of one kind when they are the same solid, placed twice."""

    def __init__(self):
        self._kinds: dict = {}
        self.linear = LINEAR_DEFLECTION  # for the kinds still to come

    def of(self, shape) -> tuple[Kind, np.ndarray]:
        """The kind of a placed solid and where it is placed (a 4×4 matrix)."""
        w = shape.wrapped
        at = placement(w)
        rigid = abs(np.linalg.det(at[:3, :3]) - 1.0) < 1e-9
        # The kernel's own object for the solid is the key; kept here, it cannot be reused for another.
        key = (w.TShape(), int(w.Orientation()), None if rigid else tuple(at.ravel()))
        kind = self._kinds.get(key)
        if kind is None:
            kind = self._kinds[key] = Kind(_unplaced(shape) if rigid else shape, self.linear)
        return kind, at if rigid else np.eye(4)

    def box(self, shape) -> tuple[np.ndarray, np.ndarray]:
        kind, at = self.of(shape)
        return kind.box(at)


def placement(w) -> np.ndarray:
    """Where a kernel shape is placed, as a 4×4 matrix."""
    t = w.Location().Transformation()
    m = np.eye(4)
    for r in range(3):
        for c in range(4):
            m[r, c] = t.Value(r + 1, c + 1)
    return m


def _wrap(w):
    from build123d import Compound, Solid
    from OCP.TopAbs import TopAbs_SOLID
    from OCP.TopoDS import TopoDS

    return Solid(TopoDS.Solid(w)) if w.ShapeType() == TopAbs_SOLID else Compound(TopoDS.Compound(w))


def _unplaced(shape):
    from OCP.TopAbs import TopAbs_COMPOUND, TopAbs_SOLID

    w = shape.wrapped
    if w.Location().IsIdentity() or w.ShapeType() not in (TopAbs_SOLID, TopAbs_COMPOUND):
        return shape if w.Location().IsIdentity() else shape.moved(shape.location.inverse())
    return _wrap(w.Located(TopLoc_Location()))


def _turned(shape, at: np.ndarray):
    """The solid turned as `at` turns it, but not moved."""
    from OCP.gp import gp_Trsf

    r = at[:3, :3]
    if np.allclose(r, np.eye(3), atol=1e-12):
        return shape
    t = gp_Trsf()
    t.SetValues(*[float(x) for row in range(3) for x in (*r[row], 0.0)])
    return _wrap(shape.wrapped.Moved(TopLoc_Location(t)))


def common_volume_many(a, others: list) -> float | None:
    """The volume `a` shares with all the others together, in one operation; None when it did not work."""
    from OCP.collections import List_TopoDS_Shape

    args, tools = List_TopoDS_Shape(), List_TopoDS_Shape()
    args.Append(a.wrapped)
    for o in others:
        tools.Append(o.wrapped)
    op = BRepAlgoAPI_Common()
    op.SetArguments(args)
    op.SetTools(tools)
    op.SetRunParallel(True)
    op.Build()
    if not op.IsDone():
        return None
    props = GProp_GProps()
    BRepGProp.VolumeProperties_s(op.Shape(), props)
    return float(props.Mass())
