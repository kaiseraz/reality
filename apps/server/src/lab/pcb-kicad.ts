/**
 * Printed circuit boards the way a professional makes them, in KiCad 9 itself (the board image):
 * real library footprints with their courtyards, silkscreen and 3D models; placement that puts
 * connectors on their edges and every small part next to the pin it serves; routing by
 * Freerouting, the autorouter KiCad connects to; copper zones filled by KiCad; KiCad's own
 * design-rule check; Gerbers, drill files, a STEP model and photo-real renders.
 *
 * The bot gives the same spec as before (board, parts, nets, rules, pours, currents). A part's
 * footprint is one of the short names (R0603, SOIC8, XT60 ...), mapped to the KiCad library, or a
 * library footprint by its id ("Connector_AMASS:AMASS_XT60-M_1x02_P7.20mm_Vertical"), or CUSTOM
 * pads. Pad numbers are the datasheet's, as before.
 */

import { z } from 'zod';
import type { Check } from '../verification/checks.ts';
import type { LabEngine } from './engines.ts';
import { PCB_ENGINE } from './pcb.ts';
import { PCB_ERC } from './pcb-erc.ts';
import { KICAD_SCHEMATIC } from './pcb-schematic.ts';

/** The chips whose datasheets the electrical rules know, with their pins: what a bot wires by. */
export const KNOWN_PINOUTS = (() => {
  const start = PCB_ERC.indexOf('CHIPS = {');
  const block = PCB_ERC.slice(start, PCB_ERC.indexOf('\n}', start));
  return [...block.matchAll(/"([A-Z0-9]+)": \{([^}]*)\}/g)]
    .map(
      ([, chip, body]) =>
        `${chip}: ${[...(body ?? '').matchAll(/"(\w+)": "([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`).join(', ')}`,
    )
    .join('; ');
})();

/** The board image: KiCad 9 with its libraries, Freerouting and Java (sandbox/board). */
export const BOARD_IMAGE = process.env.BOARD_IMAGE ?? 'reality-board:dev';

/** KiCad, the footprint library and how the short names map onto it: shared by the build and its check. */
export const KICAD_LIBRARY = String.raw`
import os, re, math, json, shutil, subprocess, time, zipfile, random
import pcbnew

FPDIR = "/usr/share/kicad/footprints"
# KiCad's own library tables, so it finds the libraries it compares each footprint with.
_cfg = os.path.expanduser("~/.config/kicad/9.0")
os.makedirs(_cfg, exist_ok=True)
for _t in ("fp-lib-table", "sym-lib-table"):
    if not os.path.exists(os.path.join(_cfg, _t)) and os.path.exists("/usr/share/kicad/template/" + _t):
        shutil.copy("/usr/share/kicad/template/" + _t, os.path.join(_cfg, _t))
WORK = "/tmp/board"
os.makedirs(WORK, exist_ok=True)
BOARD_FILE = WORK + "/board.kicad_pcb"
T0 = time.time()
def mm(v): return pcbnew.FromMM(float(v))
def V(x, y): return pcbnew.VECTOR2I(mm(x), mm(y))
def tomm(v): return pcbnew.ToMM(v)
def say(*a): print(*((("[%4.0fs]" % (time.time() - T0)),) if os.environ.get("REALITY_DEBUG") else ()), *a, flush=True)

R = P["rules"]
CLR, TW, PW = float(R["clearance_mm"]), float(R["track_mm"]), float(R["power_track_mm"])
VIA_D, VIA_H, EDGE = float(R["via_dia_mm"]), float(R["via_drill_mm"]), float(R["edge_clearance_mm"])
if VIA_H >= VIA_D: raise SystemExit("The via drill must be smaller than the via diameter.")
W, H = float(P["board"]["width_mm"]), float(P["board"]["height_mm"])
ASKED = (W, H)

# ---- footprints: the short names, mapped to KiCad's own library ---------------------------------
METRIC = {"0402": "1005", "0603": "1608", "0805": "2012", "1206": "3216"}
KIND_LIB = {"R": "Resistor_SMD:R_", "C": "Capacitor_SMD:C_", "L": "Inductor_SMD:L_", "LED": "LED_SMD:LED_", "D": "Diode_SMD:D_"}
FIXED = {
    "SOIC8": "Package_SO:SOIC-8_3.9x4.9mm_P1.27mm", "SOIC14": "Package_SO:SOIC-14_3.9x8.7mm_P1.27mm",
    "SOIC16": "Package_SO:SOIC-16_3.9x9.9mm_P1.27mm", "TSSOP14": "Package_SO:TSSOP-14_4.4x5mm_P0.65mm",
    "TSSOP16": "Package_SO:TSSOP-16_4.4x5mm_P0.65mm", "TSSOP20": "Package_SO:TSSOP-20_4.4x6.5mm_P0.65mm",
    "TQFP32": "Package_QFP:TQFP-32_7x7mm_P0.8mm", "TQFP44": "Package_QFP:TQFP-44_10x10mm_P0.8mm",
    "TQFP48": "Package_QFP:TQFP-48_7x7mm_P0.5mm", "TQFP64": "Package_QFP:TQFP-64_10x10mm_P0.5mm",
    "PQFN5X6": "Package_TO_SOT_SMD:TDSON-8-1", "SOT223": "Package_TO_SOT_SMD:SOT-223-3_TabPin2",
    "SOD123": "Diode_SMD:D_SOD-123", "R2512": "Resistor_SMD:R_2512_6332Metric",
    "XTAL3225": "Crystal:Crystal_SMD_3225-4Pin_3.2x2.5mm", "CAPE8": "Capacitor_SMD:CP_Elec_8x10",
    "CAPE10": "Capacitor_SMD:CP_Elec_10x10", "L_SMD6": "Inductor_SMD:L_Bourns_SRN6045TA",
    "SOT23": "Package_TO_SOT_SMD:SOT-23", "SOT23_5": "Package_TO_SOT_SMD:SOT-23-5",
    "TESTPOINT": "TestPoint:TestPoint_Pad_D1.5mm",
    "XT60": "Connector_AMASS:AMASS_XT60-M_1x02_P7.20mm_Vertical", "XT30": "Connector_AMASS:AMASS_XT30UPB-M_1x02_P5.0mm_Vertical",
    "XT90": "Connector_AMASS:AMASS_XT90-M_1x02_P10.90mm_Vertical",
}
# Where the library numbers a pad otherwise: the SOT-223 tab is pad 2 there, a JST's two mounting pads are MP.
PADMAP = {"SOT223": {"2b": "2"}}
HOLES = {"2.2": "MountingHole:MountingHole_2.2mm_M2", "2.7": "MountingHole:MountingHole_2.7mm_M2.5",
         "3.2": "MountingHole:MountingHole_3.2mm_M3", "4.3": "MountingHole:MountingHole_4.3mm_M4"}

def apply_rules(b):
    # The bot's rules are the board's rules: KiCad's own check judges by them, not by its defaults.
    ds = b.GetDesignSettings()
    ds.m_CopperEdgeClearance = mm(EDGE)
    nc = ds.m_NetSettings.GetDefaultNetclass()
    nc.SetClearance(mm(CLR)); nc.SetTrackWidth(mm(TW)); nc.SetViaDiameter(mm(VIA_D)); nc.SetViaDrill(mm(VIA_H))
def library_of(name):
    n = name.upper()
    m = re.fullmatch(r"(R|C|L|LED|D)(0402|0603|0805|1206)", n)
    if m: return KIND_LIB[m.group(1)] + "%s_%sMetric" % (m.group(2), METRIC[m.group(2)]), {}
    m = re.fullmatch(r"DIP(8|14|16|20|28)", n)
    if m: return "Package_DIP:DIP-%s_W7.62mm" % m.group(1), {}
    m = re.fullmatch(r"HEADER(?:(\d+)X)?(\d+)", n)
    if m: return "Connector_PinHeader_2.54mm:PinHeader_%dx%02d_P2.54mm_Vertical" % (int(m.group(1) or 1), int(m.group(2))), {}
    m = re.fullmatch(r"JST(PH|XH)(\d+)", n)
    if m:
        k = int(m.group(2))
        if m.group(1) == "PH": return "Connector_JST:JST_PH_B%dB-PH-K_1x%02d_P2.00mm_Vertical" % (k, k), {}
        return "Connector_JST:JST_XH_B%dB-XH-A_1x%02d_P2.50mm_Vertical" % (k, k), {}
    m = re.fullmatch(r"JST(\d+)", n)
    if m:
        k = int(m.group(1))
        return "Connector_JST:JST_GH_SM%02dB-GHS-TB_1x%02d-1MP_P1.25mm_Horizontal" % (k, k), {"MP1": "MP", "MP2": "MP"}
    m = re.fullmatch(r"HOLE([0-9.]+)", n)
    if m and m.group(1) in HOLES: return HOLES[m.group(1)], {}
    if n in FIXED: return FIXED[n], PADMAP.get(n, {})
    return None, {}

def kind_of(spec):
    # The part's kind in the short names the electrical rules know (R0603, SOIC8, CAPE10, ...).
    f = spec["footprint"]
    if ":" not in f: return f.upper()
    lib, name = f.split(":", 1); u = name.upper()
    m = re.match(r"(R|C|L|LED|D)_(0402|0603|0805|1206)", u)
    if m: return m.group(1) + m.group(2)
    if u.startswith("CP_ELEC"): return "CAPE10"
    if "SOD-123" in u: return "SOD123"
    for pre, kind in (("SOIC-", "SOIC"), ("TSSOP-", "TSSOP"), ("TQFP-", "TQFP"), ("DIP-", "DIP")):
        if u.startswith(pre): return kind + re.match(r"\D+-(\d+)", u).group(1)
    if u.startswith("SOT-223"): return "SOT223"
    if u.startswith("SOT-23-5"): return "SOT23_5"
    if u.startswith("SOT-23"): return "SOT23"
    if lib.startswith("Connector_JST"): return "JST"
    if lib.startswith("Connector_PinHeader"): return "HEADER"
    if lib == "MountingHole": return "HOLE"
    if lib == "TestPoint": return "TESTPOINT"
    return u

def make_pad(fp, num, shape, x, y, w, h, drill):
    pad = pcbnew.PAD(fp)
    pad.SetNumber(str(num))
    pad.SetShape({"rect": pcbnew.PAD_SHAPE_RECTANGLE, "roundrect": pcbnew.PAD_SHAPE_ROUNDRECT, "circle": pcbnew.PAD_SHAPE_CIRCLE}.get(shape, pcbnew.PAD_SHAPE_RECTANGLE))
    pad.SetSize(V(w, h))
    if shape == "roundrect": pad.SetRoundRectRadiusRatio(0.25)
    if shape == "npth":
        pad.SetShape(pcbnew.PAD_SHAPE_CIRCLE); pad.SetAttribute(pcbnew.PAD_ATTRIB_NPTH)
        pad.SetDrillSize(V(drill, drill)); pad.SetLayerSet(pad.UnplatedHoleMask())
    elif drill > 0:
        pad.SetAttribute(pcbnew.PAD_ATTRIB_PTH); pad.SetDrillSize(V(drill, drill)); pad.SetLayerSet(pad.PTHMask())
    else:
        pad.SetAttribute(pcbnew.PAD_ATTRIB_SMD); pad.SetLayerSet(pad.SMDMask())
    fp.Add(pad)
    pad.SetFPRelativePosition(V(x, y))
    return pad

def outline(fp, x0, y0, x1, y1, layer, width):
    for a, b in (((x0, y0), (x1, y0)), ((x1, y0), (x1, y1)), ((x1, y1), (x0, y1)), ((x0, y1), (x0, y0))):
        s = pcbnew.PCB_SHAPE(fp); s.SetShape(pcbnew.SHAPE_T_SEGMENT); s.SetLayer(layer); s.SetWidth(mm(width))
        s.SetStart(V(*a)); s.SetEnd(V(*b)); fp.Add(s)

