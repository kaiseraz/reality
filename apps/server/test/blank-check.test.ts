import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BLANK_SKIPPED, blankCheckScript } from '../src/team/team.ts';

/** A project folder with a board a bot wrote, and the checks it might hand in. */
function project() {
  const root = mkdtempSync(join(tmpdir(), 'reality-blank-')).replace(/\\/g, '/');
  const folder = `${root}/project`;
  mkdirSync(folder);
  writeFileSync(`${folder}/board.json`, JSON.stringify({ footprints: ['U1', 'R1', 'C1'] }));
  writeFileSync(
    `${folder}/check.js`,
    `const b = JSON.parse(require('fs').readFileSync('board.json', 'utf8'));
     process.exit(b.footprints.length === 3 ? 0 : 1);`,
  );
  writeFileSync(`${folder}/lazy.js`, `console.log('PASS')`);
  return { folder, copy: `${root}/copy` };
}
const since = new Date(Date.now() - 60_000).toISOString();
const blank = (folder: string, copy: string, cmd: string, from = since) =>
  spawnSync('bash', ['-c', blankCheckScript(folder, copy, from, cmd)], { encoding: 'utf8' }).status;

describe('a contract check on blank work', () => {
  it('fails a check that reads the work, and passes one that never looks at it', () => {
    const { folder, copy } = project();
    expect(blank(folder, copy, 'node check.js')).toBe(1);
    expect(blank(folder, copy, 'node lazy.js')).toBe(0);
    // A check naming the folder by its full path is pointed at the copy, not the real work.
    expect(blank(folder, copy, `node ${folder}/check.js`)).not.toBe(0);
  });

  it('gives no verdict when nothing of the work was written during the contract', () => {
    const { folder, copy } = project();
    const later = new Date(Date.now() + 60_000).toISOString();
    expect(blank(folder, copy, 'node lazy.js', later)).toBe(BLANK_SKIPPED);
    expect(blank(`${folder}-missing`, copy, 'node lazy.js')).toBe(BLANK_SKIPPED);
  });
});
