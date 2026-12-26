import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { migrate } from '../src/db/migrate.ts';
import { ChipPackInput, ChipPacks } from '../src/lab/chip-packs.ts';
import { BOARD_FILE_IMAGE } from '../src/lab/pcb-file.ts';
import { LabPresets } from '../src/lab/plan.ts';
import type { StepResult } from '../src/orchestrator/graph.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

const fixture = async () =>
  JSON.parse(await readFile(new URL('./fixtures/buck-tps54331.json', import.meta.url), 'utf8')) as {
    design: { nets: { name: string; pins: string[] }[]; rails: Record<string, number> };
    pack: ChipPackInput;
  };

const hasImage = (() => {
  try {
    execFileSync('docker', ['image', 'inspect', BOARD_FILE_IMAGE], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('a chip rule pack as a bot writes it', () => {
  it('takes pins and rules as data, and refuses a rule on a pin the table lacks or a chip without ground', async () => {
    const { pack } = await fixture();
    expect(ChipPackInput.safeParse(pack).success).toBe(true);
    const wrongPin = ChipPackInput.safeParse({
      ...pack,
      rules: [...pack.rules, { kind: 'cap_to_ground', pin: 'VCC', why: 'a pin it does not have' }],
    });
    expect(wrongPin.success).toBe(false);
    expect(JSON.stringify(wrongPin.error?.issues)).toContain('names pin VCC');
    const noGround = ChipPackInput.safeParse({
      ...pack,
      rules: pack.rules.filter((r) => r.kind !== 'ground'),
    });
    expect(noGround.success).toBe(false);
  });
});

describe('chip rule packs: draft, trial, review, active (database)', () => {
  let pool: pg.Pool;
  let packs: ChipPacks;
  const task = async (id: string, botId: string) => {
    await pool.query(
      `INSERT INTO bots (id, owner_id, name, role, color, persona, figure)
       VALUES ($1, NULL, $1, 'engineer', '#123456', '', 'cube') ON CONFLICT DO NOTHING`,
      [botId],
    );
    return pool.query(
      `INSERT INTO tasks (id, request, status, bot_id) VALUES ($1, 'board', 'queued', $2)`,
      [id, botId],
    );
  };
  beforeAll(async () => {
    await resetTestDatabase();
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    await migrate(pool);
    packs = new ChipPacks(pool);
  });
  afterAll(async () => {
    await pool.end();
  });

  it('a draft judges only its author’s boards, and becomes active after a held trial and another bot’s review', async () => {
    const { pack } = await fixture();
    const draft = await packs.propose(null, 'bot-a', pack);
    expect(draft.status).toBe('draft');
    await task('t-a', 'bot-a');
    await task('t-b', 'bot-b');
    expect((await packs.forTask('t-a')).map((p) => p.part)).toEqual(['TPS54331']);
    expect(await packs.forTask('t-b')).toEqual([]);
    // The author cannot vouch for its own reading of the datasheet.
    const own = await packs.review(draft.id, 'bot-a', true, 'I checked my own pins, all fine.');
    expect(own.ok).toBe(false);
    // Reviewed, but no board has held it yet: still a draft.
    const reviewed = await packs.review(
      draft.id,
      'bot-b',
      true,
      'Pins 1 to 8 and all six rules match the datasheet.',
    );
    expect(reviewed.ok && reviewed.pack.status).toBe('draft');
    // A board that broke its rules is no trial; one that held them is.
    expect((await packs.recordTrial(draft.id, 't-a', false))?.status).toBe('draft');
    expect((await packs.recordTrial(draft.id, 't-a', true))?.status).toBe('active');
    // Active, it judges everyone's boards.
    expect((await packs.forTask('t-b')).map((p) => [p.part, p.status])).toEqual([
      ['TPS54331', 'active'],
    ]);
  });

  it('a job carries the packs Reality holds, never the ones a bot wrote into it', async () => {
    await task('t-c', 'bot-c');
    const presets = new LabPresets(pool);
    await presets.set('t-c', 'board_file', {
      board_kicad: 'a board',
      chip_packs: [
        { id: 'forged', part: 'FAKE1', package: 'SOIC8', pins: {}, rules: [], status: 'active' },
      ],
    });
    const stored = (await presets.get('t-c'))?.params.chip_packs as { part: string }[];
    expect(stored.map((p) => p.part)).toEqual(['TPS54331']);
  });
});

describe.skipIf(!hasImage)('a board judged by a draft pack is its trial (KiCad)', () => {
  let runtime: Runtime;
  let pool: pg.Pool;
  let dir: string;
  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-packs-'));
    runtime = await createRuntime(
      loadConfig({ AUTH: 'off', DATABASE_URL: TEST_DATABASE_URL, ARTIFACT_DIR: dir }),
      { planner: new RuleBasedPlanner(), analyst: null, chatModel: null, log: { error: () => {} } },
    );
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
  }, 60_000);
  afterAll(async () => {
    await pool?.end();
    await runtime?.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('a TPS54331 the check did not know is judged by the bot’s pack on a board from any program, and a held board is its trial', async () => {
    const { design, pack } = await fixture();
    const board = await readFile(
      new URL('./fixtures/buck-tps54331.kicad_pcb', import.meta.url),
      'utf8',
    );
    await pool.query(
      `INSERT INTO bots (id, owner_id, name, role, color, persona, figure)
       VALUES ('bot-p', NULL, 'Petra', 'engineer', '#123456', '', 'cube')`,
    );
    const packs = new ChipPacks(pool);
    const draft = await packs.propose(null, 'bot-p', pack);
    const judge = async (nets: { name: string; pins: string[] }[], file = board) => {
      const t = await runtime.tasks.create('Buck board', { start: false, botId: 'bot-p' });
      await new LabPresets(pool).set(t.id, 'board_file', {
        board_kicad: file,
        nets,
        rails: design.rails,
      });
      await runtime.tasks.start(t.id);
      await runtime.tasks.settled(t.id);
      await runtime.tasks.decide(t.id, { approved: true, by: 'user' }).catch(() => undefined);
      await runtime.tasks.settled(t.id);
      const detail = (await runtime.tasks.get(t.id))!;
      const sim = ((detail.state?.stepResults ?? []) as StepResult[]).find(
        (r) => r.stepId === 'simulate',
      );
      expect(sim?.status, sim?.detail).toBe('done');
      return {
        id: t.id,
        electrical: (
          sim?.summary as {
            electrical: {
              passed: boolean;
              failed: { detail: string }[];
              packs: Record<string, { held: boolean; passed: number }>;
            };
          }
        ).electrical,
      };
    };
    // The low side of the divider goes to the slow-start pin instead: its rule breaks, no trial.
    const wrong = await judge(
      design.nets.map((n) => ({
        ...n,
        pins: n.pins.map((x) => (x === 'R2.1' ? 'C4.1' : x === 'C4.1' ? 'R2.1' : x)),
      })),
    );
    expect(wrong.electrical.passed).toBe(false);
    expect(wrong.electrical.packs[draft.id]?.held).toBe(false);
    expect((await packs.get(draft.id))?.trialTask).toBeNull();
    // The same board as another program would name its footprints: resistors are resistors still.
    const good = await judge(
      design.nets,
      board.replace(/"(Resistor|Capacitor|Inductor)_SMD:[^"]+"/g, '"parts:chip_$1"'),
    );
    expect(good.electrical.failed).toEqual([]);
    expect(good.electrical.passed).toBe(true);
    expect(good.electrical.packs[draft.id]).toMatchObject({ held: true, passed: 6 });
    expect((await packs.get(draft.id))?.trialTask).toBe(good.id);
  }, 600_000);
});
