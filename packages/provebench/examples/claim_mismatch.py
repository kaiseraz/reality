"""
What a wrong number looks like: the author claims a 12 mm bore and a 6 mm wall, the model
says otherwise, and both labels show it. Run: provebench build examples/claim_mismatch.py -o out/claim_mismatch
"""

from build123d import Align, Cylinder

bench.title = "Spacer with wrong claims"  # noqa: F821
bench.description = "Two labels claim numbers the model does not have; the check catches both."

spacer = Cylinder(10, 15, align=(Align.CENTER, Align.CENTER, Align.MIN)) - Cylinder(5, 40)
bench.add("spacer", spacer, name="Spacer", material="nylon")  # noqa: F821
f = bench.face  # noqa: F821
bench.annotate("Bore", "diameter", f("spacer", "cylinder", near=(5, 0, 7), radius=5), claim=12.0)  # noqa: F821
bench.annotate("Outside", "diameter", f("spacer", "cylinder", near=(10, 0, 7), radius=10), claim=20.0)  # noqa: F821
bench.annotate("Height", "length", "spacer", axis="z", claim=16.0)  # noqa: F821