def custom_footprint(spec):
    # A footprint of the bot's own pads (or of a short name the library numbers otherwise), drawn the
    # way a library one is: pads, a silkscreen outline, a courtyard and its reference.
    n = spec["footprint"].upper()
    if n == "CUSTOM": pads = [(str(p["num"]), p.get("shape", "rect"), float(p["x"]), float(p["y"]), float(p["w"]), float(p["h"]), float(p.get("drill", 0) or 0)) for p in spec.get("pads") or []]
    elif re.fullmatch(r"PAD_TH(\d)", n): d = float(n[6:]); pads = [("1", "circle", 0, 0, d + 2.2, d + 2.2, d)]
    elif n == "SW_TACT": pads = [(str(i + 1), "rect", x, y, 1.6, 1.0, 0) for i, (x, y) in enumerate(((-3.1, -2.25), (3.1, -2.25), (-3.1, 2.25), (3.1, 2.25)))]
    elif re.fullmatch(r"HOLE([0-9.]+)", n): d = float(n[4:]); pads = [("", "npth", 0, 0, d, d, d)]
    else: raise SystemExit('Unknown footprint "%s". Give a short name (R0603, SOIC8, XT60, ...), a KiCad library footprint as "Library:Name", or CUSTOM with pads.' % spec["footprint"])
    if not pads: raise SystemExit("%s is CUSTOM but has no pads." % spec["ref"])
    fp = pcbnew.FOOTPRINT(None)
    fp.SetFPID(pcbnew.LIB_ID("Reality", n))
    for p in pads: make_pad(fp, *p)
    xs0 = min(p[2] - p[4] / 2 for p in pads); xs1 = max(p[2] + p[4] / 2 for p in pads)
    ys0 = min(p[3] - p[5] / 2 for p in pads); ys1 = max(p[3] + p[5] / 2 for p in pads)
    if n != "PAD_TH%s" % n[6:] and not n.startswith("HOLE"):
        outline(fp, xs0 - 0.3, ys0 - 0.3, xs1 + 0.3, ys1 + 0.3, pcbnew.F_SilkS, 0.12)
    outline(fp, xs0 - 0.5, ys0 - 0.5, xs1 + 0.5, ys1 + 0.5, pcbnew.F_CrtYd, 0.05)
    fp.Reference().SetPosition(V(0, ys0 - 1.2)); fp.Value().SetPosition(V(0, ys1 + 1.2))
    fp.Value().SetLayer(pcbnew.F_Fab)
    return fp

def load_footprint(spec):
    f = spec["footprint"]
    if ":" in f: lib, padmap = f, {}
    else: lib, padmap = library_of(f)
    if lib is None: return custom_footprint(spec), {}
    libname, name = lib.split(":", 1)
    fp = pcbnew.FootprintLoad("%s/%s.pretty" % (FPDIR, libname), name)
    if fp is None: raise SystemExit('KiCad has no footprint "%s" (for %s). Pick one from its libraries, e.g. "Package_SO:SOIC-8_3.9x4.9mm_P1.27mm".' % (lib, spec["ref"]))
    fp.SetFPID(pcbnew.LIB_ID(libname, name))
    return fp, padmap
`;

/** Builds the board and places it. Leaves parts, refs, nets and pin_net for the electrical check. */
export const KICAD_BUILD = String.raw`
# ---- the board ---------------------------------------------------------------------------------
board = pcbnew.CreateEmptyBoard()
apply_rules(board)
specs = P["parts"]
nets = P["nets"]
if len({s["ref"] for s in specs}) != len(specs): raise SystemExit("Part references must be unique.")
NETS = {}
for n in nets:
    item = pcbnew.NETINFO_ITEM(board, n["name"]); board.Add(item); NETS[n["name"]] = item
pin_net = {}
for ni, n in enumerate(nets):
    for pin in n["pins"]:
        if pin in pin_net: raise SystemExit("Pad %s is in two nets (%s, %s)" % (pin, nets[pin_net[pin]]["name"], n["name"]))
        pin_net[pin] = ni

class Part:
    pass
parts = []; refs = {}
for s in specs:
    fp, padmap = load_footprint(s)
    fp.SetReference(s["ref"]); fp.SetValue(s.get("value") or s["footprint"])
    board.Add(fp)
    p = Part(); p.ref = s["ref"]; p.spec = s; p.fpo = fp; p.fp = kind_of(s); p.value = s.get("value", "")
    p.padmap = padmap
    p.libpads = [pd.GetNumber() for pd in fp.Pads() if pd.GetNumber()]
    ours = sorted({pin.split(".", 1)[1] for pin in pin_net if pin.split(".", 1)[0] == p.ref})
    for num in ours:
        if padmap.get(num, num) not in p.libpads:
            raise SystemExit("Part %s (%s) has no pad %s; its pads are %s." % (p.ref, s["footprint"], num, ", ".join(sorted(set(p.libpads), key=lambda x: (len(x), x)))))
    # What the electrical rules count: the bot's own pad numbers where it gave them, else the library's.
    p.pads = [(num,) for num in (ours if ours else sorted(set(p.libpads)))]
    if len(p.pads) < len(set(p.libpads)): p.pads = [(num,) for num in sorted(set(p.libpads), key=lambda x: (len(x), x))]
    p.fixed = bool(s.get("at")); p.edge = s.get("edge")
    p.x, p.y = (float(s["at"][0]), float(s["at"][1])) if s.get("at") else (W / 2, H / 2)
    p.rot = int(s.get("rot", 0)) % 360
    # Its courtyard and pad offsets in each of the four turns, measured by KiCad itself.
    p.box = {}; p.padpos = {}
    for rot in (0, 90, 180, 270):
        fp.SetPosition(V(0, 0)); fp.SetOrientationDegrees(rot); fp.BuildCourtyardCaches()
        cy = fp.GetCourtyard(pcbnew.F_CrtYd)
        if cy.OutlineCount():
            bb = cy.BBox(); x0, y0, x1, y1 = tomm(bb.GetX()), tomm(bb.GetY()), tomm(bb.GetRight()), tomm(bb.GetBottom())
        else:
            xs = []; ys = []
            for pd in fp.Pads():
                b = pd.GetBoundingBox(); xs += [tomm(b.GetX()), tomm(b.GetRight())]; ys += [tomm(b.GetY()), tomm(b.GetBottom())]
            x0, y0, x1, y1 = min(xs) - 0.5, min(ys) - 0.5, max(xs) + 0.5, max(ys) + 0.5
        p.box[rot] = (x0, y0, x1, y1)
        p.padpos[rot] = {}
        for pd in fp.Pads():
            q = pd.GetPosition(); p.padpos[rot].setdefault(pd.GetNumber(), (tomm(q.x), tomm(q.y)))
    # A connector whose library footprint marks the "PCB Edge" (USB, card sockets) faces out of that
    # edge, its mouth flush with it: turned so, and kept so.
    p.mouth = None
    fp.SetPosition(V(0, 0)); fp.SetOrientationDegrees(0)
    if p.edge and any(g.GetClass() == "PCB_TEXT" and "PCB Edge" in g.GetText() for g in fp.GraphicalItems()):
        segs = [g for g in fp.GraphicalItems() if g.GetClass() == "PCB_SHAPE" and g.GetLayer() == pcbnew.Dwgs_User and g.GetShape() == pcbnew.SHAPE_T_SEGMENT]
        if segs:
            g = max(segs, key=lambda g: g.GetLength())
            a_, z_ = g.GetStart(), g.GetEnd()
            side = None
            if abs(a_.y - z_.y) < mm(0.01): c_ = tomm(a_.y); side = "bottom" if c_ > 0 else "top"
            elif abs(a_.x - z_.x) < mm(0.01): c_ = tomm(a_.x); side = "right" if c_ > 0 else "left"
            if side:
                turn = ["bottom", "right", "top", "left"]
                p.rot = 90 * ((turn.index(p.edge) - turn.index(side)) % 4)
                p.mouth = abs(c_)
    parts.append(p); refs[p.ref] = p
for pin in pin_net:
    if pin.split(".", 1)[0] not in refs: raise SystemExit("Net %s refers to unknown part %s" % (nets[pin_net[pin]]["name"], pin.split(".", 1)[0]))

# ---- placement: connectors on their edges, every small part next to the pin it serves ----------
POURS = list(P.get("pours") or [])
GROUND = next((n["name"] for n in nets if n["name"].upper() in ("GND", "VSS", "0V")), None)
if not POURS and GROUND:
    # A two-layer board grounds both sides, the way it is made.
    POURS = [{"net": GROUND, "layer": "B.Cu"}, {"net": GROUND, "layer": "F.Cu", "priority": 0}]
elif GROUND:
    # Pours the design gives for some nets: ground still fills the rest of a side the design left
    # without copper of its own. A side it planned copper on stays as planned: ground filled in
    # between its pours broke into pieces no track joined (a BMS board kept twelve open).
    for side in ("B.Cu", "F.Cu"):
        if not any(z["layer"] == side for z in POURS):
            POURS.append({"net": GROUND, "layer": side, "priority": 0})
def covers_board(z):
    r = z.get("rect")
    return not r or (r[2] - r[0]) * (r[3] - r[1]) >= 0.8 * W * H
PLANE = {z["net"] for z in POURS if covers_board(z)}

def rect(p, x=None, y=None, rot=None):
    x0, y0, x1, y1 = p.box[p.rot if rot is None else rot]
    x = p.x if x is None else x; y = p.y if y is None else y
    r = [x + x0, y + y0, x + x1, y + y1]
    if p.mouth is not None:
        # The mouth reaches past the board edge, as the footprint means it to: no clash with the edge.
        m = EDGE + 0.3; side = {"left": 0, "top": 1, "right": 2, "bottom": 3}[p.edge]
        r[side] = max(r[side], m) if side < 2 else min(r[side], (W, H)[side - 2] - m)
    return tuple(r)
def pad_xy(p, num):
    dx, dy = p.padpos[p.rot].get(p.padmap.get(num, num), (0.0, 0.0))
    return p.x + dx, p.y + dy
signal_nets = []
for n in nets:
    if n["name"] in PLANE: continue
    pins = [(refs[a.split(".", 1)[0]], a.split(".", 1)[1]) for a in n["pins"]]
    if len(pins) > 1: signal_nets.append(pins)
# A small part on a plane net (a decoupling capacitor, a pull-up) belongs at the pin of the chip or
# connector it serves on that net: the plane connects it, but only a short way decouples.
anchors = [p for p in parts if len(p.libpads) >= 4 or p.edge]
# A small capacitor from a rail to ground decouples a chip on that rail: it belongs at that chip's
# pin (not at a connector the rail also reaches), and closer than anything else pulls it.
serves = []
for p in parts:
    if len(set(p.libpads)) > 3 or p.edge: continue
    on = [(num, pin_net.get("%s.%s" % (p.ref, num))) for num, in p.pads]
    decap = (re.match(r"C\d", p.fp.upper()) is not None or p.fpo.GetFPIDAsString().startswith("Capacitor_SMD:C_")) and any(
        i is not None and nets[i]["name"] == GROUND for _, i in on)
    for num, i in on:
        if i is None or nets[i]["name"] == GROUND or (nets[i]["name"] not in PLANE and not decap): continue
        targets = [(a, b.split(".", 1)[1]) for b in nets[i]["pins"] for a in [refs[b.split(".", 1)[0]]] if a in anchors and a is not p]
        chips = [t for t in targets if not t[0].edge and len(set(t[0].libpads)) >= 4]
        if decap and chips:
            # Three drivers on one rail with three capacitors: each chip its own, not all at the nearest.
            # The capacitors of a rail take its chips in turn, by reference.
            order = sorted({t[0].ref for t in chips})
            caps = sorted(q.ref for q in parts if len(set(q.libpads)) <= 3 and not q.edge and q is not p and any(
                pin_net.get("%s.%s" % (q.ref, n_)) == i for n_, in q.pads) and any(
                pin_net.get("%s.%s" % (q.ref, n_)) is not None and nets[pin_net["%s.%s" % (q.ref, n_)]]["name"] == GROUND for n_, in q.pads)
                and (re.match(r"C\d", q.fp.upper()) or q.fpo.GetFPIDAsString().startswith("Capacitor_SMD:C_"))) + [p.ref]
            mine = order[sorted(caps).index(p.ref) % len(order)]
            targets = [t for t in chips if t[0].ref == mine]
        if targets: serves.append((p, num, targets, 3.0 if decap and chips else 1.5))
