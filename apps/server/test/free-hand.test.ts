import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BotView, ChatCard, ChatState } from '@reality/schemas';
import { buildApp } from '../src/app.ts';
import { FREE_QUESTIONS, freeAnswer, installProblem } from '../src/chat/free-hand.ts';
import type { AgentModel, Block, TurnRequest, TurnResult } from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

type Install = Extract<ChatCard, { kind: 'install' }>;
const install = (more: Partial<Install> = {}): Install => ({
  kind: 'install',
  taskId: '00000000-0000-4000-8000-000000000001',
  package: 'pint',
  version: '1.0',
  license: 'BSD',
  summary: 'units',
  wheels: [],
  blocking: [],
  test: 'a test',
  capabilityId: 'pint',
  status: 'waiting',
  ...more,
});

describe('what is answered for the person', () => {
  it('installs what passed its checks and nothing with a known problem', () => {
    expect(freeAnswer(install())?.answer).toBe('Approve');
    for (const bad of [
      { blocking: ['too new'] },
      { warnings: ['CVE-2026-1'] },
      { flags: ['Vulnerability database (OSV) unreachable: known-vulnerability status unknown'] },
    ]) {
      expect(installProblem(install(bad))).toBeTruthy();
      expect(freeAnswer(install(bad))?.answer).toBe('Deny');
      expect(freeAnswer(install(bad))?.told).toContain('Look for another');
    }
  });

  it('leaves keys and questions to the person, and what is decided alone', () => {
    expect(freeAnswer(install({ secrets: [{ name: 'API_KEY' }] }))).toBeNull();
    expect(freeAnswer(install({ status: 'approved' }))).toBeNull();
    expect(
      freeAnswer({ kind: 'question', question: 'How big?', options: [], status: 'open' }),
    ).toBeNull();
  });
});

/** Says what it is told to, one block list per call, then passes. Every call costs $0.20. */
class Scripted implements AgentModel {
  readonly name = 'scripted';
  next: Block[][] = [];
  calls = 0;
  /** Runs while the model thinks, once. */
  during: (() => Promise<unknown>) | null = null;
  system = '';
  seen = '';
  async turn(req: TurnRequest): Promise<TurnResult> {
    this.calls++;
    const during = this.during;
    this.during = null;
    await during?.();
    const lead = req.system.startsWith('You are Reality,');
    if (lead) {
      this.system = req.system;
      this.seen += JSON.stringify(req.messages);
    }
    const content = (lead ? this.next.shift() : undefined) ?? [
      { type: 'text' as const, text: '[PASS]' },
    ];
    return {
      content,
      stop: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end',
      model: 'claude-sonnet-5-6',
      usage: { inputTokens: 100_000, outputTokens: 0 },
    };
  }
}

