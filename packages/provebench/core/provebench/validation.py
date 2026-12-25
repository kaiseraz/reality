"""The page that says how well the bench's own numbers hold up.

Every house that sells simulation publishes a validation page: the case, the measurement it
was held against, the source of that measurement, and how far apart the two are. It is written
by hand, once, for the solver as a whole, and it says nothing about the run somebody did
yesterday.

Every run on this bench already carries all of it. Each variant was measured twice, each
reference came in with a year and a fundstelle or was refused, and the comparison kept what it
found: how far off, how much room the error ranges leave, whether that is agreement. This module
only reads those runs and lays them out, so the page is a report of what happened rather than a
claim about what the bench can do.

Two rules it keeps, because the bench keeps them:

* A number out of a program is not the world. Another program agreeing is worth something, and
  it is counted apart from measurements and published values; it never makes a case pass.
* A source that cannot be looked up does not count. It stays on the page, named, with the reason
  it was left out of the numbers.
"""

from __future__ import annotations

from datetime import datetime, timezone
from html import escape
from typing import Any, Iterable, Sequence

from .evidence import ANALYTIC_OF, COMPUTED_OF, LOCATORS, MEASURED_OF
from .experiment import same_program

#: What each kind of reference is worth in a sentence. Nothing here says "validated".
WORTH = {
    "literature": "published",
    "measurement": "measured",
    "experiment": "measured",
    "analytic": "closed form",
    "computation": "computed elsewhere",
}

#: The kinds that are the world. A computation is not among them, however good the program is.
HARD = ("literature", "measurement", "experiment")

FORMAT = "provebench.validation/1"


def _num(value: Any) -> float | None:
    """The number, or nothing. A missing value is not a zero."""
    if isinstance(value, bool) or value is None:
        return None
    try:
        got = float(value)
    except (TypeError, ValueError):
        return None
    return got if got == got else None  # a nan is not a number either


def missing_of(cite: dict[str, Any]) -> list[str]:
    """What a source would still have to say before anybody could go and look it up."""
    kind = str(cite.get("kind") or "literature")
    locators = {k: v for k, v in (cite.get("locators") or {}).items() if str(v).strip()}
    if kind == "computation":
        return [k for k in COMPUTED_OF if k not in locators]
    if kind == "analytic":
        return [k for k in ANALYTIC_OF if k not in locators]
    if kind in ("measurement", "experiment"):
        return [] if any(k in locators for k in MEASURED_OF) else [" or ".join(MEASURED_OF)]
    gaps: list[str] = []
    if not cite.get("year"):
        gaps.append("year")
    if not any(k in locators for k in LOCATORS):
        gaps.append(" or ".join(LOCATORS))
    return gaps


def case_of(item: dict[str, Any], variant: dict[str, Any], ref: dict[str, Any]) -> dict[str, Any]:
    """One row of the page: this variant, held against this one reference."""
    cite = dict(ref.get("cite") or {})
    kind = str(ref.get("kind") or cite.get("kind") or "literature")
    value, err = _num(variant.get("value")), _num(variant.get("err"))
    against, against_err = _num(ref.get("value")), _num(ref.get("err"))
    off, room = _num(ref.get("off")), _num(ref.get("room"))
    if off is None and value is not None and against is not None:
        off = abs(value - against)
    if room is None and err is not None and against_err is not None:
        room = err + against_err
    gaps = missing_of(cite)
    # Worked out here rather than taken from the run, so that runs saved before the bench could
    # tell the difference are read correctly too.
    # A program fitted to the very number it is held against is not a second opinion either: its
    # agreement is the measurement coming back around. The page says so and scores nothing for it.
    tuned = str((cite.get("locators") or {}).get("fitted_to", "")).strip()
    mine = kind == "computation" and any(
        same_program(str(m), str((cite.get("locators") or {}).get("program", "")))
        for m in (variant.get("models") or [])[:1] or [variant.get("model_a") or ""]
    )
    # The percentage is of the reference, because that is the number the world holds.
    share = None if not against or off is None else off / abs(against) * 100
    return {
        "variant": str(variant.get("name") or ""),
        "kind": kind,
        "worth": (
            "the same solver"
            if mine
            else "fitted to this number" if tuned else WORTH.get(kind, kind)
        ),
        "world": kind in HARD,
        # A solver run again on a finer grid is not a second opinion: it says the arithmetic has
        # settled. Counting it as another program would flatter the page, so it is its own line.
        "same_program": bool(ref.get("same_program")) or mine,
        "fitted_to": tuned,
        # A closed form is exact about a model and silent about the world: its own tier, between
        # a measurement and another program's number.
        "exact": kind == "analytic",
        "value": value,
        "err": err,
        "against": against,
        "against_err": against_err,
        "off": off,
        "room": room,
        "percent": share,
        "agrees": bool(ref.get("agrees")) if "agrees" in ref else None,
        "source": str(ref.get("source") or cite.get("text") or ""),
        "year": cite.get("year"),
        "locators": {k: str(v) for k, v in (cite.get("locators") or {}).items() if str(v).strip()},
        "complete": not gaps,
        "missing": gaps,
        "methods": list(variant.get("methods") or []),
        "models": list(variant.get("models") or []),
        "independent": bool(variant.get("independent")),
        "status": str(variant.get("status") or ""),
        "measures": str(item.get("measures") or ""),
        "unit": str(item.get("unit") or ""),
    }


