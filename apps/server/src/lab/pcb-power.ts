/**
 * What a board must get right before anything is placed: that its nets are its own circuit
 * (not the example's, and no part left without a connection), and that every path that
 * carries current has the copper for it. A board once came back "met" with the nets of a
 * 555 blinker on a drone's power board, and power on 0.4 mm tracks.
 */

/** A part that may have no electrical connection: a mounting hole. */
const UNWIRED = /^HOLE/i;

export interface BoardSpec {
  parts: { ref: string; footprint: string; value?: string | undefined }[];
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
    const track = Math.min(
      MAX_TRACK_MM,
      Math.max(n.width_mm ?? 0, pour ? Math.min(need, 2) : need),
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