describe('a chat in which everything is allowed (database)', () => {
  let rt: Runtime;
  let app: FastifyInstance;
  let dir: string;
  let lead: BotView;
  const model = new Scripted();

  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-free-'));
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
      log: { error: () => {} },
    });
    app = buildApp(config, rt);
    lead = (await app.inject({ url: '/api/bots' })).json<BotView[]>().find((b) => b.isMain)!;
  }, 60_000);
  afterAll(async () => {
    await app.close();
    await rt.close();
    await rm(dir, { recursive: true, force: true });
  });

  const newChat = async () =>
    (
      await app.inject({
        method: 'POST',
        url: '/api/chats',
        payload: { title: 'New chat', botIds: [lead.id], kind: 'dm' },
      })
    ).json<ChatState>().id;
  const setFree = (id: string, limitUsd: number | null) =>
    app.inject({ method: 'PUT', url: `/api/chats/${id}/free`, payload: { limitUsd } });
  const state = async (id: string) =>
    (await app.inject({ url: `/api/chats/${id}` })).json<ChatState>();
  const say = async (id: string, text: string) => {
    await app.inject({ method: 'POST', url: `/api/chats/${id}/messages`, payload: { text } });
    await rt.chats.engine.idle(id);
  };
  const use = (name: string, input: Record<string, unknown>): Block[] => [
    { type: 'tool_use', id: `u${Math.random()}`, name, input },
  ];
  const team = use('propose_team', {
    goal: 'Write a note',
    brief: {
      purpose: 'To remember',
      assumptions: ['English'],
      done: [],
    },
    members: [
      {
        name: 'Ada',
        role: 'engineer',
        mission: 'Write the note.',
        deliverable: 'note.md',
        check: { type: 'command', command: 'grep -q Load note.md' },
        budgetMinutes: 30,
      },
    ],
  });
  const access = (id: string) =>
    rt.chats.store.add(id, {
      role: 'card',
      botId: lead.id,
      card: { kind: 'access', domain: 'example.org', reason: 'a datasheet', status: 'open' },
    });

  it('is off at first, and refuses a limit that is none', async () => {
    const id = await newChat();
    expect((await state(id)).free).toBeNull();
    expect((await setFree(id, 0)).statusCode).toBe(400);
    expect((await setFree(id, 5)).json<ChatState>().free).toEqual({ limitUsd: 5, spentUsd: 0 });
    expect((await setFree(id, null)).json<ChatState>().free).toBeNull();
  });

  it('hires at once, where the same team waits for a click otherwise', async () => {
    const asks = await newChat();
    model.next = [team];
    await say(asks, 'Write a note.');
    const card = (s: ChatState) =>
      s.messages.flatMap((m) => (m.card?.kind === 'team' ? m.card : []));
    expect(
      card(await state(asks)).map((c) => c.status),
      model.seen.slice(-1500),
    ).toEqual(['open']);

    const free = await newChat();
    await setFree(free, 50);
    model.next = [team];
    await say(free, 'Write a note.');
    expect(card(await state(free)).map((c) => c.status)).toEqual(['hired']);
    expect((await state(free)).botIds).toHaveLength(2);
    expect(model.system).toContain('# Everything is allowed in this chat');
    // The person did not click, so the chat does not show it as their words.
    const said = (await state(free)).messages.find((m) => m.text.startsWith('Hired Ada'));
    expect(said?.role).toBe('system');
    expect(model.seen).toContain('your team is hired and has started');
    // Work runs: a question now would leave it standing.
    model.next = [use('ask_user', { question: 'Blue or red?' })];
    await say(free, 'How is it going?');
    expect((await state(free)).messages.some((m) => m.card?.kind === 'question')).toBe(false);
  });

  it('answers what already waited when it is switched on, and what comes later', async () => {
    const id = await newChat();
    await access(id);
    await rt.chats.engine.tick();
    const cards = async () =>
      (await state(id)).messages.flatMap((m) => (m.card?.kind === 'access' ? m.card.status : []));
    expect(await cards()).toEqual(['open']);
    await setFree(id, 50);
    expect(await cards()).toEqual(['allowed']);
    await rt.chats.engine.idle(id);
    await access(id);
    await rt.chats.engine.tick();
    expect(await cards()).toEqual(['allowed', 'allowed']);
    await rt.chats.engine.idle(id);
    // The person's Stop is stronger than their standing yes: nothing wakes the bots again.
    await app.inject({ method: 'POST', url: `/api/chats/${id}/stop` });
    await access(id);
    await rt.chats.engine.tick();
    expect(await cards()).toEqual(['allowed', 'allowed', 'open']);
  });

  it('counts from the next step when it is switched on while a bot works', async () => {
    const id = await newChat();
    model.seen = '';
    model.during = () => setFree(id, 50);
    model.next = [team];
    await say(id, 'Write a note.');
    expect(model.seen).toContain('your team is hired and has started');
    expect(model.seen).not.toContain('wait for it');
  });

  it('wakes a bot that stops on an answer as if it still waited for it', async () => {
    const id = await newChat();
    await setFree(id, 50);
    await access(id);
    model.next = [use('team_status', {})];
    const before = model.calls;
    await say(id, 'Go.');
    // The call, the end of its turn, and one more turn; not a turn after that.
    expect(model.calls - before).toBe(3);
  });

  it('lets the lead ask a few things at the start and no more', async () => {
    const id = await newChat();
    await setFree(id, 50);
    model.next = Array.from({ length: FREE_QUESTIONS + 1 }, (_, i) =>
      use('ask_user', { question: `Question ${i}?` }),
    );
    await say(id, 'Build me a bracket.');
    const asked = (await state(id)).messages.filter((m) => m.card?.kind === 'question');
    expect(asked).toHaveLength(FREE_QUESTIONS);
    expect(asked.every((m) => m.card?.kind === 'question' && m.card.status === 'open')).toBe(true);
  });

  it('stops at the limit, says so once, and goes on when it is raised', async () => {
    const id = await newChat();
    // What the chat cost before does not count.
    await say(id, 'Hello');
    await setFree(id, 0.5);
    const work = () => use('create_task', { title: 'A step' });
    model.next = Array.from({ length: 10 }, work);
    const before = model.calls;
    await say(id, 'Work on.');
    // $0.20 a call: the third passes the limit, a fourth is never made.
    expect(model.calls - before).toBe(3);
    const told = async () =>
      (await state(id)).messages.filter((m) => m.text.startsWith('The limit of $0.50')).length;
    expect(await told()).toBe(1);
    expect((await state(id)).free?.spentUsd).toBeCloseTo(0.6);
    await rt.chats.engine.tick();
    expect(model.calls - before).toBe(3);
    model.next = [];
    await setFree(id, 5);
    await rt.chats.engine.idle(id);
    expect(model.calls - before).toBeGreaterThan(3);
    expect(await told()).toBe(1);
  });
});
