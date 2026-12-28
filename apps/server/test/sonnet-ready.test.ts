import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import type { BotView, ChatState } from '@reality/schemas';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import {
  DECLINED,
  SdkAgentModel,
  sendable,
  type AgentMessage,
  type AgentModel,
  type TurnRequest,
  type TurnResult,
} from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import { dollarsOf } from '../src/llm/prices.ts';
import { asModelError } from '../src/llm/structured.ts';
import { ClaudeSearch } from '../src/llm/web-search.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

const SONNET = { provider: 'anthropic' as const, model: 'claude-sonnet-5-6', apiKey: 'k' };

/** A bot's model whose client answers with this, and what it was sent. */
function answering(answer: Record<string, unknown>) {
  const sent: Record<string, unknown>[] = [];
  const model = new SdkAgentModel(SONNET);
  (model as unknown as { client: unknown }).client = {
    messages: {
      create: async (req: Record<string, unknown>) => {
        sent.push(req);
        return { model: SONNET.model, usage: { input_tokens: 1, output_tokens: 1 }, ...answer };
      },
    },
  };
  return { model, sent };
}

describe('a spent month', () => {
  it('is no rate limit to wait out: the call fails at once', () => {
    const limit = (code: string) =>
      asModelError(
        Anthropic.APIError.generate(
          429,
          { type: 'error', error: { type: 'rate_limit_error', details: { error_code: code } } },
          undefined,
          new Headers(),
        ),
        'anthropic',
      );
    expect(limit('enforced_spend_limit_reached')).toMatchObject({ retryable: false });
    expect(limit('ramp_limit_exceeded')).toMatchObject({ retryable: true });
  });
});

describe('a model that thinks before it speaks', () => {
  it('never gets an empty message back, which would fail every later call of the turn', async () => {
    const convo: AgentMessage[] = [
      { role: 'user', content: 'Go' },
      { role: 'assistant', content: [] },
      { role: 'user', content: 'Prove it' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: ' \n' },
          { type: 'tool_use', id: 't', name: 'look', input: {} },
        ],
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: '' }] },
    ];
    const kept = JSON.stringify(convo);
    const out = sendable(convo);
    expect(out[1]?.content).toEqual([{ type: 'text', text: '(no words)' }]);
    expect(out[3]?.content).toEqual([{ type: 'tool_use', id: 't', name: 'look', input: {} }]);
    expect(out[4]).toEqual(convo[4]);
    // What was sent once must be sent the same again, or the cache is lost: nothing is mutated.
    expect(JSON.stringify(convo)).toBe(kept);
    const { model, sent } = answering({ content: [{ type: 'thinking' }], stop_reason: 'end_turn' });
    expect((await model.turn({ system: 's', messages: convo, tools: [] })).content).toEqual([]);
    expect(sent[0]?.messages).toEqual(out);
  });

  it('mends text that was cut through the middle of an emoji: it fails the whole request', () => {
    const cut = 'ready 🚀'.slice(0, -1);
    const out = sendable([
      { role: 'user', content: cut },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 't',
            content: [
              { type: 'text', text: '' },
              { type: 'text', text: cut },
            ],
          },
        ],
      },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/\\ud[89a-f]/i);
    expect(out[1]?.content).toMatchObject([{ content: [{ type: 'text', text: 'ready \ufffd' }] }]);
  });

  it('keeps the tools in the request when only words are wanted: the conversation used them', async () => {
    const tools = [{ name: 'look', description: '', input_schema: {} }];
    const { model, sent } = answering({
      content: [{ type: 'text', text: 'ok' }],
      stop_reason: 'end_turn',
    });
    await model.turn({ system: 's', messages: [], tools, wordsOnly: true });
    await model.turn({ system: 's', messages: [], tools });
    expect(sent[0]).toMatchObject({ tool_choice: { type: 'none' }, tools: [{ name: 'look' }] });
    expect(sent[1]).not.toHaveProperty('tool_choice');
  });

  it('says so when it declines, instead of ending in silence', async () => {
    const { model } = answering({ content: [], stop_reason: 'refusal' });
    const res = await model.turn({ system: 's', messages: [], tools: [] });
    expect(res).toMatchObject({ stop: 'end', content: [{ type: 'text', text: DECLINED }] });
  });
});

