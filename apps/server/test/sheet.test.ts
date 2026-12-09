import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate.ts';
import { backedBy, sameValue, sheetLines, sheetTool, TeamSheet } from '../src/team/sheet.ts';
import type { Evidence } from '../src/verification/criteria.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

const evidence: Evidence[] = [
  {
    id: 'B1',
    stepId: '14d76f75/simulate',
    values: { board_width_mm: 30.0000002, board_height_mm: 20, engine: 'kicad' },
  },
  { id: 'B2', stepId: 'aa11bb22/simulate', values: { isp_vac_s: 326.1 } },
];

describe('team sheet (pure)', () => {
  it('reads a value as the same up to rounding, and text without case', () => {
    expect(sameValue(30.0000002, 30)).toBe(true);
    expect(sameValue('30', 30)).toBe(true);
    expect(sameValue(30.1, 30)).toBe(false);
    expect(sameValue('KiCad', 'kicad')).toBe(true);
    expect(sameValue(270.68, 270.7)).toBe(true);
    expect(sameValue(270.8, 270.7)).toBe(false);
    expect(sameValue(8000.4, 8000)).toBe(true);
    expect(sameValue(0.6, 1)).toBe(false);
  });

  it('counts a value as checked only when that lab task reports it', () => {
    expect(backedBy(evidence, '14d76f75-d0ca-4e6b-96e5-26088c462514', 30)).toBe(true);
    expect(backedBy(evidence, '14d76f75', 20)).toBe(true);
    // The right number from another task, a wrong number, a task too short to name one.
    expect(backedBy(evidence, '14d76f75', 326.1)).toBe(false);
    expect(backedBy(evidence, '14d76f75', 31)).toBe(false);
    expect(backedBy(evidence, '14d7', 30)).toBe(false);
  });

  it('says who shared what, from which task, and what moved since you last shared', () => {
    const lines = sheetLines(
      [
        {
          key: 'board_width_mm',
          value: 30,
          unit: 'mm',
          note: '',
          botId: 'v',
          taskId: '14d76f75-x',
          checked: true,
          version: 1,
          updatedAt: '2026-12-09T10:00:00.000Z',
        },
        {
          key: 'tallest_part_mm',
          value: 6.2,
          unit: 'mm',
          note: 'JST PH',
          botId: 'v',
          taskId: null,
          checked: false,
          version: 2,
          updatedAt: '2026-12-09T10:05:00.000Z',
        },
      ],
      () => 'Volta',
      '2026-12-09T10:01:00.000Z',
    );
    expect(lines[0]).toBe('- board_width_mm = 30 mm (Volta, checked, lab task 14d76f75)');
    expect(lines[1]).toContain('claimed, no lab task, v2');
    expect(lines[1]).toContain('CHANGED since you last shared');
  });
});

describe('team sheet (database)', () => {
  let pool: pg.Pool;
  let sheet: TeamSheet;
  beforeAll(async () => {
    await resetTestDatabase();
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    await migrate(pool);
    sheet = new TeamSheet({ pool, evidence: async () => evidence });
  }, 60_000);
  afterAll(async () => {
    await pool.end();
  });
  const names = (id: string) => ({ v: 'Volta', t: 'Tessa' })[id] ?? id;

  it('marks values from a checked lab result, counts up a moved value, and keeps one per key', async () => {
    const put = await sheet.share(
      'room',
      'v',
      [
        { key: 'board_width_mm', value: 30, unit: 'mm' },
        { key: 'board_height_mm', value: 21, unit: 'mm' },
      ],
      '14d76f75',
    );
    expect(put.map((e) => [e.key, e.checked, e.version])).toEqual([
      ['board_height_mm', false, 1],
      ['board_width_mm', true, 1],
    ]);
    // The same value again does not count as a change; a new one does.
    await sheet.share('room', 'v', [{ key: 'board_width_mm', value: 30 }], '14d76f75');
    await sheet.share('room', 'v', [{ key: 'board_height_mm', value: 20 }], '14d76f75');
    const all = await sheet.list('room');
    expect(all.map((e) => [e.key, e.value, e.checked, e.version])).toEqual([
      ['board_height_mm', 20, true, 2],
      ['board_width_mm', 30, true, 1],
    ]);
    expect(await sheet.list('other room')).toEqual([]);
  });

  it('tells a teammate through its tools what is on the sheet and what is only claimed', async () => {
    const shared = await sheetTool(sheet, { chatId: 'room', botId: 't', names }, 'share_values', {
      values: [{ key: 'lid_wall_mm', value: 1.5, unit: 'mm' }],
    });
    expect(shared?.text).toContain('Claimed only');
    const wrong = await sheetTool(sheet, { chatId: 'room', botId: 't', names }, 'share_values', {
      values: [{ key: 'bad key!', value: 1 }],
    });
    expect(wrong?.isError).toBe(true);
    const read = await sheetTool(sheet, { chatId: 'room', botId: 't', names }, 'read_sheet', {});
    expect(read?.text).toContain('board_width_mm = 30 mm (Volta, checked, lab task 14d76f75)');
    expect(read?.text).toContain('lid_wall_mm = 1.5 mm (Tessa, claimed, no lab task)');
    expect(await sheetTool(sheet, { chatId: 'room', botId: 't', names }, 'other', {})).toBe(
      undefined,
    );
  });
});
