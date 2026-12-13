import { execFileSync } from 'node:child_process';
import type pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { homeVolumeOf } from '../src/computer/computers.ts';
import { DockerRunner } from '../src/sandbox/docker-runner.ts';
import { SWEEP_MIN_AGE_MS, sweepVolumes } from '../src/sandbox/volume-sweep.ts';

const hasDocker = (() => {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasDocker)('volumes Reality no longer uses', () => {
  const runner = new DockerRunner('unused', { owner: 'sweeptest' });
  const other = new DockerRunner('unused', { owner: 'sweepother' });
  const layer = 'reality-cap-sweeptest-layer';
  const stale = 'reality-cap-sweeptest-stale';
  const home = homeVolumeOf('bot-sweep-1');
  const gone = homeVolumeOf('bot-sweep-2');
  const foreign = 'reality-cap-sweeptest-foreign';
  const all = [layer, stale, home, gone, foreign];
  afterAll(() => {
    execFileSync('docker', ['volume', 'rm', '-f', ...all], { stdio: 'ignore' });
  });

  const pool = {
    query: async (sql: string) =>
      sql.includes('FROM capabilities')
        ? { rows: [{ layer: `volume:${layer}`, inspected: null }] }
        : { rows: [{ id: 'bot-sweep-1' }] },
  } as unknown as pg.Pool;

  it('removes only its own, unused, older volumes', async () => {
    for (const v of [layer, stale, home, gone]) await runner.ensureVolume(v);
    await other.ensureVolume(foreign);
    const mine = (await runner.ownVolumes()).map((v) => v.name).sort();
    expect(mine).toEqual([layer, stale, home, gone].sort());

    // Young volumes may belong to work under way: they stay.
    expect(await sweepVolumes(runner, pool)).toBe(0);
    expect(await sweepVolumes(runner, pool, Date.now() + SWEEP_MIN_AGE_MS + 60_000)).toBe(2);
    expect(await runner.volumeExists(stale)).toBe(false);
    expect(await runner.volumeExists(gone)).toBe(false);
    for (const v of [layer, home, foreign]) expect(await runner.volumeExists(v)).toBe(true);
  }, 120_000);

  it('labels nothing without an owner, and refuses an unsafe one', async () => {
    expect(await new DockerRunner('unused').ownVolumes()).toEqual([]);
    expect(() => new DockerRunner('unused', { owner: 'a b' })).toThrow(/Unsafe volume owner/);
  });
});
