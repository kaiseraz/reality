import type { FastifyInstance } from 'fastify';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { deepseekPeak, dollarsOf } from '../src/llm/prices.ts';
import type { Spending } from '../src/llm/spending.ts';
import { countingFetch } from '../src/llm/structured.ts';
import { withUsageScope, type Usage } from '../src/llm/usage.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

const M = 1_000_000;

describe('the price of a model call', () => {
  // A Sunday: DeepSeek is off-peak all day.
  const sunday = new Date('2026-12-27T08:00:00Z');

  it('follows the price lists, with what was written to and read from the cache', () => {
    // 50k plain, 20k written, 30k read, 10k out: a prompt of exactly 100k is still a short one.
    const u = {
      inputTokens: 70_000,
      cacheWriteTokens: 20_000,
      cachedTokens: 30_000,
      outputTokens: 10_000,
    };
    expect(dollarsOf('claude-haiku-5-5', u)).toBeCloseTo(0.005 + 0.0025 + 0.0003 + 0.005, 9);
    expect(dollarsOf('claude-sonnet-5-5', u)).toBeCloseTo(0.1 + 0.05 + 0.003 + 0.1, 9);
    expect(dollarsOf('claude-opus-5-6', u)).toBeCloseTo(0.2 + 0.1 + 0.006 + 0.2, 9);
  });

  it('counts what is kept for an hour at twice the plain price', () => {
    const u = { inputTokens: 20_000, cacheWriteTokens: 20_000, outputTokens: 0 };
    expect(dollarsOf('claude-sonnet-5-6', u)).toBeCloseTo(0.05, 9);
    expect(dollarsOf('claude-sonnet-5-6', { ...u, cacheWriteLongTokens: 15_000 })).toBeCloseTo(
      0.0125 + 0.06,
      9,
    );
  });

  it('charges a long Haiku prompt five times as much, counting its cached part', () => {
    const u = { inputTokens: 1, cachedTokens: 100_000, outputTokens: 1000 };
    expect(dollarsOf('claude-haiku-5-5', u)).toBeCloseTo((0.5 + 5000 + 2500) / M, 9);
  });

  it('doubles DeepSeek at its peak hours on weekdays only', () => {
    const u = { inputTokens: M, outputTokens: M };
    const monday = (t: string) => new Date(`2026-12-28T${t}Z`);
    expect(dollarsOf('deepseek-flash', u, sunday)).toBeCloseTo(0.75, 9);
    expect(dollarsOf('deepseek-flash', u, monday('08:00:00'))).toBeCloseTo(1.5, 9);
    expect(dollarsOf('deepseek-v4-pro', u, monday('12:00:00'))).toBeCloseTo(2.64, 9);
    expect(
      ['00:59:59', '01:00:00', '03:59:59', '04:00:00', '06:00:00', '10:00:00'].map((t) =>
        deepseekPeak(monday(t)),
      ),
    ).toEqual([false, true, true, false, true, false]);
  });

  it('never guesses the price of a model it does not know', () => {
    expect(dollarsOf('kimi-k3', { inputTokens: 1, outputTokens: 1 })).toBeNull();
    expect(dollarsOf('claude-haiku-4-5', { inputTokens: 1, outputTokens: 1 })).toBeNull();
  });
});

describe('counting answers', () => {
  it('counts one that is thrown away afterwards, and no refused request', async () => {
    const seen: [string, Usage][] = [];
    const reply = (status: number, body: unknown) =>
      countingFetch(
        (m, u) => seen.push([m, u]),
        () => Promise.resolve(new Response(JSON.stringify(body), { status })),
      )('https://model.test');
    const usage = {
      input_tokens: 10,
      output_tokens: 16_000,
      cache_creation_input_tokens: 5,
      cache_read_input_tokens: 7,
    };
    const res = await reply(200, { model: 'claude-haiku-5-5', stop_reason: 'max_tokens', usage });
    // The caller still reads the answer itself.
    expect(await res.json()).toMatchObject({ stop_reason: 'max_tokens' });
    await reply(400, { error: { message: 'tool_choice' } });
    expect(seen).toEqual([
      [
        'claude-haiku-5-5',
        { inputTokens: 15, outputTokens: 16_000, cachedTokens: 7, cacheWriteTokens: 5 },
      ],
    ]);
  });
});

