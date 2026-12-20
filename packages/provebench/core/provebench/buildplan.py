"""
A build plan: everything a workshop needs to make an assembly, from the model on the bench.

    from provebench.buildplan import BuildPlan
    plan = BuildPlan(bench, title="Two-stage rocket", number="RK-100")
    plan.build()

One PDF, sheet by sheet:

  cover              the assembled model, what it is, its mass, the contents of the set
  parts list         one row per kind of part with its item number, quantity, material, mass and drawing
  assembly steps     the parts of each step pulled out along their arrows, with item balloons,
                     onto what is already assembled (drawn thin)
  part drawings      a production drawing for every row of the parts list: views, overall
                     sizes and mass, each measured on the model twice like every number here

The order of the steps comes from the exploded view (bench.explode): what moves out last goes
on first. A part without an explode direction goes on with the first step of its group.

What is checked: every part is on exactly one row of the parts list and in exactly one step;
every row has its drawing; and the parts list adds up (see Assembly).
"""

from __future__ import annotations

import datetime as _dt

import numpy as np

from .assembly import Assembly
from .drawing import SCALES, SHEETS, Drawing, Group, View, VIEWS, _bounds, _project_shape, _short, _svg_item, fmt
from .drawing import _esc, text_width, write_pdf_pages

ROWS_PER_SHEET = 26
STEPS_PER_SHEET = 6  # making steps of a part per sheet, in a 3 × 2 grid
ISO = (1.0, -1.0, 0.8)
FIT_SCALES = sorted(set(SCALES + [0.125, 0.0667, 0.05, 0.04, 0.025, 0.02, 0.0125, 0.01]), reverse=True)


class Sheet:
    """A sheet of the set drawn here (not a part drawing): its groups, like a Drawing's."""

    def __init__(self, kind: str, title: str, size):
        self.kind, self.title, self.size = kind, title, size
        self.groups: list[Group] = []
        self.sheet_text = "1 / 1"

    def group(self, role: str = "") -> Group:
        g = Group(1, role=role)
        self.groups.append(g)
        return g


