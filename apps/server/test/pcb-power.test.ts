import { describe, expect, it } from 'vitest';
import { getLabEngine } from '../src/lab/engines.ts';
import { ipcWidthMm } from '../src/lab/pcb-power.ts';

const engine = () => {
  const e = getLabEngine('pcb_design');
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

  it('reads its own saved design again (the live build in KiCad starts from it)', () => {
    const once = engine().params.parse(pdb({ currents: { VBAT: 4 } })) as Record<string, unknown>;
    const saved = JSON.parse(JSON.stringify(once)) as Record<string, unknown>;
    delete saved.power_paths;
    const again = engine().params.parse(saved) as Record<string, unknown>;
    expect(again.nets).toEqual(once.nets);
    expect(again.power_paths).toEqual(once.power_paths);
  });
});
