import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BotView } from '@reality/schemas';
import { buildApp } from '../src/app.ts';
import type { AgentMessage, AgentModel, Block, TurnResult } from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import type { MissionView } from '../src/missions/missions.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { choose } from './choose.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

/** Starts a lab run, then keeps busy in the same turn until it is told the result is in. */
class BusyModel implements AgentModel {
  readonly name = 'busy';
  toldInTurn = false;
  /** The lab work going on while the bot is busy (the test has no worker loop). */
  meanwhile: () => Promise<unknown> = async () => undefined;
  async turn(req: { messages: AgentMessage[] }): Promise<TurnResult> {
    const seen = JSON.stringify(req.messages);
    let content: Block[];
    if (!seen.includes('look_fcc')) {
      content = [
        {
          type: 'tool_use',
          id: 'look_fcc',
          name: 'list_engines',
          input: { engine: 'fcc_crystal' },
        },
      ];
    } else if (!seen.includes('Started lab task')) {
      content = [
        choose('fcc_crystal'),
        {
          type: 'tool_use',
          id: 'sim',
          name: 'run_simulation',
          input: { engine: 'fcc_crystal', params: { element: 'Cu' }, question: 'Copper crystal' },
        },
      ];
    } else if (!seen.includes(' is in (') && (seen.match(/"list_engines"/g) ?? []).length < 20) {
      await this.meanwhile();
      content = [{ type: 'tool_use', id: `l${seen.length}`, name: 'list_engines', input: {} }];
    } else {
      this.toldInTurn ||= seen.includes(' is in (');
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

describe('a lab result that comes in during a turn (database, sandbox)', () => {
  let rt: Runtime;
  let app: FastifyInstance;
  let dir: string;
  const model = new BusyModel();

  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-labturn-'));
    const config = loadConfig({ AUTH: 'off', DATABASE_URL: TEST_DATABASE_URL, ARTIFACT_DIR: dir });
    rt = await createRuntime(config, {
      planner: new RuleBasedPlanner(),
      analyst: null,
      synthesizer: null,
      log: { error: () => {} },
      chatModel: model,
    });
    app = buildApp(config, rt);
    model.meanwhile = async () => {
      await rt.chats.engine.tick();
      await rt.tasks.settleAll();
    };
  }, 60_000);
  afterAll(async () => {
    await app.close();
    await rt.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('is told to the bot in that turn, not only after it', async () => {
    const bot = (
      await app.inject({
        method: 'POST',
        url: '/api/bots',
        payload: { name: 'Curie', role: 'researcher' },
      })
    ).json<BotView>();
    const m = (
      await app.inject({
        method: 'POST',
        url: '/api/missions',
        payload: {
          goal: 'Find the bulk modulus of copper',
          botIds: [bot.id],
          criteria: [{ field: 'bulk_modulus_GPa', min: 1 }],
          maxTasks: 2,
        },
      })
    ).json<MissionView>();
    for (let i = 0; i < 6; i++) {
      await rt.chats.engine.idle(m.chatId);
      await rt.tasks.settleAll();
      await rt.chats.engine.tick();
    }
    expect(model.toldInTurn).toBe(true);
  }, 180_000);
});
