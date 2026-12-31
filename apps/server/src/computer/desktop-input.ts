/**
 * Mouse and keyboard on a bot's desktop. The bot looks at its screen (computer_screen), then acts
 * (computer_input), the way a person does; this turns one action into xdotool calls. Everything
 * the model sends is checked here and quoted, since it ends up in a shell.
 */

import { readFileSync } from 'node:fs';

export const SCREEN_WIDTH = 1280;
export const SCREEN_HEIGHT = 1024;

const ACTIONS = [
  'click',
  'double_click',
  'right_click',
  'move',
  'drag',
  'scroll',
  'type',
  'key',
  'open',
] as const;

/**
 * The programs on the desk, opened by name instead of finding and double-clicking their icon:
 * one call instead of a look and a click. Each waits until its window shows (KiCad and FreeCAD
 * take most of a minute without a graphics card), or brings it to the front when it is open.
 */
export const DESK_APPS = {
  browser: { run: '/usr/local/bin/reality-browser', window: 'Chromium', title: 'the browser' },
  provebench: { run: '/usr/local/bin/provebench', window: 'provebench', title: 'Provebench' },
  freecad: { run: 'freecad', window: 'FreeCAD', title: 'FreeCAD' },
  kicad: { run: 'kicad', window: 'KiCad', title: 'KiCad' },
} as const;
export type DeskApp = keyof typeof DESK_APPS;

/** The toolkits (Qt, GTK) tell of their windows only when they are asked to at their start. */
export const READABLE = [
  'QT_ACCESSIBILITY=1',
  'QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1',
  'GTK_MODULES=gail:atk-bridge',
  'NO_AT_BRIDGE=0',
];

/** How long opening a program may take before the bot is told it is still starting. */
export const OPEN_WAIT_S = 75;

const deskApp = (v: unknown): DeskApp => {
  if (typeof v === 'string' && v in DESK_APPS) return v as DeskApp;
  throw new InputError(`Give the program to open: ${Object.keys(DESK_APPS).join(', ')}.`);
};
export type InputAction = (typeof ACTIONS)[number];

const quote = (s: string) => `'${s.replace(/'/g, `'"'"'`)}'`;

const coord = (v: unknown, max: number, name: string): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < 0 || n >= max) {
    throw new InputError(`${name} must be a pixel position from 0 to ${max - 1}.`);
  }
  return Math.round(n);
};

export class InputError extends Error {}

/** The clicks that may name a label instead of a position. */
const BUTTONS: Record<string, string> = {
  click: 'click',
  double_click: 'double_click',
  right_click: 'right_click',
};

/** At most this many actions in one call: after that the bot should look again. */
export const MAX_ACTIONS = 10;

/**
 * The actions of one computer_input call: one (action and its fields) or a list (actions), so a
 * bot that knows the next steps (click a field, type, press Return) does them in one model turn.
 */
export function desktopActions(input: Record<string, unknown>): Record<string, unknown>[] {
  const list: unknown[] = Array.isArray(input.actions)
    ? input.actions
    : input.action !== undefined
      ? [input]
      : [];
  if (list.length === 0) throw new InputError('Give an action, or actions: a list of them.');
  if (list.length > MAX_ACTIONS) {
    throw new InputError(`At most ${MAX_ACTIONS} actions at once; look at the screen in between.`);
  }
  return list.map((a) => {
    if (!a || typeof a !== 'object' || Array.isArray(a)) {
      throw new InputError('Each action is an object with an action field.');
    }
    const item = a as Record<string, unknown>;
    const label = typeof item.text === 'string' && item.text.trim() !== '';
    if (item.action === 'click_text' && !label) {
      throw new InputError('click_text needs the text of the label to click.');
    }
    // A click on a label, without a position, is meant as click_text; so is a double click.
    const click = typeof item.action === 'string' ? BUTTONS[item.action] : undefined;
    if (click && label && item.x === undefined && item.y === undefined) {
      return { ...item, action: 'click_text', button: click };
    }
    return item;
  });
}