def cases_of(scene: dict[str, Any]) -> list[dict[str, Any]]:
    """Every comparison in one saved run, in the order the run made them."""
    items = ((scene.get("experiments") or {}).get("items")) or []
    out: list[dict[str, Any]] = []
    for item in items:
        for variant in item.get("variants") or []:
            for ref in variant.get("compared") or variant.get("refs") or []:
                out.append(case_of(item, variant, ref))
    return out


def files_of(scene: dict[str, Any]) -> list[dict[str, Any]]:
    """The files the run read, with the digest it read them at."""
    items = ((scene.get("experiments") or {}).get("items")) or []
    seen: dict[str, dict[str, Any]] = {}
    for item in items:
        for got in item.get("evidence") or []:
            name = str(got.get("file") or "")
            if name and name not in seen:
                seen[name] = {
                    "file": name,
                    "sha256": str(got.get("sha256") or ""),
                    "bytes": got.get("bytes"),
                    "rows": got.get("rows"),
                    "source": str((got.get("source") or {}).get("text") or ""),
                }
    return list(seen.values())


def run_of(scene: dict[str, Any], run: str = "") -> dict[str, Any]:
    """One run as the page shows it: what was asked, and every comparison it made."""
    items = ((scene.get("experiments") or {}).get("items")) or []
    first = items[0] if items else {}
    return {
        "run": run,
        "title": str(scene.get("title") or ""),
        "question": str(first.get("question") or ""),
        "hypothesis": str(first.get("hypothesis") or ""),
        "field": str(first.get("field") or ""),
        "measures": str(first.get("measures") or ""),
        "unit": str(first.get("unit") or ""),
        "leader": str(first.get("leader") or ""),
        "calibrated": bool(first.get("calibrated")),
        "independent": bool(first.get("independent")),
        "created": str(scene.get("created") or ""),
        "generator": str(scene.get("generator") or ""),
        "cases": cases_of(scene),
        "files": files_of(scene),
    }


