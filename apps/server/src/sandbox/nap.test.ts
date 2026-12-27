import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { napWatch } from './nap.ts';

describe('a machine that slept during a job', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('is noticed by the beat that came late', () => {
    const nap = napWatch();
    vi.advanceTimersByTime(20_000);
    vi.setSystemTime(Date.now() + 900_000);
    vi.advanceTimersByTime(20_000);
    nap.stop();
    expect(nap.slept()).toBe(true);
  });

  it('is not suspected in a job that simply took its full time', () => {
    const nap = napWatch();
    vi.advanceTimersByTime(900_000);
    nap.stop();
    expect(nap.slept()).toBe(false);
  });
});