# A pour the design draws by rect is where that net's current runs: the parts that carry it (their
# large pads on that net: a connector, a FET, a shunt) belong on it, as a designer puts them there.
# Placed elsewhere, the copper lies beside its net and only blocks the tracks: a BMS board kept its
# battery pour 25 mm from both battery connectors and left them open.
def _pad_area(p, num):
    want = p.padmap.get(num, num)
    for pd in p.fpo.Pads():
        if pd.GetNumber() == want:
            b = pd.GetBoundingBox(); return tomm(b.GetWidth()) * tomm(b.GetHeight())
    return 0.0
_on_pour = {}
for z in POURS:
    r = z.get("rect")
    if not r or covers_board(z): continue
    for n in nets:
        if n["name"] != z["net"]: continue
        for a in n["pins"]:
            ref, num = a.split(".", 1)
            p = refs.get(ref)
            if p is None or p.fixed or _pad_area(p, num) < 2.0: continue
            _on_pour.setdefault((ref, num), (p, num, []))[2].append(r)
POUR_PULL = list(_on_pour.values())
def wirelength():
    total = 0.0
    for pins in signal_nets:
        pts = [pad_xy(p, num) for p, num in pins]
        xs = [q[0] for q in pts]; ys = [q[1] for q in pts]
        total += (max(xs) - min(xs)) + (max(ys) - min(ys))
    for p, num, targets, pull in serves:
        x, y = pad_xy(p, num)
        total += pull * min(abs(x - tx) + abs(y - ty) for tx, ty in (pad_xy(a, n_) for a, n_ in targets))
    for p, num, rs_ in POUR_PULL:
        x, y = pad_xy(p, num)
        total += 3.0 * min(max(0, r[0] - x, x - r[2]) + max(0, r[1] - y, y - r[3]) for r in rs_)
    return total
GAP = 0.3
# Room between parts for the tracks to leave them: more around parts with many pins, as much as the
# board has to spare (a dense board packs tight, a roomy one leaves channels). A soft pull, under the
# wires': a capacitor still sits by the pin it serves.
_area = sum((p.box[0][2] - p.box[0][0]) * (p.box[0][3] - p.box[0][1]) for p in parts)
def fine_pitch(p):
    pts = list(p.padpos[0].values())
    return len(pts) >= 8 and min(math.hypot(a[0] - c[0], a[1] - c[1]) for i, a in enumerate(pts) for c in pts[i + 1:]) <= 0.8
def set_room():
    # A fine-pitch chip keeps more room around it, and keeps it harder: each of its pins leaves it as a
    # track between the pins, and a BMS chip with its resistors and capacitors pressed to it on a board
    # four fifths empty left the same pins open on any board size.
    global ROOMS, ROOM_WT
    room = max(GAP, min(2.5, 0.25 * math.sqrt(max(0.0, W * H - _area) / max(1, len(parts)))))
    fine = [fine_pitch(p) for p in parts]
    def need(a, b, fa, fb):
        r = min(room, 0.5 + 0.25 * (math.sqrt(len(set(a.libpads))) + math.sqrt(len(set(b.libpads)))))
        for p, f in ((a, fa), (b, fb)):
            if f: r = max(r, min(1.0 + 0.1 * len(set(p.libpads)), 3.5, 1.5 * room))
        return r
    ROOMS = []
    for a, fa in zip(parts, fine): ROOMS.append([need(a, b, fa, fb) for b, fb in zip(parts, fine)])
    ROOM_WT = [[3.0 if fa or fb else 1.0 for fb in fine] for fa in fine]
def pair_cost(i, j, a, b):
    ox = min(a[2], b[2]) - max(a[0], b[0]) + GAP; oy = min(a[3], b[3]) - max(a[1], b[1]) + GAP
    if ox > 0 and oy > 0: return min(ox, oy) * 40 + ox * oy
    apart = max(max(a[0], b[0]) - min(a[2], b[2]), max(a[1], b[1]) - min(a[3], b[3]))
    return (ROOMS[i][j] - apart) * ROOM_WT[i][j] if apart < ROOMS[i][j] else 0.0
def edge_cost(a):
    m = EDGE + 0.3
    return 80 * (max(0, m - a[0]) + max(0, a[2] + m - W) + max(0, m - a[1]) + max(0, a[3] + m - H))
def overlap_cost():
    rs = [rect(p) for p in parts]
    return sum(pair_cost(i, j, rs[i], rs[j]) for i in range(len(rs)) for j in range(i + 1, len(rs))) + sum(edge_cost(a) for a in rs)
def part_overlap(i, rs):
    # What one part adds: with each other part, and with the edge (the annealing moves one at a time).
    a = rs[i]
    return sum(pair_cost(i, j, a, rs[j]) for j in range(len(rs)) if j != i) + edge_cost(a)
SPREAD = float(P.get("spread", 6.0))
def spread_cost():
    # Wire length alone pulls everything into one corner: the parts' centre stays near the middle.
    # Weighted by area: five resistors in the middle do not make up for a DIP-40 at the edge.
    loose = [p for p in parts if not p.edge] or parts
    wt = [max(1.0, (p.box[0][2] - p.box[0][0]) * (p.box[0][3] - p.box[0][1])) for p in loose]
    # Each part by the middle of its courtyard: a DIP footprint has its origin on pin 1.
    mid = [rect(p) for p in loose]
    cx = sum(w * (r[0] + r[2]) / 2 for w, r in zip(wt, mid)) / sum(wt); cy = sum(w * (r[1] + r[3]) / 2 for w, r in zip(wt, mid)) / sum(wt)
    return SPREAD * (abs(cx - W / 2) + abs(cy - H / 2))
def tidy_cost():
    # Two-pad parts read alike: turned 0 or 90, not upside down.
    return sum(0.4 for p in parts if len(set(p.libpads)) <= 2 and p.rot in (180, 270))
def snap_edge(p):
    e = p.edge
    if not e: return
    x0, y0, x1, y1 = p.box[p.rot]; m = EDGE + 0.3
    if p.mouth is not None:
        if e == "left": p.x = p.mouth
        elif e == "right": p.x = W - p.mouth
        elif e == "top": p.y = p.mouth
        elif e == "bottom": p.y = H - p.mouth
        return
    if e == "left": p.x = m - x0
    elif e == "right": p.x = W - m - x1
    elif e == "top": p.y = m - y0
    elif e == "bottom": p.y = H - m - y1
free = [p for p in parts if not p.fixed]
RESEED = 0
def place():
    rnd = random.Random(int(P.get("seed", 1)) + int(W) * 1000 + int(H) + RESEED)
    set_room()
    for p in free:
        p.x = rnd.uniform(W * 0.2, W * 0.8); p.y = rnd.uniform(H * 0.2, H * 0.8); snap_edge(p)
    if not free: return
    index = {p.ref: i for i, p in enumerate(parts)}
    rs = [rect(p) for p in parts]
    ov = overlap_cost()
    cost = wirelength() + ov + tidy_cost() + spread_cost(); temp = max(W, H) / 4
    iters = int(P.get("placement_iterations", 30000))
    for it in range(iters):
        t = temp * (1 - it / iters) ** 2 + 0.01
        p = rnd.choice(free); i = index[p.ref]; old = (p.x, p.y, p.rot); r = rnd.random()
        before = part_overlap(i, rs)
        if r < 0.7: p.x += rnd.gauss(0, t); p.y += rnd.gauss(0, t)
        elif r < 0.9 and not p.spec.get("rot_locked") and p.mouth is None: p.rot = (p.rot + 90) % 360
        else:
            q = rnd.choice(free)
            if q is not p and not p.edge and not q.edge: p.x, q.x, p.y, q.y = q.x, p.x, q.y, p.y; old = ("swap", q)
        snap_edge(p)
        if old[0] == "swap":
            q = old[1]; rs[i] = rect(p); rs[index[q.ref]] = rect(q); ov_new = overlap_cost()
        else:
            rs[i] = rect(p); ov_new = ov - before + part_overlap(i, rs)
        new = wirelength() + ov_new + tidy_cost() + spread_cost()
        if new <= cost or rnd.random() < math.exp(-(new - cost) / max(t, 1e-3)): cost = new; ov = ov_new
        elif old[0] == "swap":
            q = old[1]; p.x, q.x, p.y, q.y = q.x, p.x, q.y, p.y; rs[i] = rect(p); rs[index[q.ref]] = rect(q)
        else: p.x, p.y, p.rot = old; rs[i] = rect(p)
    for p in free:
        p.x = round(p.x * 4) / 4; p.y = round(p.y * 4) / 4; snap_edge(p)
    legalize()
def clashes(a, others):
    r = rect(a)
    if r[0] < EDGE or r[2] > W - EDGE or r[1] < EDGE or r[3] > H - EDGE: return True
    for b in others:
        s = rect(b)
        if min(r[2], s[2]) - max(r[0], s[0]) > -0.05 and min(r[3], s[3]) - max(r[1], s[1]) > -0.05: return True
    return False
def overlaps(a, b):
    # Only the two courtyards: a mounting hole at the corner may reach past the edge, that is no overlap.
    r, s_ = rect(a), rect(b)
    return min(r[2], s_[2]) - max(r[0], s_[0]) > -0.05 and min(r[3], s_[3]) - max(r[1], s_[1]) > -0.05
def legalize():
    # What the annealing left touching goes to the nearest free spot, in 0.25 mm steps: an edge part
    # slides along its edge, any other part may also turn. The largest find their place first.
    done = [p for p in parts if p not in free]
    order = sorted(free, key=lambda p: (0 if p.edge else 1, -((p.box[0][2] - p.box[0][0]) * (p.box[0][3] - p.box[0][1]))))
    for p in order:
        if not clashes(p, done): done.append(p); continue
        x0, y0, r0 = p.x, p.y, p.rot
        rots = [r0] if p.spec.get("rot_locked") or p.edge else [r0, (r0 + 90) % 360]
        found = None
        for ring in range(1, int(max(W, H) / 0.25) + 1):
            for rot in rots:
                p.rot = rot
                if p.edge in ("left", "right"): steps = [(0, -ring), (0, ring)]
                elif p.edge in ("top", "bottom"): steps = [(-ring, 0), (ring, 0)]
                else:
                    steps = [(dx, dy) for dx in range(-ring, ring + 1) for dy in (-ring, ring)]
                    steps += [(dx, dy) for dy in range(-ring + 1, ring) for dx in (-ring, ring)]
                    steps.sort(key=lambda d: d[0] * d[0] + d[1] * d[1])
                for dx, dy in steps:
                    p.x, p.y = x0 + dx * 0.25, y0 + dy * 0.25; snap_edge(p)
                    if not clashes(p, done): found = (p.x, p.y, rot); break
                if found: break
            if found: break
        if found: p.x, p.y, p.rot = found
        else: p.x, p.y, p.rot = x0, y0, r0
        done.append(p)
def placement_problem():
    for i, a in enumerate(parts):
        if not a.fixed and clashes(a, []): return "Part %s does not fit on the board" % a.ref
        for b in parts[i + 1:]:
            # Where the bot pinned both parts, their places are its call; KiCad reports the courtyards.
            if a.fixed and b.fixed: continue
            if overlaps(a, b): return "Parts %s and %s overlap" % (a.ref, b.ref)
    return None
