import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LabCard } from '@reality/schemas';
import { loadConfig } from '../src/config.ts';
import { adoptedFiles, adoptResult, ADOPT_STEP } from '../src/lab/adopt.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import type { DockerRunner, RunRequest, RunResult } from '../src/sandbox/docker-runner.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

/** A runner that writes what the bench would write, and remembers what it was asked to read. */
function fakeRunner(
  write: (dir: string) => Promise<string[]>,
  fail?: { stderr: string },
): { runner: Pick<DockerRunner, 'run'>; calls: RunRequest[] } {
  const calls: RunRequest[] = [];
  const runner = {
    async run(req: RunRequest): Promise<RunResult> {
      calls.push(req);
      const dir = await mkdtemp(join(tmpdir(), 'fake-bench-'));
      const names = fail ? [] : await write(dir);
      return {
        runId: 'r1',
        image: req.image ?? 'none',
        exitCode: fail ? 4 : 0,
        status: fail ? 'failed' : 'succeeded',
        stdout: fail ? '' : JSON.stringify({ kind: 'pcb', parts: 3 }),
        stderr: fail?.stderr ?? '',
        durationMs: 1,
        outputs: names.map((name) => ({ name, path: join(dir, name), sizeBytes: 10 })),
        outputErrors: [],
        workDir: dir,
        cleanup: () => rm(dir, { recursive: true, force: true }),
      } as RunResult;
    },
  };
  return { runner, calls };
}

describe('reading a lab result onto the bench', () => {
  let runtime: Runtime;
  let pool: pg.Pool;
  let dir: string;
  let taskId: string;

  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-adopt-'));
    const config = loadConfig({ AUTH: 'off', DATABASE_URL: TEST_DATABASE_URL, ARTIFACT_DIR: dir });
    runtime = await createRuntime(config, {
      planner: new RuleBasedPlanner(),
      analyst: null,
      chatModel: null,
      log: { error: () => {} },
    });
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    const task = await runtime.tasks.create('A board', { start: false });
    taskId = task.id;
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await runtime?.close();
    await rm(dir, { recursive: true, force: true });
  });

  /** The files a result left behind, as the lab stores them. */
  const give = async (files: Record<string, string>): Promise<LabCard> => {
    const source = await mkdtemp(join(tmpdir(), 'result-'));
    const stored: LabCard['files'] = [];
    for (const [name, text] of Object.entries(files)) {
      const path = join(source, name);
      await writeFile(path, text, 'utf8');
      const file = await runtime.files.put(taskId, 'simulate', name, path);
      stored.push({ id: file.id, name: file.name, sizeBytes: file.sizeBytes });
    }
    await rm(source, { recursive: true, force: true });
    return {
      kind: 'lab',
      taskId,
      engine: 'pcb_design',
      domain: 'electronics',
      title: 'Printed circuit board',
      params: { board: { width_mm: 40 } },
      summary: { nets: 2 },
      artifacts: [],
      verified: true,
      files: stored,
    };
  };

  it('sends the bench only the files it can read, and keeps what it writes', async () => {
    const card = await give({
      'board.kicad_pcb': '(kicad_pcb)',
      'design.json': '{"nets":[]}',
      'render_top.png': 'not a picture, but it is called one',
      'gerbers.zip': 'zipped',
    });
    const { runner, calls } = fakeRunner(async (out) => {
      await writeFile(join(out, 'scene.json'), '{"format":"provebench.scene/1"}', 'utf8');
      await writeFile(join(out, 'model.glb'), 'glTF', 'utf8');
      return ['scene.json', 'model.glb'];
    });
    const deps = { files: runtime.files, runner };

    const read = await adoptResult(deps, taskId, card);
    expect(read.ready).toBe(true);
    expect(read.files).toEqual(['scene.json', 'model.glb']);
    expect(read.summary).toEqual({ kind: 'pcb', parts: 3 });

    // The picture and the archive stay behind; the card itself goes in as well.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.inputs?.map((i) => i.name).sort()).toEqual([
      'board.kicad_pcb',
      'card.json',
      'design.json',
    ]);
    expect(calls[0]?.limits?.timeoutMs).toBeGreaterThan(0);

    // Kept with the task, so the lab window can ask for it file by file.
    const kept = await runtime.files.forStep(taskId, ADOPT_STEP);
    expect(kept.map((f) => f.name).sort()).toEqual(['model.glb', 'scene.json']);
    expect(await adoptedFiles(deps, taskId)).toContain('scene.json');

    // Asked again, nothing is read again.
    const again = await adoptResult(deps, taskId, card);
    expect(again.ready).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('says why when the bench cannot read a result, and stores nothing', async () => {
    const other = await runtime.tasks.create('A mystery', { start: false });
    const source = await mkdtemp(join(tmpdir(), 'result-'));
    await writeFile(join(source, 'notes.txt'), 'nothing to build from', 'utf8');
    const file = await runtime.files.put(
      other.id,
      'simulate',
      'notes.txt',
      join(source, 'notes.txt'),
    );
    await rm(source, { recursive: true, force: true });
    const card: LabCard = {
      kind: 'lab',
      taskId: other.id,
      engine: 'pcb_design',
      domain: 'electronics',
      title: 'Printed circuit board',
      params: {},
      summary: {},
      artifacts: [],
      verified: null,
      files: [{ id: file.id, name: file.name, sizeBytes: file.sizeBytes }],
    };
    const { runner } = fakeRunner(async () => [], {
      stderr: `traceback\n${JSON.stringify({ error: 'Nothing here can be read onto the bench' })}`,
    });
    const read = await adoptResult({ files: runtime.files, runner }, other.id, card);
    expect(read.ready).toBe(false);
    expect(read.error).toBe('Nothing here can be read onto the bench');
    expect(await runtime.files.forStep(other.id, ADOPT_STEP)).toEqual([]);
  });

  it('builds a result that is only numbers from the numbers themselves', async () => {
    const empty = await runtime.tasks.create('Nothing at all', { start: false });
    const card: LabCard = {
      kind: 'lab',
      taskId: empty.id,
      engine: 'heat_fin',
      domain: 'thermal',
      title: 'Heat fin',
      params: {},
      summary: {},
      artifacts: [],
      verified: null,
      files: [],
    };
    const { runner, calls } = fakeRunner(async (out) => {
      await writeFile(join(out, 'scene.json'), '{"format":"provebench.scene/1"}', 'utf8');
      return ['scene.json'];
    });
    const read = await adoptResult({ files: runtime.files, runner }, empty.id, card);
    expect(read.ready).toBe(true);
    // Nothing of its own to read: the card alone goes to the bench, which builds it again.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.inputs?.map((i) => i.name)).toEqual(['card.json']);
  });
});
