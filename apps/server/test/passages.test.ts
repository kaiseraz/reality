import { describe, expect, it } from 'vitest';
import { cutPage, linksFor, outline, passagesFor, placesFor } from '../src/chat/passages.ts';

const filler = Array.from({ length: 80 }, (_, i) => `Paragraph ${i} is about the weather.`).join(
  '\n\n',
);
const PAGE = `# Motor 17HS4401

A stepper motor for small printers and other machines, sold since 2014 all over the world.

${filler}

## Ratings

| Model | Torque | Current |
| --- | --- | --- |
| 17HS4401 | 0.42 Nm | 1.7 A |
| 17HS8401 | 0.52 Nm | 1.8 A |

## Order

| Weight | 280 g |
| [Maker](http://x/maker) | **Usongshine** |

- Ships in 3 days`;

describe('the places of a page that answer a question', () => {
  it('gives the row with the names of its columns and the heading above it', () => {
    const found = passagesFor('torque of the 17HS4401', 'Shop', PAGE).join('\n');
    expect(found).toContain('[Ratings] Model: 17HS4401; Torque: 0.42 Nm; Current: 1.7 A');
    expect(found).not.toContain('weather');
  });

  it('finds what the page calls otherwise, and reads links as words', () => {
    const all = cutPage(PAGE).map((p) => p.text);
    expect(all).toContain('Maker | Usongshine');
    expect(passagesFor('How heavy is it?', 'Motor', PAGE).join('\n')).toContain('Weight | 280 g');
  });

  it('says what to frame on the page: the row as it stands there, the one sentence of a long text', () => {
    const row = placesFor('torque of the 17HS4401', 'Shop', PAGE).find((p) => p.best);
    expect(row).toMatchObject({ find: '17HS4401 | 0.42 Nm | 1.7 A', whole: true });
    const long = `${'It was built in the old hall. '.repeat(8)}Its mass is 280 g. ${'More was sold. '.repeat(9)}`;
    expect(placesFor('How heavy is it?', 'x', long)[0]?.find).toBe('Its mass is 280 g.');
  });

  it('reads a short line with what it stands under, and leaves out the table of contents', () => {
    const text = `${PAGE}\n\n## Functions\n\n* [\n\n1 hypot\n\n](#hypot)\n\nmath.hypot(x, y)\n\nThe length of the vector.\n\nChanged in version 3.8: n dimensions.\n\nmath.dist(p, q)\n\nAdded in version 3.9.`;
    const found = passagesFor('Since which version does hypot take n dimensions?', 'x', text);
    expect(found.join('\n')).toMatch(/\(math\.hypot\(x, y\): .*\) Changed in version 3\.8/);
    expect(found.join('\n')).not.toContain('#hypot');
  });

  it('reads a link with a title, and one in brackets, as its words alone', () => {
    const text = 'So each step is 3.6[°](/wiki/Degree_(angle) "Degree (angle)").';
    expect(cutPage(text)[0]?.text).toBe('So each step is 3.6°.');
  });

  it('names the links that lead further and the parts of a page', () => {
    const text = `${PAGE}\n\n[Datasheet](/d/17hs.pdf) [Home](/) [Torque curves](curves.html) ![Torque](/t.png)`;
    expect(linksFor('torque', 'Shop', text, 'https://a.example/m/x')).toEqual([
      { name: 'Datasheet', url: 'https://a.example/d/17hs.pdf', sheet: true },
      { name: 'Torque curves', url: 'https://a.example/m/curves.html', sheet: false },
    ]);
    expect(outline(PAGE)).toBe('Motor 17HS4401 · Ratings · Order');
  });

  it('keeps to its room, and falls back to what the page is about', () => {
    expect(passagesFor('weather', 'x', PAGE, 300).join('').length).toBeLessThanOrEqual(300);
    expect(passagesFor('gearbox', 'x', PAGE)[0]).toContain('stepper motor');
    expect(passagesFor('gearbox', 'x', 'Nothing.')).toEqual([]);
  });
});
