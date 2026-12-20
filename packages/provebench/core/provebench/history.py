"""
How a part is made, step by step, the way a CAD program keeps it: a sketch is extruded or
revolved into a first solid, then later steps add material, cut it away or keep only a region.

    from provebench.history import History
    h = History()
    h.extrude(Plane.XY * Rectangle(80, 40), 6, label="Base plate")
    h.extrude(Plane.XY.offset(6) * Circle(4), -6, cut=True, label="Bore")
    bench.add("plate", h, name="Plate", material="aluminium")

The part on the bench is the last step's solid. The build plan draws a sheet of these steps for
each part that has them: the solid after every step, the material the step adds drawn thick, the
material it cuts away dashed, and the sketch the step starts from in its own plane.

What is checked: each step changes the solid the way it says (an extrusion or added solid makes
it larger, a cut makes it smaller, a keep never larger), and the last step is the part.
"""

from __future__ import annotations

from dataclasses import dataclass

from . import kernel

OPS = ("add", "cut", "keep")


@dataclass
class Step:
    n: int
    op: str  # add, cut or keep
    label: str
    tool: object  # the solid the step adds, cuts away or keeps
    shape: object  # the part after the step
    sketch: object | None = None  # the 2D face the step starts from, if any
    what: str = ""  # "Extrude 30 mm", "Revolve 360°", ...
    volume: float = 0.0  # of the part after the step, mm³
    change: float = 0.0  # mm³ this step added (+) or took away (−)


class History:
    def __init__(self, name: str = "", material: str | None = None):
        self.name = name  # what the part is called (standard parts carry their designation)
        self.material = material
        self.steps: list[Step] = []

    @property
    def shape(self):
        if not self.steps:
            raise ValueError("The history has no steps yet.")
        return self.steps[-1].shape

    # ── steps with a sketch ──────────────────────────────────────────────────

    def extrude(self, sketch, amount: float, *, label: str = "", cut: bool = False, both: bool = False,
                keep: bool = False):
        """Extrude a sketch (a located build123d face or sketch) by `amount` mm along its normal."""
        from build123d import extrude

        tool = extrude(sketch, amount, both=both)
        verb = "Cut" if cut else "Keep" if keep else "Extrude"
        what = f"{verb} {kernel_fmt(abs(amount) * (2 if both else 1))} mm" + (" (both ways)" if both else "")
        return self._step("cut" if cut else "keep" if keep else "add", label or what, tool, sketch, what)

    def revolve(self, sketch, axis=None, angle: float = 360.0, *, label: str = "", cut: bool = False):
        """Revolve a sketch about an axis (default Z) by `angle` degrees."""
        from build123d import Axis, revolve

        tool = revolve(sketch, axis or Axis.Z, angle)
        what = f"{'Cut, revolved' if cut else 'Revolve'} {kernel_fmt(angle)}°"
        return self._step("cut" if cut else "add", label or what, tool, sketch, what)

    # ── steps with a solid ───────────────────────────────────────────────────

    def add(self, solid, *, label: str = "", sketch=None):
        """Join a solid to the part (the first step starts the part)."""
        return self._step("add", label or "Add", solid, sketch, "Add" if self.steps else "Start")

    def cut(self, solid, *, label: str = "", sketch=None):
        """Cut a solid away from the part."""
        return self._step("cut", label or "Cut", solid, sketch, "Cut")

    def keep(self, solid, *, label: str = "", sketch=None):
        """Keep only the part of the part inside a solid (split it, keep one side)."""
        return self._step("keep", label or "Keep", solid, sketch, "Keep")

    def moved(self, location) -> "History":
        """The same history, every solid and sketch moved by a build123d Location."""
        h = History(self.name, self.material)
        for s in self.steps:
            h.steps.append(Step(s.n, s.op, s.label, s.tool.moved(location), s.shape.moved(location),
                                s.sketch.moved(location) if s.sketch is not None else None, s.what, s.volume, s.change))
        return h

    # ── checks ───────────────────────────────────────────────────────────────

    def problems(self, part_shape=None) -> list[str]:
        """What is wrong with the history: a step that does not do what it says, or a last step that is not the part."""
        out = []
        for s in self.steps:
            if s.op == "add" and s.change <= 1e-6 * max(1.0, s.volume):
                out.append(f"step {s.n} ({s.label}) adds nothing")
            if s.op == "cut" and s.change >= -1e-6 * max(1.0, s.volume):
                out.append(f"step {s.n} ({s.label}) cuts nothing away")
            if s.op == "keep" and s.change > 1e-6 * max(1.0, s.volume):
                out.append(f"step {s.n} ({s.label}) makes the part larger")
            if s.volume <= 0:
                out.append(f"step {s.n} ({s.label}) leaves no solid")
        if part_shape is not None and self.steps:
            v_part, v_last = kernel.volume(part_shape), self.steps[-1].volume
            if abs(v_part - v_last) > 1e-6 * max(1.0, v_part):
                out.append(f"the last step ({kernel_fmt(v_last)} mm³) is not the part ({kernel_fmt(v_part)} mm³)")
        return out

    def _step(self, op: str, label: str, tool, sketch, what: str):
        if op not in OPS:
            raise ValueError(op)
        if not hasattr(tool, "wrapped"):
            raise ValueError(f'Step "{label}": the tool is not a solid.')
        before = self.steps[-1].shape if self.steps else None
        if before is None:
            if op != "add":
                raise ValueError(f'Step "{label}": the first step must make material (extrude, revolve or add).')
            shape = tool
        else:
            shape = before + tool if op == "add" else before - tool if op == "cut" else before & tool
        shape = _one(shape)
        v = kernel.volume(shape) if shape is not None else 0.0
        v0 = self.steps[-1].volume if self.steps else 0.0
        self.steps.append(Step(len(self.steps) + 1, op, label, tool, shape, sketch, what, v, v - v0))
        return self


def _one(shape):
    """A boolean result as one solid where it is one; a compound of several stays as it is."""
    try:
        solids = shape.solids()
        if len(solids) == 1:
            return solids[0]
    except Exception:  # noqa: BLE001
        pass
    return shape


def kernel_fmt(v: float) -> str:
    return f"{v:.6g}"
