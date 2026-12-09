import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { getLabEngine } from '../src/lab/engines.ts';
import { FEM_IMAGE } from '../src/lab/fem.ts';
import { LabPresets } from '../src/lab/plan.ts';
import type { CheckResult, StepResult } from '../src/orchestrator/graph.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

const hasImage = (() => {
  try {
    execFileSync('docker', ['image', 'inspect', FEM_IMAGE], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const engine = () => {
  const e = getLabEngine('structural_fem');
  if (!e) throw new Error('no engine');
  return e;
};

describe('structural FEM (spec)', () => {
  it('runs in the FreeCAD image and takes the three shapes with their defaults', () => {
    expect(engine().image).toBe(FEM_IMAGE);
    for (const shape of ['beam', 'plate_hole', 'tube']) {
      const r = engine().params.safeParse({ shape });
      expect(r.success, r.success ? '' : r.error.message).toBe(true);
    }
    expect(
      engine().params.safeParse({
        shape: 'beam',
        material: { E_MPa: 70000, nu: 0.3, density_kg_m3: 2700, yield_MPa: 250 },
      }).success,
    ).toBe(true);
  });

  it('refuses a part its textbook answer does not hold for', () => {
    const bad = [
      { shape: 'plate_hole', width_mm: 60, hole_diameter_mm: 55 },
      { shape: 'plate_hole', length_mm: 100, width_mm: 60 },
      { shape: 'tube', inner_radius_mm: 50, outer_radius_mm: 50 },
      { shape: 'bracket' },
      { shape: 'beam', material: 'unobtainium' },
    ];
    for (const p of bad)
      expect(engine().params.safeParse(p).success, JSON.stringify(p)).toBe(false);
  });
});

describe.skipIf(!hasImage)('structural FEM (database, FreeCAD image)', () => {
  let runtime: Runtime;
  let presets: LabPresets;
  let pool: pg.Pool;
  let dir: string;
  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-fem-'));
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

  const solve = async (params: Record<string, unknown>) => {
    const task = await runtime.tasks.create('Check a part', { start: false });
    await presets.set(task.id, 'structural_fem', params);
    await runtime.tasks.start(task.id);
    await runtime.tasks.settled(task.id);
    await runtime.tasks.decide(task.id, { approved: true, by: 'user' });
    await runtime.tasks.settled(task.id);
    const detail = (await runtime.tasks.get(task.id))!;
    const sim = ((detail.state?.stepResults ?? []) as StepResult[]).find(
      (r) => r.stepId === 'simulate',
    );
    return {
      s: (sim?.summary ?? {}) as Record<string, number | boolean | string>,
      sim,
      checks: (detail.state?.verification ?? []) as CheckResult[],
    };
  };

  it('computes a steel cantilever as Timoshenko does, and the check balances the reactions', async () => {
    const { s, sim, checks } = await solve({ shape: 'beam' });
    expect(sim?.status, sim?.detail).toBe('done');
    expect(Math.abs(Number(s.displacement_deviation_pct))).toBeLessThan(2);
    expect(Math.abs(Number(s.stress_deviation_pct))).toBeLessThan(3);
    expect(Number(s.reaction_N)).toBeCloseTo(1000, 0);
    expect(s.design_ok).toBe(true);
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
    expect(checks[0]?.detail).toMatch(/reactions 1000\.0 N balance the load/);
  }, 600_000);

  it('finds a thin aluminium tube too weak for its pressure, and says so as a checked result', async () => {
    const { s, sim, checks } = await solve({
      shape: 'tube',
      material: 'aluminium_6061_t6',
      inner_radius_mm: 45,
      outer_radius_mm: 47,
      pressure_MPa: 12,
    });
    expect(sim?.status, sim?.detail).toBe('done');
    expect(Number(s.safety_factor)).toBeLessThan(1.5);
    expect(s.design_ok).toBe(false);
    expect(Math.abs(Number(s.stress_deviation_pct))).toBeLessThan(5);
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
  }, 600_000);
});
