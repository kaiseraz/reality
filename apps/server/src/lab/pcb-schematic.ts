/**
 * The schematic, drawn from the board's own netlist: every two-pad part as KiCad's own symbol
 * (resistor, capacitor, electrolytic, inductor, diode, LED), every chip and connector as a box
 * with its pin numbers and, where Reality knows the chip, the datasheet's pin names; every pin
 * labelled with its net, unconnected pins marked. KiCad exports it as SVG and PDF.
 *
 * Runs after the electrical rules (it takes their chip table for the pin names) and needs the
 * build's parts, nets and pin_net.
 */
export const KICAD_SCHEMATIC = String.raw`
import uuid as _uuid
SYMDIR = "/usr/share/kicad/symbols"
def _uid(): return str(_uuid.uuid4())
def _end(text, i):
    depth = 0; j = i; n = len(text); instr = False
    while j < n:
        c = text[j]
        if instr:
            if c == "\\": j += 2; continue
            if c == '"': instr = False
        elif c == '"': instr = True
        elif c == "(": depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0: return j + 1
        j += 1
    return n
_SYMS = {}
def lib_symbol(lib, name):
    if (lib, name) in _SYMS: return _SYMS[(lib, name)]
    text = open("%s/%s.kicad_sym" % (SYMDIR, lib)).read()
    i = text.find('\n\t(symbol "%s"\n' % name)
    if i < 0:
        _SYMS[(lib, name)] = None
        return None
    i += 1
    blk = text[i:_end(text, i)].replace('(symbol "%s"' % name, '(symbol "%s:%s"' % (lib, name), 1)
    pins = {}
    for m in re.finditer(r'\(pin \w+ \w+\s*\(at ([-\d.]+) ([-\d.]+) (\d+)\)[\s\S]*?\(number "([^"]+)"', blk):
        pins[m.group(4)] = (float(m.group(1)), float(m.group(2)), int(m.group(3)))
    _SYMS[(lib, name)] = (blk, pins)
    return _SYMS[(lib, name)]
def _q(s): return '"%s"' % str(s).replace("\\", "\\\\").replace('"', '\\"')
FONT = "(effects (font (size 1.27 1.27)))"
HIDDEN = "(effects (font (size 1.27 1.27)) (hide yes))"
def _grid(v): return round(v / 1.27) * 1.27
def device_of(p):
    k = p.fp.upper()
    if sorted(n for n, in p.pads) != ["1", "2"]: return None
    if re.match(r"R\d", k): return "R"
    if k.startswith("CAPE"): return "C_Polarized"
    if re.match(r"C\d", k): return "C"
    if re.match(r"L\d", k) or k.startswith("L_SMD"): return "L"
    if k.startswith("LED"): return "LED"
    if re.match(r"D\d", k) or k.startswith("SOD"): return "D"
    return None
def box_symbol(p):
    # A chip or connector: pins down the left, then up the right (the way a DIP counts).
    nums = [n for n, in p.pads]
    try:
        chip = _chip(p)
    except Exception:
        chip = None
    names = _pinmap(chip, p.ref) if chip else {}
    half = (len(nums) + 1) // 2
    left, right = nums[:half], list(reversed(nums[half:]))
    rows = max(len(left), len(right), 1)
    longest = max([len(names.get(n, "")) for n in nums] + [0])
    w = max(7.62, _grid(2 * longest * 1.27 + 5.08))
    h = rows * 2.54 + 2.54
    top = _grid((rows - 1) * 2.54 / 2)
    name = "Reality:" + p.ref
    pins = {}
    for i, n in enumerate(left): pins[n] = (-w / 2 - 2.54, top - i * 2.54, 0)
    for i, n in enumerate(right): pins[n] = (w / 2 + 2.54, top - i * 2.54, 180)
    pin_s = " ".join('(pin passive line (at %.3f %.3f %d) (length 2.54) (name %s %s) (number %s %s))' % (
        x, y, a, _q(names.get(n, "~")), FONT, _q(n), FONT) for n, (x, y, a) in pins.items())
    prefix = re.sub(r"\d+$", "", p.ref) or "U"
    blk = ('(symbol %s (pin_names (offset 1.016)) (exclude_from_sim no) (in_bom yes) (on_board yes) '
           '(property "Reference" %s (at 0 %.3f 0) %s) (property "Value" %s (at 0 %.3f 0) %s) '
           '(property "Footprint" "" (at 0 0 0) %s) (property "Datasheet" "" (at 0 0 0) %s) (property "Description" "" (at 0 0 0) %s) '
           '(symbol %s (rectangle (start %.3f %.3f) (end %.3f %.3f) (stroke (width 0.254) (type default)) (fill (type background)))) '
           '(symbol %s %s))') % (
        _q(name), _q(prefix), h / 2 + 1.27, FONT, _q(p.value or p.ref), -h / 2 - 1.27, FONT, HIDDEN, HIDDEN, HIDDEN,
        _q(p.ref + "_0_1"), -w / 2, h / 2, w / 2, -h / 2, _q(p.ref + "_1_1"), pin_s)
    return blk, pins, name, (w + 5.08, h)
def make_schematic(path, title):
    root = _uid()
    lib = {}
    items = []
    # In the order a person reads a circuit: each chip followed by the parts that serve it (those
    # sharing a net with it other than ground), then the connectors, then what is left.
    gnd = next((n["name"] for n in nets if n["name"].upper() in ("GND", "VSS", "0V")), None)
    def nets_of(q): return {nets[pin_net["%s.%s" % (q.ref, n)]]["name"] for n, in q.pads if "%s.%s" % (q.ref, n) in pin_net} - {gnd}
    chips = sorted([q for q in parts if len(q.pads) >= 4 and not q.edge], key=lambda q: (-len(q.pads), q.ref))
    order, seen = [], set()
    for c in chips:
        order.append(c); seen.add(c.ref)
        for q in sorted(parts, key=lambda q: q.ref):
            if q.ref not in seen and len(q.pads) <= 3 and not q.edge and nets_of(q) & nets_of(c):
                order.append(q); seen.add(q.ref)
    order += sorted([q for q in parts if q.ref not in seen and q.edge], key=lambda q: q.ref)
    order += sorted([q for q in parts if q.ref not in {o.ref for o in order}], key=lambda q: q.ref)
    for p in order:
        # A mounting hole or anything else without a connection is mechanics, not circuit.
        if not any("%s.%s" % (p.ref, n) in pin_net for n, in p.pads):
            continue
        dev = device_of(p)
        got = lib_symbol("Device", dev) if dev else None
        if got:
            blk, pins = got
            lib_id, size = "Device:" + dev, (5.08, 7.62)
        else:
            blk, pins, lib_id, size = box_symbol(p)
        lib[lib_id] = blk
        named = [nets[pin_net["%s.%s" % (p.ref, n)]]["name"] for n, in p.pads if "%s.%s" % (p.ref, n) in pin_net]
        items.append((p, lib_id, pins, size, max([len(x) for x in named] + [3])))
    # Shelves across the sheet, every point on the 1.27 mm grid; a bigger sheet for a bigger design.
    paper, width, height = (("A4", 280.0, 175.0) if len(items) <= 24 else ("A3", 395.0, 255.0) if len(items) <= 48
                            else ("A2", 570.0, 380.0) if len(items) <= 96 else ("A1", 815.0, 550.0))
    # Spacing that fills the sheet: as many columns as the widest cells allow, the rows spread down it.
    cells = [(w + 2 * (longest * 1.15 + 2.54) + 5.08, h + 12.7) for _, _, _, (w, h), longest in items]
    cols = max(1, min(len(items), int(width // max(c[0] for c in cells))))
    rows_n = math.ceil(len(items) / cols)
    gap_x = max(0.0, (width - 20.32 - cols * max(c[0] for c in cells)) / cols)
    row_h = max(max(c[1] for c in cells), min(45.0, (height - 20.0) / rows_n))
    x, y, row = 20.32, 27.94, 0.0
    body = []
    for (p, lib_id, pins, (w, h), longest), (cw, ch) in zip(items, cells):
        cw = max(c[0] for c in cells) + gap_x
        ch = row_h
        if x + cw > width:
            x, y, row = 20.32, y + row, 0.0
        cx, cy = _grid(x + cw / 2), _grid(y + ch / 2)
        x += cw
        row = max(row, ch)
        box = lib_id.startswith("Reality:")
        # A lying two-pad symbol (diode, LED) has its name above and value below, clear of its labels.
        lying = not box and len({round(py, 2) for _, py, _ in pins.values()}) == 1
        ref_at = (cx + w / 2 + 1.27, cy - h / 2 - 1.27) if box else (cx - 1.27, cy - 2.54) if lying else (cx + 2.54, cy - 1.27)
        val_at = (cx + w / 2 + 1.27, cy + h / 2 + 2.54) if box else (cx - 1.27, cy + 3.81) if lying else (cx + 2.54, cy + 1.27)
        body.append(
            '(symbol (lib_id %s) (at %.3f %.3f 0) (unit 1) (exclude_from_sim no) (in_bom yes) (on_board yes) (dnp no) (uuid "%s") '
            '(property "Reference" %s (at %.3f %.3f 0) (effects (font (size 1.27 1.27)) (justify left))) '
            '(property "Value" %s (at %.3f %.3f 0) (effects (font (size 1.27 1.27)) (justify left))) '
            '(property "Footprint" %s (at %.3f %.3f 0) %s) %s (instances (project "board" (path "/%s" (reference %s) (unit 1)))))' % (
                _q(lib_id), cx, cy, _uid(), _q(p.ref), ref_at[0], ref_at[1], _q(p.value or ""), val_at[0], val_at[1],
                _q(p.fpo.GetFPIDAsString()), cx, cy, HIDDEN, " ".join('(pin %s (uuid "%s"))' % (_q(n), _uid()) for n in pins), root, _q(p.ref)))
        for n, (px, py, a) in pins.items():
            sx, sy = _grid(cx + px), _grid(cy - py)
            i = pin_net.get("%s.%s" % (p.ref, n))
            if i is None:
                body.append('(no_connect (at %.3f %.3f) (uuid "%s"))' % (sx, sy, _uid()))
                continue
            la = (a + 180) % 360
            body.append('(label %s (at %.3f %.3f %d) (effects (font (size 1.27 1.27)) (justify %s bottom)) (uuid "%s"))' % (
                _q(nets[i]["name"]), sx, sy, la, "left" if la in (0, 90) else "right", _uid()))
    text = ('(kicad_sch (version 20250114) (generator "eeschema") (generator_version "9.0") (uuid "%s") (paper "%s") '
            '(title_block (title %s) (company "Reality") (comment 1 "Drawn from the board netlist: every pin carries the label of its net")) '
            '(lib_symbols %s) %s (sheet_instances (path "/" (page "1"))))') % (root, paper, _q(title), " ".join(lib.values()), " ".join(body))
    open(path, "w").write(text)
    return path
`;
