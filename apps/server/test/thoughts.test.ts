import { describe, expect, it } from 'vitest';
import { SdkAgentModel, type AgentMessage, type TurnRequest } from '../src/chat/model.ts';

const SONNET = { provider: 'anthropic' as const, model: 'claude-sonnet-5-6', apiKey: 'k' };
type Sent = { messages: { role: string; content: { type: string }[] }[] };

/** Claude calling one tool after the other, thinking before each. */
function claude(refuse?: (req: Sent) => string) {
  const sent: Sent[] = [];
  const model = new SdkAgentModel(SONNET);
  (model as unknown as { client: unknown }).client = {
    messages: {
      create: async (req: Sent) => {
        sent.push(structuredClone(req));
        const why = refuse?.(req);
        if (why) throw new Error(why);
        const n = sent.length;
        return {
          model: SONNET.model,
          stop_reason: 'tool_use',
          usage: { input_tokens: 1, output_tokens: 1 },
          content: [
            { type: 'thinking', thinking: '', signature: `s${n}` },
            { type: 'tool_use', id: `t${n}`, name: 'look', input: { n } },
          ],
        };
      },
    },
  };
  return { model, sent };
}

/** The engine's side: keeps words and calls, answers each call. */
async function steps(model: SdkAgentModel, req: TurnRequest, n: number) {
  for (let i = 0; i < n; i++) {
    const res = await model.turn(req);
    req.messages.push({ role: 'assistant', content: res.content });
    const id = res.content.flatMap((b) => (b.type === 'tool_use' ? [b.id] : []))[0] ?? '';
    req.messages.push({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content: `result ${id}` }],
    });
  }
}
const ask = (): TurnRequest => ({
  system: 's',
  messages: [{ role: 'user', content: 'Go' }],
  tools: [{ name: 'look', description: 'd', input_schema: { type: 'object' } }],
});
const thought = (r: Sent | undefined) =>
  (r?.messages ?? [])
    .filter((m) => m.role === 'assistant')
    .map((m) => m.content[0]?.type === 'thinking');

describe('what a bot thought stays with it for the turn', () => {
  it('goes back unchanged with every step', async () => {
    const { model, sent } = claude();
    const req = ask();
    await steps(model, req, 3);
    expect(thought(sent[2])).toEqual([true, true]);
    expect(sent[2]?.messages[1]?.content[0]).toEqual({
      type: 'thinking',
      thinking: '',
      signature: 's1',
    });
    // The engine's own conversation knows nothing of it.
    expect(JSON.stringify(req.messages)).not.toContain('signature');
  });

  it('is left out behind a conversation that changed, and new thoughts are kept again', async () => {
    const { model, sent } = claude();
    const req = ask();
    await steps(model, req, 3);
    const old = req.messages[4] as Extract<AgentMessage, { role: 'user' }>;
    if (typeof old.content !== 'string' && old.content[0]) old.content[0].content = 'forgotten';
    await steps(model, req, 2);
    // Thoughts before the change stay, the one behind it goes, the newest is there again.
    expect(thought(sent[3])).toEqual([true, true, false]);
    expect(thought(sent[4])).toEqual([true, true, false, true]);
    await model.turn({ ...req, system: 'other' });
    expect(thought(sent[5])).toEqual([false, false, false, false, false]);
  });

  it('never costs a turn: an endpoint that refuses them gets the step without', async () => {
    const { model, sent } = claude((r) =>
      thought(r).includes(true) ? 'messages.1: Invalid signature in thinking block' : '',
    );
    const req = ask();
    await steps(model, req, 3);
    expect(sent.map((r) => thought(r).filter(Boolean).length)).toEqual([0, 1, 0, 0]);
  });
});
