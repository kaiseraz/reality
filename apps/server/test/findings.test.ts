import { describe, expect, it } from 'vitest';
import { chosen, findings, plainFormula } from '../src/chat/findings.ts';

const of = (
  text: string,
  about = ['brake disc'],
  title = 'Brake discs | Racing Wiki',
  url = 'https://w.example/brakes',
) => findings({ title, url, text }, about);
const kinds = (f: { kind: string }[]) => f.map((x) => x.kind);

describe('what a page holds for somebody who builds', () => {
  it('a formula as it is written by hand', () => {
    expect(plainFormula('{\\displaystyle F={\\frac {1}{2}}\\rho v^{2}C_{L}A}')).toBe(
      'F = ½ ρ v²C_L A',
    );
    expect(plainFormula('E = mc^2')).toBe('E = mc²');
    expect(plainFormula('\\begin{matrix} a & b \\end{matrix} = 3')).toBeNull();
  });

  it('is told apart by what it is good for', () => {
    const f = of(`# Brake discs

A brake disc is a wheel of carbon or steel that turns with the axle, and the pads press on it from both sides until the car stands still again.

The heat follows $Q = \\frac{1}{2} m v^2$ for one stop.

| Diameter of the brake disc | 330 mm |

In our first car the brake disc cracked after two laps, because the holes were too close to the edge.

![Technical drawing of a brake disc with dimensions](https://w.example/disc.png)

![Photo of the team](https://w.example/team.jpg)

[Brake disc model](https://w.example/files/brake-disc.step)
`);
    expect(new Set(kinds(f))).toEqual(
      new Set(['basics', 'formula', 'value', 'lesson', 'drawing', 'cad']),
    );
    expect(f.find((x) => x.kind === 'value')).toMatchObject({ text: '330 mm' });
    expect(f.find((x) => x.kind === 'drawing')?.from).toBe('https://w.example/disc.png');
    expect(f.find((x) => x.kind === 'cad')?.link).toBe('https://w.example/files/brake-disc.step');
    expect(f.find((x) => x.kind === 'lesson')?.text).toMatch(/^In our first car/);
  });

  it('takes of a rule book only the rules of this part, with their page', () => {
    const book = `## Page 1\nTechnical Regulations\n\n## Page 7\nThe diameter of a brake disc must not exceed 330 mm.\n\nThe rear wing must be rigid and may not move while the car drives.\n`;
    const f = of(book, ['brake disc'], 'Technical Regulations 2026', 'https://r.example/rules.pdf');
    expect(f.filter((x) => x.kind === 'rule')).toMatchObject([
      {
        page: 7,
        link: 'https://r.example/rules.pdf#page=7',
        text: expect.stringMatching(/330 mm/),
      },
    ]);
  });

  it('takes figures of a document by their caption, not out of its list of figures', () => {
    const f = of(
      '## Page 2\nFigure 3: Brake disc, cross section ........ 9\n\n## Page 9\nFigure 3: Brake disc, cross section with dimensions\n',
      ['brake disc'],
      'Design of a race car',
      'https://r.example/thesis.pdf',
    );
    expect(f.filter((x) => x.kind === 'drawing').map((x) => x.page)).toEqual([9]);
  });

  it('leaves out what is about something else', () => {
    expect(
      of(
        'The gearbox must be light. It weighs 40 kg.',
        ['brake disc'],
        'Gearbox',
        'https://g.example',
      ),
    ).toEqual([]);
  });

  it('keeps few of each, said once and from several pages', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      kind: 'rule' as const,
      title: 'x',
      text: `Rule ${i % 20}`,
      url: `https://a.example/${i % 3}`,
      link: '',
      source: '',
      score: i,
    }));
    const c = chosen(many);
    expect(c).toHaveLength(12);
    expect(new Set(c.map((x) => x.text)).size).toBe(12);
    expect(new Set(c.map((x) => x.url)).size).toBeGreaterThan(1);
  });
});
