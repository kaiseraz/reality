import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import pg from 'pg';
import { VOLUME_OWNER_LABEL } from '../src/sandbox/docker-runner.ts';

const ADMIN_URL =
  process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://reality:reality@localhost:5432/reality';
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://reality:reality@localhost:5432/reality_test';

/** Recreates the test database so every test file starts from an empty schema. */
export async function resetTestDatabase(): Promise<void> {
  const dbName = new URL(TEST_DATABASE_URL).pathname.slice(1);
  if (!/^[a-z_][a-z0-9_]*$/.test(dbName)) throw new Error(`Unsafe test db name: ${dbName}`);
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${dbName}`);
  } finally {
    await admin.end();
  }
  await dropTestVolumes();
}

/**
 * The volumes the test database made (capability layers, bot home folders) go with it: they are
 * labelled with its owner, the same hash the runtime derives from its database URL.
 */
async function dropTestVolumes(): Promise<void> {
  const owner = createHash('sha256').update(TEST_DATABASE_URL).digest('hex').slice(0, 8);
  const run = promisify(execFile);
  try {
    const { stdout } = await run('docker', [
      'volume',
      'ls',
      '-q',
      '--filter',
      `label=${VOLUME_OWNER_LABEL}=${owner}`,
    ]);
    const names = stdout
      .split('\n')
      .map((s) => s.trim())
      .filter((n) => n.startsWith('reality-'));
    if (names.length > 0) await run('docker', ['volume', 'rm', '-f', ...names]);
  } catch {
    // No Docker: nothing was made.
  }
}