/** One action in words, for the activity list the user watches. */
export function describeInput(input: Record<string, unknown>): string {
  const at = `at ${String(input.x)}, ${String(input.y)}`;
  const text = typeof input.text === 'string' ? input.text.slice(0, 80) : '';
  switch (input.action) {
    case 'click_text':
      return `Clicks “${text}”`;
    case 'click':
      return `Clicks ${at}`;
    case 'double_click':
      return `Double-clicks ${at}`;
    case 'right_click':
      return `Right-clicks ${at}`;
    case 'move':
      return `Moves the pointer ${at}`;
    case 'open':
      return typeof input.app === 'string' && input.app in DESK_APPS
        ? `Opens ${DESK_APPS[input.app as DeskApp].title}`
        : 'Opens a program';
    case 'drag':
      return `Drags from ${String(input.x)}, ${String(input.y)} to ${String(input.x2)}, ${String(input.y2)}`;
    case 'scroll':
      return `Scrolls ${input.direction === 'up' ? 'up' : 'down'} ${at}`;
    case 'type':
      return `Types “${text}”`;
    case 'key':
      return `Presses ${String(input.keys).slice(0, 60)}`;
    default:
      return 'Operates the desktop';
  }
}

/**
 * Keys as people and models call them, in the names X knows. xdotool passes over a name it does not
 * know and calls that a success: "Enter" pressed nothing, and the bot went on as if it had.
 */
const KEY_NAMES: Record<string, string> = {
  enter: 'Return',
  return: 'Return',
  esc: 'Escape',
  escape: 'Escape',
  del: 'Delete',
  delete: 'Delete',
  ins: 'Insert',
  insert: 'Insert',
  backspace: 'BackSpace',
  tab: 'Tab',
  space: 'space',
  spacebar: 'space',
  home: 'Home',
  end: 'End',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  arrowup: 'Up',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right',
  pageup: 'Page_Up',
  page_up: 'Page_Up',
  pgup: 'Page_Up',
  pagedown: 'Page_Down',
  page_down: 'Page_Down',
  pgdn: 'Page_Down',
  control: 'ctrl',
  ctrl: 'ctrl',
  shift: 'shift',
  alt: 'alt',
  option: 'alt',
  cmd: 'super',
  command: 'super',
  win: 'super',
  super: 'super',
  meta: 'super',
  plus: 'plus',
  '-': 'minus',
  '.': 'period',
  ',': 'comma',
  '/': 'slash',
  '=': 'equal',
};

/** "Ctrl+Shift+S Enter" as xdotool wants it: ctrl+shift+s Return. */
export function keyNames(keys: string): string {
  return keys
    .split(/\s+/)
    .map((chord) => {
      // The plus key itself: "ctrl++" and "+".
      const parts = chord.replace(/(^|\+)\+$/, '$1plus').split('+');
      const held = parts.length > 1;
      return parts
        .map((p) => {
          const known = KEY_NAMES[p.toLowerCase()];
          if (known) return known;
          // Held together with others a capital means the key, not shift as well.
          if (held && /^[A-Z]$/.test(p)) return p.toLowerCase();
          return /^f\d{1,2}$/i.test(p) ? p.toUpperCase() : p;
        })
        .join('+');
    })
    .join(' ');
}

/**
 * The shell command for one action on display :99. Throws InputError on anything malformed.
 * `readable`: a program opened now tells of its windows, also on a computer that started before
 * somebody asked for that.
 */
