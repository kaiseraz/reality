/**
 * What a board must get right before anything is placed: that its nets are its own circuit
 * (not the example's, and no part left without a connection), and that every path that
 * carries current has the copper for it. A board once came back "met" with the nets of a
 * 555 blinker on a drone's power board, and power on 0.4 mm tracks.
 */

/** A part that may have no electrical connection: a mounting hole. */
const UNWIRED = /^HOLE/i;

export interface BoardSpec {
  parts: {
    ref: string;
    footprint: string;
    value?: string | undefined;
    pads?: { num: string | number }[] | undefined;
  }[];
  nets: {
    name: string;
    pins: string[];
    class?: string | undefined;
    width_mm?: number | undefined;
  }[];
  pours?: { net: string; layer: string }[] | undefined;
  currents?: Record<string, number> | undefined;
}

/** Track widths above this route badly and are copper pours in practice. */
export const MAX_TRACK_MM = 5;

/**
 * IPC-2221 width of an outer-layer track for a current: I = 0.048 · ΔT^0.44 · A^0.725 with A
 * in square mils, here for 1 oz (35 µm) copper and a 10 °C rise unless said otherwise.
 */
export function ipcWidthMm(amps: number, riseC = 10, copperUm = 35): number {
  if (amps <= 0) return 0;
  const areaMil2 = (amps / (0.048 * riseC ** 0.44)) ** (1 / 0.725);
  return (areaMil2 / (copperUm / 25.4)) * 0.0254;
}

const sameNets = (a: BoardSpec['nets'], b: BoardSpec['nets']) => {
  const key = (n: BoardSpec['nets']) =>
    n
      .map((x) => `${x.name}:${[...x.pins].sort().join(',')}`)
      .sort()
      .join('|');
  return key(a) === key(b);
};

/** Why these nets are not this board's own circuit; empty when they are. */
export function circuitProblems(spec: BoardSpec, example: BoardSpec): string[] {
  const problems: string[] = [];
  const partKey = (p: BoardSpec['parts']) =>
    p
      .map((x) => `${x.ref}:${x.footprint.toUpperCase()}`)
      .sort()
      .join('|');
  if (sameNets(spec.nets, example.nets) && partKey(spec.parts) !== partKey(example.parts)) {
    problems.push(
      'These are the nets of the built-in example (a 555 blinker), not of this board. Write the nets of your own circuit from its schematic: every pin that connects, by part and pad.',
    );
  }
  const wired = new Set(spec.nets.flatMap((n) => n.pins.map((p) => p.split('.', 1)[0])));
  const loose = spec.parts
    .filter((p) => !UNWIRED.test(p.footprint) && !wired.has(p.ref))
    .map((p) => `${p.ref}${p.value ? ` (${p.value})` : ''}`);
  if (loose.length) {
    problems.push(
      `${loose.join(', ')} ${loose.length === 1 ? 'is' : 'are'} not connected to anything: no net names a pad of ${loose.length === 1 ? 'it' : 'them'}. Connect every part, or leave it off the board.`,
    );
  }
  // A net that reaches one pad connects nothing. On a chip that is a named spare pin; on a
  // two-pad part or a connector it is a fault: a bot once left a battery's minus and a charge
  // resistor's other end each alone on a net of their own.
  const byRef = new Map(spec.parts.map((p) => [p.ref, p] as const));
  const alone = spec.nets
    .filter((n) => n.pins.length === 1)
    .flatMap((n) => {
      const pin = n.pins[0] ?? '';
      const part = byRef.get(pin.split('.', 1)[0] ?? '');
      if (!part) return [];
      const pads = footprintPads(part.footprint, part.pads);
      const connector =
        /^(HEADER|JST|XT\d|PAD_TH|USB)/i.test(part.footprint) || /connector/i.test(part.footprint);
      return (pads !== null && pads.length > 0 && pads.length <= 2) || connector
        ? [`${n.name} reaches only ${pin}`]
        : [];
    });
  if (alone.length) {
    problems.push(
      `${alone.join('; ')}. A net joins two pads at least: a resistor's other end, a battery's minus and the like belong on a real net (often GND); a pad meant to stay open is left out of every net.`,
    );
  }
  return problems;
}

