import { describe, expect, it } from 'vitest';
import { getLabEngine } from '../src/lab/engines.ts';
import { footprintPads, ipcWidthMm, specProblems } from '../src/lab/pcb-power.ts';

const engine = () => {
  const e = getLabEngine('pcb_classic');
  if (!e) throw new Error('no pcb engine');
  return e;
};
const issues = (params: unknown): string[] => {
  const r = engine().params.safeParse(params);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

/** A small drone power board: battery in, four ESC outputs, a 5 V regulator. */
const pdb = (extra: Record<string, unknown> = {}) => ({
  board: { width_mm: 40, height_mm: 40 },
  parts: [
    { ref: 'J1', footprint: 'PAD_TH2', value: 'BAT+' },
    { ref: 'J2', footprint: 'PAD_TH2', value: 'BAT-' },
    { ref: 'J3', footprint: 'HEADER1x2', value: 'ESC1' },
    { ref: 'J4', footprint: 'HEADER1x2', value: 'ESC2' },
    { ref: 'H1', footprint: 'HOLE3.2' },
  ],
  nets: [
    { name: 'VBAT', pins: ['J1.1', 'J3.1', 'J4.1'] },
    { name: 'GND', pins: ['J2.1', 'J3.2', 'J4.2'] },
  ],
  ...extra,
});

describe('a board is its own circuit, with copper for its currents', () => {
  it('computes IPC-2221 widths: about 0.3 mm for 1 A, 2.8 mm for 5 A', () => {
    expect(ipcWidthMm(1)).toBeCloseTo(0.3, 1);
    expect(ipcWidthMm(5)).toBeGreaterThan(2.6);
    expect(ipcWidthMm(5)).toBeLessThan(3);
    expect(ipcWidthMm(0)).toBe(0);
  });

  it('keeps the example only when no circuit was given, and the preset whole', () => {
    expect(issues({})).toEqual([]);
    expect(issues({ board: { width_mm: 30, height_mm: 30 } })).toEqual([]);
    expect(issues({ preset: 'bldc_driver' })).toEqual([]);
    // Parts without nets are half a board, not the example's nets on them.
    expect(issues({ parts: [{ ref: 'J1', footprint: 'HEADER1x2' }] }).length).toBeGreaterThan(0);
  });

  it("refuses the example's nets on other parts, and parts nothing connects", () => {
    const ex = engine().params.parse({}) as { parts: unknown[]; nets: unknown[] };
    const copied = issues({
      parts: [...ex.parts, { ref: 'M1', footprint: 'HEADER1x3', value: 'ESC1' }],
      nets: ex.nets,
    });
    expect(copied.join(' ')).toContain('nets of the built-in example');
    expect(copied.join(' ')).toContain('M1 (ESC1) is not connected');
    // A mounting hole needs no net.
    expect(issues(pdb())).toEqual([]);
  });

  it('widens power tracks by their current, and refuses a big current without a pour', () => {
    const p = engine().params.parse(pdb({ currents: { VBAT: 4 } })) as {
      nets: { name: string; class?: string; width_mm?: number }[];
      power_paths: { net: string; need_mm: number; track_mm: number }[];
    };
    const vbat = p.nets.find((n) => n.name === 'VBAT');
    expect(vbat?.class).toBe('power');
    expect(vbat?.width_mm).toBeGreaterThan(2);
    expect(p.power_paths[0]).toMatchObject({ net: 'VBAT', pour: false });

    const big = issues(pdb({ currents: { VBAT: 60 } }));
    expect(big.join(' ')).toMatch(/VBAT carries 60 A: IPC-2221 needs \d+\.\d mm/);
    expect(big.join(' ')).toContain('copper pour');
    // With a pour on that net, the plane carries it and the track only joins the pads.
    const poured = engine().params.parse(
      pdb({ currents: { VBAT: 60 }, pours: [{ net: 'VBAT', layer: 'F.Cu' }] }),
    ) as { power_paths: { track_mm: number; pour: boolean }[] };
    expect(poured.power_paths[0]).toMatchObject({ pour: true, track_mm: 2 });
    expect(issues(pdb({ currents: { VBUS: 1 } })).join(' ')).toContain('VBUS');
  });

  it('reads its own parsed params again, as the plan check and the live build do', () => {
    const once = engine().params.parse(pdb({ currents: { VBAT: 4 } })) as Record<string, unknown>;
    const saved = JSON.parse(JSON.stringify(once)) as Record<string, unknown>;
    const again = engine().params.parse(saved) as Record<string, unknown>;
    expect(again.nets).toEqual(once.nets);
    expect(again.power_paths).toEqual(once.power_paths);
  });

  it('says at once what the builder would refuse: footprints, parts, pads, a pad in two nets', () => {
    const bad = issues(
      pdb({
        parts: [
          { ref: 'J1', footprint: 'ESC_PAD' },
          { ref: 'U1', footprint: 'SOIC8', value: 'MP1584' },
          { ref: 'C1', footprint: 'C0805' },
        ],
        nets: [
          { name: 'VBAT', pins: ['J1.1', 'U1.2', 'C1.1', 'U1.7'] },
          { name: 'EN', pins: ['U1.2', 'R9.1'] },
          { name: 'GND', pins: ['C1.3', 'U1.4'] },
        ],
      }),
    ).join(' ');
    expect(bad).toContain('"ESC_PAD", which the lab does not know');
    expect(bad).toContain('PAD_TH<d>');
    expect(bad).toContain('Pad U1.2 is in two nets (VBAT, EN)');
    expect(bad).toContain('there is no part R9');
    expect(bad).toContain('C1 has pads 1, 2 only');
    // The lab's own pad names count, also odd ones.
    expect(footprintPads('SOT223')).toContain('2b');
    expect(footprintPads('JST3')).toEqual(['1', '2', '3', 'MP1', 'MP2']);
    expect(footprintPads('header2x5')).toHaveLength(10);
    expect(footprintPads('CUSTOM', [{ num: 1 }, { num: 'A' }])).toEqual(['1', 'A']);
    expect(footprintPads('CUSTOM')).toBeNull();
  });
});

describe('a net reaches two pads at least', () => {
  const engine2 = () => getLabEngine('pcb_classic')!;
  it("refuses a battery's minus or a resistor's end alone on a net, and keeps a chip's spare pin", () => {
    const r = engine2().params.safeParse({
      board: { width_mm: 25, height_mm: 20 },
      parts: [
        { ref: 'U1', footprint: 'SOT23_5', value: 'MCP73831' },
        { ref: 'R1', footprint: 'R0603', value: '2k' },
        { ref: 'J2', footprint: 'JSTPH2', value: 'battery' },
      ],
      nets: [
        { name: 'PROG', pins: ['U1.5', 'R1.1'] },
        { name: 'PROG_GND', pins: ['R1.2'] },
        { name: 'BAT', pins: ['U1.3', 'J2.1'] },
        { name: 'BAT_GND', pins: ['J2.2'] },
        { name: 'GND', pins: ['U1.2', 'U1.4'] },
        { name: 'STAT', pins: ['U1.1'] },
      ],
    });
    expect(r.success).toBe(false);
    const said = r.success ? '' : r.error.issues.map((i) => i.message).join(' ');
    expect(said).toContain('PROG_GND reaches only R1.2');
    expect(said).toContain('BAT_GND reaches only J2.2');
    // A chip's pin alone on a named net is a spare pin, not a fault.
    expect(said).not.toContain('STAT reaches only');
  });
});

describe('a small current', () => {
  it('never makes a track thinner than a spec takes, so the parsed spec reads again', () => {
    const e = getLabEngine('pcb_classic')!;
    const once = e.params.parse(pdb({ currents: { VBAT: 0.05 } })) as Record<string, unknown>;
    const nets = once.nets as { name: string; width_mm?: number }[];
    expect(nets.find((n) => n.name === 'VBAT')?.width_mm).toBeGreaterThanOrEqual(0.1);
    expect(e.params.safeParse(JSON.parse(JSON.stringify(once))).success).toBe(true);
  });
});

describe('pours', () => {
  it('refuses more than one net poured over the whole of one side, and says to give rects', () => {
    const spec = {
      parts: [{ ref: 'R1', footprint: 'R0603' }],
      nets: [{ name: 'A', pins: ['R1.1', 'R1.2'] }],
    };
    const both = specProblems({
      ...spec,
      pours: [
        { net: 'BATP', layer: 'F.Cu' },
        { net: 'BATN', layer: 'F.Cu' },
        { net: 'GND', layer: 'B.Cu' },
      ],
    });
    expect(both.join(' ')).toMatch(/F\.Cu has a pour over the whole board for BATP, BATN/);
    // One whole side each, or the others where their current flows: fine.
    expect(
      specProblems({
        ...spec,
        pours: [
          { net: 'GND', layer: 'B.Cu' },
          { net: 'BATP', layer: 'F.Cu', rect: [0, 0, 20, 10] },
          { net: 'GND', layer: 'F.Cu' },
        ],
      }),
    ).toEqual([]);
  });
});
