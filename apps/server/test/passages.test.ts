import { describe, expect, it } from 'vitest';
import { cutPage, passagesFor } from '../src/chat/passages.ts';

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

  it('keeps to its room, and falls back to what the page is about', () => {
    expect(passagesFor('weather', 'x', PAGE, 300).join('').length).toBeLessThanOrEqual(300);
    expect(passagesFor('gearbox', 'x', PAGE)[0]).toContain('stepper motor');
    expect(passagesFor('gearbox', 'x', 'Nothing.')).toEqual([]);
  });
});
