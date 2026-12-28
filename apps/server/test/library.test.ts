import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BotView } from '@reality/schemas';
import { lastNumber, Library, numberAppears, passagesOf } from '../src/bots/library.ts';
import type { AgentMessage, AgentModel, Block, TurnResult } from '../src/chat/model.ts';
import { notebookPrompt, openTodos, type Note } from '../src/chat/notebook.ts';
import { faultsInText, reviewWork } from '../src/chat/reviewer.ts';
import type { BotComputers } from '../src/computer/computers.ts';
import { migrate } from '../src/db/migrate.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

const HANDBOOK = `Microstrip lines

The characteristic impedance of a microstrip line depends on the ratio of trace width to
substrate height and on the relative permittivity of the substrate. For FR-4 the relative
permittivity is commonly taken as 4.4 at 1 GHz.

Worked example 3.2

A trace of width 3.0 mm on a 1.6 mm FR-4 substrate has a characteristic impedance of
50.3 ohm. The effective permittivity is 3.33.

${'Losses rise with frequency because of the skin effect and the loss tangent. '.repeat(30)}

Patch antennas

A rectangular patch resonates when its length is close to half a wavelength in the
substrate. For 2.45 GHz on FR-4 the length comes to about 29.1 mm.`;

describe('reading sources and answers', () => {
  it('splits a source into passages at paragraph ends, long walls by length', () => {
    const parts = passagesOf(HANDBOOK);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.every((p) => p.length <= 1400 * 1.5 + 10)).toBe(true);
    expect(parts.join(' ')).toContain('Worked example 3.2');
  });

  it('finds a number in a source however it is written, never inside a longer one', () => {
    expect(numberAppears(50.3, HANDBOOK)).toBe(true);
    expect(numberAppears(29.1, HANDBOOK)).toBe(true);
    expect(numberAppears(1250, 'a span of 1,250 mm')).toBe(true);
    expect(numberAppears(12.5, 'Breite 12,5 mm')).toBe(true);
    expect(numberAppears(0.3, HANDBOOK)).toBe(false);
    expect(numberAppears(50.4, HANDBOOK)).toBe(false);
  });

  it('takes the last number a program printed as its answer', () => {
    expect(lastNumber('step 1 of 3\nZ0 = 50.27 ohm\n')).toBe(50.27);
    expect(lastNumber('1.2e-3')).toBe(0.0012);
    expect(lastNumber('no result')).toBeNull();
  });
});

describe('a notebook carries a job from turn to turn', () => {
  const notes: Note[] = [
    { id: 1, kind: 'plan', text: 'old plan' },
    { id: 2, kind: 'plan', text: '1. size the patch 2. simulate 3. compare' },
    { id: 3, kind: 'todo', text: 'check the feed position' },
    { id: 4, kind: 'todo', text: 'simulate S11' },
    { id: 5, kind: 'done', text: 'Check the feed position' },
    { id: 6, kind: 'finding', text: 'patch length 29.1 mm from [L1.4]' },
    { id: 7, kind: 'result', text: 'computer_run({"command":"python3 s11.py"}) → -18.2 dB' },
  ];
  it('shows the newest plan, what is still open, the findings and what tools returned', () => {
    expect(openTodos(notes).map((n) => n.text)).toEqual(['simulate S11']);
    const p = notebookPrompt(notes);
    expect(p).toContain('1. size the patch');
    expect(p).not.toContain('old plan');
    expect(p).toContain('Still open:\n- simulate S11');
    expect(p).toContain('-18.2 dB');
    expect(notebookPrompt([])).toMatch(/write your plan/i);
  });
});

