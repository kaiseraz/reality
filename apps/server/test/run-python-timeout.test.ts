import { describe, expect, it } from 'vitest';
import { ending, runTool, tooLong, type ToolDeps } from '../src/chat/tools.ts';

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

describe('a program longer than a tool takes', () => {
  it('is sent back whole, never run or written by half', async () => {
    const ran: string[] = [];
    const deps = {
      store: { add: async () => ({ id: 1 }) },
      computers: { exec: async (_: string, c: string) => void ran.push(c) },
    } as unknown as ToolDeps;
    const ctx = {
      chat: { id: 'c1', ownerId: null } as never,
      bot: { id: 'b1', name: 'Hanna', autonomy: 'balanced' as const },
      team: [],
      chatSample: null,
    };
    const command = `cat > ~/tools/rocket.py <<'EOF'\n${'x = 1\n'.repeat(5000)}EOF`;
    const out = await runTool(deps, ctx, 'computer_run', { command });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/at most 20000 fit\. .*computer_write/);
    expect(ran).toEqual([]);
    expect(tooLong('computer_write', { content: command })).toBeUndefined();
    expect(tooLong('computer_run', { command: 'ls' })).toBeUndefined();
    // And what it prints says when it is not all of it.
    expect(ending(`first ${'x'.repeat(9000)} last`)).toMatch(
      /^\(only the last 8000 of 9011 .* last$/s,
    );
    expect(ending('short')).toBe('short');
  });
});
