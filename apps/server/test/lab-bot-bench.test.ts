import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BotView } from '@reality/schemas';
import { buildApp } from '../src/app.ts';
import type { AgentMessage, AgentModel, Block, TurnResult } from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import { reported, whyNot } from '../src/lab/bench-runs.ts';
import type { BenchAnswer, ExperimentRun } from '../src/lab/experiment.ts';
import type { MissionView } from '../src/missions/missions.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

const SUMMARY = {
  leader: 'long',
  clear_lead: true,
  independent: true,
  disagreements: [],
  off_theory: [],
  checks_passed: 12,
  checks_failed: 0,
  variants: [
    { name: 'long', value: 4.0128, err: 0.001, status: 'right for the model' },
    { name: 'short', value: 2.0064, err: 0.001, status: 'right for the model' },
  ],
};
const runOf = (summary: Record<string, unknown>): ExperimentRun => ({
  id: randomUUID(),
  title: 'How long a pendulum takes',
  question: 'Which pendulum swings slowest?',
  recipe: 'x',
  createdAt: new Date().toISOString(),
  files: [],
  summary,
});

const DRAFT = {
  verdict: 'ready',
  why: '',
  same_as: '',
  title: 'How long a pendulum takes',
  field: 'mechanics',
  about: 'The time of one full swing, without air.',
  quantity: 'period_s',
  unit: 's',
  asks: 'the time of one full small swing of a point mass on a massless rod, without friction',
  measures: 'time of one swing',
  best: 'max',
  hypothesis: 'Four times the length takes twice as long',
  variant_label: 'pendulum',
  inputs: [
    { key: 'length_m', label: 'length', type: 'number', unit: 'm', meaning: 'pivot to mass' },
    { key: 'g_m_s2', label: 'gravity', type: 'number', unit: 'm/s²', meaning: 'free fall' },
  ],
  variants: [
    { name: 'short', values: ['1', '9.81'] },
    { name: 'long', values: ['4', '9.81'] },
  ],
  formula: {
    expression: '2*pi*sqrt(length_m/g_m_s2)',
    source: 'Huygens, Horologium Oscillatorium',
    assumptions: 'small swings',
    covers_variants: true,
    off_pct: 1,
  },
  proofs: ['0.5', '2', '9'].map((l) => ({
    name: `${l} m`,
    values: [l, '9.81'],
    measured: false,
    expect: 0,
    source: '',
    url: '',
    quote: '',
  })),
  tolerance_pct: 2,
};

describe('what counts of a run a bot made', () => {
  it('needs two programs, every check, and nothing that disagrees', () => {
    expect(whyNot(SUMMARY)).toBe('');
    expect(whyNot({ ...SUMMARY, independent: false })).toContain('one program only');
    expect(whyNot({ ...SUMMARY, checks_failed: 1 })).toContain('1 of its checks failed');
    expect(whyNot({ ...SUMMARY, off_theory: ['long'] })).toContain('long');
    expect(whyNot({})).toContain('nothing');
  });

  it('takes the value from the bench, never from the bot, and minds the unit in a name', () => {
    const run = runOf(SUMMARY);
    expect(reported({ period_s: 'long' }, run, 's')).toEqual({ values: { period_s: 4.0128 } });
    expect(reported(undefined, run, 's')).toEqual({ values: {} });
    expect(reported({ period_s: 9.9 }, run, 's')).toHaveProperty('error');
    expect(reported({ period_ms: 'long' }, run, 's')).toHaveProperty('error');
    // A name without a unit in it promises none.
    expect(reported({ swing_time: 'short' }, run, 's')).toEqual({ values: { swing_time: 2.0064 } });
  });
});