export interface PowerPath {
  net: string;
  amps: number;
  /** IPC-2221 width for 1 oz outer copper and a 10 °C rise. */
  need_mm: number;
  /** The width the router uses. */
  track_mm: number;
  /** A copper pour carries what a track cannot. */
  pour: boolean;
}

/**
 * The copper each current needs. A net whose width fits gets tracks that wide; one that needs
 * more than a track can be must have a copper pour, or the board is refused with the numbers.
 */
export function powerPaths(spec: BoardSpec): { paths: PowerPath[]; problems: string[] } {
  const paths: PowerPath[] = [];
  const problems: string[] = [];
  for (const [net, amps] of Object.entries(spec.currents ?? {})) {
    const n = spec.nets.find((x) => x.name === net);
    if (!n) {
      problems.push(`currents names ${net}, which is not a net of this board.`);
      continue;
    }
    const need = ipcWidthMm(amps);
    const pour = (spec.pours ?? []).some((p) => p.net === net);
    if (need > MAX_TRACK_MM && !pour) {
      problems.push(
        `${net} carries ${amps} A: IPC-2221 needs ${need.toFixed(1)} mm of 1 oz outer copper for a 10 °C rise, wider than a track can be. Give ${net} a copper pour (pours: [{"net":"${net}","layer":"F.Cu"}], and B.Cu for both sides), use soldered bus bars or pads for the battery leads, or say the real current.`,
      );
      continue;
    }
    // Under a pour the plane carries the current; the track only joins the pads to it.
    // A small current never makes a track thinner than the board's own (0.1 mm is the least a spec takes).
    const track = Math.min(
      MAX_TRACK_MM,
      Math.max(n.width_mm ?? 0, 0.1, pour ? Math.min(need, 2) : need),
    );
    paths.push({
      net,
      amps,
      need_mm: Math.round(need * 100) / 100,
      track_mm: Math.round(track * 100) / 100,
      pour,
    });
  }
  return { paths, problems };
}

const range = (n: number) => Array.from({ length: n }, (_, i) => String(i + 1));

/**
 * The pad numbers of a footprint the lab knows, as the board builder makes them; null for a
 * name it does not know. A mounting hole has none.
 */
export function footprintPads(name: string, custom?: { num: string | number }[]): string[] | null {
  const n = name.toUpperCase();
  let m: RegExpExecArray | null;
  if (/^(R|C|L|LED|D)(0402|0603|0805|1206)$/.test(n)) return range(2);
  if ((m = /^(?:SOIC(8|14|16)|TSSOP(14|16|20)|DIP(8|14|16|20|28)|TQFP(32|44|48|64))$/.exec(n))) {
    return range(Number(m[1] ?? m[2] ?? m[3] ?? m[4]));
  }
  if ((m = /^HEADER(?:(\d+)X)?(\d+)$/.exec(n))) return range(Number(m[1] ?? 1) * Number(m[2]));
  // JST PH (2.00 mm) and XH (2.50 mm), through-hole, for batteries (pcb_design).
  if ((m = /^JST(PH|XH)(\d+)$/.exec(n))) return range(Number(m[2]));
  if ((m = /^JST(\d+)$/.exec(n))) return [...range(Number(m[1])), 'MP1', 'MP2'];
  if (n === 'SOT23') return range(3);
  if (n === 'SOT23_5') return range(5);
  if (['SOD123', 'R2512', 'L_SMD6', 'CAPE8', 'CAPE10'].includes(n)) return range(2);
  if (n === 'XTAL3225' || n === 'SW_TACT') return range(4);
  if (n === 'TESTPOINT' || /^PAD_TH\d$/.test(n)) return ['1'];
  if (/^HOLE[0-9.]+$/.test(n)) return [];
  if (n === 'PQFN5X6') return range(5);
  if (n === 'SOT223') return ['1', '2', '3', '2b'];
  // The AMASS battery connectors (pcb_design): 1 is plus.
  if (/^XT(30|60|90)$/.test(n)) return range(2);
  if (n === 'CUSTOM') return custom?.length ? custom.map((p) => String(p.num)) : null;
  return null;
}