describe('what projects cost (database)', () => {
  const ADMIN = { email: 'boss@example.test', password: 'a-long-enough-password' };
  const MEMBER = { email: 'ada@example.test', password: 'another-long-password' };
  let runtime: Runtime;
  let app: FastifyInstance;
  let dir: string;
  let admin = '';
  let member = '';
  const get = async (url: string, cookie = admin) => app.inject({ url, headers: { cookie } });
  const cookieOf = (res: { headers: Record<string, unknown> }) =>
    String(res.headers['set-cookie']).split(';')[0] ?? '';

  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-spending-'));
    const config = loadConfig({
      AUTH: 'on',
      DATABASE_URL: TEST_DATABASE_URL,
      ARTIFACT_DIR: dir,
      COMPUTERS: 'off',
    });
    runtime = await createRuntime(config, {
      planner: new RuleBasedPlanner(),
      analyst: null,
      synthesizer: null,
      chatModel: null,
      log: { error: () => {} },
    });
    app = buildApp(config, runtime);
    const post = (url: string, payload: object, cookie = '') =>
      app.inject({ method: 'POST', url, payload, headers: { cookie } });
    admin = cookieOf(await post('/api/auth/setup', ADMIN));
    await post('/api/auth/users', MEMBER, admin);
    member = cookieOf(await post('/api/auth/login', MEMBER));
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('adds up each project with the tasks it started, by bot, model and account', async () => {
    const { pool } = runtime.usage;
    const id = async (email: string) =>
      (await pool.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email])).rows[0]
        ?.id;
    await pool.query(
      `INSERT INTO chats (id, owner_id, kind, title, bot_ids) VALUES
         ('c1', $1, 'group', '=Rocket', '[]'), ('c2', $2, 'dm', 'Bracket', '[]')`,
      [await id(MEMBER.email), await id(ADMIN.email)],
    );
    await pool.query(
      `INSERT INTO bots (id, name, role, color) VALUES ('b1', 'Nova', 'lead', 'blue')`,
    );
    await pool.query(
      `INSERT INTO tasks (id, request, status) VALUES ('t1', 'Fly it', 'succeeded'), ('t2', 'Alone', 'succeeded')`,
    );
    await pool.query(`INSERT INTO chat_runs (chat_id, task_id, bot_id) VALUES ('c1', 't1', 'b1')`);
    const million = { inputTokens: 100_000, outputTokens: 100_000 };
    const cost = 0.06; // Haiku: 0.01 in, 0.05 out
    await withUsageScope({ chatId: 'c1', botId: 'b1' }, () =>
      runtime.usage.record('claude-haiku-5-5', million),
    );
    // A task's own calls know only the task: they belong to the chat that started it.
    await withUsageScope({ taskId: 't1' }, () => runtime.usage.record('claude-haiku-5-5', million));
    await withUsageScope({ chatId: 'c1' }, () =>
      runtime.usage.record('claude-sonnet-5-5', million),
    );
    await withUsageScope({ chatId: 'c2' }, () => runtime.usage.record('kimi-k3', million));
    await withUsageScope({ taskId: 't2' }, () => runtime.usage.record('claude-haiku-5-5', million));
    await runtime.usage.record('claude-haiku-5-5', million);
    // From before dollars were kept.
    await pool.query(
      `INSERT INTO model_usage (chat_id, model, input_tokens, output_tokens, cost) VALUES ('c2', 'claude-haiku-5-5', 1, 1, 1)`,
    );

    const report = (await get('/api/usage')).json<Spending>();
    expect(report.total).toMatchObject({ calls: 7, unpriced: 2, inputTokens: 600_001 });
    expect(report.total.usd).toBeCloseTo(4 * cost + 1.2, 9);
    expect(report.unknownModels).toEqual(['kimi-k3']);
    const [rocket] = report.projects;
    expect(rocket).toMatchObject({
      kind: 'chat',
      id: 'c1',
      title: '=Rocket',
      owner: MEMBER.email,
      calls: 3,
    });
    expect(rocket?.usd).toBeCloseTo(2 * cost + 1.2, 9);
    expect(rocket?.models.map((m) => [m.model, m.calls])).toEqual([
      ['claude-sonnet-5-5', 1],
      ['claude-haiku-5-5', 2],
    ]);
    expect(rocket?.bots.map((b) => [b.name, b.calls])).toEqual([
      [null, 1],
      ['Nova', 2],
    ]);
    expect(report.projects.map((p) => p.kind).sort()).toEqual(['chat', 'chat', 'other', 'task']);
    // Nothing is lost on the way: the projects add up to the total.
    expect(report.projects.reduce((s, p) => s + p.usd, 0)).toBeCloseTo(report.total.usd, 9);
    expect(report.users.find((u) => u.email === MEMBER.email)).toMatchObject({
      projects: 1,
      calls: 3,
    });
  });

  it('keeps what a deleted project cost, and counts only the time asked for', async () => {
    await runtime.usage.pool.query(`DELETE FROM chats WHERE id = 'c1'`);
    const report = (await get('/api/usage')).json<Spending>();
    expect(report.projects.find((p) => p.id === 'c1')).toMatchObject({ title: null, calls: 2 });
    expect(report.total.calls).toBe(7);
    const later = new Date(Date.now() + 60_000).toISOString();
    expect((await get(`/api/usage?from=${later}`)).json<Spending>()).toMatchObject({
      total: { calls: 0, usd: 0 },
      projects: [],
    });
    expect((await get('/api/usage?from=yesterday')).statusCode).toBe(400);
  });

  it('lists every call as CSV, without formulas', async () => {
    await runtime.usage.pool.query(`UPDATE chats SET title = '=SUM(1,2)' WHERE id = 'c2'`);
    const csv = await get('/api/usage.csv');
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    const lines = csv.body.trim().split('\r\n');
    expect(lines).toHaveLength(8);
    expect(csv.body).toContain(`"'=SUM(1,2)"`);
    expect(lines[1]).toMatch(/claude-haiku-5-5,100000,0,0,100000,0\.06$/);
  });

  it('is for admins only', async () => {
    expect((await get('/api/usage', member)).statusCode).toBe(403);
    expect((await get('/api/usage.csv', member)).statusCode).toBe(403);
    expect((await get('/api/usage', '')).statusCode).toBe(401);
  });
});
