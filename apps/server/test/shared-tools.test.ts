import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mutations, SharedTools, type SharedToolInput } from '../src/bots/shared-tools.ts';
import type { BotComputers } from '../src/computer/computers.ts';
import { migrate } from '../src/db/migrate.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

describe('results made wrong on purpose', () => {
  it('empties a result, moves its numbers, and cuts it short', () => {
    const m = mutations('width_mm 0.3005\nrule IPC-2221');
    expect(m.map((x) => [x.what, x.required])).toEqual([
      ['an empty result', true],
      ['the result with other numbers', true],
      ['the result cut in half', false],
    ]);
    expect(m[1]!.text).toBe('width_mm 1.4117\nrule IPC-3044');
    // Without numbers, cutting it short is what a check of content must see.
    expect(mutations('ok: all nets reach a pin').at(-1)).toMatchObject({ required: true });
  });
});

/** Each bot's computer: a real shell with its own home, so one bot's files are not another's. */
function computersIn(root: string) {
  const home = (bot: string) => join(root, bot).replace(/\\/g, '/');
  const tmp = join(root, 'tmp').replace(/\\/g, '/');
  mkdirSync(tmp, { recursive: true });
  const local = (bot: string, p: string) =>
    p.startsWith('~/') ? `${home(bot)}/${p.slice(2)}` : p.replace(/^\/tmp\//, `${tmp}/`);
  return {
    async exec(bot: string, command: string) {
      mkdirSync(home(bot), { recursive: true });
      const r = spawnSync('bash', ['-c', command.replaceAll('/tmp/', `${tmp}/`)], {
        env: { ...process.env, HOME: home(bot) },
        encoding: 'utf8',
      });
      return { output: `${r.stdout}${r.stderr}`, exitCode: r.status ?? 1, blocked: [] };
    },
    async writeFile(bot: string, path: string, content: string) {
      const file = local(bot, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    },
  } as unknown as BotComputers;
}

/** IPC-2221 external trace width; for currents above 5 A the broken version prints nonsense. */
const width = (broken = false) => `
const a = JSON.parse(process.env.TOOL_ARGS);
const area = Math.pow(a.current_a / (0.048 * Math.pow(a.rise_c, 0.44)), 1 / 0.725);
const w = (area / (1.378 * (a.copper_oz ?? 1))) * 0.0254;
console.log(JSON.stringify({ width_mm: ${broken ? 'a.current_a > 5 ? 99 : ' : ''}Number(w.toFixed(4)) }));
`;
/** Knows the hand calculation for 1 A, 10 K rise, 1 oz (0.300 mm); otherwise checks the range. */
const CHECK = `
const fs = require('fs');
const a = JSON.parse(process.env.TOOL_ARGS);
const w = JSON.parse(fs.readFileSync(process.env.TOOL_OUTPUT_FILE, 'utf8')).width_mm;
if (!(w > 0 && w < 20)) process.exit(1);
if (a.current_a === 1 && a.rise_c === 10 && Math.abs(w - 0.300) > 0.01) process.exit(1);
`;
const tool = (over: Partial<SharedToolInput> = {}): SharedToolInput => ({
  name: 'trace_width',
  description: 'IPC-2221 external trace width in mm for a current in A and a temperature rise in K',
  inputSchema: {
    type: 'object',
    properties: { current_a: { type: 'number' }, rise_c: { type: 'number' } },
  },
  files: { 'main.js': width(), 'check.js': CHECK },
  setup: '',
  command: 'node main.js',
  check: 'node check.js',
  testArgs: { current_a: 1, rise_c: 10 },
  ...over,
});

describe('tools shared with the team (database)', () => {
  let pool: pg.Pool;
  let shared: SharedTools;
  const mira = { id: 'mira', name: 'Mira' };
  const jonas = { id: 'jonas', name: 'Jonas' };
  beforeAll(async () => {
    await resetTestDatabase();
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    await migrate(pool);
    shared = new SharedTools({
      pool,
      computers: computersIn(mkdtempSync(join(tmpdir(), 'reality-lab-'))),
    });
  });
  afterAll(async () => {
    await pool.end();
  });

  it('shares nothing whose check passes anything, or that needs the author’s own files', async () => {
    const lazy = await shared.publish(mira, 'p1', tool({ check: 'true' }));
    expect(lazy.ok).toBe(false);
    expect(lazy.text).toContain('also passes an empty result and the result with other numbers');
    const outside = await shared.publish(mira, 'p1', tool({ command: 'node ~/tools/main.js' }));
    expect(outside.text).toContain('reaches outside its folder');
    expect(await shared.forOwner('p1')).toEqual([]);
  });

  it('shares a proved tool: a teammate runs it on its own computer, every result checked', async () => {
    const out = await shared.publish(mira, 'p1', tool());
    expect(out.ok, out.text).toBe(true);
    expect(out.text).toContain('rejected an empty result, the result with other numbers');
    expect((await shared.forOwner('p1')).map((t) => t.name)).toEqual(['trace_width']);
    // Another person's bots do not see it.
    expect(await shared.forOwner('p2')).toEqual([]);
    const run = await shared.run(jonas, 'p1', 'trace_width', { current_a: 3, rise_c: 20 });
    expect(run.ok, run.text).toBe(true);
    // By hand: 3 A at 20 K rise on 1 oz is 0.897 mm.
    expect(run.text).toMatch(/"width_mm":0\.89\d+/);
    expect(run.text).toContain('Its check passed');
    // A teammate cannot take over the name.
    expect((await shared.publish(jonas, 'p1', tool())).text).toContain('already called');
  });

  it('withdraws a tool whose check keeps failing for its users', async () => {
    const out = await shared.publish(
      mira,
      'p1',
      tool({ name: 'trace_width_v0', files: { 'main.js': width(true), 'check.js': CHECK } }),
    );
    expect(out.ok, out.text).toBe(true);
    for (let i = 1; i <= 3; i++) {
      const r = await shared.run(jonas, 'p1', 'trace_width_v0', { current_a: 8, rise_c: 10 });
      expect(r.ok).toBe(false);
      expect(r.text).toContain('Its check REJECTED this result');
      if (i === 3) expect(r.text).toContain('withdrawn for everyone');
    }
    expect((await shared.forOwner('p1')).map((t) => t.name)).toEqual(['trace_width']);
    expect(
      (await shared.run(jonas, 'p1', 'trace_width_v0', { current_a: 1, rise_c: 10 })).text,
    ).toContain('withdrawn');
    // The person sees withdrawn tools too, and can withdraw one by hand.
    expect((await shared.all('p1')).map((t) => [t.name, t.status])).toEqual([
      ['trace_width', 'active'],
      ['trace_width_v0', 'withdrawn'],
    ]);
    expect(await shared.withdraw('p2', 'trace_width')).toBe(false);
    expect(await shared.withdraw('p1', 'trace_width')).toBe(true);
    expect(await shared.forOwner('p1')).toEqual([]);
    expect((await shared.all('p1')).find((t) => t.name === 'trace_width')?.lastFailure).toBe(
      'Withdrawn by the person.',
    );
  });
});
