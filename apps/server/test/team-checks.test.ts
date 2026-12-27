import { describe, expect, it } from 'vitest';
import type { BotView } from '@reality/schemas';
import type { Chat } from '../src/chat/store.ts';
import type { BotComputers } from '../src/computer/computers.ts';
import { describeCheck, inProjectFolder, weakCheck } from '../src/team/team.ts';
import { EXPERTS } from '../src/team/experts.ts';
import { dependencyProblem, teamTool, type TeamToolDeps } from '../src/team/tools.ts';
import { briefLines, briefPrompt, briefStatus, hiredBrief } from '../src/team/brief.ts';
import { TeamMember } from '@reality/schemas';

/** A brief as a lead writes it after asking the person. */
const BRIEF = {
  purpose: 'Works as the person asked',
  done: [{ field: 'score', min: 1, note: 'it works' }],
};

const lead = { id: 'lead', name: 'Reality', isMain: true } as BotView;
const chat = { id: 'chat-1', ownerId: null } as Chat;
const member = (check: Record<string, unknown>) => ({
  name: 'Cleo',
  role: 'researcher',
  mission: 'Show the enzyme from real data.',
  deliverable: 'The structure on screen',
  check,
  budgetMinutes: 30,
});

describe('every contract has a check that code runs', () => {
  const propose = async (check: Record<string, unknown>, computers: boolean) => {
    const cards: unknown[] = [];
    const deps = {
      team: { roster: async () => [] },
      store: {
        add: async (_c: string, m: { card: unknown }) => void cards.push(m.card),
        messages: async () => [],
        cards: async () => [],
      },
      computers: computers ? ({} as BotComputers) : null,
    } as unknown as TeamToolDeps;
    const out = await teamTool(deps, { chat, bot: lead, team: [lead] }, 'propose_team', {
      brief: BRIEF,
      goal: 'A biofuel turbine',
      members: [member(check)],
    });
    return { out, cards };
  };

  it('refuses a review that code does not check first, where a computer could run one', async () => {
    const { out, cards } = await propose({ type: 'review' }, true);
    expect(out?.isError).toBe(true);
    expect(out?.text).toContain('Cleo');
    expect(cards).toHaveLength(0);
  });

  it('takes a review behind a command, and a plain review where no computer exists', async () => {
    const checked = await propose({ type: 'review', command: 'grep -c ^ATOM 1TCA.pdb' }, true);
    expect(checked.out?.isError).toBeFalsy();
    expect(checked.cards).toHaveLength(1);
    const offline = await propose({ type: 'review' }, false);
    expect(offline.out?.isError).toBeFalsy();
  });

  it('says that code runs first', () => {
    expect(describeCheck({ type: 'review', command: 'pytest' })).toBe(
      '`pytest` exits 0 in the project folder, and then you accept it',
    );
  });
});

describe('a check must test the work, not only find the file', () => {
  it('knows a presence check from a real one', () => {
    for (const command of [
      'test -f ~/workspace/drohne_pdb.kicad_pcb && echo ok',
      'test -s a.md && test -s b.md',
      '[ -f board.kicad_pcb ]',
      'ls ~/workspace/x.step',
      'ls x | wc -c x',
    ]) {
      expect(weakCheck({ type: 'command', command }), command).toMatch(/only looks/);
    }
    expect(weakCheck({ type: 'file', path: 'report.md' })).toMatch(/only looks/);
    expect(weakCheck({ type: 'review', command: 'test -s bracket.md' })).toMatch(/only looks/);
    for (const command of [
      'test -f a.step && grep -q PRODUCT a.step',
      'python3 check_board.py',
      'grep -c ^ATOM 1TCA.pdb',
      'pytest -q',
    ]) {
      expect(weakCheck({ type: 'command', command }), command).toBeNull();
    }
    expect(weakCheck({ type: 'file', path: 'report.md', contains: 'Thrust' })).toBeNull();
    expect(weakCheck({ type: 'task' })).toBeNull();
  });

  const propose = async (members: Record<string, unknown>[]) => {
    const cards: unknown[] = [];
    const deps = {
      team: { roster: async () => [] },
      store: {
        add: async (_c: string, m: { card: unknown }) => void cards.push(m.card),
        messages: async () => [],
        cards: async () => [],
      },
      computers: {} as BotComputers,
    } as unknown as TeamToolDeps;
    const out = await teamTool(deps, { chat, bot: lead, team: [lead] }, 'propose_team', {
      brief: BRIEF,
      goal: 'A drone',
      members,
    });
    return { out, cards };
  };

  it('refuses a team whose checks only find files, and says who', async () => {
    const { out, cards } = await propose([
      member({ type: 'command', command: 'test -f ~/workspace/drohne_pdb.kicad_pcb && echo ok' }),
    ]);
    expect(out?.isError).toBe(true);
    expect(out?.text).toContain('Cleo (it only looks whether the file is there)');
    expect(cards).toHaveLength(0);
  });

  it('takes who builds on whom, within the proposal, without circles', async () => {
    const good = { type: 'command', command: 'python3 check.py' };
    const ok = await propose([
      { ...member(good), name: 'Lukas' },
      { ...member(good), name: 'Sam', after: ['@Lukas'] },
    ]);
    expect(ok.out?.isError).toBeFalsy();
    expect(ok.cards).toHaveLength(1);
    expect(dependencyProblem([{ name: 'A', after: ['a'] }])).toMatch(/own work/);
    expect(dependencyProblem([{ name: 'A', after: ['Zed'] }])).toMatch(/not in this proposal/);
    expect(
      dependencyProblem([
        { name: 'A', after: ['B'] },
        { name: 'B', after: ['C'] },
        { name: 'C', after: ['A'] },
      ]),
    ).toMatch(/circle/);
    const loop = await propose([
      { ...member(good), name: 'A', after: ['B'] },
      { ...member(good), name: 'B', after: ['A'] },
    ]);
    expect(loop.out?.isError).toBe(true);
  });
});

