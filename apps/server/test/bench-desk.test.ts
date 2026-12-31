import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { freecadStepScript } from '../src/chat/tools.ts';
import { benchFolder, followBench, type BenchScreen } from '../src/lab/bench-desk.ts';

describe('a bench on the bot computer', () => {
  const dirs: string[] = [];
  afterAll(async () => {
    for (const d of dirs) await rm(d, { recursive: true, force: true });
  });
  const folder = async () => {
    const d = await mkdtemp(join(tmpdir(), 'reality-bench-desk-'));
    dirs.push(d);
    return d;
  };
  const screen = () => {
    const copies: string[] = [];
    const shown: string[] = [];
    const s: BenchScreen = {
      copyIn: async (_bot, host, path) => {
        if (host.endsWith('flaky.glb') && !copies.includes('failed-once')) {
          copies.push('failed-once');
          throw new Error('replaced while copied');
        }
        copies.push(path);
      },
      show: async (_bot, app, bench) => {
        shown.push(`${app}:${bench ?? ''}`);
      },
    };
    return { s, copies, shown };
  };

  it('names the folder by the bench and its task, safe for a path', () => {
    expect(benchFolder('Plate with a Ø18 bore!', 'ab12cd34-0000-0000')).toBe(
      'plate-with-a-18-bore-ab12cd34',
    );
    expect(benchFolder('…', 'ff')).toBe('bench-ff');
  });

  it('does not open a bench that only reckoned something: its window would be empty', async () => {
    const stored = await folder();
    await writeFile(join(stored, 'scene.json'), '{"parts":[]}');
    await writeFile(join(stored, 'live.json'), '{"state":"done"}');
    const { s, shown } = screen();
    const files = ['scene.json', 'live.json'].map((name) => ({ name, path: join(stored, name) }));
    const source = { liveDir: () => undefined, over: async () => true, stored: async () => files };
    expect(await followBench(s, 'bot', 'cost-1', source)).toMatchObject({
      copied: 2,
      shown: false,
    });
    await writeFile(join(stored, 'scene.json'), '{"parts":[{"id":"a"}]}');
    await followBench(s, 'bot', 'cost-1', source);
    expect(shown).toEqual(['provebench:cost-1']);
  });

  it('streams the live files, live.json last, opens Provebench once, then takes the stored ones', async () => {
    const live = await folder();
    const stored = await folder();
    await writeFile(join(live, 'scene.json'), '{}');
    await writeFile(join(live, 'live.json'), '{"state":"running"}');
    await writeFile(join(live, 'live.json.tmp'), 'half');
    await writeFile(join(live, 'flaky.glb'), 'glb');
    await writeFile(join(stored, 'scene.json'), '{"done":1}');
    await writeFile(join(stored, 'live.json'), '{"state":"done"}');
    await writeFile(join(stored, 'model.step'), 'ISO');
    let rounds = 0;
    const { s, copies, shown } = screen();
    const got = await followBench(
      s,
      'bot',
      'plate-ab12cd34',
      {
        liveDir: () => (rounds < 3 ? live : undefined),
        over: async () => ++rounds > 3,
        stored: async () =>
          ['live.json', 'model.step', 'scene.json'].map((name) => ({
            name,
            path: join(stored, name),
          })),
      },
      { everyMs: 5 },
    );
    const at = (p: string) => `~/workspace/lab/plate-ab12cd34/${p}`;
    // The live rounds: live.json after the others, never the half-written file; a file that
    // failed to copy (replaced meanwhile) comes again on the next round.
    expect(copies.slice(0, 4)).toEqual([
      'failed-once',
      at('scene.json'),
      at('live.json'),
      at('flaky.glb'),
    ]);
    expect(copies).not.toContain(at('live.json.tmp'));
    // The stored files once it is over, live.json last again.
    expect(copies.slice(-3)).toEqual([at('model.step'), at('scene.json'), at('live.json')]);
    expect(shown).toEqual(['provebench:plate-ab12cd34']);
    expect(got.shown).toBe(true);
  });

  it('opens nothing for a bench that never wrote anything, and stops at its limit', async () => {
    const { s, shown } = screen();
    const got = await followBench(
      s,
      'bot',
      'x',
      { liveDir: () => undefined, over: async () => false, stored: async () => [] },
      { everyMs: 5, maxMs: 40 },
    );
    expect(got).toEqual({ copied: 0, shown: false });
    expect(shown).toEqual([]);
  });

  it('opens the bench model in FreeCAD shaded and fitted, the path quoted as data', () => {
    const s = freecadStepScript('/home/gem/workspace/lab/a"b/model.step');
    expect(s).toContain('step = "/home/gem/workspace/lab/a\\"b/model.step"');
    expect(s).toMatch(/Import\.insert\(step, doc\.Name\)/);
    expect(s).toMatch(/viewIsometric\(\)[\s\S]*fitAll\(\)/);
  });
});
