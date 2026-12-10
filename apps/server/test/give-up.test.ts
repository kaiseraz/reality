import { describe, expect, it } from 'vitest';
import { tooEarlyToGiveUp } from '../src/missions/missions.ts';

describe('giving up a mission', () => {
  // 30 minutes, 20 tasks: the water mission a lead gave up after 4 tasks and 3 minutes.
  const m = { maxTasks: 20, startedAt: '2026-12-10T12:00:00Z', endsAt: '2026-12-10T12:30:00Z' };
  const at = (min: number) => Date.parse(m.startedAt) + min * 60_000;

  it('is too early in the first third of the time and the tasks', () => {
    expect(tooEarlyToGiveUp(m, 4, at(3))).toBe(true);
    expect(tooEarlyToGiveUp(m, 0, at(9))).toBe(true);
  });

  it('counts once a third of the time or of the tasks is spent', () => {
    expect(tooEarlyToGiveUp(m, 4, at(10))).toBe(false);
    expect(tooEarlyToGiveUp(m, 7, at(1))).toBe(false);
    expect(tooEarlyToGiveUp(m, 0, at(45))).toBe(false);
  });
});
