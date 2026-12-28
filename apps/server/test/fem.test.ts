import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partGeometry, type ToolDeps } from '../src/chat/tools.ts';
import { loadConfig } from '../src/config.ts';
import { getLabEngine } from '../src/lab/engines.ts';
import { FEM_IMAGE } from '../src/lab/fem.ts';
import { LabPresets } from '../src/lab/plan.ts';
import type { CheckResult, StepResult } from '../src/orchestrator/graph.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { runFacts, shapeKey } from '../src/team/run-shapes.ts';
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

describe('a part for FEM, fetched by Reality', () => {
  const STEP = 'ISO-10303-21;' + ' '.repeat(80);
  const deps = async (files: Record<string, string>) => {
    const dir = await mkdtemp(join(tmpdir(), 'reality-part-'));
    for (const [n, t] of Object.entries(files)) await writeFile(join(dir, n), t);
    return {
      files: {
        forStep: async () => Object.keys(files).map((name) => ({ name })),
        filePath: (f: { name: string }) => join(dir, f.name),
      },
      computers: {
        readFile: async (_: string, path: string) => (path.endsWith('bracket.step') ? STEP : ''),
      },
    } as unknown as ToolDeps;
  };
  const ask = { shape: 'part', fixed: [{ axis: 'x', at: 'min' }], loads: [] };

  it('takes a named part from a CAD task, by its name in that task', async () => {
    const d = await deps({
      'parts.brep': 'DBRep_DrawableShape' + ' '.repeat(60),
      'build.json': JSON.stringify({ parts: [{ name: 'Base' }, { name: 'Bracket' }] }),
      'assembly.step': STEP,
    });
    const p = (await partGeometry(
      d,
      { id: 'b' },
      { ...ask, from_task: 'abcdef12-0000', part: 'bracket' },
    )) as Record<string, unknown>;
    expect(p.part_index).toBe(1);
    expect(p.geometry).toMatchObject({ format: 'brep', source: 'Bracket from lab task abcdef12' });
    expect(await partGeometry(d, { id: 'b' }, { ...ask, from_task: 'abcdef12-0000' })).toMatch(
      /its parts: Base, Bracket/,
    );
  });

  it('takes a STEP from a single-part task or the bot computer, and says what is missing', async () => {
    const one = await deps({ 'assembly.step': STEP });
    expect(await partGeometry(one, { id: 'b' }, { ...ask, from_task: 't1' })).toMatchObject({
      geometry: { format: 'step' },
    });
    const pc = await deps({});
    expect(
      await partGeometry(pc, { id: 'b' }, { ...ask, path: '~/workspace/bracket.step' }),
    ).toMatchObject({
      geometry: { format: 'step', source: 'bracket.step' },
    });
    expect(await partGeometry(pc, { id: 'b' }, { ...ask, path: 'part.stl' })).toMatch(/\.step/);
    expect(await partGeometry(pc, { id: 'b' }, { ...ask, from_task: 't2' })).toMatch(
      /no lab files/,
    );
    expect(await partGeometry(pc, { id: 'b' }, ask)).toMatch(/from_task/);
    expect(await partGeometry(pc, { id: 'b' }, { shape: 'beam' })).toEqual({ shape: 'beam' });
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
      taskId: task.id,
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
    // The beam is judged by its peak, which sits at the clamp and grows with the mesh (Gmsh does
    // not mesh the same twice): the verdict must follow the safety factor, whichever way it goes.
    expect(s.design_ok).toBe(Number(s.safety_factor) >= Number(s.required_safety_factor));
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

  it('computes a bracket from a STEP file: held at its bolt holes, pushed at its top', async () => {
    const make = [
      'import sys',
      'sys.path[:0] = ["/usr/lib/freecad-python3/lib"]',
      'import FreeCAD, Part',
      'b = Part.makeBox(80, 40, 6).fuse(Part.makeBox(6, 40, 60)).removeSplitter()',
      'for y in (12, 28): b = b.cut(Part.makeCylinder(3.3, 20, FreeCAD.Vector(55, y, -5)))',
      'b.exportStep("/tmp/b.step")',
      'sys.stdout.write(open("/tmp/b.step").read())',
    ].join('\n');
    const text = execFileSync('docker', ['run', '--rm', '-i', FEM_IMAGE, 'python3', '-'], {
      input: make,
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
    });
    const { taskId, s, sim, checks } = await solve({
      shape: 'part',
      geometry: {
        format: 'step',
        text: text.slice(text.indexOf('ISO-10303-21')),
        source: 'bracket.step',
      },
      material: 'aluminium_6061_t6',
      fixed: [{ hole_radius_mm: 3.3 }],
      loads: [{ on: { axis: 'z', at: 'max' }, force_N: 500, direction: [1, 0, 0] }],
    });
    expect(sim?.status, sim?.detail).toBe('done');
    expect(s.faces_found).toEqual({ 'fixed[0]': 2, 'loads[0]': 1 });
    expect(Number(s.convergence_pct)).toBeLessThan(5);
    expect(Number(s.reaction_N)).toBeCloseTo(500, 0);
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
    expect(checks[0]?.detail).toMatch(/balance the forces 500\.0 N/);
    const step = text.slice(text.indexOf('ISO-10303-21'));
    const facts = await runFacts({ presets, files: runtime.files }, taskId, [s]);
    expect(facts.shapes).toEqual([shapeKey(step)]);
  }, 600_000);

  it('computes a plate with eight screw holes, whose round edges took the mesh past its memory', async () => {
    const make = [
      'import sys, math',
      'sys.path[:0] = ["/usr/lib/freecad-python3/lib"]',
      'import FreeCAD, Part',
      'b = Part.makeCylinder(46, 4)',
      'for k in range(8):',
      '    a, r = math.radians(45 + 90 * (k // 2)), 30 + 10 * (k % 2)',
      '    b = b.cut(Part.makeCylinder(1.6, 10, FreeCAD.Vector(r * math.cos(a), r * math.sin(a), -3)))',
      'b.exportStep("/tmp/b.step")',
      'sys.stdout.write(open("/tmp/b.step").read())',
    ].join('\n');
    const text = execFileSync('docker', ['run', '--rm', '-i', FEM_IMAGE, 'python3', '-'], {
      input: make,
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
    });
    const { s, sim, checks } = await solve({
      shape: 'part',
      geometry: { format: 'step', text: text.slice(text.indexOf('ISO-10303-21')), source: 'plate' },
      material: { E_MPa: 3500, nu: 0.36, density_kg_m3: 1240, yield_MPa: 50 },
      fixed: [{ hole_radius_mm: 1.6 }],
      loads: [{ on: { axis: 'z', at: 'max' }, force_N: 60, direction: [0, 0, -1] }],
    });
    expect(sim?.status, sim?.detail).toBe('done');
    expect(Number(s.nodes)).toBeLessThan(75_000);
    expect(Number(s.max_displacement_mm)).toBeCloseTo(0.0181, 3);
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
    // The other mesh really is another one.
    expect(Number(s.convergence_pct)).toBeGreaterThan(0.01);
  }, 600_000);

  it('settles on a thin pin on a wide foot, refining by itself where it must', async () => {
    const make = [
      'import sys',
      'sys.path[:0] = ["/usr/lib/freecad-python3/lib"]',
      'import FreeCAD, Part',
      'b = Part.makeCylinder(60, 8).fuse(Part.makeCylinder(1.95, 48, FreeCAD.Vector(0, 0, 8)))',
      'b.exportStep("/tmp/b.step")',
      'sys.stdout.write(open("/tmp/b.step").read())',
    ].join('\n');
    const text = execFileSync('docker', ['run', '--rm', '-i', FEM_IMAGE, 'python3', '-'], {
      input: make,
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
    });
    const { s, sim, checks } = await solve({
      shape: 'part',
      geometry: { format: 'step', text: text.slice(text.indexOf('ISO-10303-21')), source: 'foot' },
      material: { E_MPa: 3500, nu: 0.36, density_kg_m3: 1240, yield_MPa: 50 },
      fixed: [{ axis: 'z', at: 'min' }],
      loads: [{ on: { axis: 'z', at: 'max' }, force_N: 15, direction: [0, 0, -1] }],
    });
    expect(sim?.status, sim?.detail).toBe('done');
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
    // The pin pressed together: F L / (E A), and a little for the foot under it.
    const pin = (15 * 48) / (3500 * Math.PI * 1.95 ** 2);
    expect(Number(s.max_displacement_mm) / pin).toBeGreaterThan(0.97);
    expect(Number(s.max_displacement_mm) / pin).toBeLessThan(1.12);
  }, 600_000);

  it('puts all of a force on a small round face, which the mesh sees as a polygon', async () => {
    const make = [
      'import sys',
      'sys.path[:0] = ["/usr/lib/freecad-python3/lib"]',
      'import FreeCAD, Part',
      'b = Part.makeCylinder(20, 6).fuse(Part.makeCylinder(2, 20, FreeCAD.Vector(0, 0, 6)))',
      'b.exportStep("/tmp/b.step")',
      'sys.stdout.write(open("/tmp/b.step").read())',
    ].join('\n');
    const text = execFileSync('docker', ['run', '--rm', '-i', FEM_IMAGE, 'python3', '-'], {
      input: make,
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
    });
    const { s, sim, checks } = await solve({
      shape: 'part',
      geometry: { format: 'step', text: text.slice(text.indexOf('ISO-10303-21')), source: 'pin' },
      material: 'aluminium_6061_t6',
      fixed: [{ axis: 'z', at: 'min' }],
      loads: [{ on: { axis: 'z', at: 'max' }, force_N: 15, direction: [0, 0, -1] }],
    });
    expect(sim?.status, sim?.detail).toBe('done');
    expect(Number(s.reaction_N)).toBeCloseTo(15, 2);
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
  }, 600_000);

  it('computes a thin turned strut with a closed hollow, whose bent elements turned inside out', async () => {
    const make = [
      'import sys',
      'sys.path[:0] = ["/usr/lib/freecad-python3/lib"]',
      'import FreeCAD, Part',
      'c = lambda r, h, z: Part.makeCylinder(r, h, FreeCAD.Vector(0, 0, z))',
      'b = c(6, 98, 0).cut(c(2.5, 16, -1)).cut(c(2.5, 16, 83)).cut(c(3, 54, 22))',
      'b.exportStep("/tmp/b.step")',
      'sys.stdout.write(open("/tmp/b.step").read())',
    ].join('\n');
    const text = execFileSync('docker', ['run', '--rm', '-i', FEM_IMAGE, 'python3', '-'], {
      input: make,
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
    });
    const { s, sim, checks } = await solve({
      shape: 'part',
      geometry: { format: 'step', text: text.slice(text.indexOf('ISO-10303-21')), source: 'strut' },
      material: 'aluminium_6061_t6',
      fixed: [{ axis: 'z', at: 'min' }],
      loads: [{ on: { axis: 'z', at: 'max' }, force_N: 200, direction: [0, 0, -1] }],
    });
    expect(sim?.status, sim?.detail).toBe('done');
    // Its ends and its middle, one behind the other: N L / (E A) of each length.
    const area = (r: number) => Math.PI * (36 - r * r);
    const mm = (200 / 68_900) * (30 / area(2.5) + 14 / area(0) + 54 / area(3));
    expect(Math.abs(Number(s.max_displacement_mm) / mm - 1)).toBeLessThan(0.1);
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
    // Its round walls are measured with their curve, not as a polygon that lies at the 2% limit.
    const [, vol, whole] =
      /mesh volume ([\d.]+) mm3 \(part ([\d.]+)\)/.exec(checks[0]?.detail ?? '') ?? [];
    expect(Math.abs(Number(vol) / Number(whole) - 1), checks[0]?.detail).toBeLessThan(0.012);
  }, 600_000);
});
