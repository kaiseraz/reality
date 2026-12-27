import { z } from 'zod';
import type { Check } from '../verification/checks.ts';
import { ChipPackForCheck } from './chip-packs.ts';
import type { LabEngine } from './engines.ts';
import { KNOWN_PINOUTS, PCB_ERC } from './pcb-erc.ts';

/**
 * A finished board, whatever made it: another layout program, a script, a person. The file comes
 * in with the circuit it is meant to be (the nets, pin by pin), because a board without its
 * circuit can only be tidy, never right: one with nothing connected breaks no rule.
 *
 * KiCad judges the file with its zones filled, by rules handed in from outside; the file's own
 * looser ones do not count. The electrical rules from the parts' datasheets are judged here too, on
 * the parts as they stand on the board, so no program's boards are held to less than another's. The computer image is used, since it is there wherever bots have
 * computers and carries KiCad.
 */
export const BOARD_FILE_IMAGE =
  process.env.BOARD_FILE_IMAGE ?? process.env.COMPUTER_IMAGE ?? 'reality-computer:dev';

const JUDGE = String.raw`
import json, os, re, shutil, subprocess
import pcbnew
_cfg = os.path.expanduser("~/.config/kicad/9.0")
os.makedirs(_cfg, exist_ok=True)
for _t in ("fp-lib-table", "sym-lib-table"):
    if os.path.exists("/usr/share/kicad/template/" + _t): shutil.copy("/usr/share/kicad/template/" + _t, os.path.join(_cfg, _t))
R = P["rules"]
def mm(v): return pcbnew.FromMM(float(v))
def judge(source, folder):
    os.makedirs(folder, exist_ok=True)
    path = folder + "/board.kicad_pcb"
    shutil.copy(source, path)
    try: b = pcbnew.LoadBoard(path)
    except Exception as e: raise SystemExit("KiCad cannot open this board file: %s" % e)
    if b is None: raise SystemExit("KiCad cannot open this board file.")
    ds = b.GetDesignSettings()
    ds.m_CopperEdgeClearance = mm(R["edge_clearance_mm"]); ds.m_MinClearance = mm(R["clearance_mm"])
    ds.m_TrackMinWidth = mm(R["track_mm"]); ds.m_ViasMinSize = mm(R["via_dia_mm"]); ds.m_MinThroughDrill = mm(R["via_drill_mm"])
    nc = ds.m_NetSettings.GetDefaultNetclass(); nc.SetClearance(mm(R["clearance_mm"]))
    b.BuildConnectivity(); pcbnew.ZONE_FILLER(b).Fill(b.Zones()); pcbnew.SaveBoard(path, b)
    out = folder + "/drc.json"
    r = subprocess.run(["kicad-cli", "pcb", "drc", "--format", "json", "--severity-all", "--units", "mm", "-o", out, path], capture_output=True, text=True, timeout=300)
    if not os.path.exists(out): raise SystemExit("KiCad's rule check did not run: %s" % (r.stderr or r.stdout)[-300:])
    d = json.load(open(out))
    errors = [v for v in d.get("violations", []) if v.get("severity") == "error"]
    return pcbnew.LoadBoard(path), path, d, errors, d.get("unconnected_items", [])
def against_circuit(b):
    # Every pin on its net, and nothing on the board joined that the circuit does not join.
    want = {pin: n["name"] for n in P["nets"] for pin in n["pins"]}
    have = {}
    for f in b.GetFootprints():
        for pd in f.Pads():
            if pd.GetNumber(): have.setdefault("%s.%s" % (f.GetReference(), pd.GetNumber()), set()).add(pd.GetNetname().lstrip("/"))
    wrong = []
    for pin, net in sorted(want.items()):
        if pin not in have: wrong.append("%s is not on the board" % pin)
        elif have[pin] != {net.lstrip("/")}: wrong.append("%s is on %s, the circuit says %s" % (pin, "/".join(sorted(have[pin])) or "no net", net))
    joined = {}
    for pin, nets in have.items():
        for net in nets:
            if net: joined.setdefault(net, []).append(pin)
    for net, pins in sorted(joined.items()):
        for pin in sorted(pins):
            if len(pins) > 1 and pin not in want: wrong.append("%s is joined to %s, the circuit does not say so" % (pin, net))
    return want, wrong
def size_of(b):
    # The outline by its centre line, as boards are ordered, not with the width it is drawn with.
    shape = pcbnew.SHAPE_POLY_SET()
    if not b.GetBoardPolygonOutlines(shape) or shape.OutlineCount() == 0: raise SystemExit("The board has no closed outline on Edge.Cuts.")
    box = shape.BBox()
    return round(pcbnew.ToMM(box.GetWidth()), 2), round(pcbnew.ToMM(box.GetHeight()), 2)
def kind_of(f):
    # The part's kind in the short names the electrical rules know, from its footprint's name; where
    # another program names its footprints its own way, a resistor is still known by its reference.
    lib, _, name = f.GetFPIDAsString().rpartition(":")
    u = name.upper(); ref = f.GetReference().upper()
    two = len({p.GetNumber() for p in f.Pads() if p.GetNumber()}) == 2
    m = re.match(r"(R|C|L|LED|D)_?(0402|0603|0805|1206)", u)
    if m: return m.group(1) + m.group(2)
    if re.match(r"CP_|CAPE\d", u): return "CAPE10"
    if "SOD-123" in u: return "SOD123"
    if u.startswith("TDSON-8"): return "PQFN5X6"
    if u.startswith("SOT-223"): return "SOT223"
    if re.match(r"SOT-23-5|SOT23_5", u): return "SOT23_5"
    if re.match(r"SOT-?23", u): return "SOT23"
    m = re.match(r"([A-Z]*(?:SOIC|SOP|QFP|QFN|DFN|SON|DIP))-?(\d+)", u)
    if m: return m.group(1) + m.group(2)
    if u.startswith("LED"): return "LED"
    if two:
        m = re.match(r"(R|C|L|D)\d", ref)
        if m and not u.startswith("R_2512"): return m.group(1) + "0"
    if lib.startswith("Connector_JST"): return "JST"
    if lib.startswith("Connector_PinHeader"): return "HEADER"
    if lib == "TestPoint": return "TESTPOINT"
    return u
ERC_RULES = ${JSON.stringify(PCB_ERC)}
def electrical(b):
    # The circuit against the parts' datasheets. The rules run in a room of their own: they name
    # their variables as they like.
    class Part: pass
    parts, refs = [], {}
    for f in b.GetFootprints():
        p = Part(); p.ref = f.GetReference(); p.fp = kind_of(f); p.value = f.GetValue(); p.fpo = f; p.padmap = {}
        q = f.GetPosition(); p.x, p.y = pcbnew.ToMM(q.x), pcbnew.ToMM(q.y)
        p.pads = [(n,) for n in sorted({pd.GetNumber() for pd in f.Pads() if pd.GetNumber()}, key=lambda x: (len(x), x))]
        if p.pads: parts.append(p); refs[p.ref] = p
    nets = [{"name": n["name"].lstrip("/"), "pins": [x for x in n["pins"] if x.split(".", 1)[0] in refs]} for n in P["nets"]]
    given = dict(P, rails={k.lstrip("/"): v for k, v in (P.get("rails") or {}).items()})
    room = {"P": given, "re": re, "pcbnew": pcbnew, "parts": parts, "refs": refs, "nets": nets,
            "pin_net": {pin: i for i, n in enumerate(nets) for pin in n["pins"]}}
    exec(compile(ERC_RULES, "electrical", "exec"), room)
    return room["ELECTRICAL"]
def nets_in(items):
    return sorted({m for it in items for i in it.get("items", []) for m in re.findall(r"\[([^\]]+)\]", i.get("description", ""))})
`;

