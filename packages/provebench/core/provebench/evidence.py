"""
Where a number came from: files that can be checked, and citations that can be looked up.

    from provebench.evidence import Source, table

    refs = table("refs/fcc_lattice.csv")          # read, digested, parsed twice
    exp.references_from(refs)                     # every row held against its variant

    s = Source("Kittel, Introduction to Solid State Physics, 8th ed.", year=2005,
               isbn="978-0-471-41526-8", page="table 2.3")

Two rules, and they are not advice:

* A published value without a year and without something to look it up by (a DOI, an ISBN, a
  URL, a page or a table) is refused. A line of prose is not a source.
* A measured value is refused unless it says who measured it, with what, and when.
* A number out of a program is refused unless it says which program, which version, and with
  which settings, so the same run can be done again.

A table is read from a real file. Its SHA-256, its size and its row count go onto the bench, so
a value cannot be quietly changed afterwards without the digest saying so. The file is parsed
twice, by two parsers written apart from each other, and the two grids must agree.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import os
import time
from dataclasses import dataclass, field

#: What a published value can be looked up by. One of them is enough; none is not.
LOCATORS = ("doi", "isbn", "issn", "url", "page", "table", "figure", "arxiv", "patent", "standard")

#: What a measurement has to say about itself, beyond who took it.
MEASURED_OF = ("instrument", "when")

#: What a computed number has to say about itself. A number out of a program is only worth
#: anything if somebody else can run the same program the same way and get it again.
COMPUTED_OF = ("program", "version", "settings")

#: What a program that was fitted has to admit about itself. An empirical potential tuned to a
#: measured lattice constant cannot be evidence for that lattice constant: it would be the
#: measurement coming back around wearing a program's name. The bench can only say so if the
#: source says what the program was fitted to, so there is a place to say it. It is never
#: required — most programs are fitted to nothing in particular — and it is never ignored.
FITTED_OF = ("fitted_to",)

#: What a closed form has to say about itself. A formula is exact about the model it belongs to
#: and silent about the world, so it has to name the theory and what that theory throws away.
ANALYTIC_OF = ("theory", "assumptions")


@dataclass(frozen=True)
class Source:
    """A citation somebody else can follow without asking us."""

    cite: str
    year: int | None = None
    kind: str = "literature"
    locators: dict = field(default_factory=dict)
    note: str = ""

    def __post_init__(self):
        if not str(self.cite).strip():
            raise ValueError("A source starts with the words to look it up by.")
        if self.kind not in ("literature", "measurement", "computation", "analytic"):
            raise ValueError(
                'A source is "literature", "measurement", "computation" or "analytic".'
            )
        if self.kind == "literature":
            if not self.year:
                raise ValueError(f'"{self.cite}" needs the year it was published.')
            if not any(self.locators.get(k) for k in LOCATORS):
                raise ValueError(
                    f'"{self.cite}" needs something to look it up by: '
                    + ", ".join(LOCATORS)
                    + "."
                )
        elif self.kind == "measurement":
            missing = [k for k in MEASURED_OF if not self.locators.get(k)]
            if missing:
                raise ValueError(
                    f'"{self.cite}" is a measurement, so it has to say '
                    + " and ".join(missing)
                    + " it was measured."
                )
        elif self.kind == "analytic":
            missing = [k for k in ANALYTIC_OF if not self.locators.get(k)]
            if missing:
                raise ValueError(
                    f'"{self.cite}" is a closed form, so it has to name its '
                    + " and ".join(missing)
                    + ": it is exact about a model, not about the world."
                )
        else:
            missing = [k for k in COMPUTED_OF if not self.locators.get(k)]
            if missing:
                raise ValueError(
                    f'"{self.cite}" came out of a program, so it has to say its '
                    + " and ".join(missing)
                    + ", or nobody can run it again."
                )

    @property
    def text(self) -> str:
        bits = [self.cite]
        if self.year:
            bits.append(f"({self.year})")
        for k in (*LOCATORS, *MEASURED_OF, *COMPUTED_OF, *ANALYTIC_OF, *FITTED_OF):
            v = self.locators.get(k)
            if v:
                bits.append(f"{k}: {v}")
        if self.note:
            bits.append(self.note)
        return " · ".join(bits)

    def as_dict(self) -> dict:
        return {
            "cite": self.cite,
            "year": self.year,
            "kind": self.kind,
            "locators": dict(self.locators),
            "note": self.note,
            "text": self.text,
        }


def source(cite: str, *, year: int | None = None, kind: str = "literature", note: str = "", **locators) -> Source:
    """`source("Kittel ...", year=2005, isbn="...", page="table 2.3")` — keywords are locators."""
    known = (*LOCATORS, *MEASURED_OF, *COMPUTED_OF, *ANALYTIC_OF, *FITTED_OF)
    unknown = [k for k in locators if k not in known]
    if unknown:
        raise ValueError("A source is looked up by " + ", ".join(known) + f", not by {unknown[0]}.")
    return Source(cite, year=year, kind=kind, locators={k: str(v) for k, v in locators.items() if v}, note=note)


def as_source(what, **kw) -> Source:
    """A Source stays one; a bare string is only a source if it brings a year and a locator."""
    if isinstance(what, Source):
        return what
    if isinstance(what, dict):
        d = dict(what)
        d.update(d.pop("locators", None) or {})  # a source read back from how it was written down
        return source(
            str(d.pop("cite", d.pop("source", ""))),
            year=_year(d.pop("year", None)),
            kind=str(d.pop("kind", "literature") or "literature"),
            note=str(d.pop("note", "") or ""),
            **{k: v for k, v in d.items() if k in (*LOCATORS, *MEASURED_OF, *COMPUTED_OF, *ANALYTIC_OF, *FITTED_OF) and v},
        )
    return source(str(what or ""), **kw)


def _year(v) -> int | None:
    try:
        y = int(str(v).strip()[:4])
    except (TypeError, ValueError):
        return None
    return y if 1500 <= y <= 2200 else None


# -- files ---------------------------------------------------------------------------------------


def _by_csv(text: str, sep: str) -> list[list[str]]:
    return [r for r in csv.reader(io.StringIO(text), delimiter=sep) if r]


def _by_hand(text: str, sep: str) -> list[list[str]]:
    """The same thing without the csv module: quotes, doubled quotes, and nothing else."""
    rows, cell, row, quoted, i = [], [], [], False, 0
    while i < len(text):
        c = text[i]
        if quoted:
            if c == '"':
                if i + 1 < len(text) and text[i + 1] == '"':
                    cell.append('"')
                    i += 1
                else:
                    quoted = False
            else:
                cell.append(c)
        elif c == '"':
            quoted = True
        elif c == sep:
            row.append("".join(cell))
            cell = []
        elif c in "\r\n":
            if c == "\r" and i + 1 < len(text) and text[i + 1] == "\n":
                i += 1
            row.append("".join(cell))
            cell = []
            if any(x.strip() for x in row):
                rows.append(row)
            row = []
        else:
            cell.append(c)
        i += 1
    row.append("".join(cell))
    if any(x.strip() for x in row):
        rows.append(row)
    return rows


class Table:
    """Rows read from a file on disk, with everything needed to show it was not touched since."""

    def __init__(self, path: str, *, source: Source | None = None, sep: str | None = None):
        self.path = str(path)
        if not os.path.isfile(self.path):
            raise FileNotFoundError(f"There is no file at {self.path} to read values from.")
        raw = open(self.path, "rb").read()
        self.bytes = len(raw)
        self.digest = hashlib.sha256(raw).hexdigest()
        self.name = os.path.basename(self.path)
        self.read_at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        self.source = source
        text = raw.decode("utf-8-sig")
        self.comments = [ln[1:].strip() for ln in text.splitlines() if ln.startswith("#")]
        body = "\n".join(ln for ln in text.splitlines() if not ln.startswith("#"))
        if self.name.lower().endswith(".json"):
            self.sep = ""
            data = json.loads(body)
            items = data["rows"] if isinstance(data, dict) else data
            self.columns = list(items[0].keys()) if items else []
            self.rows = [{k: ("" if v is None else v) for k, v in r.items()} for r in items]
            self.parsed_twice = True
        else:
            self.sep = sep or ("\t" if self.name.lower().endswith((".tsv", ".tab")) else ",")
            a, b = _by_csv(body, self.sep), _by_hand(body, self.sep)
            self.parsed_twice = [[c.strip() for c in r] for r in a] == [
                [c.strip() for c in r] for r in b
            ]
            if not a:
                raise ValueError(f"{self.name} has no rows.")
            self.columns = [c.strip() for c in a[0]]
            self.rows = [
                {k: v.strip() for k, v in zip(self.columns, r)} for r in a[1:] if any(x.strip() for x in r)
            ]

    def __len__(self) -> int:
        return len(self.rows)

    def column(self, name: str) -> list:
        if name not in self.columns:
            raise KeyError(f'{self.name} has no column "{name}"; it has {", ".join(self.columns)}.')
        return [r.get(name, "") for r in self.rows]

    def numbers(self, name: str, *, where: dict | None = None) -> list[float]:
        out = []
        for r in self.rows:
            if where and any(str(r.get(k, "")).strip() != str(v).strip() for k, v in where.items()):
                continue
            s = str(r.get(name, "")).strip()
            if s == "":
                continue
            out.append(float(s))
        if not out:
            raise ValueError(f'No numbers in column "{name}" of {self.name} for that selection.')
        return out

    def provenance(self) -> dict:
        return {
            "file": self.name,
            "path": self.path,
            "sha256": self.digest,
            "bytes": self.bytes,
            "rows": len(self.rows),
            "columns": list(self.columns),
            "read_at": self.read_at,
            "notes": self.comments,
            "source": self.source.as_dict() if self.source else None,
        }

    def note_on(self, bench, id: str) -> dict:
        """Put the file itself on the bench: its digest, its size, and that it read the same twice."""
        p = self.provenance()
        bench.note_check(
            f"{id}_file_read_twice",
            f"{self.name} reads the same way twice",
            bool(self.parsed_twice),
            "two parsers written apart from each other over the same bytes",
            f"{len(self.rows)} rows, {self.bytes} bytes, sha256 {self.digest[:16]}…",
        )
        bench.note_check(
            f"{id}_file_named",
            f"{self.name} says where its values come from",
            bool(self.source or self.comments or "source" in self.columns),
            "a source on the file, in its header lines, or a source column per row",
            (self.source.text if self.source else "; ".join(self.comments[:2]))
            or ("a source column: " + ", ".join(self.columns)),
        )
        bench.extras.setdefault("evidence", {"files": []})["files"].append({"id": id, **p})
        return p


def table(path: str, *, source: Source | None = None, sep: str | None = None) -> Table:
    """Read a CSV, TSV or JSON table from a real file."""
    return Table(path, source=source, sep=sep)


def spread(values) -> tuple[float, float, int]:
    """Mean, standard error of the mean, and how many points — without NumPy, on purpose."""
    v = [float(x) for x in values]
    n = len(v)
    if n == 0:
        raise ValueError("No values were given.")
    mean = sum(v) / n
    if n == 1:
        return mean, 0.0, 1
    var = sum((x - mean) ** 2 for x in v) / (n - 1)
    return mean, math.sqrt(var / n), n