describe('ready deep-tech experts', () => {
  const propose = async (members: Record<string, unknown>[]) => {
    const cards: { members?: Record<string, unknown>[] }[] = [];
    const deps = {
      team: { roster: async () => [] },
      store: {
        add: async (_c: string, m: { card: { members?: Record<string, unknown>[] } }) =>
          void cards.push(m.card),
        messages: async () => [],
        cards: async () => [],
      },
      computers: {} as BotComputers,
    } as unknown as TeamToolDeps;
    const out = await teamTool(deps, { chat, bot: lead, team: [lead] }, 'propose_team', {
      brief: BRIEF,
      goal: 'A drone',
      members,
    });
    return { out, cards };
  };
  const job = {
    mission: 'Design the power board.',
    deliverable: 'pdb.kicad_pcb',
    budgetMinutes: 60,
  };

  it('every expert is a valid teammate whose default check tests the work', () => {
    expect(EXPERTS.map((e) => e.key)).toEqual([
      'power_electronics',
      'embedded_firmware',
      'rf_engineer',
      'mechanical_fem',
      'control_systems',
    ]);
    for (const e of EXPERTS) {
      const m = TeamMember.parse({
        ...job,
        name: e.name,
        role: e.role,
        check: e.check,
        expertise: e.expertise,
        setup: e.setup,
      });
      expect(m.expertise?.field).toBe(e.expertise.field);
      expect(weakCheck(e.check), e.key).toBeNull();
    }
  });

  it('a key brings the field, tools and check; the proposal gives the job', async () => {
    const { out, cards } = await propose([{ ...job, expert: 'power_electronics' }]);
    expect(out?.isError, out?.text).toBeFalsy();
    const m = cards[0]?.members?.at(-1);
    expect(m).toMatchObject({
      name: 'Mira',
      role: 'engineer',
      check: { type: 'task' },
      domains: ['pypi.org'],
      mission: 'Design the power board.',
    });
    expect((m?.expertise as { field: string }).field).toContain('power electronics');
    // Its own check replaces the default, and its own name is kept.
    const own = await propose([
      {
        ...job,
        expert: 'embedded_firmware',
        name: 'Tom',
        check: { type: 'command', command: 'pytest -q' },
      },
    ]);
    expect(own.cards[0]?.members?.at(-1)).toMatchObject({
      name: 'Tom',
      check: { command: 'pytest -q' },
    });
  });

  it('a key that names nothing is dropped, and the specialist is forged for its job', async () => {
    const forged: string[] = [];
    const cards: { members?: Record<string, unknown>[] }[] = [];
    const deps = {
      team: { roster: async () => [], experience: async () => [] },
      store: {
        add: async (_c: string, m: { card: { members?: Record<string, unknown>[] } }) =>
          void cards.push(m.card),
        messages: async () => [],
        cards: async () => [],
      },
      computers: {} as BotComputers,
      forge: {
        forge: async (input: { member: { name: string } }) => {
          forged.push(input.member.name);
          return {
            field: 'power-board designer for 6S drones',
            methods: ['IPC-2152'],
            qualityBar: [],
            pitfalls: [],
            sanityChecks: [],
            tools: [],
          };
        },
      },
    } as unknown as TeamToolDeps;
    const out = await teamTool(deps, { chat, bot: lead, team: [lead] }, 'propose_team', {
      brief: BRIEF,
      goal: 'A drone',
      members: [
        {
          ...job,
          name: 'X',
          role: 'engineer',
          expert: 'wizard',
          check: { type: 'command', command: 'python3 check_board.py' },
        },
      ],
    });
    expect(out?.isError, out?.text).toBeFalsy();
    // The researcher a build team gets is forged for its job too.
    expect(forged).toEqual(['Ines', 'X']);
    const m = cards[0]?.members?.at(-1);
    expect(m?.expert).toBeUndefined();
    expect((m?.expertise as { field: string }).field).toBe('power-board designer for 6S drones');
  });
});

