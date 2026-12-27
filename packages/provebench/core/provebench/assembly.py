"""
Large assemblies: the parts already on the bench, counted into a parts list, weighed and
balanced two ways.

    from provebench.assembly import Assembly
    a = Assembly(bench, "rocket", "Two-stage rocket")
    a.stage("Stage 1", ["booster", "fins"])                 # groups that make up a stage
    a.mass(claim=4.12, unit="kg")                            # total
    a.build()

  parts list           one row per kind of part (same name stem and material, volume within 0.5 %), qty counted
  mass                 B-rep volume (OpenCascade) × density   · mesh volume (signed tetrahedra) × density
  centre of gravity    B-rep centres of mass, mass-weighted  · mesh centroids, mass-weighted
  stage masses         the same two ways, per stage
  parts list total     Σ qty × unit mass of the rows          · Σ of the parts one by one
"""

from __future__ import annotations

import re

import numpy as np

from . import materials as M


def _stem(name: str) -> str:
    return re.sub(r"\s+\d+$", "", name).strip()


class Assembly:
    def __init__(self, bench, id: str, title: str, description: str = ""):
        self.bench, self.id, self.title, self.description = bench, id, title, description
        self.stages: list[dict] = []
        self.claims: dict = {}
        self.unit = "kg"

    def stage(self, name: str, groups: list[str], claim: float | None = None):
        """
        A stage: the groups it is made of, each with the groups inside it (bench.group parent=).
        Its mass is checked two ways (claim in the assembly's unit).
        """
        self.stages.append({"name": name, "groups": list(groups), "claim": claim})
        return self

    def mass(self, claim: float | None = None, unit: str = "kg"):
        if unit not in ("kg", "g"):
            raise ValueError('The mass unit is "kg" or "g".')
        self.claims["mass"] = claim
        self.unit = unit
        return self

    def build(self) -> dict:
        b, aid = self.bench, self.id
        parts = list(b.parts.values())
        if not parts:
            raise ValueError("The assembly has no parts on the bench yet.")
        scale = 1000.0 if self.unit == "kg" else 1.0
        rows: dict[tuple, dict] = {}
        per: dict[str, dict] = {}
        missing = []
        for p in parts:
            d = p.density_g_cm3
            if d <= 0:
                missing.append(p.id)
                continue
            kind, at = b.kinds.of(p.shape)
            V = kind.volume
            Vm, cm = kind.mesh_props
            place = lambda c, at=at: at[:3, :3] @ c + at[:3, 3]  # noqa: E731
            per[p.id] = {"m": V / 1000 * d, "mm": Vm / 1000 * d, "c": place(kind.center), "cm": place(cm), "group": p.group}
            # Same kind of part: same name stem and material, volume within 0.5 %.
            what = f"{p.material_name} {d:g}"
            key = next((k for k in rows if k[0] == _stem(p.name) and k[1] == what and abs(V - k[2]) < 5e-3 * k[2]),
                       (_stem(p.name), what, V))
            r = rows.setdefault(key, {"name": _stem(p.name), "material": p.material_name,
                                      "masses": [], "qty": 0, "parts": [], "group": p.group})
            r["qty"] += 1
            r["masses"].append(V / 1000 * d)
            r["parts"].append(p.id)
        if missing:
            b.note_check(f"{aid}_materials", f"{self.title}: every part has a material with a density", False,
                         "materials table", "no density for: " + ", ".join(missing), refs=missing)
        ids = list(per)

        def mass(sel, key):
            return sum(per[i][key] for i in sel)

        def cg(sel, mkey, ckey):
            m = mass(sel, mkey)
            return sum(per[i][mkey] * per[i][ckey] for i in sel) / m

        total = b.twice(f"{aid}_mass", f"{self.title}: total mass", mass(ids, "m") / scale, mass(ids, "mm") / scale,
                        method_a="B-rep volume (OpenCascade) × density", method_b="mesh volume (signed tetrahedra) × density",
                        unit=self.unit, claim=self.claims.get("mass"), rel=2e-3)
        c1, c2 = cg(ids, "m", "c"), cg(ids, "mm", "cm")
        size = float(np.linalg.norm(np.ptp(np.array([per[i]["c"] for i in ids]), axis=0))) or 1.0
        gap = float(np.linalg.norm(c1 - c2))
        b.note_check(f"{aid}_cg", f"{self.title}: centre of gravity", gap < 2e-3 * size,
                     "B-rep centres of mass, and independently mesh centroids, each weighted by mass",
                     f"at ({c1[0]:.2f}, {c1[1]:.2f}, {c1[2]:.2f}) mm; the two {gap:.3f} mm apart (must be < {2e-3 * size:.2f} mm)")
        # A row's unit mass is the mean of its parts (near-identical parts may differ a little).
        for r in rows.values():
            r["unit_mass"] = sum(r["masses"]) / r["qty"]
        row_sum = sum(r["qty"] * r["unit_mass"] for r in rows.values())
        b.twice(f"{aid}_bom", f"{self.title}: parts list adds up", row_sum / scale, mass(ids, "m") / scale,
                method_a="Σ qty × unit mass over the rows of the parts list", method_b="Σ of the parts one by one",
                unit=self.unit, rel=1e-9)
        stages = []
        for k, s in enumerate(self.stages):
            inside = {g for top in s["groups"] if top in b.groups for g in b.subtree(top)}  # with its sub-assemblies
            sel = [i for i in ids if per[i]["group"] in inside]
            unknown = [g for g in s["groups"] if g not in b.groups]
            if unknown or not sel:
                b.note_check(f"{aid}_s{k}", f"{s['name']}: mass", False, "groups of the bench",
                             f"no parts in {', '.join(unknown or s['groups'])}")
                continue
            m = b.twice(f"{aid}_s{k}", f"{s['name']}: mass", mass(sel, "m") / scale, mass(sel, "mm") / scale,
                        method_a="B-rep volume × density", method_b="mesh volume × density", unit=self.unit,
                        claim=s["claim"], rel=2e-3)
            stages.append({"name": s["name"], "groups": s["groups"], "mass": m, "cg": cg(sel, "m", "c").round(3).tolist(),
                           "parts": sel, "check": f"{aid}_s{k}"})
        out_rows = sorted(rows.values(), key=lambda r: (r["group"], -r["unit_mass"] * r["qty"]))
        data = {"id": aid, "title": self.title, "description": self.description, "unit": self.unit,
                "mass": total, "cg": c1.round(3).tolist(), "cg_mesh": c2.round(3).tolist(), "parts": len(parts),
                "rows": [{"name": r["name"], "material": r["material"], "qty": r["qty"], "group": r["group"],
                          "unit_mass": r["unit_mass"] / scale, "mass": r["qty"] * r["unit_mass"] / scale, "parts": r["parts"]}
                         for r in out_rows],
                "stages": stages, "checks": [f"{aid}_mass", f"{aid}_cg", f"{aid}_bom"]}
        b.extras.setdefault("assembly", {"items": []})["items"].append(data)
        b.step(f"Ready: {self.title}", force=True)  # live: each result shows as it comes

        def write(path):
            import csv

            with open(path, "w", newline="", encoding="utf-8") as f:
                w = csv.writer(f)
                w.writerow(["item", "name", "qty", "material", f"unit mass ({self.unit})", f"mass ({self.unit})", "group", "parts"])
                for n, r in enumerate(data["rows"], 1):
                    w.writerow([n, r["name"], r["qty"], r["material"], f"{r['unit_mass']:.6g}", f"{r['mass']:.6g}", r["group"], " ".join(r["parts"])])

        b.write_file("Parts list", f"{aid}_bom.csv", write)
        return data
