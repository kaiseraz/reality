import { describe, expect, it } from 'vitest';
import { splitNote } from './note.ts';

describe('notes between the bots', () => {
  it('shows a short one whole', () => {
    expect(splitNote('Gia built the real Motor (version 1): all 5 checks passed.')).toEqual({
      head: 'Gia built the real Motor (version 1): all 5 checks passed.',
      rest: false,
    });
  });
  it('shows a long one by its first thought', () => {
    const long = `@Reality: the research is done (the check of research/dossier.md exited 0). ${'Read it. '.repeat(30)}`;
    expect(splitNote(long)).toEqual({ head: '@Reality: the research is done', rest: true });
    const word = splitNote('wort '.repeat(80));
    expect(word.rest).toBe(true);
    expect(word.head.length).toBeLessThan(125);
  });
});
