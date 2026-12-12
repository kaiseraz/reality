import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DockerRunner } from '../src/sandbox/docker-runner.ts';

/**
 * A lab run outlives the server: a second runner (the server after a restart) finds the run
 * still going and waits for it, or finds its finished result, instead of starting it again.
 * Requires Docker and the sandbox image.
 */
const image = process.env.SANDBOX_IMAGE ?? 'reality-sandbox-python:dev';
let root: string;

beforeAll(async () => {
  await new DockerRunner(image).check();
  root = await mkdtemp(join(tmpdir(), 'reality-durable-'));
}, 60_000);
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const CODE = [
  'import time, uuid',
  'run = uuid.uuid4().hex',
  'time.sleep(4)',
  'open(f"/output/{run}.txt", "w").write("x")',
  'print("run", run)',
].join('\n');

describe('a durable lab run', () => {
  it('is picked up by the server after a restart instead of run again', async () => {
    const before = new DockerRunner(image, { workRoot: root });
    const after = new DockerRunner(image, { workRoot: root });
    const first = before.run({ code: CODE, durable: 'task-1:s1' });
    // The "restarted" server asks for the same step while the first run is still going.
    await new Promise((r) => setTimeout(r, 1500));
    const again = await after.run({ code: CODE, durable: 'task-1:s1' });
    const one = await first;
    expect(one.status).toBe('succeeded');
    expect(again.status).toBe('succeeded');
    expect(again.resumed).toBe(true);
    expect(again.stdout).toBe(one.stdout);
    // It ran once: one file from one run.
    expect((await readdir(join(again.workDir, 'output'))).length).toBe(1);
    // Finished but not yet taken (the server died right after): the kept result comes back.
    const kept = await after.run({ code: CODE, durable: 'task-1:s1' });
    expect(kept.resumed).toBe(true);
    expect(kept.stdout).toBe(one.stdout);
    await kept.cleanup();
    // Taken and cleaned up, the same step runs anew (a retry is a new run).
    const fresh = await after.run({ code: CODE, durable: 'task-1:s1' });
    expect(fresh.resumed).toBe(false);
    expect(fresh.stdout).not.toBe(one.stdout);
    await fresh.cleanup();
  }, 60_000);

  it('starts afresh when a cut-short cleanup took the output folder of a run still there', async () => {
    // What a server stopped midway leaves: its container, and a work folder without its output.
    const durable = 'task-3:s1';
    const key = createHash('sha256')
      .update(JSON.stringify([durable, image, CODE, [], {}, {}]))
      .digest('hex')
      .slice(0, 24);
    await mkdir(join(root, `lab-${key}`, 'input'), { recursive: true });
    const made = spawnSync('docker', [
      'run',
      '-d',
      '--name',
      `reality-lab-${key}`,
      image,
      'sleep',
      '30',
    ]);
    expect(made.status).toBe(0);
    const r = await new DockerRunner(image, { workRoot: root }).run({ code: CODE, durable });
    expect(r.resumed).toBe(false);
    expect(r.status, r.stderr).toBe('succeeded');
    expect((await readdir(join(r.workDir, 'output'))).length).toBe(1);
    await r.cleanup();
  }, 60_000);

  it('keeps the sandbox: no network, read-only root, and a failure reads as one', async () => {
    const r = await new DockerRunner(image, { workRoot: root }).run({
      code: [
        'import socket, sys',
        'try:',
        '    open("/etc/x", "w")',
        'except OSError:',
        '    print("read-only")',
        'try:',
        '    socket.create_connection(("1.1.1.1", 53), timeout=2)',
        'except OSError:',
        '    print("no network")',
        'sys.exit(3)',
      ].join('\n'),
      durable: 'task-2:s1',
    });
    expect(r.stdout).toContain('read-only');
    expect(r.stdout).toContain('no network');
    expect(r.status).toBe('failed');
    expect(r.exitCode).toBe(3);
    await r.cleanup();
  }, 60_000);
});
