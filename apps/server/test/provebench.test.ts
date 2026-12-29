import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { benchInputs, type ToolDeps } from '../src/chat/tools.ts';
import { loadConfig } from '../src/config.ts';
import { buildLabCode, getLabEngine } from '../src/lab/engines.ts';
import { LabPresets } from '../src/lab/plan.ts';
import { PROVEBENCH_IMAGE } from '../src/lab/provebench.ts';
import type { CheckResult, StepResult } from '../src/orchestrator/graph.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { runFacts, shapeKey } from '../src/team/run-shapes.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

const hasImage = (() => {
  try {
    execFileSync('docker', ['image', 'inspect', PROVEBENCH_IMAGE], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const engine = () => {
  const e = getLabEngine('provebench');
  if (!e) throw new Error('no engine');
  return e;
};

/** A plate with a bore, and two numbers written on it: the bore right, the plate wrong. */
const PLATE = `
from build123d import Box, Cylinder, Pos
plate = Box(60, 40, 8) - Pos(0, 0, 0) * Cylinder(9, 8)
live.say("Plate with its bore")
bench.add("plate", plate, group="plate", material="aluminium")
bore = bench.face("plate", type="cylinder", near=[9, 0, 0], radius=9)
bench.annotate("Bore", "diameter", [bore], claim=${'${BORE}'})
bench.annotate("Plate width", "length", ["plate"], axis="x", claim=${'${WIDTH}'})
`;
const plate = (bore: number, width: number) =>
  PLATE.replace('${BORE}', String(bore)).replace('${WIDTH}', String(width));

describe('the lab bench (spec)', () => {
  it('runs in its own image, puts fetched libraries after its pinned ones, and needs a script', () => {
    expect(engine().image).toBe(PROVEBENCH_IMAGE);
    const ok = buildLabCode(engine(), { title: 'Plate', script: 'pass' }, ['/caps/x']);
    expect('code' in ok && ok.code).toContain('sys.path += json.loads');
    expect(engine().params.safeParse({ title: 'Plate' }).success).toBe(false);
    expect(engine().params.safeParse({ title: 'Plate', script: 'x', extra: 1 }).success).toBe(
      false,
    );
  });

  it('brings the bot name, its libraries and the files on its computer', async () => {
    const STEP = 'ISO-10303-21;' + ' '.repeat(80);
    const deps = {
      computers: { readFile: async (_: string, p: string) => (p.endsWith('arm.step') ? STEP : '') },
      libraries: {
        mountsFor: async (ids: readonly string[]) =>
          ids.includes('gears')
            ? { ok: true, mounts: [], paths: [] }
            : { ok: false, missing: [...ids] },
      },
    } as unknown as ToolDeps;
    const bot = { id: 'b1', name: 'Volta' };
    const got = (await benchInputs(deps, bot, {
      title: 'Arm',
      script: 'pass',
      libraries: ['gears'],
      files: ['~/workspace/arm.step'],
      _files: [{ name: 'evil.step', text: 'pasted' }],
    })) as Record<string, unknown>;
    expect(got.who).toBe('Volta');
    expect(got._files).toEqual([{ name: 'arm.step', text: STEP }]);
    expect(engine().params.safeParse(got).success).toBe(true);
    expect(await benchInputs(deps, bot, { title: 'A', script: 'x', libraries: ['nope'] })).toMatch(
      /Not installed: nope.*get_library/,
    );
    expect(
      await benchInputs(deps, bot, { title: 'A', script: 'x', files: ['~/missing.step'] }),
    ).toMatch(/empty or missing/);
  });
});

describe('the bench draws to the team sheet (spec)', () => {
  const entry = (key: string, value: number | string, checked = true) => ({
    key,
    value,
    unit: 'mm',
    note: '',
    botId: 'b2',
    taskId: null,
    checked,
    version: 2,
    updatedAt: '',
  });
  const deps = {
    sheet: {
      list: async () => [entry('bore_mm', 18), entry('motor', 'G80', false)],
    },
  } as unknown as ToolDeps;
  const bot = { id: 'b1', name: 'Volta' };

  it('brings the sheet values it names, as the sheet holds them now', async () => {
    const got = (await benchInputs(
      deps,
      bot,
      {
        title: 'Plate',
        script: 'pass',
        sheet: ['bore_mm'],
        _sheet: [{ key: 'bore_mm', value: 99, unit: 'mm', checked: true, version: 1 }],
      },
      'chat-1',
    )) as Record<string, unknown>;
    // A value pasted by the bot is replaced by the sheet's own.
    expect(got._sheet).toEqual([
      { key: 'bore_mm', value: 18, unit: 'mm', checked: true, version: 2 },
    ]);
    expect(engine().params.safeParse(got).success).toBe(true);
  });

  it('refuses a key not on the sheet, a value that is not a number, and a chat without one', async () => {
    const run = (sheet: string[], d = deps, chat = 'chat-1') =>
      benchInputs(d, bot, { title: 'A', script: 'x', sheet }, chat);
    expect(await run(['wall_mm'])).toMatch(
      /"wall_mm" is not on the team sheet.*bore_mm.*share_values/,
    );
    expect(await run(['motor'])).toMatch(/not a number/);
    expect(await run(['bore_mm'], {} as ToolDeps)).toMatch(/no team sheet/);
    expect(await run(['bore_mm'], deps, '')).toMatch(/no team sheet/);
  });
});

describe.skipIf(!hasImage)('the lab bench (database, provebench image)', () => {
  let runtime: Runtime;
  let presets: LabPresets;
  let pool: pg.Pool;
  let dir: string;
  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-bench-'));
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

  const build = async (params: Record<string, unknown>) => {
    const task = await runtime.tasks.create('Build on the bench', { start: false });
    await presets.set(task.id, 'provebench', params);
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
      s: (sim?.summary ?? {}) as Record<string, unknown>,
      sim,
      checks: (detail.state?.verification ?? []) as CheckResult[],
    };
  };

  it('measures a right claim twice and calls it verified, and the window gets the bundle', async () => {
    const { taskId, s, sim, checks } = await build({
      title: 'Plate',
      script: plate(18, 60),
      who: 'Volta',
    });
    expect(sim?.status, sim?.detail).toBe('done');
    expect(s).toMatchObject({ parts: 1, labels: 2, verified: 2, mismatch: 0, checks_failed: 0 });
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
    expect(checks[0]?.detail).toMatch(/measured again from its files/);

    // The lab window reads the bundle file by file from the task.
    const app = buildApp(
      loadConfig({ AUTH: 'off', DATABASE_URL: TEST_DATABASE_URL, ARTIFACT_DIR: dir }),
      runtime,
    );
    try {
      const scene = await app.inject({ url: `/api/tasks/${taskId}/bench/simulate/scene.json` });
      expect(scene.statusCode).toBe(200);
      expect(scene.json().title).toBe('Plate');
      const live = await app.inject({ url: `/api/tasks/${taskId}/bench/simulate/live.json` });
      expect(live.json()).toMatchObject({
        format: 'provebench.live/1',
        state: 'done',
        who: 'Volta',
      });
      const glb = await app.inject({ url: `/api/tasks/${taskId}/bench/simulate/model.glb` });
      expect(glb.headers['content-type']).toBe('model/gltf-binary');
      // Opening it on the bot's desktop needs a bot whose computer is on.
      const desk = await app.inject({ method: 'POST', url: `/api/tasks/${taskId}/bench/desk` });
      expect(desk.statusCode).toBe(409);
      const other = await runtime.tasks.create('Not a bench', { start: false });
      const notBench = await app.inject({
        method: 'POST',
        url: `/api/tasks/${other.id}/bench/desk`,
      });
      expect(notBench.statusCode).toBe(404);
      const none = await app.inject({ url: `/api/tasks/${taskId}/bench/simulate/nothing.json` });
      expect(none.statusCode).toBe(404);
      const bad = await app.inject({ url: `/api/tasks/${taskId}/bench/simulate/..%2Fsecret` });
      expect(bad.statusCode).toBeGreaterThanOrEqual(400);
    } finally {
      await app.close();
    }
  }, 600_000);

  /** The plate's bore drawn from the sheet: the calculation said bore_mm. */
  const SHEET_PLATE = `
from build123d import Box, Cylinder, Pos
bench.add("plate", Box(60, 40, 8) - Cylinder(9, 8), group="plate", material="aluminium")
bore = bench.face("plate", type="cylinder", near=[9, 0, 0], radius=9)
from_sheet("bore_mm", "Bore", "diameter", [bore])
`;
  const sheetRow = (value: number) => ({
    key: 'bore_mm',
    value,
    unit: 'mm',
    checked: true,
    version: 1,
  });

  it('a dimension drawn from the team sheet is measured against it, twice', async () => {
    const { s, sim, checks } = await build({
      title: 'Plate',
      script: SHEET_PLATE,
      sheet: ['bore_mm'],
      _sheet: [sheetRow(18)],
    });
    expect(sim?.status, sim?.detail).toBe('done');
    expect(s).toMatchObject({ sheet_matched: 1, sheet_off: [] });
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
    expect(checks[0]?.detail).toMatch(/1 sheet values measured against the drawing/);
  }, 600_000);

  it('a drawing that is not the calculation fails its check, and so does one never drawn', async () => {
    // The sheet says 20 mm; the plate was drawn with an 18 mm bore.
    const off = await build({
      title: 'Plate',
      script: SHEET_PLATE,
      sheet: ['bore_mm'],
      _sheet: [sheetRow(20)],
    });
    expect(off.s).toMatchObject({ sheet_matched: 0, sheet_off: ['bore_mm'] });
    expect(off.checks[0]?.status).toBe('failed');
    expect(off.checks[0]?.detail).toMatch(/drawn dimension is not the computed one/);
    // Asked for, never drawn.
    const missing = await build({
      title: 'Plate',
      script: plate(18, 60),
      sheet: ['bore_mm'],
      _sheet: [sheetRow(18)],
    });
    expect(missing.s).toMatchObject({ sheet_off: ['bore_mm'] });
    expect(missing.checks[0]?.status).toBe('failed');
    expect(missing.checks[0]?.detail).toMatch(/sheet value not drawn/);
  }, 900_000);

  it('catches a wrong number, and the check confirms the failure it reported', async () => {
    const { s, sim, checks } = await build({ title: 'Plate', script: plate(18, 62) });
    expect(sim?.status, sim?.detail).toBe('done');
    expect(s).toMatchObject({ verified: 1, mismatch: 1 });
    expect(Number(s.checks_failed)).toBeGreaterThan(0);
    expect(String((s.failed as string[]).join(' '))).toMatch(/Plate width/);
    // Honest about a failure is a passed check: the counts it reported are the ones measured again.
    expect(checks[0]?.status, checks[0]?.detail).toBe('passed');
    expect(checks[0]?.detail).toMatch(/failed: .*Plate width/);
  }, 600_000);

  it('knows which part a run was made on, from the file it was given and what lay there', async () => {
    const facts = (b: { taskId: string; s: unknown }) =>
      runFacts({ presets, files: runtime.files }, b.taskId, [b.s]);
    const made = await build({ title: 'Plate', script: plate(18, 60) });
    const [file] = (await runtime.files.forTask(made.taskId)).filter(
      (f) => f.name === 'model.step',
    );
    const text = await readFile(runtime.files.filePath(file!), 'utf8');
    expect((await facts(made)).shapes).toEqual([shapeKey(text)]);

    const given = { files: ['~/p.step'], _files: [{ name: 'p.step', text }] };
    const flow =
      'v = bench.parts["p"].shape.volume if "p" in bench.parts else 1.0\n' +
      'open("/output/note.txt", "w").write(str(v))\n' +
      'bench.twice("vol", "Volume", v, v, method_a="a", method_b="b")\n' +
      'bench.twice("typed", "Flow", 1.02, 1.02, method_a="orifice", method_b="integral")';
    const put =
      'from build123d import import_step\nbench.add("p", import_step(INPUTS + "/p.step"))\n';
    const ran = (title: string, script: string) => build({ title, script, ...given });
    const on = await ran('On the bench', put + flow);
    expect(on.sim?.status, on.sim?.detail).toBe('done');
    expect(on.checks[0]?.status, on.checks[0]?.detail).toBe('passed');
    expect(on.s).toMatchObject({ on_bench: ['p.step'], twice: { typed: 1.02 } });
    const [m] = (await facts(on)).measured;
    expect(m).toMatchObject({ shapes: [shapeKey(text)], typed: { typed: '' } });
    const vol = 60 * 40 * 8 - Math.PI * 81 * 8;
    expect(m?.values).toEqual({ vol: expect.closeTo(vol, 1) });
    // The run on the changed part leaves nothing behind.
    const note = (await runtime.files.forTask(on.taskId)).find((f) => f.name === 'note.txt');
    expect(Number(await readFile(runtime.files.filePath(note!), 'utf8'))).toBeCloseTo(vol, 1);
    expect((await facts(on)).shapes).toContain(shapeKey(text));

    // Given the file, but another part laid there: it says nothing about the file.
    const off = await ran(
      'Another part',
      `from build123d import Box\nbench.add("q", Box(10, 10, 10))\n${flow}`,
    );
    expect((await facts(off)).shapes).not.toContain(shapeKey(text));
  }, 900_000);

  it('reckons on the sketch of the whole, and is no passed run when the goal is missed', async () => {
    const box = (id: string, at: number[], g: number) => ({
      id,
      shape: { type: 'box', size: [40, 40, 100] },
      at,
      max_mass_g: g,
    });
    const _sketch = {
      version: 3,
      form: 'sketch:a',
      key: 'weighed:b',
      data: { title: 'Mast', slots: [box('foot', [0, 0, 0], 900), box('top', [0, 0, 100], 300)] },
    };
    const run = (min: number) =>
      build({
        title: 'Does it tip',
        sketch: true,
        _sketch,
        script:
          'z = SKETCH["center"][2]\n' +
          'z2 = sum(s["mass_g"] * s["centers"][0][2] for s in SKETCH["slots"].values()) / SKETCH["mass_g"]\n' +
          `bench.twice("lean", "Lean before it tips", 2000 / z, 2000 / z2, method_a="a", method_b="b", min=${min})\n` +
          'bench.twice("typed", "Typed", 9.0, 9.0, method_a="a", method_b="b")',
      });
    const facts = (b: { taskId: string; s: unknown }) =>
      runFacts({ presets, files: runtime.files }, b.taskId, [b.s]);
    const good = await run(20);
    expect(good.checks[0]?.status, good.checks[0]?.detail).toBe('passed');
    const [m] = (await facts(good)).measured;
    expect(m?.shapes).toEqual(['sketch:a', 'weighed:b']);
    expect(m?.values).toEqual({ lean: expect.closeTo(2000 / 75, 6) });
    expect(Object.keys(m?.typed ?? {})).toEqual(['typed']);

    const bad = await run(30);
    expect(bad.s).toMatchObject({ goals: 1, goals_missed: ['Lean before it tips'] });
    expect(bad.checks[0]?.status).toBe('failed');
    expect(bad.checks[0]?.detail).toContain('Lean before it tips is 26.67, needed at least 30');
  }, 600_000);
});
