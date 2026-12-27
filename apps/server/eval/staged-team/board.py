"""The bot's own layout script: a "power is on" light for the electronics bay, straight through KiCad's Python."""
import json, os
import pcbnew

A = json.loads(os.environ.get("TOOL_ARGS", "{}"))
OUT = os.path.expanduser(A.get("out", "~/workspace/light.kicad_pcb"))
os.makedirs(os.path.dirname(OUT), exist_ok=True)
L = "/usr/share/kicad/footprints/"
mm = pcbnew.FromMM
V = lambda x, y: pcbnew.VECTOR2I(mm(x), mm(y))
b = pcbnew.NewBoard(OUT)
nets = {}
for n in ("VBAT", "LED", "GND"):
    nets[n] = pcbnew.NETINFO_ITEM(b, n)
    b.Add(nets[n])


def part(lib, name, ref, value, x, y, pads):
    f = pcbnew.FootprintLoad(L + lib + ".pretty", name)
    f.SetFPID(pcbnew.LIB_ID(lib, name)); f.SetReference(ref); f.SetValue(value); b.Add(f); f.SetPosition(V(x, y))
    for p in f.Pads():
        if p.GetNumber() in pads: p.SetNet(nets[pads[p.GetNumber()]])
    return f


def pad(f, n): return next(p for p in f.Pads() if p.GetNumber() == n).GetPosition()


def track(net, *pts):
    for p, q in zip(pts, pts[1:]):
        t = pcbnew.PCB_TRACK(b); t.SetStart(p); t.SetEnd(q); t.SetWidth(mm(0.3)); t.SetLayer(pcbnew.F_Cu); t.SetNet(nets[net]); b.Add(t)


j = part("Connector_PinHeader_2.54mm", "PinHeader_1x02_P2.54mm_Vertical", "J1", "LiPo", 104, 107, {"1": "VBAT", "2": "GND"})
r = part("Resistor_SMD", "R_0603_1608Metric", "R1", "330", 111, 105, {"1": "VBAT", "2": "LED"})
d = part("LED_SMD", "LED_0603_1608Metric", "D1", "red", 119, 109, {"2": "LED", "1": "GND"})
p, q = pad(j, "1"), pad(r, "1"); track("VBAT", p, pcbnew.VECTOR2I(p.x, q.y), q)
p, q = pad(r, "2"), pad(d, "2"); track("LED", p, pcbnew.VECTOR2I(q.x, p.y), q)
c = [(100, 102), (125, 102), (125, 115), (100, 115)]
for (x0, y0), (x1, y1) in zip(c, c[1:] + c[:1]):
    s = pcbnew.PCB_SHAPE(b); s.SetShape(pcbnew.SHAPE_T_SEGMENT); s.SetLayer(pcbnew.Edge_Cuts); s.SetWidth(mm(0.1)); s.SetStart(V(x0, y0)); s.SetEnd(V(x1, y1)); b.Add(s)
z = pcbnew.ZONE(b); z.SetLayer(pcbnew.F_Cu); z.SetNet(nets["GND"]); z.Outline().NewOutline()
for x, y in ((100.5, 102.5), (124.5, 102.5), (124.5, 114.5), (100.5, 114.5)): z.Outline().Append(mm(x), mm(y))
b.Add(z)
pcbnew.SaveBoard(OUT, b)
print(json.dumps({"file": OUT, "parts": len(b.GetFootprints())}))
