"""
Which turns leave a solid as it is. A skin with 144 rivet holes looks the same to every rivet of a
row, a flange to every sixth bolt: the overlap check asks each such question once.

A turn counts only when it maps every face onto a face of the same type, size, radius and direction
in the same place, and every line where two faces meet onto one of the same length in the same
place, one to one. A
solid it cannot prove symmetric is simply not, and its neighbours are judged one by one.
"""

from __future__ import annotations

import math

import numpy as np

from . import kernel

CLOSE = 1e-4


class Symmetry:
    def __init__(self, kind):
        self.kind = kind
        self._known: dict[bytes, bool] = {}
        self._features = None
        self._turns = None

    # ── what the solid is made of ────────────────────────────────────────────

    def _read(self):
        """Per face, and per line where two faces meet: where its centre is, what it is (type, size, radius) and which way it looks."""
        from OCP.BRep import BRep_Tool
        from OCP.BRepGProp import BRepGProp
        from OCP.GProp import GProp_GProps

        if self._features is not None:
            return self._features
        points, sizes, normals, axes = [], [], [], []
        meets: dict = {}  # an edge → the faces it belongs to
        axis, largest = None, 0.0
        names = {}
        for n, f in enumerate(self.kind.shape.faces()):
            props = GProp_GProps()
            BRepGProp.SurfaceProperties_s(f.wrapped, props, 1e-7)
            feat = kernel.face_feature(f)
            t = kernel.face_type(f)
            points.append(kernel._xyz(props.CentreOfMass()))
            r = float(feat.get("radius") or 0.0)
            sizes.append((10.0 * (1 + names.setdefault(t, len(names))), math.sqrt(abs(props.Mass())), r,
                          float(feat.get("major") or 0.0)))
            normals.append(feat["normal"] if feat["kind"] == "plane" else np.zeros(3))
            axes.append(feat["dir"] if feat["kind"] == "axis" else np.zeros(3))
            if feat["kind"] == "axis" and t in ("cylinder", "cone", "torus") and props.Mass() > largest:
                axis, largest = (feat["point"], feat["dir"] / np.linalg.norm(feat["dir"])), props.Mass()
            for e in f.edges():
                # Where a round face is sewn to itself is the program's choice, not the part's shape ...
                if not BRep_Tool.IsClosed_s(e.wrapped, f.wrapped):
                    meets.setdefault((e.wrapped.TShape(), tuple(np.round(kernel.placement(e.wrapped).ravel(), 9))),
                                     (e.wrapped, []))[1].append(n)
        # ... and so is a line cut in pieces there: the pieces between the same faces are one line.
        lines: dict = {}
        for edge, ns in meets.values():
            props = GProp_GProps()
            BRepGProp.LinearProperties_s(edge, props)
            line = lines.setdefault(tuple(sorted(ns)), [0.0, np.zeros(3)])
            line[0] += props.Mass()
            line[1] += props.Mass() * kernel._xyz(props.CentreOfMass())
        total, middle = 0.0, np.zeros(3)
        for length, moment in lines.values():
            total, middle = total + length, middle + moment
            points.append(moment / max(length, 1e-12))
            sizes.append((-10.0, length, 0.0, 0.0))
            normals.append(np.zeros(3))
            axes.append(np.zeros(3))
        self._features = (np.array(points), np.array(sizes), np.array(normals), np.array(axes))
        self.axis = axis
        self.middle = middle / total if total else self.kind.center
        self._tree = None
        return self._features

    def _row(self, turn: np.ndarray) -> np.ndarray:
        p, s, n, a = self._read()
        r = turn[:3, :3]
        a = a @ r.T
        both = (a[:, :, None] * a[:, None, :]).reshape(len(a), 9)  # an axis has no front and back
        return np.hstack([p @ r.T + turn[:3, 3], s, n @ r.T, both])

    def keeps(self, turn: np.ndarray) -> bool:
        """Whether the solid, turned and moved by this 4×4 matrix, is where it was."""
        from scipy.spatial import cKDTree

        key = (np.round(turn[:3], 5) + 0.0).tobytes()
        if key not in self._known:
            self._read()
            c = self.middle
            ok = bool(np.linalg.norm(turn[:3, :3] @ c + turn[:3, 3] - c) < CLOSE)
            if ok:
                if self._tree is None:
                    self._tree = cKDTree(self._row(np.eye(4)))
                d, i = self._tree.query(self._row(turn), distance_upper_bound=CLOSE)
                ok = bool(np.all(np.isfinite(d))) and len(np.unique(i)) == len(i)
            self._known[key] = ok
        return self._known[key]

    # ── its own turns ────────────────────────────────────────────────────────

    def turns(self) -> tuple[bool, list[np.ndarray]]:
        """(round about its axis, the turns about it that keep it: at least the one that does nothing)."""
        if self._turns is None:
            self._read()
            self._turns = (False, [np.eye(4)])
            if self.axis is not None:
                if self.keeps(about(*self.axis, 1.0)) and self.keeps(about(*self.axis, 2.3)):
                    self._turns = (True, [np.eye(4)])
                else:
                    for n in (12, 8, 6, 5, 4, 3, 2):
                        if self.keeps(about(*self.axis, 2 * math.pi / n)):
                            self._turns = (False, [about(*self.axis, 2 * math.pi * k / n) for k in range(n)])
                            break
        return self._turns


def about(point, direction, angle: float) -> np.ndarray:
    """A turn by `angle` (rad) about a line, as a 4×4 matrix."""
    x, y, z = direction
    c, s = math.cos(angle), math.sin(angle)
    k = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    m = np.eye(4)
    m[:3, :3] = c * np.eye(3) + s * k + (1 - c) * np.outer(direction, direction)
    m[:3, 3] = np.asarray(point) - m[:3, :3] @ np.asarray(point)
    return m


def same_place(a: Symmetry, b: Symmetry, one: np.ndarray, two: np.ndarray) -> bool:
    """
    Whether a part of kind b placed at `two` lies to a part of kind a just as one placed at `one`
    does: a turn that keeps a (after a turn that keeps b) takes the one to the other.
    """
    is_round, own = b.turns()
    if is_round:
        one, two = _upright(a, b, one), _upright(a, b, two)
    back = np.linalg.inv(one)
    return any(a.keeps(two @ h @ back) for h in own)


def _upright(a: Symmetry, b: Symmetry, at: np.ndarray) -> np.ndarray:
    """A round part turned about its own axis to a way that depends only on how it lies to a."""
    a._read()
    point, d = b.axis
    z = at[:3, :3] @ d
    here = at[:3, :3] @ point + at[:3, 3]
    x = here - a.middle
    x = x - z * (x @ z)
    if np.linalg.norm(x) < 1e-3 and a.axis is not None:
        x = a.axis[1] - z * (a.axis[1] @ z)
    if np.linalg.norm(x) < 1e-3:
        return at
    x = x / np.linalg.norm(x)
    u = np.cross(d, [1.0, 0, 0] if abs(d[0]) < 0.9 else [0, 1.0, 0])
    u = u / np.linalg.norm(u)  # b's own mark, square to its axis: turned to look along x
    now = at[:3, :3] @ u
    angle = math.atan2(float(np.cross(now, x) @ z), float(now @ x))
    return about(here, z, angle) @ at