class BuildPlan:
    def __init__(self, bench, id: str = "buildplan", *, title: str, number: str = "", assembly: dict | None = None,
                 description: str = "", drawn_by: str = "provebench", sheet: str = "A3", drawings: bool = True,
                 filename: str = "buildplan"):
        if not bench.parts:
            raise ValueError("The build plan needs parts on the bench.")
        self.bench, self.id, self.title = bench, id, title
        self.number = number or "BP"
        self.assembly = assembly
        self.description = description or bench.description
        self.drawn_by = drawn_by
        self.size = SHEETS[sheet]
        self.sheet_name = sheet
        self.with_drawings = drawings
        self.filename = filename
        bb = _bbox_all([p.shape for p in bench.parts.values()])
        self.center = (bb[0] + bb[1]) / 2

    # ── the order of assembly ────────────────────────────────────────────────

    def steps(self) -> list[dict]:
        """The assembly steps in order: what moves out last in the exploded view goes on first."""
        parts = list(self.bench.parts.values())
        order: dict[str, float] = {}
        for p in parts:
            if p.explode:
                order[p.id] = p.explode["order"]
        for p in parts:
            if p.id in order:
                continue
            mates = [order[q.id] for q in parts if q.group == p.group and q.id in order]
            order[p.id] = max(mates) if mates else float("inf")
        out = []
        for o in sorted(set(order.values()), reverse=True):
            ids = [p.id for p in parts if order[p.id] == o]
            groups = []
            for i in ids:
                g = self.bench.groups[self.bench.parts[i].group]["name"]
                if g not in groups:
                    groups.append(g)
            out.append({"n": len(out) + 1, "title": ", ".join(groups), "parts": ids})
        return out

    # ── building ─────────────────────────────────────────────────────────────

    def build(self) -> dict:
        b = self.bench
        data = self.assembly or Assembly(b, f"{self.id}_assembly", self.title, self.description).build()
        rows = data["rows"]
        item: dict[str, int] = {}
        for n, r in enumerate(rows, 1):
            r["item"] = n
            r["drawing"] = f"{self.number}-{n:02d}"
            for pid in r["parts"]:
                item.setdefault(pid, 0)
                item[pid] = n if item[pid] == 0 else -1  # on two rows: wrong
        steps = self.steps()

        # What a set of drawings must be: every part on one row, in one step.
        twice = [pid for pid, n in item.items() if n == -1]
        missing = [pid for pid in b.parts if pid not in item]
        b.note_check(f"{self.id}_rows", f"{self.title}: every part on exactly one row of the parts list",
                     not twice and not missing, "the parts list rows against the parts on the bench",
                     f"{len(b.parts)} parts on {len(rows)} rows"
                     + (f"; on two rows: {', '.join(twice)}" if twice else "")
                     + (f"; on none: {', '.join(missing)}" if missing else ""), refs=twice + missing)
        seen: dict[str, int] = {}
        for s in steps:
            for pid in s["parts"]:
                seen[pid] = seen.get(pid, 0) + 1
        bad = [pid for pid in b.parts if seen.get(pid, 0) != 1]
        b.note_check(f"{self.id}_steps", f"{self.title}: every part goes on in exactly one assembly step", not bad,
                     "the assembly steps against the parts on the bench",
                     f"{len(b.parts)} parts in {len(steps)} steps" + (f"; wrong: {', '.join(bad)}" if bad else ""),
                     refs=bad)

        bom_sheets = max(1, -(-len(rows) // ROWS_PER_SHEET))
        n_draw = len(rows) if self.with_drawings else 0
        made = {r["item"]: self.bench.parts[r["parts"][0]].history for r in rows} if self.with_drawings else {}
        made = {n: h for n, h in made.items() if h is not None and h.steps}
        n_make = sum(-(-len(h.steps) // STEPS_PER_SHEET) for h in made.values())
        total = 1 + bom_sheets + len(steps) + n_draw + n_make
        pages: list = []

        cover = self._cover(data, steps, bom_sheets, n_draw, n_make)
        pages.append(cover)
        for k in range(bom_sheets):
            pages.append(self._bom(data, rows[k * ROWS_PER_SHEET:(k + 1) * ROWS_PER_SHEET], k, bom_sheets))
        for s in steps:
            pages.append(self._step(s, steps, item, rows))
            b.step(f"Build plan: step {s['n']} of {len(steps)}")

        drawn, failed = [], []
        if self.with_drawings:
            for r in rows:
                d, why = self._drawing(r, f"{len(pages) + 1} / {total}")
                if d is None:
                    failed.append(f"{r['name']} ({why})")
                    pages.append(self._missing_drawing(r, why))
                else:
                    drawn.append(r["drawing"])
                    pages.append(d)
                h = made.get(r["item"])
                if h is not None:
                    of = -(-len(h.steps) // STEPS_PER_SHEET)
                    for k in range(of):
                        pages.append(self._making(r, h, k, of))
            b.note_check(f"{self.id}_drawings", f"{self.title}: every row of the parts list has its drawing",
                         not failed, "a production drawing built for each row",
                         f"{len(drawn)} of {len(rows)} drawn" + (f"; not drawn: {'; '.join(failed)}" if failed else ""))
        if made:
            by_item = {r["item"]: r for r in rows}
            wrong = []
            for n, h in made.items():
                r = by_item[n]
                wrong += [f"{r['name']}: {p}" for p in h.problems(self.bench.parts[r["parts"][0]].shape)]
            b.note_check(f"{self.id}_making", f"{self.title}: every making step does what it says, and the last is the part",
                         not wrong, "the volume after each step, measured on the B-rep, against the step's kind",
                         f"{len(made)} parts made in {sum(len(h.steps) for h in made.values())} steps"
                         + (f"; wrong: {'; '.join(wrong)}" if wrong else ""))
        for i, p in enumerate(pages, 1):
            p.sheet_text = f"{i} / {total}"
            if isinstance(p, Sheet):
                self._title_block(p)

        info = {
            "id": self.id, "title": self.title, "number": self.number, "file": f"{self.filename}.pdf",
            "sheets": [{"n": i, "kind": p.kind if isinstance(p, Sheet) else "drawing",
                        "title": p.title, "file": f"{self.filename}_{i:02d}.svg"} for i, p in enumerate(pages, 1)],
            "steps": [{"n": s["n"], "title": s["title"], "parts": s["parts"]} for s in steps],
            "rows": [{"item": r["item"], "name": r["name"], "qty": r["qty"], "material": r["material"],
                      "drawing": r["drawing"], "parts": r["parts"]} for r in rows],
            "making": [{"item": n, "steps": [{"n": s.n, "op": s.op, "label": s.label, "what": s.what,
                                               "volume_mm3": round(s.volume, 3)} for s in h.steps]}
                       for n, h in made.items()],
            "checks": [f"{self.id}_rows", f"{self.id}_steps"] + ([f"{self.id}_drawings"] if self.with_drawings else [])
            + ([f"{self.id}_making"] if made else []),
        }
        b.extras["buildplan"] = info
        b.write_file("Build plan (PDF)", f"{self.filename}.pdf",
                     lambda path: write_pdf_pages(path, [(p.groups, p.size) for p in pages], self.title))
        for i, p in enumerate(pages, 1):
            b.write_file(f"Build plan sheet {i} (SVG)", f"{self.filename}_{i:02d}.svg",
                         lambda path, p=p: _write_svg(path, p.groups, p.size))
        b.step(f"Ready: build plan, {total} sheets", force=True)
        return info

    # ── sheets ───────────────────────────────────────────────────────────────

    def _frame(self, sheet: Sheet) -> tuple[float, float, float, float]:
        """Border and frame; returns the drawing area (x0, y0, x1, y1) above the title block."""
        W, H = sheet.size
        g = sheet.group("sheet")
        g.path([(10, 10), (W - 10, 10), (W - 10, H - 10), (10, H - 10)], "frame", closed=True)
        g.path([(5, 5), (W - 5, 5), (W - 5, H - 5), (5, H - 5)], "border", closed=True)
        return 16.0, 16.0, W - 16.0, H - 34.0

    def _title_block(self, sheet: Sheet) -> None:
        W, H = sheet.size
        g = sheet.group("title-block")
        y0, y1 = H - 28.0, H - 10.0
        x0 = W - 230.0
        g.path([(10, y0), (W - 10, y0)], "frame")
        g.line((x0, y0), (x0, y1), "frame")
        g.text(14, y0 + 6.5, sheet.title.upper(), 4.2, bold=True)
        g.text(14, y0 + 13.5, f"{self.title}: build plan", 2.8, color="#333")
        cells = [
            (x0, 110, "TITLE", _short(self.title.upper(), 30), 3.4, True),
            (x0 + 110, 50, "DRAWING NO.", self.number, 3.0, True),
            (x0 + 160, 35, "DATE", _dt.date.today().isoformat(), 2.5, False),
            (x0 + 195, 25, "SHEET", sheet.sheet_text, 2.8, False),
        ]
        for x, w, label, value, size, bold in cells:
            g.path([(x, y0), (x + w, y0), (x + w, y1), (x, y1)], "border", closed=True)
            g.text(x + 1.6, y0 + 3.2, label, 1.9, color="#444")
            g.text(x + 1.6, y1 - 4.0, value, size, bold=bold)

    def _fit(self, polys: list, area) -> tuple[float, callable]:
        """A scale and a map from view mm to sheet mm that put the polylines in the middle of the area."""
        (u0, v0), (u1, v1) = _bounds(polys)
        x0, y0, x1, y1 = area
        s_max = min((x1 - x0) / max(u1 - u0, 1e-6), (y1 - y0) / max(v1 - v0, 1e-6)) * 0.94
        s = next((c for c in FIT_SCALES if c <= s_max), s_max)
        uc, vc, cx, cy = (u0 + u1) / 2, (v0 + v1) / 2, (x0 + x1) / 2, (y0 + y1) / 2
        return s, lambda u, v: (cx + (u - uc) * s, cy - (v - vc) * s)

    def _view(self) -> View:
        n, up = np.array(ISO), np.array(VIEWS["iso"][1], float)
        return View("iso", "Isometric", n / np.linalg.norm(n), up, kind="iso", hidden=False)

    def _project(self, shapes_offsets: list, view: View) -> list:
        from build123d import Compound, Location

        if not shapes_offsets:
            return []
        moved = [s.moved(Location(tuple(float(x) for x in off))) if np.any(off) else s for s, off in shapes_offsets]
        vis, _ = _project_shape(Compound(children=moved), view, self.center)
        return vis

    def _cover(self, data, steps, bom_sheets, n_draw, n_make=0) -> Sheet:
        sh = Sheet("cover", "Cover", self.size)
        x0, y0, x1, y1 = self._frame(sh)
        split = x0 + (x1 - x0) * 0.58
        view = self._view()
        polys = self._project([(p.shape, np.zeros(3)) for p in self.bench.parts.values()], view)
        s, to = self._fit(polys, (x0, y0 + 6, split, y1))
        g = sh.group("view:assembly")
        for poly in polys:
            g.path([to(*p) for p in poly], "thin")
        g.text((x0 + split) / 2, y1 - 2, f"Assembled (isometric, scale {_scale_text(s)})", 2.8, "middle", color="#333")
        t = sh.group("cover-text")
        x = split + 10
        t.text(x, y0 + 16, _short(self.title.upper(), 34), 8.0, bold=True)
        y = y0 + 26
        for line in _wrap(self.description, x1 - x - 4, 3.2, 6):
            t.text(x, y, line, 3.2, color="#222")
            y += 5
        y += 6
        facts = [
            ("Drawing set", self.number),
            ("Parts", f"{data['parts']} parts, {len(data['rows'])} kinds"),
            ("Mass", f"{fmt(data['mass'], 3)} {data['unit']}" if data.get("mass") is not None else "—"),
            ("Assembly steps", str(len(steps))),
        ]
        for k, v in facts:
            t.text(x, y, k, 3.0, color="#444")
            t.text(x + 42, y, v, 3.4, bold=True)
            y += 6.5
        y += 6
        t.text(x, y, "CONTENTS", 3.2, bold=True)
        y += 6.5
        first_step = 2 + bom_sheets
        contents = [("1", "Cover"), (f"2–{1 + bom_sheets}" if bom_sheets > 1 else "2", "Parts list"),
                    (f"{first_step}–{first_step + len(steps) - 1}" if len(steps) > 1 else str(first_step),
                     "Assembly steps")]
        if n_draw:
            a = first_step + len(steps)
            n = n_draw + n_make
            contents.append((f"{a}–{a + n - 1}" if n > 1 else str(a),
                             f"Part drawings ({n_draw})" + (f" and how they are made ({n_make})" if n_make else "")))
        for k, v in contents:
            t.text(x, y, f"Sheet {k}", 3.0, color="#444")
            t.text(x + 42, y, v, 3.2)
            y += 5.5
        y += 6
        for line in _wrap("Every dimension and mass in this set is measured on the 3D model twice, on the B-rep "
                          "and independently on the mesh.", x1 - x - 4, 2.6, 3):
            t.text(x, y, line, 2.6, color="#444")
            y += 4
        return sh

    def _bom(self, data, rows, k, of) -> Sheet:
        sh = Sheet("parts-list", "Parts list" + (f" ({k + 1} of {of})" if of > 1 else ""), self.size)
        x0, y0, x1, _ = self._frame(sh)
        g = sh.group("parts-list")
        unit = data["unit"]
        cols = [("ITEM", 14, "middle"), ("NAME", 92, "start"), ("QTY", 14, "middle"), ("MATERIAL", 70, "start"),
                (f"UNIT MASS ({unit})", 34, "end"), (f"MASS ({unit})", 30, "end"), ("GROUP", 70, "start"),
                ("DRAWING", 0, "start")]
        widths = [c[1] for c in cols]
        widths[-1] = (x1 - x0) - sum(widths[:-1])
        xs = [x0 + sum(widths[:i]) for i in range(len(cols) + 1)]
        rh = 7.6
        y = y0 + 4

        def row(values, bold=False, head=False):
            nonlocal y
            g.path([(x0, y), (x1, y), (x1, y + rh), (x0, y + rh)], "border", closed=True)
            for i, (v, (_, _, anchor)) in enumerate(zip(values, cols)):
                if i:
                    g.line((xs[i], y), (xs[i], y + rh), "thin")
                tx = {"start": xs[i] + 2, "middle": (xs[i] + xs[i + 1]) / 2, "end": xs[i + 1] - 2}[anchor]
                g.text(tx, y + rh - 2.4, v, 2.4 if head else 2.9, anchor, bold=bold or head,
                       color="#444" if head else "#000")
            y += rh

        row([c[0] for c in cols], head=True)
        groups = self.bench.groups
        for r in rows:
            row([str(r["item"]), _short(r["name"], 36), str(r["qty"]), _short(r["material"], 26),
                 fmt(r["unit_mass"], 4), fmt(r["mass"], 4), _short(groups.get(r["group"], {}).get("name", r["group"]), 26),
                 r["drawing"]])
        if k == of - 1:
            qty = sum(r["qty"] for r in data["rows"])
            row(["", "Total", str(qty), "", "", fmt(data["mass"], 4), "", ""], bold=True)
        return sh

    def _step(self, step, steps, item, rows) -> Sheet:
        sh = Sheet("assembly-step", f"Assembly step {step['n']} of {len(steps)}: {step['title']}", self.size)
        x0, y0, x1, y1 = self._frame(sh)
        split = x1 - 108
        view = self._view()
        before = [pid for s in steps if s["n"] < step["n"] for pid in s["parts"]]
        parts = self.bench.parts
        off = {pid: (np.array(parts[pid].explode["dir"]) * parts[pid].explode["distance"]
                     if parts[pid].explode else np.zeros(3)) for pid in step["parts"]}
        old = self._project([(parts[p].shape, np.zeros(3)) for p in before], view)
        new = self._project([(parts[p].shape, off[p]) for p in step["parts"]], view)
        s, to = self._fit(old + new, (x0 + 4, y0 + 8, split - 8, y1 - 8))
        g = sh.group("view:before")
        for poly in old:
            g.path([to(*p) for p in poly], "thin")
        g = sh.group("view:step")
        for poly in new:
            g.path([to(*p) for p in poly], "visible")
        # Arrows: from where each part is shown to where it goes; balloons: one per kind of part.
        mid = np.array(to(*view.local(self.center, self.center)))
        a = sh.group("arrows")
        done = set()
        for pid in step["parts"]:
            lo, hi = _bbox_all([parts[pid].shape])
            c = (lo + hi) / 2
            here = np.array(to(*view.local(c + off[pid], self.center)))
            there = np.array(to(*view.local(c, self.center)))
            if np.linalg.norm(here - there) > 3:
                a.line(tuple(here), tuple(there), "center")
                a.arrow(tuple(there), there - here, 2.6, 1.0)
            n = item.get(pid, 0)
            if n in done or n <= 0:
                continue
            done.add(n)
            d = here - mid
            d = d / (np.linalg.norm(d) or 1.0)
            if not np.any(d):
                d = np.array([1.0, 0.0])
            ball = here + d * 14
            a.line(tuple(here), tuple(ball - d * 4.2), "thin")
            a.circle(tuple(here), 0.6, "thin", fill="#000")
            a.circle(tuple(ball), 4.2, "thin", fill="#fff")
            a.text(ball[0], ball[1] + 1.2, str(n), 3.2, "middle", bold=True)
        # The parts of this step.
        t = sh.group("step-list")
        x = split
        t.line((x - 4, y0), (x - 4, y1), "border")
        t.text(x, y0 + 8, f"STEP {step['n']}", 6.0, bold=True)
        yy = y0 + 15
        for line in _wrap(step["title"], x1 - x - 2, 3.2, 2):
            t.text(x, yy, line, 3.2)
            yy += 5
        yy += 4
        t.text(x, yy, "ITEM", 2.2, color="#444")
        t.text(x + 14, yy, "QTY", 2.2, color="#444")
        t.text(x + 26, yy, "PART", 2.2, color="#444")
        yy += 5
        counts: dict[int, int] = {}
        for pid in step["parts"]:
            counts[item.get(pid, 0)] = counts.get(item.get(pid, 0), 0) + 1
        by_item = {r["item"]: r for r in rows}
        for n, q in counts.items():
            r = by_item.get(n)
            t.circle((x + 3, yy - 1.0), 2.6, "thin")
            t.text(x + 3, yy, str(n), 2.4, "middle", bold=True)
            t.text(x + 17, yy, f"{q}×", 2.8, "middle")
            t.text(x + 26, yy, _short(r["name"] if r else "?", 26), 2.8)
            yy += 6.5
        yy += 4
        notes = ["Fit each part along its arrow into place.",
                 "Thin lines: assembled in earlier steps." if before else "This is the first step.",
                 f"Drawing of each part: {self.number}-<item>."]
        for note in notes:
            for line in _wrap(note, x1 - x - 2, 2.6, 2):
                t.text(x, yy, line, 2.6, color="#333")
                yy += 4.2
        t.text((x0 + split) / 2, y1 - 2, f"Isometric, scale {_scale_text(s)}", 2.6, "middle", color="#333")
        return sh

    def _drawing(self, r, sheet_text: str) -> tuple[Drawing | None, str]:
        pid = r["parts"][0]
        lo, hi = _bbox_all([self.bench.parts[pid].shape])
        size = hi - lo
        try:
            d = Drawing(self.bench, pid, title=r["name"], number=r["drawing"], material=r["material"],
                        drawn_by=self.drawn_by, sheet=self.sheet_name,
                        notes=[f"Item {r['item']} of {self.title}: {r['qty']} per assembly.",
                               "Every dimension is checked on the 3D model twice."])
            d.sheet_text = sheet_text
            front, top = d.view("front"), d.view("top")
            d.view("right")
            d.iso("iso", "Isometric")
            d.step("Overall size")
            d.length(front, f"{r['name']}: overall x", axis="x", claim=round(float(size[0]), 2), side="bottom")
            d.length(front, f"{r['name']}: overall z", axis="z", claim=round(float(size[2]), 2), side="left")
            d.length(top, f"{r['name']}: overall y", axis="y", claim=round(float(size[1]), 2), side="right")
            d.mass()
            d.build(files=False)
            return d, ""
        except Exception as e:  # noqa: BLE001 — told to whoever reads the set, on its sheet
            return None, str(e)[:160] or type(e).__name__

    def _making(self, r, h, k, of) -> Sheet:
        """How a part is made: its steps in a grid, the solid after each, what the step adds or cuts, its sketch."""
        title = f"{r['drawing']} {r['name']}: how it is made" + (f" ({k + 1} of {of})" if of > 1 else "")
        sh = Sheet("making", title, self.size)
        x0, y0, x1, y1 = self._frame(sh)
        steps = h.steps[k * STEPS_PER_SHEET:(k + 1) * STEPS_PER_SHEET]
        view = self._view()
        lo, hi = _bbox_all([s.shape for s in h.steps])
        center = (lo + hi) / 2
        after = [_project(s.shape, view, center) for s in h.steps]
        every = [poly for polys in after for poly in polys]
        count = min(len(h.steps), STEPS_PER_SHEET)
        cols = 2 if count == 4 else min(3, count)
        rws = -(-count // cols)
        pw, ph = (x1 - x0) / cols, (y1 - y0) / rws
        sketches = any(s.sketch is not None for s in h.steps)
        for i, s in enumerate(steps):
            px, py = x0 + (i % cols) * pw, y0 + (i // cols) * ph
            g = sh.group(f"making-step:{s.n}")
            g.path([(px, py), (px + pw, py), (px + pw, py + ph), (px, py + ph)], "border", closed=True)
            g.circle((px + 7, py + 7), 4.0, "thin")
            g.text(px + 7, py + 8.2, str(s.n), 3.4, "middle", bold=True)
            g.text(px + 14, py + 6.2, _short(s.label, 44), 3.2, bold=True)
            g.text(px + 14, py + 10.8, _short(s.what, 50), 2.6, color="#333")
            sign = "+" if s.change >= 0 else "–"
            g.text(px + 4, py + ph - 4, f"{sign}{fmt(abs(s.change) / 1000)} cm³ · now {fmt(s.volume / 1000)} cm³", 2.6,
                   color="#333")
            area = (px + 4, py + 15, px + pw - (50 if sketches else 4), py + ph - 9)
            inset = None
            if s.sketch is not None:
                inset = (px + pw - 46, py + ph - 42, px + pw - 3, py + ph - 3)
            _, to = self._fit(every, area)
            clip = (area[0] - 2, area[1] - 2, area[2] + 2, area[3] + 2)
            first = s.n == 1
            for poly in after[s.n - 1]:
                g.path([to(*p) for p in poly], "visible" if first else "thin")
            if not first and s.op in ("add", "cut"):
                style = "visible" if s.op == "add" else "hidden"
                for poly in _project(s.tool, view, center):
                    for seg in _clip([to(*p) for p in poly], clip):
                        g.path(seg, style)
            if s.sketch is not None:
                for poly in _sketch_polys(s.sketch, view, center):
                    for seg in _clip([to(*p) for p in poly], clip):
                        g.path(seg, "center")
            if inset is not None:
                self._sketch_inset(g, s.sketch, inset)
        t = sh.group("making-key")
        t.text(x0 + 2, y1 + 4.5, "Each step: the part after it (isometric). Thick: material the step adds. Dashed: material "
               "it cuts away. Dash-dot: the sketch it starts from, shown true size in the box. Volumes measured on the model.",
               2.4, color="#333")
        return sh

    def _sketch_inset(self, g, sketch, box) -> None:
        """The sketch in true shape, looking straight at its plane, with its overall size."""
        bx0, by0, bx1, by1 = box
        g.path([(bx0, by0), (bx1, by0), (bx1, by1), (bx0, by1)], "thin", closed=True, fill="#fff")
        g.text(bx0 + 1.5, by0 + 3.2, "SKETCH", 2.0, color="#444")
        try:
            face = sketch.faces()[0]
            nrm = _xyz(face.normal_at())
        except Exception:  # noqa: BLE001
            return
        up = np.array([0.0, 0.0, 1.0]) if abs(nrm[2]) < 0.9 else np.array([0.0, 1.0, 0.0])
        up = up - nrm * (up @ nrm)
        v = View("sketch", "Sketch", nrm, up / np.linalg.norm(up), kind="ortho", hidden=False)
        c = _xyz(face.center())
        polys = _sketch_polys(sketch, v, c)
        if not polys:
            return
        (u0, w0), (u1, w1) = _bounds(_sketch_polys(sketch, v, c, fine=True))
        s, to = self._fit(polys, (bx0 + 3, by0 + 5, bx1 - 3, by1 - 6))
        for poly in polys:
            g.path([to(*p) for p in poly], "visible")
        g.text((bx0 + bx1) / 2, by1 - 1.6, f"{fmt(u1 - u0)} × {fmt(w1 - w0)}", 2.2, "middle", color="#333")

    def _missing_drawing(self, r, why) -> Sheet:
        sh = Sheet("drawing", f"{r['drawing']} {r['name']}: not drawn", self.size)
        x0, y0, x1, y1 = self._frame(sh)
        g = sh.group("missing")
        g.text((x0 + x1) / 2, (y0 + y1) / 2, f"The drawing of {r['name']} could not be made:", 5, "middle", bold=True)
        g.text((x0 + x1) / 2, (y0 + y1) / 2 + 9, _short(why, 90), 3.2, "middle")
        return sh


# ── helpers ──────────────────────────────────────────────────────────────────


def _bbox_all(shapes) -> tuple[np.ndarray, np.ndarray]:
    lo = np.full(3, np.inf)
    hi = np.full(3, -np.inf)
    for s in shapes:
        bb = s.bounding_box()
        lo = np.minimum(lo, [bb.min.X, bb.min.Y, bb.min.Z])
        hi = np.maximum(hi, [bb.max.X, bb.max.Y, bb.max.Z])
    return lo, hi


def _project(shape, view: View, center) -> list:
    vis, _ = _project_shape(shape, view, center)
    return vis


def _sketch_polys(sketch, view: View, center, fine: bool = False) -> list:
    """The edges of a sketch as polylines in view mm (fine: dense enough to measure its size on)."""
    out = []
    for e in sketch.edges():
        n = 2 if e.geom_type.name == "LINE" else 1441 if fine else max(8, min(96, int(e.length / 0.6) + 2))
        out.append([view.local(_xyz(e.position_at(float(t))), center) for t in np.linspace(0, 1, n)])
    return out


def _clip(pts, box) -> list:
    """A polyline cut to a rectangle (x0, y0, x1, y1): the pieces inside."""
    x0, y0, x1, y1 = box
    out, cur = [], []
    for a, b in zip(pts, pts[1:]):
        (ax, ay), (bx, by) = a, b
        dx, dy = bx - ax, by - ay
        t0, t1 = 0.0, 1.0
        ok = True
        for p, q in ((-dx, ax - x0), (dx, x1 - ax), (-dy, ay - y0), (dy, y1 - ay)):
            if p == 0:
                if q < 0:
                    ok = False
                    break
            else:
                r = q / p
                if p < 0:
                    t0 = max(t0, r)
                else:
                    t1 = min(t1, r)
        if not ok or t0 > t1:
            if len(cur) > 1:
                out.append(cur)
            cur = []
            continue
        pa = (ax + t0 * dx, ay + t0 * dy)
        pb = (ax + t1 * dx, ay + t1 * dy)
        if not cur or cur[-1] != pa:
            if len(cur) > 1:
                out.append(cur)
            cur = [pa]
        cur.append(pb)
        if t1 < 1.0:
            out.append(cur)
            cur = []
    if len(cur) > 1:
        out.append(cur)
    return out


def _scale_text(s: float) -> str:
    return f"{fmt(s)}:1" if s >= 1 else f"1:{fmt(round(1 / s, 2))}"


def _wrap(s: str, width: float, size: float, most: int) -> list[str]:
    words, lines, cur = s.split(), [], ""
    for w in words:
        t = f"{cur} {w}".strip()
        if text_width(t, size) > width and cur:
            lines.append(cur)
            cur = w
        else:
            cur = t
    if cur:
        lines.append(cur)
    return lines[:most]


def _write_svg(path: str, groups, size) -> None:
    W, H = size
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}mm" height="{H}mm" viewBox="0 0 {W} {H}">',
           '<defs><pattern id="pb-hatch" patternUnits="userSpaceOnUse" width="1.4" height="1.4" '
           'patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="1.4" stroke="#000" stroke-width="0.13"/>'
           "</pattern></defs>",
           f'<rect width="{W}" height="{H}" fill="#fff"/>',
           '<g font-family="Helvetica, Arial, sans-serif" stroke-linecap="round" stroke-linejoin="round">']
    for g in groups:
        out.append(f'<g data-role="{_esc(g.role)}">' if g.role else "<g>")
        out.extend(_svg_item(it) for it in g.items)
        out.append("</g>")
    out.append("</g></svg>")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(out))


def _xyz(v) -> np.ndarray:
    return np.array([v.X, v.Y, v.Z], float)
