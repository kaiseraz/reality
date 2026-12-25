"""
An experiment on the bench: a question, a guess, many variants, and an honest verdict.

    from provebench.experiment import Experiment

    exp = Experiment(bench, "stiffness",
                     question="Which of these five metals resists compression best?",
                     hypothesis="Tungsten has the highest bulk modulus of the five",
                     expect="Tungsten", field="materials",
                     measures="bulk modulus", unit="GPa", best="max",
                     recipe="morse_metals.py")
    for name, p in metals.items():
        v = exp.variant(name, p)
        v.twice(k_fit, k_curvature, method_a="a fit of energy against volume",
                method_b="the curvature of the potential at its minimum", err=0.5)
        v.literature(310.0, err=5.0, source="Kittel, Solid State Physics, 8th ed., table 3.3")
    exp.conclude()

Every number is measured twice, by two methods named in words, and carries an error range: the
error the caller states and the gap between the two methods, added in quadrature. Nothing counts
as found because it is new. A variant is called a candidate only when
  · the two methods agreed on it,
  · it leads the field by more than the error ranges allow,
  · nothing published or measured was there to compare it against, and
  · other variants of the same run did agree with their published values, so the method itself
    was shown to work on this very run.
Anything else is a known value, a disagreement worth looking at, or simply a number: the verdict
says which, in those words. Nothing here is called a discovery.
"""

from __future__ import annotations

import math
import re
from typing import Any

import numpy as np

from .evidence import LOCATORS, MEASURED_OF, Source, Table, as_source

#: How many error ranges apart two variants must be before one is called clearly ahead.
APART = 1.0


def _welford(x) -> tuple[float, float]:
    """Mean and standard deviation in one pass, as a second method to NumPy's."""
    n = 0
    mean = m2 = 0.0
    for v in x:
        n += 1
        d = v - mean
        mean += d / n
        m2 += d * (v - mean)
    return mean, math.sqrt(m2 / (n - 1)) if n > 1 else 0.0


def same_program(model: str, program: str) -> bool:
    """
    Whether a computed reference came out of the very program that produced the value.

    A solver run again on a finer grid is not a second opinion. It says the arithmetic has
    settled, which is worth knowing and is not what two programs agreeing means. Everything on
    the bench that counts a second program has to be able to tell the two apart.
    """
    a, b = str(model).strip().lower(), str(program).strip().lower()
    if not a or not b:
        return False
    if a == b or a.startswith(b) or b.startswith(a):
        return True
    cut = lambda s: re.split(r"[\s,;·]+", s)[0]
    return cut(a) == cut(b)


