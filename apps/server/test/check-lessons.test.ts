import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate.ts';
import {
  CheckLessons,
  checkLessonsPrompt,
  lessonKey,
  lessonText,
} from '../src/lab/check-lessons.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

describe('a finding as a lesson', () => {
  it('leaves out what is particular to one board, and counts findings that differ only in numbers as one', () => {
    const a = lessonText(
      'U1 port pins 9, 10, 11 are tied straight to a supply: its datasheet says leave unused pins open',
    );
    expect(a).toBe(
      'U? port pins 9, 10, 11 are tied straight to a supply: its datasheet says leave unused pins open',
    );
    const b = lessonText(
      'U3 port pins 22, 23 are tied straight to a supply: its datasheet says leave unused pins open',
    );
    expect(lessonKey(a)).toBe(lessonKey(b));
    expect(lessonKey(lessonText('C5 needs a capacitor to ground'))).not.toBe(lessonKey(a));
  });
});

describe('lessons from the checks (database)', () => {
  let pool: pg.Pool;
  let lessons: CheckLessons;
  beforeAll(async () => {
    await resetTestDatabase();
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    await migrate(pool);
    lessons = new CheckLessons(pool);
  });
  afterAll(async () => {
    await pool.end();
  });

  it('counts a finding once per task, puts the most frequent first, and keeps people apart', async () => {
    const tied =
      'U1 port pins 9, 10 are tied straight to a supply: leave unused pins open with the pull-up on';
    const cap = 'U2 CAP1 needs a capacitor to VSS (1 uF): the datasheet says one must be installed';
    await lessons.record('p1', 'pcb_design', 't1', [tied, cap]);
    // The same task again (a result card posted twice) adds nothing.
    await lessons.record('p1', 'pcb_design', 't1', [tied]);
    // Another board with the same mistake counts it up.
    await lessons.record('p1', 'pcb_design', 't2', [
      tied.replace('9, 10', '22, 23').replace('U1', 'U4'),
    ]);
    await lessons.record('p2', 'pcb_design', 't3', [cap]);
    const top = await lessons.top('p1');
    expect(top.map((l) => [l.count, l.text.slice(0, 20)])).toEqual([
      [2, 'U? port pins 22, 23 '],
      [1, 'U? CAP1 needs a capa'],
    ]);
    expect((await lessons.top('p2')).length).toBe(1);
    const prompt = checkLessonsPrompt(top);
    expect(prompt).toContain('independent checks found wrong');
    expect(prompt).toContain('- 2x pcb_design: U? port pins');
    expect(checkLessonsPrompt([])).toBe('');
    // The person takes a lesson back; another person's stays.
    expect(await lessons.remove('p2', top[0]!.domain, top[0]!.key)).toBe(false);
    expect(await lessons.remove('p1', top[0]!.domain, top[0]!.key)).toBe(true);
    expect((await lessons.top('p1')).map((l) => l.count)).toEqual([1]);
  });
});
