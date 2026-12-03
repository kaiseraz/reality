import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { getLabEngine } from '../src/lab/engines.ts';
import { LabPresets } from '../src/lab/plan.ts';
import { BOARD_IMAGE } from '../src/lab/pcb-kicad.ts';
import type { CheckResult, StepResult } from '../src/orchestrator/graph.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { checkPrelude, getCheck } from '../src/verification/checks.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

const hasImage = (() => {
  try {
    execFileSync('docker', ['image', 'inspect', BOARD_IMAGE], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('pcb design in KiCad 9 (spec)', () => {
  const engine = () => {
    const e = getLabEngine('pcb_design');
    if (!e) throw new Error('no engine');
    return e;
  };

  it('takes library footprints by id and the AMASS connectors by name, and runs in the board image', () => {
    expect(engine().image).toBe(BOARD_IMAGE);
    const r = engine().params.safeParse({
      board: { width_mm: 30, height_mm: 20 },
      parts: [
        { ref: 'J1', footprint: 'XT60', edge: 'left' },
        { ref: 'U1', footprint: 'Package_DFN_QFN:QFN-16-1EP_3x3mm_P0.5mm_EP1.75x1.75mm' },
      ],
      nets: [
        { name: 'VBAT', pins: ['J1.1', 'U1.1'] },
        { name: 'GND', pins: ['J1.2', 'U1.17'] },
      ],
    });
    expect(r.success, r.success ? '' : r.error.message).toBe(true);
  });

  it('sends the ready motor controller to the classic engine', () => {
    const r = engine().params.safeParse({ preset: 'bldc_driver' });
    expect(r.success).toBe(false);
    expect(r.success ? '' : r.error.issues[0]?.message).toMatch(/pcb_classic/);
    expect(getLabEngine('pcb_classic')?.params.safeParse({ preset: 'bldc_driver' }).success).toBe(
      true,
    );
  });
});

describe.skipIf(!hasImage)('pcb design in KiCad 9 (database, board image)', () => {
  let runtime: Runtime;
  let presets: LabPresets;
  let pool: pg.Pool;
  let dir: string;
  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-kicad-'));
    runtime = await createRuntime(
      loadConfig({ AUTH: 'off', DATABASE_URL: TEST_DATABASE_URL, ARTIFACT_DIR: dir }),
      { planner: new RuleBasedPlanner(), analyst: null, chatModel: null, log: { error: () => {} } },
    );
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    presets = new LabPresets(pool);
  }, 60_000);
  afterAll(async () => {
    await pool?.end();
    await runtime?.close();
    await rm(dir, { recursive: true, force: true });
  });

  let last:
    | {
        detail: { id: string; state?: Record<string, unknown> | null };
        sim?: StepResult | undefined;
      }
    | undefined;
  const design = async (params: Record<string, unknown>) => {
    const task = await runtime.tasks.create('Design a board', { start: false });
    await presets.set(task.id, 'pcb_design', params);
    await runtime.tasks.start(task.id);
    await runtime.tasks.settled(task.id);
    await runtime.tasks.decide(task.id, { approved: true, by: 'user' });
    await runtime.tasks.settled(task.id);
    const detail = (await runtime.tasks.get(task.id))!;
    const sim = ((detail.state?.stepResults ?? []) as StepResult[]).find(
      (r) => r.stepId === 'simulate',
    );
    return { detail, sim, checks: (detail.state?.verification ?? []) as CheckResult[] };
  };

  it('builds the 555 board with library parts, routes it, fills its ground and renders it; KiCad re-checks it', async () => {
    const { sim, checks, detail } = await design({ routing_seconds: 60, title: 'Reality 555' });
    expect(sim?.status, sim?.detail).toBe('done');
    const s = sim?.summary as Record<string, unknown>;
    expect(s.engine).toBe('kicad9');
    expect(s.nets_routed).toBe(s.nets);
    expect(s.drc_violations).toBe(0);
    expect(s.unconnected_items).toBe(0);
    expect(s.design_ok).toBe(true);
    expect(s.footprints).toEqual(
      expect.arrayContaining([
        'Package_SO:SOIC-8_3.9x4.9mm_P1.27mm',
        'Resistor_SMD:R_0603_1608Metric',
        'Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical',
      ]),
    );
    expect(s.renders).toEqual(['render_top.png', 'render_bottom.png', 'render_iso.png']);
    expect(s.schematic).toBe('schematic.svg');
    expect(checks).toHaveLength(1);
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
    expect(checks[0]?.detail).toMatch(/0 design-rule errors, 0 open connections/);
    const files = await runtime.files.forStep(detail.id, 'simulate');
    const names = files.map((f) => f.name);
    for (const n of [
      'board.kicad_pcb',
      'gerbers.zip',
      'board.step',
      'render_iso.png',
      'schematic.kicad_sch',
      'schematic.svg',
      'schematic.pdf',
    ]) {
      expect(names).toContain(n);
    }
    const board = await readFile(
      runtime.files.filePath(files.find((f) => f.name === 'board.kicad_pcb')!),
      'utf8',
    );
    expect(board).toMatch(/^\(kicad_pcb/);
    expect(board).toContain('(zone');
    expect(board).toContain('Reality 555');
    // The schematic: KiCad's own symbols for the passives, the 555 as a box with its pin names.
    const sch = await readFile(
      runtime.files.filePath(files.find((f) => f.name === 'schematic.kicad_sch')!),
      'utf8',
    );
    expect(sch).toContain('(lib_id "Device:R")');
    expect(sch).toContain('(lib_id "Reality:U1")');
    expect(sch).toContain('(name "TRIG"');
    expect(sch).toContain('(label "VCC"');
    last = { detail, sim };
  }, 900_000);

  it("the check fails a board whose pads are not on the design's nets, and an engine whose claims are off", async () => {
    if (!last?.sim) throw new Error('the board test runs first');
    const check = getCheck('pcb_kicad_checked')!;
    const files = await runtime.files.forStep(last.detail.id, 'simulate');
    const inputs = files
      .filter((f) => f.name === 'board.kicad_pcb')
      .map((f) => ({ name: f.name, hostPath: runtime.files.filePath(f) }));
    const spec = last.detail.state?.spec as {
      acceptanceCriteria: { check: { params: { nets: { name: string; pins: string[] }[] } } }[];
    };
    const params = spec.acceptanceCriteria[0]!.check.params;
    const run = async (nets: unknown, claim: unknown) => {
      const exec = await runtime.sandbox.execute({
        taskId: last!.detail.id,
        stepId: 'check:test',
        kind: 'check',
        label: 'check:test',
        code: checkPrelude({ ...params, nets }, claim) + check.body,
        inputs,
        image: check.image ?? BOARD_IMAGE,
        limits: { timeoutMs: 300_000, ...check.limits },
      });
      await exec.result.cleanup();
      return exec.summary as { passed: boolean; note: string };
    };
    // The LED turned round in the design: its two pads are now on each other's nets.
    const turned = params.nets.map((n) => ({
      ...n,
      pins: n.pins.map((p) => (p === 'D1.1' ? 'D1.2' : p === 'D1.2' ? 'D1.1' : p)),
    }));
    const wrong = await run(turned, last.sim.summary);
    expect(wrong.passed).toBe(false);
    expect(wrong.note).toMatch(/pads on another net than the design \(D1\.[12] is on/);
    // The right design, but the engine claimed a smaller board than it made.
    // The 555 is made smaller than the preset board, to what its parts take: the size from the result.
    const made = last.sim.summary as { board_width_mm: number; board_height_mm: number };
    const claim = {
      ...(last.sim.summary as Record<string, unknown>),
      board_width_mm: made.board_width_mm - 10,
    };
    const off = await run(params.nets, claim);
    expect(off.passed).toBe(false);
    expect(off.note).toContain(
      `the engine said ${made.board_width_mm - 10} x ${made.board_height_mm} mm, the board is ${made.board_width_mm}`,
    );
    // And as it is, it passes.
    expect((await run(params.nets, last.sim.summary)).passed).toBe(true);
  }, 900_000);

  it('builds a drone power board the way it is sold: 36 x 36 mm with M3 holes, nothing for KiCad to find', async () => {
    const params = JSON.parse(
      await readFile(new URL('./fixtures/pdb-showcase.json', import.meta.url), 'utf8'),
    ) as Record<string, unknown>;
    const { sim, checks } = await design(params);
    expect(sim?.status, sim?.detail).toBe('done');
    const s = sim?.summary as Record<string, unknown>;
    expect([s.board_width_mm, s.board_height_mm]).toEqual([36, 36]);
    expect(s.nets_routed).toBe(s.nets);
    expect(s.drc_violations).toBe(0);
    expect(s.drc_warnings).toBe(0);
    expect((s.electrical as { passed: boolean }).passed).toBe(true);
    expect(s.footprints).toEqual(
      expect.arrayContaining([
        'Connector_AMASS:AMASS_XT60-M_1x02_P7.20mm_Vertical',
        'MountingHole:MountingHole_3.2mm_M3',
        'Capacitor_SMD:CP_Elec_10x10',
      ]),
    );
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
  }, 900_000);

  it('judges a renamed chip by its part number and stops a board wired by another package, before routing', async () => {
    // An ATmega1284 on its TQFP-44 footprint, named so no rule would know it, wired by DIP-40 numbers.
    const { sim } = await design({
      board: { width_mm: 30, height_mm: 30 },
      parts: [
        { ref: 'U1', footprint: 'Package_QFP:TQFP-44_10x10mm_P0.8mm', value: 'MCU1284P' },
        { ref: 'C1', footprint: 'C0603', value: '100nF' },
      ],
      nets: [
        { name: 'VCC', pins: ['U1.10', 'C1.1'] },
        { name: 'GND', pins: ['U1.11', 'C1.2'] },
      ],
      rails: { VCC: 5 },
    });
    expect(sim?.status).toBe('failed');
    expect(sim?.detail).toMatch(
      /Not routed: a chip has its supply or ground pins on the wrong nets/,
    );
    expect(sim?.detail).toMatch(/judged as ATMEGA1284 by its part number in MCU1284P/);
    expect(sim?.detail).toMatch(/pin 1 is PB5\/MOSI and PB0 is pin 40/);
  }, 300_000);

  it('stops a part pinned past the board edge before routing, and says where it reaches', async () => {
    // A DIP-40 pinned by its origin, which is pin 1: the body runs 48 mm on, past a 50 mm board.
    const { sim } = await design({
      board: { width_mm: 70, height_mm: 50 },
      parts: [
        { ref: 'U1', footprint: 'Package_DIP:DIP-40_W15.24mm', value: 'ATMEGA1284P', at: [30, 25] },
        { ref: 'C1', footprint: 'C0603', value: '100nF' },
      ],
      nets: [
        { name: 'VCC', pins: ['U1.10', 'C1.1'] },
        { name: 'GND', pins: ['U1.11', 'C1.2'] },
      ],
    });
    expect(sim?.status).toBe('failed');
    expect(sim?.detail).toMatch(/Part U1 is placed at \(30, 25\) and reaches past the board edge/);
    expect(sim?.detail).toMatch(/on DIP footprints it is pin 1/);
  }, 300_000);

  it('builds a 4S battery monitor on the BQ76920 and judges it by TI’s datasheet', async () => {
    const params = JSON.parse(
      await readFile(new URL('./fixtures/bms-bq76920.json', import.meta.url), 'utf8'),
    ) as Record<string, unknown>;
    const { sim, checks } = await design(params);
    expect(sim?.status, sim?.detail).toBe('done');
    const s = sim?.summary as Record<string, unknown>;
    expect(s.unconnected_items).toBe(0);
    expect(s.drc_violations).toBe(0);
    const electrical = s.electrical as { passed: boolean; notes: string[]; not_covered: string[] };
    expect(electrical.passed).toBe(true);
    expect(electrical.not_covered).toEqual([]);
    // Four cells: VC4 shorted to VC3, as TI's table 9-2 says.
    expect(electrical.notes).toContain('U1 monitors 4 cells in series');
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
  }, 900_000);

  it('builds a USB-C LiPo charger from library parts and judges the MCP73831 by its datasheet', async () => {
    const params = JSON.parse(
      await readFile(new URL('./fixtures/charger-usbc.json', import.meta.url), 'utf8'),
    ) as Record<string, unknown>;
    const { sim, checks } = await design(params);
    expect(sim?.status, sim?.detail).toBe('done');
    const s = sim?.summary as Record<string, unknown>;
    expect(s.nets_routed).toBe(s.nets);
    expect(s.drc_violations).toBe(0);
    const electrical = s.electrical as { passed: boolean; notes: string[]; not_covered: string[] };
    expect(electrical.passed).toBe(true);
    expect(electrical.not_covered).toEqual([]);
    expect(electrical.notes).toContain('U1 charges at 500 mA');
    expect(s.footprints).toEqual(
      expect.arrayContaining([
        'Connector_USB:USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal',
        'Connector_JST:JST_PH_B2B-PH-K_1x02_P2.00mm_Vertical',
      ]),
    );
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
  }, 900_000);
});
