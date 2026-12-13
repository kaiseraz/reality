"""
Missions: the story of a piece of work, told as it happened: the plan, each step as it was
worked, the checks it produced, and the result. A claim names the check that backs it; a claim
with none is shown as reported, not checked.

    m = Mission(bench, "Cool the sensor pod", goal="Keep the junction under 85 °C at 15 W", who="Thermal bot")
    m.plan(["Heat sink geometry", "Fin efficiency", "Warm-up", "Fan"])
    m.start(0); ...; m.finish(0, "Heat sink: 11 fins, 64 g", checks=["hs_mass"])
    m.claim("Junction 59 °C at 15 W", check="tj")
    m.claim("Fan below 25 dB(A)")                  # from a datasheet: reported, not checked
    m.result("Fits, 26 K of margin")
    m.build()

With live=bench.live(...), every start, note, finish and claim goes to the live feed as well, and
the mission as it stands goes into every publish.
"""

from __future__ import annotations

import time


def _check_id(c) -> str:
    """A check id, or a label (Annotation) whose check is ann_<id>."""
    if hasattr(c, "label") and hasattr(c, "id"):
        return f"ann_{c.id}"
    return str(c)


class Mission:
    def __init__(self, bench, title: str, *, goal: str = "", who: str = "Bot", live=None):
        self.bench, self.title, self.goal, self.who, self.live = bench, title, goal, who, live
        self.steps: list[dict] = []
        self.claims: list[dict] = []
        self.summary = ""
        self.t0 = time.time()

    def _now(self):
        return round(time.time() - self.t0, 2)

    def _say(self, text, kind="step"):
        self.build()
        if self.live is not None:
            self.live.say(text, kind)

    def plan(self, titles: list[str]):
        """The plan: the steps, in order, all open."""
        if self.steps:
            raise ValueError("The plan is set once; add a step with add_step().")
        for t in titles:
            self.add_step(t)
        self._say("Plan: " + " → ".join(titles), "step")
        return self

    def add_step(self, title: str) -> int:
        self.steps.append({"title": title, "state": "open", "start": None, "end": None, "result": "",
                           "notes": [], "checks": [], "refs": [], "plot": None})
        return len(self.steps) - 1

    def _step(self, i):
        if not 0 <= i < len(self.steps):
            raise ValueError(f"No step {i}; the plan has {len(self.steps)}.")
        return self.steps[i]

    def start(self, i: int):
        s = self._step(i)
        s["state"], s["start"] = "working", self._now()
        self._say(f"Step {i + 1}: {s['title']}")
        return self

    def note(self, i: int, text: str):
        """What the bot did or saw during step i (its own words, shown as such)."""
        self._step(i)["notes"].append({"t": self._now(), "text": text})
        self._say(text)
        return self

    def finish(self, i: int, result: str = "", *, checks: list[str] | None = None, refs: list[str] | None = None,
               plot: dict | None = None):
        """Step i is done: what came of it, the checks that back it, the parts it made, a curve to show."""
        s = self._step(i)
        if s["start"] is None:
            s["start"] = self._now()
        s.update(state="done", end=self._now(), result=result)
        s["checks"] += [_check_id(c) for c in checks or []]
        s["refs"] += refs or []
        if plot is not None:
            for k in ("x", "y"):
                if k not in plot:
                    raise ValueError(f'A step plot needs "{k}".')
            s["plot"] = {**plot, "x": [float(v) for v in plot["x"]], "y": [float(v) for v in plot["y"]]}
        self._say(f"Done: {s['title']}" + (f" — {result}" if result else ""), "check" if checks else "step")
        return self

    def fail(self, i: int, reason: str):
        s = self._step(i)
        s.update(state="failed", end=self._now(), result=reason)
        self._say(f"Failed: {s['title']} — {reason}", "error")
        return self

    def claim(self, text: str, check: str | None = None):
        """A statement in the result. With a check it counts as that check says; without, it is reported only."""
        self.claims.append({"text": text, "check": _check_id(check) if check is not None else None})
        self._say(text + ("" if check else " (reported, not checked)"), "step")
        return self

    def result(self, summary: str):
        self.summary = summary
        self.build()
        return self

    def build(self) -> dict:
        ids = {i for s in self.steps for i in s["checks"]} | {c["check"] for c in self.claims if c["check"]}
        data = {"title": self.title, "goal": self.goal, "who": self.who, "summary": self.summary,
                "steps": self.steps, "claims": self.claims, "duration": self._now(), "checks": sorted(ids)}
        self.bench.extras["mission"] = data
        return data
