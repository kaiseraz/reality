import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BotView, ChatState } from '@reality/schemas';
import { buildApp } from '../src/app.ts';
import { withoutPass, withoutPreamble } from '../src/chat/engine.ts';
import type { AgentMessage, AgentModel, Block, TurnResult } from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

/** Plays a script per bot: each call returns the next step of that bot's script. */
class ScriptedModel implements AgentModel {
  readonly name = 'scripted';
  readonly calls: { bot: string; messages: AgentMessage[]; system: string; tools: string[] }[] = [];
  private readonly scripts = new Map<string, ((m: AgentMessage[]) => Block[])[]>();

  script(bot: string, steps: ((m: AgentMessage[]) => Block[])[]) {
    this.scripts.set(bot, [...(this.scripts.get(bot) ?? []), ...steps]);
  }

  async turn(req: {
    system: string;
    volatile?: string | undefined;
    messages: AgentMessage[];
    tools: { name: string }[];
  }): Promise<TurnResult> {
    const bot = /^You are (\S+),/.exec(req.system)?.[1] ?? '?';
    this.calls.push({
      bot,
      messages: req.messages,
      system: req.system + (req.volatile ?? ''),
      tools: req.tools.map((t) => t.name),
    });
    const next = this.scripts.get(bot)?.shift();
    const content = next ? next(req.messages) : [{ type: 'text' as const, text: '[PASS]' }];
    return {
      content: content.filter((b) => b.type !== 'text' || b.text !== '[CUT]'),
      stop: content.some((b) => b.type === 'text' && b.text === '[CUT]')
        ? 'cut'
        : content.some((b) => b.type === 'tool_use')
          ? 'tool_use'
          : 'end',
      model: 'scripted',
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }
}

const say = (text: string) => (): Block[] => [{ type: 'text', text }];
const tool =
  (name: string, input: Record<string, unknown>, text = '') =>
  (): Block[] => [
    ...(text ? [{ type: 'text' as const, text }] : []),
    { type: 'tool_use', id: `t-${name}-${Math.random()}`, name, input },
  ];

const WORKS = {
  results: [
    {
      id: 'W1',
      title: 'Street trees and urban heat',
      publication_year: 2021,
      cited_by_count: 340,
      authorships: [],
      abstract_inverted_index: { Trees: [0], cool: [1], streets: [2] },
    },
  ],
};

describe('what a bot says', () => {
  it('never shows the pass marker to the person', () => {
    expect(withoutPass('Die Antwort steht. Es gibt nichts mehr zu tun — [PASS].')).toBe(
      'Die Antwort steht. Es gibt nichts mehr zu tun',
    );
    expect(withoutPass('[PASS]')).toBe('');
    expect(withoutPass('Plain answer.')).toBe('Plain answer.');
  });

  it('drops the thoughts before an answer, and only those', () => {
    expect(withoutPreamble('I have enough material.\n\nHere is the answer:\n\nDrei Punkte.')).toBe(
      'Drei Punkte.',
    );
    expect(withoutPreamble('Okay, let me sum up.\n\n42 studies found it.')).toBe(
      '42 studies found it.',
    );
    // One paragraph is the answer, however it starts.
    expect(withoutPreamble('I have enough to say: it works.')).toBe(
      'I have enough to say: it works.',
    );
    // A paragraph that says something stays, also when it begins like one.
    expect(withoutPreamble('Here is the result: 42 °C.\n\nMore below.')).toBe(
      'Here is the result: 42 °C.\n\nMore below.',
    );
    expect(withoutPreamble('Die Antwort.\n\nHere’s the rest:\n\nx')).toBe(
      'Die Antwort.\n\nHere’s the rest:\n\nx',
    );
  });
});

describe('chats with bots', () => {
  let runtime: Runtime;
  let rules: Runtime;
  let app: FastifyInstance;
  let rulesApp: FastifyInstance;
  let dir: string;
  let server: Server;
  const model = new ScriptedModel();

  const newBot = async (a: FastifyInstance, name: string, role = 'analyst') =>
    (await a.inject({ method: 'POST', url: '/api/bots', payload: { name, role } })).json<BotView>();
  const settle = async (rt: Runtime, chatId: string) => {
    for (let i = 0; i < 6; i++) {
      await rt.chats.engine.idle(chatId);
      await rt.tasks.settleAll();
      await rt.chats.engine.tick();
      await rt.chats.engine.idle(chatId);
    }
  };

  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(WORKS));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-chat-'));
    const config = loadConfig({
      AUTH: 'off',
      DATABASE_URL: TEST_DATABASE_URL,
      ARTIFACT_DIR: dir,
      OPENALEX_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/works`,
    });
    const common = {
      planner: new RuleBasedPlanner(),
      analyst: null,
      synthesizer: null,
      log: { error: () => {} },
    };
    runtime = await createRuntime(config, { ...common, chatModel: model });
    rules = await createRuntime(config, { ...common, chatModel: null });
    app = buildApp(config, runtime);
    rulesApp = buildApp(config, rules);
  }, 60_000);
  afterAll(async () => {
    await app.close();
    await rulesApp.close();
    await runtime.close();
    await rules.close();
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true });
  });

  it('a bot searches, answers, and numbers without a source are marked', async () => {
    const mila = await newBot(app, 'Mila');
    model.script('Mila', [
      tool('search_literature', { query: 'street trees heat' }),
      say('The most cited study has 340 citations; trees cut street heat by 9.5 degrees.'),
    ]);
    const chat = (await app.inject({ url: `/api/bots/${mila.id}/chat` })).json<ChatState>();
    expect(chat).toMatchObject({ kind: 'dm', botIds: [mila.id], engine: 'model' });
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: 'What does research say about street trees?' },
    });
    await settle(runtime, chat.id);
    const state = (await app.inject({ url: `/api/chats/${chat.id}` })).json<ChatState>();
    const roles = state.messages.map((m) => m.role);
    expect(roles).toEqual(['user', 'action', 'card', 'bot']);
    expect(state.messages[2]?.card).toMatchObject({
      kind: 'sources',
      items: [{ ref: 'S1', citedBy: 340 }],
    });
    // 340 comes from the search result; 9.5 comes from nowhere.
    expect(state.messages[3]?.card).toEqual({ kind: 'unbacked', numbers: ['9.5'] });
    expect(state.presence[mila.id]?.state).toBe('idle');
    // The bot saw the user's message in its prompt.
    expect(JSON.stringify(model.calls[0]?.messages)).toContain('What does research say');
  });

  it('numbers sources through the whole chat, and the person gets the answer without the thoughts before it', async () => {
    const pia = await newBot(app, 'Pia');
    model.script('Pia', [
      tool('search_literature', { query: 'street trees heat' }),
      (messages) => {
        // The second search goes on from the first: its study is S2, also in what the bot reads.
        expect(JSON.stringify(messages)).toContain('[S1]');
        return [
          { type: 'tool_use', id: 't2', name: 'search_literature', input: { query: 'more' } },
        ];
      },
      (messages) => {
        expect(JSON.stringify(messages.at(-1))).toContain('[S2]');
        return [
          {
            type: 'text',
            text: 'I have enough well-cited material for a concise answer.\n\nHere’s the short answer:\n\nBäume kühlen Straßen deutlich [S1, S2].',
          },
        ];
      },
    ]);
    const chat = (await app.inject({ url: `/api/bots/${pia.id}/chat` })).json<ChatState>();
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: 'Was sagt die Forschung zu Stadtbäumen?' },
    });
    await settle(runtime, chat.id);
    const state = (await app.inject({ url: `/api/chats/${chat.id}` })).json<ChatState>();
    const refs = state.messages
      .flatMap((m) => (m.card?.kind === 'sources' ? m.card.items : []))
      .map((i) => i.ref);
    expect(refs).toEqual(['S1', 'S2']);
    expect(state.messages.filter((m) => m.role === 'bot').at(-1)?.text).toBe(
      'Bäume kühlen Straßen deutlich [S1, S2].',
    );
  });

  it('a person can put a file into a chat, and the bot is told of it', async () => {
    const ina = await newBot(app, 'Ina');
    const chat = (await app.inject({ url: `/api/bots/${ina.id}/chat` })).json<ChatState>();
    const upload = await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/files?name=${encodeURIComponent('../My report (1).pdf')}`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('%PDF-1.4 hello'),
    });
    expect(upload.statusCode).toBe(201);
    const card = upload.json<ChatState>().messages.at(-1)?.card;
    expect(card).toMatchObject({ kind: 'file', name: 'My report (1).pdf', fromPerson: true });
    if (card?.kind !== 'file') throw new Error('no file card');
    const got = await app.inject({ url: `/api/files/${card.fileId}?download=1` });
    expect(got.rawPayload.toString()).toBe('%PDF-1.4 hello');

    model.script('Ina', [say('I see the report.')]);
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: 'Can you see it?' },
    });
    await settle(runtime, chat.id);
    const asked = JSON.stringify(model.calls.at(-1)?.messages);
    expect(asked).toContain('The person attached the file');
    expect(asked).toContain('My report (1).pdf');

    const empty = await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/files?name=x`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.alloc(0),
    });
    expect(empty.statusCode).toBeGreaterThanOrEqual(400);
  });

  it('a bot that worked never leaves the person with silence or a remark made on the way', async () => {
    const ivo = await newBot(app, 'Ivo');
    const ask = async (text: string) => {
      const chat = (await app.inject({ url: `/api/bots/${ivo.id}/chat` })).json<ChatState>();
      await app.inject({
        method: 'POST',
        url: `/api/chats/${chat.id}/messages`,
        payload: { text },
      });
      await settle(runtime, chat.id);
      const state = (await app.inject({ url: `/api/chats/${chat.id}` })).json<ChatState>();
      return state.messages.filter((m) => m.role === 'bot').at(-1)?.text;
    };
    // It ended without words: it is asked for them once.
    model.script('Ivo', [
      tool('search_literature', { query: 'street trees' }, 'Now I look at the sources.'),
      say(''),
      say('I found one study on street trees.'),
    ]);
    expect(await ask('What is known?')).toBe('I found one study on street trees.');
    // Words it wrote on the way were never shown: it is told so, so it does not say "see above".
    expect(JSON.stringify(model.calls.at(-1)?.messages)).toContain(
      'They have seen none of your words from this turn',
    );
    // Out of steps: what stands is its report, not "now I look at the next page".
    model.script('Ivo', [
      ...Array.from({ length: 30 }, () =>
        tool('search_literature', { query: 'more trees' }, 'Now I look at the next page.'),
      ),
      say('I got as far as ten searches; the answer is not complete.'),
    ]);
    expect(await ask('And more?')).toBe(
      'I got as far as ten searches; the answer is not complete.',
    );
    // It still has nothing to say: the person is told so.
    model.script('Ivo', [tool('search_literature', { query: 'trees again' }), say(''), say('')]);
    expect(await ask('And again?')).toMatch(/stopped before I had an answer/);
    // Cut off mid-answer: it is told so, and goes again.
    model.script('Ivo', [say('[CUT]'), say('Done in pieces.')]);
    expect(await ask('Write something long.')).toBe('Done in pieces.');
    // Too long again and again: half a call is never kept, or Claude refuses all that follows.
    const half = () => [...say('[CUT]')(), ...tool('search_literature', { query: 'half' })()];
    const before = model.calls.length;
    model.script('Ivo', [half, half, half, half, say('The file is too long to write at once.')]);
    expect(await ask('Write something longer.')).toBe('The file is too long to write at once.');
    expect(JSON.stringify(model.calls.slice(before).map((c) => c.messages))).not.toContain('half');
    // Now and then in a long job is not again and again.
    const work = tool('search_literature', { query: 'whole' });
    model.script('Ivo', [half, half, work, half, half, work, say('Written, in parts.')]);
    expect(await ask('And the next.')).toBe('Written, in parts.');
    // "Now building it" with no call behind it is held to its word.
    model.script('Ivo', [
      say('Now building it.'),
      tool('search_literature', { query: 'built' }),
      say('Built: one more study found.'),
    ]);
    expect(await ask('Build it.')).toBe('Built: one more study found.');
  });

  it('goes on only when everything a bot asked at once is answered', async () => {
    const ida = await newBot(app, 'Ida', 'lead');
    model.script('Ida', [
      tool('ask_user', { question: 'How high?' }),
      tool('ask_user', { question: 'How wide?' }),
      say('Two questions.'),
      say('Now I know both.'),
    ]);
    const chat = (await app.inject({ url: `/api/bots/${ida.id}/chat` })).json<ChatState>();
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: 'Build me a shelf' },
    });
    await settle(runtime, chat.id);
    const read = async () =>
      (await app.inject({ url: `/api/chats/${chat.id}` })).json<ChatState>().messages;
    const asked = (await read()).filter((m) => m.card?.kind === 'question');
    expect(asked).toHaveLength(2);
    const calls = () => model.calls.filter((c) => c.bot === 'Ida').length;
    const before = calls();
    const answer = async (id?: number) => {
      await app.inject({
        method: 'POST',
        url: `/api/chats/${chat.id}/answers/${id}`,
        payload: { answer: '80 cm' },
      });
      await settle(runtime, chat.id);
    };
    await answer(asked[0]?.id);
    expect(calls()).toBe(before);
    await answer(asked[1]?.id);
    expect(calls()).toBe(before + 1);
    expect((await read()).at(-1)?.text).toBe('Now I know both.');
  });

  it('wakes a bot once for results that come close together', async () => {
    const uma = await newBot(app, 'Uma');
    const chat = (await app.inject({ url: `/api/bots/${uma.id}/chat` })).json<ChatState>();
    const engine = runtime.chats.engine as unknown as {
      deps: { gatherMs?: number };
      wakeForResult(c: unknown, botId: string): Promise<void>;
    };
    const { store } = runtime.chats;
    const room = await store.get(chat.id);
    const calls = () => model.calls.filter((c) => c.bot === 'Uma').length;
    const real = store.openRuns.bind(store);
    const run = (status: string, botId = uma.id) => ({
      chatId: chat.id,
      taskId: 't',
      botId,
      reported: null,
      status,
    });
    let open = [run('running')];
    store.openRuns = async () => open;
    engine.deps.gatherMs = 60_000;
    model.script('Uma', [say('One.'), say('Two.'), say('Three.'), say('Four.')]);
    const result = async () => {
      await engine.wakeForResult(room, uma.id);
      await new Promise((r) => setTimeout(r, 100));
      await runtime.chats.engine.idle(chat.id);
    };
    try {
      // Two of three are in: it is left alone. The last one wakes it, once for all.
      await result();
      await result();
      expect(calls()).toBe(0);
      open = [];
      await result();
      expect(calls()).toBe(1);
      // What waits for the person, or is another bot's, holds nothing up.
      open = [run('awaiting_approval'), run('running', 'another')];
      await result();
      expect(calls()).toBe(2);
      // A long one does not keep it from the first result for good.
      engine.deps.gatherMs = 300;
      open = [run('running')];
      await result();
      expect(calls()).toBe(2);
      await new Promise((r) => setTimeout(r, 500));
      await runtime.chats.engine.idle(chat.id);
      expect(calls()).toBe(3);
    } finally {
      store.openRuns = real;
      delete engine.deps.gatherMs;
    }
  });

  it('data questions run as verified Reality tasks and the bot reports the result', async () => {
    const ada = await newBot(app, 'Ada');
    model.script('Ada', [
      tool('analyze_data', { question: 'Which regions drive revenue?', sample: 'sales' }),
      say('Started the analysis, the plan is above for you.'),
      (messages) => {
        // After the run, the verified result is in the transcript the bot sees.
        expect(JSON.stringify(messages)).toContain('Verified result');
        return [{ type: 'text', text: 'Done: see the verified result above.' }];
      },
    ]);
    const chat = (await app.inject({ url: `/api/bots/${ada.id}/chat` })).json<ChatState>();
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: 'Which regions drive revenue?' },
    });
    await settle(runtime, chat.id);
    const state = (await app.inject({ url: `/api/chats/${chat.id}` })).json<ChatState>();
    const plan = state.messages.find((m) => m.card?.kind === 'plan');
    // Autonomous mode: the plan is approved by policy and runs at once; by the
    // time the chat settles, the card reads 'approved' (done), never 'waiting'.
    expect(plan?.card).toMatchObject({ kind: 'plan', status: 'approved' });
    const taskId = (plan?.card as { taskId: string }).taskId;
    expect((await runtime.tasks.get(taskId))?.botId).toBe(ada.id);
    const result = state.messages.find((m) => m.card?.kind === 'result')?.card as {
      status: string;
      verified: { passed: number; total: number };
    };
    expect(result.status).toBe('completed');
    expect(result.verified.total).toBeGreaterThan(0);
    expect(result.verified.passed).toBe(result.verified.total);
    expect(state.messages.at(-1)).toMatchObject({
      role: 'bot',
      text: 'Done: see the verified result above.',
    });
    // Deciding twice is refused.
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/chats/${chat.id}/plans/${taskId}`,
          payload: { approved: true },
        })
      ).statusCode,
    ).toBe(409);
  }, 180_000);

  it('in a group, bots hand work to each other and ask the user', async () => {
    const lena = await newBot(app, 'Lena', 'lead');
    const theo = await newBot(app, 'Theo', 'reviewer');
    model.script('Lena', [
      tool('create_task', { title: 'Review the sources', owner: 'Theo' }),
      say('@Theo can you take the review?'),
    ]);
    model.script('Theo', [
      tool('ask_user', { question: 'Peer-reviewed only?', options: ['Yes', 'No'] }),
      say('One question first.'),
      say('Thanks, peer-reviewed only then.'),
    ]);
    const group = await app.inject({
      method: 'POST',
      url: '/api/chats',
      payload: { title: 'Heat study', botIds: [lena.id, theo.id] },
    });
    expect(group.statusCode).toBe(201);
    const chat = group.json<ChatState>();
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: '@Lena please organise a literature review' },
    });
    await settle(runtime, chat.id);
    let state = (await app.inject({ url: `/api/chats/${chat.id}` })).json<ChatState>();
    expect(state.tasks).toMatchObject([{ id: 1, title: 'Review the sources', ownerBot: theo.id }]);
    const question = state.messages.find((m) => m.card?.kind === 'question');
    expect(question?.card).toMatchObject({ status: 'open', options: ['Yes', 'No'] });
    expect(question?.botId).toBe(theo.id);
    // The person is here: the bot may ask, and is told to ask what is theirs to decide.
    const theoCall = model.calls.find((c) => c.bot === 'Theo');
    expect(theoCall?.tools).toContain('ask_user');
    expect(theoCall?.system).toContain('The person is here');
    expect(theoCall?.system).not.toContain('FULLY AUTONOMOUS');
    expect(state.presence[theo.id]?.state).toBe('waiting');

    const answered = await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/answers/${question?.id}`,
      payload: { answer: 'Yes' },
    });
    expect(answered.statusCode).toBe(200);
    await settle(runtime, chat.id);
    state = (await app.inject({ url: `/api/chats/${chat.id}` })).json<ChatState>();
    expect(state.messages.find((m) => m.id === question?.id)?.card).toMatchObject({
      status: 'answered',
      answer: 'Yes',
    });
    expect(state.messages.at(-1)).toMatchObject({
      botId: theo.id,
      text: 'Thanks, peer-reviewed only then.',
    });
    // A group needs bots the user can use.
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/chats',
          payload: { title: 'x', botIds: [lena.id, '00000000-0000-4000-8000-000000000000'] },
        })
      ).statusCode,
    ).toBe(404);
  }, 120_000);

  it('a group room talks: a teammate gets addressed and answers', async () => {
    const nils = await newBot(app, 'Nils', 'analyst');
    const olivia = await newBot(app, 'Olivia', 'researcher');
    model.script('Nils', [say('The sample is clean. @Olivia can you check the outliers?')]);
    model.script('Olivia', [say('On it: two outliers, both in March.')]);
    const group = await app.inject({
      method: 'POST',
      url: '/api/chats',
      payload: { title: 'Room', botIds: [nils.id, olivia.id] },
    });
    const chat = group.json<ChatState>();
    // No @ in the user's message: the room still talks to each other.
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: 'How does the data look?' },
    });
    await settle(runtime, chat.id);
    const state = (await app.inject({ url: `/api/chats/${chat.id}` })).json<ChatState>();
    const bots = state.messages.filter((m) => m.role === 'bot');
    expect(bots.map((m) => m.botId)).toEqual([nils.id, olivia.id]);
    expect(bots[0]?.text).toContain('@Olivia');
    // The addressed teammate saw the mention in its prompt and answered it.
    const seen = JSON.stringify(model.calls.find((c) => c.bot === 'Olivia')?.messages);
    expect(seen).toContain('@Olivia');
  }, 120_000);

  it('a group answer that mentions nobody still gets one colleague line', async () => {
    const pia = await newBot(app, 'Pia', 'analyst');
    const ruben = await newBot(app, 'Ruben', 'engineer');
    model.script('Pia', [say('Numbers look consistent to me.')]);
    model.script('Ruben', [say('I can double-check the raw files.')]);
    const group = await app.inject({
      method: 'POST',
      url: '/api/chats',
      payload: { title: 'Second room', botIds: [pia.id, ruben.id] },
    });
    const chat = group.json<ChatState>();
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: 'Anything off in the numbers?' },
    });
    await settle(runtime, chat.id);
    const state = (await app.inject({ url: `/api/chats/${chat.id}` })).json<ChatState>();
    const bots = state.messages.filter((m) => m.role === 'bot');
    expect(bots.map((m) => m.botId)).toEqual([pia.id, ruben.id]);
    expect(bots[1]?.text).toBe('I can double-check the raw files.');
  }, 120_000);

  it('without a model, a bot still runs verified analyses and reports them', async () => {
    const noor = await newBot(rulesApp, 'Noor');
    const chat = (await rulesApp.inject({ url: `/api/bots/${noor.id}/chat` })).json<ChatState>();
    expect(chat.engine).toBe('rules');
    await rulesApp.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: 'Which regions drive revenue?', sample: 'sales' },
    });
    await settle(rules, chat.id);
    let state = (await rulesApp.inject({ url: `/api/chats/${chat.id}` })).json<ChatState>();
    expect(state.messages[0]).toMatchObject({ role: 'system' });
    expect(state.messages[0]?.text).toContain('Weekly sales');
    const plan = state.messages.find((m) => m.card?.kind === 'plan')?.card as { taskId: string };
    expect(plan).toBeDefined();
    await rulesApp.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/plans/${plan.taskId}`,
      payload: { approved: true },
    });
    await settle(rules, chat.id);
    state = (await rulesApp.inject({ url: `/api/chats/${chat.id}` })).json<ChatState>();
    const last = state.messages.at(-1);
    expect(last?.role).toBe('bot');
    expect(last?.text).toMatch(/^Done\..*results verified independently\.$/);
  }, 180_000);

  it('after a restart, a bot whose turn was cut off goes on and answers', async () => {
    const bot = await newBot(app, 'Rhea');
    const chat = (await app.inject({ url: `/api/bots/${bot.id}/chat` })).json<ChatState>();
    const store = runtime.chats.store;
    // The state a restart leaves: the person asked, the bot was at work, then nothing.
    await store.add(chat.id, { role: 'user', text: 'Build the board.' });
    await store.add(chat.id, { role: 'action', botId: bot.id, text: 'sets up a simulation' });
    // A chat whose bot waits for the person on purpose is left alone.
    const other = await newBot(app, 'Sol');
    const waiting = (await app.inject({ url: `/api/bots/${other.id}/chat` })).json<ChatState>();
    await store.add(waiting.id, { role: 'user', text: 'Plan it.' });
    await store.add(waiting.id, { role: 'bot', botId: other.id, text: 'Here is the plan.' });

    model.script('Rhea', [say('The board is built; here is what the check found.')]);
    expect(await runtime.chats.engine.resumeTurns()).toBe(1);
    await settle(runtime, chat.id);
    const texts = (await app.inject({ url: `/api/chats/${chat.id}` }))
      .json<ChatState>()
      .messages.map((m) => m.text);
    expect(texts.some((t) => t.startsWith('Reality was restarted during your turn'))).toBe(true);
    expect(texts.at(-1)).toBe('The board is built; here is what the check found.');
    // Woken once: the note ends the cut-off turn, so a second restart finds nothing to resume.
    expect(await runtime.chats.engine.resumeTurns()).toBe(0);
  });

  it('leaves one restart note in a row, however often Reality restarts', async () => {
    const bot = await newBot(app, 'Tove');
    const chat = (await app.inject({ url: `/api/bots/${bot.id}/chat` })).json<ChatState>();
    await runtime.chats.store.add(chat.id, { role: 'user', text: 'Route it.' });
    await runtime.chats.store.add(chat.id, { role: 'action', botId: bot.id, text: 'runs code' });
    // Three restarts before the bot says anything (its turns pass).
    for (let i = 0; i < 3; i++) {
      await runtime.chats.engine.resumeTurns();
      await settle(runtime, chat.id);
    }
    const notes = (await app.inject({ url: `/api/chats/${chat.id}` }))
      .json<ChatState>()
      .messages.filter((m) => m.text.startsWith('Reality was restarted'));
    expect(notes).toHaveLength(1);
  });

  it('a bot that answers a German person in English says it again in German', async () => {
    const bot = await newBot(app, 'Lene');
    const chat = (await app.inject({ url: `/api/bots/${bot.id}/chat` })).json<ChatState>();
    model.script('Lene', [
      say(
        'The board build is still running in the lab, and the checked result comes to this chat when it is done.',
      ),
      say('Die Platine läuft noch, ich warte auf das geprüfte Ergebnis.'),
    ]);
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: 'Wie ist der Stand bei der Platine? Bitte kurz.' },
    });
    await settle(runtime, chat.id);
    const asked = JSON.stringify(model.calls.filter((c) => c.bot === 'Lene').at(-1)?.messages);
    expect(asked).toContain('The person writes German');
    expect(asked).toContain('Write the same message again in German');
    const said = (await app.inject({ url: `/api/chats/${chat.id}` }))
      .json<ChatState>()
      .messages.filter((m) => m.role === 'bot')
      .map((m) => m.text);
    expect(said).toEqual(['Die Platine läuft noch, ich warte auf das geprüfte Ergebnis.']);
  });

  it('the closing line after work goes through the same guards: German, and no false "verified"', async () => {
    const bot = await newBot(app, 'Jule');
    const chat = (await app.inject({ url: `/api/bots/${bot.id}/chat` })).json<ChatState>();
    // Work without words, then the closing line in English: it is asked again, in German.
    model.script('Jule', [
      tool('search_literature', { query: 'Strassenbaeume' }),
      say(''),
      say('I found one study on street trees and the result is in the chat now.'),
      say('Ich habe eine Studie zu Straßenbäumen gefunden.'),
    ]);
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: 'Was weiß man über Straßenbäume und Hitze? Bitte kurz.' },
    });
    await settle(runtime, chat.id);
    const said = (await app.inject({ url: `/api/chats/${chat.id}` }))
      .json<ChatState>()
      .messages.filter((m) => m.role === 'bot')
      .map((m) => m.text);
    expect(said.at(-1)).toBe('Ich habe eine Studie zu Straßenbäumen gefunden.');
  });

  it('a bot does not call a board green whose task has no result yet, whatever it says further down', async () => {
    const bot = await newBot(app, 'Hedda');
    const chat = (await app.inject({ url: `/api/bots/${bot.id}/chat` })).json<ChatState>();
    // A task that runs, started from this chat by the bot.
    const task = await runtime.tasks.create('Board', { start: false });
    await runtime.chats.store.addRun(chat.id, task.id, bot.id);
    const id = task.id.slice(0, 8);
    model.script('Hedda', [
      say(
        `Ja, das Board (${id}) ist grün: 0 DRC-Fehler, alles bestanden. Noch offen ist nur die BOM.`,
      ),
      say(`Nein, das Board (${id}) läuft noch, es gibt noch kein geprüftes Ergebnis.`),
    ]);
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: 'Ist das Board fertig und geprüft?' },
    });
    await settle(runtime, chat.id);
    const asked = JSON.stringify(model.calls.filter((c) => c.bot === 'Hedda').at(-1)?.messages);
    expect(asked).toContain(`Task ${id} has no result yet`);
    const said = (await app.inject({ url: `/api/chats/${chat.id}` }))
      .json<ChatState>()
      .messages.filter((m) => m.role === 'bot')
      .map((m) => m.text);
    expect(said.at(-1)).toBe(
      `Nein, das Board (${id}) läuft noch, es gibt noch kein geprüftes Ergebnis.`,
    );
  });

  it('a bot does not call work verified when the newest lab result failed its check', async () => {
    const bot = await newBot(app, 'Mareike');
    const chat = (await app.inject({ url: `/api/bots/${bot.id}/chat` })).json<ChatState>();
    await runtime.chats.store.add(chat.id, {
      role: 'card',
      botId: bot.id,
      card: {
        kind: 'result',
        taskId: 't-1',
        request: 'BMS board',
        status: 'completed',
        lines: ['Problems: 6 connections open.'],
        verified: { passed: 0, total: 1, review: 0 },
      } as never,
    });
    model.script('Mareike', [
      say('Die Platine ist fertig und verifiziert: 0 DRC-Fehler, alles geroutet.'),
      say('Die Prüfung ist durchgefallen: 6 Verbindungen sind noch offen. Ich route sie neu.'),
    ]);
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: 'Ist die Platine fertig?' },
    });
    await settle(runtime, chat.id);
    const asked = JSON.stringify(model.calls.filter((c) => c.bot === 'Mareike').at(-1)?.messages);
    expect(asked).toContain('did NOT pass its independent check');
    expect(asked).toContain('6 connections open');
    const said = (await app.inject({ url: `/api/chats/${chat.id}` }))
      .json<ChatState>()
      .messages.filter((m) => m.role === 'bot')
      .map((m) => m.text);
    expect(said).toEqual([
      'Die Prüfung ist durchgefallen: 6 Verbindungen sind noch offen. Ich route sie neu.',
    ]);
  });

  it('a reply wakes the teammate who asked, without an @', async () => {
    const ada = await newBot(app, 'Ada');
    const bo = await newBot(app, 'Bo');
    const chat = (
      await app.inject({
        method: 'POST',
        url: '/api/chats',
        payload: { title: 'Datasheet', botIds: [ada.id, bo.id] },
      })
    ).json<ChatState>();
    model.script('Ada', [say('@Bo wo liegt das Datenblatt für den Review?')]);
    model.script('Bo', [say('Es liegt im Projektordner unter tps54331.txt, als Text.')]);
    model.script('Ada', [say('Danke, damit prüfe ich das Regelpaket jetzt Pin für Pin.')]);
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: '@Ada prüf bitte das Regelpaket von Bo.' },
    });
    await settle(runtime, chat.id);
    const said = (await app.inject({ url: `/api/chats/${chat.id}` }))
      .json<ChatState>()
      .messages.filter((m) => m.role === 'bot')
      .map((m) => m.text);
    expect(said).toContain('Es liegt im Projektordner unter tps54331.txt, als Text.');
    // Bo answered Ada without naming her: Ada was woken all the same.
    expect(said.at(-1)).toBe('Danke, damit prüfe ich das Regelpaket jetzt Pin für Pin.');
  });

  it('chats belong to their owner', async () => {
    const authApp = buildApp(
      { ...loadConfig({ DATABASE_URL: TEST_DATABASE_URL }), AUTH: 'on' },
      runtime,
    );
    const a = await runtime.auth.createUser('chat-a@example.test', 'chat-a-test-password', 'admin');
    const b = await runtime.auth.createUser(
      'chat-b@example.test',
      'chat-b-test-password',
      'member',
    );
    const cookie = async (id: string) => ({
      cookie: `reality_session=${await runtime.auth.createSession(id)}`,
    });
    const bot = (
      await authApp.inject({
        method: 'POST',
        url: '/api/bots',
        headers: await cookie(a.id),
        payload: { name: 'Owned', role: 'analyst' },
      })
    ).json<BotView>();
    const chat = (
      await authApp.inject({ url: `/api/bots/${bot.id}/chat`, headers: await cookie(a.id) })
    ).json<ChatState>();
    const asB = await cookie(b.id);
    expect((await authApp.inject({ url: `/api/chats/${chat.id}`, headers: asB })).statusCode).toBe(
      404,
    );
    expect(
      (await authApp.inject({ url: `/api/bots/${bot.id}/chat`, headers: asB })).statusCode,
    ).toBe(404);
    expect(
      (await authApp.inject({ url: '/api/chats', headers: asB })).json<unknown[]>(),
    ).toHaveLength(0);
    await authApp.close();
  });
});