const BODY =
  JUDGE +
  String.raw`
os.makedirs("/tmp/in", exist_ok=True)
open("/tmp/in/board.kicad_pcb", "w").write(P["board_kicad"])
b, path, report, errors, unconnected = judge("/tmp/in/board.kicad_pcb", "/tmp/board")
want, wrong = against_circuit(b)
rules = electrical(b)
# A pack is tried on a board that is the circuit it judged, on no other.
for _t in rules["packs"].values(): _t["held"] = _t["held"] and not wrong
broken = rules["failed"]
W, H = size_of(b)
unrouted = [n for n in nets_in(unconnected)]
tracks = [t for t in b.GetTracks() if t.GetClass() != "PCB_VIA"]; vias = [t for t in b.GetTracks() if t.GetClass() == "PCB_VIA"]
shutil.copy("/tmp/in/board.kicad_pcb", "/output/board.kicad_pcb")
json.dump(report, open("/output/kicad_drc.json", "w"))
jobs = [(n, subprocess.Popen(["kicad-cli", "pcb", "render", "--side", side, "--quality", "basic", "--width", "1600", "--height", "1200", "--background", "transparent", "--output", "/output/" + n, path],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)) for n, side in (("render_top.png", "top"), ("render_bottom.png", "bottom"))]
# The board as a solid with its parts on it, made from the very file that is judged here: what goes
# into a housing. Its origin is the middle of the outline, on the underside of the board.
box = b.GetBoardEdgesBoundingBox(); mid = box.GetCenter()
subprocess.run(["kicad-cli", "pcb", "export", "step", "--force", "--subst-models", "--user-origin", "%.4fx%.4fmm" % (pcbnew.ToMM(mid.x), pcbnew.ToMM(mid.y)),
                "--output", "/output/board.step", path], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=300)
def modelled(f):
    # Only a model that is there takes up room in the STEP; what has none would seem to be flat.
    for m in f.Models():
        name = re.sub(r"\$\{KICAD\d*_3DMODEL_DIR\}|\$\{KISYS3DMOD\}", os.environ.get("KICAD9_3DMODEL_DIR", "/usr/share/kicad/3dmodels"), m.m_Filename)
        if any(os.path.exists(os.path.splitext(name)[0] + e) for e in (".step", ".stp", ".STEP")): return True
    return False
flat = sorted(f.GetReference() for f in b.GetFootprints() if any(p.GetNumber() for p in f.Pads()) and not modelled(f))
for n, job in jobs:
    try: job.wait(timeout=180)
    except subprocess.TimeoutExpired: job.kill()
write_csv("result.csv", ["kind", "ref", "library", "value", "x_mm", "y_mm", "rot"],
          [["part", f.GetReference(), f.GetFPIDAsString(), f.GetValue(), round(pcbnew.ToMM(f.GetPosition().x), 3), round(pcbnew.ToMM(f.GetPosition().y), 3), f.GetOrientationDegrees()] for f in b.GetFootprints()])
ok = not errors and not unconnected and not wrong and not broken
if ok:
    # What a board house is sent, made from the judged file; a board with a fault gets none.
    import zipfile
    fab = "/tmp/fab"; os.makedirs(fab, exist_ok=True)
    for args in (["gerbers", "--output", fab + "/", path], ["drill", "--output", fab + "/", path],
                 ["pos", "--format", "csv", "--units", "mm", "--output", fab + "/placement.csv", path]):
        subprocess.run(["kicad-cli", "pcb", "export", *args], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
    made = sorted(os.listdir(fab))
    if any(n.lower().endswith(".drl") for n in made) and len(made) > 3:
        with zipfile.ZipFile("/output/board-fabrication.zip", "w", zipfile.ZIP_DEFLATED) as z:
            for n in made: z.write(os.path.join(fab, n), n)
summary({
    "model": "The board file as it came, zones filled again, judged by KiCad %s against the given rules and compared pin by pin with the given circuit" % pcbnew.Version(),
    "engine": "kicad9", "board_width_mm": W, "board_height_mm": H, "parts": len(b.GetFootprints()), "nets": len(P["nets"]),
    "nets_routed": len(P["nets"]) - len(set(unrouted) & {n["name"] for n in P["nets"]}), "unrouted": unrouted, "unconnected_items": len(unconnected),
    "tracks": len(tracks), "vias": len(vias), "track_length_mm": round(sum(pcbnew.ToMM(t.GetLength()) for t in tracks), 2),
    "drc_violations": len(errors), "drc_kinds": sorted({e.get("type", "") for e in errors}), "circuit_mismatches": wrong[:20],
    "pins_compared": len(want), "copper_layers": b.GetCopperLayerCount(), "electrical": rules, "design_ok": ok,
    "step_model": os.path.exists("/output/board.step"), "parts_without_model": len(flat), "without_model": flat[:20],
})
print("Board file: %d design-rule errors, %d open connections, %d of %d pins differ from the circuit, %d datasheet rules broken, %.1f x %.1f mm: %s." % (len(errors), len(unconnected), len(wrong), len(want), len(broken), W, H, "OK" if ok else "needs rework"))
for e in broken[:6]: print("Datasheet: " + e["detail"])
`;