def wanted_of(runs: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """What the bench is missing, in the form somebody could go and fetch.

    A page that only reports what it has is a brochure. This is the other half: for every
    question where nothing but Reality's own program has spoken, the bench writes out what a
    second opinion would have to be — the quantity, what it must not have been tuned on, and a
    case it would have to get right first. Nobody is named. Which program can do it is not the
    bench's business, and a program that answers this is still a stranger until it passes.
    """
    want: dict[str, dict[str, Any]] = {}
    answered: set[str] = set()
    for run in runs:
        cases = run["cases"]
        if not cases:
            continue
        key = run["measures"] or run["question"]
        # One run having found a second program answers the question for every run that asks it:
        # the bench is missing a program, not a line on a page.
        if any(
            not c["world"]
            and not c["same_program"]
            and not c["fitted_to"]
            and not c["exact"]
            and c["complete"]
            for c in cases
        ):
            answered.add(key)
            continue
        if key in want:
            continue
        tuned = [c for c in cases if c["fitted_to"] and not c["same_program"]]
        known = next((c for c in cases if c["world"] and c["complete"]), None)
        want[key] = {
            "quantity": run["measures"],
            "unit": run["unit"],
            "question": run["question"],
            "why": (
                "every program that spoke here was fitted to the number it is held against"
                if tuned
                else "nothing but the program that computed it has spoken about this number"
            ),
            "not_fitted_to": (tuned[0]["fitted_to"] if tuned else ""),
            "proof": (
                {
                    "case": known["variant"],
                    "expect": known["against"],
                    "unit": run["unit"],
                    "source": known["source"],
                }
                if known
                else None
            ),
        }
    return [w for k, w in want.items() if k not in answered]


def _headline(cases: Sequence[dict[str, Any]]) -> dict[str, Any]:
    """The numbers at the top: counted, never claimed."""
    world = [c for c in cases if c["world"] and c["complete"]]
    agree = [c for c in world if c["agrees"]]
    exact = [c for c in cases if c["exact"] and c["complete"]]
    settled = [c for c in cases if c["same_program"] and c["complete"]]
    tuned = [c for c in cases if c["fitted_to"] and not c["same_program"] and c["complete"]]
    elsewhere = [
        c
        for c in cases
        if not c["world"]
        and not c["exact"]
        and not c["same_program"]
        and not c["fitted_to"]
        and c["complete"]
    ]
    incomplete = [c for c in cases if not c["complete"]]
    widest = max(
        (c for c in world if c["percent"] is not None),
        key=lambda c: c["percent"],
        default=None,
    )
    return {
        "cases": len(cases),
        "against_world": len(world),
        "agree": len(agree),
        "against_theory": len(exact),
        "theory_agree": len([c for c in exact if c["agrees"]]),
        "fitted": len(tuned),
        "self_convergence": len(settled),
        "settled": len([c for c in settled if c["agrees"]]),
        "elsewhere": len(elsewhere),
        "elsewhere_agree": len([c for c in elsewhere if c["agrees"]]),
        "incomplete": len(incomplete),
        "widest": None if widest is None else round(widest["percent"], 3),
        "widest_on": "" if widest is None else widest["variant"],
        "widest_against": "" if widest is None else widest["source"].split(" · ")[0],
    }


def _many(word: str, count: int) -> str:
    """The plural of a counted thing, so a page about one run does not read like a template."""
    return word if count == 1 else word + "s"


def _holds(count: int) -> str:
    return "holds" if count == 1 else "hold"


def _verdict(head: dict[str, Any]) -> str:
    """
    The page in a few sentences, in the words the bench is allowed to use.

    Each tier gets its own sentence and none of them stands in for another: the world first,
    then what a closed form is worth, then a solver agreeing with itself, then another program.
    """
    if head["against_world"]:
        said = (
            f"{head['agree']} of {head['against_world']} comparisons against a measured or "
            "published value land inside both error ranges"
        )
        if head["widest"] is not None:
            said += (
                f", and the widest gap is {head['widest']:.2f}% on {head['widest_on']}, "
                f"against {head['widest_against']}"
            )
        said += "."
    else:
        said = (
            "Nothing on this page was held against a measurement or a published value, so none "
            "of it says the bench is right about the world."
        )
    if head["against_theory"]:
        said += (
            f" {head['theory_agree']} of {head['against_theory']} "
            f"{_many('comparison', head['against_theory'])} against a closed form "
            f"{_holds(head['against_theory'])}, which says a solver solves what it claims to "
            "solve and nothing about the world."
        )
    if head["self_convergence"]:
        said += (
            f" {head['settled']} of {head['self_convergence']} "
            f"{_many('number', head['self_convergence'])} "
            f"{'stay' if head['self_convergence'] > 1 else 'stays'} put when its own solver is "
            "run again on a finer grid, which is the arithmetic settling and not a second "
            "opinion."
        )
    if head["fitted"]:
        plural = head["fitted"] > 1
        said += (
            f" {head['fitted']} {'comparisons are' if plural else 'comparison is'} against a "
            "program that was fitted to the very number it is held against, and "
            f"{'they are' if plural else 'it is'} counted for nothing: a fit agreeing with what "
            "it was fitted to is not a second opinion."
        )
    if head["elsewhere"]:
        said += (
            f" {head['elsewhere_agree']} of {head['elsewhere']} "
            f"{_many('comparison', head['elsewhere'])} against a second program "
            f"{_holds(head['elsewhere'])}, which is worth something and is not the world "
            "agreeing."
        )
    return said


def report(scenes: Iterable[tuple[str, dict[str, Any]]], *, title: str = "Validation") -> dict:
    """The whole page as data: the runs, their cases, and what the numbers add up to."""
    runs = [run_of(scene, run) for run, scene in scenes]
    cases = [c for r in runs for c in r["cases"]]
    head = _headline(cases)
    wanted = wanted_of(runs)
    notes: list[str] = []
    if head["incomplete"]:
        notes.append(
            f"{head['incomplete']} comparison(s) are shown but left out of the numbers, because "
            "the source does not say enough for anybody to look it up."
        )
    if not any(r["independent"] for r in runs):
        notes.append("No run here measured its variants with two independent methods.")
    return {
        "format": FORMAT,
        "title": title,
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "generator": next((r["generator"] for r in runs if r["generator"]), "provebench"),
        "headline": head,
        "verdict": _verdict(head),
        "runs": runs,
        "wanted": wanted,
        "notes": notes,
    }


CSS = """
:root { color-scheme: light }
* { box-sizing: border-box }
body { margin: 0; background: #fff; color: #11161c;
  font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, system-ui, sans-serif;
  -webkit-font-smoothing: antialiased }
main { max-width: 1040px; margin: 0 auto; padding: 56px 28px 96px }
h1 { font-size: 30px; letter-spacing: -0.02em; margin: 0 0 6px; font-weight: 600 }
h2 { font-size: 19px; letter-spacing: -0.01em; margin: 44px 0 4px; font-weight: 600 }
p { margin: 8px 0 }
.lede { font-size: 17px; color: #39414b; max-width: 72ch; margin: 0 0 28px }
.meta { font-size: 12.5px; color: #78828d; letter-spacing: 0.01em }
.stats { display: flex; flex-wrap: wrap; gap: 30px; padding: 20px 0 22px;
  border-top: 1px solid #e6e9ed; border-bottom: 1px solid #e6e9ed; margin: 4px 0 26px }
.stat b { display: block; font-size: 27px; font-weight: 600; letter-spacing: -0.02em }
.stat span { font-size: 12px; color: #78828d; text-transform: uppercase; letter-spacing: 0.07em }
.verdict { font-size: 16px; max-width: 76ch; margin: 0 0 8px }
.note { font-size: 13.5px; color: #8a5a12; background: #fdf8ef; border: 1px solid #f0e3c8;
  border-radius: 7px; padding: 9px 12px; margin: 10px 0; max-width: 76ch }
table { border-collapse: collapse; width: 100%; margin: 14px 0 6px; font-size: 13.5px }
th { text-align: left; font-weight: 600; font-size: 11.5px; text-transform: uppercase;
  letter-spacing: 0.07em; color: #78828d; padding: 0 10px 7px 0; border-bottom: 1px solid #e6e9ed }
td { padding: 9px 10px 9px 0; border-bottom: 1px solid #f1f3f5; vertical-align: top }
td.n, th.n { text-align: right; padding-right: 16px; font-variant-numeric: tabular-nums }
.tag { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.07em; font-weight: 600;
  padding: 2px 7px; border-radius: 999px; border: 1px solid; white-space: nowrap }
.tag.world { color: #185c3a; border-color: #bfe0cd; background: #f1f9f4 }
.tag.fitted { color: #8a6d3b; border-color: #e8ddc4; background: #fdfaf2 }
.tag.self { color: #5c5a52; border-color: #ddd9cf; background: #faf9f5 }
.tag.exact { color: #1f4f78; border-color: #c6d9e8; background: #f2f7fb }
.tag.elsewhere { color: #4b4687; border-color: #d2cfea; background: #f5f4fb }
.yes { color: #185c3a } .no { color: #9b2226; font-weight: 600 }
.src { color: #5a636d; font-size: 12.5px; max-width: 46ch }
.q { font-size: 15px; color: #39414b; max-width: 76ch; margin: 2px 0 2px }
.rules { margin: 10px 0 0; padding: 0; list-style: none; font-size: 13.5px; color: #39414b }
.rules li { padding: 5px 0 5px 16px; text-indent: -16px }
.rules li:before { content: "— "; color: #a4adb6 }
code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; color: #5a636d;
  word-break: break-all }
footer { margin-top: 52px; padding-top: 20px; border-top: 1px solid #e6e9ed; font-size: 13px;
  color: #78828d }
@media print { main { padding: 0 } .stats { break-inside: avoid } table { break-inside: auto }
  tr { break-inside: avoid } }
"""


def digits_for(errs: Iterable[float | None], fallback: int = 4) -> int:
    """How many decimals a column should carry: enough for two digits of its smallest error.

    One number per column, not per cell. A table whose rows each pick their own precision reads
    as though the numbers came from different places, and here they did not. Two digits of the
    error is what everybody quotes an error to, and more would be pretending.
    """
    smallest = min((e for e in errs if e), default=None)
    if not smallest:
        return fallback
    return max(0, min(6, 1 - int(f"{smallest:e}".split("e")[1])))


def _fig(
    value: float | None, err: float | None = None, unit: str = "", digits: int = 4
) -> str:
    """A number the way the page prints it."""
    if value is None:
        return "—"
    text = f"{value:.{digits}f}"
    if err is not None:
        text += f" ± {err:.{digits}f}"
    return f"{text} {unit}".strip()


def _rows(cases: Sequence[dict[str, Any]], unit: str) -> str:
    digits = digits_for([c["err"] for c in cases] + [c["against_err"] for c in cases])
    out = []
    for c in cases:
        tag = (
            "world"
            if c["world"]
            else (
                "exact"
                if c["exact"]
                else (
                    "self"
                    if c["same_program"]
                    else "fitted" if c["fitted_to"] else "elsewhere"
                )
            )
        )
        if c["agrees"] is None:
            mark = '<span class="meta">not judged</span>'
        elif c["agrees"]:
            mark = '<span class="yes">inside both ranges</span>'
        else:
            mark = '<span class="no">outside both ranges</span>'
        if not c["complete"]:
            mark = f'<span class="meta">left out: no {escape(", ".join(c["missing"]))}</span>'
        share = "—" if c["percent"] is None else f"{c['percent']:.2f}%"
        out.append(
            "<tr>"
            f'<td>{escape(c["variant"])}</td>'
            f'<td><span class="tag {tag}">{escape(c["worth"])}</span></td>'
            f'<td class="n">{escape(_fig(c["value"], c["err"], digits=digits))}</td>'
            f'<td class="n">{escape(_fig(c["against"], c["against_err"], digits=digits))}</td>'
            f'<td class="n">{escape(_fig(c["off"], digits=digits))}</td>'
            f'<td class="n">{escape(_fig(c["room"], digits=digits))}</td>'
            f'<td class="n">{share}</td>'
            f"<td>{mark}</td>"
            f'<td class="src">{escape(c["source"])}</td>'
            "</tr>"
        )
    head = (
        "<tr><th>Variant</th><th>Reference</th>"
        f'<th class="n">Computed, {escape(unit or "unit")}</th>'
        f'<th class="n">Reference</th><th class="n">Off by</th>'
        '<th class="n">Both ranges</th><th class="n">Of the reference</th>'
        "<th>Verdict</th><th>Source</th></tr>"
    )
    return f"<table>{head}{''.join(out)}</table>"


def html_of(data: dict[str, Any]) -> str:
    """The page itself: one file, no scripts, prints as it stands."""
    head = data["headline"]
    widest = "—" if head["widest"] is None else f"{head['widest']:.2f}%"
    parts = [
        "<!DOCTYPE html>",
        '<html lang="en"><head><meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        f"<title>{escape(data['title'])} · Provebench</title>",
        f"<style>{CSS}</style></head><body><main>",
        f"<h1>{escape(data['title'])}</h1>",
        '<p class="lede">Every comparison the bench has made between a number it computed and a '
        "number somebody else published, measured, or computed with another program. This page is "
        "read out of the runs themselves; nothing on it was written by hand.</p>",
        '<div class="stats">',
        f'<div class="stat"><b>{head["cases"]}</b><span>comparisons</span></div>',
        f'<div class="stat"><b>{head["agree"]} / {head["against_world"]}</b>'
        "<span>inside both ranges, against the world</span></div>",
        # A tier nobody has run yet is left off rather than shown as a nought: the page counts
        # what the bench did, and an empty line would read as a score.
        *(
            [
                f'<div class="stat"><b>{head["theory_agree"]} / {head["against_theory"]}</b>'
                "<span>against a closed form</span></div>"
            ]
            if head["against_theory"]
            else []
        ),
        *(
            [
                f'<div class="stat"><b>{head["settled"]} / {head["self_convergence"]}</b>'
                "<span>settled on a finer grid</span></div>"
            ]
            if head["self_convergence"]
            else []
        ),
        *(
            [
                f'<div class="stat"><b>{head["fitted"]}</b>'
                "<span>fitted to the number, counted for nothing</span></div>"
            ]
            if head["fitted"]
            else []
        ),
        *(
            [
                f'<div class="stat"><b>{head["elsewhere_agree"]} / {head["elsewhere"]}</b>'
                "<span>against another program</span></div>"
            ]
            if head["elsewhere"]
            else []
        ),
        f'<div class="stat"><b>{widest}</b><span>widest gap</span></div>',
        "</div>",
        f'<p class="verdict">{escape(data["verdict"])}</p>',
    ]
    for note in data["notes"]:
        parts.append(f'<p class="note">{escape(note)}</p>')
    # What is missing, written as an order anybody could fill. A page that lists only its own
    # strengths is advertising; this is the bench saying out loud where it cannot yet be held.
    if data.get("wanted"):
        parts.append("<h2>What this bench is still missing</h2>")
        parts.append(
            '<p class="q">No program is named here. Whoever can compute these has to get the '
            "stated case right first, and is a stranger until then.</p>"
        )
        parts.append("<ul class=\"rules\">")
        for want in data["wanted"]:
            said = f"A second program for {want['quantity'] or want['question']}"
            if want["unit"]:
                said += f" (in {want['unit']})"
            said += f" — {want['why']}"
            if want["not_fitted_to"]:
                said += f", and it must not be fitted to {want['not_fitted_to']}"
            proof = want.get("proof")
            if proof and proof["expect"] is not None:
                said += (
                    f". It would have to get {proof['case']} right first: "
                    f"{proof['expect']:.6g} {proof['unit']}".rstrip()
                    + f", from {proof['source']}"
                )
            parts.append(f"<li>{escape(said)}.</li>")
        parts.append("</ul>")
    for run in data["runs"]:
        parts.append(f"<h2>{escape(run['title'] or run['question'] or 'A run')}</h2>")
        if run["question"] and run["question"] != run["title"]:
            parts.append(f'<p class="q">{escape(run["question"])}</p>')
        if run["hypothesis"]:
            parts.append(f'<p class="meta">Guess before the run: {escape(run["hypothesis"])}</p>')
        bits = [b for b in (run["field"], run["measures"], run["created"]) if b]
        parts.append(f'<p class="meta">{escape(" · ".join(bits))}</p>')
        parts.append(_rows(run["cases"], run["unit"]))
        if run["files"]:
            parts.append('<p class="meta">Read from:</p><ul class="rules">')
            for got in run["files"]:
                digest = got["sha256"][:16]
                parts.append(
                    f'<li>{escape(got["file"])} — {got["rows"]} rows, {got["bytes"]} bytes, '
                    f"<code>sha256 {escape(digest)}…</code><br>{escape(got['source'])}</li>"
                )
            parts.append("</ul>")
    parts += [
        "<h2>How this page is made</h2>",
        '<ul class="rules">',
        "<li>Every value was measured twice, by two methods that share no code, and the run says "
        "whether those two methods are really independent.</li>",
        "<li>A source is only counted once it says enough to be looked up: a year and a page, "
        "table or url for a published value; the instrument or sample for a measurement; the "
        "program, its version and its settings for a computation.</li>",
        "<li>A closed form is exact about the model it belongs to and silent about the world. It "
        "can show that a solver solves what it claims to solve; it can never make a number known, "
        "and it carries the error its own assumptions are worth.</li>",
        "<li>A second program agreeing is counted apart and never makes a number known. Only a "
        "measurement or a published value can do that.</li>",
        "<li>A program fitted to the very number it is held against is counted for nothing. "
        "Its agreement is the measurement coming back around wearing a program's name.</li>",
        "<li>The same solver, run again on a finer grid, is not a second program. It is counted "
        "on its own line, because it says the arithmetic has settled and nothing more.</li>",
        "<li>Off by is the distance between the two numbers. Both ranges is what the two error "
        "ranges together allow. A comparison agrees when the first is inside the second.</li>",
        "<li>The page makes no claim past the count. It says what each comparison did, in the "
        "words the bench is allowed to use, and stops there.</li>",
        "</ul>",
        f'<footer>Generated {escape(data["generated"])} by {escape(data["generator"])} from '
        f'{len(data["runs"])} run(s) on this bench.</footer>',
        "</main></body></html>",
    ]
    return "\n".join(parts)