class Variant:
    """One of the things the experiment compares."""

    def __init__(self, exp: "Experiment", name: str, params: dict, note: str = ""):
        self.exp, self.name, self.params, self.note = exp, name, dict(params or {}), note
        self.value: float | None = None
        self.second: float | None = None
        self.err: float = 0.0
        self.stated_err: float = 0.0
        self.methods: tuple[str, str] = ("", "")
        self.models: tuple[str, str] = ("", "")
        self.independent: bool = False
        self.agreed: bool | None = None
        self.refs: list[dict] = []

    @property
    def id(self) -> str:
        safe = "".join(c if c.isalnum() else "_" for c in self.name.lower())
        return f"{self.exp.id}_{safe}"

    def twice(
        self,
        a: float,
        b: float,
        *,
        method_a: str,
        method_b: str,
        model_a: str = "",
        model_b: str = "",
        err: float = 0.0,
        rel: float = 1e-3,
    ) -> float:
        """
        The quantity of this variant, computed two independent ways. `err` is the error the caller
        can account for (the grid it was computed on, the spread of a fit); the gap between the two
        methods is added to it, so a method that only half agrees widens the range instead of
        quietly passing.
        """
        a, b = float(a), float(b)
        self.value, self.second = a, b
        self.methods = (method_a, method_b)
        self.models = (str(model_a).strip(), str(model_b).strip())
        self.independent = bool(
            self.models[0] and self.models[1] and self.models[0].lower() != self.models[1].lower()
        )
        self.stated_err = abs(float(err))
        gap = abs(a - b)
        self.err = math.sqrt(self.stated_err**2 + (gap / 2) ** 2)
        self.agreed = gap <= max(abs(err), rel * max(abs(a), abs(b), 1e-12))
        self.exp.bench.twice(
            f"{self.id}_value",
            f"{self.exp.measures} of {self.name}",
            a,
            b,
            method_a=method_a,
            method_b=method_b,
            unit=self.exp.unit,
            rel=rel,
            abs_tol=max(self.stated_err, 1e-12),
        )
        return a

    def literature(self, value: float, *, err: float = 0.0, source, **cite) -> None:
        """
        A published value for this very quantity, with a citation somebody else can follow: the
        year, and something to look it up by. See provebench.evidence; prose alone is refused.
        """
        src = as_source(source, **cite)
        if src.kind != "literature":
            raise ValueError("A published value needs a literature source, not a measurement.")
        self.refs.append(
            {
                "kind": "literature",
                "value": float(value),
                "err": abs(float(err)),
                "source": src.text,
                "cite": src.as_dict(),
            }
        )

    def measured(self, values, *, source, err: float = 0.0, **cite) -> None:
        """
        Measured data for this variant: the points themselves, not a number somebody rounded. Their
        mean and spread are taken two ways, and the spread of the measurement joins the error range.
        """
        src = as_source(source, kind="measurement", **cite)
        if src.kind != "measurement":
            raise ValueError("Measured data needs a measurement source: who measured it, with what, and when.")
        v = np.asarray(list(values), float)
        if v.size == 0:
            raise ValueError("No measured values were given.")
        mean_w, sd_w = _welford(v)
        mean = self.exp.bench.twice(
            f"{self.id}_measured_mean",
            f"{self.exp.measures} of {self.name}, as measured",
            float(v.mean()),
            mean_w,
            method_a="NumPy over the measured points",
            method_b="Welford's one-pass recurrence",
            unit=self.exp.unit,
            rel=1e-10,
        )
        spread = float(v.std(ddof=1)) if v.size > 1 else 0.0
        band = spread / math.sqrt(v.size) if v.size > 1 else abs(float(err))
        self.refs.append(
            {
                "kind": "measurement",
                "value": mean,
                "err": math.sqrt(band**2 + float(err) ** 2),
                "source": src.text,
                "cite": src.as_dict(),
                "n": int(v.size),
                "sd": sd_w,
                "values": v.round(8).tolist(),
            }
        )

    def computed_elsewhere(self, value: float, *, err: float = 0.0, source, **cite) -> None:
        """
        A number for this very quantity out of another program: a solver, a simulation, a code
        somebody else can run. It needs the program, its version and its settings, or it is not
        repeatable. Agreeing with it is not the same as agreeing with the world: the verdict keeps
        the two apart, and a run held up only by another program is never called known.
        """
        src = as_source(source, kind="computation", **cite)
        if src.kind != "computation":
            raise ValueError(
                "A computed value needs a computation source: which program, which version, "
                "with which settings."
            )
        self.refs.append(
            {
                "kind": "computation",
                "value": float(value),
                "err": abs(float(err)),
                "source": src.text,
                "cite": src.as_dict(),
            }
        )

    def from_theory(self, value: float, *, err: float = 0.0, source, **cite) -> None:
        """
        The closed form for this very quantity: what the theory says, worked out by hand.

        A formula is exact about the model it belongs to and says nothing about the world, so it
        can show that the solver solves what it claims to solve and it can never make a number
        known. It has to name its theory and the assumptions that theory makes, because those
        assumptions are the whole of what it leaves out. Give it the error those assumptions are
        worth, not zero: a beam formula that drops shear is wrong by about the square of its
        slenderness, and pretending otherwise turns a known simplification into a failure.
        """
        src = as_source(source, kind="analytic", **cite)
        if src.kind != "analytic":
            raise ValueError(
                "A closed form needs an analytic source: which theory, and what it assumes."
            )
        self.refs.append(
            {
                "kind": "analytic",
                "value": float(value),
                "err": abs(float(err)),
                "source": src.text,
                "cite": src.as_dict(),
            }
        )

    def measured_from(
        self,
        table: Table,
        column: str,
        *,
        where: dict | None = None,
        source=None,
        err: float = 0.0,
    ) -> None:
        """
        Measured points for this variant, read out of a real file: the rows whose columns match
        `where` (by default, the ones naming this variant). The file's own source is used unless
        another is given, and it has to be a measurement source.
        """
        sel = dict(where) if where else {"variant": self.name}
        values = table.numbers(column, where=sel)
        src = source if source is not None else table.source
        if src is None:
            raise ValueError(
                f"{table.name} carries no source, so the points in it cannot be used as measurements."
            )
        self.measured(values, source=src, err=err)
        self.exp.files[table.digest] = table


