import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { problems, readInput } from '../src/lab/params.ts';

const Board = z
  .object({
    title: z.string().max(5).optional(),
    parts: z.array(
      z
        .object({
          ref: z.string(),
          edge: z.enum(['left', 'right']).optional(),
          rot: z.number().nullable().optional(),
        })
        .strict(),
    ),
  })
  .strict();

describe('what a model wrote as parameters', () => {
  it('takes null as not given, and only where that is needed', () => {
    expect(
      readInput(Board, { title: null, parts: [{ ref: 'R1', edge: null, rot: null }] }).data,
    ).toEqual({
      parts: [{ ref: 'R1' }],
    });
    expect(readInput(Board, { parts: [{ ref: 'R1', rot: null }] }).data).toEqual({
      parts: [{ ref: 'R1', rot: null }],
    });
  });

  it('reads an object that came as text', () => {
    expect(readInput(Board, '{"parts":[{"ref":"R1"}]}').data).toEqual({ parts: [{ ref: 'R1' }] });
    expect(readInput(Board, '{"parts":[').why).toContain('not valid JSON');
  });

  it('never makes up what is missing, and says every fault once with its places', () => {
    const parts = Array.from({ length: 40 }, (_, i) => ({ ref: `R${i}`, edge: 'middle', id: i }));
    const { data, why } = readInput(Board, { title: 'far too long', parts });
    expect(data).toBeUndefined();
    const lines = why!.split('\n');
    expect(lines).toHaveLength(3);
    expect(why).toContain('parts[0].edge, parts[1].edge, parts[2].edge, parts[3].edge and 36 more');
    expect(why).toContain('"id" is not known here, leave it out');
    expect(why).toMatch(/- title: .*5/);
    expect(why!.length).toBeLessThan(500);
    expect(readInput(Board, { parts: [{ ref: null }] }).why).toContain('parts[0].ref');
  });

  it('names what each way of a choice wants', () => {
    const size = z.object({ size: z.union([z.string(), z.number()]) }).safeParse({ size: [] });
    expect(problems(size.error!)).toMatch(/size: .*string.* or .*number/);
  });
});
