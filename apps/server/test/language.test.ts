import { describe, expect, it } from 'vitest';
import { personLanguage, readsEnglish } from '../src/chat/language.ts';

describe('the language a person writes in', () => {
  it('reads German and English from what was written, and is unsure about a word or two', () => {
    expect(
      personLanguage([
        'Entwickle ein BMS für einen 4S Li-Ion-Akku mit Balancing und Shunt.',
        'Wie ist der Stand? Zeig mir das geprüfte Ergebnis.',
      ]),
    ).toBe('de');
    expect(personLanguage(['Design a buck converter from 12 V to 5 V and check it.'])).toBe('en');
    expect(personLanguage(['ok', 'XT60'])).toBeNull();
  });

  it('tells an English message from a German one, whatever code or part numbers are in it', () => {
    expect(
      readsEnglish(
        'The board build is still running. Nothing new needs me yet, I will wait for the checked result before touching the spec.',
      ),
    ).toBe(true);
    expect(
      readsEnglish(
        'Die Platine läuft noch im Labor. Sobald das geprüfte Ergebnis da ist, zeige ich dir die Renders von `board.kicad_pcb`.',
      ),
    ).toBe(false);
    // Short lines and names are no reason to rewrite anything.
    expect(readsEnglish('BSC060N10, XT60, JST-XH')).toBe(false);
  });
});