export function buildInputCommand(input: Record<string, unknown>, readable = false): string {
  const action = input.action as InputAction;
  if (!ACTIONS.includes(action)) {
    throw new InputError(`Unknown action. Use one of: ${ACTIONS.join(', ')}.`);
  }
  const at = () =>
    `mousemove ${coord(input.x, SCREEN_WIDTH, 'x')} ${coord(input.y, SCREEN_HEIGHT, 'y')}`;
  // Scrolling names no target as often as not: the middle of the screen is the program in front.
  if (action === 'scroll' && input.x === undefined && input.y === undefined) {
    return buildInputCommand({ ...input, x: SCREEN_WIDTH / 2, y: SCREEN_HEIGHT / 2 });
  }
  const xdo = (args: string) => `DISPLAY=:99 xdotool ${args}`;
  switch (action) {
    case 'move':
      return xdo(at());
    case 'click':
      return xdo(`${at()} click 1`);
    case 'double_click':
      return xdo(`${at()} click --repeat 2 --delay 120 1`);
    case 'right_click':
      return xdo(`${at()} click 3`);
    case 'scroll': {
      const down = input.direction !== 'up';
      const amount = Math.max(1, Math.min(20, Math.round(Number(input.amount) || 3)));
      return xdo(`${at()} click --repeat ${amount} --delay 40 ${down ? 5 : 4}`);
    }
    case 'drag': {
      // In small steps: programs like KiCad's 3D viewer ignore one instant jump.
      const x1 = coord(input.x, SCREEN_WIDTH, 'x');
      const y1 = coord(input.y, SCREEN_HEIGHT, 'y');
      const x2 = coord(input.x2, SCREEN_WIDTH, 'x2');
      const y2 = coord(input.y2, SCREEN_HEIGHT, 'y2');
      const steps = 40;
      const path = Array.from({ length: steps }, (_, i) => {
        const t = (i + 1) / steps;
        return `mousemove ${Math.round(x1 + (x2 - x1) * t)} ${Math.round(y1 + (y2 - y1) * t)} sleep 0.015`;
      }).join(' ');
      return xdo(`mousemove ${x1} ${y1} mousedown 1 sleep 0.1 ${path} mouseup 1`);
    }
    case 'type': {
      const text = typeof input.text === 'string' ? input.text : '';
      if (!text) throw new InputError('Give the text to type.');
      if (text.length > 2000) throw new InputError('At most 2000 characters at once.');
      // xdotool types a capital umlaut or accent small (Ä came out as ä): those go as shift and the
      // small letter's key, the text between them as it stands. A line break and a tab are the keys
      // a person presses: typed as characters, a spreadsheet put five lines into one cell.
      return text
        .replace(/\r\n?/g, '\n')
        .split(/([À-ÖØ-Þ\n\t])/)
        .filter(Boolean)
        .map((part) =>
          part === '\n' || part === '\t'
            ? xdo(`key --clearmodifiers -- ${part === '\n' ? 'Return' : 'Tab'}`)
            : /^[À-ÖØ-Þ]$/.test(part)
              ? xdo(
                  `key --clearmodifiers -- shift+U00${part.toLowerCase().charCodeAt(0).toString(16).toUpperCase()}`,
                )
              : xdo(`type --clearmodifiers --delay 15 -- ${quote(part)}`),
        )
        .join(' && ');
    }
    case 'open': {
      const app = DESK_APPS[deskApp(input.app)];
      const find = `xdotool search --onlyvisible --name '${app.window}' 2>/dev/null | tail -1`;
      // Already open: to the front. Otherwise started apart from this call, and waited for.
      return (
        `export DISPLAY=:99; w=$(${find}); ` +
        `if [ -n "$w" ] && [ '${app.run}' != '/usr/local/bin/reality-browser' ]; then xdotool windowactivate "$w"; exit 0; fi; ` +
        `cd ~ && ${readable ? `${READABLE.join(' ')} ` : ''}setsid ${app.run} >/dev/null 2>&1 < /dev/null & ` +
        `i=0; while [ $i -lt ${OPEN_WAIT_S * 10} ]; do w=$(${find}); [ -n "$w" ] && exit 0; sleep 0.1; i=$((i+1)); done; ` +
        `echo '${app.title} is still starting'; exit 0`
      );
    }
    case 'key': {
      const keys = typeof input.keys === 'string' ? input.keys.trim() : '';
      if (!/^[A-Za-z0-9_+ .,/=-]{1,120}$/.test(keys)) {
        throw new InputError('Give keys like "ctrl+s", "Return" or "alt+3 Escape".');
      }
      // A name X does not know is a failed action, not a key that was pressed.
      return (
        `out=$(${xdo(`key --clearmodifiers -- ${keyNames(keys)}`)} 2>&1); code=$?; echo "$out"; ` +
        `case "$out" in *"No such key"*) exit 3;; esac; exit $code`
      );
    }
  }
}