describe('a new proposal', () => {
  it('replaces a team card still open, so there is one Hire button', async () => {
    const set: { id: number; status: unknown }[] = [];
    const deps = {
      team: { roster: async () => [] },
      store: {
        add: async () => undefined,
        messages: async () => [
          { id: 7, card: { kind: 'team', status: 'open', goal: 'half', members: [] } },
          { id: 8, card: { kind: 'team', status: 'hired', goal: 'old', members: [] } },
        ],
        cards: async () => [
          { id: 7, card: { kind: 'team', status: 'open', goal: 'half', members: [] } },
          { id: 8, card: { kind: 'team', status: 'hired', goal: 'old', members: [] } },
        ],
        setCard: async (id: number, card: { status: unknown }) =>
          void set.push({ id, status: card.status }),
      },
      computers: {} as BotComputers,
    } as unknown as TeamToolDeps;
    const out = await teamTool(deps, { chat, bot: lead, team: [lead] }, 'propose_team', {
      brief: BRIEF,
      goal: 'A drone',
      members: [member({ type: 'command', command: 'python3 check.py' })],
    });
    expect(out?.isError).toBeFalsy();
    expect(set).toEqual([{ id: 7, status: 'declined' }]);
  });
});

describe('handing in', () => {
  const submit = async (equippedNow: boolean) => {
    let submitted = false;
    const deps = {
      team: {
        onboarded: async () => equippedNow,
        submit: async () => {
          submitted = true;
          return { text: 'Contract met.', handovers: [] };
        },
      },
      store: { add: async () => undefined },
      computers: null,
    } as unknown as TeamToolDeps;
    // The bot as the turn began: not yet equipped.
    const bot = { id: 'b1', name: 'Hanna', isMain: false, onboarded: false } as BotView;
    const out = await teamTool(deps, { chat, bot, team: [lead, bot] }, 'submit_work', {
      summary: 'Board done',
      selfReview: 'Checked.',
    });
    return { out, submitted };
  };

  it('takes the work of a bot that equipped itself during this turn', async () => {
    const { out, submitted } = await submit(true);
    expect(submitted).toBe(true);
    expect(out?.text).toBe('Contract met.');
  });

  it('still sends a bot that is not equipped to equip itself first', async () => {
    const { out, submitted } = await submit(false);
    expect(submitted).toBe(false);
    expect(out?.text).toMatch(/^Equip yourself first/);
  });
});

describe('where a check command runs', () => {
  it("in the chat's project folder, where the team's work is", () => {
    const cmd = inProjectFolder('256ec2a7-585a-46df-858a-6d742dd6a47b', 'python3 test_pins.py');
    expect(cmd).toMatch(
      /^cd '\/home\/gem\/projects\/256ec2a7[^']*' 2>\/dev\/null \|\| cd ~\/workspace/,
    );
    expect(cmd.endsWith('; python3 test_pins.py')).toBe(true);
  });
});

