import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TeamMember, type BotView, type ChatState } from '@reality/schemas';
import { buildApp } from '../src/app.ts';
import type { AgentModel, TurnRequest, TurnResult } from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { DOSSIER_PATH } from '../src/team/research.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

/** A researcher that searches on and on; every call costs $0.20. */
class Curious implements AgentModel {
  readonly name = 'curious';
  steps = 0;
  heard: string[] = [];
  async turn(req: TurnRequest): Promise<TurnResult> {
    const who = /You are (\w+),/.exec(req.system)?.[1];
    const usage = { inputTokens: 100_000, outputTokens: 0 };
    if (who !== 'Kai' || req.wordsOnly || this.steps > 11)
      return {
        content: [{ type: 'text', text: '[PASS]' }],
        stop: 'end',
        model: 'claude-sonnet-5-6',
        usage,
      };
    this.heard.push(JSON.stringify(req.messages.at(-1)));
    this.steps++;
    return {
      content: [
        { type: 'tool_use', id: `u${this.steps}`, name: 'search_web', input: { query: 'servo' } },
      ],
      stop: 'tool_use',
      model: 'claude-sonnet-5-6',
      usage,
    };
  }
}

describe('what looking up may cost of a limit (database)', () => {
  let rt: Runtime;
  let app: FastifyInstance;
  const model = new Curious();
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
  }, 60_000);
  afterAll(async () => {
    await app.close();
    await rt.close();
  });

  it('is said at the start, called in before its end, and then nothing new is opened', async () => {
    const lead = (await app.inject({ url: '/api/bots' })).json<BotView[]>().find((b) => b.isMain)!;
    const chat = await rt.chats.store.create(null, 'group', 'Arm', [lead.id]);
    const [kai] = await rt.team.hire(
      chat,
      lead,
      [
        TeamMember.parse({
          name: 'Kai',
          role: 'researcher',
          mission: 'Find servos.',
          deliverable: `The dossier (${DOSSIER_PATH})`,
          check: { type: 'research' },
          budgetMinutes: 30,
          after: [],
        }),
      ],
      'An arm',
    );
    if (!kai) throw new Error('missing');
    await rt.bots.markOnboarded(kai.bot.id);
    // A quarter of it is $2: told to write at $1.20, nothing new from $1.60 on.
    await app.inject({
      method: 'PUT',
      url: `/api/chats/${chat.id}/free`,
      payload: { limitUsd: 8 },
    });
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: '@Kai go.' },
    });
    await rt.chats.engine.idle(chat.id);
    const at = (what: string) => model.heard.findIndex((h) => h.includes(what));
    expect(at('may cost $2.00 together')).toBe(1);
    expect(at('Write it down now')).toBeGreaterThan(at('may cost $2.00 together'));
    expect(at('Nothing new is opened')).toBeGreaterThan(at('Write it down now'));
    for (const once of ['may cost $2.00 together', 'Write it down now'])
      expect(model.heard.filter((h) => h.includes(once))).toHaveLength(1);
    const spent = /Nothing new is opened: \$([\d.]+)/.exec(model.heard.join(' '))?.[1];
    expect(Number(spent)).toBeGreaterThanOrEqual(1.6);
    expect(Number(spent)).toBeLessThan(2);

    // At its limit the chat stays as it is over a restart: nobody is woken, nothing is said again.
    const words = async () =>
      (await app.inject({ url: `/api/chats/${chat.id}` })).json<ChatState>().messages.length;
    await app.inject({
      method: 'PUT',
      url: `/api/chats/${chat.id}/free`,
      payload: { limitUsd: 1 },
    });
    await rt.chats.engine.idle(chat.id);
    const before = await words();
    expect((await rt.team.interrupted()).map((c) => c.chatId)).toContain(chat.id);
    expect(await rt.chats.engine.resumeContracts()).toBe(0);
    expect(await rt.chats.engine.resumeTurns()).toBe(0);
    await rt.chats.engine.idle(chat.id);
    expect(await words()).toBe(before);
  }, 60_000);
});