/** A bot that plans the experiment, runs it, and closes the mission. */
class BenchBot implements AgentModel {
  readonly name = 'bench-bot';
  results: string[] = [];
  async turn(req: { messages: AgentMessage[] }): Promise<TurnResult> {
    const said = req.messages.flatMap((m) =>
      m.role === 'user' && Array.isArray(m.content)
        ? m.content.map((r) => JSON.stringify(r.content))
        : [],
    );
    const id = said.join(' ').match(/q-[0-9a-f-]{36}/)?.[0];
    const use = (name: string, input: Record<string, unknown>): Block[] => [
      { type: 'tool_use', id: `t${said.length}`, name, input },
    ];
    let content: Block[] = [{ type: 'text', text: '[PASS]' }];
    if (said.length === 0)
      content = use('plan_experiment', {
        question: 'Which pendulum swings slowest?',
        draft: DRAFT,
      });
    else if (said.length === 1 && id)
      content = use('run_experiment', { experiment: id, report: { period_s: 'long' } });
    else if (said.length === 2) content = use('finish_mission', { summary: 'The long one.' });
    this.results = said.length > this.results.length ? said : this.results;
    return {
      content,
      stop: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end',
      model: this.name,
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }
}

describe('a bot runs an experiment itself (database)', () => {
  let rt: Runtime;
  let app: FastifyInstance;
  let dir: string;
  const model = new BenchBot();
  const asked: unknown[] = [];

  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-botbench-'));
    const config = loadConfig({ AUTH: 'off', DATABASE_URL: TEST_DATABASE_URL, ARTIFACT_DIR: dir });
    rt = await createRuntime(config, {
      planner: new RuleBasedPlanner(),
      analyst: null,
      synthesizer: null,
      log: { error: () => {} },
      chatModel: model,
    });
    app = buildApp(config, rt);
    // The programs themselves are another test's matter: the bench answers as it would.
    rt.bench.shipped = async () => ({});
    rt.bench.runFor = async (_owner, body): Promise<BenchAnswer> => {
      asked.push(body);
      const at = { id: 'a', quantity: '', image_id: '', fitted_to: '', why: '', cases: [] };
      return {
        ok: true,
        run: runOf(SUMMARY),
        gate: [
          { ...at, name: 'Program A', ok: true },
          { ...at, name: 'Program B', ok: true },
          { ...at, name: 'Program C', ok: false, why: 'it missed a known case' },
        ],
      };
    };
  }, 60_000);
  afterAll(async () => {
    await app.close();
    await rt.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('plans it, runs it, shows it in the chat, and the mission counts it', async () => {
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
    const bot = (await post('/api/bots', { name: 'Curie', role: 'researcher' })).json<BotView>();
    const m = (
      await post('/api/missions', {
        goal: 'Find the pendulum that swings slowest',
        botIds: [bot.id],
        criteria: [{ field: 'period_s', min: 3 }],
        maxTasks: 5,
      })
    ).json<MissionView>();
    await rt.chats.engine.idle(m.chatId);

    // The variants as planned, without the bot copying them out.
    expect(asked).toMatchObject([
      {
        variants: [
          { name: 'short', length_m: 1 },
          { name: 'long', length_m: 4 },
        ],
      },
    ]);
    expect(model.results[1]).toContain('Program A and Program B');
    expect(model.results[1]).toContain('counts as a checked result for period_s');
    expect(model.results[1]).toContain('Program C: it missed a known case');

    const cards = (await rt.chats.store.messages(m.chatId)).flatMap((x) =>
      x.card ? [x.card] : [],
    );
    expect(cards.find((c) => c.kind === 'experiment')).toMatchObject({
      leader: 'long',
      programs: ['Program A', 'Program B'],
      problem: '',
    });
    const closed = await rt.missions.get(m.id, null);
    expect(closed).toMatchObject({ status: 'finished', verdict: 'verified', tasksUsed: 1 });

    // What a contract check reads: the bench's verdict and the bench's value.
    const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    const { rows } = await pool.query('SELECT trusted, passed, reported, bot_id FROM bench_runs');
    await pool.end();
    expect(rows).toEqual([
      { trusted: true, passed: 12, reported: { period_s: 4.0128 }, bot_id: bot.id },
    ]);
  }, 60_000);
});