describe('the project brief comes before the team', () => {
  const propose = async (input: Record<string, unknown>, away = false) => {
    const cards: { kind: string; brief?: unknown }[] = [];
    const deps = {
      team: { roster: async () => [] },
      store: {
        add: async (_c: string, m: { card: { kind: string } }) => void cards.push(m.card),
        messages: async () => [],
        cards: async () => [],
      },
      computers: null,
    } as unknown as TeamToolDeps;
    const out = await teamTool(deps, { chat, bot: lead, team: [lead], away }, 'propose_team', {
      goal: 'A rocket that flies well, for a portfolio',
      members: [member({ type: 'command', command: 'python3 check.py' })],
      ...input,
    });
    return { out, cards };
  };

  it('refuses a team without a brief while the person is here, and says to ask first', async () => {
    const { out, cards } = await propose({});
    expect(out?.isError).toBe(true);
    expect(out?.text).toContain('ask_user');
    expect(cards).toEqual([]);
  });

  it('refuses a brief whose "done" no number can meet', async () => {
    const { out } = await propose({
      brief: { purpose: 'Flies well', done: [{ field: 'stability_cal', note: 'stable' }] },
    });
    expect(out?.isError).toBe(true);
    expect(out?.text).toMatch(/min, max or target/);
  });

  it('puts the brief on the team card, where hiring confirms it', async () => {
    const brief = {
      purpose: 'A rocket that flies well, for a portfolio',
      done: [
        { field: 'stability_cal', min: 1, max: 2, note: 'flies stable' },
        { field: 'apogee_m', target: 800, tolerancePercent: 10, note: 'about 800 m high' },
      ],
      limits: ['about 2000 EUR'],
      assumptions: ['a certified solid motor'],
    };
    const { out, cards } = await propose({ brief });
    expect(out?.isError, out?.text).toBeFalsy();
    expect(cards[0]).toMatchObject({ kind: 'team', brief });
  });

  it('takes a job no lab measures by the checks of its contracts, and only such a job', async () => {
    const brief = { purpose: 'Know what the fridge costs', done: [], limits: [], assumptions: [] };
    const job = (check: object) => ({
      brief,
      members: [
        {
          name: 'Nina',
          role: 'analyst',
          mission: 'Work out the cost of a year',
          deliverable: 'cost.csv',
          budgetMinutes: 30,
          check,
        },
      ],
    });
    const sum = await propose(job({ type: 'command', command: 'python3 test_cost.py' }));
    expect(sum.out?.isError, sum.out?.text).toBeFalsy();
    expect(sum.cards[0]).toMatchObject({ kind: 'team', brief });
    expect(briefPrompt(brief)).toContain("every contract's own check passed");
    expect(briefLines(brief, [])).toHaveLength(1);
    const lab = await propose(job({ type: 'task' }));
    expect(lab.out?.isError).toBe(true);
    expect(lab.out?.text).toContain('measured in the lab');
  });

  it('lets a mission (the person away) hire without one: its criteria are the brief', async () => {
    const { out, cards } = await propose({}, true);
    expect(out?.isError, out?.text).toBeFalsy();
    expect(cards[0]?.brief).toBeUndefined();
  });
});

describe('the brief is judged by checked lab results', () => {
  const brief = {
    purpose: 'A rocket that flies well',
    done: [
      { field: 'stability_cal', min: 1, max: 2, note: 'flies stable' },
      { field: 'apogee_m', target: 800, tolerancePercent: 10, note: 'about 800 m' },
      { field: 'descent_m_s', max: 6, note: 'lands softly' },
    ],
    limits: [],
    assumptions: [],
  };
  const evidence = [
    { id: 'B1', stepId: 'task-1/sim', values: { stability_cal: 1.4, apogee_m: 950 } },
  ];

  it('meets, misses and leaves open each criterion by the newest checked value', () => {
    const r = briefStatus(brief, evidence);
    expect(r.map((x) => x.status)).toEqual(['met', 'missed', 'open']);
    expect(r[1]).toMatchObject({ actual: 950, evidenceId: 'B1' });
  });

  it('shows the lead which criteria are met, and the specialists what to report', () => {
    expect(briefLines(brief, evidence)[0]).toContain('1 of 3 met');
    expect(briefLines(brief, evidence)[2]).toContain('apogee_m = 800 ± 10 % (about 800 m): missed');
    expect(briefPrompt(brief)).toContain('descent_m_s ≤ 6 (lands softly)');
  });

  it('is the brief of the hired team, not of a declined proposal', () => {
    const msg = (status: string, purpose: string) =>
      ({
        card: { kind: 'team', status, goal: 'x', members: [], brief: { ...brief, purpose } },
      }) as never;
    expect(hiredBrief([msg('hired', 'first'), msg('declined', 'second')])?.purpose).toBe('first');
    expect(hiredBrief([msg('open', 'only')])).toBeUndefined();
  });
});
