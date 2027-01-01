import { describe, expect, it } from 'vitest';
import { boughtOpen, lengths, plain } from '../src/team/bought.ts';

const PAGE = 'https://maker.example/motor';
const TEXT = `# Motor 20\n| Size | 40,7 × 19.7 × **42.9 mm** |\n| Mounting holes | 49.5 x 10 mm, 4 x M4 |`;
const reads = async (s: string) =>
  s === PAGE ? TEXT : s === 'person' ? 'Hab gemessen: Löcher 48 mm auseinander' : null;
const bought = {
  product: 'Motor 20',
  source: PAGE,
  size: '40.7 x 19.7 x 42.9 mm',
  holes: '49.5 x 10 mm',
};
const sketch = (b: unknown, points?: number[][], kind = 'bolts') => ({
  slots: [
    { id: 'arm', name: 'Arm', bought: false },
    { id: 'motor', name: 'Motor', shape: { type: 'box', size: [41, 20, 43] }, bought: b },
  ],
  interfaces: [{ id: 'ears', kind, between: ['arm', 'motor'], ...(points ? { points } : {}) }],
});
const EARS = [
  [0, 0],
  [49.5, 0],
  [0, 10],
  [49.5, 10],
];

describe('bought parts', () => {
  it('reads words however a page writes them', () => {
    expect(plain('40,7 × 19.7 × **42.9 mm**')).toContain(plain('40.7 x 19.7 x 42.9 mm'));
    expect(lengths('4.95 cm')).toEqual([49.5]);
    expect(lengths('1.95 in')).toContain(1.95 * 25.4);
  });

  it('takes sizes and holes that stand in a page that was read', async () => {
    expect(await boughtOpen(sketch(bought, EARS), reads)).toEqual([]);
  });

  it('asks of every part whether it is bought', async () => {
    expect((await boughtOpen(sketch(undefined), reads))[0]).toContain(': motor.');
  });

  it('refuses a page nobody read, and words that do not stand there', async () => {
    const other = { ...bought, source: 'https://maker.example/other' };
    expect((await boughtOpen(sketch(other, EARS), reads)).join()).toContain('nobody has read');
    const made = { ...bought, holes: '48 x 12 mm' };
    expect((await boughtOpen(sketch(made, EARS), reads)).join()).toContain('does not stand in');
  });

  it('refuses screws into a part nobody knows the holes of, and holes at another distance', async () => {
    const blind = { ...bought, holes: undefined };
    expect((await boughtOpen(sketch(blind, EARS), reads)).join()).toContain('where it has holes');
    expect(await boughtOpen(sketch(blind, undefined, 'glue'), reads)).toEqual([]);
    const off = [
      [0, 0],
      [30, 0],
    ];
    expect((await boughtOpen(sketch(bought, off), reads)).join()).toContain('30 mm apart');
  });

  it('takes what the person measured', async () => {
    const own = { ...bought, holes: '48 mm auseinander', holes_source: 'person' };
    const points = [
      [0, 0],
      [48, 0],
    ];
    expect(await boughtOpen(sketch(own, points), reads)).toEqual([]);
  });

  it('refuses a part drawn with other sizes than its maker gives', async () => {
    const d = sketch(bought, EARS);
    d.slots[1]!.shape = { type: 'box', size: [60, 30, 50] };
    expect((await boughtOpen(d, reads)).join()).toContain('none of the lengths');
  });
});
