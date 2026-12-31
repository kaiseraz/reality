import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '../src/chat/model.ts';
import { forgetOldScreens, screensIn } from '../src/chat/screens.ts';
import { TOOLS } from '../src/chat/tools.ts';
import {
  buildInputCommand,
  buildStepCode,
  describeInput,
  findAll,
  findText,
  InputError,
  desktopActions,
  keyNames,
  parseStep,
  phrasesFromWords,
  type ScreenWord,
  DRESS_POINTER,
} from '../src/computer/desktop-input.ts';

describe('a bot operating its desktop', () => {
  it('turns actions into xdotool on the desktop display', () => {
    expect(buildInputCommand({ action: 'click', x: 20, y: 32 })).toBe(
      'DISPLAY=:99 xdotool mousemove 20 32 click 1',
    );
    expect(buildInputCommand({ action: 'right_click', x: 1, y: 2 })).toContain('click 3');
    const open = { action: 'open', app: 'freecad' };
    expect(buildInputCommand(open)).toContain('cd ~ && setsid freecad');
    expect(buildInputCommand(open, true)).toMatch(/&& QT_ACCESSIBILITY=1 .*=0 setsid freecad/);
    expect(buildInputCommand({ action: 'key', keys: 'ctrl+s' })).toContain(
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

  it('brings the pointer along: its look and the glide to where an action starts', () => {
    const code = buildStepCode({ actions: [], settle: false, read: false });
    expect(code).toContain('def glide(');
    expect(code).toContain('pointer_to(cmd)');
    // The glide reads the command: what is built here must be what it looks for.
    const start = /re\.match\(r"([^"]+)"/.exec(code)?.[1] ?? 'missing';
    for (const action of ['move', 'click', 'double_click', 'right_click', 'scroll', 'drag']) {
      const cmd = buildInputCommand({ action, x: 12, y: 34, x2: 56, y2: 78, direction: 'up' });
      expect(new RegExp(`^${start}`).exec(cmd)?.slice(1)).toEqual(['12', '34']);
    }
    expect(new RegExp(`^${start}`).test(buildInputCommand({ action: 'type', text: 'a' }))).toBe(
      false,
    );
    const dress = Buffer.from(/echo (\S+)/.exec(DRESS_POINTER)?.[1] ?? '', 'base64').toString();
    expect(dress.trim().endsWith('dress_pointer()')).toBe(true);
  });

  it('cannot be talked into running something else', () => {
    const typed = buildInputCommand({ action: 'type', text: `x'; rm -rf / #` });
    expect(typed).toContain(`-- 'x'"'"'; rm -rf / #'`);
    // Line breaks and tabs are keys: a spreadsheet goes to the next cell with them.
    expect(buildInputCommand({ action: 'type', text: '6\r\n10\t5' })).toBe(
      ["type --clearmodifiers --delay 15 -- '6'", 'key --clearmodifiers -- Return']
        .concat(["type --clearmodifiers --delay 15 -- '10'", 'key --clearmodifiers -- Tab'])
        .concat("type --clearmodifiers --delay 15 -- '5'")
        .map((c) => `DISPLAY=:99 xdotool ${c}`)
        .join(' && '),
    );
    // A capital umlaut goes as shift and its key, or it would arrive small.
    expect(buildInputCommand({ action: 'type', text: 'x Ä5' })).toBe(
      "DISPLAY=:99 xdotool type --clearmodifiers --delay 15 -- 'x ' && " +
        'DISPLAY=:99 xdotool key --clearmodifiers -- shift+U00E4 && ' +
        "DISPLAY=:99 xdotool type --clearmodifiers --delay 15 -- '5'",
    );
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
    expect(found).toMatchObject([
      { text: 'Run DRC', x: 939, y: 780 },
      { text: 'Close', x: 720, y: 780 },
      { text: 'Other', x: 780, y: 780 },
    ]);
    expect(findText(found, 'run drc')).toMatchObject({ text: 'Run DRC', x: 939, y: 780 });
    // On the word itself, not on the middle of the phrase it stands in.
    expect(findText(found, 'DRC')?.x).toBeGreaterThan(945);
    expect(findText(found, 'Inspect')).toBeUndefined();
    expect(findText(found, '  ')).toBeUndefined();
  });

  it('clicks the word in a menu bar that was read as one line', () => {
    const bar = 'File Edit View Tools Macro Windows Help'
      .split(' ')
      .map((t, i): ScreenWord => ['1.1.1.1', 10 + i * 40, 20, 32, 14, t]);
    const found = phrasesFromWords(bar);
    expect(found).toHaveLength(1);
    expect(findText(found, 'View')).toMatchObject({ text: 'View', x: 106, y: 27 });
    expect(findText(found, 'help')).toMatchObject({ x: 266 });
    expect(findText(found, 'tools macro')).toMatchObject({ x: 166 });
    expect(findText(found, 'Place')).toBeUndefined();
  });

  it('finds a label the reader got slightly wrong, and says when it stands twice', () => {
    const at = (text: string, x: number) => ({ text, x, y: 50 });
    expect(findText([at('Fiie name', 1), at('Save As...', 2)], 'Save as…')?.x).toBe(2);
    expect(findText([at('Fiie name', 1)], 'File name')?.x).toBe(1);
    expect(findText([at('Prüfen', 1)], 'prufen')?.x).toBe(1);
    expect(findAll([at('OK', 1), at('OKAY', 2), at('OK', 3)], 'ok').map((f) => f.x)).toEqual([
      1, 3,
    ]);
    // A short label is never guessed: "In" is not "ln", and "On" is no part of "Icon".
    expect(findAll([at('ln', 1)], 'In')).toEqual([]);
    expect(findAll([at('Icon', 1)], 'On')).toEqual([]);
    expect(findAll([at('+', 4)], '+')).toHaveLength(1);
  });

  it('knows keys by the names people give them', () => {
    expect(keyNames('Enter')).toBe('Return');
    expect(keyNames('Ctrl+Shift+S Esc')).toBe('ctrl+shift+s Escape');
    expect(keyNames('ctrl++ ctrl+- F5 f12')).toBe('ctrl+plus ctrl+minus F5 F12');
    expect(keyNames('A PageDown Page_Down alt+3')).toBe('A Page_Down Page_Down alt+3');
    // One X does not know fails instead of passing for a key that was pressed.
    expect(buildInputCommand({ action: 'key', keys: 'Entr' })).toContain('No such key');
  });

  it('takes a click on a label for what it means', () => {
    expect(desktopActions({ action: 'double_click', text: 'board.kicad_pcb' })).toEqual([
      { action: 'click_text', button: 'double_click', text: 'board.kicad_pcb' },
    ]);
    expect(desktopActions({ action: 'click', text: 'OK', x: 1, y: 2 })[0]?.action).toBe('click');
    expect(buildInputCommand({ action: 'scroll', direction: 'down' })).toContain(
      'mousemove 640 512 click',
    );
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

  it('takes old screen pictures out of the conversation, and nothing else', () => {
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
          {
            type: 'tool_result',
            tool_use_id: 'c',
            content: [{ type: 'tool_reference', tool_name: 'run_python' }],
          },
        ],
      },
    ];
    expect(screensIn(convo)).toBe(1);
    forgetOldScreens(convo);
    expect(screensIn(convo)).toBe(0);
    const results = convo[1]!.content as { content: unknown }[];
    expect(JSON.stringify(convo)).not.toContain('AAAA');
    expect(results[0]!.content).toContain('Windows: KiCad');
    expect(results[1]!.content).toBe('plain');
    expect(results[2]!.content).toEqual([{ type: 'tool_reference', tool_name: 'run_python' }]);
  });
});
