import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

/**
 * A bot's own computer, for real: starts the sandbox image behind Reality's gateway, runs
 * commands, keeps files across a restart, and reaches only allowed domains. Opt-in (needs
 * the 3.6 GB image and network): RUN_COMPUTER_TESTS=1.
 */
const enabled = process.env.RUN_COMPUTER_TESTS === '1';

describe.skipIf(!enabled)('bot computer (docker, network)', () => {
  let rt: Runtime;
  let botId: string;

  beforeAll(async () => {
    await resetTestDatabase();
    rt = await createRuntime(
      loadConfig({
        AUTH: 'off',
        DATABASE_URL: TEST_DATABASE_URL,
        ...(process.env.COMPUTER_IMAGE ? { COMPUTER_IMAGE: process.env.COMPUTER_IMAGE } : {}),
      }),
      {
        planner: new RuleBasedPlanner(),
        analyst: null,
        chatModel: null,
        log: { error: () => {} },
      },
    );
    botId = (await rt.bots.create({ name: 'Volt', role: 'engineer' }, null)).id;
  }, 120_000);
  afterAll(async () => {
    await rt?.computers?.destroy(botId);
    await rt?.close();
  }, 120_000);

  it('reaches every public site when opened, and never what is inside', async () => {
    const pc = rt.computers;
    if (!pc) throw new Error('computers are off');
    const codes = async () =>
      (
        await pc.exec(
          botId,
          'for u in http://example.com http://host.docker.internal:80 http://192.168.1.1 http://www.google-analytics.com; do curl -s -o /dev/null -m 15 -w "%{http_code} " $u; done',
          70,
        )
      ).output.trim();
    expect(await codes()).toBe('403 403 403 403');
    await pc.openWeb(botId, true);
    expect(await codes()).toBe('200 403 403 403');
    await pc.openWeb(botId, false);
    expect(await codes()).toBe('403 403 403 403');
  }, 180_000);

  it('runs commands in a home folder that survives a restart', async () => {
    const pc = rt.computers;
    if (!pc) throw new Error('computers are off');
    const out = await pc.exec(botId, 'echo kept > note.txt && whoami');
    expect(out).toMatchObject({ exitCode: 0 });
    expect(out.output).toContain('gem');
    await pc.writeFile(botId, 'project/plan.md', '# Plan');
    // What it wrote beside the workspace, and what it fetched, is there after a pause as well.
    await pc.writeFile(botId, '~/tools/twice.py', 'print(21 * 2)');
    await pc.exec(
      botId,
      'mkdir -p ~/library ~/own && echo read > ~/library/a.txt && echo x > ~/own/b',
    );
    const got = await pc.exec(botId, 'npm install -g --no-fund --no-audit fraction.js@5.3.4', 120);
    expect(got.exitCode, got.output).toBe(0);
    await pc.stop(botId);
    const back = await pc.exec(
      botId,
      `cat ~/library/a.txt ~/own/b; python3 ~/tools/twice.py; node -e "console.log(!!require('fraction.js'))"`,
    );
    expect(back.output).toMatch(/read\s+x\s+42\s+true/);
    const again = await pc.exec(botId, 'cat note.txt project/plan.md');
    expect(again.output).toContain('kept');
    expect(again.output).toContain('# Plan');
  }, 300_000);

  it('runs a command as it is written, comments, lines and all', async () => {
    const pc = rt.computers;
    if (!pc) throw new Error('computers are off');
    const run = async (c: string) => {
      const r = await pc.exec(botId, c, 20);
      return [r.exitCode, r.output.trim()];
    };
    expect(await run('# first look\necho hi')).toEqual([0, 'hi']);
    expect(await run('cd /tmp;\npwd')).toEqual([0, '/tmp']);
    expect(await run('sleep 0.1 &\necho on')).toEqual([0, 'on']);
    expect(await run("python3 - <<'E'\nfor i in range(2):\n    print(i)\n\nprint('x')\nE")).toEqual(
      [0, '0\n1\nx'],
    );
    expect(await run('echo no; exit 3')).toEqual([3, 'no']);
    expect(await run('echo "ä ö"')).toEqual([0, 'ä ö']);
  }, 120_000);

  it('reaches the internet only for allowed domains', async () => {
    const pc = rt.computers;
    if (!pc) throw new Error('computers are off');
    const blocked = await pc.exec(
      botId,
      'curl -sS -m 10 -o /dev/null https://example.com; echo code=$?',
    );
    expect(blocked.output).toMatch(/403/);
    expect(blocked.blocked).toContain('example.com');
    const direct = await pc.exec(
      botId,
      'env -u https_proxy -u HTTPS_PROXY curl -sS -m 8 -o /dev/null https://example.com; echo code=$?',
    );
    expect(direct.output).not.toMatch(/code=0/);
    await pc.allow(botId, 'example.com', null);
    const allowed = await pc.exec(botId, 'curl -sS -m 15 https://example.com | head -c 200');
    expect(allowed.output).toMatch(/Example Domain/);
    const page = await pc.browse(botId, 'https://example.com');
    expect(page.title).toMatch(/Example Domain/);
  }, 300_000);
});
