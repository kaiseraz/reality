"""
The bench: where an agent puts parts, says how the model comes apart, and writes the numbers
it wants shown on the model. Every number is measured on the exact geometry here, and again
on the exported mesh by the independent check (verify.py) when the bench is saved.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from decimal import Decimal

import numpy as np

from . import kernel
from . import materials as M

_ID = re.compile(r"^[a-z0-9_\-]+$")
GROUP_COLORS = ["#72bfff", "#f2b766", "#5fd3a6", "#ff7b8a", "#a99cff", "#7fe3f0", "#ff9f6e", "#c9d8e8"]  # Astra palette

KINDS = {
    "diameter": "mm",
    "radius": "mm",
    "distance": "mm",
    "angle": "°",
    "length": "mm",
    "volume": "mm³",
    "mass": "g",
    "count": "",
}


@dataclass
class Part:
    id: str
    name: str
    shape: object
    group: str
    material: str
    color: str | None = None
    description: str = ""
    explode: dict | None = None
    history: object | None = None  # how it is made, step by step (provebench.history)
    density: float | None = None  # g/cm³ of its own: a mix, a bought part, a board with what is on it
    made_of: str = ""  # what the parts list calls the material, when it is none of the table

    @property
    def density_g_cm3(self) -> float:
        return self.density if self.density else M.material(self.material).density_g_cm3

    @property
    def material_name(self) -> str:
        return self.made_of or M.material(self.material).name


@dataclass
class Annotation:
    id: str
    label: str
    kind: str
    refs: list[str]
    claim: float | None = None
    tolerance: float | None = None
    axis: str | None = None
    note: str = ""
    kernel: float | None = None
    error: str | None = None
    anchor: dict = field(default_factory=dict)
    on_model: bool = True


@dataclass
class Rule(Annotation):
    min: float | None = None
    max: float | None = None
    source: str = ""


# How far two methods may lie apart when both still give the number that was claimed.
CLAIMED_REL = 0.005


def _claim_tolerance(claim) -> float:
    """Half a unit of the last digit the author wrote: 5.7 allows ±0.05, 22 allows ±0.5."""
    d = Decimal(claim if isinstance(claim, str) else repr(claim))
    exp = d.as_tuple().exponent
    return 0.5 * 10.0 ** int(exp) if isinstance(exp, int) else 0.5


class Bench:
    def __init__(self, title: str = "Untitled", description: str = ""):
        self.title = title
        self.description = description
        self.parts: dict[str, Part] = {}
        self.groups: dict[str, dict] = {}
        self.annotations: list[Annotation] = []
        self.rules: list[Rule] = []
        # Extra sections of scene.json (e.g. "flex") and extra files written with the bundle.
        self.extras: dict[str, object] = {}
        self.writers: list[tuple[str, str, object]] = []
        self.notes: list[dict] = []
        self.kinds = kernel.Kinds()  # equal solids, reckoned once
        self._live = None  # the live session, once there is one (bench.live)

    # ── rules and extra files ────────────────────────────────────────────────

    def rule(
        self,
        title: str,
        kind: str,
        refs: list[str] | str,
        *,
        min: float | None = None,
        max: float | None = None,
        axis: str | None = None,
        source: str = "",
    ) -> "Rule":
        """
        A limit the design must keep: the quantity (measured like a label of the same kind)
        must lie within [min, max]. Both measurements are checked against it.
        """
        if isinstance(refs, str):
            refs = [refs]
        r = Rule(id=f"r{len(self.rules) + 1}", label=title, kind=kind, refs=list(refs), axis=axis)
        r.min, r.max, r.source = min, max, source
        try:
            m = self._measure(r)
            r.kernel = None if m is None else float(m)
        except Exception as e:  # noqa: BLE001
            r.error = str(e)
        self.rules.append(r)
        return r

    def note_check(self, id: str, title: str, ok: bool, method: str, detail: str = "", refs=None) -> None:
        """A check computed by a domain module (e.g. the flex rules), reported with its method."""
        self.notes.append({"id": id, "title": title, "ok": bool(ok), "method": method, "detail": detail, "refs": refs or []})

    def twice(self, id: str, title: str, a: float, b: float, *, method_a: str, method_b: str, unit: str = "",
              claim: float | str | None = None, rel: float | None = None, abs_tol: float = 1e-9, refs=None,
              min: float | None = None, max: float | None = None) -> float:
        """
        A number computed twice, by two independent methods. It counts only when the two agree
        (within rel × the value, or abs_tol) and, if a claim is given, when the claim matches to
        the digits it was written with. Returns the first value.
        Without a `rel` of its own the two must agree to 1e-6, or, when a claim is given, both must
        round to the claim as it is written and lie within 0.5 % of each other: 1.71183 and 1.71209
        both are the 1.712 that was claimed.
        `min` and `max` are the goal: what the number has to be for the thing to work. Two methods
        that agree only say that it was computed right; with a goal the check fails when it is missed.
        """
        for bound in (min, max):
            if bound is not None and (isinstance(bound, bool) or not isinstance(bound, (int, float)) or bound != bound):
                raise ValueError(f'"{id}": min and max are numbers.')
        if min is not None and max is not None and min > max:
            raise ValueError(f'"{id}": min is greater than max.')
        if any(n["id"] == id for n in self.notes):
            raise ValueError(f'There is already a check "{id}".')
        a, b = float(a), float(b)
        off, size = abs(a - b), abs(a) if abs(a) > abs(b) else abs(b)
        near = (1e-6 if rel is None else rel) * size
        agree = off <= (near if near > abs_tol else abs_tol)
        if not agree and rel is None and claim is not None:
            tol = _claim_tolerance(claim)
            agree = off <= CLAIMED_REL * size and all(abs(float(claim) - x) <= tol for x in (a, b))
        ok = agree and all(map(lambda x: x == x, (a, b)))  # NaN never passes
        detail = f"{method_a}: {_g(a)} {unit} · {method_b}: {_g(b)} {unit}".replace("  ", " ")
        if not agree:
            by = f" by {off / size * 100:.2g} %" if size > 0 and off == off else ""
            detail = f"The two methods disagree{by}. " + detail
        if claim is not None:
            tol = _claim_tolerance(claim)
            if abs(float(claim) - a) > tol:
                ok = False
                detail = f"Claimed {claim} {unit}, computed {_g(a)} {unit}. " + detail
            else:
                detail = f"claim {claim} {unit} · " + detail
        values = {"a": a, "b": b, "claim": None if claim is None else float(claim), "unit": unit}
        if min is not None or max is not None:
            # Up to the last digits of a float: 1.3 out of a sum is 1.3.
            low = min is not None and any(x < min - 1e-6 * (1 + abs(min)) for x in (a, b))
            high = max is not None and any(x > max + 1e-6 * (1 + abs(max)) for x in (a, b))
            goal = " and ".join([*([f"at least {_g(min)}"] if min is not None else []), *([f"at most {_g(max)}"] if max is not None else [])])
            goal = f"{goal} {unit}".strip()
            values |= {"min": min, "max": max, "sound": bool(ok)}
            if low or high:
                ok = False
                detail = f"Goal missed: {_g(a)} {unit}, needed {goal}. ".replace(" ,", ",") + detail
            else:
                detail = f"goal {goal} · " + detail
        self.notes.append({"id": id, "title": title, "ok": bool(ok), "method": f"{method_a}, and independently {method_b}",
                           "detail": detail, "refs": refs or [], "values": values})
        return a

    def live(self, out_dir: str, who: str = "Bot"):
        """Show the work while it happens: see provebench.live.Live."""
        from .live import Live

        return Live(self, out_dir, who)

    def step(self, text: str | None = None, *, force: bool = False, before=None) -> None:
        """A change worth showing: when the bench is live it shows at once (see Live.step); else nothing."""
        if self._live is not None:
            self._live.step(text, force=force, before=before)

    def write_file(self, label: str, filename: str, writer) -> None:
        """Write an extra file into the bundle on save: writer(path) creates it."""
        self.writers.append((label, filename, writer))

    # ── parts ────────────────────────────────────────────────────────────────

    def add(
        self,
        id: str,
        shape,
        *,
        name: str | None = None,
        group: str = "main",
        material: str | None = None,
        color: str | None = None,
        description: str = "",
        at=None,
        density: float | None = None,
        made_of: str = "",
    ) -> Part:
        """
        Put a solid on the bench, in its final place (or moved by `at`, a build123d Location).
        `density` (g/cm³) and `made_of` are for what no material of the table describes: a mix, a
        bought part, a board with its components.
        `shape` may be a History (provebench.history): the part is its last step, and the build
        plan draws its steps.
        """
        if not _ID.match(id):
            raise ValueError(f'Part id "{id}" must be lower case letters, digits, _ or -.')
        if id in self.parts:
            raise ValueError(f'There is already a part "{id}".')
        from .history import History

        history = None
        if isinstance(shape, History):
            history = shape.moved(at) if at is not None else shape
            shape, at = history.shape, None
            name = name or history.name or None
            material = material or history.material
        material = material or "generic"
        known = M.find(material)
        if known is None:
            # Nobody can list every material: the part keeps the name it was given. Its mass is
            # known only with a density, and nothing is made up for it.
            made_of = made_of or str(material).strip()
            if density is None:
                print(f'Part "{id}": "{material}" is not in the material table, so it has no mass. '
                      "Give density=<g/cm³> from its data sheet if the mass matters.")
        material = known or "generic"
        if density is not None and not (isinstance(density, (int, float)) and 0 < density < 25):
            raise ValueError(f'Part "{id}": density is in g/cm³, above 0 and below 25.')
        if at is not None:
            shape = shape.moved(at)
        if not hasattr(shape, "wrapped") or self.kinds.of(shape)[0].volume <= 0:
            raise ValueError(f'Part "{id}" is not a solid with volume.')
        if group not in self.groups:
            self.groups[group] = {
                "id": group,
                "name": group.replace("_", " ").capitalize(),
                "color": GROUP_COLORS[len(self.groups) % len(GROUP_COLORS)],
            }
        part = Part(id, name or id.replace("_", " ").capitalize(), shape, group, material, color, description,
                    history=history, density=None if density is None else float(density), made_of=made_of)
        self.parts[id] = part
        self.step()
        return part

    def group(self, id: str, *, name: str | None = None, color: str | None = None, parent: str | None = None,
              explode=None, distance: float = 0.0) -> None:
        """
        A group of parts: a sub-assembly. With `parent` it sits inside another group, so the model
        is a tree (rocket → stage → tank section → tank). With `explode` (a direction) and `distance`
        the whole sub-assembly moves in that way when its parent is put together.
        """
        g = self.groups.setdefault(id, {"id": id, "name": id, "color": GROUP_COLORS[len(self.groups) % 8]})
        if name:
            g["name"] = name
        if color:
            g["color"] = color
        if parent is not None:
            if parent == id:
                raise ValueError(f'Group "{id}" cannot be its own parent.')
            self.groups.setdefault(parent, {"id": parent, "name": parent.replace("_", " ").capitalize(),
                                            "color": GROUP_COLORS[len(self.groups) % 8]})
            g["parent"] = parent
        if explode is not None:
            d = np.array(explode, dtype=float)
            if np.linalg.norm(d) == 0:
                raise ValueError("The explode direction must not be zero.")
            g["explode"] = {"dir": [round(float(x), 6) for x in d / np.linalg.norm(d)], "distance": float(distance)}

    def subtree(self, group: str) -> list[str]:
        """The group and every group inside it, depth first."""
        out, todo = [], [group]
        while todo:
            g = todo.pop(0)
            if g in out:
                continue
            out.append(g)
            todo[:0] = [c for c, v in self.groups.items() if v.get("parent") == g]
        return out

    def level(self, group: str) -> int:
        """How deep a group sits in the tree: 1 for a top-level group."""
        n, seen = 1, {group}
        while (p := self.groups.get(group, {}).get("parent")) and p not in seen:
            n, group = n + 1, p
            seen.add(p)
        return n

    def explode(self, part: str, direction=(0, 0, 1), distance: float = 20.0, order: int = 0) -> None:
        """How a part moves out in the exploded view: a direction, how far (mm) and in which stage."""
        d = np.array(direction, dtype=float)
        if np.linalg.norm(d) == 0:
            raise ValueError("The explode direction must not be zero.")
        self._part(part).explode = {
            "dir": [round(float(x), 6) for x in d / np.linalg.norm(d)],
            "distance": float(distance),
            "order": int(order),
        }

    # ── finding faces ────────────────────────────────────────────────────────

    def faces(self, part: str, type: str | None = None) -> list[dict]:
        """The faces of a part, with what an agent needs to pick one: type, centre, radius, normal."""
        out = []
        for i, f in enumerate(self._part(part).shape.faces()):
            t = kernel.face_type(f)
            if type and t != type:
                continue
            feat = kernel.face_feature(f)
            row = {"ref": f"{part}#{i}", "type": t, "center": _r(kernel.face_center(f)), "area": round(f.area, 3)}
            if feat.get("radius") is not None:
                row["radius"] = round(float(feat["radius"]), 4)
            if feat["kind"] == "plane":
                row["normal"] = _r(feat["normal"])
            if feat["kind"] == "axis":
                row["axis"] = _r(feat["dir"])
            out.append(row)
        return out

    def face(self, part: str, type: str | None = None, near=(0, 0, 0), radius: float | None = None) -> str:
        """
        The face of `part` that passes nearest to the point `near` (optionally of a type and
        radius), as part#i. Distance is to the face itself, so a point on a face picks that face.
        """
        rows = self.faces(part, type)
        if radius is not None:
            rows = [r for r in rows if "radius" in r and abs(r["radius"] - radius) < 1e-3]
        if not rows:
            raise ValueError(f'No {type or ""} face{" of radius " + str(radius) if radius else ""} on "{part}".')
        p = np.array(near, dtype=float)
        faces = self._part(part).shape.faces()

        def key(r):
            i = int(r["ref"].split("#")[1])
            return (round(kernel.point_distance(faces[i], p), 6), float(np.linalg.norm(np.array(r["center"]) - p)))

        return min(rows, key=key)["ref"]

    # ── annotations ──────────────────────────────────────────────────────────

    def annotate(
        self,
        label: str,
        kind: str,
        refs: list[str] | str,
        *,
        claim: float | str | None = None,
        tolerance: float | None = None,
        axis: str | None = None,
        note: str = "",
        on_model: bool = True,
    ) -> Annotation:
        """
        A label on the model. `kind` says what is measured on `refs`:
          diameter / radius   one cylindrical or spherical face
          distance            two faces (parallel planes, axes, or an axis and a plane)
          angle               two planar faces or axes, in degrees
          length              extent of parts (or @group) along `axis`
          volume / mass       of parts or @group
          count               solids in the parts or @group
          note                no number, only text
        `claim` is the value you expect; the label shows the measured value, and says so when
        your claim does not match it.
        """
        if isinstance(refs, str):
            refs = [refs]
        if kind not in KINDS and kind != "note":
            raise ValueError(f'Unknown kind "{kind}". Use one of: {", ".join(KINDS)}, note.')
        a = Annotation(
            id=f"a{len(self.annotations) + 1}",
            label=label,
            kind=kind,
            refs=list(refs),
            claim=float(claim) if claim is not None else None,
            tolerance=tolerance if tolerance is not None else (_claim_tolerance(claim) if claim is not None else None),
            axis=axis,
            note=note,
            on_model=on_model,
        )
        try:
            m = self._measure(a)
            a.kernel = None if m is None else float(m)
        except Exception as e:  # noqa: BLE001 — the message goes to the agent
            a.error = str(e)
        a.anchor = self._anchor(a)
        self.annotations.append(a)
        return a

    def _measure(self, a: Annotation) -> float | None:
        if a.kind == "note":
            return None
        if a.kind in ("diameter", "radius"):
            if len(a.refs) != 1:
                raise ValueError(f"{a.kind} needs exactly one face.")
            feat = kernel.face_feature(self._face(a.refs[0]))
            if feat.get("radius") is None:
                raise ValueError(f"{a.refs[0]} is not a cylinder, sphere or torus.")
            r = float(feat["radius"])
            return 2 * r if a.kind == "diameter" else r
        if a.kind in ("distance", "angle"):
            if len(a.refs) != 2:
                raise ValueError(f"{a.kind} needs two faces.")
            f1, f2 = (kernel.face_feature(self._face(r)) for r in a.refs)
            return kernel.feature_distance(f1, f2) if a.kind == "distance" else kernel.feature_angle(f1, f2)
        parts = self._parts_of(a.refs)
        if a.kind == "length":
            if a.axis not in ("x", "y", "z"):
                raise ValueError("length needs axis x, y or z.")
            k = "xyz".index(a.axis)
            boxes = [self.kinds.box(p.shape) for p in parts]
            return max(hi[k] for _, hi in boxes) - min(lo[k] for lo, _ in boxes)
        if a.kind == "volume":
            return sum(self.kinds.of(p.shape)[0].volume for p in parts)
        if a.kind == "mass":
            masses = [self.kinds.of(p.shape)[0].volume / 1000 * p.density_g_cm3 for p in parts]
            if not all(masses):
                raise ValueError("A part has no material with a density.")
            return float(sum(masses))
        if a.kind == "count":
            return float(sum(len(p.shape.solids()) for p in parts))
        raise ValueError(a.kind)

    def _anchor(self, a: Annotation) -> dict:
        try:
            if a.refs and "#" in a.refs[0]:
                part = a.refs[0].split("#")[0]
                p, n = kernel.face_anchor(self._face(a.refs[0]))
                return {"part": part, "point": p, "normal": n}
            parts = self._parts_of(a.refs)
            lo, hi = self.kinds.box(parts[0].shape)
            c = (lo + hi) / 2
            return {"part": parts[0].id, "point": _r([c[0], c[1], hi[2]]), "normal": [0.0, 0.0, 1.0]}
        except Exception:  # noqa: BLE001
            first = next(iter(self.parts.values()), None)
            return {"part": first.id if first else "", "point": [0.0, 0.0, 0.0], "normal": [0.0, 0.0, 1.0]}

    # ── helpers ──────────────────────────────────────────────────────────────

    def _part(self, id: str) -> Part:
        if id not in self.parts:
            raise ValueError(f'No part "{id}". Parts: {", ".join(self.parts) or "none yet"}.')
        return self.parts[id]

    def _face(self, ref: str):
        if "#" not in ref:
            raise ValueError(f'"{ref}" is not a face; write part#index (see bench.faces).')
        pid, idx = ref.split("#", 1)
        faces = self._part(pid).shape.faces()
        i = int(idx)
        if not 0 <= i < len(faces):
            raise ValueError(f'"{pid}" has faces 0..{len(faces) - 1}.')
        return faces[i]

    def _parts_of(self, refs: list[str]) -> list[Part]:
        out: list[Part] = []
        for r in refs:
            if r.startswith("@"):
                g = [p for p in self.parts.values() if p.group == r[1:]]
                if not g:
                    raise ValueError(f'No parts in group "{r[1:]}".')
                out.extend(g)
            else:
                out.append(self._part(r.split("#")[0]))
        if not out:
            raise ValueError("Name the parts (or @group) to measure.")
        return out

    def summary(self) -> dict:
        return {
            "title": self.title,
            "parts": [
                {"id": p.id, "group": p.group, "material": p.material, "volume_mm3": round(self.kinds.of(p.shape)[0].volume, 3)}
                for p in self.parts.values()
            ],
            "annotations": [
                {"id": a.id, "label": a.label, "kind": a.kind, "kernel": a.kernel, "claim": a.claim, "error": a.error}
                for a in self.annotations
            ],
        }

    def save(self, out_dir: str) -> dict:
        """Write the scene bundle and run the independent check on it. Returns scene.json."""
        from .export import write_bundle

        return write_bundle(self, out_dir)


def _g(x: float) -> str:
    return f"{x:.6g}"


def _r(v) -> list[float]:
    return [round(float(x), 4) for x in v]