class Experiment:
    def __init__(
        self,
        bench,
        id: str,
        *,
        question: str,
        hypothesis: str,
        measures: str,
        unit: str = "",
        field: str = "",
        best: str = "max",
        expect: str | None = None,
        recipe: str = "",
        description: str = "",
    ):
        if best not in ("max", "min"):
            raise ValueError('best is either "max" or "min".')
        if not question.strip() or not hypothesis.strip():
            raise ValueError("An experiment starts with a question and a guess, both written out.")
        self.bench, self.id = bench, id
        self.question, self.hypothesis, self.expect = question, hypothesis, expect
        self.measures, self.unit, self.field = measures, unit, field
        self.best, self.recipe, self.description = best, recipe, description
        self.variants: list[Variant] = []
        self.files: dict[str, Table] = {}

    def variant(self, name: str, params: dict | None = None, note: str = "") -> Variant:
        if any(v.name == name for v in self.variants):
            raise ValueError(f'There is already a variant "{name}".')
        v = Variant(self, name, params or {}, note)
        self.variants.append(v)
        return v

    def references_from(
        self,
        table: Table,
        *,
        name: str = "variant",
        value: str = "value",
        err: str = "err",
        kind: str = "kind",
    ) -> int:
        """
        Published or measured values for the variants, read from a file, one row each. Every row
        brings its own citation: a source column, a year, and a column to look it up by (doi,
        isbn, url, page, table, …). A row without those is refused by name, not skipped quietly.

        Returns how many rows were used. The file itself goes onto the bench: its digest, its
        size, and that two parsers read it the same way.
        """
        by_name = {v.name.strip().lower(): v for v in self.variants}
        used = 0
        for i, row in enumerate(table.rows, start=2):
            who = str(row.get(name, "")).strip()
            v = by_name.get(who.lower())
            if v is None:
                continue
            raw = str(row.get(value, "")).strip()
            if raw == "":
                continue
            # The citation columns only: anything else in the file is data, not a source.
            cite = {
                k: row[k]
                for k in row
                if k in ("source", "year", "note", *LOCATORS, *MEASURED_OF)
                and str(row.get(k, "")).strip()
            }
            text = str(cite.pop("source", "")).strip()
            if not text:
                raise ValueError(f"{table.name} line {i} ({who}) has no source column.")
            what = (str(row.get(kind, "")).strip() or "literature").lower()
            try:
                src = as_source(
                    {"cite": text, "kind": "measurement" if what.startswith("meas") else "literature", **cite}
                )
            except ValueError as e:
                raise ValueError(f"{table.name} line {i} ({who}): {e}") from None
            band = float(row.get(err) or 0.0) if str(row.get(err, "")).strip() else 0.0
            if src.kind == "literature":
                v.literature(float(raw), err=band, source=src)
            else:
                v.measured([float(raw)], source=src, err=band)
            used += 1
        self.files[table.digest] = table
        table.note_on(self.bench, f"{self.id}_{len(self.files)}")
        self.bench.note_check(
            f"{self.id}_references_cover",
            f"Every variant found its row in {table.name}",
            used >= len(self.variants),
            "the variants of this run against the rows of the file",
            f"{used} of {len(self.variants)} variants have a value from {table.name}",
        )
        return used

    # -- what the numbers say -------------------------------------------------------------------

    def _against_references(self, v: Variant) -> list[dict]:
        """Each published or measured value against what the bench computed, error ranges and all."""
        out = []
        for i, ref in enumerate(v.refs):
            room = v.err + ref["err"]
            off = abs(v.value - ref["value"])
            ok = off <= room
            fitted = bool((ref.get("cite") or {}).get("locators", {}).get("fitted_to"))
            mine = ref["kind"] == "computation" and same_program(
                v.models[0], str((ref.get("cite") or {}).get("locators", {}).get("program", ""))
            )
            word = {
                "literature": "published",
                "measurement": "measured",
                "analytic": "closed-form",
            }.get(
                ref["kind"],
                "same solver's own"
                if mine
                else "a fitted program's" if fitted else "another program's",
            )
            self.bench.note_check(
                f"{v.id}_vs_{ref['kind']}_{i}",
                f"{self.measures} of {v.name} against "
                + (word if word.startswith(("a ", "another ")) else f"the {word}")
                + " value",
                ok,
                "the bench's own number against "
                + (word if word.startswith(("a ", "another ")) else f"the {word}")
                + " one, inside both error ranges",
                f"bench {v.value:.6g} ± {v.err:.3g} {self.unit} · {word} {ref['value']:.6g} "
                f"± {ref['err']:.3g} {self.unit} · apart by {off:.3g}, room {room:.3g} · "
                f"source: {ref['source']}",
            )
            out.append({**ref, "off": off, "room": room, "agrees": ok, "same_program": mine, "fitted": fitted})
        return out

    def _ranking(self) -> list[dict]:
        rows = [v for v in self.variants if v.value is not None]
        rows.sort(key=lambda v: v.value, reverse=self.best == "max")
        return [
            {
                "name": v.name,
                "value": v.value,
                "second": v.second,
                "err": v.err,
                "stated_err": v.stated_err,
                "agreed": v.agreed,
                "methods": list(v.methods),
                "models": list(v.models),
                "independent": v.independent,
                "params": v.params,
                "note": v.note,
                "refs": v.refs,
            }
            for v in rows
        ]

    def conclude(self) -> dict:
        """
        Compare, judge, and write it all onto the bench: the ranking, what each variant was held
        against, whether the guess held, and what is honestly a candidate and what is not.
        """
        measured = [v for v in self.variants if v.value is not None]
        if not measured:
            raise ValueError("No variant was measured, so there is nothing to conclude.")
        compared = {v.name: self._against_references(v) for v in self.variants}
        ranking = self._ranking()
        lead, runner = ranking[0], (ranking[1] if len(ranking) > 1 else None)
        gap = abs(lead["value"] - runner["value"]) if runner else math.inf
        room = APART * ((lead["err"] + runner["err"]) if runner else 0.0)
        clear = gap > room
        self.bench.note_check(
            f"{self.id}_lead",
            f"The {'highest' if self.best == 'max' else 'lowest'} {self.measures} stands apart",
            bool(clear),
            "the gap between the first two against both error ranges",
            (
                f"{lead['name']} {lead['value']:.6g} ± {lead['err']:.3g} {self.unit}"
                + (
                    f" · next: {runner['name']} {runner['value']:.6g} ± {runner['err']:.3g} "
                    f"{self.unit} · apart by {gap:.3g}, which is "
                    + ("more" if clear else "no more")
                    + f" than the {room:.3g} the error ranges leave"
                    if runner
                    else " · it is the only variant that was measured"
                )
            ),
        )

        # Two searches of one model are one method. The bench says so before anything else is read.
        same = [v.name for v in measured if not v.independent]
        self.bench.note_check(
            f"{self.id}_two_models",
            "Each number rests on two different things, not one thing looked at twice",
            not same,
            "the two models named for each variant, held against each other",
            (
                "every variant was computed from two different models, datasets or instruments"
                if not same
                else "same model for both numbers, or no model named: "
                + ", ".join(
                    f"{v.name} ({v.models[0] or 'unnamed'})" for v in measured if not v.independent
                )
                + ". Two searches of one model find the same answer and the same mistake, so "
                "nothing here can be a candidate."
            ),
        )

        # The guess: judged only where it named which variant should lead.
        if self.expect is not None:
            held = lead["name"] == self.expect and clear
            self.bench.note_check(
                f"{self.id}_hypothesis",
                "The guess the experiment started with",
                bool(held),
                "the guess against the ranking the bench computed",
                f'"{self.hypothesis}" · expected {self.expect} to lead · '
                + (
                    f"{lead['name']} leads"
                    + ("" if clear else ", but not by more than the error ranges")
                    if lead["name"] != self.expect or not clear
                    else f"{self.expect} leads, clear of the error ranges"
                ),
            )
            supported = bool(held)
        else:
            supported = None

        # What each variant is, in plain words. Nothing is a discovery; a few things are candidates.
        # A reference is only a hold on the world if somebody measured or published it. Another
        # program agreeing is worth saying, but it is not the world agreeing.
        def _hard(rows):
            return [c for c in rows if c["kind"] in ("literature", "measurement")]

        def _soft(rows):
            return [c for c in rows if c["kind"] == "computation"]

        def _exact(rows):
            return [c for c in rows if c["kind"] == "analytic"]

        def _also(rows):
            soft = [
                c for c in _soft(rows) if not c.get("same_program") and not c.get("fitted")
            ]
            mine = [c for c in _soft(rows) if c.get("same_program")]
            tuned = [c for c in _soft(rows) if c.get("fitted") and not c.get("same_program")]
            said = ""
            for c in tuned:
                what = str((c.get("cite") or {}).get("locators", {}).get("fitted_to", ""))
                said += (
                    f" {c['source'].split(' · ')[0]} agrees, and it is worth nothing here: that "
                    f"program was fitted to {what}, so its agreement is the measurement coming "
                    "back around wearing a program's name."
                    if c["agrees"]
                    else f" {c['source'].split(' · ')[0]} disagrees by "
                    f"{c['off']:.3g} {self.unit}, and it was fitted to {what}: a program that "
                    "cannot reproduce what it was tuned on is worth looking at."
                )
            if mine:
                said += (
                    " The same solver, run again on a finer grid, lands on the same number"
                    if mine[0]["agrees"]
                    else " The same solver on a finer grid moves by more than its own error range"
                ) + ", which is about the arithmetic settling and not about anything being right."
            if not soft:
                return said

            agree = [c for c in soft if c["agrees"]]
            if agree:
                return said + (
                    " Another program got the same number ("
                    + agree[0]["source"].split(" · ")[0]
                    + "), which is worth something and is not the world agreeing."
                )
            return said + (
                " Another program got a different number ("
                + soft[0]["source"].split(" · ")[0]
                + f", apart by {soft[0]['off']:.3g} {self.unit}), so the number is not settled."
            )

        calibrated = any(c["agrees"] for rows in compared.values() for c in _hard(rows))
        verdicts = []
        for row in ranking:
            name = row["name"]
            rows = compared[name]
            agrees = [c for c in _hard(rows) if c["agrees"]]
            differs = [c for c in _hard(rows) if not c["agrees"]]
            exact = _exact(rows)
            also = _also(rows)
            if differs:
                status, why = (
                    "disagrees with what is known",
                    f"it is {differs[0]['off']:.3g} {self.unit} away from the {differs[0]['kind']} "
                    f"value, more than the {differs[0]['room']:.3g} both error ranges leave. "
                    "Either the bench or the reference is wrong; this is worth looking at, and it "
                    "is not a finding." + also,
                )
            elif agrees:
                status, why = (
                    "known",
                    f"it matches a {agrees[0]['kind']} value inside both error ranges, so it says "
                    "the method works, not that anything new was found." + also,
                )
            elif [c for c in exact if not c["agrees"]]:
                wrong = [c for c in exact if not c["agrees"]][0]
                status, why = (
                    "misses the closed form",
                    f"it is {wrong['off']:.3g} {self.unit} away from "
                    f"{wrong['cite'].get('locators', {}).get('theory', 'the theory')}, more than "
                    f"the {wrong['room']:.3g} both error ranges leave. The solver is not solving "
                    "what it claims to solve, or the formula does not hold here; either way it is "
                    "a question about the method, not about the world." + also,
                )
            elif exact:
                status, why = (
                    "right for the model",
                    "it matches "
                    + exact[0]["cite"].get("locators", {}).get("theory", "the closed form")
                    + " inside both error ranges, so the solver solves what it claims to solve. "
                    "A formula is exact about its model and silent about the world, so nothing "
                    "here says the model is true of anything." + also,
                )
            elif not row["independent"]:
                status, why = (
                    "not a candidate",
                    "both numbers rest on the same model, or no model was named for them, so a "
                    "mistake in it would show up twice and look like agreement." + also,
                )
            elif row["agreed"] is False:
                status, why = (
                    "not a candidate",
                    "the two methods did not agree on it, so the number itself is not settled."
                    + also,
                )
            elif name != lead["name"]:
                status, why = (
                    "no reference",
                    "nothing published or measured was given for it, and it does not lead the "
                    "field, so there is nothing to claim." + also,
                )
            elif not clear:
                status, why = (
                    "not a candidate",
                    "it leads, but by no more than the error ranges allow." + also,
                )
            elif not calibrated:
                status, why = (
                    "not a candidate",
                    "it leads and the methods agree, but no variant of this run was held against "
                    "a published or measured value, so the method was never shown to work here."
                    + also,
                )
            else:
                status, why = (
                    "candidate",
                    "it leads by more than the error ranges, the two methods agree on it, nothing "
                    "published or measured was there to hold it against, and other variants of "
                    "this same run did match their references. A candidate, to be measured."
                    + also,
                )
            verdicts.append({**row, "status": status, "why": why, "compared": rows})

        candidates = [v["name"] for v in verdicts if v["status"] == "candidate"]
        disagreements = [v["name"] for v in verdicts if v["status"] == "disagrees with what is known"]
        # A number that misses its own closed form is a question about the method, kept apart
        # from one that disagrees with the world: the first is ours to fix, the second is not.
        off_theory = [v["name"] for v in verdicts if v["status"] == "misses the closed form"]
        result = {
            "id": self.id,
            "question": self.question,
            "hypothesis": self.hypothesis,
            "expect": self.expect,
            "supported": supported,
            "field": self.field,
            "measures": self.measures,
            "unit": self.unit,
            "best": self.best,
            "leader": lead["name"],
            "clear_lead": bool(clear),
            "gap": None if runner is None else gap,
            "room": None if runner is None else room,
            "calibrated": bool(calibrated),
            "independent": not same,
            "evidence": [t.provenance() for t in self.files.values()],
            "candidates": candidates,
            "disagreements": disagreements,
            "off_theory": off_theory,
            "variants": verdicts,
            # Enough to run the very same experiment again.
            "repeat": {
                "recipe": self.recipe,
                "variants": {v.name: v.params for v in self.variants},
                "measures": self.measures,
                "unit": self.unit,
                "best": self.best,
            },
        }
        self.bench.extras.setdefault("experiments", {"items": []})["items"].append(result)
        self._view(result)
        return result

    def _view(self, result: dict) -> None:
        """The same thing to look at: a ranking with error bars, under the question itself."""
        view: dict[str, Any] = {
            "type": "ranking",
            "question": self.question,
            "hypothesis": self.hypothesis,
            "supported": result["supported"],
            "measures": self.measures,
            "unit": self.unit,
            "best": self.best,
            "independent": not any(not v.independent for v in self.variants if v.value is not None),
            "files": [
                {"file": t.name, "rows": len(t.rows), "sha256": t.digest[:16], "source": (t.source.text if t.source else "")}
                for t in self.files.values()
            ],
            "rows": [
                {
                    "name": v["name"],
                    "value": v["value"],
                    "err": v["err"],
                    "status": v["status"],
                    "why": v["why"],
                    "models": v["models"],
                    "independent": v["independent"],
                    "methods": v["methods"],
                    "refs": [
                        {
                            "kind": c["kind"],
                            "value": c["value"],
                            "err": c["err"],
                            "agrees": c["agrees"],
                            "source": c["source"],
                            "cite": c.get("cite"),
                        }
                        for c in v["compared"]
                    ],
                    "check": f"{self.id}_{''.join(ch if ch.isalnum() else '_' for ch in v['name'].lower())}_value",
                }
                for v in result["variants"]
            ],
        }
        self.bench.extras.setdefault("data", {"items": []})["items"].append(
            {
                "id": self.id,
                "title": self.question,
                "description": self.description or f"Guess: {self.hypothesis}",
                "views": [view],
            }
        )
