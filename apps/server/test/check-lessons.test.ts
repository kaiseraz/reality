import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate.ts';
import {
  CheckLessons,
  checkFinding,
  checkLessonsPrompt,
  lessonKey,
  lessonText,
  missedGoals,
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

describe('what a failed check or a missed goal teaches', () => {
  it('names the problems a re-check found, not only what the check did', () => {
    const text = checkFinding({
      criterionId: 'c1',
      status: 'failed',
      detail:
        '178 intervals re-flown with an independent force model (worst 0.39 m, 0.266 m/s); orbit at cutoff 400.0 x -2029.8 km. More.',
      evidence: {
        mismatches: [
          { problem: 'trajectory does not follow from the forces', t_s: 181.6 },
          { problem: 'trajectory does not follow from the forces', t_s: 190.2 },
          { row: 3, expected: 1, reported: 2 },
        ],
      },
    });
    expect(text).toBe(
      'An independent re-check failed: trajectory does not follow from the forces; reported values differ from the recomputed ones (178 intervals re-flown with an independent force model (worst 0.39 m, 0.266 m/s))',
    );
    // A check without listed problems keeps its first sentence, as before.
    expect(
      checkFinding({ criterionId: 'c2', status: 'failed', detail: 'Yield is 0.4. Rest.' }),
    ).toBe('Yield is 0.4');
  });

  it('turns a missed goal into what was asked and what came out, in the field that reports it', () => {
    const base = { evidenceId: 'B1' };
    expect(
      missedGoals([
        {
          ...base,
          id: 'K1',
          field: 'peak_wavelength_nm',
          min: 1054,
          max: 1074,
          expected: '1054 … 1074',
          status: 'missed',
          actual: 1040,
        },
        {
          ...base,
          id: 'K2',
          field: 'peak_reflectance',
          min: 0.995,
          expected: '≥ 0.995',
          status: 'met',
          actual: 0.999,
        },
        {
          ...base,
          id: 'K3',
          field: 'q_loaded',
          min: 10000,
          expected: '≥ 10000',
          status: 'open',
          actual: null,
        },
      ]),
    ).toEqual([
      {
        domain: 'thin_film',
        text: 'A goal was missed: Peak wavelength (nm) was to be 1054 … 1074, the result had 1040',
      },
    ]);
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