export const KNOWN_FOOTPRINTS =
  'R/C/L/LED/D + 0402|0603|0805|1206 (e.g. R0603), SOIC8|14|16, TSSOP14|16|20, TQFP32|44|48|64, PQFN5X6, SOT223, SOD123, R2512, XTAL3225, CAPE8|10, L_SMD6, SW_TACT, JST<n>, PAD_TH<d> (one through-hole pad, d = drill in mm, 1–9: battery and ESC solder pads), SOT23, SOT23_5, DIP8..28, HEADER<n> or HEADER<rows>x<n>, HOLE<d>, TESTPOINT, CUSTOM with pads';

/**
 * What the board builder would refuse, said before it starts: unknown footprints, refs or
 * pads, and a pad in two nets. Found here, the bot hears it at once from its own call and fixes
 * it, instead of waiting for a run that already ended.
 */
export function specProblems(spec: {
  parts: { ref: string; footprint: string; pads?: { num: string | number }[] | undefined }[];
  nets: { name: string; pins: string[] }[];
  pours?: { net: string; layer: string; rect?: number[] | undefined }[] | undefined;
}): string[] {
  const problems: string[] = [];
  // Copper over the whole side for more than one net cannot be: each would be everywhere. A BMS spec
  // gave four nets full top pours, and no track reached the chip's ground pins between them.
  for (const layer of new Set((spec.pours ?? []).map((z) => z.layer))) {
    const whole = (spec.pours ?? []).filter((z) => z.layer === layer && !z.rect);
    const nets = [...new Set(whole.map((z) => z.net))];
    if (nets.length > 1) {
      problems.push(
        `${layer} has a pour over the whole board for ${nets.join(', ')}: copper of one net covers a side, the others need a rect [x0, y0, x1, y1] where their copper goes (where their current flows).`,
      );
    }
  }
  const pads = new Map<string, string[] | null>();
  for (const p of spec.parts) {
    if (pads.has(p.ref)) problems.push(`Part reference ${p.ref} is used twice.`);
    // A KiCad library footprint names its own pads; the board lab checks them against the library.
    const known = p.footprint.includes(':') ? [] : footprintPads(p.footprint, p.pads);
    if (known === null) {
      problems.push(
        p.footprint.toUpperCase() === 'CUSTOM'
          ? `${p.ref} is CUSTOM but has no pads: give pads [{num, shape, x, y, w, h, drill}].`
          : `${p.ref} has the footprint "${p.footprint}", which the lab does not know. Known: ${KNOWN_FOOTPRINTS}.`,
      );
    }
    pads.set(p.ref, known);
  }
  const names = new Set<string>();
  const owner = new Map<string, string>();
  for (const n of spec.nets) {
    if (names.has(n.name)) problems.push(`Net ${n.name} is named twice.`);
    names.add(n.name);
    for (const pin of n.pins) {
      const dot = pin.indexOf('.');
      if (dot < 1) {
        problems.push(`Pin "${pin}" in ${n.name} must look like REF.PAD (e.g. U1.8).`);
        continue;
      }
      const ref = pin.slice(0, dot);
      const pad = pin.slice(dot + 1);
      if (!pads.has(ref)) {
        problems.push(`Net ${n.name} names ${pin}, but there is no part ${ref}.`);
        continue;
      }
      const list = pads.get(ref);
      if (list && list.length && !list.includes(pad)) {
        problems.push(`Net ${n.name} names ${pin}, but ${ref} has pads ${list.join(', ')} only.`);
      }
      const was = owner.get(pin);
      if (was && was !== n.name) {
        problems.push(
          `Pad ${pin} is in two nets (${was}, ${n.name}). One pad is one net: if they are the same node, merge the nets; if not, it is the wrong pad.`,
        );
      }
      owner.set(pin, n.name);
    }
  }
  return problems;
}