# A part pinned by "at" past the board edge has pads no track can reach: said now, not after a
# quarter of an hour of routing. A corner hole or a connector's lip may reach a millimetre past.
for p in parts:
    if not p.fixed or p.mouth is not None: continue
    x0, y0, x1, y1 = rect(p)
    if min(x0, y0) < -1.0 or x1 > W + 1.0 or y1 > H + 1.0:
        raise SystemExit("Part %s is placed at (%g, %g) and reaches past the board edge (it spans x %.1f to %.1f, y %.1f to %.1f on a %g x %g mm board): "
                         "move it, or leave out \"at\" and let it be placed. A footprint's origin is not always its middle (on DIP footprints it is pin 1)." % (
                             p.ref, p.x, p.y, x0, x1, y0, y1, W, H))
GREW = None
# A board its parts fill less than 30% of looks empty and costs more: it is made smaller, to
# about 38% filled, unless something fixes its size (a part placed at a spot, or keep_size).
# Too small for the routing, it grows again below.
SHRUNK = None
_fill = _area / (W * H)
# Pours placed by a rect fix the size as a pinned part does: their copper is drawn for this board.
if _fill < 0.3 and free and not P.get("keep_size") and not any(p.fixed for p in parts) and not any(z.get("rect") for z in POURS):
    _k = math.sqrt(_fill / 0.38)
    _need = max(max(p.box[0][2] - p.box[0][0], p.box[0][3] - p.box[0][1]) for p in parts) + 2 * (EDGE + 0.5)
    _w, _h = float(max(math.ceil(W * _k), math.ceil(_need))), float(max(math.ceil(H * _k), math.ceil(_need)))
    if _w * _h < W * H:
        SHRUNK = "made smaller from %.0f x %.0f mm, to what its parts take: they filled %d%% of it; keep_size keeps a size" % (W, H, round(100 * _fill))
        W, H = _w, _h
for attempt in range(8):
    place()
    problem = placement_problem()
    if problem: say("Placement on %.0f x %.0f mm: %s" % (W, H, problem))
    if not problem: break
    if attempt == 7 or not free or max(W, H) >= 200: raise SystemExit(problem + "; make the board larger or place the parts.")
    GREW = "where the parts did not fit"
    W = min(200.0, math.ceil(W * 1.15)); H = min(200.0, math.ceil(H * 1.15))
if SHRUNK and not GREW:
    # Then cut to what the parts take, the way a layout is finished: their extent and a margin, and
    # placed again there. A long DIP with a header beside it is wide and flat, not a smaller square.
    _rs = [rect(p) for p in parts]
    _w = float(math.ceil(min(W, max(r[2] for r in _rs) - min(r[0] for r in _rs) + 2 * (EDGE + 1.5))))
    _h = float(math.ceil(min(H, max(r[3] for r in _rs) - min(r[1] for r in _rs) + 2 * (EDGE + 1.5))))
    if _w * _h < 0.9 * W * H:
        _before = (W, H, [(p.x, p.y, p.rot) for p in parts])
        W, H = _w, _h
        place()
        if placement_problem():
            W, H = _before[0], _before[1]
            for p, (x, y, r) in zip(parts, _before[2]): p.x, p.y, p.rot = x, y, r
def place_labels():
    # Every reference reads upright, next to its part, never over a pad, another part, another
    # label or the edge: the first free spot of above, below, right, left; smaller if it must; and
    # where nothing is free (a dense corner), the reference stays on the fabrication layer only.
    taken = [rect(q) for q in parts]
    pads = []
    for q in parts:
        for pd in q.fpo.Pads():
            b = pd.GetBoundingBox(); pads.append((tomm(b.GetX()) - 0.15, tomm(b.GetY()) - 0.15, tomm(b.GetRight()) + 0.15, tomm(b.GetBottom()) + 0.15))
    # The other parts' own silkscreen too (outlines, the + of an electrolytic, pin-1 marks).
    silk = {}
    for q in parts:
        for g in q.fpo.GraphicalItems():
            if g.GetLayer() == pcbnew.F_SilkS and g.GetClass() != "PCB_FIELD":
                b = g.GetBoundingBox(); silk.setdefault(q.ref, []).append((tomm(b.GetX()) - 0.1, tomm(b.GetY()) - 0.1, tomm(b.GetRight()) + 0.1, tomm(b.GetBottom()) + 0.1))
    labels = []
    def hits(r, boxes): return any(min(r[2], o[2]) > max(r[0], o[0]) and min(r[3], o[3]) > max(r[1], o[1]) for o in boxes)
    for p in sorted(parts, key=lambda q: -len(q.libpads)):
        t = p.fpo.Reference(); t.SetVisible(True); t.SetLayer(pcbnew.F_SilkS); t.SetKeepUpright(True)
        x0, y0, x1, y1 = rect(p); cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        others = [r for r, q in zip(taken, parts) if q is not p] + [b for ref, bs in silk.items() if ref != p.ref for b in bs]
        placed = False
        for size in (1.0, 0.8):
            t.SetTextSize(V(size, size)); t.SetTextThickness(mm(size * 0.15)); t.SetTextAngleDegrees(0)
            tw = 0.95 * size * len(p.ref) + 0.4; th = size + 0.4
            for x, y in ((cx, y0 - th / 2 - 0.1), (cx, y1 + th / 2 + 0.1), (x1 + tw / 2 + 0.15, cy), (x0 - tw / 2 - 0.15, cy)):
                r = (x - tw / 2, y - th / 2, x + tw / 2, y + th / 2)
                if r[0] < EDGE + 0.3 or r[1] < EDGE + 0.3 or r[2] > W - EDGE - 0.3 or r[3] > H - EDGE - 0.3: continue
                if hits(r, others) or hits(r, pads) or hits(r, labels): continue
                t.SetPosition(V(x, y)); labels.append(r); placed = True; break
            if placed: break
        if not placed:
            t.SetLayer(pcbnew.F_Fab); t.SetTextSize(V(0.6, 0.6)); t.SetPosition(V(cx, cy))
for p in parts:
    p.fpo.SetPosition(V(p.x, p.y)); p.fpo.SetOrientationDegrees(p.rot)
for p in parts:
    for pd in p.fpo.Pads():
        for num, in p.pads:
            if p.padmap.get(num, num) == pd.GetNumber():
                i = pin_net.get("%s.%s" % (p.ref, num))
                if i is not None: pd.SetNet(NETS[nets[i]["name"]])
# Contacts a connector ties together inside itself share the net the design gives one of them: USB-C
# has four ground and four VBUS contacts, and its footprint stacks pairs of them so close their pads
# are within any clearance. So does a pad the footprint draws over another one.
for p in parts:
    pads = [pd for pd in p.fpo.Pads() if pd.GetNumber()]
    groups = [("A1", "A12", "B1", "B12"), ("A4", "A9", "B4", "B9")] if "USB_C" in p.fpo.GetFPIDAsString() else []
    for group in groups:
        named = {pd.GetNetname() for pd in pads if pd.GetNumber() in group and pd.GetNetname()}
        if len(named) == 1:
            name = named.pop()
            for pd in pads:
                if pd.GetNumber() in group and not pd.GetNetname(): pd.SetNet(NETS[name])
    for pd in pads:
        if pd.GetNetname(): continue
        touching = {q.GetNetname() for q in pads if q.GetNetname() and q.GetLayerSet().Contains(pcbnew.F_Cu) == pd.GetLayerSet().Contains(pcbnew.F_Cu)
                    and pd.GetEffectiveShape(pcbnew.F_Cu).Collide(q.GetEffectiveShape(pcbnew.F_Cu), 0)}
        if len(touching) == 1: pd.SetNet(NETS[touching.pop()])
    for pd in pads:
        key = "%s.%s" % (p.ref, pd.GetNumber())
        if not p.padmap and pd.GetNetname() and key not in pin_net and pd.GetNumber() in [n for n, in p.pads]:
            pin_net[key] = next(i for i, n in enumerate(nets) if n["name"] == pd.GetNetname())
place_labels()
say("Placed %d parts on %.0f x %.0f mm%s." % (len(parts), W, H, " (%s)" % SHRUNK if SHRUNK and not GREW else "" if (W, H) == ASKED else " (grown from %.0f x %.0f)" % ASKED))
`;

/** Routes with Freerouting, pours and fills the zones, checks, exports and renders. */
export const KICAD_FINISH = String.raw`
# A known chip with its supply or ground pins on other nets (other pin numbers than its datasheet's,
# or a pin taken for another function): no routing makes that board work, so it stops here, in
# seconds, with the pins to use.
GROSS = [e for e in ERC_FAILED if re.search(r" (ground|supply pins|unused pins|(VCC|AVCC|GND|VIN|VDD|VSS|V\+|COM) connected)$", e["rule"])]
if GROSS:
    raise SystemExit("Not routed: a chip has its supply or ground pins on the wrong nets (%s). " % ", ".join(e["detail"] for e in GROSS[:3]) + "; ".join(e["detail"] for e in ERC_FAILED[:10]))

# ---- outline: the board's edge with rounded corners ---------------------------------------------
def edge_cuts():
    rad = min(1.0, W / 10, H / 10)
    def seg(a, b):
        s = pcbnew.PCB_SHAPE(board); s.SetShape(pcbnew.SHAPE_T_SEGMENT); s.SetLayer(pcbnew.Edge_Cuts); s.SetWidth(mm(0.1))
        s.SetStart(V(*a)); s.SetEnd(V(*b)); board.Add(s)
    def arc(cx, cy, sx, sy):
        s = pcbnew.PCB_SHAPE(board); s.SetShape(pcbnew.SHAPE_T_ARC); s.SetLayer(pcbnew.Edge_Cuts); s.SetWidth(mm(0.1))
        s.SetCenter(V(cx, cy)); s.SetStart(V(sx, sy)); s.SetArcAngleAndEnd(pcbnew.EDA_ANGLE(90, pcbnew.DEGREES_T), True); board.Add(s)
    seg((rad, 0), (W - rad, 0)); seg((W, rad), (W, H - rad)); seg((W - rad, H), (rad, H)); seg((0, H - rad), (0, rad))
    for cx, cy, sx, sy in ((rad, rad, 0, rad), (W - rad, rad, W - rad, 0), (W - rad, H - rad, W, H - rad), (rad, H - rad, rad, H)):
        arc(cx, cy, sx, sy)
edge_cuts()
title = (P.get("title") or "").strip()
def place_title():
    # The name on the back, where no pad or hole of the back side is: the first free of a few spots.
    if not title: return
    holes = []
    for q in parts:
        for pd in q.fpo.Pads():
            if pd.GetAttribute() != pcbnew.PAD_ATTRIB_SMD or pd.IsOnLayer(pcbnew.B_Cu):
                b = pd.GetBoundingBox(); holes.append((tomm(b.GetX()) - 0.3, tomm(b.GetY()) - 0.3, tomm(b.GetRight()) + 0.3, tomm(b.GetBottom()) + 0.3))
    text = title[:40]
    for size in (1.2, 1.0, 0.8):
        tw, th = 0.95 * size * len(text) + 0.6, size + 0.6
        for x, y in ((W / 2, H / 2), (W / 2, H - 2.5), (W / 2, 2.5), (W / 2, H * 0.3), (W / 2, H * 0.7)):
            r = (x - tw / 2, y - th / 2, x + tw / 2, y + th / 2)
            if r[0] < EDGE + 0.5 or r[2] > W - EDGE - 0.5 or r[1] < EDGE + 0.5 or r[3] > H - EDGE - 0.5: continue
            if any(min(r[2], o[2]) > max(r[0], o[0]) and min(r[3], o[3]) > max(r[1], o[1]) for o in holes): continue
            t = pcbnew.PCB_TEXT(board); t.SetText(text); t.SetLayer(pcbnew.B_SilkS); t.SetMirrored(True)
            t.SetTextSize(V(size, size)); t.SetTextThickness(mm(size * 0.15)); t.SetPosition(V(x, y)); board.Add(t)
            return
place_title()
pcbnew.SaveBoard(BOARD_FILE, board)

