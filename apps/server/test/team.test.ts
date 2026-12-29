import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TeamMember, type BotView, type ChatState } from '@reality/schemas';
import { buildApp } from '../src/app.ts';
import type { AgentMessage, AgentModel, Block, TurnResult } from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { withResearch } from '../src/team/research.ts';
import { fileCheckCommand } from '../src/team/team.ts';
import { choose } from './choose.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

describe('file check', () => {
  it('leaves a leading ~ for the shell to expand and quotes the rest', () => {
    expect(fileCheckCommand("~/work space/it's.step", 'ASSEMBLY')).toBe(
      `if ! test -s "$HOME"'/work space/it'"'"'s.step'; then echo NO_FILE; false; elif ! grep -qiF -- 'ASSEMBLY' "$HOME"'/work space/it'"'"'s.step'; then echo NO_TEXT; false; fi`,
    );
    expect(fileCheckCommand('/home/gem/a~b')).toBe(
      `if ! test -s '/home/gem/a~b'; then echo NO_FILE; false; fi`,
    );
  });
});

/**
 * Scripted stand-in for the model: the lead puts a team together, one specialist hands in
 * work that its check refuses, the other hands in work for the person to review.
 */
const KIM_EXPERTISE = {
  field: 'aero-engine performance analyst',
  methods: ['Compare by thrust class and bypass ratio, from type certificate data'],
  qualityBar: ['Every reference engine is named with its source'],
  pitfalls: ['Mixing take-off and cruise thrust'],
  sanityChecks: ['Small turbofans give 5–40 kN of take-off thrust'],
  tools: ['EASA type certificate data sheets'],
};
const KIM_REVIEW =
  'Quality bar: every reference engine is named with its source (EASA TCDS for both). Sanity check: both are in the 5–40 kN class. Still weak: cruise figures are estimates.';
const REVIEW_FAULT = 'The cruise thrust of the second engine has no source.';
const KIM_LESSON =
  'Take-off thrust from the type certificate is the only fair basis for comparison.';

