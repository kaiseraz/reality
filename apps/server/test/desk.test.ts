import { describe, expect, it } from 'vitest';
import { deskIcons, deskPage } from '../src/computer/computers.ts';

describe('the desk a bot computer starts on', () => {
  it('names whose computer it is', () => {
    const page = deskPage('Volta');
    expect(page).toContain("<h1>Volta's computer</h1>");
    expect(page).toContain('<title>Volta · Reality</title>');
  });

  it('shows a name as text, never as markup', () => {
    const page = deskPage('<img src=x onerror=alert(1)> & "Co"');
    expect(page).not.toContain('<img');
    expect(page).toContain('&#60;img src=x onerror=alert(1)&#62; &#38; &#34;Co&#34;');
  });

  it('puts the name on the desk picture without letting it out of its quotes', () => {
    const line = deskIcons('Ada "$(reboot)` ; x');
    expect(line).toContain(`"Ada reboot  x's computer"`);
    expect(line).not.toContain('$(reboot)');
    expect(deskIcons('$$$')).toContain(`"Bot's computer"`);
    expect(line).toMatch(/wallpaper_mode=center/);
  });
});