# ---- routing: Freerouting, with each net's width ------------------------------------------------
def width_of(n): return float(n.get("width_mm") or (PW if n.get("class") == "power" else TW))
def sexpr_blocks(text, head):
    # The (head ...) blocks of a Specctra file, with where each starts and ends.
    out = []; i = 0
    while True:
        i = text.find("(" + head + " ", i)
        if i < 0: return out
        depth = 0
        for j in range(i, len(text)):
            if text[j] == "(": depth += 1
            elif text[j] == ")":
                depth -= 1
                if depth == 0: out.append((i, j + 1)); break
        i = j + 1
def fanout(b):
    # A fine-pitch chip's pins on a plane poured on both sides reach it through a via just past the
    # pin, laid before the router starts, as a designer fans a chip out. Routed among the rest, the
    # pins around it took the room: a BMS chip's ground pin stayed on a sliver no via fit on.
    both = {z["net"] for z in POURS if covers_board(z) and z["layer"] == "B.Cu"} & {z["net"] for z in POURS if covers_board(z) and z["layer"] == "F.Cu"}
    if not both: return 0
    allpads = [(pd, pd.GetBoundingBox()) for pd in b.GetPads()]
    r = VIA_D / 2 + max(CLR, 0.2)
    made = 0
    for f in b.GetFootprints():
        smd = [pd for pd in f.Pads() if pd.GetAttribute() == pcbnew.PAD_ATTRIB_SMD and pd.GetNumber()]
        if len(smd) < 8: continue
        pts = [(tomm(pd.GetPosition().x), tomm(pd.GetPosition().y)) for pd in smd]
        pitch = min(math.hypot(a[0] - c[0], a[1] - c[1]) for i, a in enumerate(pts) for c in pts[i + 1:])
        if pitch > 0.8: continue
        cx = sum(x for x, _ in pts) / len(pts); cy = sum(y for _, y in pts) / len(pts)
        for pd, (px, py) in zip(smd, pts):
            if pd.GetNetname() not in both: continue
            bb = pd.GetBoundingBox(); w, h = tomm(bb.GetWidth()), tomm(bb.GetHeight())
            d = (math.copysign(1, px - cx), 0) if w >= h else (0, math.copysign(1, py - cy))
            tw = min(TW, w, h); name = pd.GetNetname()
            def clear_at(x, y, keep):
                if not (EDGE + keep < x < W - EDGE - keep and EDGE + keep < y < H - EDGE - keep): return False
                for o, ob in allpads:
                    if o.GetNetname() == name: continue
                    dx = max(tomm(ob.GetX()) - x, 0, x - tomm(ob.GetRight())); dy = max(tomm(ob.GetY()) - y, 0, y - tomm(ob.GetBottom()))
                    if math.hypot(dx, dy) < keep: return False
                return True
            # Just past the pin first; where a part sits there, further out and a little to the side,
            # with the whole stub to it clear: a BMS chip's ground pin, a part in front of it, kept only
            # a sliver of top copper that no via tied to the plane.
            # Under the chip, between its rows of pins, where nothing but its own body is: a via there
            # is how a ground pin with a part in front of it is tied by hand.
            spot = None
            tries = [(1, e, s) for e in (0.0, 0.4, 0.8, 1.2, 1.6) for s in (0.0, 0.5, -0.5, 1.0, -1.0)] + [(-1, e, 0.0) for e in (0.0, 0.3, 0.6)]
            for way, extra, side in tries:
                off = way * (max(w, h) / 2 + r + 0.05 + extra)
                vx, vy = px + d[0] * off - d[1] * side, py + d[1] * off + d[0] * side
                if not clear_at(vx, vy, r): continue
                n = max(2, int(math.hypot(vx - px, vy - py) / 0.2))
                if all(clear_at(px + (vx - px) * i / n, py + (vy - py) * i / n, tw / 2 + CLR) for i in range(1, n)):
                    spot = (vx, vy); break
            if not spot: continue
            vx, vy = spot
            net = pd.GetNet()
            t = pcbnew.PCB_TRACK(b); t.SetStart(V(px, py)); t.SetEnd(V(vx, vy)); t.SetWidth(mm(tw)); t.SetLayer(pcbnew.F_Cu); t.SetNet(net); t.SetLocked(True); b.Add(t)
            v = pcbnew.PCB_VIA(b); v.SetPosition(V(vx, vy)); v.SetWidth(mm(VIA_D)); v.SetDrill(mm(VIA_H)); v.SetNet(net); v.SetLocked(True); b.Add(v)
            made += 1
    return made
def route(seconds, passes, keep=False):
    # keep: the tracks on the board stay and the router only finishes what is open (and moves what
    # is in its way), instead of starting again from nothing.
    b = pcbnew.LoadBoard(BOARD_FILE)
    if not keep:
        for tr in list(b.GetTracks()): b.Delete(tr)
        fanout(b)
    # The pours go on first: KiCad hands them to the router as planes, and the router joins each
    # pin to its plane (through a via where it must) instead of running the plane net as tracks.
    add_zones(b, routing=True)
    dsn = WORK + "/board.dsn"; ses = WORK + "/board.ses"
    if os.path.exists(ses): os.remove(ses)
    if not pcbnew.ExportSpecctraDSN(b, dsn): raise SystemExit("KiCad could not write the routing file.")
    text = open(dsn).read()
    via = 'Via[0-1]_%d:%d_um' % (round(VIA_D * 1000), round(VIA_H * 1000))
    text = re.sub(r'"?Via\[0-1\]_\d+:\d+_um"?', '"%s"' % via, text)
    text = re.sub(r'\(padstack "%s"\s*\(shape \(circle F\.Cu \d+[^)]*\)\)\s*\(shape \(circle B\.Cu \d+[^)]*\)\)' % re.escape(via),
                  '(padstack "%s" (shape (circle F.Cu %d 0 0)) (shape (circle B.Cu %d 0 0))' % (via, round(VIA_D * 1000), round(VIA_D * 1000)), text)
    groups = {}
    # The router lays a net at one width, and a 2 mm track cannot reach a 0.6 mm pin between other
    # pins: it routes each net no wider than its narrowest pad, and widen() brings the track to the
    # width its current needs wherever there is room (narrow at the pins, wide along the way).
    narrowest = {}
    for pd in b.GetPads():
        if not pd.GetNetname(): continue
        s = pd.GetSize(pcbnew.F_Cu if pd.IsOnLayer(pcbnew.F_Cu) else pcbnew.B_Cu)
        narrowest[pd.GetNetname()] = min(narrowest.get(pd.GetNetname(), 1e9), tomm(min(s.x, s.y)))
    for n in nets:
        w = route_width(n)
        w = min(w, max(TW, narrowest.get(n["name"], w)))
        groups.setdefault(round(w * 1000), []).append(n["name"])
    blocks = sexpr_blocks(text, "class")
    if blocks:
        a, z = blocks[0]; a2 = blocks[-1][1]
        q = lambda s: s if re.fullmatch(r"[A-Za-z0-9_.]+", s) else '"%s"' % s
        new = "\n".join('(class w%d %s (circuit (use_via "%s")) (rule (width %d) (clearance %d)))' % (w, " ".join(q(x) for x in names), via, w, round(CLR * 1000)) for w, names in sorted(groups.items()))
        text = text[:a] + new + text[a2:]
    text = re.sub(r"\(structure", "(structure", text, count=1)
    open(dsn, "w").write(text)
    if os.environ.get("REALITY_DEBUG"): shutil.copy(dsn, "/output/board.dsn")
    cmd = ["java", "-Djava.awt.headless=true", "-jar", "/opt/freerouting/freerouting.jar", "-de", dsn, "-do", ses,
           "-da", "--gui.enabled=false", "--router.max_passes=%d" % passes,
           "--router.optimizer.max_passes=%d" % int(P.get("optimizer_passes", 20)),
           "--router.job_timeout=%02d:%02d:%02d" % (int(seconds) // 3600, int(seconds) % 3600 // 60, int(seconds) % 60)]
    t = time.time()
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=seconds + 60)
        log = r.stdout + r.stderr
    except subprocess.TimeoutExpired as e:
        log = "timeout"
    if not os.path.exists(ses): return None, "Freerouting gave no result (%s)" % log.strip().splitlines()[-1][:200] if log.strip() else "no output"
    if not pcbnew.ImportSpecctraSES(b, ses): return None, "KiCad could not read the routed result."
    widen(b)
    pcbnew.SaveBoard(BOARD_FILE, b)
    return round(time.time() - t, 1), None
def drop_dangling(report):
    # Freerouting, short of time, can leave a stub of hundredths of a millimetre that ends on nothing:
    # KiCad warns of a dangling track. The short tracks its own check names as dangling are part of no
    # connection, and go (by KiCad's ids, since only KiCad knows what it counts as joined).
    ids = {i.get("uuid") for v in report.get("violations", []) if v.get("type") == "track_dangling" for i in v.get("items", [])}
    if not ids: return False
    b = pcbnew.LoadBoard(BOARD_FILE); gone = 0
    for t in list(b.GetTracks()):
        if t.GetClass() == "PCB_TRACK" and t.m_Uuid.AsString() in ids and t.GetLength() < mm(0.5):
            b.Delete(t); gone += 1
    if gone: pcbnew.SaveBoard(BOARD_FILE, b)
    return gone > 0
def route_width(n):
    # A plane carries the current; its tracks only join pins to it, so they stay short and narrower.
    w = width_of(n)
    if n["name"] in TRACKED: return max(TW, min(w, 1.0))
    if n["name"] in PLANE: return min(w, max(TW, 0.8))
    return w
NECKS = {}
def widen(b):
    # Each track the router laid narrower than its net wants, cut in pieces of under a millimetre and
    # each piece made as wide as it can be (up to what the net wants) clear of every other net's
    # copper and the board edge. What stays narrower is recorded: the narrowest width and its length.
    NECKS.clear()
    want = {n["name"]: mm(route_width(n)) for n in nets}
    clr = mm(CLR); lo, hi_x, hi_y = mm(EDGE), mm(W - EDGE), mm(H - EDGE)
    pieces = []
    for t in [t for t in b.GetTracks() if t.GetClass() == "PCB_TRACK"]:
        goal = want.get(t.GetNetname(), 0)
        if goal <= t.GetWidth(): continue
        a, z, w0, layer, net = t.GetStart(), t.GetEnd(), t.GetWidth(), t.GetLayer(), t.GetNet()
        k = max(1, int(math.ceil(tomm(t.GetLength()) / 0.8)))
        pts = [pcbnew.VECTOR2I(int(round(a.x + (z.x - a.x) * i / k)), int(round(a.y + (z.y - a.y) * i / k))) for i in range(k + 1)]
        b.Delete(t)
        for i in range(k):
            s = pcbnew.PCB_TRACK(b); s.SetStart(pts[i]); s.SetEnd(pts[i + 1]); s.SetWidth(w0); s.SetLayer(layer); s.SetNet(net)
            b.Add(s); pieces.append((s, goal, w0))
    if not pieces: return
    # Everything copper, in 4 mm cells, so a piece is only tested against what is near it.
    cell = mm(4); grid = {}
    def cells(box):
        for cx in range(box.GetLeft() // cell, box.GetRight() // cell + 1):
            for cy in range(box.GetTop() // cell, box.GetBottom() // cell + 1): yield (cx, cy)
    items = [(pd, pd.GetBoundingBox()) for pd in b.GetPads()] + [(t, t.GetBoundingBox()) for t in b.GetTracks()]
    for it, box in items:
        box.Inflate(mm(3))
        for c in cells(box): grid.setdefault(c, []).append(it)
    for s, goal, w0 in pieces:
        layer, code = s.GetLayer(), s.GetNetCode()
        near = {id(o): o for c in cells(s.GetBoundingBox()) for o in grid.get(c, [])}.values()
        others = [o for o in near if o is not s and (o.GetNetCode() != code or code == 0) and o.IsOnLayer(layer)]
        p, q = s.GetStart(), s.GetEnd()
        best = w0
        for w in sorted({goal, int(goal * 0.8), int(goal * 0.6), int(goal * 0.45), int(goal * 0.3)}, reverse=True):
            if w <= w0: break
            if min(p.x, q.x) - w // 2 < lo or min(p.y, q.y) - w // 2 < lo or max(p.x, q.x) + w // 2 > hi_x or max(p.y, q.y) + w // 2 > hi_y: continue
            s.SetWidth(w)
            mine = s.GetEffectiveShape(layer)
            if not any(mine.Collide(o.GetEffectiveShape(layer), clr) for o in others):
                best = w; break
        s.SetWidth(best)
        if s.GetWidth() < goal:
            name = s.GetNetname(); got = NECKS.setdefault(name, [tomm(goal), 1e9, 0.0])
            got[1] = min(got[1], tomm(s.GetWidth())); got[2] += tomm(s.GetLength())

# ---- copper zones, filled by KiCad ----------------------------------------------------------------
def add_zones(b, routing=False):
    # For routing only the planes the pins join: a net poured on both sides joins its bottom plane;
    # the top pour of that net goes on afterwards, as copper the stitching ties in, since tracks
    # would cut it into pieces a pin could be left on.
    for z in list(b.Zones()): b.Delete(z)
    both = {z["net"] for z in POURS if z["layer"] == "B.Cu"} & {z["net"] for z in POURS if z["layer"] == "F.Cu"}
    for zi, zs in enumerate(POURS):
        if routing and zs["layer"] == "F.Cu" and zs["net"] in both: continue
        if routing and zs["net"] in TRACKED: continue
        net = b.FindNet(zs["net"])
        if net is None: raise SystemExit("A pour names net %s, which the board does not have." % zs["net"])
        z = pcbnew.ZONE(b); z.SetLayer(pcbnew.F_Cu if zs["layer"] == "F.Cu" else pcbnew.B_Cu); z.SetNet(net)
        r = zs.get("rect") or [0, 0, W, H]
        x0, y0 = max(r[0], 0) + EDGE, max(r[1], 0) + EDGE; x1, y1 = min(r[2], W) - EDGE, min(r[3], H) - EDGE
        o = z.Outline(); o.NewOutline()
        for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1)): o.Append(mm(x), mm(y))
        z.SetLocalClearance(mm(max(CLR, 0.3))); z.SetMinThickness(mm(0.25))
        z.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_ALWAYS)
        z.SetAssignedPriority(int(zs.get("priority", len(POURS) - zi)))
        # Power nets join their pads solidly (they carry current); others through thermal spokes.
        if zs["net"] in POWER: z.SetPadConnection(pcbnew.ZONE_CONNECTION_FULL)
        else: z.SetPadConnection(pcbnew.ZONE_CONNECTION_THERMAL); z.SetThermalReliefGap(mm(0.5)); z.SetThermalReliefSpokeWidth(mm(0.5))
        b.Add(z)
