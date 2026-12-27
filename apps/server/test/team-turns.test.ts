import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BotView, ChatState } from '@reality/schemas';
import { buildApp } from '../src/app.ts';
import type { AgentMessage, AgentModel, Block, TurnResult } from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import { ModelCallError } from '../src/llm/structured.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

type Say = (n: number) => Block[];
const words = (text: string): Block[] => [{ type: 'text', text }];

/** Every bot says what its line in the script makes of its n-th turn; the rest passes. */
class Chatty implements AgentModel {
  readonly name = 'chatty';
  lines: Record<string, Say> = {};
  turns: Record<string, number> = {};
  read: Record<string, string> = {};
  refuses = '';
  async turn(req: { system: string; messages: AgentMessage[] }): Promise<TurnResult> {
    if (this.refuses) throw new ModelCallError(this.refuses, false);
    const who = /You are (\w+),/.exec(req.system)?.[1] ?? '';
    let content = words('[PASS]');
    if (req.messages.length === 1 || who === 'Reality') {
      if (req.messages.length === 1) this.turns[who] = (this.turns[who] ?? 0) + 1;
      this.read[who] = String(req.messages[0]?.content);
      if (req.messages.length === 1) content = this.lines[who]?.(this.turns[who] ?? 0) ?? content;
    }
    return {
      content,
      stop: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end',
      model: this.name,
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }
}

const TEAM: Block[] = [
  {
    type: 'tool_use',
    id: 'team',
    name: 'propose_team',
    input: {
      goal: 'Compare two pumps',
      brief: {
        purpose: 'Two pumps compared',
        done: [{ field: 'flow', min: 1, note: 'it pumps' }],
        limits: ['by tonight'],
      },
      members: ['Ada', 'Ben'].map((name) => ({
        name,
        role: 'researcher',
        mission: 'Look one pump up.',
        deliverable: `A note on the pump of ${name}`,
        check: { type: 'review' },
        budgetMinutes: 60,
      })),
    },
  },
];

describe('a team is not left standing (database)', () => {
  let rt: Runtime;
  let app: FastifyInstance;
  const model = new Chatty();
  let lead: BotView;

  beforeAll(async () => {
    await resetTestDatabase();
    const config = loadConfig({ AUTH: 'off', DATABASE_URL: TEST_DATABASE_URL, COMPUTERS: 'off' });
    rt = await createRuntime(config, {
      planner: new RuleBasedPlanner(),
      analyst: null,
      chatModel: model,
      log: { error: () => {} },
    });
    app = buildApp(config, rt);
    lead = (await app.inject({ url: '/api/bots' })).json<BotView[]>().find((b) => b.isMain)!;
  }, 60_000);
  afterAll(async () => {
    await app.close();
    await rt.close();
  });

  const read = async (id: string) =>
    (await app.inject({ url: `/api/chats/${id}` })).json<ChatState>();
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
  const system = (s: ChatState, part: string) =>
    s.messages.filter((m) => m.role === 'system' && m.text.includes(part));
  /** A room with a hired team; the lines of the bots count from here on. */
  const hired = async (lines: Record<string, Say>) => {
    model.turns = {};
    model.lines = { Reality: () => TEAM };
    const { id } = (await app.inject({ url: `/api/bots/${lead.id}/chat` })).json<ChatState>();
    await post(`/api/chats/${id}/messages`, { text: 'Compare two pumps for me.' });
    await rt.chats.engine.idle(id);
    const card = (await read(id)).messages.find((m) => m.card?.kind === 'team');
    model.turns = {};
    model.lines = lines;
    await post(`/api/chats/${id}/answers/${card?.id}`, { answer: 'Hire' });
    await rt.chats.engine.idle(id);
    return id;
  };

  it('asks a specialist that stopped to go on, then tells the lead, and ends there', async () => {
    const id = await hired({
      Ada: () => words('I will look it up now.'),
      Ben: () => words('I will do that next.'),
    });
    const s = await read(id);
    // Its own turn, two more because its contract is open; the lead heard of it no more than twice.
    expect(model.turns.Ada).toBeGreaterThanOrEqual(3);
    expect(model.turns.Ada).toBeLessThanOrEqual(5);
    expect(model.read.Ada).toContain('Your contract is still open');
    const told = system(s, 'stopped before the work was done');
    expect(told.length).toBeGreaterThanOrEqual(1);
    expect(told.length).toBeLessThanOrEqual(3);
    expect(told[0]?.text).toContain('A note on the pump of Ada');
    expect(told[0]?.text).toContain('@Reality');
    expect(system(s, 'Many turns')).toHaveLength(0);
    // The person writes: they are asked again.
    const before = model.turns.Ada ?? 0;
    await post(`/api/chats/${id}/messages`, { text: 'Go on please.' });
    await rt.chats.engine.idle(id);
    expect(model.turns.Ada).toBeGreaterThan(before);
  });

  it('gives a team with open contracts more turns than a chat', async () => {
    const id = await hired({
      Ada: (n) => words(n < 25 ? `@Ben number ${n}` : '[PASS]'),
      Ben: (n) => words(n < 25 ? `@Ada number ${n}` : '[PASS]'),
    });
    expect((model.turns.Ada ?? 0) + (model.turns.Ben ?? 0)).toBeGreaterThan(40);
    expect(system(await read(id), 'Many turns')).toHaveLength(0);
  });

  it('gives a job its time again that only waited: for the person, or for its lab run', async () => {
    const id = await hired({});
    const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    const late = () =>
      pool.query(
        `UPDATE bot_contracts SET deadline = now() - interval '1 minute' WHERE chat_id = $1`,
        [id],
      );
    const [ada, ben] = (await rt.team.forChat(id)).filter((c) => c.status === 'active');
    await late();
    expect(await rt.team.expire(async (c) => (c.id === ada?.id ? 'person' : 'run'))).toEqual([]);
    const now = (await rt.team.forChat(id)).filter((c) => c.status === 'active');
    expect(now).toHaveLength(2);
    expect(now.every((c) => Date.parse(c.deadline) > Date.now() + 9 * 60_000)).toBe(true);
    // A run holds it for a day; the person's answer may take longer.
    await pool.query(
      `UPDATE bot_contracts SET created_at = now() - interval '2 days' WHERE chat_id = $1`,
      [id],
    );
    await late();
    expect(await rt.team.expire(async (c) => (c.id === ada?.id ? 'person' : 'run'))).toEqual([id]);
    const after = await rt.team.forChat(id);
    expect(after.find((c) => c.id === ada?.id)?.status).toBe('active');
    expect(after.find((c) => c.id === ben?.id)?.status).toBe('failed');
    await pool.end();
  });

  it('wakes the lead when the last job is done and nobody told it', async () => {
    let handed = 0;
    const done = async () => {
      for (const c of await rt.team.forChat(id))
        if (c.status === 'active') await rt.team.review(c, true);
    };
    const id = await hired({});
    model.lines = {
      Ada: () => {
        handed++;
        return words('Done and handed in.');
      },
      Reality: () => words('You have two notes, both checked.'),
    };
    await done();
    model.turns = {};
    await post(`/api/chats/${id}/messages`, { text: '@Ada how far are you?' });
    await rt.chats.engine.idle(id);
    // The person wrote after the last job closed: whoever was asked answers, no more.
    expect(handed).toBe(1);
    expect(system(await read(id), 'Every job of the team is done')).toHaveLength(0);

    const next = await hired({});
    model.turns = {};
    model.lines = {
      Ada: () => words('Done and handed in.'),
      Reality: () => words('You have two notes, both checked.'),
    };
    await post(`/api/chats/${next}/messages`, { text: '@Ada go on.' });
    for (const c of await rt.team.forChat(next))
      if (c.status === 'active') await rt.team.review(c, true);
    await rt.chats.engine.idle(next);
    const s = await read(next);
    expect(system(s, 'Every job of the team is done')).toHaveLength(1);
    expect(s.messages.at(-1)?.text).toBe('You have two notes, both checked.');
  });

  it('says an empty balance once and plainly, and goes on when it is filled', async () => {
    const id = await hired({});
    await rt.chats.engine.idle(id);
    model.turns = {};
    model.refuses =
      'Claude API error 400: 400 {"error":{"message":"Your credit balance is too low to access the Anthropic API."}}';
    await post(`/api/chats/${id}/messages`, { text: '@Ada @Ben go on.' });
    await rt.chats.engine.idle(id);
    const s = await read(id);
    expect(system(s, 'credit balance is used up')).toHaveLength(1);
    expect(system(s, 'Claude API error')).toHaveLength(0);
    model.refuses = '';
    model.lines = { Ada: (n) => words(n === 1 ? 'I go on.' : '[PASS]') };
    await post(`/api/chats/${id}/messages`, { text: '@Ada it is filled up.' });
    await rt.chats.engine.idle(id);
    expect((await read(id)).messages.some((m) => m.text === 'I go on.')).toBe(true);
  });

  it('goes on after the break when the person writes', async () => {
    const id = await hired({});
    for (const c of await rt.team.forChat(id))
      if (c.status === 'active') await rt.team.review(c, true);
    model.turns = {};
    model.lines = {
      Ada: (n) => words(`@Ben and ${n}`),
      Ben: (n) => words(`@Ada and ${n}`),
    };
    await post(`/api/chats/${id}/messages`, { text: '@Ada talk to Ben.' });
    await rt.chats.engine.idle(id);
    const first = model.turns.Ada ?? 0;
    expect(first).toBeGreaterThan(8);
    expect(system(await read(id), 'Many turns')).toHaveLength(1);
    await post(`/api/chats/${id}/messages`, { text: '@Ada go on.' });
    await rt.chats.engine.idle(id);
    expect(model.turns.Ada).toBeGreaterThan(first + 8);
    expect(system(await read(id), 'Many turns')).toHaveLength(2);
  });
});
