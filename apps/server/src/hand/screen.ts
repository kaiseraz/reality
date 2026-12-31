/**
 * What the local hand sees and how it speaks: the front window as a list of named elements, and
 * short lines for the steps ("press 5 "Save""). The little model was trained on exactly this form,
 * so its wording is not to be polished here.
 */

export interface Element {
  role: string;
  name: string;
  value?: string | undefined;
  /** What a list offers. */
  opts?: string[] | undefined;
  focused?: boolean | undefined;
  selected?: boolean | undefined;
  /** How something drawn as a button is styled: it changes when it is chosen. */
  look?: string | undefined;
  disabled?: boolean | undefined;
  /** A list of which several may be chosen. */
  many?: boolean | undefined;
  /** What stands beside a button that is there more than once, or alone in a small box. */
  row?: string | undefined;
  /** It stands in the part of the page that shows. */
  in?: boolean | undefined;
}

export interface Screen {
  title: string;
  url: string;
  els: Element[];
  scrollY?: number;
  error?: string;
}

export interface Done {
  ok?: boolean;
  error?: string;
  /** What the field holds after it was filled. */
  value?: string;
  /** What the page asked in a box of its own, answered as the plan says. */
  answered?: string;
}

/** The hands inside the bot's computer. */
export interface Hands {
  call<T>(path: string, body?: Record<string, unknown>): Promise<T>;
  /** Where these words stand on the picture of the desktop. */
  find?(text: string): Promise<{ x: number; y: number }[]>;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const low = (s: unknown) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

const cut = (s: unknown, n: number) =>
  [
    ...String(s ?? '')
      .replace(/\s+/g, ' ')
      .trim(),
  ]
    .slice(0, n)
    .join('')
    .trim();

/** The first words of a name: how the model repeats which element it means. */
export const short = (s: unknown) => cut(cut(s, 80).split(' ').slice(0, 4).join(' '), 40);

export const quote = (s: unknown) =>
  `"${String(s ?? '')
    .replace(/[\\"]/g, '\\$&')
    .replace(/\n/g, '\\n')}"`;

/** The values a plan names exactly, in quotation marks of any kind. */
export const quoted = (text: string) =>
  [...text.matchAll(/"([^"]+)"|“([^”]+)”|„([^“”]+)[“”]/g)].map((m) =>
    (m[1] ?? m[2] ?? m[3] ?? '').trim(),
  );

const FILL = new Set('the and for with from into this that you can could please'.split(' '));
const wordsOf = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 3 && !FILL.has(w)),
  );

const PRESSABLE = /button|link|field|area|box|menu_item|tab|slider/;
export const isPressable = (e: Element) => PRESSABLE.test(e.role);
export const isText = (e: Element) => /static_text|heading/.test(e.role);
export const isTick = (e: Element) => /check_box|radio/.test(e.role);

/** So many elements go to the model: what the task speaks of first, then what can be used. */
const MOST_LINES = 70;

/** The screen as the model reads it, one element per line under its number. */
export function screenLines(screen: Screen, task: string, most = MOST_LINES): string[] {
  const wanted = wordsOf(task);
  const rows: { i: number; line: string; score: number }[] = [];
  let last = '';
  screen.els.forEach((e, i) => {
    const usable = isPressable(e);
    const text = e.role === 'static_text';
    if (!e.name && ((!usable && !e.value) || e.role === 'link')) return;
    if (text && e.name === last) return;
    let line = `${i} ${e.role} ${quote(cut(e.name, text ? 300 : 80))}`;
    if (e.role === 'secure_text_field') line += ' secure';
    else if (e.value !== undefined && e.value !== null)
      line += ` =${quote(cut(e.value, e.role === 'text_area' ? 300 : 80))}`;
    if (e.opts && e.opts.length > 1) line += offered(e.opts);
    if (e.focused) line += ' focused';
    if (e.selected) line += ' selected';
    if (e.disabled) line += ' disabled';
    const hits = [...wordsOf(e.name)].filter((w) => wanted.has(w)).length;
    const kind = !e.name ? 0 : e.role === 'link' ? 1 : usable ? 3 : e.role === 'heading' ? 1 : 0;
    const score =
      4 * Math.min(2, hits) + (e.in ? 3 : 0) + kind + (e.value ? 1 : 0) + (e.opts ? 2 : 0);
    rows.push({ i, line, score });
    last = e.name;
  });
  const kept = [...rows]
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, most)
    .sort((a, b) => a.i - b.i)
    .map((r) => r.line);
  if (kept.length < rows.length)
    kept.push(`(${rows.length - kept.length} more elements not shown)`);
  return kept;
}

function offered(opts: string[]): string {
  let text = '';
  let n = 0;
  for (const o of opts) {
    if (text.length + o.length > 260) break;
    text += (n++ ? ' | ' : '') + o;
  }
  return ` one of: ${text}${n < opts.length ? ` | ... (${opts.length})` : ''}`;
}

export type Step =
  | { do: 'press' | 'double' | 'menu'; n: number; label: string; line: string }
  | { do: 'set'; n: number; label: string; text: string; line: string }
  | { do: 'type'; text: string; line: string }
  | { do: 'key'; key: string; line: string }
  | { do: 'scroll'; up: boolean; line: string }
  | { do: 'go'; url: string; line: string }
  | { do: 'note'; text: string; line: string }
  | { do: 'done' | 'ask'; text: string; line: string }
  | { do: 'wait' | 'open' | 'bad'; line: string };

const STR = '"((?:[^"\\\\]|\\\\.)*)"';
const PRESS = new RegExp(`^(press|double|menu) (\\d+)(?: ${STR})?`);
const SET = new RegExp(`^set (\\d+) ${STR} = ${STR}`);
const TYPE = new RegExp(`^type ${STR}`);
const GO = new RegExp(`^go ${STR}`);
const NOTE = new RegExp(`^note ${STR}`);
const plainText = (s = '') =>
  s.replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));

/** The model's lines as steps; what is no step stays as one that fails. */
export function readSteps(text: string): Step[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line): Step => {
      let m = PRESS.exec(line);
      if (m) return { do: m[1] as 'press', n: Number(m[2]), label: plainText(m[3]), line };
      m = SET.exec(line);
      if (m)
        return { do: 'set', n: Number(m[1]), label: plainText(m[2]), text: plainText(m[3]), line };
      m = TYPE.exec(line);
      if (m) return { do: 'type', text: plainText(m[1]), line };
      m = /^key (.+)$/.exec(line);
      if (m) return { do: 'key', key: (m[1] ?? '').replace(/"/g, ''), line };
      m = /^scroll (up|down)/.exec(line);
      if (m) return { do: 'scroll', up: m[1] === 'up', line };
      m = GO.exec(line);
      if (m) return { do: 'go', url: plainText(m[1]), line };
      m = NOTE.exec(line);
      if (m) return { do: 'note', text: plainText(m[1]), line };
      m = /^(done|ask)\b ?(.*)$/.exec(line);
      if (m) return { do: m[1] as 'done', text: m[2] ?? '', line };
      if (line.startsWith('wait')) return { do: 'wait', line };
      if (line.startsWith('open ')) return { do: 'open', line };
      return { do: 'bad', line };
    });
}
