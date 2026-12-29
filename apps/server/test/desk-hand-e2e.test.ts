import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import type { AgentModel, Block, TurnRequest } from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

/** Says these things one after the other, then only words. */
class Script implements AgentModel {
  readonly seen: TurnRequest[] = [];
  constructor(
    readonly name: string,
    private readonly calls: [string, Record<string, unknown>][],
  ) {}
  async turn(req: TurnRequest) {
    this.seen.push(structuredClone(req));
    const next = this.calls.shift();
    const content: Block[] = next
      ? [{ type: 'tool_use', id: `${this.name}${this.seen.length}`, name: next[0], input: next[1] }]
      : [{ type: 'text', text: 'The pointer is where it belongs.' }];
    return {
      content,
      stop: next ? ('tool_use' as const) : ('end' as const),
      model: this.name,
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  }
}

/** On a real bot computer (needs the image): RUN_COMPUTER_TESTS=1. */
describe.skipIf(process.env.RUN_COMPUTER_TESTS !== '1')('a helper on a real desktop', () => {
  let rt: Runtime;
  let dir: string;
  let botId = '';
  const big = new Script('big', [
    [
      'operate_desktop',
      { steps: ['Click at 300, 400', 'Move to 640, 512'], done_when: 'The pointer is there' },
    ],
  ]);
  const small = new Script('small', [
    ['computer_screen', {}],
    [
      'computer_input',
      {
        actions: [
          { action: 'click', x: 300, y: 400 },
          { action: 'move', x: 640, y: 512 },
        ],
      },
    ],
    ['report', { done: true, seen: 'The pointer is at 640, 512.' }],
  ]);
  const config = () =>
    loadConfig({
      AUTH: 'off',
      DATABASE_URL: TEST_DATABASE_URL,
      ARTIFACT_DIR: dir,
      PROJECT_FOLDERS: 'off',
      ...(process.env.COMPUTER_IMAGE ? { COMPUTER_IMAGE: process.env.COMPUTER_IMAGE } : {}),
    });

  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-hand-'));
    rt = await createRuntime(config(), {
      planner: new RuleBasedPlanner(),
      analyst: null,
      synthesizer: null,
      chatModel: big,
      handModel: small,
      log: { error: () => {} },
    });
  }, 120_000);
  afterAll(async () => {
    if (botId) await rt?.computers?.destroy(botId);
    await rt?.close();
    await rm(dir, { recursive: true, force: true });
  }, 120_000);

  it('clicks after the plan; the bot gets the last picture, the chat every click', async () => {
    const app = buildApp(config(), rt);
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
    botId = (await post('/api/bots', { name: 'Eddie', role: 'engineer' })).json<{ id: string }>()
      .id;
    const chat = (await app.inject({ url: `/api/bots/${botId}/chat` })).json<{ id: string }>();
    await post(`/api/chats/${chat.id}/messages`, { text: 'Put the pointer there.' });
    await rt.chats.engine.idle(chat.id);
    await rt.chats.engine.tick();
    await rt.chats.engine.idle(chat.id);

    const where = await rt.computers!.exec(botId, 'DISPLAY=:99 xdotool getmouselocation', 20);
    expect(where.output).toMatch(/x:640 y:512/);
    expect(small.seen).toHaveLength(3);
    const got = JSON.stringify(big.seen[1]?.messages.at(-1));
    expect(got).toContain('The helper says it is done');
    expect(got.match(/"type":"image"/g)).toHaveLength(1);
    const { messages } = (await app.inject({ url: `/api/chats/${chat.id}` })).json<{
      messages: { role: string; text: string }[];
    }>();
    const lines = messages.filter((m) => m.role === 'action').map((m) => m.text);
    expect(lines.some((l) => l.startsWith('on its desktop: clicks at 300, 400'))).toBe(true);
    await app.close();
  }, 300_000);
});