def fill(path):
    b = pcbnew.LoadBoard(path)
    b.BuildConnectivity()
    zones = b.Zones()
    pcbnew.ZONE_FILLER(b).Fill(zones)
    pcbnew.SaveBoard(path, b)
    return pcbnew.LoadBoard(path)
def pour():
    # Fill; where a net is poured on both sides, stitching vias on a grid tie the two together (and
    # every piece of the top pour to the bottom), then fill again around them.
    b = pcbnew.LoadBoard(BOARD_FILE); add_zones(b); pcbnew.SaveBoard(BOARD_FILE, b)
    b = fill(BOARD_FILE)
    both = {}
    for z in b.Zones(): both.setdefault(z.GetNetname(), {})[z.GetLayer()] = z
    added = 0
    keep = VIA_D / 2 + max(CLR, 0.3) + 0.1
    # A board poured before (a round finished on its own tracks) has its stitching already.
    have = [(tomm(v.GetPosition().x), tomm(v.GetPosition().y)) for v in b.GetTracks() if v.GetClass() == "PCB_VIA"]
    def taken(x, y): return any(abs(x - hx) < VIA_D and abs(y - hy) < VIA_D for hx, hy in have)
    for name, layers in both.items():
        if pcbnew.F_Cu not in layers or pcbnew.B_Cu not in layers: continue
        net = b.FindNet(name); top, bottom = layers[pcbnew.F_Cu], layers[pcbnew.B_Cu]
        step = float(P.get("stitch_mm", 6.0))
        y = EDGE + step / 2
        while y < H - EDGE:
            x = EDGE + step / 2
            while x < W - EDGE:
                ring = [(x, y)] + [(x + keep * math.cos(a), y + keep * math.sin(a)) for a in [k * math.pi / 4 for k in range(8)]]
                if not taken(x, y) and all(top.HitTestFilledArea(pcbnew.F_Cu, V(px, py), 0) and bottom.HitTestFilledArea(pcbnew.B_Cu, V(px, py), 0) for px, py in ring):
                    v = pcbnew.PCB_VIA(b); v.SetPosition(V(x, y)); v.SetWidth(mm(VIA_D)); v.SetDrill(mm(VIA_H)); v.SetNet(net)
                    b.Add(v); added += 1
                x += step
            y += step
        # A piece of the top pour the grid missed (between parts, narrower than the grid) gets its own
        # via where one fits: without one it is copper tied to the bottom by nothing, and open.
        ties = [t.GetPosition() for t in b.GetTracks() if t.GetClass() == "PCB_VIA" and t.GetNetname() == name]
        ties += [pd.GetPosition() for pd in b.GetPads() if pd.GetNetname() == name and pd.GetAttribute() == pcbnew.PAD_ATTRIB_PTH]
        polys = top.GetFilledPolysList(pcbnew.F_Cu)
        for k in range(polys.OutlineCount()):
            piece = polys.COutline(k)
            if any(piece.PointInside(q) for q in ties): continue
            bb = piece.BBox(); x0, y0, x1, y1 = tomm(bb.GetX()), tomm(bb.GetY()), tomm(bb.GetRight()), tomm(bb.GetBottom())
            spot = None; yy = y0 + keep
            while spot is None and yy < y1 - keep:
                xx = x0 + keep
                while xx < x1 - keep:
                    ring = [(xx, yy)] + [(xx + keep * math.cos(a), yy + keep * math.sin(a)) for a in [j * math.pi / 4 for j in range(8)]]
                    if piece.PointInside(V(xx, yy)) and all(top.HitTestFilledArea(pcbnew.F_Cu, V(px, py), 0) and bottom.HitTestFilledArea(pcbnew.B_Cu, V(px, py), 0) for px, py in ring):
                        spot = (xx, yy); break
                    xx += 0.5
                yy += 0.5
            if spot:
                v = pcbnew.PCB_VIA(b); v.SetPosition(V(*spot)); v.SetWidth(mm(VIA_D)); v.SetDrill(mm(VIA_H)); v.SetNet(net)
                b.Add(v); added += 1; ties.append(V(*spot))
    if added:
        pcbnew.SaveBoard(BOARD_FILE, b)
        fill(BOARD_FILE)
    return added
POWER = {n["name"] for n in nets if n.get("class") == "power"} | {pp["net"] for pp in (P.get("power_paths") or [])}

def drc():
    out = WORK + "/drc.json"
    subprocess.run(["kicad-cli", "pcb", "drc", "--format", "json", "--severity-all", "--units", "mm", "-o", out, BOARD_FILE], capture_output=True, text=True, timeout=300)
    d = json.load(open(out))
    # Footprints Reality draws itself are in no KiCad library table; that is not a fault of the board.
    found = [v for v in d.get("violations", []) if not (v.get("type") == "lib_footprint_issues" and "Reality" in v.get("description", ""))]
    errors = [v for v in found if v.get("severity") == "error"]
    warnings = [v for v in found if v.get("severity") != "error"]
    return d, errors, warnings, d.get("unconnected_items", [])

# Route. A pour that broke into pieces gets its net run as tracks too; what stays open gets more
# router passes; only then more room (and a new placement).
ROUTING_ERRORS = {"clearance", "tracks_crossing", "shorting_items", "hole_clearance", "copper_edge_clearance",
                  "track_width", "via_diameter", "annular_width", "drill_out_of_range", "hole_to_hole", "track_dangling",
                  "via_dangling", "zones_intersect", "isolated_copper", "starved_thermal"}
def open_nets(items):
    return sorted({m for it in items for i in it.get("items", []) for m in re.findall(r"\[([^\]]+)\]", i.get("description", ""))})
budget = float(P.get("routing_seconds", 240))
# Routing as a whole has a limit, inside what the run may take: three rounds of what one round may
# take, and time left for the pours, KiCad's check and the renders. What is open when it is spent is
# reported as open; a dense board was cut off with nothing to show after twenty minutes.
ROUTE_END = time.time() + min(3 * budget, max(120.0, 1200.0 - 330.0 - (time.time() - T0)))
def time_left(): return ROUTE_END - time.time()
# A pour the design drew by rect over parts the placer put is not where it was drawn for: such a net
# runs as tracks from the first round, and its pour goes on afterwards as copper beside them. Routed
# into it, it broke into pieces one net per round, and each round of minutes moved what was open
# around (a BMS board: four rounds, eight open).
TRACKED = {z["net"] for z in POURS if z.get("rect") and not covers_board(z)
           and any(refs[a.split(".", 1)[0]] in free for n in nets if n["name"] == z["net"] for a in n["pins"] if a.split(".", 1)[0] in refs)}
if TRACKED: say("  %s run as tracks, their pours on top: drawn by rect, over parts placed here" % ", ".join(sorted(TRACKED)))
passes = int(P.get("router_passes", 100)); tries = 0; size = 0
# A round that leaves no fewer open than the one before ends the retrying: the router has found what
# it finds on this placement, and another round of minutes would only wait. A first round is short
# (a clean board routes in seconds); only a round that made progress gets the full budget again.
last_open = None
# The best round so far: a later round (another net as tracks, a larger board) can leave more open,
# and what comes out is the best the router found, not the last thing it tried.
BEST = None
def keep_best():
    global BEST
    routed_wrong = [e for e in errors if e.get("type") in ROUTING_ERRORS]
    score = (len(unconnected) + len(routed_wrong), len(unconnected))
    if BEST is None or score < BEST[0]:
        shutil.copy(BOARD_FILE, WORK + "/best.kicad_pcb")
        BEST = (score, W, H, report, errors, warnings, unconnected, [(p.x, p.y, p.rot) for p in parts], GREW)
        return True
    return False
def mend():
    # A round that left a few connections open is finished, not routed again: its tracks stay and
    # the router joins what is open on top of them. Routed again from nothing, a BMS board went from
    # two open to six, and to a larger board, where finishing would have closed the two. (Tearing out
    # the open nets and every track near them first left more open than it closed: 1 to 3, 1 to 2.)
    global report, errors, warnings, unconnected
    if BEST is None or not 0 < len(BEST[6]) <= 8 or BEST[7] != [(p.x, p.y, p.rot) for p in parts]: return False
    for k in range(3):
        if time_left() < 75: return False
        shutil.copy(WORK + "/best.kicad_pcb", BOARD_FILE)
        took, problem = route(min(90.0, time_left() - 45), 100, keep=True)
        if problem is not None: say("  Finishing: %s" % problem); return False
        pour()
        report, errors, warnings, unconnected = drc()
        for _ in range(3):
            if not drop_dangling(report): break
            report, errors, warnings, unconnected = drc()
        say("Finishing the best round (%d): %s s, %d unconnected" % (k + 1, took, len(unconnected)))
        for it in unconnected[:4]: say("  open:", " / ".join(i.get("description", "") for i in it.get("items", [])))
        better = keep_best()
        if BEST[0][0] == 0: return True
        if not better: return False
    return False