/**
 * One step on the desktop runs on the computer in a single call (desk-step.py, in a Python
 * session kept there): the actions, a wait until the screen is calm, the window list and the text
 * on the screen. Six shell calls with a fixed wait and a full-screen OCR each time took 8.4 s per
 * action; text is now read only where the screen changed.
 */
const POINTER_SCRIPT = readFileSync(new URL('./desk-pointer.py', import.meta.url), 'utf8');
const STEP_SCRIPT = `${POINTER_SCRIPT}\n${readFileSync(new URL('./desk-step.py', import.meta.url), 'utf8')}`;

/** Gives the pointer its look when a computer starts, before the first program takes up the old one. */
export const DRESS_POINTER = `echo ${Buffer.from(`${POINTER_SCRIPT}\ndress_pointer()\n`, 'utf8').toString('base64')} | base64 -d | python3 - >/dev/null 2>&1`;

export interface StepJob {
  /** A shell command run first (e.g. bringing KiCad's menus back). */
  pre?: string;
  /** Commands from buildInputCommand, run in order. */
  actions: string[];
  /** Wait after the actions until the screen is calm. */
  settle: boolean;
  /** Read the text on the screen. */
  read: boolean;
  /** Read all of it again in several ways, and keep what any of them found (about a second). */
  deep?: boolean;
}

/** The Python code for one step. The job travels as base64, so nothing in it is read as code. */
export function buildStepCode(job: StepJob): string {
  const arg = Buffer.from(JSON.stringify(job), 'utf8').toString('base64');
  return `${STEP_SCRIPT}\nprint(json.dumps(reality_desk_step(json.loads(base64.b64decode('${arg}')))))\n`;
}

export interface ScreenText {
  text: string;
  x: number;
  y: number;
  /** Its words with their boxes, so that a click can aim at one of them. */
  words?: ScreenWord[];
}

/** A word as the step reads it: [line key, left, top, width, height, text], in screen pixels. */
export type ScreenWord = [string, number, number, number, number, string];

export interface StepResult {
  windows: string;
  text: ScreenText[];
  failed?: { index: number; code: number; output: string };
  ms: Record<string, number>;
}

/** The step's one line of JSON; throws if there is none (the computer could not run it). */
export function parseStep(output: string): StepResult {
  const line = output
    .trim()
    .split('\n')
    .reverse()
    .find((l) => l.startsWith('{'));
  if (!line) throw new Error(`The desktop step printed no result: ${output.slice(-300)}`);
  const r = JSON.parse(line) as {
    windows?: string;
    words?: ScreenWord[];
    failed?: StepResult['failed'];
    ms?: Record<string, number>;
  };
  return {
    windows: r.windows ?? '',
    text: phrasesFromWords(r.words ?? []),
    ...(r.failed ? { failed: r.failed } : {}),
    ms: r.ms ?? {},
  };
}

/**
 * Words into phrases: neighbouring words on one line become one phrase ("Run DRC"), each with the
 * pixel centre of its words, which is where a click belongs.
 */
