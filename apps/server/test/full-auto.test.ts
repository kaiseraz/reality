import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BotView, ChatState } from '@reality/schemas';
import { accountProblem } from '../src/chat/engine.ts';
import { buildApp } from '../src/app.ts';
import type { AgentMessage, AgentModel, Block, TurnResult } from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import { helperCommand, KeepAwake } from '../src/keep-awake.ts';
import type { MissionView } from '../src/missions/missions.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { choose } from './choose.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

/**
 * A lead in a mission nobody watches: it proposes a team whose job only a person could judge
 * (refused: nobody is there), then one with a check code can run. The specialist has nothing
 * to say. `fails` makes the next turns throw, as an overloaded endpoint would.
 */
class NightLead implements AgentModel {
  readonly name = 'night-lead';
  step = 0;
  fails = 0;
  failWith = 'endpoint overloaded';
  seen = '';
  /** The lead's last system prompt, and blocks it sends once before its script. */
  system = '';
  next: Block[] | null = null;
  /** The specialist tries to close the mission on its first turn; what it was told back. */
  specialistCloses = true;
  specialistSeen = '';
  /** The tools the specialist was offered, and its prompt. */
  specialistTools: string[] = [];
  specialistSystem = '';
  async turn(req: {
    system: string;
    volatile?: string | undefined;
    messages: AgentMessage[];
    tools?: { name: string }[];
  }): Promise<TurnResult> {
    if (this.fails > 0) {
      this.fails--;
      throw new Error(this.failWith);
    }
    const who = /^You are (\w+),/.exec(req.system)?.[1] ?? '';
    const member = (check: Record<string, unknown>) => ({
      name: 'Ada',
      role: 'engineer',
      mission: 'Size the bracket.',
      deliverable: 'bracket.md',
      check,
      budgetMinutes: 30,
    });
    const propose = (check: Record<string, unknown>): Block[] => [
      {
        type: 'tool_use',
        id: `p${this.step}`,
        name: 'propose_team',
        input: { goal: 'Size a bracket', members: [member(check)] },
      },
    ];
    let content: Block[] = [{ type: 'text', text: '[PASS]' }];
    if (who === 'Ada') {
      this.specialistSeen += JSON.stringify(req.messages);
      this.specialistTools = (req.tools ?? []).map((t) => t.name);
      this.specialistSystem = req.system + (req.volatile ?? '');
      if (this.specialistCloses) {
        this.specialistCloses = false;
        content = [
          { type: 'tool_use', id: 'fin-ada', name: 'finish_mission', input: { summary: 'Done.' } },
        ];
      }
    }
    if (who === 'Reality') {
      // Everything the lead was ever shown: a later turn starts from a fresh conversation.
      this.seen += JSON.stringify(req.messages);
      this.system = req.system + (req.volatile ?? '');
      const steps: Block[][] = [
        propose({ type: 'review' }),
        propose({ type: 'review', command: 'grep -q Load bracket.md' }),
      ];
      if (this.next) {
        content = this.next;
        this.next = null;
      } else content = steps[this.step++] ?? content;
    }
    return {
      content,
      stop: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end',
      model: this.name,
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  }
}

describe('keeping the computer awake', () => {
  it('knows how on Windows, macOS and Linux, and does nothing where it cannot', () => {
    expect(helperCommand('win32')?.[0]).toBe('powershell.exe');
    expect(helperCommand('win32')?.[1].join(' ')).toContain('SetThreadExecutionState');
    expect(helperCommand('darwin')).toEqual(['caffeinate', ['-i']]);
    expect(helperCommand('linux')?.[0]).toBe('systemd-inhibit');
    expect(helperCommand('aix')).toBeNull();
    // Switching off what is not on is nothing.
    const awake = new KeepAwake();
    awake.set(false);
    expect(awake.on).toBe(false);
  });
});

describe('a mission that runs without the person (database)', () => {
  let rt: Runtime;
  let app: FastifyInstance;
  let dir: string;
  let pool: pg.Pool;
  const model = new NightLead();

  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-fullauto-'));
    const config = loadConfig({
      AUTH: 'off',
      DATABASE_URL: TEST_DATABASE_URL,
      ARTIFACT_DIR: dir,
      COMPUTERS: 'off',
    });
    rt = await createRuntime(config, {
      planner: new RuleBasedPlanner(),
      analyst: null,
      synthesizer: null,
      chatModel: model,
      missionRetryMs: 1,
      log: { error: () => {} },
    });
    app = buildApp(config, rt);
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
  }, 60_000);
  afterAll(async () => {
    await pool.end();
    await app.close();
    await rt.close();
    await rm(dir, { recursive: true, force: true });
  });

  const settle = async (chatId: string) => {
    for (let i = 0; i < 6; i++) {
      await rt.chats.engine.idle(chatId);
      await rt.tasks.settleAll();
      await rt.chats.engine.tick();
    }
    await rt.chats.engine.idle(chatId);
  };
  const journalOf = async (missionId: string) =>
    (
      await pool.query<{ text: string }>(
        'SELECT text FROM mission_journal WHERE mission_id = $1 ORDER BY id',
        [missionId],
      )
    ).rows.map((r) => r.text);
  const lead = async () =>
    (await app.inject({ url: '/api/bots' })).json<BotView[]>().find((b) => b.isMain) as BotView;

