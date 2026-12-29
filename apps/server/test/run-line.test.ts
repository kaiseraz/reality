import { describe, expect, it } from 'vitest';
import { RunLine } from '../src/sandbox/docker-runner.js';

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the line in front of the lab', () => {
  it('runs as many as there are cpus for, the rest in the order they came', async () => {
    const line = new RunLine(8);
    const order: number[] = [];
    const leave: (() => void)[] = [];
    for (let i = 0; i < 6; i++)
      void line.take(2).then((l) => {
        order.push(i);
        leave.push(l);
      });
    await settle();
    // Two of the eight cpus stay free for short checks.
    expect(order).toEqual([0, 1, 2]);
    expect(line.inLine).toBe(3);
    leave[0]?.();
    leave[0]?.(); // given back once, however often it is said
    await settle();
    expect(order).toEqual([0, 1, 2, 3]);
    expect(line.running).toBe(6);
    leave[1]?.();
    leave[2]?.();
    await settle();
    expect(order).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('lets a short check through while long runs fill the lab, and ahead of those that wait', async () => {
    const line = new RunLine(4);
    const got: string[] = [];
    const long = await line.take(2);
    void line.take(2).then(() => got.push('long'));
    const quick = await line.take(2, { quick: true });
    void line.take(2, { quick: true }).then(() => got.push('quick'));
    await settle();
    expect(got).toEqual([]);
    quick();
    await settle();
    expect(got).toEqual(['quick']);
    long();
    await settle();
    expect(got).toEqual(['quick']);
  });

  it('lets more in when the machine turns out to be bigger', async () => {
    const line = new RunLine(4);
    const got: number[] = [];
    for (let i = 0; i < 3; i++) void line.take(2).then(() => got.push(i));
    await settle();
    expect(got).toEqual([0]);
    line.resize(Number.NaN);
    line.resize(8);
    await settle();
    expect(got).toEqual([0, 1, 2]);
  });

  it('never makes a run wait that is bigger than the machine, nor one that is running already', async () => {
    const line = new RunLine(2);
    const big = await line.take(4);
    const found = await line.take(4, { now: true });
    expect(line.running).toBe(8);
    big();
    found();
    expect(line.running).toBe(0);
  });

  it('starts no more strength runs than the memory holds', async () => {
    const line = new RunLine(8);
    line.resize(8, 3100);
    const got: number[] = [];
    const leave: (() => void)[] = [];
    for (let i = 0; i < 4; i++)
      void line.take(1, { memoryMb: 1536 }).then((l) => {
        got.push(i);
        leave.push(l);
      });
    await settle();
    expect(got).toEqual([0, 1]);
    leave[0]?.();
    await settle();
    expect(got).toEqual([0, 1, 2]);
  });
});
