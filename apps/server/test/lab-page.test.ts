import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LabBench, LabExample } from '@reality/schemas';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

describe('the lab page', () => {
  let runtime: Runtime;
  let app: FastifyInstance;
  let pool: pg.Pool;
  let dir: string;

  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-lab-'));
    const config = loadConfig({ AUTH: 'off', DATABASE_URL: TEST_DATABASE_URL, ARTIFACT_DIR: dir });
    runtime = await createRuntime(config, {
      planner: new RuleBasedPlanner(),
      analyst: null,
      chatModel: null,
      log: { error: () => {} },
    });
    app = buildApp(config, runtime);
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await runtime?.close();
    await rm(dir, { recursive: true, force: true });
  });

  /** A bench started in a chat, as the chat engine records it, with the files it stored. */
  const bench = async (chatId: string, title: string, engine: string, files: string[]) => {
    const task = await runtime.tasks.create(title, { start: false });
    await pool.query('INSERT INTO chat_runs (chat_id, task_id) VALUES ($1, $2)', [chatId, task.id]);
    await pool.query('INSERT INTO task_presets (task_id, engine, params) VALUES ($1, $2, $3)', [
      task.id,
      engine,
      JSON.stringify({ title }),
    ]);
    for (const [i, name] of files.entries()) {
      await pool.query(
        `INSERT INTO task_files (id, task_id, step_id, name, media_type, size_bytes, sha256)
         VALUES ($1, $2, 'simulate', $3, 'application/octet-stream', $4, 'x')`,
        [`${task.id}-f${i}`, task.id, name, 1000 + i],
      );
    }
    return task.id;
  };

  it('lists every bench of the person, newest first, with its files to take away', async () => {
    await pool.query(
      "INSERT INTO chats (id, kind, title, bot_ids) VALUES ('c-rocket', 'group', 'Rocket', '[]'), ('c-board', 'group', 'Board', '[]')",
    );
    await pool.query(
      "INSERT INTO users (id, email, password_hash, role) VALUES ('u-other', 'o@example.test', 'x', 'member')",
    );
    await pool.query(
      "INSERT INTO chats (id, owner_id, kind, title, bot_ids) VALUES ('c-theirs', 'u-other', 'group', 'Theirs', '[]')",
    );
    const rocket = await bench('c-rocket', 'LR-1 rocket', 'provebench', [
      'buildplan.pdf',
      'buildplan_001.svg',
      'buildplan_002.svg',
      'model.step',
      'model.glb',
      'scene.json',
      'checks.json',
      'rocket_bom.csv',
    ]);
    const board = await bench('c-board', 'Sensor board', 'provebench', ['board.kicad_pcb']);
    await bench('c-board', 'A circuit', 'instrument', ['result.csv']);
    await bench('c-theirs', 'Not yours', 'provebench', ['plan.pdf']);

    const res = await app.inject({ url: '/api/lab' });
    expect(res.statusCode).toBe(200);
    const lab = res.json<LabBench[]>();
    // Only benches, only the person's own chats, newest first.
    expect(lab.map((b) => b.title)).toEqual(['Sensor board', 'LR-1 rocket']);
    expect(lab[0]).toMatchObject({ taskId: board, chatId: 'c-board', chatTitle: 'Board' });
    const files = lab.find((b) => b.taskId === rocket)?.files.map((f) => f.name);
    // The plan, model and parts list; not the plan's pages or the viewer's own data.
    expect(files?.sort()).toEqual(['buildplan.pdf', 'model.glb', 'model.step', 'rocket_bom.csv']);
    expect(lab[1]?.files.find((f) => f.name === 'buildplan.pdf')?.sizeBytes).toBe(1000);
  });

  it('shows the boards, assemblies and simulations of the other engines, as their chat does', async () => {
    const card = (taskId: string, title: string, verified: boolean | null) => ({
      kind: 'lab',
      taskId,
      engine: 'pcb_design',
      domain: 'electronics',
      files: [{ id: `${taskId}-gerbers`, name: 'gerbers.zip', sizeBytes: 48686 }],
      title,
      params: {},
      summary: {},
      artifacts: [],
      verified,
    });
    const post = (chatId: string, c: object) =>
      pool.query(
        "INSERT INTO chat_messages (chat_id, role, text, card) VALUES ($1, 'card', '', $2)",
        [chatId, JSON.stringify(c)],
      );
    await post('c-board', card('t-pcb', 'Power board, first try', false));
    // The newest card of a task is the one that counts.
    await post('c-board', card('t-pcb', 'Power board', true));
    await post('c-theirs', card('t-theirs', 'Their board', true));

    const lab = (await app.inject({ url: '/api/lab' })).json<LabBench[]>();
    expect(lab.map((b) => b.title)).toEqual(['Power board', 'Sensor board', 'LR-1 rocket']);
    expect(lab[0]).toMatchObject({
      taskId: 't-pcb',
      status: 'completed',
      chatId: 'c-board',
      card: { engine: 'pcb_design', title: 'Power board' },
    });
    expect(lab[0]?.files.map((f) => f.name)).toEqual(['gerbers.zip']);

    // Newest first also for someone whose bots never used the bench.
    await pool.query(
      "INSERT INTO users (id, email, password_hash, role) VALUES ('u-boards', 'b@example.test', 'x', 'member')",
    );
    await pool.query(
      "INSERT INTO chats (id, owner_id, kind, title, bot_ids) VALUES ('c-boards', 'u-boards', 'group', 'Boards', '[]')",
    );
    await post('c-boards', card('t-b-newer', 'Second board', true));
    await pool.query(
      "INSERT INTO chat_messages (chat_id, role, text, card, created_at) VALUES ('c-boards', 'card', '', $1, now() - interval '1 day')",
      [JSON.stringify(card('t-a-older', 'First board', false))],
    );
    const boards = await runtime.chats.store.labBenches('u-boards');
    expect(boards.map((b) => b.title)).toEqual(['Second board', 'First board']);
  });

  it('serves the examples that ship with the app, and nothing beside them', async () => {
    const list = (await app.inject({ url: '/api/lab/examples' })).json<LabExample[]>();
    expect(list.map((e) => e.id)).toContain('lr-1-rocket');
    for (const e of list) {
      expect(e.checks).toBeGreaterThan(0);
      const names = e.files.map((f) => f.name);
      const packed = await app.inject({
        url: `/api/lab/examples/${e.id}/scene.json`,
        headers: { 'accept-encoding': 'gzip' },
      });
      expect(packed.headers['content-encoding']).toBe('gzip');
      const scene = JSON.parse(gunzipSync(packed.rawPayload).toString()) as {
        files: { glb?: string; step?: string; checks: string; extra?: { file: string }[] };
        checks: { summary: { passed: number; failed: number } };
      };
      expect(scene.checks.summary).toMatchObject({ passed: e.checks, failed: 0 });
      // Every file the viewer offers is there.
      const { glb, step, checks, extra = [] } = scene.files;
      for (const f of [glb, step, checks, ...extra.map((x) => x.file)])
        if (f) expect(names).toContain(f);
    }
    // A client that does not take gzip gets the file as it was.
    const pdf = await app.inject({
      url: '/api/lab/examples/lr-1-rocket/buildplan.pdf?download=1',
      headers: { 'accept-encoding': 'identity' },
    });
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toContain('buildplan.pdf');
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    const size = list
      .find((e) => e.id === 'lr-1-rocket')
      ?.files.find((f) => f.name === 'buildplan.pdf');
    expect(pdf.rawPayload.length).toBe(size?.sizeBytes);
    for (const url of ['lr-1-rocket/..%2Findex.json', 'nope/scene.json', '..%2Freal/README.md'])
      expect((await app.inject({ url: `/api/lab/examples/${url}` })).statusCode).toBe(404);
  });
});
