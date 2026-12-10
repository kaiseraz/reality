import { describe, expect, it } from 'vitest';
import { runTool, type ToolDeps } from '../src/chat/tools.ts';

describe('a calculation that runs out of time', () => {
  it('tells the bot where the wall is and what gets past it', async () => {
    const deps = {
      store: { add: async () => ({ id: 1 }), messages: async () => [] },
      sandbox: {
        execute: async () => ({
          result: {
            status: 'timed_out',
            stdout: '',
            stderr: '',
            cleanup: async () => undefined,
          },
        }),
      },
    } as unknown as ToolDeps;
    const ctx = {
      chat: { id: 'c1', ownerId: null } as never,
      bot: { id: 'b1', name: 'Hanna', autonomy: 'balanced' as const },
      team: [],
      chatSample: null,
    };
    // A lead ran the same brute-force search four times into the same wall, told only
    // "timed_out" with nothing printed.
    const out = await runTool(deps, ctx, 'run_python', {
      code: 'import itertools\nfor c in itertools.product(range(999), repeat=4): pass',
      purpose: 'Search all E24 combinations',
    });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/ran out of its 60 seconds/);
    expect(out.text).toMatch(/Do not run it again as it is/);
  });
});