describe('the web search that comes with Claude', () => {
  const result = (url: string, title: string) => ({
    type: 'web_search_result',
    url,
    title,
    encrypted_content: 'x',
    page_age: null,
  });
  const found = {
    content: [
      { type: 'server_tool_use', id: 's', name: 'web_search', input: { query: 'q' } },
      {
        type: 'web_search_tool_result',
        tool_use_id: 's',
        content: [
          result('https://blog.example/a', 'A blog'),
          result('https://maker.example/ds.pdf', 'Data sheet'),
          result('javascript:alert(1)', 'No page'),
        ],
      },
      {
        type: 'text',
        text: 'It is 3.66 m wide.',
        citations: [
          {
            type: 'web_search_result_location',
            url: 'https://maker.example/ds.pdf',
            title: 'Data sheet',
            encrypted_index: 'i',
            cited_text: 'Diameter\n 3.66 m',
          },
        ],
      },
    ],
  };
  const client = (reply: () => unknown) => {
    const sent: Record<string, unknown>[] = [];
    return {
      sent,
      client: {
        messages: {
          create: async (req: Record<string, unknown>) => {
            sent.push(req);
            return reply();
          },
        },
      } as unknown as Pick<Anthropic, 'messages'>,
    };
  };

  it('gives the pages with the lines quoted from them, those first, and pays for a query once', async () => {
    const { client: c, sent } = client(() => found);
    const search = new ClaudeSearch(SONNET, c);
    const [a, b] = await Promise.all([search.ask('Falcon 9 size'), search.ask('falcon 9  SIZE')]);
    expect(a).toEqual({
      none: false,
      hits: [
        { url: 'https://maker.example/ds.pdf', title: 'Data sheet', snippet: 'Diameter 3.66 m' },
        { url: 'https://blog.example/a', title: 'A blog', snippet: '' },
      ],
    });
    expect(b).toBe(a);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.tools).toEqual([
      { type: 'web_search_20250305', name: 'web_search', max_uses: 1 },
    ]);
  });

  it('has no answer when the search failed, and is left alone once it is switched off', async () => {
    const failed = client(() => ({
      content: [
        {
          type: 'web_search_tool_result',
          tool_use_id: 's',
          content: { type: 'web_search_tool_result_error', error_code: 'unavailable' },
        },
      ],
    }));
    const search = new ClaudeSearch(SONNET, failed.client);
    expect(await search.ask('x')).toBeNull();
    // Not kept: the next time it may work.
    expect(await search.ask('x')).toBeNull();
    expect(failed.sent).toHaveLength(2);
    const off = client(() => {
      throw new Error('400 web search is not enabled for this organization');
    });
    const closed = new ClaudeSearch(SONNET, off.client);
    expect(await closed.ask('x')).toBeNull();
    expect(await closed.ask('y')).toBeNull();
    expect(off.sent).toHaveLength(1);
  });

  it('is counted: a cent for each search on top of its tokens', () => {
    const tokens = { inputTokens: 1_000_000, outputTokens: 0 };
    expect(dollarsOf('claude-sonnet-5-6', tokens)).toBeCloseTo(2, 9);
    expect(dollarsOf('claude-sonnet-5-6', { ...tokens, webSearches: 3 })).toBeCloseTo(2.03, 9);
  });
});

/** Fails a number of calls, then answers. */
class Flaky implements AgentModel {
  readonly name = 'flaky';
  fails = 0;
  calls = 0;
  async turn(_req: TurnRequest): Promise<TurnResult> {
    this.calls++;
    if (this.fails > 0) {
      this.fails--;
      throw new Error('Claude API error 400: messages.3: something the endpoint did not like');
    }
    return {
      content: [{ type: 'text', text: 'Here I am.' }],
      stop: 'end',
      model: this.name,
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  }
}

describe('one failed call in a chat (database)', () => {
  let rt: Runtime;
  let app: FastifyInstance;
  let dir: string;
  const model = new Flaky();

  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-flaky-'));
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
      turnRetryMs: 1,
      log: { error: () => {} },
    });
    app = buildApp(config, rt);
  }, 60_000);
  afterAll(async () => {
    await app.close();
    await rt.close();
    await rm(dir, { recursive: true, force: true });
  });

  const ask = async (fails: number) => {
    model.fails = fails;
    model.calls = 0;
    const lead = (await app.inject({ url: '/api/bots' }))
      .json<BotView[]>()
      .find((b) => b.isMain) as BotView;
    const chat = (
      await app.inject({
        method: 'POST',
        url: '/api/chats',
        payload: { title: `fails ${fails}`, kind: 'dm', botIds: [lead.id] },
      })
    ).json<{ id: string }>();
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: 'Hello' },
    });
    await rt.chats.engine.idle(chat.id);
    return (await app.inject({ url: `/api/chats/${chat.id}` })).json<ChatState>().messages;
  };

  it('is tried again by itself, and the person gets the answer', async () => {
    const messages = await ask(1);
    expect(messages.some((m) => m.role === 'bot' && m.text === 'Here I am.')).toBe(true);
    expect(model.calls).toBe(2);
  });

  it('stops after three in a row and says so', async () => {
    const messages = await ask(50);
    expect(model.calls).toBe(3);
    expect(messages.some((m) => m.text.includes('Too many errors in a row'))).toBe(true);
  });
});
