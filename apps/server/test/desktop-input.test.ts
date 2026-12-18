import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '../src/chat/model.ts';
import { forgetOldScreens } from '../src/chat/engine.ts';
import { TOOLS } from '../src/chat/tools.ts';
import {
  buildInputCommand,
  buildStepCode,
  describeInput,
  findText,
  InputError,
  desktopActions,
  parseStep,
  phrasesFromWords,
  type ScreenWord,
} from '../src/computer/desktop-input.ts';

describe('a bot operating its desktop', () => {
  it('turns actions into xdotool on the desktop display', () => {
    expect(buildInputCommand({ action: 'click', x: 20, y: 32 })).toBe(
      'DISPLAY=:99 xdotool mousemove 20 32 click 1',
    );
    expect(buildInputCommand({ action: 'right_click', x: 1, y: 2 })).toContain('click 3');
    expect(buildInputCommand({ action: 'key', keys: 'ctrl+s' })).toBe(
      'DISPLAY=:99 xdotool key --clearmodifiers -- ctrl+s',
    );
    expect(
      buildInputCommand({ action: 'scroll', x: 5, y: 5, direction: 'up', amount: 2 }),
    ).toContain('click --repeat 2 --delay 40 4');
  });

  it('drags in steps, since an instant jump is ignored by some programs', () => {
    const cmd = buildInputCommand({ action: 'drag', x: 100, y: 100, x2: 300, y2: 200 });
    expect(cmd).toContain('mousedown 1');
    expect(cmd.match(/mousemove/g)?.length).toBeGreaterThan(10);
    expect(cmd.trim().endsWith('mouseup 1')).toBe(true);
  });

  it('cannot be talked into running something else', () => {
    const typed = buildInputCommand({ action: 'type', text: `x'; rm -rf / #` });
    expect(typed).toContain(`-- 'x'"'"'; rm -rf / #'`);
    for (const keys of ['ctrl+s; rm -rf /', '$(reboot)', '`reboot`', 'a|b', 'a&b']) {
      expect(() => buildInputCommand({ action: 'key', keys })).toThrow(InputError);
    }
    expect(() => buildInputCommand({ action: 'click', x: '1; reboot', y: 2 })).toThrow(InputError);
    expect(() => buildInputCommand({ action: 'click', x: -1, y: 2 })).toThrow(InputError);
    expect(() => buildInputCommand({ action: 'click', x: 99999, y: 2 })).toThrow(InputError);
    expect(() => buildInputCommand({ action: 'shell' })).toThrow(InputError);
    expect(() => buildInputCommand({ action: 'type' })).toThrow(InputError);
  });

  it('reads the text on the screen into phrases with the centre of each', () => {
    const word = (key: string, left: number, w: number, text: string): ScreenWord => [
      key,
      left,
      770,
      w,
      20,
      text,
    ];
    const found = phrasesFromWords([
      word('1.1.1.1', 910, 26, 'Run'),
      word('1.1.1.1', 942, 26, 'DRC'),
      word('1.1.1.1', 700, 40, 'Close'),
      word('1.2.1.1', 760, 40, 'Other'),
    ]);
    expect(found).toEqual([
      { text: 'Run DRC', x: 939, y: 780 },
      { text: 'Close', x: 720, y: 780 },
      { text: 'Other', x: 780, y: 780 },
    ]);
    expect(findText(found, 'run drc')).toEqual({ text: 'Run DRC', x: 939, y: 780 });
    expect(findText(found, 'DRC')?.x).toBe(939);
    expect(findText(found, 'Inspect')).toBeUndefined();
    expect(findText(found, '  ')).toBeUndefined();
  });

  it('runs a step in one call and reads its one line of result', () => {
    const code = buildStepCode({ actions: ["xdotool key -- 'a'"], settle: true, read: true });
    expect(code).toContain('def reality_desk_step(job):');
    // The job travels as base64: nothing the model wrote is read as code.
    const job = /b64decode\('([^']*)'\)/.exec(code)?.[1] ?? '';
    expect(/^[A-Za-z0-9+/=]+$/.test(job)).toBe(true);
    expect(JSON.parse(Buffer.from(job, 'base64').toString())).toMatchObject({ settle: true });

    const r = parseStep(
      'noise\n' +
        JSON.stringify({
          windows: '* KiCad 9.0\n',
          words: [['a', 10, 10, 20, 10, 'File']],
          ms: { all: 300 },
        }),
    );
    expect(r).toMatchObject({ windows: '* KiCad 9.0\n', text: [{ text: 'File', x: 20, y: 15 }] });
    expect(() => parseStep('Traceback: no PIL')).toThrow(/no result/);
  });

  it('takes one action or a list of them, and checks the list first', () => {
    expect(desktopActions({ action: 'click', x: 1, y: 2 })).toEqual([
      { action: 'click', x: 1, y: 2 },
    ]);
    expect(
      desktopActions({
        actions: [
          { action: 'click', x: 1, y: 2 },
          { action: 'type', text: 'hi' },
        ],
      }),
    ).toHaveLength(2);
    expect(() => desktopActions({})).toThrow(InputError);
    expect(() => desktopActions({ actions: Array(11).fill({ action: 'key', keys: 'a' }) })).toThrow(
      /At most 10/,
    );
    expect(() => desktopActions({ actions: ['click'] })).toThrow(InputError);
    expect(() => desktopActions({ actions: [{ action: 'click_text' }] })).toThrow(/click_text/);
  });

  it('opens a desk program by name and waits for its window', () => {
    const cmd = buildInputCommand({ action: 'open', app: 'kicad' });
    expect(cmd).toContain('setsid kicad');
    expect(cmd).toContain("--name 'KiCad'");
    expect(cmd).toContain('windowactivate');
    expect(() => buildInputCommand({ action: 'open', app: 'rm -rf /' })).toThrow(InputError);
    expect(() => buildInputCommand({ action: 'open' })).toThrow(/browser, provebench/);
    expect(describeInput({ action: 'open', app: 'freecad' })).toBe('Opens FreeCAD');
  });

  it('says in words what it does, for the person watching', () => {
    expect(describeInput({ action: 'click_text', text: 'Run DRC' })).toBe('Clicks “Run DRC”');
    expect(describeInput({ action: 'key', keys: 'ctrl+s' })).toBe('Presses ctrl+s');
    expect(describeInput({ action: 'click', x: 1, y: 2 })).toBe('Clicks at 1, 2');
  });

  it('offers the tools to the model', () => {
    const names = TOOLS.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(['computer_screen', 'computer_input', 'recheck_board']),
    );
  });

  it('keeps only the newest screen picture in the conversation', () => {
    const picture = {
      type: 'image' as const,
      source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: 'AAAA' },
    };
    const convo: AgentMessage[] = [
      { role: 'user', content: 'hello' },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'a',
            content: [{ type: 'text', text: 'Windows: KiCad' }, picture],
          },
          { type: 'tool_result', tool_use_id: 'b', content: 'plain' },
        ],
      },
    ];
    forgetOldScreens(convo);
    const results = convo[1]!.content as { content: unknown }[];
    expect(JSON.stringify(convo)).not.toContain('AAAA');
    expect(results[0]!.content).toContain('Windows: KiCad');
    expect(results[1]!.content).toBe('plain');
  });
});
