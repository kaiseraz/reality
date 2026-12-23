"""
The reference tables that ship with the bench: where they are, and what each one is.

Values somebody else published, kept as files so they can be read, digested and cited rather
than typed into a script. Nothing here was measured by us, and each file says in its own first
lines where it came from.
"""

from __future__ import annotations

from pathlib import Path

from .evidence import Source, source, table

DIR = Path(__file__).resolve().parent / "refs"

#: The source of each shipped file, written out once, here.
SOURCES: dict[str, Source] = {
    "fcc_metals_bulk.csv": source(
        "CRC Handbook of Chemistry and Physics, 97th ed., densities of the elements; "
        "IUPAC/CIAAW standard atomic weights",
        year=2016,
        page="properties of the elements",
        url="https://ciaaw.org/atomic-weights.htm",
    ),
    "fcc_metals_xray.csv": source(
        "C. Kittel, Introduction to Solid State Physics, 8th ed.",
        year=2005,
        page="chapter 1, cubic crystal structures of the elements",
    ),
    "fcc_metals_radius.csv": source(
        "CRC Handbook of Chemistry and Physics, 97th ed., metallic radii for twelvefold coordination",
        year=2016,
        page="metallic radii of the elements (CN 12)",
    ),
}


def shipped(name: str):
    """One of the tables above, read from disk with its source attached."""
    if name not in SOURCES:
        raise KeyError(f"{name} is not one of the shipped tables: {', '.join(SOURCES)}")
    return table(DIR / name, source=SOURCES[name])


def names() -> list[str]:
    return sorted(SOURCES)