export function phrasesFromWords(words: ScreenWord[]): ScreenText[] {
  const out: ScreenText[] = [];
  let run: ScreenWord[] = [];
  const flush = () => {
    if (run.length === 0) return;
    const left = Math.min(...run.map((w) => w[1]));
    const right = Math.max(...run.map((w) => w[1] + w[3]));
    const top = Math.min(...run.map((w) => w[2]));
    const bottom = Math.max(...run.map((w) => w[2] + w[4]));
    out.push({
      text: run.map((w) => w[5]).join(' '),
      x: Math.round((left + right) / 2),
      y: Math.round((top + bottom) / 2),
      ...(run.length > 1 ? { words: run } : {}),
    });
    run = [];
  };
  for (const w of words) {
    const prev = run[run.length - 1];
    const gap = prev ? w[1] - (prev[1] + prev[3]) : 0;
    const near = prev && prev[0] === w[0] && gap > -3 && gap < w[4] * 1.2;
    if (!near) flush();
    run.push(w);
  }
  flush();
  return out;
}

/** A label as it is compared: without case, accents, trailing dots and other marks. */
const plain = (t: string) =>
  t
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Letters a reader mixes up, made the same: Il1|, O0, rn and m. */
const blurred = (t: string) =>
  plain(t)
    .replace(/[il1|]/g, 'l')
    .replace(/0/g, 'o')
    .replace(/rn/g, 'm')
    .replace(/\s+/g, '');

/** The words of a phrase that make up the wanted label, as a place of their own. */
function within(p: ScreenText, wanted: string, same: (t: string) => string): ScreenText[] {
  const words = p.words ?? [];
  const target = same(wanted);
  const out: ScreenText[] = [];
  for (let a = 0; a < words.length; a++) {
    for (let b = a + 1; b <= words.length; b++) {
      const part = words.slice(a, b);
      if (same(part.map((w) => w[5]).join(' ')) !== target) continue;
      const hit = phrasesFromWords(part.map((w) => ['', ...w.slice(1)] as ScreenWord));
      // Read as one phrase, so its parts lie together: one box around them.
      const box = hit.length === 1 ? hit[0] : undefined;
      if (box) out.push(box);
      break;
    }
  }
  return out;
}

/**
 * Every place where a text stands on the screen, the best kind of match only: the whole phrase;
 * then the words inside a longer one ("View" in a menu bar that was read as one line), aimed at
 * themselves and not at the middle of the line; then the same with the letters a reader mixes up;
 * then a part of a word.
 */
export function findAll(found: ScreenText[], wanted: string): ScreenText[] {
  if (!plain(wanted)) {
    const raw = wanted.trim();
    return raw ? found.filter((f) => f.text.trim() === raw) : [];
  }
  for (const same of [plain, blurred]) {
    const target = same(wanted);
    // Two letters mixed up make another word: short labels are matched as they stand.
    if (same === blurred && target.length < 4) continue;
    const whole = found.filter((f) => same(f.text) === target);
    if (whole.length) return whole;
    const inside = found.flatMap((f) => within(f, wanted, same));
    if (inside.length) return inside;
  }
  const target = plain(wanted);
  if (target.length < 3) return [];
  return found
    .filter((f) => plain(f.text).includes(target))
    .map((f) => {
      const word = f.words?.find((w) => plain(w[5]).includes(target));
      return word ? (phrasesFromWords([word])[0] ?? f) : f;
    });
}

/** Where a text is on the screen: the first of its places, reading from the top. */
export const findText = (found: ScreenText[], wanted: string): ScreenText | undefined =>
  findAll(found, wanted)[0];

/** Lists the open windows, so a bot knows what is on screen and which program is in front. */
export const WINDOWS_COMMAND = `DISPLAY=:99 sh -c 'A=$(xdotool getactivewindow 2>/dev/null); for w in $(xdotool search --onlyvisible --name ".+" 2>/dev/null); do n=$(xdotool getwindowname $w 2>/dev/null); [ "$w" = "$A" ] && echo "* $n" || echo "  $n"; done' | sort -u`;
