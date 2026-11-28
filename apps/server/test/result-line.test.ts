import { describe, expect, it } from 'vitest';
import type { ChatCard } from '@reality/schemas';
import { resultLine } from '../src/chat/engine.ts';

type Result = Extract<ChatCard, { kind: 'result' }>;
const card = (extra: Partial<Result>): Result => ({
  kind: 'result',
  taskId: 't1',
  request: 'A power board',
  status: 'completed',
  lines: ['18 parts routed'],
  verified: { total: 1, passed: 1, review: 0 },
  ...extra,
});

describe('a result as the bot reads it', () => {
  it('says plainly that a failed run has ended and must be fixed, not waited for', () => {
    const failed = resultLine(
      card({
        lines: ['Failed (simulate): Simulation failed: Pad U1.2 is in two nets (VBAT, EN)'],
        verified: { total: 0, passed: 0, review: 1 },
      }),
    );
    expect(failed).toMatch(/^\(Reality task t1 for "A power board" FAILED \[completed\]/);
    expect(failed).toContain('nothing is running any more');
    expect(failed).toContain('do not wait for it');
    expect(failed).not.toContain('Verified');
    expect(resultLine(card({ status: 'budget_exceeded', lines: ['No valid plan'] }))).toContain(
      'FAILED [budget_exceeded]',
    );
  });

  it('does not call a result with failed checks verified', () => {
    const line = resultLine(card({ verified: { total: 2, passed: 1, review: 0 } }));
    expect(line).toContain('only 1 of 2 machine checks passed, so it does not count yet');
    expect(line).not.toContain('Verified');
  });

  it('keeps a passed result as it was', () => {
    expect(resultLine(card({}))).toBe(
      '(Verified result of Reality task t1 for "A power board" [completed]: 18 parts routed — 1 of 1 machine checks passed)',
    );
  });
});
