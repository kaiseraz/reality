import type pg from 'pg';
import { homeVolumeOf } from '../computer/computers.ts';
import type { DockerRunner } from './docker-runner.ts';

/** A volume younger than this may belong to work under way (an install not yet recorded). */
export const SWEEP_MIN_AGE_MS = 60 * 60_000;

/**
 * Removes this database's volumes that nothing in it uses any more: capability layers no record
 * points to and home folders of bots that are gone. Only volumes labelled with this database are
 * looked at (other instances' and older unlabelled ones never), and only those older than an hour.
 * Returns how many were removed.
 */
export async function sweepVolumes(
  runner: DockerRunner,
  pool: pg.Pool,
  now = Date.now(),
): Promise<number> {
  const mine = await runner.ownVolumes();
  if (mine.length === 0) return 0;
  const used = new Set<string>();
  const caps = await pool.query<{ layer: string | null; inspected: string | null }>(
    `SELECT layer_path AS layer, inspection->'node'->>'volume' AS inspected FROM capabilities`,
  );
  for (const r of caps.rows) {
    if (r.layer?.startsWith('volume:')) used.add(r.layer.slice('volume:'.length));
    if (r.inspected) used.add(r.inspected);
  }
  const bots = await pool.query<{ id: string }>('SELECT id FROM bots');
  for (const b of bots.rows) used.add(homeVolumeOf(b.id));
  let removed = 0;
  for (const v of mine) {
    if (used.has(v.name) || now - v.createdAt < SWEEP_MIN_AGE_MS) continue;
    await runner.removeVolume(v.name).then(
      () => removed++,
      () => undefined,
    );
  }
  return removed;
}
