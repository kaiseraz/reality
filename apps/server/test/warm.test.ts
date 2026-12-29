import { describe, expect, it } from 'vitest';
import { keepWarm } from '../src/chat/warm.ts';
import { SdkAgentModel, type TurnRequest } from '../src/chat/model.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('a conversation kept warm while a tool runs', () => {
  it('is asked for again until it is over, counted from the start of the request', async () => {
    let asked = 0;
    const cool = keepWarm(
      async () => {
        asked++;
        return true;
      },
      Date.now() - 1000,
      { everyMs: 1000 },
    );
    await wait(300);
    // The first was due at once, the next is not yet.
    expect(asked).toBe(1);
    cool();
    await wait(1100);
    expect(asked).toBe(1);
  });

  it('does not ask after the computer slept: nothing is kept any more', async () => {
    let asked = 0;
    const cool = keepWarm(
      async () => {
        asked++;
        return true;
      },
      Date.now() - 11 * 60_000,
    );
    await wait(50);
    expect(asked).toBe(0);
    cool();
  });

  it('ends when it does not help, when it fails, and after a number of times', async () => {
    for (const [answer, times] of [
      [async () => false, 1],
      [async () => Promise.reject(new Error('refused')), 1],
      [async () => true, 3],
    ] as const) {
      let asked = 0;
      const cool = keepWarm(
        () => {
          asked++;
          return answer();
        },
        Date.now(),
        { everyMs: 5, most: 3 },
      );
      await wait(300);
      expect(asked).toBe(times);
      cool();
    }
  });

  it('sends exactly the request of the step, without room for an answer', async () => {
    const sent: Record<string, unknown>[] = [];
    const model = new SdkAgentModel({
      provider: 'anthropic',
      model: 'claude-sonnet-5-6',
      apiKey: 'k',
    });
    (model as unknown as { client: unknown }).client = {
      messages: {
        create: async (req: Record<string, unknown>) => {
          sent.push(structuredClone(req));
          return {
            model: 'claude-sonnet-5-6',
            stop_reason: 'tool_use',
            usage: { input_tokens: 1, output_tokens: 0, cache_read_input_tokens: 100 },
            content: [
              { type: 'thinking', thinking: '', signature: `s${sent.length}` },
              { type: 'tool_use', id: `t${sent.length}`, name: 'look', input: {} },
            ],
          };
        },
      },
    };
    const req: TurnRequest = {
      system: 's',
      volatile: 'v',
      messages: [{ role: 'user', content: 'Go' }],
      tools: [{ name: 'look', description: 'd', input_schema: { type: 'object' } }],
    };
    const first = await model.turn(req);
    req.messages.push(
      { role: 'assistant', content: first.content },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'seen' }] },
    );
    await model.turn(req);
    const kept = await model.keepWarm(req);
    expect(kept?.usage).toMatchObject({ inputTokens: 1, outputTokens: 0, cachedTokens: 100 });
    expect(sent[2]).toEqual({ ...sent[1], max_tokens: 0 });
    // Elsewhere nothing is sent for it.
    const kimi = new SdkAgentModel({ provider: 'kimi', model: 'kimi', apiKey: 'k' });
    expect(await kimi.keepWarm(req)).toBeNull();
  });
});
