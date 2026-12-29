import { describe, expect, it } from 'vitest';
import { operateDesktop, type HandDeps } from '../src/chat/desk-hand.ts';
import type { AgentModel, Block, TurnRequest } from '../src/chat/model.ts';
import { TOOLS, type ToolOutcome } from '../src/chat/tools.ts';

type Call = [string, Record<string, unknown>];
const PLAN = { steps: ['Click cell B2 and type 5'], done_when: 'B2 shows 5' };

/** A helper that makes these calls one after the other; the last one goes on for ever. */
function helper(
  calls: Call[],
  screen: (n: number, name: string) => ToolOutcome,
  stopAt = Infinity,
) {
  const seen: TurnRequest[] = [];
  const did: string[] = [];
  let turns = 0;
  let asked = 0;
  let counted = 0;
  const model: AgentModel = {
    name: 'small',
    turn: async (req) => {
      seen.push(structuredClone(req));
      const [name, input] = calls[Math.min(turns, calls.length - 1)]!;
      turns++;
      const content: Block[] =
        name === 'words'
          ? [{ type: 'text', text: String(input.text) }]
          : [{ type: 'tool_use', id: `t${turns}`, name, input }];
      return {
        content,
        stop: name === 'words' ? 'end' : 'tool_use',
        model: 'small',
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
  };
  const deps: HandDeps = {
    model,
    tools: TOOLS.filter((t) => ['computer_screen', 'computer_input'].includes(t.name)),
    act: async (name) => {
      did.push(name);
      return screen(did.length, name);
    },
    mayGoOn: async () => (++asked > stopAt ? 'the person stopped the work.' : null),
    count: async () => void counted++,
  };
  return { deps, seen, did, turns: () => turns, counted: () => counted };
}
const picture = (n: number): ToolOutcome => ({ text: `screen ${n}`, image: `P${n}` });
const click = (x: number): Call => ['computer_input', { action: 'click', x, y: 1 }];

describe('a helper at the desktop', () => {
  it('works after the plan and hands back the newest picture for the bot to judge', async () => {
    const h = helper(
      [['computer_screen', {}], click(1), ['report', { done: true, seen: 'B2 shows 5.' }]],
      picture,
    );
    const out = await operateDesktop(h.deps, PLAN);
    expect(out).toMatchObject({ gaveUp: false, image: 'P3' });
    expect(out.text).toContain('Judge by the picture');
    expect(out.text).toContain('screen 3');
    expect(h.did).toEqual(['computer_screen', 'computer_input', 'computer_screen']);
    expect(h.counted()).toBe(3);
    expect(JSON.stringify(h.seen[0]?.messages)).toContain('Click cell B2 and type 5');
    // It has the desktop and nothing else: no shell, no web, no files.
    expect(h.seen[0]?.tools.map((t) => t.name)).toEqual([
      'computer_screen',
      'computer_input',
      'report',
    ]);
  });

  it('is not believed when it reports done without having done anything', async () => {
    const h = helper([['report', { done: true, seen: 'All good.' }]], picture);
    expect((await operateDesktop(h.deps, PLAN)).gaveUp).toBe(true);
  });

  it('gives back what goes wrong: errors, clicks that change nothing, words, no end', async () => {
    const errors = helper([click(1)], () => ({ text: 'missed', isError: true }));
    expect(await operateDesktop(errors.deps, PLAN)).toMatchObject({ gaveUp: true });
    expect(errors.turns()).toBe(3);

    const same = helper([click(1)], () => ({ text: 'same', image: 'P' }));
    expect((await operateDesktop(same.deps, PLAN)).text).toContain('go on yourself');
    expect(same.turns()).toBe(4);

    const words = helper([['words', { text: 'Which file do you mean?' }]], picture);
    expect((await operateDesktop(words.deps, PLAN)).text).toContain('Which file do you mean?');

    const endless = helper([click(1)], picture);
    expect((await operateDesktop(endless.deps, PLAN)).gaveUp).toBe(true);
    expect(endless.turns()).toBe(24);
    // Old pictures go, so a long piece stays small.
    const last = JSON.stringify(endless.seen.at(-1)?.messages);
    expect(last.match(/"image\/jpeg"/g)?.length ?? 0).toBeLessThanOrEqual(11);
  });

  it('stops at once when the person stops, and does not click after that', async () => {
    const h = helper([click(1)], picture, 2);
    const out = await operateDesktop(h.deps, PLAN);
    expect(out.text).toContain('the person stopped the work');
    expect(h.did).toEqual(['computer_input', 'computer_screen']);
  });

  it('comes back when the model cannot be reached, and wants a whole plan', async () => {
    const h = helper([click(1)], picture);
    h.deps.model.turn = async () => {
      throw new Error('overloaded');
    };
    expect(await operateDesktop(h.deps, PLAN)).toMatchObject({ gaveUp: true, image: 'P1' });
    expect(await operateDesktop(h.deps, { steps: [] })).toMatchObject({ isError: true });
  });
});
