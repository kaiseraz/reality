import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FEM_PARAMS } from '../src/lab/fem.ts';
import { fitted, problems, readInput } from '../src/lab/params.ts';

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

describe('a strength run as a bot asks for it', () => {
  const ask = (more: Record<string, unknown>) =>
    readInput(FEM_PARAMS, {
      shape: 'part',
      geometry: { format: 'step', text: 'x'.repeat(60), source: 'a.step' },
      fixed: [{ hole_radius_mm: 2.5 }],
      loads: [{ on: { axis: 'x', at: 'max' }, force_N: 20, direction: [0, 0, -1] }],
      ...more,
    });
  it('is read where only the wrapping is wrong', () => {
    const { data } = ask({
      fixed: { hole_radius_mm: 2.5 },
      loads: '[{"on":{"axis":"x","at":"max"},"force_N":20,"direction":[0,0,-1]}]',
      required_safety_factor: '2',
      material: { name: 'PLA', E_MPa: 3500, nu: 0.36, density_kg_m3: 1240, yield_MPa: 50 },
    });
    expect(data).toMatchObject({
      fixed: [{ hole_radius_mm: 2.5 }],
      loads: [{ force_N: 20 }],
      required_safety_factor: 2,
      material: { E_MPa: 3500 },
    });
  });
  it('is sent back with what to write instead, and no number is made up', () => {
    expect(ask({ material: 'PLA' }).why).toMatch(/its own four numbers with a source: \{E_MPa/);
    expect(ask({ fixed: ['left'] }).why).toMatch(/fixed\[0\]: a face is \{axis/);
    expect(ask({ required_safety_factor: 'high' }).why).toMatch(/required_safety_factor/);
  });
});

describe('a tool input, as its schema asks for it', () => {
  const schema = {
    type: 'object',
    properties: {
      slots: { type: 'array', items: { type: 'object', properties: { n: { type: 'number' } } } },
      tags: { type: 'array', items: { type: 'string' } },
      path: { type: 'string' },
      firm: { type: 'boolean' },
    },
  };
  it('is unwrapped at every depth, whatever the tool', () => {
    expect(
      fitted(schema, { slots: '[{"n":"3"}]', tags: 'a', path: 5, firm: 'true', more: '1' }),
    ).toEqual({ slots: [{ n: 3 }], tags: ['a'], path: '5', firm: true, more: '1' });
  });
  it('reads a list given by its names, and one entry given without its list', () => {
    const list = (...required: string[]) => ({
      type: 'array',
      items: {
        type: 'object',
        properties: { pins: { type: 'array', items: { type: 'string' } } },
        required,
      },
    });
    expect(fitted(list('name', 'pins'), { VIN: ['J1.1'], GND: 'J1.2' })).toEqual([
      { name: 'VIN', pins: ['J1.1'] },
      { name: 'GND', pins: ['J1.2'] },
    ]);
    expect(fitted(list('id', 'task'), { strong: '38505d08' })).toEqual([
      { id: 'strong', task: '38505d08' },
    ]);
    expect(fitted(list('id'), { stand: { mass: 1 } })).toEqual([{ id: 'stand', mass: 1 }]);
    expect(fitted(list('id', 'task'), { id: 'a', task: 'b' })).toEqual([{ id: 'a', task: 'b' }]);
    // Half an entry is neither: the tool says what is missing.
    expect(fitted(list('id', 'task'), { id: 'a' })).toEqual({ id: 'a' });
    expect(fitted(list('name', 'role', 'goal'), { Ada: 'CAD' })).toEqual({ Ada: 'CAD' });
  });
  it('stays as it was where it does not fit', () => {
    const odd = { slots: '[{"n":', tags: '', path: '[1]', firm: 'maybe', x: null };
    expect(fitted(schema, odd)).toEqual(odd);
    expect(fitted(schema, 'text')).toBe('text');
    // A file whose text is JSON stays text.
    expect(fitted(schema, { path: '{"a":1}' })).toEqual({ path: '{"a":1}' });
  });
});
