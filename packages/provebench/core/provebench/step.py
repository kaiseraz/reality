"""
The bench as one STEP file: each kind of solid written once and placed as often as it is used, and
the sub-assemblies (bench.group parent=) as the assemblies of the file, so a CAD program opens the
same tree the viewer shows. A thousand equal screws cost one screw and a thousand placements.
"""

from __future__ import annotations

import re

from . import materials as M


def write(bench, path: str) -> None:
    from build123d import Color
    from OCP.APIHeaderSection import APIHeaderSection_MakeHeader
    from OCP.IFSelect import IFSelect_ReturnStatus
    from OCP.Message import Message, Message_Gravity
    from OCP.STEPCAFControl import STEPCAFControl_Writer
    from OCP.STEPControl import STEPControl_StepModelType
    from OCP.TCollection import TCollection_ExtendedString, TCollection_HAsciiString
    from OCP.TDataStd import TDataStd_Name
    from OCP.TDocStd import TDocStd_Document
    from OCP.TopLoc import TopLoc_Location
    from OCP.XCAFApp import XCAFApp_Application
    from OCP.XCAFDoc import XCAFDoc_ColorSurf, XCAFDoc_DocumentTool
    from OCP.XSControl import XSControl_WorkSession

    for printer in Message.DefaultMessenger_s().Printers():
        printer.SetTraceLevel(Message_Gravity.Message_Fail)
    doc = TDocStd_Document(TCollection_ExtendedString("XmlOcaf"))
    XCAFApp_Application.GetApplication_s().InitDocument(doc)
    XCAFDoc_DocumentTool.SetLengthUnit_s(doc, 0.001)
    shapes = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    colors = XCAFDoc_DocumentTool.ColorTool_s(doc.Main())
    shapes.SetAutoNaming_s(False)

    def name(label, text: str):
        TDataStd_Name.Set_s(label, TCollection_ExtendedString(text, True))
        return label

    # The tree: every group with something in it, under its parent; a loop or a missing parent goes to the top.
    top = name(shapes.NewShape(), bench.title)
    used = {p.group for p in bench.parts.values()}
    labels = {None: top}
    tree = any(g.get("parent") for g in bench.groups.values())
    order: list[tuple[str, str | None]] = []
    if tree:
        for g in bench.groups:
            if not used & set(bench.subtree(g)):
                continue
            parent, seen = bench.groups[g].get("parent"), {g}
            q = parent
            while q in bench.groups and q not in seen:
                seen.add(q)
                q = bench.groups[q].get("parent")
            order.append((g, parent if parent in bench.groups and q is None else None))
            labels[g] = name(shapes.NewShape(), bench.groups[g]["name"])

    many: dict = {}
    for p in bench.parts.values():
        many.setdefault(_key(bench, p), []).append(p.id)
    products: dict = {}
    for p in bench.parts.values():
        key = _key(bench, p)
        if key not in products:
            w = p.shape.wrapped
            label = shapes.AddShape(w.Located(TopLoc_Location()), False)
            name(label, p.id if len(many[key]) == 1 else re.sub(r"[_-]?\d+$", "", p.id) or p.id)
            colors.SetColor(label, Color(p.color or M.material(p.material).color).wrapped, XCAFDoc_ColorSurf)
            products[key] = label
        home = labels[p.group] if tree else top
        name(shapes.AddComponent(home, products[key], p.shape.wrapped.Location()), p.id)
    # Parts first, then the assemblies into each other, deepest first, so that each is whole when it is placed.
    for g, parent in sorted(order, key=lambda x: -bench.level(x[0])):
        name(shapes.AddComponent(labels[parent], labels[g], TopLoc_Location()), g)
    shapes.UpdateAssemblies()

    writer = STEPCAFControl_Writer(XSControl_WorkSession(), False)
    writer.SetColorMode(True)
    writer.SetNameMode(True)
    header = APIHeaderSection_MakeHeader(writer.Writer().Model())
    header.SetName(TCollection_HAsciiString(bench.title.encode("ascii", "replace").decode()))
    header.SetOriginatingSystem(TCollection_HAsciiString("provebench"))
    writer.Transfer(doc, STEPControl_StepModelType.STEPControl_AsIs)
    if writer.Write(path) != IFSelect_ReturnStatus.IFSelect_RetDone:
        raise RuntimeError("The STEP file could not be written.")


def _key(bench, p):
    w = p.shape.wrapped
    return w.TShape(), int(w.Orientation()), p.color or M.material(p.material).color