while True:
    took, problem = route(max(30.0, min(150.0 if tries == 0 else budget, budget / (1 if size == 0 else 2), time_left())), passes)
    if problem is not None: say("Routing round %d: %s" % (size + 1, problem))
    if problem is None:
        pour()
        report, errors, warnings, unconnected = drc()
        for _ in range(3):
            if not drop_dangling(report): break
            report, errors, warnings, unconnected = drc()
        say("Routing (size %d, %d passes): %s s, %d unconnected, KiCad errors: %s" % (size + 1, passes, took, len(unconnected), sorted({e.get("type") for e in errors}) or "none"))
        for it in unconnected[:4]: say("  open:", " / ".join(i.get("description", "") for i in it.get("items", [])))
        # Routing mends what routing made; a courtyard overlap between parts the bot pinned is its own to
        # move, reported, not a reason for more room.
        routed_wrong = [e for e in errors if e.get("type") in ROUTING_ERRORS]
        keep_best()
        if not unconnected and not routed_wrong: break
        if time_left() < 45:
            say("  The routing time is spent; what is still open is reported as open.")
            break
        broken = {m for it in unconnected for i in it.get("items", []) for m in re.findall(r"Zone \[([^\]]+)\]", i.get("description", ""))} - TRACKED
        # A plane poured on both sides is not run as tracks for a piece of it: stitching ties its pieces,
        # and eighteen ground pins as tracks crowded a BMS chip until more was open than before.
        both_planes = {z["net"] for z in POURS if covers_board(z) and z["layer"] == "B.Cu"} & {z["net"] for z in POURS if covers_board(z) and z["layer"] == "F.Cu"}
        broken -= both_planes
        # A plane net whose pins did not reach the plane (no room for a via at a fine-pitch chip)
        # runs as tracks too: pin to pin beside the chip, where a via does not fit.
        at_pins = {m for it in unconnected if any("pad " in i.get("description", "").lower() for i in it.get("items", []))
                   for i in it.get("items", []) for m in re.findall(r"\[([^\]]+)\]", i.get("description", ""))}
        unreached = (at_pins & PLANE) - TRACKED - broken
        if (broken or unreached) and tries < 4:
            TRACKED |= broken | unreached; tries += 1; last_open = len(unconnected)
            if broken: say("  %s also runs as tracks: its pour broke into pieces" % ", ".join(sorted(broken)))
            if unreached: say("  %s also runs as tracks: pins did not reach its plane" % ", ".join(sorted(unreached)))
            continue
        progress = last_open is None or len(unconnected) < last_open
        last_open = len(unconnected)
        if not progress:
            say("  No fewer open than the round before: no more rounds on this placement")
        elif passes < 400 and tries < 4 and len(unconnected) > 3:
            passes *= 2; tries += 1
            continue
    if problem is None and mend(): break
    if size == 3 or not free or max(W, H) >= 200 or time_left() < 60: break
    size += 1; tries = 0; last_open = None; passes = int(P.get("router_passes", 100))
    if size == 1:
        # Before more room, another placement on the same: what stays open at a fine-pitch chip is
        # most often one capacitor turned the wrong way in front of its pins, which a placement from
        # another start does not repeat. A BMS board routed on its size in half the placements, and
        # every board it did not route on was enlarged when a second placement would have done.
        RESEED = 7919
        say("  Placed again on the same size: %s open on this placement" % ", ".join(open_nets(unconnected)) if problem is None else "  Placed again on the same size")
    else:
        if problem is not None: GREW = "where the router gave no result"
        elif open_nets(unconnected): GREW = "where %s did not route" % ", ".join(open_nets(unconnected))
        else: GREW = "where the routing left %s" % ", ".join(sorted({e.get("type", "") for e in routed_wrong}))
        W = min(200.0, math.ceil(W * 1.15)); H = min(200.0, math.ceil(H * 1.15))
    board = pcbnew.LoadBoard(BOARD_FILE)
    for p in parts: p.fpo = next(f for f in board.GetFootprints() if f.GetReference() == p.ref)
    for d_ in [d_ for d_ in board.GetDrawings() if d_.GetLayer() == pcbnew.Edge_Cuts]: board.Delete(d_)
    for tr in list(board.GetTracks()): board.Delete(tr)
    for z in list(board.Zones()): board.Delete(z)
    place()
    for p in parts: p.fpo.SetPosition(V(p.x, p.y)); p.fpo.SetOrientationDegrees(p.rot)
    place_labels(); edge_cuts(); pcbnew.SaveBoard(BOARD_FILE, board)
_last = None if problem is not None else (len(unconnected) + len([e for e in errors if e.get("type") in ROUTING_ERRORS]), len(unconnected))
# Of two rounds as good, the earlier: it is on the smaller board.
if BEST is not None and (_last is None or _last > BEST[0] or (_last == BEST[0] and (W, H) != (BEST[1], BEST[2]))):
    shutil.copy(WORK + "/best.kicad_pcb", BOARD_FILE)
    _, W, H, report, errors, warnings, unconnected, _pos, GREW = BEST
    for p, (x, y, r) in zip(parts, _pos): p.x, p.y, p.rot = x, y, r
    problem = None
    say("  The best round is kept: %d open" % len(unconnected))
if problem: raise SystemExit(problem)

# ---- what came out ------------------------------------------------------------------------------
b = pcbnew.LoadBoard(BOARD_FILE)
b.BuildConnectivity()
tracks = [t for t in b.GetTracks() if t.GetClass() == "PCB_TRACK"]
vias = [t for t in b.GetTracks() if t.GetClass() == "PCB_VIA"]
tlen = sum(tomm(t.GetLength()) for t in tracks)
unrouted_nets = open_nets(unconnected)
real_errors = [e for e in errors if e.get("type") not in ("silk_overlap",)]
pcbnew.SaveBoard("/output/board.kicad_pcb", b)
shutil.copy(BOARD_FILE.replace(".kicad_pcb", ".kicad_pro"), "/output/board.kicad_pro") if os.path.exists(BOARD_FILE.replace(".kicad_pcb", ".kicad_pro")) else None
json.dump(report, open("/output/kicad_drc.json", "w"))

def cli(*args, timeout=300):
    r = subprocess.run(["kicad-cli", *args], capture_output=True, text=True, timeout=timeout)
    return r.returncode == 0
say("Routing, pours and check done")
gdir = WORK + "/gerbers"; os.makedirs(gdir, exist_ok=True)
cli("pcb", "export", "gerbers", "--output", gdir + "/", BOARD_FILE)
cli("pcb", "export", "drill", "--output", gdir + "/", BOARD_FILE)
with zipfile.ZipFile("/output/gerbers.zip", "w", zipfile.ZIP_DEFLATED) as z:
    for f in sorted(os.listdir(gdir)): z.write(os.path.join(gdir, f), f)
say("Gerbers written")
# The renders took three quarters of a clean board's run (two minutes of raytracing). The views from
# above and below look the same without it (only the soft shadows go): KiCad's own shading, seconds
# each. The product shot keeps the raytracer, a little smaller. All three at once.
renders = []
jobs = []
for name, args in (("render_top.png", ["--side", "top", "--quality", "basic", "--width", "1600", "--height", "1200"]),
                   ("render_bottom.png", ["--side", "bottom", "--quality", "basic", "--width", "1600", "--height", "1200"]),
                   ("render_iso.png", ["--rotate", "-50,0,35", "--zoom", "0.75", "--quality", "high", "--width", "1280", "--height", "960"])):
    jobs.append((name, subprocess.Popen(["kicad-cli", "pcb", "render", *args, "--background", "transparent", "--output", "/output/" + name, BOARD_FILE],
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)))
for name, job in jobs:
    try:
        if job.wait(timeout=240) == 0 and os.path.exists("/output/" + name): renders.append(name)
    except subprocess.TimeoutExpired:
        job.kill()
renders = [n for n in ("render_top.png", "render_bottom.png", "render_iso.png") if n in renders]
say("Renders done")
schematic = None
try:
    sch = make_schematic(WORK + "/board.kicad_sch", title or "Board")
    shutil.copy(sch, "/output/schematic.kicad_sch")
    os.makedirs(WORK + "/sch", exist_ok=True)
    if cli("sch", "export", "svg", "--output", WORK + "/sch/", sch, timeout=120):
        svg = next((f for f in os.listdir(WORK + "/sch") if f.endswith(".svg")), None)
        if svg:
            shutil.copy(WORK + "/sch/" + svg, "/output/schematic.svg"); schematic = "schematic.svg"
    cli("sch", "export", "pdf", "--output", "/output/schematic.pdf", sch, timeout=120)
except Exception as e:
    say("The schematic could not be drawn: %s" % e)
say("Schematic drawn")
if P.get("step_model", True):
    # About the middle of the outline, on the underside of the board, as a slot of a sketch is drawn.
    _mid = pcbnew.LoadBoard(BOARD_FILE).GetBoardEdgesBoundingBox().GetCenter()
    cli("pcb", "export", "step", "--subst-models", "--user-origin", "%.4fx%.4fmm" % (pcbnew.ToMM(_mid.x), pcbnew.ToMM(_mid.y)), "--output", "/output/board.step", BOARD_FILE, timeout=300)

say("STEP model written")
rows = []
for p in parts:
    rows.append(["part", p.ref, p.spec["footprint"], p.fpo.GetFPIDAsString(), p.value, round(p.x, 3), round(p.y, 3), p.rot])
write_csv("result.csv", ["kind", "ref", "footprint", "library", "value", "x_mm", "y_mm", "rot"], rows)
write_csv("bom.csv", ["ref", "value", "footprint", "library"], [[p.ref, p.value, p.spec["footprint"], p.fpo.GetFPIDAsString()] for p in parts])
json.dump(dict(P, board={"width_mm": W, "height_mm": H}, engine="kicad9"), open("/output/design.json", "w"))

ok = not unconnected and not real_errors and not ERC_FAILED
summary({
    "model": "KiCad %s board: library footprints, placed by simulated annealing with connectors on their edges and small parts at the pins they serve, routed by Freerouting, copper zones filled by KiCad, judged by KiCad's own design-rule check" % pcbnew.Version(),
    "engine": "kicad9", "board_width_mm": W, "board_height_mm": H, "parts": len(parts), "nets": len(nets),
    "nets_routed": len(nets) - len(unrouted_nets), "unrouted": unrouted_nets, "unconnected_items": len(unconnected),
    "tracks": len(tracks), "vias": len(vias), "track_length_mm": tlen,
    "drc_violations": len(real_errors), "drc_warnings": len(warnings),
    "drc_kinds": sorted({e.get("type", "") for e in real_errors}), "warning_kinds": sorted({w.get("type", "") for w in warnings}),
    "clearance_mm": CLR, "track_mm": TW, "power_track_mm": PW, "via_dia_mm": VIA_D, "via_drill_mm": VIA_H,
    "pours": [{"net": z["net"], "layer": z["layer"]} for z in POURS], "power_paths": P.get("power_paths") or [],
    "electrical": ELECTRICAL, "renders": renders, "schematic": schematic, "design_ok": bool(ok), "routing_seconds": took,
    "footprints": sorted({p.fpo.GetFPIDAsString() for p in parts}), "resized": SHRUNK,
    # Where a net's track is narrower than its current wants (at fine pins, between parts): how narrow, over how long.
    "necks": {k: {"want_mm": round(v[0], 2), "min_mm": round(v[1], 2), "length_mm": round(v[2], 1)} for k, v in sorted(NECKS.items())},
    "placement": {p.ref: [round(p.x, 3), round(p.y, 3), p.rot] for p in parts},
})
print("%d parts, %d nets: %d of %d routed, %.1f mm of track, %d vias, %d design-rule errors (KiCad), %d unconnected, on a %.0f x %.0f mm board%s." % (
    len(parts), len(nets), len(nets) - len(unrouted_nets), len(nets), tlen, len(vias), len(real_errors), len(unconnected), W, H,
    "" if (W, H) == ASKED and not SHRUNK else " (%s)" % "; ".join(x for x in (SHRUNK, ("enlarged %s" % GREW) if GREW and SHRUNK else None, ("enlarged from %.0f x %.0f, %s" % (ASKED[0], ASKED[1], GREW)) if GREW and not SHRUNK else None) if x)))