const CHECK_BODY =
  JUDGE +
  String.raw`
b, path, report, errors, unconnected = judge("/input/board.kicad_pcb", "/tmp/check")
want, wrong = against_circuit(b)
rules = electrical(b)
W, H = size_of(b)
claim = CLAIM or {}
problems = []
for field, found in (("drc_violations", len(errors)), ("unconnected_items", len(unconnected)), ("pins_compared", len(want)), ("board_width_mm", W), ("board_height_mm", H)):
    if abs(float(claim.get(field, -1)) - found) > 0.05: problems.append("reported %s %s, found %s" % (field, claim.get(field), found))
if errors: problems.append("%d design-rule errors (%s)" % (len(errors), ", ".join(sorted({e.get("type", "") for e in errors}))))
if unconnected: problems.append("%d connections open (%s)" % (len(unconnected), ", ".join(nets_in(unconnected)[:5])))
if rules["failed"]: problems.append("electrical: " + "; ".join(e["detail"] for e in rules["failed"][:4]))
if bool((claim.get("electrical") or {}).get("failed")) != bool(rules["failed"]): problems.append("the electrical rules were reported otherwise")
if wrong: problems.append("%d pins differ from the circuit (%s)" % (len(wrong), "; ".join(wrong[:3])))
note = "KiCad %s judged the file again from the start: %d design-rule errors, %d open connections, %d pins compared with the circuit, %d electrical rules from the parts' datasheets hold, %.1f x %.1f mm." % (pcbnew.Version(), len(errors), len(unconnected), len(want), rules["rules_passed"], W, H)
if rules["not_covered"]: note += " Not judged, no datasheet rules for: %s (a bot can teach them with propose_chip_rules)." % ", ".join(rules["not_covered"])
note += " Not judged: whether the circuit as a whole does its job."
verdict(not problems, len(want), 0.0, wrong, ("Problems: " + "; ".join(problems) + ". " if problems else "") + note)
`;

