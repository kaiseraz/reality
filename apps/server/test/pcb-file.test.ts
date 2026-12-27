import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { getLabEngine } from '../src/lab/engines.ts';
import { BOARD_FILE_IMAGE } from '../src/lab/pcb-file.ts';
import { LabPresets } from '../src/lab/plan.ts';
import type { CheckResult, StepResult } from '../src/orchestrator/graph.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

/** An LED board laid out by a plain script, its ground only joined through a poured zone. */
const BOARD = readFileSync(new URL('./fixtures/led-board.kicad_pcb', import.meta.url), 'utf8');
const NETS = [
  { name: 'VIN', pins: ['J1.1', 'R1.1'] },
  { name: 'LED', pins: ['R1.2', 'D1.2'] },
  { name: 'GND', pins: ['J1.2', 'D1.1'] },
];
const hasImage = (() => {
  try {
    execFileSync('docker', ['image', 'inspect', BOARD_FILE_IMAGE], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('a board file from any program (spec)', () => {
  const parse = (extra: object) =>
    getLabEngine('board_file')!.params.safeParse({ board_kicad: BOARD, nets: NETS, ...extra });
  it('wants the circuit, and no rules looser than a board house can make', () => {
    expect(parse({}).success).toBe(true);
    expect(parse({ nets: [] }).success).toBe(false);
    expect(parse({ rules: { clearance_mm: 0.01 } }).success).toBe(false);
    expect(parse({ nets: [...NETS, { name: 'X', pins: ['R1.1', 'D1.1'] }] }).success).toBe(false);
  });
});

describe.skipIf(!hasImage)('a board file from any program (database, KiCad)', () => {
  let runtime: Runtime;
  let presets: LabPresets;
  let pool: pg.Pool;
  let dir: string;
  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-board-file-'));
    runtime = await createRuntime(
      loadConfig({ AUTH: 'off', DATABASE_URL: TEST_DATABASE_URL, ARTIFACT_DIR: dir }),
      { planner: new RuleBasedPlanner(), analyst: null, chatModel: null, log: { error: () => {} } },
    );
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    presets = new LabPresets(pool);
  }, 60_000);
  afterAll(async () => {
    await runtime.close();
    await pool.end();
    await rm(dir, { recursive: true, force: true });
  });

  const judge = async (board: string, nets = NETS, extra: object = {}) => {
    const task = await runtime.tasks.create('Check the board', { start: false });
    await presets.set(task.id, 'board_file', { board_kicad: board, nets, ...extra });
    await runtime.tasks.start(task.id);
    await runtime.tasks.settled(task.id);
    await runtime.tasks.decide(task.id, { approved: true, by: 'user' }).catch(() => undefined);
    await runtime.tasks.settled(task.id);
    const state = (await runtime.tasks.get(task.id))!.state;
    const sim = ((state?.stepResults ?? []) as StepResult[]).find((r) => r.stepId === 'simulate');
    return {
      files: (await runtime.files.forTask(task.id)).map((f) => f.name),
      sim,
      summary: (sim?.summary ?? {}) as Record<string, unknown>,
      check: ((state?.verification ?? []) as CheckResult[])[0],
    };
  };

  it('passes a sound board, its ground joined through a zone', async () => {
    const { sim, summary, check, files } = await judge(BOARD);
    // And what the board house is sent.
    expect(files).toContain('board-fabrication.zip');
    expect(sim?.status, sim?.detail).toBe('done');
    expect(summary, JSON.stringify(summary)).toMatchObject({
      design_ok: true,
      drc_violations: 0,
      unconnected_items: 0,
      pins_compared: 6,
      board_width_mm: 25,
      board_height_mm: 13,
      // What goes into a housing comes with it.
      step_model: true,
    });
    expect(check?.status, check?.detail).toBe('passed');
  }, 300_000);

  it('fails one with an open net, and one that is not the circuit', async () => {
    const open = await judge(BOARD.replace(/\t\(zone\n[\s\S]*?\n\t\)\n/, ''));
    expect(open.summary).toMatchObject({ design_ok: false, unrouted: ['GND'] });
    expect(open.check?.status).toBe('failed');
    expect(open.files).not.toContain('board-fabrication.zip');
    // The LED the wrong way round: every rule holds, the circuit does not.
    const turned = await judge(BOARD, [
      NETS[0]!,
      { name: 'LED', pins: ['R1.2', 'D1.1'] },
      { name: 'GND', pins: ['J1.2', 'D1.2'] },
    ]);
    expect(turned.summary).toMatchObject({ design_ok: false, drc_violations: 0 });
    expect(turned.summary.circuit_mismatches).toHaveLength(2);
    expect(turned.check?.status).toBe('failed');
  }, 300_000);

  it('holds the parts to their datasheets, whatever program laid the board out', async () => {
    const board = readFileSync(
      new URL('./fixtures/charger-usbc.kicad_pcb', import.meta.url),
      'utf8',
    );
    const spec = JSON.parse(
      readFileSync(new URL('./fixtures/charger-usbc.json', import.meta.url), 'utf8'),
    ) as { nets: typeof NETS; rails: Record<string, number> };
    const nets = spec.nets.map(({ name, pins }) => ({ name, pins }));
    const [good, noVolts] = [
      await judge(board, nets, { rails: spec.rails }),
      await judge(board, nets, { rails: { VBUS: 12 } }),
    ];
    const rules = (r: typeof good) =>
      r.summary.electrical as {
        passed: boolean;
        rules_passed: number;
        failed: { detail: string }[];
        not_covered: string[];
        notes: string[];
      };
    expect(rules(good)).toMatchObject({ passed: true, failed: [], not_covered: [] });
    expect(rules(good).notes).toContain('U1 charges at 500 mA');
    // 12 V on a charger that takes 6: broken by its datasheet, and the check says so by itself.
    expect(rules(noVolts).passed).toBe(false);
    expect(noVolts.check?.status).toBe('failed');
    expect(noVolts.check?.detail).toMatch(/electrical: .*12 V/);
  }, 300_000);
});