`;

/**
 * The independent check, in a fresh container of the board image: the saved board is loaded, its
 * zones filled again, and judged by KiCad's own design-rule check; every pad's net is compared with
 * the design, the electrical rules run again on the board as it stands, and the engine's claims
 * must match what this finds.
 */
export const KICAD_CHECK = String.raw`
import shutil, subprocess
path = "/tmp/check/board.kicad_pcb"
os.makedirs("/tmp/check", exist_ok=True)
shutil.copy("/input/board.kicad_pcb", path)
b = pcbnew.LoadBoard(path); apply_rules(b); b.BuildConnectivity()
pcbnew.ZONE_FILLER(b).Fill(b.Zones()); pcbnew.SaveBoard(path, b)
subprocess.run(["kicad-cli", "pcb", "drc", "--format", "json", "--severity-all", "--units", "mm", "-o", "/tmp/check/drc.json", path], capture_output=True, text=True, timeout=300)
d = json.load(open("/tmp/check/drc.json"))
found = [v for v in d.get("violations", []) if not (v.get("type") == "lib_footprint_issues" and "Reality" in v.get("description", ""))]
errors = [v for v in found if v.get("severity") == "error"]
unconnected = d.get("unconnected_items", [])
mismatches = []
nets = P["nets"]
want = {}
for n in nets:
    for pin in n["pins"]: want[pin] = n["name"]
fps = {f.GetReference(): f for f in pcbnew.LoadBoard(path).GetFootprints()}
for s in P["parts"]:
    f = fps.get(s["ref"])
    if f is None: mismatches.append("%s is missing from the board" % s["ref"]); continue
    _, padmap = library_of(s["footprint"]) if ":" not in s["footprint"] else (None, {})
    have = {}
    for pd in f.Pads(): have.setdefault(pd.GetNumber(), set()).add(pd.GetNetname())
    for pin, net in want.items():
        ref, num = pin.split(".", 1)
        if ref != s["ref"]: continue
        got = have.get(padmap.get(num, num), set())
        if net not in got: mismatches.append("%s is on %s, the design says %s" % (pin, "/".join(sorted(got)) or "no net", net))
# The electrical rules again, on the parts where the board has them.
class Part: pass
parts = []; refs = {}; pin_net = {}
for ni, n in enumerate(nets):
    for pin in n["pins"]: pin_net[pin] = ni
for s in P["parts"]:
    f = fps.get(s["ref"])
    if f is None: continue
    p = Part(); p.ref = s["ref"]; p.fp = kind_of(s); p.value = s.get("value", ""); p.spec = s; p.fpo = f; p.padmap = {}
    q = f.GetPosition(); p.x, p.y = pcbnew.ToMM(q.x), pcbnew.ToMM(q.y)
    ours = sorted({pin.split(".", 1)[1] for pin in pin_net if pin.split(".", 1)[0] == p.ref})
    libpads = sorted({pd.GetNumber() for pd in f.Pads() if pd.GetNumber()}, key=lambda x: (len(x), x))
    p.pads = [(num,) for num in (ours if len(ours) >= len(libpads) else libpads)]
    parts.append(p); refs[p.ref] = p
`;

/** Ends the check: compares with the claims and writes the verdict. */
export const KICAD_CHECK_END = String.raw`
box = b.GetBoardEdgesBoundingBox()
size = (round(pcbnew.ToMM(box.GetWidth()), 1), round(pcbnew.ToMM(box.GetHeight()), 1))
claims = []
claim = CLAIM or {}
if claim.get("drc_violations") != len(errors): claims.append("the engine said %s design-rule errors, KiCad finds %d" % (claim.get("drc_violations"), len(errors)))
if claim.get("unconnected_items") != len(unconnected): claims.append("the engine said %s unconnected, KiCad finds %d" % (claim.get("unconnected_items"), len(unconnected)))
if abs(float(claim.get("board_width_mm", 0)) - size[0]) > 0.6 or abs(float(claim.get("board_height_mm", 0)) - size[1]) > 0.6:
    claims.append("the engine said %s x %s mm, the board is %s x %s mm" % (claim.get("board_width_mm"), claim.get("board_height_mm"), size[0], size[1]))
claimed_erc = (claim.get("electrical") or {}).get("passed")
if claimed_erc is not None and bool(claimed_erc) != bool(ELECTRICAL.get("passed")): claims.append("the engine's electrical verdict differs from the board's")
problems = []
if errors: problems.append("%d design-rule errors (%s)" % (len(errors), ", ".join(sorted({e.get("type", "") for e in errors}))))
if unconnected: problems.append("%d connections open" % len(unconnected))
if mismatches: problems.append("%d pads on another net than the design (%s)" % (len(mismatches), "; ".join(mismatches[:3])))
if ERC_FAILED: problems.append("electrical: " + "; ".join(e["detail"] for e in ERC_FAILED[:4]))
problems += claims
checked = len(found) + len(want) + len(ERC_PASSED) + len(ERC_FAILED)
note = ("KiCad %s re-checked the saved board with its zones filled again: %d design-rule errors, %d open connections, %d of %d pads on the design's nets, %d electrical rules from the parts' datasheets hold, %.1f x %.1f mm." % (
    pcbnew.Version(), len(errors), len(unconnected), len(want) - len(mismatches), len(want), len(ERC_PASSED), size[0], size[1]))
if ELECTRICAL.get("not_covered"):
    # A chip no rules know is not judged: said so, never counted as checked.
    note += " Not judged, no datasheet rules for: %s (a bot can teach them with propose_chip_rules)." % ", ".join(ELECTRICAL["not_covered"])
if problems: note = "Problems: " + "; ".join(problems) + ". " + note
verdict(not problems, checked, 0.0, mismatches + claims, note)
`;

export const PCB_KICAD_ENGINE: LabEngine = {
  name: 'pcb_design',
  domain: 'electronics',
  title: 'Printed circuit board',
  description:
    'Designs a two-layer printed circuit board in KiCad 9 the way a professional does: real KiCad library footprints with silkscreen, courtyards and 3D models; placement with connectors on their edges and small parts at the pins they serve; routing by Freerouting; copper pours filled by KiCad with stitching vias; judged by KiCad\x27s own design-rule check. Returns the KiCad board, Gerbers and drill files (gerbers.zip), a STEP model, a bill of materials and photo-real renders (top, bottom, 3D). Give board {width_mm, height_mm}, parts [{ref, footprint, value, at, rot, edge}] and nets [{name, pins:["U1.8","R1.1"], class:"power"|"signal", width_mm}]. A footprint is a short name: R/C/L/LED/D with 0402, 0603, 0805 or 1206 (e.g. R0603), SOIC8/14/16, TSSOP14/16/20, TQFP32/44/48/64, PQFN5X6, SOT223, SOD123, R2512, XTAL3225 (crystal between pads 1 and 3; pads 2 and 4 are its lid, to ground), CAPE8/10 (electrolytics), L_SMD6, SW_TACT, JST<n> (JST GH), PAD_TH<d> (one through-hole pad, d = drill in mm, 1 to 9: battery and ESC leads), XT30/XT60/XT90 (AMASS connectors), JSTPH<n> and JSTXH<n> (JST PH 2.00 mm and XH 2.50 mm, through-hole: batteries), SOT23, SOT23_5, DIP8..28, HEADER<n> or HEADER<rows>x<n> (2.54 mm), HOLE<diameter> (mounting hole), TESTPOINT; or any KiCad library footprint by its id, "Library:Name" (e.g. "Package_DFN_QFN:QFN-32-1EP_5x5mm_P0.5mm_EP3.45x3.45mm", "Connector_USB:USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal"); or CUSTOM with pads [{num, shape, x, y, w, h, drill}]. Pad numbers follow the datasheet (pad 1 of a diode or LED is its cathode, pad 1 of CAPE is plus); a library footprint has the library\x27s pad numbers. Parts without "at" are placed automatically, and better than by hand: give "at" only where the mechanics fix a place (mounting holes, a connector at a fixed spot); "edge" puts a part on a board edge (connectors). A net joins two pads at least; a pad meant to stay open is in no net. The board keeps its size when the parts fit and grows only where they do not, and says why; one its parts fill less than 30% of is made smaller (to about 38%), unless a part has "at", a pour has a rect, or keep_size is true. Rules: clearance_mm, track_mm, power_track_mm, via_dia_mm, via_drill_mm, edge_clearance_mm. pours [{net, layer, rect, priority}] makes copper planes (a GND net gets them on both sides by itself); currents {net: amps} sizes each power path (IPC-2221) and needs a pour above what a track carries; rails {net: volts} feeds the electrical rules from the datasheets of the known chips (IR2104, MP1584, AMS1117, LM358, NE555, MCP73831, ATMEGA1284, BQ76920, BSC060N10). title is printed on the back. The chips Reality knows, by their datasheet pins (wire them by exactly these numbers): ' +
    KNOWN_PINOUTS +
    '; BSC060N10 (PQFN5X6): 1 to 3 S, 4 G, 5 D. The ATMEGA1284 numbers are its TQFP-44 and QFN-44 ones; in DIP-40 (footprint "Package_DIP:DIP-40_W15.24mm") it is 6 MOSI, 7 MISO, 8 SCK, 9 RESET, 10 VCC, 11 GND, 12 XTAL2, 13 XTAL1, 30 AVCC, 31 GND, 32 AREF, and it is judged by those. IR2104 COM is the low-side return (ground), VS the phase node. BQ76920 (footprint TSSOP20) monitors 3 to 5 Li-ion cells and drives low-side N-FETs from DSG and CHG: for 4 cells short VC4 to VC3 (cell 4 between VC5 and VC4), every cell tap through a series resistor with a capacitor, capacitors on CAP1, REGOUT and BAT, a 10k NTC or pull-down on TS1, a capacitor across SRP and SRN fed from the sense resistor through resistors; give rails for the BAT net (6 to 25 V). A chip whose value the rules do not know is reported as not judged, never as checked: teach it to the check with propose_chip_rules from its datasheet (pins and rules as data), then build a board with it as its trial and have a teammate review it. Not covered: more than two layers, impedance control, parts on the bottom side, whether the circuit works on a bench. The ready three-phase motor controller is engine pcb_classic with {"preset":"bldc_driver"}.',
  params: z
    .unknown()
    .superRefine((raw, ctx) => {
      if (raw && typeof raw === 'object' && 'preset' in raw) {
        ctx.addIssue({
          code: 'custom',
          message:
            'The ready motor controller is engine pcb_classic with {"preset":"bldc_driver"}; pcb_design takes your own parts and nets.',
        });
      }
    })
    .pipe(PCB_ENGINE.params) as unknown as z.ZodType<Record<string, unknown>>,
  requires: [],
  check: 'pcb_kicad_checked',
  checkDescription:
    "The saved board is loaded again in a fresh KiCad, its copper zones filled again and judged by KiCad's own design-rule check; every pad's net is compared with the design, the electrical rules from the parts' datasheets run again on the board as it stands, and the engine's claims must match",
  body: KICAD_LIBRARY + KICAD_BUILD + PCB_ERC + KICAD_SCHEMATIC + KICAD_FINISH,
  image: BOARD_IMAGE,
  limits: {
    cpus: 4,
    pids: 512,
    timeoutMs: 1_200_000,
    memoryMb: 3072,
    maxOutputBytes: 80 * 1024 * 1024,
    maxOutputFiles: 40,
    tmpMb: 1024,
  },
};

export const PCB_KICAD_CHECK_DEF: Check = {
  name: 'pcb_kicad_checked',
  description:
    "Loads the saved board in a fresh KiCad, fills its zones again and runs KiCad's design-rule check; compares every pad's net with the design, runs the datasheet electrical rules again on the board, and holds the engine's claims to what it finds.",
  params: z.object({ step: z.string() }).passthrough() as unknown as z.ZodType<
    Record<string, unknown>
  >,
  needsResult: true,
  needsData: false,
  needsFiles: true,
  body: KICAD_LIBRARY + KICAD_CHECK + PCB_ERC + KICAD_CHECK_END,
  image: BOARD_IMAGE,
  limits: { cpus: 4, pids: 512, timeoutMs: 600_000, memoryMb: 3072, tmpMb: 1024 },
};
