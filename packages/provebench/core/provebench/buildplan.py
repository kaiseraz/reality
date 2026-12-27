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
from .drawing import SCALES, SHEETS, Drawing, Group, View, VIEWS, _bounds, _project_mesh, _project_shape, _short, _svg_item, fmt
from .drawing import _esc, text_width, write_pdf_pages

ROWS_PER_SHEET = 26
STRUCTURE_LINES = 2 * 46  # lines of the product structure per sheet, in two columns
STEPS_PER_SHEET = 6  # making steps of a part per sheet, in a 3 × 2 grid
SPECK = 1 / 250  # of the whole view: smaller is not drawn in it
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
                 filename: str = "buildplan", joints: list[dict] | None = None):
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
        # How parts are fastened to each other: [{"between": [[part ids], [part ids]], "text": "4 × M3"}].
        # A step names what joins its parts to those already there.
        self.joints = joints or []
        bb = _bbox_all([p.shape for p in bench.parts.values()])
        self.center = (bb[0] + bb[1]) / 2

    # ── the order of assembly ────────────────────────────────────────────────

    def tree(self) -> bool:
        """Whether the bench is a tree of sub-assemblies (some group has a parent)."""
        return any(g.get("parent") for g in self.bench.groups.values())

    def steps(self) -> list[dict]:
        """
        The assembly steps in order. A flat bench: what moves out last in the exploded view goes on
        first. A tree of sub-assemblies: each sub-assembly is put together before the one it goes
        into, deepest first; within one, its parts go on in the order of the exploded view, and its
        first step joins the sub-assemblies inside it.
        """
        return self._tree_steps() if self.tree() else self._flat_steps()

    def _tree_steps(self) -> list[dict]:
        b = self.bench
        groups = b.groups
        kids = {g: [c for c, v in groups.items() if v.get("parent") == g] for g in groups}
        roots = [g for g, v in groups.items() if not v.get("parent") or v["parent"] not in groups]
        used = {p.group for p in b.parts.values()}
        has = {g: any(x in used for x in b.subtree(g)) for g in groups}
        out: list[dict] = []
        seen: set[str] = set()

        def visit(g):
            if g in seen:  # a cycle: reported by the tree check
                return
            seen.add(g)
            joins = [c for c in kids[g] if has[c]]
            for c in joins:
                visit(c)
            direct = [p for p in b.parts.values() if p.group == g]
            name = groups[g]["name"]
            if not direct:
                if len(joins) > 1:
                    out.append({"n": 0, "title": name, "group": g, "parts": [], "joins": joins})
                return
            # A part with no explode direction is the base of its sub-assembly: it goes first.
            order = {p.id: p.explode["order"] if p.explode else float("inf") for p in direct}
            for k, o in enumerate(sorted(set(order.values()), reverse=True)):
                ids = [p.id for p in direct if order[p.id] == o]
                out.append({"n": 0, "title": name, "group": g, "parts": ids, "joins": joins if k == 0 else []})

        live = [r for r in roots if has[r]]
        for r in live:
            visit(r)
        if len(live) > 1:
            out.append({"n": 0, "title": f"{self.title}: final assembly", "group": None, "parts": [], "joins": live})
        for k, st in enumerate(out, 1):
            st["n"] = k
        return out

    def _flat_steps(self) -> list[dict]:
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

        structure = []
        if self.tree():
            wrong = []
            for gid, v in b.groups.items():
                p = v.get("parent")
                if p and p not in b.groups:
                    wrong.append(f"{gid}: its parent {p} is no group")
                seen, q = {gid}, p
                while q and q in b.groups:
                    if q in seen:
                        wrong.append(f"{gid}: in a loop")
                        break
                    seen.add(q)
                    q = b.groups[q].get("parent")
            used = {p.group for p in b.parts.values()}
            live = [g for g in b.groups if any(x in used for x in b.subtree(g))]
            depth = max((b.level(g) for g in live), default=1)
            self.tree_facts = (len(live), depth)
            b.note_check(f"{self.id}_tree", f"{self.title}: the sub-assemblies form one tree", not wrong,
                         "the parent of every group, followed to the top",
                         f"{len(live)} sub-assemblies in {depth} levels" + (f"; wrong: {'; '.join(wrong)}" if wrong else ""))
            if not wrong:
                structure = self._structure_lines(item, rows)
        n_struct = -(-len(structure) // STRUCTURE_LINES) if structure else 0
        bom_sheets = max(1, -(-len(rows) // ROWS_PER_SHEET))
        n_draw = len(rows) if self.with_drawings else 0
        made = {r["item"]: self.bench.parts[r["parts"][0]].history for r in rows} if self.with_drawings else {}
        made = {n: h for n, h in made.items() if h is not None and h.steps}
        n_make = sum(-(-len(h.steps) // STEPS_PER_SHEET) for h in made.values())
        total = 1 + bom_sheets + n_struct + len(steps) + n_draw + n_make
        pages: list = []

        cover = self._cover(data, steps, bom_sheets, n_draw, n_make, n_struct)
        pages.append(cover)
        for k in range(bom_sheets):
            pages.append(self._bom(data, rows[k * ROWS_PER_SHEET:(k + 1) * ROWS_PER_SHEET], k, bom_sheets))
        for k in range(n_struct):
            pages.append(self._structure(structure[k * STRUCTURE_LINES:(k + 1) * STRUCTURE_LINES], k, n_struct))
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
            "steps": [{"n": s["n"], "title": s["title"], "parts": s["parts"],
                       **({"group": s["group"], "joins": s["joins"]} if "group" in s else {})} for s in steps],
            "rows": [{"item": r["item"], "name": r["name"], "qty": r["qty"], "material": r["material"],
                      "drawing": r["drawing"], "parts": r["parts"]} for r in rows],
            "making": [{"item": n, "steps": [{"n": s.n, "op": s.op, "label": s.label, "what": s.what,
                                               "volume_mm3": round(s.volume, 3)} for s in h.steps]}
                       for n, h in made.items()],
            "checks": [f"{self.id}_rows", f"{self.id}_steps"] + ([f"{self.id}_drawings"] if self.with_drawings else [])
            + ([f"{self.id}_making"] if made else []) + ([f"{self.id}_tree"] if self.tree() else []),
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
        # A long title (a step deep in the tree) gets smaller rather than run into the cells.
        room, size = x0 - 18.0, 4.2
        while size > 2.6 and text_width(sheet.title.upper(), size, bold=True) > room:
            size -= 0.2
        g.text(14, y0 + 6.5, sheet.title.upper(), size, bold=True)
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
        return _project_mesh(Compound(children=moved), view, self.center)

    def _drawn(self, ids, keep=()) -> list:
        """
        The parts worth drawing in a view of all of these: one under a 250th of the whole would be a
        speck of a millimetre on the sheet, and a vehicle has thousands. `keep` is drawn whatever its size.
        """
        ids, keep = list(ids), set(keep)
        if not ids:
            return ids
        parts = self.bench.parts
        lo, hi = _bbox_all([parts[p].shape for p in ids])
        least = SPECK * float(np.linalg.norm(hi - lo))

        def size(p):
            a, b = _bbox_all([parts[p].shape])
            return float(np.linalg.norm(b - a))

        return [p for p in ids if p in keep or size(p) >= least]

    def _cover(self, data, steps, bom_sheets, n_draw, n_make=0, n_struct=0) -> Sheet:
        sh = Sheet("cover", "Cover", self.size)
        x0, y0, x1, y1 = self._frame(sh)
        split = x0 + (x1 - x0) * 0.58
        view = self._view()
        drawn = self._drawn(self.bench.parts)
        polys = self._project([(self.bench.parts[p].shape, np.zeros(3)) for p in drawn], view)
        specks = len(self.bench.parts) - len(drawn)
        s, to = self._fit(polys, (x0, y0 + 6, split, y1))
        g = sh.group("view:assembly")
        for poly in polys:
            g.path([to(*p) for p in poly], "thin")
        g.text((x0 + split) / 2, y1 - 2, f"Assembled (isometric, scale {_scale_text(s)}{_left_out(specks)})", 2.8, "middle", color="#333")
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
        if n_struct:
            facts.append(("Sub-assemblies", f"{self.tree_facts[0]} in {self.tree_facts[1]} levels"))
        for k, v in facts:
            t.text(x, y, k, 3.0, color="#444")
            t.text(x + 42, y, v, 3.4, bold=True)
            y += 6.5
        y += 6
        t.text(x, y, "CONTENTS", 3.2, bold=True)
        y += 6.5
        first_step = 2 + bom_sheets + n_struct
        contents = [("1", "Cover"), (f"2–{1 + bom_sheets}" if bom_sheets > 1 else "2", "Parts list")]
        if n_struct:
            a = 2 + bom_sheets
            contents.append((f"{a}–{a + n_struct - 1}" if n_struct > 1 else str(a), "Product structure"))
        contents += [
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

    def _scope(self, step, steps) -> tuple[list, dict, list]:
        """What a step's sheet shows: parts already together (thin), parts and sub-assemblies moving in, by offset."""
        b, parts = self.bench, self.bench.parts

        def part_off(pid):
            e = parts[pid].explode
            return np.array(e["dir"]) * e["distance"] if e else np.zeros(3)

        if "group" not in step:
            before = [pid for s in steps if s["n"] < step["n"] for pid in s["parts"]]
            return before, {pid: part_off(pid) for pid in step["parts"]}, []
        g = step["group"]
        kids = step["joins"] if g is None else [c for c, v in b.groups.items() if v.get("parent") == g]
        earlier = [pid for s in steps if s["n"] < step["n"] and s.get("group") == g and g is not None for pid in s["parts"]]
        moving = []
        before = list(earlier)
        new = {pid: part_off(pid) for pid in step["parts"]}
        for c in kids:
            inside = set(b.subtree(c))
            ids = [p.id for p in parts.values() if p.group in inside]
            e = b.groups[c].get("explode")
            if c in step["joins"] and e:
                o = np.array(e["dir"]) * e["distance"]
                for pid in ids:
                    new[pid] = o
                moving.append((c, ids, o))
            else:
                before += ids
        return before, new, moving

    def _joined(self, step, before) -> list[str]:
        """What fastens the parts of a step to each other and to what is there already."""
        old = set(before)
        unit = {}  # parts that come as one thing: a sub-assembly was fastened together before
        for c in step.get("joins") or []:
            inside = set(self.bench.subtree(c))
            unit |= {p.id: c for p in self.bench.parts.values() if p.group in inside}
        here = old | set(step["parts"]) | set(unit)
        out = []
        for j in self.joints:
            a, b = ([p for p in side if p in here] for side in j["between"])
            if not a or not b or all(p in old and p not in unit for p in a + b):
                continue
            if len({unit.get(p) for p in a + b}) == 1 and a[0] in unit:
                continue
            if j["text"] not in out:
                out.append(j["text"])
        return out

    def _step(self, step, steps, item, rows) -> Sheet:
        b = self.bench
        if "group" in step:
            g = step["group"]
            where = "final assembly" if g is None else (
                f"sub-assembly, level {b.level(g)}" + (f", goes into {b.groups[b.groups[g]['parent']]['name']}"
                                                         if b.groups[g].get("parent") in b.groups else ""))
            title = f"Assembly step {step['n']} of {len(steps)}: {step['title']} ({where})"
        else:
            title = f"Assembly step {step['n']} of {len(steps)}: {step['title']}"
        sh = Sheet("assembly-step", title, self.size)
        x0, y0, x1, y1 = self._frame(sh)
        split = x1 - 108
        view = self._view()
        parts = self.bench.parts
        before, off, moving = self._scope(step, steps)
        # Small parts already in place are left out of the thin context: it stays readable, and quick.
        if before:
            lo, hi = _bbox_all([parts[p].shape for p in before])
            big = 0.03 * float(np.linalg.norm(hi - lo))
            ctx = [p for p in before if float(np.linalg.norm(np.subtract(*_bbox_all([parts[p].shape])[::-1]))) >= big]
        else:
            ctx = []
        old = self._project([(parts[p].shape, np.zeros(3)) for p in ctx], view)
        drawn = self._drawn(off, keep=step["parts"])
        new = self._project([(parts[p].shape, off[p]) for p in drawn], view)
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
        for name, ids, o in moving:  # a sub-assembly moving in: one arrow and its name
            lo, hi = _bbox_all([parts[p].shape for p in ids])
            c = (lo + hi) / 2
            here = np.array(to(*view.local(c + o, self.center)))
            there = np.array(to(*view.local(c, self.center)))
            if np.linalg.norm(here - there) > 3:
                a.line(tuple(here), tuple(there), "center")
                a.arrow(tuple(there), there - here, 3.2, 1.3)
            label = _short(self.bench.groups[name]["name"], 30)
            w = text_width(label, 3.0, True) + 4
            a.path([(here[0] - w / 2, here[1] - 4), (here[0] + w / 2, here[1] - 4), (here[0] + w / 2, here[1] + 2),
                    (here[0] - w / 2, here[1] + 2)], "thin", closed=True, fill="#fff")
            a.text(here[0], here[1] + 0.2, label, 3.0, "middle", bold=True)
        for pid in step["parts"]:
            lo, hi = _bbox_all([parts[pid].shape])
            c = (lo + hi) / 2
            here = np.array(to(*view.local(c + off[pid], self.center)))
            there = np.array(to(*view.local(c, self.center)))
            if np.linalg.norm(here - there) > 3:
                a.line(tuple(here), tuple(there), "center")
                a.arrow(tuple(there), there - here, 2.6, 1.0)
            n = item.get(pid, 0)
            if n in done or n <= 0 or pid not in step["parts"]:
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
        if "group" in step:
            t.text(x1 - 2, y0 + 8, "FINAL" if step["group"] is None else f"LEVEL {self.bench.level(step['group'])}",
                   2.6, "end", color="#444")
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
        room = int((y1 - 40 - yy) // 6.5) - (len(step.get("joins", [])) + 2 if step.get("joins") else 0)
        shown = list(counts.items())
        if len(shown) > room:
            shown = shown[:max(room - 1, 0)]
        for n, q in shown:
            r = by_item.get(n)
            t.circle((x + 3, yy - 1.0), 2.6, "thin")
            t.text(x + 3, yy, str(n), 2.4, "middle", bold=True)
            t.text(x + 17, yy, f"{q}×", 2.8, "middle")
            t.text(x + 26, yy, _short(r["name"] if r else "?", 26), 2.8)
            yy += 6.5
        if len(shown) < len(counts):
            t.text(x + 26, yy, f"… and {len(counts) - len(shown)} more kinds (parts list)", 2.6, color="#333")
            yy += 6.5
        if step.get("joins"):
            yy += 2
            t.text(x, yy, "SUB-ASSEMBLIES JOINED", 2.2, color="#444")
            yy += 5
            for c in step["joins"]:
                gc = self.bench.groups[c]
                inside = set(self.bench.subtree(c))
                n_parts = sum(1 for p in parts.values() if p.group in inside)
                t.text(x + 2, yy, f"{_short(gc['name'], 34)} ({n_parts} parts)", 2.8)
                yy += 5.5
        how = self._joined(step, before)
        if how:
            yy += 2
            t.text(x, yy, "FASTENED BY", 2.2, color="#444")
            yy += 5
            for k, text in enumerate(how):
                lines = _wrap(text, x1 - x - 4, 2.6, 2)
                if yy + 4.2 * len(lines) > y1 - 24:
                    t.text(x + 2, yy, f"… and {len(how) - k} more", 2.6, color="#333")
                    yy += 4.2
                    break
                for line in lines:
                    t.text(x + 2, yy, line, 2.6)
                    yy += 4.2
        yy += 4
        notes = ["Fit each part along its arrow into place.",
                 "Thin lines: assembled in earlier steps." if before else
                 "Put together in earlier steps, joined here." if step.get("joins") else
                 "This is the first step." if step["n"] == 1 else "A new sub-assembly starts here.",
                 f"Drawing of each part: {self.number}-<item>."]
        for note in notes:
            for line in _wrap(note, x1 - x - 2, 2.6, 2):
                t.text(x, yy, line, 2.6, color="#333")
                yy += 4.2
        t.text((x0 + split) / 2, y1 - 2, f"Isometric, scale {_scale_text(s)}{_left_out(len(off) - len(drawn))}", 2.6, "middle", color="#333")
        return sh

    def _drawing(self, r, sheet_text: str) -> tuple[Drawing | None, str]:
        pid = r["parts"][0]
        bb = self.bench.parts[pid].shape.bounding_box(optimal=True)  # tight, the way the bench measures it
        size = np.array([bb.max.X - bb.min.X, bb.max.Y - bb.min.Y, bb.max.Z - bb.min.Z])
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
            d.length(front, f"{r['name']}: overall x", axis="x", claim=_size_claim(size[0]), side="bottom")
            d.length(front, f"{r['name']}: overall z", axis="z", claim=_size_claim(size[2]), side="left")
            d.length(top, f"{r['name']}: overall y", axis="y", claim=_size_claim(size[1]), side="right")
            d.mass()
            d.build(files=False)
            return d, ""
        except Exception as e:  # noqa: BLE001 — told to whoever reads the set, on its sheet
            return None, str(e)[:160] or type(e).__name__

    def _structure_lines(self, item, rows) -> list[tuple]:
        """The tree as lines: (level, text, bold), each sub-assembly followed by the parts fitted in it."""
        b = self.bench
        used = {p.group for p in b.parts.values()}
        roots = [g for g, v in b.groups.items() if not v.get("parent")]
        by_item = {r["item"]: r for r in rows}
        lines = []

        def visit(g, level):
            inside = set(b.subtree(g))
            if not used & inside:
                return
            n = sum(1 for p in b.parts.values() if p.group in inside)
            lines.append((level, f"{b.groups[g]['name']}  ({n} parts)", True))
            counts: dict[int, int] = {}
            for p in b.parts.values():
                if p.group == g:
                    counts[item.get(p.id, 0)] = counts.get(item.get(p.id, 0), 0) + 1
            for k, q in counts.items():
                r = by_item.get(k)
                lines.append((level + 1, f"{q}×  {r['name'] if r else '?'}   [item {k}, {r['drawing'] if r else ''}]", False))
            for c in [c for c, v in b.groups.items() if v.get("parent") == g]:
                visit(c, level + 1)

        for r in roots:
            visit(r, 0)
        return lines

    def _structure(self, lines, k, of) -> Sheet:
        sh = Sheet("structure", "Product structure" + (f" ({k + 1} of {of})" if of > 1 else ""), self.size)
        x0, y0, x1, y1 = self._frame(sh)
        g = sh.group("structure")
        per = STRUCTURE_LINES // 2
        colw = (x1 - x0) / 2
        g.text(x0 + 2, y0 + 6, "Each sub-assembly is put together first, then fitted into the one above it. "
               "Indented: what goes into it.", 2.8, color="#333")
        for i, (level, text, bold) in enumerate(lines):
            col, row = divmod(i, per)
            x = x0 + 4 + col * colw + level * 6
            y = y0 + 16 + row * ((y1 - y0 - 22) / per)
            if bold:
                g.circle((x - 2.2, y - 1.0), 0.9, "thin", fill="#000")
            g.text(x, y, _short(text, int((colw - level * 6 - 8) / 1.75)), 3.0 if bold else 2.7, bold=bold,
                   color="#000" if bold else "#222")
        if of > 1 or len(lines) > per:
            g.line((x0 + colw, y0 + 12), (x0 + colw, y1 - 4), "thin")
        return sh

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


_BOXES: dict = {}  # id(shape) -> (shape, lo, hi): a part's box is asked for in many steps


def _size_claim(x) -> float:
    """A size to two decimals, or to one where it lies on the edge of rounding (79.175 is not 79.18)."""
    x = float(x)
    return round(x, 2) if abs(round(x, 2) - x) < 0.004 else round(x, 1)


def _left_out(n: int) -> str:
    return f"; {n} parts too small to show at this scale" if n else ""


def _bbox_all(shapes) -> tuple[np.ndarray, np.ndarray]:
    lo = np.full(3, np.inf)
    hi = np.full(3, -np.inf)
    for s in shapes:
        hit = _BOXES.get(id(s))
        if hit is None or hit[0] is not s:
            bb = s.bounding_box()
            hit = (s, np.array([bb.min.X, bb.min.Y, bb.min.Z]), np.array([bb.max.X, bb.max.Y, bb.max.Z]))
            if len(_BOXES) > 20000:
                _BOXES.clear()
            _BOXES[id(s)] = hit
        lo = np.minimum(lo, hit[1])
        hi = np.maximum(hi, hit[2])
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