class TeamModel implements AgentModel {
  readonly name = 'team-script';
  /** The newest instructions each bot got, by name. */
  readonly systems: Record<string, string> = {};
  kimStep = 0;
  adaStep = 0;
  adaSaw = '';
  reviews = 0;
  async turn(req: {
    system: string;
    volatile?: string | undefined;
    messages: AgentMessage[];
  }): Promise<TurnResult> {
    const seen = JSON.stringify(req.messages);
    const who = /You are (\w+),/.exec(req.system)?.[1] ?? '';
    this.systems[who] = req.system + (req.volatile ?? '');
    const call = (name: string, input: Record<string, unknown>): Block[] => [
      { type: 'tool_use', id: `${who}-${name}`, name, input },
    ];
    let content: Block[];
    if (who === 'Reality') {
      content = !seen.includes('Contracts here:')
        ? call('team_status', {})
        : !seen.includes('Proposed.')
          ? call('propose_team', {
              goal: 'Design a small turbofan and check it against the literature',
              brief: {
                purpose: 'A small turbofan, checked against the literature',
                done: [{ field: 'thrust_kN', min: 1, note: 'it pushes' }],
                limits: ['fits on a bench'],
              },
              members: [
                {
                  name: 'Ada',
                  role: 'engineer',
                  mission: 'Build the CAD model of the engine.',
                  deliverable: 'engine.step on your computer',
                  check: { type: 'command', command: 'grep -q PRODUCT engine.step' },
                  budgetMinutes: 30,
                  domains: ['https://pypi.org/simple', 'localhost'],
                  setup: 'pip install cadquery',
                },
                {
                  name: 'Kim',
                  role: 'researcher',
                  mission: 'Find reference engines of similar size.',
                  deliverable: 'A short comparison',
                  check: { type: 'review' },
                  budgetMinutes: 30,
                  expertise: KIM_EXPERTISE,
                  personality: 'Dry, exact, and allergic to numbers without a source.',
                },
              ],
            })
          : [{ type: 'text', text: '[PASS]' }];
    } else if (who === 'Kim') {
      // Step by step: building before a plan is refused; then the plan; a hand-in without its
      // own review is refused; with it, an independent reviewer finds a fault; after the fix
      // the reviewer passes it and it goes to the person; then the lesson.
      const submit = (extra: Record<string, unknown>) =>
        call('submit_work', { summary: 'Kim is done.', ...extra });
      const steps: Block[][] = [
        submit({}),
        call('note', {
          kind: 'plan',
          text: '1. Pick reference engines (check: TCDS). 2. Compare.',
        }),
        submit({}),
        submit({ selfReview: KIM_REVIEW }),
        submit({ selfReview: KIM_REVIEW }),
        call('record_lesson', { lesson: KIM_LESSON }),
      ];
      content = steps[this.kimStep++] ?? [{ type: 'text', text: '[PASS]' }];
    } else if (who === 'Ada') {
      const steps: Block[][] = [
        call('note', { kind: 'plan', text: '1. Model the engine (check: STEP file opens).' }),
        call('submit_work', { summary: 'Ada is done.' }),
        [choose('cad_model')],
        call('submit_work', { summary: 'Ada is done.' }),
      ];
      this.adaSaw += seen;
      content = steps[this.adaStep++] ?? [{ type: 'text', text: '[PASS]' }];
    } else if (req.system.includes("review a colleague's work")) {
      // The independent senior: a fault the first time it looks.
      this.reviews++;
      content = call('verdict', {
        faults: this.reviews === 1 ? [REVIEW_FAULT] : [],
        checked: ['opened the comparison'],
      });
    } else {
      content = [{ type: 'text', text: '[PASS]' }];
    }
    return {
      content,
      stop: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end',
      model: this.name,
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }
}

describe('the lead hires a team under contracts judged by code (database)', () => {
  let rt: Runtime;
  const model = new TeamModel();
  let app: FastifyInstance;

  beforeAll(async () => {
    await resetTestDatabase();
    // No bot computers here: command checks must then fail, never pass.
    const config = loadConfig({ AUTH: 'off', DATABASE_URL: TEST_DATABASE_URL, COMPUTERS: 'off' });
    rt = await createRuntime(config, {
      planner: new RuleBasedPlanner(),
      analyst: null,
      chatModel: model,
      log: { error: () => {} },
    });
    app = buildApp(config, rt);
  }, 60_000);
  afterAll(async () => {
    await app.close();
    await rt.close();
  });

  const settle = async (chatId: string) => {
    for (let i = 0; i < 6; i++) {
      await rt.chats.engine.idle(chatId);
      await rt.chats.engine.tick();
    }
    await rt.chats.engine.idle(chatId);
  };
  const cards = (s: ChatState, kind: string) =>
    s.messages.filter((m) => m.card?.kind === kind).map((m) => ({ id: m.id, card: m.card }));

  let chatId: string;
  let lead: BotView;

  it('everyone starts with the lead, and the lead cannot be removed', async () => {
    const bots = (await app.inject({ url: '/api/bots' })).json<BotView[]>();
    lead = bots[0] as BotView;
    expect(lead).toMatchObject({ name: 'Reality', isMain: true, role: 'lead', resting: false });
    const del = await app.inject({ method: 'DELETE', url: `/api/bots/${lead.id}` });
    expect(del.statusCode).toBe(409);
  });

  it('proposes a team with a card and waits for the person', async () => {
    const chat = (await app.inject({ url: `/api/bots/${lead.id}/chat` })).json<ChatState>();
    chatId = chat.id;
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chatId}/messages`,
      payload: { text: 'Design a small turbofan and compare it with real engines.' },
    });
    await settle(chatId);
    const state = (await app.inject({ url: `/api/chats/${chatId}` })).json<ChatState>();
    const [team] = cards(state, 'team');
    expect(team?.card).toMatchObject({ kind: 'team', status: 'open' });
    const members = (team?.card as { members: { name: string; domains: string[] }[] }).members;
    expect(members.map((m) => m.name)).toEqual(['Ada', 'Kim']);
    // Domains are cleaned; names leading into this machine are dropped.
    expect(members[0]?.domains).toEqual(['pypi.org']);
    expect(state.kind).toBe('dm');
  });

  it('hiring creates the specialists, contracts and board tasks; code refuses unproven work', async () => {
    let state = (await app.inject({ url: `/api/chats/${chatId}` })).json<ChatState>();
    const [team] = cards(state, 'team');
    const res = await app.inject({
      method: 'POST',
      url: `/api/chats/${chatId}/answers/${team?.id}`,
      payload: { answer: 'Hire' },
    });
    expect(res.statusCode).toBe(200);
    await settle(chatId);
    state = (await app.inject({ url: `/api/chats/${chatId}` })).json<ChatState>();
    expect(state.kind).toBe('group');
    expect(state.botIds).toHaveLength(3);
    // The team lives in this chat by its own id. Opening the lead directly must
    // NOT dump the person (or a new message) back into the old team: it opens a
    // clean direct chat with only the lead.
    const home = (await app.inject({ url: `/api/bots/${lead.id}/chat` })).json<ChatState>();
    expect(home.id).not.toBe(chatId);
    expect(home.kind).toBe('dm');
    expect(home.botIds).toEqual([lead.id]);
    const teamChat = (await app.inject({ url: `/api/chats/${chatId}` })).json<ChatState>();
    expect(teamChat.kind).toBe('group');
    expect(teamChat.botIds).toHaveLength(3);
    expect(state.tasks.map((t) => t.title)).toEqual([
      'engine.step on your computer',
      'A short comparison',
    ]);

    const contracts = await rt.team.forChat(chatId);
    expect(contracts).toHaveLength(2);
    const [ada, kim] = contracts;
    // Ada said she was done; without a computer the check cannot pass.
    expect(ada).toMatchObject({ status: 'active' });
    expect(ada?.evidence).toMatch(/Not yet: no computer/);
    // Kim's work goes to the person.
    expect(kim).toMatchObject({ status: 'review' });
    expect(cards(state, 'contract').map((c) => (c.card as { status: string }).status)).toEqual([
      'active',
      'review',
    ]);
  });

  it('an expert keeps its profile, reviews its own work before handing it in, and is briefed as one', async () => {
    const [ada, kim] = await rt.team.forChat(chatId);
    const kimBot = await rt.bots.get(kim?.botId ?? '');
    const adaBot = await rt.bots.get(ada?.botId ?? '');
    expect(kimBot?.expertise).toMatchObject({ field: 'aero-engine performance analyst' });
    expect(adaBot?.expertise ?? null).toBeNull();
    // Its first hand-in without a self-review was refused; the second carries it to the card.
    const state = (await app.inject({ url: `/api/chats/${chatId}` })).json<ChatState>();
    const kimCard = cards(state, 'contract').find(
      (c) => (c.card as { botName: string }).botName === 'Kim',
    );
    expect((kimCard?.card as { selfReview?: string }).selfReview).toBe(KIM_REVIEW);
    // An independent senior looked once (a review costs model calls: one round unless more are
    // configured). What it caught is on the card, in the specialist's notebook as open work,
    // and stays with it as a lesson; the next hand-in goes on to the person.
    expect((kimCard?.card as { review?: unknown }).review).toEqual({
      round: 1,
      faults: [REVIEW_FAULT],
      passed: false,
    });
    expect(model.reviews).toBe(1);
    const notes = await rt.chats.engine['deps'].notebook?.notes(kim?.botId ?? '', chatId);
    expect(notes?.filter((n) => n.kind === 'plan')).toHaveLength(1);
    expect(notes?.map((n) => n.text)).toContain(`Reviewer: ${REVIEW_FAULT}`);
    // What its tools returned is kept for its next turn, which starts from a fresh conversation.
    expect(notes?.some((n) => n.kind === 'result' && n.text.startsWith('submit_work('))).toBe(true);
    expect((await rt.bots.lessons(kim?.botId ?? '')).map((l) => l.text)).toContain(
      `A reviewer caught this in my work: ${REVIEW_FAULT}`,
    );
    // Briefed as a senior of its field, with its quality bar; the PCB and CAD rules are
    // for engineers, who build.
    const kimSystem = model.systems['Kim'] ?? '';
    expect(kimSystem).toMatch(/^You are Kim, a senior aero-engine performance analyst/);
    expect(kimSystem).toContain('# Your expertise');
    // Its character is its own, beside its expertise; what it is to do stays in its contract.
    expect(kimBot?.persona).toBe('Dry, exact, and allergic to numbers without a source.');
    expect(kimSystem).toMatch(
      /# Personality\s+Dry, exact, and allergic to numbers without a source\./,
    );
    expect(kimSystem).toContain('Every reference engine is named with its source');
    // An engineer hands nothing in before it chose its programs for the job.
    expect(model.adaSaw).toContain('Choose your tools first');
    expect(kimSystem).not.toContain('Choose before you build');
    expect(model.systems['Ada'] ?? '').toContain('Choose before you build');
    // The brief the person confirmed by hiring is what every specialist works towards.
    expect(kimSystem).toContain('# Project brief (agreed with the person)');
    expect(kimSystem).toContain('thrust_kN ≥ 1 (it pushes)');
  });

  it('the person accepts reviewed work; deadlines fail; released bots rest with their record', async () => {
    const state = (await app.inject({ url: `/api/chats/${chatId}` })).json<ChatState>();
    const review = cards(state, 'contract').find(
      (c) => (c.card as { status: string }).status === 'review',
    );
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chatId}/answers/${review?.id}`,
      payload: { answer: 'Accept' },
    });
    await settle(chatId);
    const [ada, kim] = await rt.team.forChat(chatId);
    expect(kim).toMatchObject({ status: 'met', evidence: 'accepted by you' });

    // Ada's budget runs out.
    await rt.team['deps'].pool.query(
      "UPDATE bot_contracts SET deadline = now() - interval '1 minute' WHERE id = $1",
      [ada?.id],
    );
    await rt.chats.engine.tick();
    expect((await rt.team.contract(ada?.id ?? ''))?.status).toBe('failed');

    const chat = await rt.chats.store.get(chatId);
    if (!chat || !ada || !kim) throw new Error('missing');
    await rt.team.release(chat, kim.botId);
    const after = await rt.chats.store.get(chatId);
    expect(after?.botIds).not.toContain(kim.botId);
    const bots = (await app.inject({ url: '/api/bots' })).json<BotView[]>();
    const k = bots.find((b) => b.id === kim.botId);
    const a = bots.find((b) => b.id === ada.botId);
    expect(k).toMatchObject({ resting: true, record: { met: 1, failed: 0 } });
    expect(a).toMatchObject({ resting: false, record: { met: 0, failed: 1 } });
    // Hired specialists get a look that fits their role.
    expect(a).toMatchObject({ figure: 'cube', role: 'engineer' });
  });

  it('what a bot learned goes with it into its next job, in another chat', async () => {
    const [ada, kim] = await rt.team.forChat(chatId);
    if (!ada || !kim) throw new Error('missing');
    // How each job ended is written by code; the lesson by the bot itself.
    const kimDetail = (await app.inject({ url: `/api/bots/${kim.botId}` })).json<{
      lessons: { kind: string; text: string }[];
    }>();
    expect(kimDetail.lessons.map((l) => [l.kind, l.text])).toEqual(
      expect.arrayContaining([
        ['lesson', KIM_LESSON],
        ['outcome', 'Met: A short comparison (accepted by you)'],
      ]),
    );
    expect((await rt.bots.lessons(ada.botId)).map((l) => l.text)).toEqual([
      'Failed: engine.step on your computer (out of time)',
    ]);
    // A new chat with Kim: its turn starts from its record, outcomes and lessons.
    const dm = (await app.inject({ url: `/api/bots/${kim.botId}/chat` })).json<ChatState>();
    expect(dm.id).not.toBe(chatId);
    await app.inject({
      method: 'POST',
      url: `/api/chats/${dm.id}/messages`,
      payload: { text: 'How did the comparison go?' },
    });
    await settle(dm.id);
    const system = model.systems['Kim'] ?? '';
    expect(system).toContain('# What you learned in earlier jobs');
    expect(system).toContain('1 contracts met, 0 failed');
    expect(system).toContain(KIM_LESSON);
    expect(system).toContain('Met: A short comparison (accepted by you)');
    // The same lesson twice teaches nothing.
    await rt.bots.addLesson(kim.botId, 'lesson', `  ${KIM_LESSON.toUpperCase()} `);
    // Two lessons: its own, and what the reviewer had to catch.
    expect((await rt.bots.lessons(kim.botId)).filter((l) => l.kind === 'lesson')).toHaveLength(2);
  });

  it("a teammate builds on another's met work: it waits, then it and the reviewer are handed it", async () => {
    const dm = (await app.inject({ url: `/api/bots/${lead.id}/chat` })).json<ChatState>();
    const chat = await rt.chats.store.get(dm.id);
    if (!chat) throw new Error('no chat');
    const m = (name: string, role: string, after: string[] = []) =>
      TeamMember.parse({
        name,
        role,
        mission: `${name} does its part.`,
        deliverable: `${name}.md`,
        check: { type: 'command', command: `grep -q Result ${name}.md` },
        budgetMinutes: 30,
        after,
      });
    const hired = await rt.team.hire(
      chat,
      lead,
      [m('Lukas', 'engineer'), m('Sam', 'analyst', ['@lukas']), m('Rex', 'reviewer')],
      'A drone',
    );
    const [lukas, sam, rex] = hired;
    if (!lukas || !sam || !rex) throw new Error('missing');
    expect(sam.contract.after).toEqual([lukas.bot.id]);
    expect(lukas.contract.after).toEqual([]);
    expect((await rt.team.waitingOn(sam.contract)).map((w) => w.name)).toEqual([lukas.bot.name]);
    // Before Lukas is done, Sam cannot hand in work built on guesses.
    const early = await rt.team.submit(chat, sam.bot, 'done');
    expect(early.text).toContain(`builds on ${lukas.bot.name}`);
    expect(early.handovers).toEqual([]);
    // Lukas is met: Sam starts on the real result, and the reviewer looks at it.
    const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query("UPDATE bot_contracts SET status = 'met', evidence = 'ok' WHERE id = $1", [
      lukas.contract.id,
    ]);
    await pool.end();
    expect(await rt.team.waitingOn(sam.contract)).toEqual([]);
    const met = await rt.team.contract(lukas.contract.id);
    if (!met) throw new Error('gone');
    const handed = await rt.team.handovers(met, lukas.bot);
    expect(handed.map((h) => h.botId)).toEqual([sam.bot.id, rex.bot.id]);
    expect(handed[0]?.text).toContain(
      `@${sam.bot.name}: ${lukas.bot.name}'s work you build on is met`,
    );
    expect(handed[1]?.text).toContain(`tell @${lukas.bot.name} every fault`);
    // The card says whom it builds on.
    const state = (await app.inject({ url: `/api/chats/${chat.id}` })).json<ChatState>();
    const samCard = state.messages.find(
      (x) => x.card?.kind === 'contract' && x.card.botId === sam.bot.id,
    )?.card;
    expect(samCard).toMatchObject({ after: [lukas.bot.name] });
  });

  it('checks the research of a small job with the finished part, that of a big one by itself', async () => {
    const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    const m = (name: string, role: string, after: string[] = []) =>
      TeamMember.parse({
        name,
        role,
        mission: `${name} does its part.`,
        deliverable: `${name}.md`,
        check: { type: 'command', command: `grep -q Result ${name}.md` },
        budgetMinutes: 30,
        after,
      });
    const handed = async (builders: string[]) => {
      const chat = await rt.chats.store.create(null, 'group', 'A thing', [lead.id]);
      const crew = await rt.team.hire(
        chat,
        lead,
        [
          m('Ines', 'researcher'),
          ...builders.map((b) => m(b, 'engineer', ['Ines'])),
          m('Nils', 'reviewer', builders),
        ],
        'A thing',
      );
      const met = async (i: number) => {
        const { contract, bot } = crew[i]!;
        await pool.query("UPDATE bot_contracts SET status = 'met', evidence = 'ok' WHERE id = $1", [
          contract.id,
        ]);
        return rt.team.handovers((await rt.team.contract(contract.id))!, bot);
      };
      const nils = crew.at(-1)!.bot.id;
      return { met, nils };
    };
    const small = await handed(['Jette']);
    const first = await small.met(0);
    expect(first).toHaveLength(1);
    expect(first[0]?.text).toContain('Nobody else checks the dossier');
    const last = await small.met(1);
    expect(last.map((h) => h.botId)).toEqual([small.nils]);
    expect(last[0]?.text).toContain('The research behind it was not reviewed on its own');
    const big = await handed(['Uwe', 'Olga']);
    const all = await big.met(0);
    expect(all.map((h) => h.botId)).toContain(big.nils);
    expect(all.map((h) => h.text).join()).not.toContain('Nobody else checks');
    await pool.end();
  });

  it('the research before the sketch goes from the fields to the dossier, and then to the lead', async () => {
    const chat = await rt.chats.store.create(null, 'group', 'Research', [lead.id]);
    expect(await rt.team.research(chat.id)).toBe('none');
    const who = (name: string) =>
      TeamMember.parse({
        name,
        role: 'researcher',
        mission: 'Finds out what is known.',
        deliverable: 'What is known',
        check: { type: 'review' },
        budgetMinutes: 30,
      });
    const team = withResearch('A rocket', [who('Nia'), who('Pio')], { beforeSketch: true });
    const [nia, pio] = await rt.team.hire(chat, lead, team, 'A rocket');
    if (!nia || !pio) throw new Error('missing');
    expect(await rt.team.research(chat.id)).toBe('open');
    const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    const end = async (c: { id: string }, status: string) => {
      await pool.query("UPDATE bot_contracts SET status = $2, evidence = 'ok' WHERE id = $1", [
        c.id,
        status,
      ]);
      return (await rt.team.contract(c.id))!;
    };
    const met = await end(nia.contract, 'met');
    // Asked twice in one moment, as when two researchers finish together: told once.
    const both = await Promise.all([
      rt.team.handovers(met, nia.bot),
      rt.team.handovers(met, nia.bot),
    ]);
    const notes = both.flat();
    expect(notes.map((h) => h.botId)).toEqual([pio.bot.id]);
    expect(notes[0]?.text).toContain('sources they did not use');
    const found = await rt.team.handovers(await end(pio.contract, 'met'), pio.bot);
    expect(found.map((h) => h.botId)).toEqual([lead.id]);
    expect(found[0]?.text).toContain('size the thing from its reference designs');
    expect(await rt.team.research(chat.id)).toBe('done');
    await end(pio.contract, 'failed');
    expect(await rt.team.research(chat.id)).toBe('failed');
    await pool.end();
  });

  it('a ready expert starts equipped; one that equips itself in a turn may hand in right after', async () => {
    const dm = (await app.inject({ url: `/api/bots/${lead.id}/chat` })).json<ChatState>();
    const chat = await rt.chats.store.get(dm.id);
    if (!chat) throw new Error('no chat');
    const job = {
      mission: 'Design the board.',
      deliverable: 'pdb.kicad_pcb',
      check: { type: 'command', command: 'python3 check.py' },
      budgetMinutes: 30,
    };
    const [ready, fresh] = await rt.team.hire(
      chat,
      lead,
      [
        TeamMember.parse({ ...job, name: 'Mira', role: 'engineer', expert: 'power_electronics' }),
        TeamMember.parse({ ...job, name: 'Otto', role: 'engineer' }),
      ],
      'A drone',
    );
    if (!ready || !fresh) throw new Error('missing');
    expect((await rt.bots.get(ready.bot.id))?.onboarded).toBe(true);
    expect((await rt.bots.get(fresh.bot.id))?.onboarded).toBe(false);
    // Otto equips itself during a turn: the bot it started the turn with still says not yet.
    expect(await rt.team.onboarded(fresh.bot.id)).toBe(false);
    await rt.bots.markOnboarded(fresh.bot.id);
    expect(await rt.team.onboarded(fresh.bot.id)).toBe(true);
  });

  it('after a restart, wakes the specialists whose work was open, with a note', async () => {
    const open = await rt.team.interrupted();
    expect(open.length).toBeGreaterThan(0);
    // Nobody is woken who waits for a teammate whose work is still open.
    for (const c of open) expect(await rt.team.waitingOn(c)).toEqual([]);
    const chatIds = [...new Set(open.map((c) => c.chatId))];
    const woken = await rt.chats.engine.resumeContracts();
    expect(woken).toBe(open.length);
    for (const id of chatIds) {
      await settle(id);
      const state = (await app.inject({ url: `/api/chats/${id}` })).json<ChatState>();
      expect(state.messages.map((m) => m.text)).toContain(
        'Reality was restarted while you worked. Go on from where your work stands: your notebook, the board and the project folder say what is done.',
      );
    }
  });
});