  let mission: MissionView;

  it('is fully automatic unless switched off, and its lead hires the team itself', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/missions',
      payload: { goal: 'Size a steel bracket for 2 kN', botIds: [(await lead()).id] },
    });
    mission = res.json<MissionView>();
    expect(mission.fullAuto).toBe(true);
    await settle(mission.chatId);

    // Nobody is there to review: a job only a person could judge is refused, with the reason.
    expect(model.seen).toContain('Nobody is there to review');
    // The second proposal had a command behind its review: it became a check code runs, and
    // the team started without anyone clicking Hire.
    const state = (await app.inject({ url: `/api/chats/${mission.chatId}` })).json<ChatState>();
    const teams = state.messages.flatMap((m) => (m.card?.kind === 'team' ? [m.card] : []));
    expect(teams.map((t) => t.status)).toEqual(['hired']);
    const contracts = await rt.team.forChat(mission.chatId);
    expect(contracts.map((c) => c.check)).toEqual([
      { type: 'command', command: 'grep -q Load bracket.md' },
    ]);
    expect(await journalOf(mission.id)).toContain('The lead hired its team itself (full auto).');
    // The specialist tried to close the mission once it was at work: only the lead closes it.
    expect(model.specialistSeen).toContain('the lead closes it');
    expect((await journalOf(mission.id)).some((j) => j.includes('by Ada'))).toBe(false);
    // A room with a team works from one sheet of numbers.
    expect(model.specialistTools).toEqual(expect.arrayContaining(['share_values', 'read_sheet']));
    expect(model.specialistSystem).toContain('# Team sheet');
    // The person sees the sheet beside the mission, with who shared each value.
    const sheetUrl = `/api/chats/${mission.chatId}/sheet`;
    expect((await app.inject({ url: sheetUrl })).json()).toEqual([]);
    await rt.sheet.share(
      mission.chatId,
      contracts[0]!.botId,
      [{ key: 'load_kN', value: 2, unit: 'kN' }],
      null,
    );
    expect((await app.inject({ url: sheetUrl })).json()).toMatchObject([
      { key: 'load_kN', value: 2, unit: 'kN', by: 'Ada', checked: false },
    ]);
  });

  it('lets the lead decide who works by default, and keeps the lead of a team mission off the work', async () => {
    model.step = 99;
    model.next = [
      choose('ring_resonator'),
      {
        type: 'tool_use',
        id: 'sim1',
        name: 'run_simulation',
        input: { engine: 'ring_resonator', params: {} },
      },
    ];
    const team = (
      await app.inject({
        method: 'POST',
        url: '/api/missions',
        payload: { goal: 'Design a ring filter', botIds: [(await lead()).id], staffing: 'team' },
      })
    ).json<MissionView>();
    expect(team.staffing).toBe('team');
    await settle(team.chatId);
    expect(model.seen).toContain('the work is done by specialists made for it');
    expect(model.system).toContain('You lead this mission: split the goal');

    const decide = (
      await app.inject({
        method: 'POST',
        url: '/api/missions',
        payload: { goal: 'Design a second ring filter', botIds: [(await lead()).id] },
      })
    ).json<MissionView>();
    expect(decide.staffing).toBe('decide');
    await settle(decide.chatId);
    expect(model.system).toContain('decide who does the work');
  }, 90_000);

  it('keeps a mission open while a criterion has no checked result, unless the lead gives up', async () => {
    model.step = 99;
    const start = async (summary: string, giveUp?: boolean) => {
      model.next = [
        {
          type: 'tool_use',
          id: `fin-${summary.length}`,
          name: 'finish_mission',
          input: { summary, ...(giveUp ? { giveUp } : {}) },
        },
      ];
      const m = (
        await app.inject({
          method: 'POST',
          url: '/api/missions',
          payload: {
            goal: 'Find a stiff alloy',
            botIds: [(await lead()).id],
            criteria: [{ field: 'bulk_modulus_GPa', min: 150 }],
          },
        })
      ).json<MissionView>();
      await settle(m.chatId);
      return m;
    };
    // Claimed done with nothing checked: refused, the lead's call does not close it.
    const refused = await journalOf((await start('Done.')).id);
    expect(model.seen).toContain('has no checked result');
    expect(refused.some((j) => j.startsWith('Closed (done) by Reality'))).toBe(false);
    // Giving up in the first third of the time and the tasks: refused, the mission goes on.
    const early = await start('No engine computes this alloy.', true);
    expect(model.seen).toContain('giving up counts once a third of the time or the tasks is spent');
    expect((await journalOf(early.id)).some((j) => j.startsWith('Closed (done)'))).toBe(false);
  });

  it('hires a team for a mission with criteria only when someone ends in a checked lab run', async () => {
    model.step = 99;
    const team = (check: Record<string, unknown>) => [
      {
        type: 'tool_use' as const,
        id: `pt-${String(check.type)}`,
        name: 'propose_team',
        input: {
          goal: 'Optimise water',
          members: [
            {
              name: 'Hanna',
              role: 'engineer',
              mission: 'Optimise water with psi4.',
              deliverable: 'water.json',
              check,
              budgetMinutes: 30,
            },
          ],
        },
      },
    ];
    model.next = team({ type: 'file', path: 'water.json' });
    const m = (
      await app.inject({
        method: 'POST',
        url: '/api/missions',
        payload: {
          goal: 'Optimise water',
          botIds: [(await lead()).id],
          staffing: 'team',
          criteria: [{ field: 'oh_bond_angstrom', target: 0.9463, tolerancePercent: 0.3 }],
        },
      })
    ).json<MissionView>();
    await settle(m.chatId);
    // A file on a computer would be right and count for nothing: refused, nobody is hired.
    expect(model.seen).toContain('no contract here ends in one');
    expect(await journalOf(m.id)).not.toContain('The lead hired its team itself (full auto).');
  });

  /** A fresh mission whose model fails for its first turns; the lead has nothing to propose. */
  const missionWithErrors = async (goal: string, fails: number) => {
    model.step = 99;
    model.fails = fails;
    const res = await app.inject({
      method: 'POST',
      url: '/api/missions',
      payload: { goal, botIds: [(await lead()).id] },
    });
    const m = res.json<MissionView>();
    await settle(m.chatId);
    model.fails = 0;
    return m;
  };

  it('stops at once, not failed, when the account behind the model refuses every call', async () => {
    model.failWith =
      'Claude API error 400: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}';
    const m = await missionWithErrors('Size a bracket on an empty balance', 50);
    model.failWith = 'endpoint overloaded';
    model.fails = 0;
    const closed = await rt.missions.forChat(m.chatId);
    expect(closed?.status).toBe('stopped');
    expect(closed?.summary).toMatch(/credit balance is used up/);
    // One try, not five: retrying an empty balance only turned missions into "failed".
    expect((await journalOf(m.id)).filter((j) => j.includes('hit an error')).length).toBe(0);
  });

  it('knows the errors no retry fixes', () => {
    expect(accountProblem('Your credit balance is too low to access the Anthropic API')).toMatch(
      /credit/,
    );
    expect(accountProblem('Claude API error 401: invalid x-api-key')).toMatch(/API key/);
    expect(accountProblem('Claude API temporarily unavailable: overloaded')).toBeNull();
    expect(
      accountProblem('Claude API error 400: You have reached your specified API usage limits.'),
    ).toMatch(/spending limit/);
    expect(
      accountProblem('Claude API spend limit reached: 429 enforced_spend_limit_reached'),
    ).toMatch(/spending limit/);
  });

  it('waits an error out and tries again instead of stopping until someone writes', async () => {
    const m = await missionWithErrors('Size a bracket through two outages', 2);
    const journal = await journalOf(m.id);
    expect(journal.filter((j) => j.includes('hit an error')).length).toBe(2);
    // Two errors are waited out: the chat is not stopped until someone writes, and when the
    // mission ends later it is not for the errors.
    const state = (await app.inject({ url: `/api/chats/${m.chatId}` })).json<ChatState>();
    expect(state.messages.some((x) => x.text.includes('Write to continue'))).toBe(false);
    expect((await rt.missions.forChat(m.chatId))?.summary ?? '').not.toMatch(/errors in a row/);
  });

  it('a row of errors ends the mission with a report instead of leaving it hanging', async () => {
    const m = await missionWithErrors('Size a bracket while the endpoint is down', 50);
    const closed = await rt.missions.forChat(m.chatId);
    expect(closed?.status).not.toBe('running');
    expect(closed?.reportPageId).toBeTruthy();
    expect(closed?.summary).toMatch(/errors in a row/);
    expect((await journalOf(m.id)).filter((j) => j.includes('hit an error')).length).toBe(5);
  });

  it('goes on after a restart, and a mission that is not automatic still asks before hiring', async () => {
    model.step = 1;
    const res = await app.inject({
      method: 'POST',
      url: '/api/missions',
      payload: {
        goal: 'Size an aluminium bracket for 1 kN',
        botIds: [(await lead()).id],
        fullAuto: false,
      },
    });
    const asking = res.json<MissionView>();
    expect(asking.fullAuto).toBe(false);
    await settle(asking.chatId);
    const state = (await app.inject({ url: `/api/chats/${asking.chatId}` })).json<ChatState>();
    const teams = state.messages.flatMap((m) => (m.card?.kind === 'team' ? [m.card] : []));
    expect(teams.map((t) => t.status)).toEqual(['open']);
    // What waits for the person is on the mission's list for the morning.
    expect((await rt.missions.forChat(asking.chatId))?.openDecisions.join(' ')).toContain(
      'Hire the team for',
    );
    // A restart: the running mission is picked up again and its team is told why.
    expect(await rt.chats.engine.resumeMissions()).toBe(1);
    await settle(asking.chatId);
    const after = (await app.inject({ url: `/api/chats/${asking.chatId}` })).json<ChatState>();
    expect(after.messages.some((m) => m.text.includes('Reality was restarted'))).toBe(true);
  });
});