const net = z
  .object({
    name: z.string().min(1).max(80),
    pins: z
      .array(
        z
          .string()
          .max(40)
          .regex(/^[^.\s]+\.\S+$/, 'a pin is "U1.8": the part, a dot, the pad'),
      )
      .min(2)
      .max(400),
  })
  .strict();

const LIMITS = { cpus: 2, pids: 512, timeoutMs: 600_000, memoryMb: 3072, tmpMb: 1024 };

export const BOARD_FILE_ENGINE: LabEngine = {
  name: 'board_file',
  domain: 'electronics',
  title: 'Board file checked',
  description:
    'Judges a finished KiCad board file, whatever program made it: zones filled again, KiCad\x27s own design-rule check with the rules given, every pin compared with the circuit it is meant to be. Writes board.step, the board with its parts as solids about the middle of its underside, and names the parts that have no 3D model. A board without a fault also gets board-fabrication.zip: Gerbers, drill file and placement list for the board house. The electrical rules from the parts\x27 datasheets are judged on it too; rails {net: volts} says what each supply carries, currents {net: amps} its peak. The tool recheck_board fills this in from the bot computer; use that tool. Chips it knows, with their pins: ' +
    KNOWN_PINOUTS +
    '. Any other chip is named as not judged: teach it with propose_chip_rules from its datasheet.',
  params: z
    .object({
      board_kicad: z.string().min(10).max(8_000_000),
      name: z.string().max(120).default('board.kicad_pcb'),
      nets: z.array(net).min(1).max(600),
      rules: z
        .object({
          clearance_mm: z.number().min(0.09).max(5).default(0.15),
          track_mm: z.number().min(0.09).max(5).default(0.15),
          via_dia_mm: z.number().min(0.25).max(3).default(0.45),
          via_drill_mm: z.number().min(0.15).max(2).default(0.2),
          edge_clearance_mm: z.number().min(0.1).max(5).default(0.3),
        })
        .strict()
        .prefault({}),
      rails: z.record(z.string(), z.number().min(-100).max(1000)).optional(),
      currents: z.record(z.string(), z.number().min(0).max(500)).optional(),
      // Set by Reality when the job is stored (LabPresets), never taken from a bot.
      chip_packs: z.array(ChipPackForCheck).max(60).optional(),
    })
    .strict()
    .superRefine((p, ctx) => {
      const seen = new Set<string>();
      for (const pin of p.nets.flatMap((n) => n.pins)) {
        if (seen.has(pin)) ctx.addIssue({ code: 'custom', message: `${pin} stands in two nets` });
        seen.add(pin);
      }
    }),
  requires: [],
  check: 'board_file_checked',
  checkDescription:
    'A fresh KiCad opens the file, fills its zones and runs its design-rule check with the given rules again; every pin is compared with the given circuit, the electrical rules from the parts\x27 datasheets run on the board as it stands, and what was reported must match',
  body: BODY,
  image: BOARD_FILE_IMAGE,
  limits: { ...LIMITS, maxOutputBytes: 40 * 1024 * 1024, maxOutputFiles: 10 },
};

export const BOARD_FILE_CHECK_DEF: Check = {
  name: 'board_file_checked',
  description:
    "Opens a board file in a fresh KiCad, fills its zones, runs the design-rule check with the given rules, compares every pin with the given circuit, runs the datasheet electrical rules on it and holds the engine's report to what it finds.",
  params: z.object({ step: z.string() }).passthrough() as unknown as z.ZodType<
    Record<string, unknown>
  >,
  needsResult: true,
  needsData: false,
  needsFiles: true,
  body: CHECK_BODY,
  image: BOARD_FILE_IMAGE,
  limits: LIMITS,
};
