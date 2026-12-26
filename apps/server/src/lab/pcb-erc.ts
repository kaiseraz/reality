/**
 * Does the circuit make sense, before anyone orders a board? Each known chip's pins, limits and
 * required parts around it come from its datasheet; this reads the design's nets and judges them.
 * It knows nothing about how the board was routed. A chip it has no datasheet for is named as not
 * covered, never passed. Passing means the wiring and the arithmetic hold, not that a motor turned.
 */
export const PCB_ERC = String.raw`
# ---- electrical check: the design's nets against the parts' datasheets ------------------------
def _value(text):
    # "4k7" 4700, "7k15" 7150, "100n" 1e-7, "5m" 0.005, "10" 10; the first number in the text.
    m = re.match(r"\s*(\d+(?:\.\d+)?)([pnumkKMR]?)(\d*)", str(text or ""))
    if not m: return None
    scale = {"p": 1e-12, "n": 1e-9, "u": 1e-6, "m": 1e-3, "k": 1e3, "K": 1e3, "M": 1e6, "R": 1.0, "": 1.0}[m.group(2)]
    return float(m.group(1) + ("." + m.group(3) if m.group(3) else "")) * scale
def _rating(text):
    m = re.search(r"(\d+(?:\.\d+)?)\s*V\b", str(text or ""))
    return float(m.group(1)) if m else None
def _is(p, *kinds): return re.match(r"(%s)" % "|".join(kinds), p.fp.upper()) is not None

ERC_PASSED = []; ERC_FAILED = []; ERC_UNCOVERED = []; ERC_NOTES = []
def _ok(rule, text): ERC_PASSED.append({"rule": rule, "detail": text})
def _bad(rule, text): ERC_FAILED.append({"rule": rule, "detail": text})
def _judge(cond, rule, good, wrong):
    if cond: _ok(rule, good)
    else: _bad(rule, wrong)
    return cond

def _net_of(ref, pin):
    i = pin_net.get("%s.%s" % (ref, pin))
    return nets[i]["name"] if i is not None else None
def _pins(name):
    for n in nets:
        if n["name"] == name: return n["pins"]
    return []
def _parts_on(name):
    return [(refs[a.split(".", 1)[0]], a.split(".", 1)[1]) for a in _pins(name)]
def _two(p):
    # The nets of a two-pad part, in pad order.
    return _net_of(p.ref, "1"), _net_of(p.ref, "2")
def _between(a, b, *kinds):
    # Two-pad parts of these kinds with one end on each net.
    return [p for p in parts if len(p.pads) == 2 and _is(p, *kinds) and {*_two(p)} == {a, b}]
def _through_r(name):
    # A net and whatever a single series resistor on it leads to.
    out = {name}
    for p, _ in _parts_on(name):
        if _is(p, "R0", "R1") and len(p.pads) == 2:
            for other in _two(p):
                if other: out.add(other)
    return out

GROUND = next((n["name"] for n in nets if n["name"].upper() in ("GND", "VSS", "0V")), None)
RAILS = dict(P.get("rails") or {})
if GROUND: RAILS[GROUND] = 0.0

CHIPS = {
    "IR2104": {"1": "VCC", "2": "IN", "3": "SD", "4": "COM", "5": "LO", "6": "VS", "7": "HO", "8": "VB"},
    "MP1584": {"1": "SW", "2": "EN", "3": "COMP", "4": "FB", "5": "GND", "6": "FREQ", "7": "VIN", "8": "BST"},
    "AMS1117": {"1": "GND", "2": "OUT", "3": "IN"},
    "LM358": {"1": "OUT1", "2": "IN1-", "3": "IN1+", "4": "GND", "5": "IN2+", "6": "IN2-", "7": "OUT2", "8": "V+"},
    "NE555": {"1": "GND", "2": "TRIG", "3": "OUT", "4": "RESET", "5": "CV", "6": "THR", "7": "DIS", "8": "VCC"},
    "MCP73831": {"1": "STAT", "2": "VSS", "3": "VBAT", "4": "VDD", "5": "PROG"},
    "BQ76920": {"1": "DSG", "2": "CHG", "3": "VSS", "4": "SDA", "5": "SCL", "6": "TS1", "7": "CAP1", "8": "REGOUT", "9": "REGSRC", "10": "BAT", "11": "NC", "12": "VC5", "13": "VC4", "14": "VC3", "15": "VC2", "16": "VC1", "17": "VC0", "18": "SRP", "19": "SRN", "20": "ALERT"},
    "ATMEGA1284": {"1": "MOSI", "2": "MISO", "3": "SCK", "4": "RESET", "5": "VCC", "6": "GND", "7": "XTAL2", "8": "XTAL1", "17": "VCC", "18": "GND", "27": "AVCC", "28": "GND", "29": "AREF", "38": "VCC", "39": "GND"},
}
# The pins above are the TQFP and QFN numbers; a chip in another package has its own, by its datasheet.
PACKAGES = {
    ("ATMEGA1284", "DIP"): {"6": "MOSI", "7": "MISO", "8": "SCK", "9": "RESET", "10": "VCC", "11": "GND", "12": "XTAL2", "13": "XTAL1", "30": "AVCC", "31": "GND", "32": "AREF"},
}
MCU_PWM = {"43": "OC0A", "44": "OC0B", "14": "OC1A", "13": "OC1B", "16": "OC2A", "15": "OC2B"}
MCU_ADC = {str(37 - k): "ADC%d" % k for k in range(8)}
MCU_PWM_DIP = {"4": "OC0A", "5": "OC0B", "19": "OC1A", "18": "OC1B", "21": "OC2A", "20": "OC2B"}
MCU_ADC_DIP = {str(40 - k): "ADC%d" % k for k in range(8)}
FETS = {"BSC060N10": 100.0}
# A chip is known by its part number wherever it stands in the value ("MCU1284P", "U_MP1584EN"):
# renamed, it is still judged by its datasheet, not waved through as unknown.
PART_NUMBERS = {"BQ76920": "76920", "ATMEGA1284": "1284", "MP1584": "1584", "IR2104": "2104", "LM358": "358", "NE555": "555", "MCP73831": "73831", "AMS1117": "1117"}
# Chip rule packs: what bots read in datasheets, as data (Reality put them on this job; a bot
# cannot). Their pins join the table and their rules are judged below; a built-in chip keeps its own.
PACK_RULES = {}
PACK_INFO = {}
for _pk in (P.get("chip_packs") or []):
    _name = str(_pk.get("part", "")).upper()
    if not _name or _name in CHIPS: continue
    CHIPS[_name] = {str(k): str(v) for k, v in (_pk.get("pins") or {}).items()}
    PACK_RULES[_name] = list(_pk.get("rules") or [])
    PACK_INFO[_name] = {"id": _pk.get("id"), "status": _pk.get("status"), "package": str(_pk.get("package", "")).upper(),
                        "title": (_pk.get("source") or {}).get("title", "its datasheet"), "pages": (_pk.get("source") or {}).get("pages", "")}
    _digits = re.sub(r"[^0-9]", "", _name)
    if len(_digits) >= 3: PART_NUMBERS.setdefault(_name, _digits)
PACK_STATS = {}
def _chip(p):
    v = (p.value or "").upper()
    known = next((k for k in CHIPS if v.startswith(k)), None)
    if not known and len(p.pads) >= 3:
        compact = re.sub(r"[^A-Z0-9]", "", v)
        known = next((k for k, n in PART_NUMBERS.items() if re.search(r"(?<!\d)%s(?!\d)" % n, compact)), None)
    # A pack holds for the package its pin numbers are from: in another one its numbers mean nothing.
    if known in PACK_INFO and not p.fp.upper().startswith(PACK_INFO[known]["package"]):
        return None
    return known
def _package(ref):
    q = refs.get(ref)
    return q.fp.upper() if q is not None else ""
def _pinmap(chip, ref):
    return next((m for (c, pkg), m in PACKAGES.items() if c == chip and _package(ref).startswith(pkg)), CHIPS[chip])
def _function(chip, ref, name):
    return [k for k, f in _pinmap(chip, ref).items() if f == name]
def _on(ref, chip, name):
    k = _function(chip, ref, name)
    return _net_of(ref, k[0]) if k else None

# Regulators first: what they make is a rail the others are judged against.
for p in parts:
    if _chip(p) == "MP1584":
        fb, sw = _on(p.ref, "MP1584", "FB"), _on(p.ref, "MP1584", "SW")
        coil = next((c for c, _ in _parts_on(sw) if _is(c, "L")), None) if sw else None
        out = next((n for n in _two(coil) if n != sw), None) if coil else None
        top = _between(out, fb, "R") if out and fb else []
        bottom = _between(fb, GROUND, "R") if fb else []
        if top and bottom and _value(top[0].value) and _value(bottom[0].value):
            RAILS[out] = round(0.8 * (1 + _value(top[0].value) / _value(bottom[0].value)), 2)
    if _chip(p) == "AMS1117":
        m = re.search(r"-(\d+(?:\.\d+)?)", p.value or "")
        if m and _on(p.ref, "AMS1117", "OUT"): RAILS[_on(p.ref, "AMS1117", "OUT")] = float(m.group(1))

for p in parts:
    chip = _chip(p)
    if chip:
        for pin, name in _pinmap(chip, p.ref).items():
            if name == "NC": continue
            if chip in PACK_RULES and any(r.get("kind") == "may_be_open" and name in r.get("pins", []) for r in PACK_RULES[chip]): continue
            # Without a crystal the ATmega runs on its internal oscillator: both XTAL pins open is a choice.
            if chip == "ATMEGA1284" and name in ("XTAL1", "XTAL2") and _on(p.ref, chip, "XTAL1") is None and _on(p.ref, chip, "XTAL2") is None:
                continue
            # An op-amp channel left unused has its inputs tied and its output open, as datasheets advise.
            if chip == "LM358" and name.startswith("OUT") and _net_of(p.ref, pin) is None:
                ins = [_on(p.ref, chip, "IN%s%s" % (name[3:], s_)) for s_ in "+-"]
                if all(n is not None and n in RAILS for n in ins):
                    ERC_NOTES.append("%s channel %s is unused: inputs tied, output open" % (p.ref, name[3:])); continue
                _bad("%s %s connected" % (p.ref, name), "%s pin %s (%s) is open and channel %s's inputs are not tied: an unused channel is a follower (%s to IN%s-, IN%s+ to ground) or has both inputs on rails" % (
                    p.ref, pin, name, name[3:], name, name[3:], name[3:]))
                continue
            _judge(_net_of(p.ref, pin) is not None, "%s %s connected" % (p.ref, name), "%s pin %s (%s) is connected" % (p.ref, pin, name), "%s pin %s (%s) is not connected to anything" % (p.ref, pin, name))
    elif (_is(p, "SOIC", "TSSOP", "TQFP", "SOT23", "SOT223", "DIP", "PQFN") or re.match(r"(U|IC)\d", p.ref)) and (p.value or "").upper() not in FETS:
        ERC_UNCOVERED.append("%s (%s)" % (p.ref, p.value or p.fp))

    # A four-pad 3225 crystal has the crystal between pads 1 and 3; pads 2 and 4 are its lid.
    if _is(p, "XTAL3225"):
        a, c = _net_of(p.ref, "1"), _net_of(p.ref, "3")
        lid = {_net_of(p.ref, k) for k in ("2", "4")} - {None, GROUND}
        _judge(a is not None and c is not None and a != c and not lid, "%s crystal pads" % p.ref, "%s has its crystal on pads 1 and 3" % p.ref,
               "%s: the crystal is between pads 1 and 3 (pads 2 and 4 are its lid, ground or open); it has 1 on %s, 3 on %s, 2/4 on %s" % (
                   p.ref, a, c, sorted(str(x) for x in {_net_of(p.ref, k) for k in ("2", "4")})))

for n in nets:
    if len(n["pins"]) == 1:
        ref, pin = n["pins"][0].split(".", 1)
        if not _is(refs[ref], "PAD_TH", "TESTPOINT", "HEADER", "JST"):
            ERC_NOTES.append("Net %s reaches only %s.%s" % (n["name"], ref, pin))

def _rail_between(rule, net, low, high, who):
    v = RAILS.get(net)
    if v is None: _bad(rule, "%s: nothing says what voltage net %s carries" % (who, net)); return
    _judge(low <= v <= high, rule, "%s runs from %s at %g V (allowed %g to %g V)" % (who, net, v, low, high), "%s runs from %s at %g V, outside %g to %g V" % (who, net, v, low, high))
def _pad_at(p, num):
    # Where a pad is on the board: the footprint's own pad where there is one, else the part's centre.
    f = getattr(p, "fpo", None)
    if f is not None:
        for pd in f.Pads():
            if pd.GetNumber() == getattr(p, "padmap", {}).get(num, num):
                q = pd.GetPosition(); return pcbnew.ToMM(q.x), pcbnew.ToMM(q.y)
    return p.x, p.y
def _decoupled(p, net):
    # Measured from the chip's pins on that rail, not its middle: a DIP-40 is 52 mm long.
    pins = [_pad_at(p, a.split(".", 1)[1]) for a in _pins(net) if a.split(".", 1)[0] == p.ref] or [(p.x, p.y)]
    near = [c for c in _between(net, GROUND, "C") if min(abs(c.x - x) + abs(c.y - y) for x, y in pins) <= 15]
    _judge(bool(near), "%s decoupling" % p.ref, "%s has %s on %s within 15 mm" % (p.ref, near[0].ref if near else "", net), "%s has no capacitor from %s to ground within 15 mm" % (p.ref, net))

for p in parts:
    chip = _chip(p)
    if chip == "MP1584":
        vin, sw, bst, en, fb, gnd, freq, comp = [_on(p.ref, chip, k) for k in ("VIN", "SW", "BST", "EN", "FB", "GND", "FREQ", "COMP")]
        _rail_between("%s input" % p.ref, vin, 4.5, 28, p.ref)
        _judge(gnd == GROUND, "%s ground" % p.ref, "%s GND is on ground" % p.ref, "%s GND is on %s" % (p.ref, gnd))
        _judge(bool(_between(bst, sw, "C")), "%s bootstrap" % p.ref, "%s has its capacitor from BST to SW" % p.ref, "%s has no capacitor from BST to SW" % p.ref)
        catch = [d for d in _between(sw, GROUND, "D0", "D1", "SOD") if _net_of(d.ref, "1") == sw]
        _judge(bool(catch), "%s catch diode" % p.ref, "%s has a catch diode, cathode on SW" % p.ref, "%s needs a diode from ground to SW, cathode on SW (pad 1)" % p.ref)
        _judge(any(c for c, _ in _parts_on(sw) if _is(c, "L")), "%s inductor" % p.ref, "%s has an inductor on SW" % p.ref, "%s has no inductor on SW" % p.ref)
        _judge(bool(_between(en, vin, "R")), "%s enable" % p.ref, "%s EN goes to VIN through a resistor" % p.ref, "%s EN must go to VIN through a resistor (or be driven)" % p.ref)
        _judge(bool(_between(freq, GROUND, "R")), "%s frequency" % p.ref, "%s FREQ has its resistor to ground" % p.ref, "%s FREQ needs a resistor to ground" % p.ref)
        _judge(any(c for c, _ in _parts_on(comp) if _is(c, "R", "C0", "C1")), "%s compensation" % p.ref, "%s COMP has its network" % p.ref, "%s COMP needs a compensation network" % p.ref)
        _decoupled(p, vin)
    elif chip == "AMS1117":
        vin, out, gnd = [_on(p.ref, chip, k) for k in ("IN", "OUT", "GND")]
        vout = RAILS.get(out, 0)
        _rail_between("%s input" % p.ref, vin, vout + 1.3, 15, p.ref)
        _judge(gnd == GROUND, "%s ground" % p.ref, "%s GND is on ground" % p.ref, "%s GND is on %s" % (p.ref, gnd))
        _judge(bool(_between(out, GROUND, "C")), "%s output capacitor" % p.ref, "%s output has its capacitor" % p.ref, "%s output needs a capacitor" % p.ref)
        _decoupled(p, vin)
    elif chip == "IR2104":
        vcc, ins, sd, com, lo, vs, ho, vb = [_on(p.ref, chip, k) for k in ("VCC", "IN", "SD", "COM", "LO", "VS", "HO", "VB")]
        _rail_between("%s supply" % p.ref, vcc, 10, 20, p.ref)
        _judge(com == GROUND, "%s ground" % p.ref, "%s COM is on ground" % p.ref, "%s COM is on %s" % (p.ref, com))
        _judge(bool(_between(vb, vs, "C")), "%s bootstrap capacitor" % p.ref, "%s has its capacitor from VB to VS" % p.ref, "%s needs a capacitor from VB to VS" % p.ref)
        boot = [d for d in _between(vb, vcc, "D0", "D1", "SOD") if _net_of(d.ref, "1") == vb]
        _judge(bool(boot), "%s bootstrap diode" % p.ref, "%s bootstrap diode points from VCC to VB" % p.ref, "%s needs a diode from VCC to VB, cathode on VB (pad 1)" % p.ref)
        _decoupled(p, vcc)
        def gate_of(net):
            return next((f for f in parts if (f.value or "").upper() in FETS and _net_of(f.ref, "4") in _through_r(net)), None)
        hi, low = gate_of(ho), gate_of(lo)
        if _judge(hi is not None, "%s high side" % p.ref, "%s HO drives %s" % (p.ref, hi.ref if hi else ""), "%s HO reaches no MOSFET gate" % p.ref):
            _judge(_net_of(hi.ref, "1") == vs, "%s high side source" % p.ref, "%s source is on VS (%s)" % (hi.ref, vs), "%s source is on %s, not VS (%s)" % (hi.ref, _net_of(hi.ref, "1"), vs))
            rail = RAILS.get(_net_of(hi.ref, "5")); rated = FETS[hi.value.upper()]
            if rail is not None: _judge(rail <= 0.8 * rated, "%s voltage" % hi.ref, "%s sees %g V of its %g V" % (hi.ref, rail, rated), "%s sees %g V, over 80%% of its %g V" % (hi.ref, rail, rated))
        if _judge(low is not None, "%s low side" % p.ref, "%s LO drives %s" % (p.ref, low.ref if low else ""), "%s LO reaches no MOSFET gate" % p.ref):
            _judge(_net_of(low.ref, "5") == vs, "%s low side drain" % p.ref, "%s drain is on VS (%s)" % (low.ref, vs), "%s drain is on %s, not VS (%s)" % (low.ref, _net_of(low.ref, "5"), vs))
        for name, net in (("IN", ins), ("SD", sd)):
            # Tied to a rail it does not float: SD on VCC keeps the driver on.
            if net is not None and net in RAILS: _ok("%s %s default" % (p.ref, name), "%s %s is tied to %s" % (p.ref, name, net)); continue
            _judge(bool(_between(net, GROUND, "R")), "%s %s default" % (p.ref, name), "%s %s stays low until driven" % (p.ref, name), "%s %s floats when nothing drives it: add a resistor to ground" % (p.ref, name))
    elif chip == "LM358":
        vp, gnd = _on(p.ref, chip, "V+"), _on(p.ref, chip, "GND")
        _rail_between("%s supply" % p.ref, vp, 3, 32, p.ref)
        _judge(gnd == GROUND, "%s ground" % p.ref, "%s GND is on ground" % p.ref, "%s GND is on %s" % (p.ref, gnd))
        _decoupled(p, vp)
        for ch in ("1", "2"):
            plus, minus, out = [_on(p.ref, chip, k) for k in ("IN%s+" % ch, "IN%s-" % ch, "OUT%s" % ch)]
            who = "%s channel %s" % (p.ref, ch)
            # An open output is an unused channel: the pin rule above judged how it is left.
            if out is None: continue
            if minus == out and plus: _ok(who, "%s is a follower" % who); continue
            fb, down = _between(minus, out, "R") if minus and out else [], _between(minus, GROUND, "R") if minus else []
            # No feedback with both inputs driven: a comparator (an overcurrent trip, say), not an amplifier.
            if not fb and plus and minus:
                ERC_NOTES.append("%s is used open-loop, as a comparator (the LM358 is slow at that: microseconds, not nanoseconds)" % who)
                continue
            ok_ = _judge(bool(fb), "%s feedback" % who, "%s has feedback from its output" % who, "%s has no feedback resistor from output to minus input" % who)
            if ok_ and down and plus != GROUND:
                gain = 1 + _value(fb[0].value) / _value(down[0].value)
                _ok("%s gain" % who, "%s is non-inverting with gain %.0f" % (who, gain))
                shunt = [r for r, _ in _parts_on(plus) if _is(r, "R2512")]
                if shunt and RAILS.get(vp) is not None:
                    span = (RAILS[vp] - 1.5) / gain / _value(shunt[0].value)
                    _judge(span >= 5, "%s range" % who, "%s reads up to %.1f A on %s" % (who, span, shunt[0].ref), "%s saturates at %.1f A on %s" % (who, span, shunt[0].ref))
            elif ok_ and plus == GROUND:
                _bad("%s single supply" % who, "%s has its plus input on ground: with one supply it can only drive to 0 V" % who)
    elif chip == "ATMEGA1284":
        supply = [_net_of(p.ref, k) for k in _function(chip, p.ref, "VCC")] + [_on(p.ref, chip, "AVCC")]
        _judge(len(set(supply)) == 1, "%s supply pins" % p.ref, "%s has all VCC pins and AVCC on %s" % (p.ref, supply[0]), "%s has its VCC pins on different nets: %s" % (p.ref, sorted(set(str(s) for s in supply))))
        _rail_between("%s supply" % p.ref, supply[0], 1.8, 5.5, p.ref)
        grounds = {_net_of(p.ref, k) for k in _function(chip, p.ref, "GND")}
        _judge(grounds == {GROUND}, "%s ground" % p.ref, "%s has every GND pin on ground" % p.ref, "%s GND pins are on %s" % (p.ref, sorted(str(g) for g in grounds)))
        _decoupled(p, supply[0])
        _judge(bool(_between(_on(p.ref, chip, "AREF"), GROUND, "C")), "%s AREF" % p.ref, "%s AREF has its capacitor" % p.ref, "%s AREF needs a capacitor to ground" % p.ref)
        reset = _on(p.ref, chip, "RESET")
        _judge(bool(_between(reset, supply[0], "R")), "%s reset" % p.ref, "%s RESET is pulled up" % p.ref, "%s RESET needs a pull-up" % p.ref)
        x1, x2 = _on(p.ref, chip, "XTAL1"), _on(p.ref, chip, "XTAL2")
        if x1 is None and x2 is None:
            ERC_NOTES.append("%s runs on its internal oscillator (8 MHz, a few percent): no crystal" % p.ref)
        xtal = next((c for c, _ in _parts_on(x1) if _is(c, "XTAL")), None) if x1 else None
        across = [_net_of(xtal.ref, "1"), _net_of(xtal.ref, "3")] if xtal is not None and _is(xtal, "XTAL3225") else [_net_of(xtal.ref, k) for k, *_ in xtal.pads] if xtal is not None else []
        if (x1 is not None or x2 is not None) and _judge(xtal is not None and x1 in across and x2 in across, "%s crystal" % p.ref, "%s has a crystal across XTAL1 and XTAL2" % p.ref, "%s needs a crystal across XTAL1 and XTAL2" % p.ref):
            mhz = (_value(xtal.value) or 0) / 1e6; v = RAILS.get(supply[0], 0)
            limit = 4 + (v - 1.8) / 0.9 * 6 if v <= 2.7 else min(20, 10 + (v - 2.7) / 1.8 * 10)
            # Without the supply's voltage the speed limit is not known (the supply rule says so already).
            if v < 1.8:
                ERC_NOTES.append("%s clock speed not judged: the supply voltage is not known" % p.ref)
            else: _judge(mhz <= limit, "%s clock" % p.ref, "%g MHz is within %.1f MHz at %g V" % (mhz, limit, v), "%g MHz is over the %.1f MHz this chip allows at %g V" % (mhz, limit, v))
            _judge(bool(_between(x1, GROUND, "C")) and bool(_between(x2, GROUND, "C")), "%s load capacitors" % p.ref, "%s crystal has both load capacitors" % p.ref, "%s crystal needs a load capacitor on each side" % p.ref)
        # Signals the chip must make or read on particular pins.
        pwm, adc = (MCU_PWM_DIP, MCU_ADC_DIP) if _package(p.ref).startswith("DIP") else (MCU_PWM, MCU_ADC)
        for d in parts:
            if _chip(d) == "IR2104":
                pin = next((a.split(".", 1)[1] for a in _pins(_on(d.ref, "IR2104", "IN")) if a.startswith(p.ref + ".")), None)
                _judge(pin in pwm, "%s PWM" % d.ref, "%s IN comes from %s pin %s (%s)" % (d.ref, p.ref, pin, pwm.get(pin)), "%s IN comes from %s pin %s, which has no PWM output" % (d.ref, p.ref, pin))
                pin = next((a.split(".", 1)[1] for a in _pins(_on(d.ref, "IR2104", "SD")) if a.startswith(p.ref + ".")), None)
                _judge(pin is not None, "%s shutdown" % d.ref, "%s SD comes from %s pin %s" % (d.ref, p.ref, pin), "%s SD is not driven by %s" % (d.ref, p.ref))
            if _chip(d) == "LM358":
                for ch in ("1", "2"):
                    out = _on(d.ref, "LM358", "OUT%s" % ch)
                    pin = next((a.split(".", 1)[1] for a in _pins(out) if a.startswith(p.ref + ".")), None) if out else None
                    if pin is not None: _judge(pin in adc, "%s reading" % d.ref, "%s output %s reaches %s" % (d.ref, ch, adc.get(pin)), "%s output %s reaches %s pin %s, which has no ADC" % (d.ref, ch, p.ref, pin))
        # Its datasheet ("Unconnected Pins"): an unused port pin is left open with its pull-up on, never
        # tied straight to VCC or GND, where a pin set as output by mistake shorts the supply.
        power = {GROUND, *[_net_of(p.ref, k) for k in _function(chip, p.ref, "VCC")]} - {None}
        named = set(_pinmap(chip, p.ref))
        tied = sorted((a.split(".", 1)[1] for n in power for a in _pins(n) if a.startswith(p.ref + ".") and a.split(".", 1)[1] not in named), key=lambda x: int(x) if x.isdigit() else 999)
        _judge(not tied, "%s unused pins" % p.ref, "%s has no port pin tied straight to a supply" % p.ref,
               "%s port pins %s are tied straight to a supply: its datasheet says leave unused pins open with the internal pull-up on (or tie them through a resistor), since a pin set as output by mistake shorts the supply" % (p.ref, ", ".join(tied)))
        for name in ("MOSI", "MISO", "SCK"):
            net = _on(p.ref, chip, name)
            if net and any(a.split(".", 1)[0].startswith("J") for a in _pins(net)): _ok("%s %s" % (p.ref, name), "%s pin %s reaches the connector" % (p.ref, name))
    elif chip == "NE555":
        vcc, gnd, rst = [_on(p.ref, chip, k) for k in ("VCC", "GND", "RESET")]
        _judge(gnd == GROUND, "%s ground" % p.ref, "%s GND is on ground" % p.ref, "%s GND is on %s" % (p.ref, gnd))
        _judge(rst == vcc, "%s reset" % p.ref, "%s RESET is held high" % p.ref, "%s RESET is on %s, not VCC" % (p.ref, rst))
    elif chip == "MCP73831":
        # Microchip MCP73831 Li-ion charger: VDD 3.75 to 6 V, a capacitor on VDD and on VBAT, and
        # R_PROG to ground sets the charge current, I = 1000 V / R_PROG (15 to 500 mA).
        vdd, vss, vbat, prog = [_on(p.ref, chip, k) for k in ("VDD", "VSS", "VBAT", "PROG")]
        _rail_between("%s input" % p.ref, vdd, 3.75, 6.0, p.ref)
        _judge(vss == GROUND, "%s ground" % p.ref, "%s VSS is on ground" % p.ref, "%s VSS is on %s" % (p.ref, vss))
        _decoupled(p, vdd)
        _judge(bool(_between(vbat, GROUND, "C")), "%s battery capacitor" % p.ref, "%s has its capacitor from VBAT to ground" % p.ref, "%s needs a capacitor from VBAT to ground (4.7 uF)" % p.ref)
        rp = _between(prog, GROUND, "R") if prog else []
        if _judge(bool(rp), "%s charge current" % p.ref, "%s PROG has its resistor to ground" % p.ref, "%s PROG needs a resistor to ground: it sets the charge current (I = 1000 V / R)" % p.ref):
            ohms = _value(rp[0].value)
            if ohms:
                ma = 1000.0 / ohms * 1000.0
                if _judge(15 <= ma <= 500, "%s charge current range" % p.ref, "%s charges at %.0f mA (R_PROG %s)" % (p.ref, ma, rp[0].value), "%s would charge at %.0f mA with R_PROG %s; the MCP73831 does 15 to 500 mA" % (p.ref, ma, rp[0].value)):
                    ERC_NOTES.append("%s charges at %.0f mA" % (p.ref, ma))

    elif chip in PACK_RULES:
        info = PACK_INFO[chip]
        cite = "%s, %s" % (info["title"], info["pages"]) if info["pages"] else info["title"]
        stats = PACK_STATS.setdefault(info["id"], {"part": chip, "status": info["status"], "refs": [], "passed": 0, "failed": 0})
        stats["refs"].append(p.ref)
        def _pk_judge(ok, rule, good, bad, why):
            _judge(ok, rule, "%s (%s)" % (good, cite), "%s: %s (%s)" % (bad, why, cite))
            stats["passed" if ok else "failed"] += 1
        on = lambda name: _on(p.ref, chip, name)
        for r in PACK_RULES[chip]:
            k, why = r.get("kind"), r.get("why", "")
            if k == "ground":
                off = [x for x in r.get("pins", []) if on(x) != GROUND]
                _pk_judge(not off, "%s ground" % p.ref, "%s %s on ground" % (p.ref, "/".join(r.get("pins", []))), "%s %s not on ground" % (p.ref, "/".join(off)), why)
            elif k == "supply":
                v = RAILS.get(on(r.get("pin")))
                lo, hi = float(r.get("min", 0)), float(r.get("max", 0))
                _pk_judge(v is not None and lo <= v <= hi, "%s %s supply" % (p.ref, r.get("pin")),
                          "%s %s at %s V (allowed %g to %g V)" % (p.ref, r.get("pin"), v, lo, hi),
                          "%s %s: nothing says what voltage its net carries" % (p.ref, r.get("pin")) if v is None else "%s %s at %g V, outside %g to %g V" % (p.ref, r.get("pin"), v, lo, hi), why)
            elif k == "cap_to_ground":
                _pk_judge(bool(_between(on(r.get("pin")), GROUND, "C")), "%s %s capacitor" % (p.ref, r.get("pin")),
                          "%s %s has its capacitor to ground" % (p.ref, r.get("pin")), "%s %s needs a capacitor to ground" % (p.ref, r.get("pin")), why)
            elif k == "decoupling":
                net = on(r.get("pin"))
                pads = [_pad_at(p, num) for num in _function(chip, p.ref, r.get("pin"))] or [(p.x, p.y)]
                near = [c for c in _between(net, GROUND, "C") if min(abs(c.x - x) + abs(c.y - y) for x, y in pads) <= 15]
                _pk_judge(bool(near), "%s %s decoupling" % (p.ref, r.get("pin")), "%s %s has %s within 15 mm" % (p.ref, r.get("pin"), near[0].ref if near else ""),
                          "%s %s has no capacitor to ground within 15 mm" % (p.ref, r.get("pin")), why)
            elif k == "cap_between":
                _pk_judge(bool(_between(on(r.get("a")), on(r.get("b")), "C")), "%s %s-%s capacitor" % (p.ref, r.get("a"), r.get("b")),
                          "%s has its capacitor from %s to %s" % (p.ref, r.get("a"), r.get("b")), "%s needs a capacitor from %s to %s" % (p.ref, r.get("a"), r.get("b")), why)
            elif k == "resistor_to_ground":
                _pk_judge(bool(_between(on(r.get("pin")), GROUND, "R")), "%s %s resistor" % (p.ref, r.get("pin")),
                          "%s %s has its resistor to ground" % (p.ref, r.get("pin")), "%s %s needs a resistor to ground" % (p.ref, r.get("pin")), why)
            elif k == "resistor_between":
                _pk_judge(bool(_between(on(r.get("a")), on(r.get("b")), "R")), "%s %s-%s resistor" % (p.ref, r.get("a"), r.get("b")),
                          "%s has its resistor from %s to %s" % (p.ref, r.get("a"), r.get("b")), "%s needs a resistor from %s to %s" % (p.ref, r.get("a"), r.get("b")), why)
            elif k == "same_net":
                nets_ = {on(x) for x in r.get("pins", [])}
                _pk_judge(len(nets_) == 1 and None not in nets_, "%s %s together" % (p.ref, "=".join(r.get("pins", []))),
                          "%s %s share one net" % (p.ref, ", ".join(r.get("pins", []))), "%s %s must share one net" % (p.ref, ", ".join(r.get("pins", []))), why)
            elif k == "drives_gate":
                net = on(r.get("pin"))
                fet = next((f for f in parts if (f.value or "").upper() in FETS and _net_of(f.ref, "4") in _through_r(net)), None) if net else None
                _pk_judge(fet is not None, "%s %s gate" % (p.ref, r.get("pin")), "%s %s drives %s" % (p.ref, r.get("pin"), fet.ref if fet else ""),
                          "%s %s reaches no MOSFET gate" % (p.ref, r.get("pin")), why)
    elif chip == "BQ76920":
        # TI BQ76920, a 3- to 5-cell monitor (datasheet SLUSBK2I): every cell input through an RC filter;
        # for 4 cells VC4 shorted to VC3, for 3 cells VC4-VC3-VC2 (table 9-2); capacitors on CAP1 and
        # REGOUT; a thermistor or pull-down on TS1; BAT filtered, 6 to 25 V; low-side N-FETs on DSG and
        # CHG; OCD at most 100 mV and SCD at most 200 mV across the sense resistor.
        g = lambda k: _on(p.ref, chip, k)
        _judge(g("VSS") == GROUND, "%s ground" % p.ref, "%s VSS is on ground" % p.ref, "%s VSS is on %s" % (p.ref, g("VSS")))
        vc = [g("VC%d" % i) for i in range(6)]
        if all(v is not None for v in vc):
            shorts = [i for i in range(5) if vc[i + 1] == vc[i]]
            cells = 5 - len(shorts)
            allowed = {5: [], 4: [3], 3: [2, 3]}
            if _judge(allowed.get(cells) == shorts, "%s cell inputs" % p.ref, "%s monitors %d cells, its cell inputs wired as TI's table 9-2 says" % (p.ref, cells),
                      "%s cell inputs: TI's table 9-2 shorts VC4 to VC3 for 4 cells, and VC4, VC3, VC2 together for 3 cells (VC0 is cell 1 minus, VC5 the top cell plus); here %s" % (
                          p.ref, ", ".join("VC%d=VC%d" % (i + 1, i) for i in shorts) or "no input is shorted")):
                ERC_NOTES.append("%s monitors %d cells in series" % (p.ref, cells))
            unfiltered = [n for n in sorted(set(vc)) if not (any(_is(q, "R") for q, _ in _parts_on(n)) and any(_is(q, "C") for q, _ in _parts_on(n)))]
            _judge(not unfiltered, "%s cell filters" % p.ref, "%s has an RC filter on every cell input" % p.ref,
                   "%s cell inputs %s have no RC filter: TI asks a series resistor (40 to 1000 ohm) and a capacitor (0.1 to 10 uF) on each" % (p.ref, ", ".join(unfiltered)))
        bat = g("BAT")
        _rail_between("%s supply" % p.ref, bat, 6.0, 25.0, p.ref)
        _judge(bool(_between(bat, GROUND, "C")), "%s BAT filter" % p.ref, "%s BAT has its filter capacitor" % p.ref, "%s BAT needs its filter: a capacitor to VSS (1 to 40 uF) behind a resistor (40 to 1000 ohm) from the top cell" % p.ref)
        for name, what in (("CAP1", "1 uF"), ("REGOUT", "1 to 4.7 uF")):
            _judge(bool(_between(g(name), GROUND, "C")), "%s %s capacitor" % (p.ref, name), "%s %s has its capacitor" % (p.ref, name), "%s %s needs a capacitor to VSS (%s): the datasheet says one must be installed" % (p.ref, name, what))
        _judge(bool(_between(g("TS1"), GROUND, "R", "NTC", "TH")), "%s thermistor" % p.ref, "%s TS1 has its thermistor or pull-down to VSS" % p.ref, "%s TS1 needs a 10 k thermistor (103AT) or a pull-down to VSS: the chip boots on its rising edge" % p.ref)
        srp, srn = g("SRP"), g("SRN")
        _judge(bool(srp and srn and _between(srp, srn, "C")), "%s sense filter" % p.ref, "%s has a capacitor across SRP and SRN" % p.ref, "%s needs a filter on the current sense: a capacitor across SRP and SRN, fed through 100 to 1000 ohm from each end of the sense resistor" % p.ref)
        if srp and srn:
            ends_p, ends_n = _through_r(srp), _through_r(srn)
            shunt = next((q for q in parts if _is(q, "R") and len(q.pads) == 2 and (_value(q.value) or 1) < 1.0 and (
                (_two(q)[0] in ends_p and _two(q)[1] in ends_n) or (_two(q)[1] in ends_p and _two(q)[0] in ends_n))), None)
            if _judge(shunt is not None, "%s sense resistor" % p.ref, "%s senses current across %s" % (p.ref, shunt.ref if shunt else ""), "%s SRP and SRN reach no sense resistor (under 1 ohm) between them" % p.ref):
                ohms = _value(shunt.value)
                load = max([float(a) for a in (P.get("currents") or {}).values()] or [0.0])
                if ohms and load:
                    ocd, scd = 0.100 / ohms, 0.200 / ohms
                    # The currents size the copper, so they are the peak: the short-circuit trip (200 mV,
                    # after 70 to 400 us) must reach above it. The overcurrent trip (100 mV) waits up to 1.28 s,
                    # so a peak above it is fine if shorter than that, a continuous current is not: a note.
                    _judge(scd > load, "%s short-circuit range" % p.ref, "%s can trip a short circuit up to %.0f A (200 mV across %s), above the %g A peak" % (p.ref, scd, shunt.value, load),
                           "%s: across %s the highest short-circuit threshold (200 mV) is %.1f A, not above the %g A peak, so the chip cannot tell a short from the load; a smaller sense resistor" % (p.ref, shunt.value, scd, load))
                    ERC_NOTES.append("%s overcurrent trip up to %.1f A (100 mV across %s, after 8 ms to 1.28 s)%s" % (
                        p.ref, ocd, shunt.value, "" if ocd >= load else ": a %g A peak must be shorter than the overcurrent delay, or it trips" % load))
        for name in ("DSG", "CHG"):
            net = g(name)
            fet = next((f for f in parts if (f.value or "").upper() in FETS and _net_of(f.ref, "4") in _through_r(net)), None) if net else None
            _judge(fet is not None, "%s %s" % (p.ref, name), "%s %s drives %s" % (p.ref, name, fet.ref if fet else ""), "%s %s reaches no MOSFET gate: it drives the low-side N-channel FET" % (p.ref, name))

for p in parts:
    if _is(p, "LED") and len(p.pads) == 2:
        k, a = _two(p)
        if k is None or a is None: continue
        if GROUND and GROUND in (k, a):
            if not _judge(k == GROUND, "%s polarity" % p.ref, "%s cathode (pad 1) is on ground" % p.ref, "%s has its anode on ground; pad 1 is the cathode" % p.ref): continue
            r = next((x for x, _ in _parts_on(a) if _is(x, "R")), None)
            if _judge(r is not None, "%s resistor" % p.ref, "%s has a series resistor" % p.ref, "%s has no series resistor" % p.ref):
                drive = RAILS.get(next((n for n in _two(r) if n != a), None))
                if drive is None:
                    drive = max((RAILS.get(_net_of(q.ref, "5"), 0) for q in parts if _chip(q) == "ATMEGA1284"), default=0) or next((v for n, v in RAILS.items() if v and v <= 5.5), None)
                if drive and _value(r.value):
                    ma = (drive - 2.0) / _value(r.value) * 1000
                    _judge(ma <= 20, "%s current" % p.ref, "%s draws %.1f mA" % (p.ref, ma), "%s draws %.1f mA, more than a pin can give" % (p.ref, ma))
    if _is(p, "CAPE") and len(p.pads) == 2:
        plus, minus = _two(p)
        vp, vm = RAILS.get(plus), RAILS.get(minus)
        if vp is not None and vm is not None:
            _judge(vp >= vm, "%s polarity" % p.ref, "%s plus (pad 1) is on %s" % (p.ref, plus), "%s has its plus (pad 1) on the lower side" % p.ref)
            rated = _rating(p.value)
            if rated: _judge(abs(vp - vm) <= 0.8 * rated, "%s voltage" % p.ref, "%s sees %g V of its %g V" % (p.ref, abs(vp - vm), rated), "%s sees %g V, over 80%% of its %g V" % (p.ref, abs(vp - vm), rated))

_covered = bool(ERC_PASSED or ERC_FAILED)
# A chip that broke a rule is most often wired by the wrong pin numbers: its pins by the datasheet
# come first, so whoever fixes it reads them before anything else.
for p in parts:
    chip = _chip(p)
    if chip and any(r["rule"].startswith(p.ref + " ") for r in ERC_FAILED):
        order = sorted(_pinmap(chip, p.ref).items(), key=lambda kv: int(kv[0]) if kv[0].isdigit() else 999)
        # The numbers of one package are not another's: said where they are mixed up most.
        hint = ""
        if chip == "ATMEGA1284" and not _package(p.ref).startswith("DIP"):
            hint = " (TQFP-44 and QFN-44 numbers, for this footprint: pin 1 is PB5/MOSI and PB0 is pin 40; PB0 = pin 1 and VCC = pin 10 are the DIP-40 numbers, which do not fit it)"
        named = "" if (p.value or "").upper().startswith(chip) else " judged as %s by its part number in %s," % (chip, p.value)
        ERC_FAILED.insert(0, {"rule": "%s pinout" % p.ref, "detail": "%s (%s, %s),%s its pins by the datasheet%s: %s" % (p.ref, chip, _package(p.ref), named, hint, ", ".join("%s %s" % kv for kv in order))})
# A pack's trial on this board: its rules all judged and none failed, nor any of its chip's pins.
PACKS_JUDGED = {}
for _id, _st in PACK_STATS.items():
    _bad = [e["rule"] for e in ERC_FAILED if any(e["rule"].startswith(ref + " ") for ref in _st["refs"]) and not e["rule"].endswith(" pinout")]
    PACKS_JUDGED[_id] = dict(_st, held=_st["passed"] > 0 and not _bad, failed_rules=_bad[:10])
    if _st["status"] != "active":
        ERC_NOTES.append("%s judged by a draft rule pack for %s (written from its datasheet by a bot, not yet reviewed)" % ("/".join(_st["refs"]), _st["part"]))
ELECTRICAL = {"packs": PACKS_JUDGED, "rules_passed": len(ERC_PASSED), "failed": ERC_FAILED, "not_covered": ERC_UNCOVERED, "notes": ERC_NOTES, "rails": RAILS, "covered": _covered, "passed": _covered and not ERC_FAILED}
# Text, not a table: a .csv here would count as a data result, and this is a report for the person.
with open("/output/electrical_check.txt", "w") as _f:
    _f.write("Electrical check against the parts' datasheets. Wiring and arithmetic, not a bench test.\n\n")
    for r in ERC_FAILED: _f.write("FAILED  %s\n" % r["detail"])
    for r in ERC_PASSED: _f.write("passed  %s\n" % r["detail"])
    for u in ERC_UNCOVERED: _f.write("not covered  %s: no datasheet rules for this part\n" % u)
    for n in ERC_NOTES: _f.write("note  %s\n" % n)
`;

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