describe('an expert has a library and proves itself on it (database)', () => {
  let pool: pg.Pool;
  let library: Library;
  const bot = 'b0000000-0000-4000-8000-000000000002';

  beforeAll(async () => {
    await resetTestDatabase();
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    await migrate(pool);
    await pool.query(
      `INSERT INTO bots (id, owner_id, name, role, color, persona, figure)
       VALUES ($1, NULL, 'Nova', 'engineer', '#7a1f35', '', 'cube')`,
      [bot],
    );
    library = new Library(pool);
  });
  afterAll(async () => {
    await pool.end();
  });

  it('takes real sources only, and finds the passage that answers a question', async () => {
    expect(
      await library.study(bot, { title: 'Notes', origin: 'memory', text: 'too short' }),
    ).toMatchObject({ ok: false });
    const out = await library.study(bot, {
      title: 'RF Design Handbook, ch. 3',
      origin: 'https://example.org/rf-handbook',
      text: HANDBOOK,
    });
    expect(out.ok).toBe(true);
    const hit = await library.consult(bot, 'characteristic impedance of a microstrip trace');
    expect(hit[0]?.ref).toMatch(/^L\d+\.\d+$/);
    expect(hit.map((p) => p.text).join(' ')).toContain('50.3 ohm');
    // No passage has all the words: the ones that have some still come.
    expect((await library.consult(bot, 'patch antenna resonance zebra')).length).toBeGreaterThan(0);
    expect(await library.consult(bot, 'zzzz')).toEqual([]);
    // The same origin again replaces the source instead of doubling it.
    await library.study(bot, {
      title: 'RF Design Handbook, ch. 3 (2nd ed.)',
      origin: 'https://example.org/rf-handbook',
      text: HANDBOOK,
    });
    expect((await library.sources(bot)).map((s) => s.title)).toEqual([
      'RF Design Handbook, ch. 3 (2nd ed.)',
    ]);
  });

  it('keeps what was proven and what was missed, the newest per task', async () => {
    const [source] = await library.sources(bot);
    const text = await library.textOf(bot, source?.id ?? 0);
    expect(numberAppears(50.3, text ?? '')).toBe(true);
    const task = 'Z0 of a 3.0 mm trace on 1.6 mm FR-4';
    await library.recordProof(bot, {
      task,
      sourceId: source?.id ?? null,
      expected: 50.3,
      got: 61,
      passed: false,
      detail: 'within 2.0%: no',
    });
    await library.recordProof(bot, {
      task,
      sourceId: source?.id ?? null,
      expected: 50.3,
      got: 50.27,
      passed: true,
      detail: 'within 2.0%: yes',
    });
    expect(await library.proofs(bot)).toMatchObject([{ task, got: 50.27, passed: true }]);
  });

  it("puts a researcher's sources into a teammate's library, once", async () => {
    const mate = 'b0000000-0000-4000-8000-000000000003';
    await pool.query(
      `INSERT INTO bots (id, owner_id, name, role, color, persona, figure)
       VALUES ($1, NULL, 'Ada', 'engineer', '#7a1f35', '', 'cube')`,
      [mate],
    );
    expect(await library.consult(mate, 'characteristic impedance')).toEqual([]);
    expect(await library.share(bot, mate)).toBe(1);
    const hit = await library.consult(mate, 'characteristic impedance of a microstrip trace');
    expect(hit.map((p) => p.text).join(' ')).toContain('50.3 ohm');
    // Shared again, nothing doubles; and a bot shares nothing with itself.
    expect(await library.share(bot, mate)).toBe(0);
    expect(await library.share(mate, mate)).toBe(0);
    expect((await library.sources(mate)).length).toBe(1);
  });
});

describe('an independent senior reviews the work', () => {
  const bot = {
    id: 'b0000000-0000-4000-8000-000000000003',
    name: 'Nova',
    role: 'engineer',
    expertise: {
      field: 'RF engineer for 2.4 GHz antennas',
      methods: [],
      qualityBar: ['S11 below -10 dB across the band'],
      pitfalls: [],
      sanityChecks: [],
      tools: [],
    },
  } as unknown as BotView;
  const input = {
    bot,
    chatId: 'c1',
    mission: 'Design a patch antenna',
    deliverable: 'patch.md',
    check: 'patch.md exists',
    summary: 'Done, S11 is -18 dB.',
    selfReview: 'Checked S11.',
    notes: ['finding: S11 -18.2 dB'],
  };
  const ran: string[] = [];
  const computers = {
    async exec(_b: string, command: string) {
      ran.push(command);
      return { output: 'S11 = -7.9 dB', exitCode: 0, blocked: [] };
    },
    async readFile() {
      return '# Patch\nS11 -18 dB';
    },
  } as unknown as BotComputers;

  /** A reviewer that reruns the number before it judges. */
  class Reviewer implements AgentModel {
    readonly name = 'reviewer-script';
    systems: string[] = [];
    async turn(req: {
      system: string;
      volatile?: string | undefined;
      messages: AgentMessage[];
    }): Promise<TurnResult> {
      this.systems.push(req.system + (req.volatile ?? ''));
      const reran = JSON.stringify(req.messages).includes('-7.9 dB');
      const content: Block[] = reran
        ? [
            {
              type: 'tool_use',
              id: 'v',
              name: 'verdict',
              input: {
                faults: ['S11 is -7.9 dB when rerun, not -18 dB: the band is not matched.'],
                checked: ['reran s11.py'],
              },
            },
          ]
        : [{ type: 'tool_use', id: 'r', name: 'run', input: { command: 'python3 s11.py' } }];
      return {
        content,
        stop: 'tool_use',
        model: this.name,
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    }
  }

  it('starts from nothing, reruns the number on the specialist’s computer, and names the fault', async () => {
    const model = new Reviewer();
    const review = await reviewWork({ model, computers }, input);
    expect(ran).toEqual(['python3 s11.py']);
    expect(review?.faults).toEqual([
      'S11 is -7.9 dB when rerun, not -18 dB: the band is not matched.',
    ]);
    // Briefed as a senior of the field with its quality bar, and with none of the bot's reasoning.
    expect(model.systems[0]).toContain('senior RF engineer for 2.4 GHz antennas');
    expect(model.systems[0]).toContain('S11 below -10 dB across the band');
  });

  it('a review that could not be made is no review: it neither finds nor confirms', async () => {
    const silent: AgentModel = {
      name: 'silent',
      async turn() {
        return {
          content: [{ type: 'text', text: 'Looks fine to me.' }],
          stop: 'end',
          model: 'silent',
          usage: { inputTokens: 0, outputTokens: 0 },
        };
      },
    };
    expect(await reviewWork({ model: silent, computers: null }, input)).toBeNull();
    expect(faultsInText('- FAULT: units are mixed\nFAULT: no source for 4.4')).toEqual([
      'units are mixed',
      'no source for 4.4',
    ]);
  });
});
