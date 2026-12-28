"""A shelf bracket for the wall, drawn with CadQuery: a plate with two screws, an arm and a rib."""
import json
import os

import cadquery as cq

args = json.loads(os.environ.get("TOOL_ARGS", "{}"))
thick = float(args.get("arm_mm", 8))
out = os.path.expanduser(args.get("out", "~/workspace/halterung.step"))
plate = cq.Workplane("XY").box(6, 40, 110, centered=(False, True, False))
plate = plate.faces("<X").workplane(origin=(0, 0, 0)).pushPoints([(0, 15), (0, 75)]).hole(5)
arm = cq.Workplane("XY").box(126, 40, thick, centered=(False, True, False)).translate((0, 0, 110 - thick))
rib = (
    cq.Workplane("XZ").moveTo(6, 40).lineTo(6, 110 - thick).lineTo(100, 110 - thick).close()
    .extrude(3, both=True)
)
part = plate.union(arm).union(rib)
assert part.solids().size() == 1, "the bracket is not one piece"
cq.exporters.export(part, out)
print(json.dumps({"volume_cm3": part.val().Volume() / 1000, "file": out}))
