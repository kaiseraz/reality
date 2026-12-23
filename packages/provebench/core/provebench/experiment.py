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
from typing import Any

import numpy as np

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


class Variant:
    """One of the things the experiment compares."""

    def __init__(self, exp: "Experiment", name: str, params: dict, note: str = ""):
        self.exp, self.name, self.params, self.note = exp, name, dict(params or {}), note
        self.value: float | None = None
        self.second: float | None = None
        self.err: float = 0.0
        self.stated_err: float = 0.0
        self.methods: tuple[str, str] = ("", "")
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

    def literature(self, value: float, *, err: float = 0.0, source: str) -> None:
        """A published value for this very quantity. The source is written down, or there is none."""
        if not str(source).strip():
            raise ValueError("A published value needs its source written out.")
        self.refs.append(
            {"kind": "literature", "value": float(value), "err": abs(float(err)), "source": str(source)}
        )

    def measured(self, values, *, source: str, err: float = 0.0) -> None:
        """
        Measured data for this variant: the points themselves, not a number somebody rounded. Their
        mean and spread are taken two ways, and the spread of the measurement joins the error range.
        """
        if not str(source).strip():
            raise ValueError("Measured data needs its source written out.")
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
                "source": str(source),
                "n": int(v.size),
                "sd": sd_w,
                "values": v.round(8).tolist(),
            }
        )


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

    def variant(self, name: str, params: dict | None = None, note: str = "") -> Variant:
        if any(v.name == name for v in self.variants):
            raise ValueError(f'There is already a variant "{name}".')
        v = Variant(self, name, params or {}, note)
        self.variants.append(v)
        return v

    # -- what the numbers say -------------------------------------------------------------------

    def _against_references(self, v: Variant) -> list[dict]:
        """Each published or measured value against what the bench computed, error ranges and all."""
        out = []
        for i, ref in enumerate(v.refs):
            room = v.err + ref["err"]
            off = abs(v.value - ref["value"])
            ok = off <= room
            word = "published" if ref["kind"] == "literature" else "measured"
            self.bench.note_check(
                f"{v.id}_vs_{ref['kind']}_{i}",
                f"{self.measures} of {v.name} against the {word} value",
                ok,
                f"the bench's own number against a {word} one, inside both error ranges",
                f"bench {v.value:.6g} ± {v.err:.3g} {self.unit} · {word} {ref['value']:.6g} "
                f"± {ref['err']:.3g} {self.unit} · apart by {off:.3g}, room {room:.3g} · "
                f"source: {ref['source']}",
            )
            out.append({**ref, "off": off, "room": room, "agrees": ok})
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
        calibrated = any(c["agrees"] for rows in compared.values() for c in rows)
        verdicts = []
        for row in ranking:
            name = row["name"]
            rows = compared[name]
            agrees = [c for c in rows if c["agrees"]]
            differs = [c for c in rows if not c["agrees"]]
            if differs:
                status, why = (
                    "disagrees with what is known",
                    f"it is {differs[0]['off']:.3g} {self.unit} away from the {differs[0]['kind']} "
                    f"value, more than the {differs[0]['room']:.3g} both error ranges leave. "
                    "Either the bench or the reference is wrong; this is worth looking at, and it "
                    "is not a finding.",
                )
            elif agrees:
                status, why = (
                    "known",
                    f"it matches a {agrees[0]['kind']} value inside both error ranges, so it says "
                    "the method works, not that anything new was found.",
                )
            elif row["agreed"] is False:
                status, why = (
                    "not a candidate",
                    "the two methods did not agree on it, so the number itself is not settled.",
                )
            elif name != lead["name"]:
                status, why = (
                    "no reference",
                    "nothing published or measured was given for it, and it does not lead the "
                    "field, so there is nothing to claim.",
                )
            elif not clear:
                status, why = (
                    "not a candidate",
                    "it leads, but by no more than the error ranges allow.",
                )
            elif not calibrated:
                status, why = (
                    "not a candidate",
                    "it leads and the methods agree, but no variant of this run was held against "
                    "a published or measured value, so the method was never shown to work here.",
                )
            else:
                status, why = (
                    "candidate",
                    "it leads by more than the error ranges, the two methods agree on it, nothing "
                    "published or measured was there to hold it against, and other variants of "
                    "this same run did match their references. A candidate, to be measured.",
                )
            verdicts.append({**row, "status": status, "why": why, "compared": rows})

        candidates = [v["name"] for v in verdicts if v["status"] == "candidate"]
        disagreements = [v["name"] for v in verdicts if v["status"] == "disagrees with what is known"]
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
            "candidates": candidates,
            "disagreements": disagreements,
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
            "rows": [
                {
                    "name": v["name"],
                    "value": v["value"],
                    "err": v["err"],
                    "status": v["status"],
                    "why": v["why"],
                    "refs": [
                        {
                            "kind": c["kind"],
                            "value": c["value"],
                            "err": c["err"],
                            "agrees": c["agrees"],
                            "source": c["source"],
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
