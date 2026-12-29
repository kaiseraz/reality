import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TeamMember, type BotView, type ChatState } from '@reality/schemas';
import { buildApp } from '../src/app.ts';
import type { AgentModel, Block, TurnRequest, TurnResult } from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

/** The builder works on and on, the reviewer looks once; every call costs $0.20. */
class Busy implements AgentModel {
  readonly name = 'busy';
  calls: string[] = [];
  results = '';
  async turn(req: TurnRequest): Promise<TurnResult> {
    const who = /You are (\w+),/.exec(req.system)?.[1] ?? '';
    this.calls.push(who);
    if (who === 'Jette') this.results += JSON.stringify(req.messages.at(-1));
    const content: Block[] =
      who === 'Jette' && !req.wordsOnly
        ? [{ type: 'tool_use', id: `u${this.calls.length}`, name: 'team_status', input: {} }]
        : [{ type: 'text', text: who === 'Nils' ? 'Two pins are swapped.' : '[PASS]' }];
    return {
      content,
      stop: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end',
      model: 'claude-sonnet-5-6',
      usage: { inputTokens: 100_000, outputTokens: 0 },
    };
  }
}

describe('the last part of a limit (database)', () => {
  let rt: Runtime;
  let app: FastifyInstance;
  const model = new Busy();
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

  it('is kept for the review: the builder pauses, the reviewer looks at what is there', async () => {
    const lead = (await app.inject({ url: '/api/bots' })).json<BotView[]>().find((b) => b.isMain)!;
    const chat = await rt.chats.store.create(null, 'group', 'Board', [lead.id]);
    const member = (name: string, role: string, after: string[] = []) =>
      TeamMember.parse({
        name,
        role,
        mission: `${name} does its part.`,
        deliverable: `${name}.md`,
        check: { type: 'command', command: `grep -q Result ${name}.md` },
        budgetMinutes: 30,
        after,
      });
    const [jette, nils] = await rt.team.hire(
      chat,
      lead,
      [member('Jette', 'engineer'), member('Nils', 'reviewer', ['Jette'])],
      'A board',
    );
    if (!jette || !nils) throw new Error('missing');
    for (const b of [jette, nils]) await rt.bots.markOnboarded(b.bot.id);
    expect(await rt.team.waitingOn(nils.contract)).toHaveLength(1);
    const limit = (limitUsd: number) =>
      app.inject({ method: 'PUT', url: `/api/chats/${chat.id}/free`, payload: { limitUsd } });
    await limit(4);
    await app.inject({
      method: 'POST',
      url: `/api/chats/${chat.id}/messages`,
      payload: { text: '@Jette build it.' },
    });
    await rt.chats.engine.idle(chat.id);
    const read = async () =>
      (await app.inject({ url: `/api/chats/${chat.id}` })).json<ChatState>().messages;
    const kept = (await read()).filter((m) => m.text.includes('kept for the final check'));
    expect(kept).toHaveLength(1);
    expect(kept[0]?.text).toContain('@Nils: check now');
    expect(kept[0]?.text).toContain('Not handed in yet: Jette.md (Jette)');
    // Near the end the builder was told, once.
    expect(model.results.split('Come to an end').length - 1).toBe(1);
    // The reviewer had its turn although the work before it is open, and the builder none after.
    const first = model.calls.indexOf('Nils');
    expect(first).toBeGreaterThan(0);
    expect(model.calls.slice(first)).not.toContain('Jette');
    expect(await rt.team.waitingOn(nils.contract)).toEqual([]);
    // More money: the builder goes on.
    const before = model.calls.length;
    await limit(8);
    await rt.chats.engine.idle(chat.id);
    expect(model.calls.slice(before)).toContain('Jette');
  }, 60_000);
});
