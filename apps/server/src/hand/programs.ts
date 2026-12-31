import type { LittleModel } from './local-model.ts';
import { clauses, type Direct, place, readDirect } from './on-screen.ts';
import {
  type Done,
  type Element,
  low as plainLow,
  quote,
  quoted,
  type Screen,
  sleep,
} from './screen.ts';
import type { End, Job, Result } from './web.ts';

/**
 * Programs with menus (FreeCAD, KiCad and whatever else a bot installs). Nothing about any program
 * stands here: the program itself lists its menu commands, the little model picks one for each step
 * of the bot's plan, and the hands start it, fill the window that comes up from the plan's own words
 * and read what the program answers. A value that finds no field is said, never dropped.
 */

const SPLIT = `You split a task in a computer program into its single steps, in order, one per line, each one command of the program. Keep names, numbers and paths as they are. Add nothing that is not asked for. When a window is filled in with several values, that is one step together with opening it.
Example. Task: In a new drawing, use the Sketch workbench to add a circle with radius 5 mm, then print it to /tmp/a.pdf
- new drawing
- switch to the workbench Sketch
- add a circle with radius 5 mm
- print to /tmp/a.pdf
Example. Task: Start a new letter called "Hello" in the folder /tmp/x
- new letter called "Hello" in the folder /tmp/x
The steps are menu commands of the window, never typed commands of a terminal.`;
const PICK =
  'You pick the menu command of a program that carries out one step. "command" is its number; 0 when none of them does it.';
const REFUSED =
  'A program showed a message after a step. "refused" is true when the message says that the step was not carried out because something is wrong or missing, false when it only informs.';
const ANSWER =
  'A program asks something while a task is carried out. "button" is the number of the answer that carries the task on without losing work. An offer the task does not speak of (updates, tips, sign-in, statistics) is declined.';
const FILL_IN =
  'You fill in a window of a program. Give a line for each field the step names a value for: the number of the field, " = " and the value from the step. Leave out every other field.';
const FIRST_OFF =
  'A command of a program is switched off because something is missing. Write the one step that has to be done first, a few words, as a command of the program, and nothing else. Most often a new document has to be there first, or something has to be selected.';
const FIRST_REFUSED =
  'A program refused a command and said why. Write the one step that has to be done first, a few words, as a command of the program, and nothing else.';

const TIME_MS = 170_000;
const ROUNDS = 40;
/** So often something else may have to come first before the plan is given up. */
const FIXES = 4;
/** A dialog has few things in it; a program's main window has many. */
const DIALOG_MOST = 90;

const GOES_ON =
  /^(ok|save|open|create|apply|finish|yes|next|select|choose|speichern|öffnen|anwenden|fertig|ja|weiter)$/i;
const TURNS_BACK = /^(cancel|abbrechen|discard|no|nein|close|schließen|help|hilfe)$/i;
const FILE_BUTTON = /^(save|open|create|ok|speichern|öffnen)$/i;
const CANCEL = /^(cancel|abbrechen)$/i;
const ELSEWHERE =
  /^(learn|read more|more info|help|visit|website|donate|contribute|mehr erfahren|spenden|hilfe)\b/i;
const CLOSE = /^(close|schließen)$/i;
const OPENS = /^(open|show|display|öffne|zeige)\b/i;
/** A step that only fills in what the step before it opened. */
const INTO =
  /^(select|choose|pick|set|enter|type|fill|name|with|make|use|give|put|wähle|setze|stelle)\b/i;

/** What nearly every program calls the same: one such command, and there is nothing to pick. */
const CUSTOM: [RegExp, RegExp][] = [
  [
    /\b(new|neues?|empty|leeres?)\s+(document|file|drawing|dokument|datei|zeichnung)\b/i,
    /^(new|neu)( (document|file|drawing|dokument|datei))?$/i,
  ],
  [
    /^save\b.*\b(as|to|under|in)\b|^speicher.*\b(als|unter)\b/i,
    /^(save as|speichern (als|unter))$/i,
  ],
  [/^export/i, /^export(ieren)?$/i],
  [/^select (all|everything)$|^alles auswählen$/i, /^(select all|alles auswählen)$/i],
  [/^undo\b|^(mache )?rückgängig/i, /^(undo|rückgängig)$/i],
];

const FILLERS = new Set(
  'the a an to of in on with and for into from it its is or der die das ein eine in mit und zu im den'.split(
    ' ',
  ),
);
const low = (s: unknown) =>
  plainLow(
    String(s ?? '')
      .replace(/…|\.\.\.$/g, '')
      .replace(/&/g, ''),
  )
    .replace(/[:*]+$/, '')
    .trim();

/** The words that count in a step or a name. */
export const keywords = (text: string) => [
  ...new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}.+-]+/u)
      .map((w) => w.replace(/^[.+-]+|[.-]+$/g, ''))
      .filter((w) => w.length > 1 && !FILLERS.has(w)),
  ),
];

/** The same word in another form: "ellipsoid" and "ellipsoids", "export" and "exporting". */
const alike = (a: string, b: string) =>
  a === b ||
  (a.length > 3 &&
    b.length > 3 &&
    a.startsWith(b.slice(0, Math.max(4, b.length - 3))) &&
    b.startsWith(a.slice(0, Math.max(4, a.length - 3))));

export const pathsIn = (text: string) =>
  [...text.matchAll(/(?:^|[\s"'(])([~/][\w.+/-]+)/g)].map((m) =>
    (m[1] ?? '').replace(/\.$/, '').replace(/^~\//, '/home/gem/'),
  );
const noPaths = (text: string) => text.replace(/[~/][\w./-]*\/[\w./-]*/g, ' ');

/** Keys that mean the same in nearly every program, for one that has no menu to read. */
const KEYS: [RegExp, string][] = [
  [/^save\b.*\b(as|to|under|in)\b|^speicher.*\b(als|unter)\b/i, 'ctrl+shift+s'],
  [/^(save|speicher)/i, 'ctrl+s'],
  [/\b(new|neues?)\s+(document|file|dokument|datei)\b/i, 'ctrl+n'],
  [/\breplace\b|\bersetzen\b/i, 'ctrl+h'],
  [/\b(find|search|suchen)\b/i, 'ctrl+f'],
  [/^select (all|everything)$|^alles auswählen$/i, 'ctrl+a'],
  [/^undo\b|rückgängig/i, 'ctrl+z'],
  [/^redo\b|wiederholen/i, 'ctrl+shift+z'],
  [/^(open|öffne)\b.*\b(file|document|datei|dokument)\b/i, 'ctrl+o'],
  [/^(print|drucke)/i, 'ctrl+p'],
];

interface Pair {
  /** "radius 2": the name itself ends with a number. */
  label?: string;
  words: string[];
  value: string;
  unit: string | undefined;
}

/** "height 25", "height of 25 mm", "radius to 5": which value goes where, as the step says it. */
export const valuePairs = (text: string): Pair[] =>
  [
    ...noPaths(text)
      .replace(/"/g, ' ')
      .matchAll(
        /(\p{L}[\p{L} ]*?(?: \d(?=\s*(?:=|:|of|to|von|auf)\s*-?\d))?)\s*(?:=|:|\bof\b|\bto\b|\bvon\b|\bauf\b)?\s*(-?\d+(?:[.,]\d+)?)\s*(mm|cm|m|°|deg)?(?![\p{L}\d])/gu,
      ),
  ]
    .map((m) => ({
      words: keywords(m[1] ?? '').slice(-2),
      value: (m[2] ?? '').replace(',', '.'),
      unit: m[3],
      ...(/ \d$/.test(m[1] ?? '') ? { label: /\p{L}+ \d$/u.exec(m[1] ?? '')?.[0] ?? '' } : {}),
    }))
    .filter((p) => p.words.length);

interface Command {
  path: string;
  on: boolean;
}
interface At {
  e: Element;
  n: number;
}
interface Task {
  text: string;
  tries: number;
  /** Commands that turned out to be the wrong ones. */
  not: string[];
  /** The program asked for this one itself. */
  fix?: boolean;
  half?: boolean;
  again?: boolean;
}
type Filled = 'ok' | 'none' | 'ask' | 'said' | 'wrong';

const isField = (e: Element) => /field|area|combo/.test(e.role);
const isButton = (e: Element) => e.role === 'button';
const kindOf = (e: Element) => `${e.role}|${e.name}`;
const at = (els: Element[]): At[] => els.map((e, n) => ({ e, n }));
const print = (s: Screen) =>
  JSON.stringify([s.title, s.els.map((e) => [e.name, e.value, e.disabled])]);
export const isDialog = (s: Screen) =>
  s.els.length < DIALOG_MOST &&
  !s.els.some(
    (e) => e.role === 'menu_item' || (isButton(e) && /^(minimi[sz]e|minimieren)$/i.test(e.name)),
  ) &&
  s.els.some(isButton);

const lastOf = (path: string) => path.split(' > ').at(-1) ?? path;

/** The program's commands that could do this step, best first. */
export function candidates(
  step: string,
  plan: string,
  commands: Command[],
): (Command & { score: number })[] {
  const words = keywords(noPaths(step));
  const all = keywords(noPaths(plan));
  const hits = (set: string[], by: string[]) =>
    by.filter((x) => set.some((y) => alike(x, y))).length;
  return commands
    .map((c) => {
      const last = keywords(low(lastOf(c.path)));
      const whole = last.length && last.every((x) => words.some((y) => alike(x, y))) ? 2 : 0;
      const score =
        3 * hits(last, words) +
        hits(keywords(low(c.path)), words) +
        0.4 * hits(last, all) -
        0.15 * last.length +
        whole;
      return { ...c, score };
    })
    .filter((c) => c.score > 0.3)
    .sort((a, b) => b.score - a.score)
    .slice(0, 14);
}

export class ProgramHand {
  private readonly did: string[] = [];
  private readonly plan: string;
  private readonly model: LittleModel;
  private queue: Task[] = [];
  private program = '';
  private told = '';
  private acts = 0;
  private fixes = 0;
  private readonly tried: string[] = [];
  private readonly idle = new Set<string>();

  constructor(private readonly job: Job) {
    this.plan = job.steps.join('. ');
    this.model = job.model;
  }

  private async look(): Promise<Screen> {
    let s: Screen = { title: '', url: '', els: [] };
    for (let i = 0; i < 12; i++) {
      s = { ...s, ...(await this.job.hands.call<Screen>('/n/see')) };
      if (s.els.length) return s;
      await sleep(300);
    }
    return s;
  }

  private async commands(): Promise<Command[]> {
    return (await this.job.hands.call<{ cmds?: Command[] }>('/n/menus')).cmds ?? [];
  }

  private async step(body: Record<string, unknown>, says: string): Promise<Done> {
    await this.job.before(says);
    this.acts++;
    return this.job.hands.call<Done>('/n/act', body);
  }

  private async press(s: Screen, n: number): Promise<Done> {
    const name = s.els[n]?.name ?? '';
    const out = await this.step({ do: 'press', n }, `presses ${quote(name)}`);
    this.did.push(`press ${quote(name)}${out.error ? ` -> failed: ${out.error}` : ''}`);
    await sleep(500);
    return out;
  }

  /** Fills a field and believes only what the field then holds. */
  private async set({ e, n }: At, text: string): Promise<boolean> {
    const out = await this.step({ do: 'set', n, text }, `sets ${quote(e.name)} to ${quote(text)}`);
    const number = (s: string) => /-?\d+(?:[.,]\d+)?/.exec(s)?.[0].replace(',', '.');
    const want = number(text);
    const kept = out.value === undefined ? undefined : number(out.value);
    const lost =
      !out.error && out.value !== undefined && want && /^-?\d/.test(text)
        ? Number(kept) !== Number(want)
        : false;
    const why = out.error ?? (lost ? `the field holds "${String(out.value).slice(0, 40)}"` : '');
    this.did.push(`set ${quote(e.name)} = ${quote(text)}${why ? ` -> failed: ${why}` : ''}`);
    return !why;
  }

  private result(end: End): Result {
    const last = this.did.at(-1) ?? 'nothing';
    const says =
      end === 'done'
        ? 'every step was carried out.'
        : end === 'ask'
          ? 'the program wants a name and a place for a file, and the plan gives none.'
          : `it got as far as: ${last}. ${this.queue[0] ? `Not done: ${this.queue.map((q) => q.text).join('; ')}.` : ''}`;
    return { end, says, did: this.did, came: this.told ? [this.told] : [], acts: this.acts };
  }

  async run(): Promise<Result> {
    const until = Date.now() + TIME_MS;
    const start = await this.look();
    if (!start.els.length) {
      this.did.push('the program tells nothing about its window');
      // It learns to at its start: one that was open before free clicking was switched on cannot.
      return {
        ...this.result('stuck'),
        says:
          'the program tells nothing about its window. If it was open already, save the work, close it, ' +
          'open it again and call this once more; if it still tells nothing, it cannot be operated this way.',
      };
    }
    this.program = start.title.replace(/^.*? [-—] /, '').replace(/\s+v?\d[\d.]*.*$/, '');
    await this.makeQueue();
    for (let i = 0; i < ROUNDS && this.queue.length; i++) {
      if (Date.now() > until) return this.result('time');
      const end = await this.next();
      if (end) return this.result(end);
    }
    if (this.queue.length) return this.result('steps');
    return this.result(this.acts ? 'done' : 'unsure');
  }

  /** The bot's steps are the queue; one long sentence is split first. */
  private async makeQueue(): Promise<void> {
    let steps = this.job.steps.map((s) => s.replace(/[.\s]+$/, ''));
    if (steps.length === 1 && /[,;.]\s|\b(and|then|und|dann|danach)\b/i.test(steps[0] ?? '')) {
      const numbers = (s: string) => noPaths(s).match(/\d+(?:\.\d+)?/g) ?? [];
      const split = await this.model.lines(
        SPLIT,
        `Program: ${this.program}\nTask: ${this.plan}`,
        '"- " [^\\n]{3,110}',
        7,
      );
      const real = split
        .map((l) => l.replace(/^- /, ''))
        .filter(
          (l) =>
            pathsIn(l).every((p) => pathsIn(this.plan).includes(p)) &&
            numbers(l).every((n) => this.plan.includes(n)),
        );
      if (real.length) steps = real;
    }
    const tops = new Set((await this.commands()).map((c) => low(c.path.split(' > ')[0])));
    const own = keywords(this.program);
    const idle = (s: string) =>
      tops.has(low(s)) ||
      /^(ok|done|close the window)\b/i.test(s) ||
      (/^(open|start|launch)\b/i.test(s) &&
        keywords(s)
          .slice(1)
          .every((w) => own.includes(w)));
    const useful = steps.filter((s) => !idle(s));
    this.queue = (useful.length ? useful : [this.plan]).map((text) => ({
      text,
      tries: 0,
      not: [],
    }));
  }

  private drop(task: Task): void {
    const i = this.queue.indexOf(task);
    if (i >= 0) this.queue.splice(i, 1);
  }

  /** One step of the queue. An end stops the work; null goes on with the next round. */
  private async next(): Promise<End | null> {
    const task = this.queue[0];
    if (!task) return null;
    const s = await this.look();
    const direct = await this.onScreen(task, s);
    if (direct) return direct === 'stuck' ? 'stuck' : null;
    if (isDialog(s)) {
      const r = await this.fill(task, null);
      if (r === 'ask') return 'ask';
      if (r === 'none') return 'stuck';
      const now = await this.look();
      // It stays open: that was the window the step asked for.
      if (r === 'ok' && isDialog(now) && now.title === s.title) this.drop(task);
      return null;
    }
    if (this.doneAlready(task)) {
      this.drop(task);
      return null;
    }
    const every = await this.commands();
    const keys = KEYS.find(([says]) => says.test(task.text.replace(/"\/[^"]*"/g, '')))?.[1];
    if (!every.length && keys && !task.not.includes(keys)) return this.start(task, keys, s, true);
    if (!every.length) {
      this.did.push('the program shows no menu commands');
      return 'stuck';
    }
    const path = await this.choose(task, every);
    if (path === null) return null;
    if (path === '') {
      this.did.push(`no command for ${quote(task.text)}`);
      return 'unsure';
    }
    return this.start(task, path, s);
  }

  /**
   * A step that names what the window itself shows is done there, part by part. Null: it speaks of
   * something else, a command of the menus.
   */
  private async onScreen(task: Task, s: Screen): Promise<'on' | 'stuck' | null> {
    if (task.fix) return null;
    const [part, ...rest] = clauses(task.text);
    const d = part ? readDirect(part) : null;
    if (!part || !d) return null;
    const done = () => {
      if (rest.length) task.text = rest.join(', ');
      else this.drop(task);
      return 'on' as const;
    };
    // Pressed already with the window it closed.
    if (d.do === 'press' && this.did.at(-1) === `press ${quote(d.name)}` && !place(d, s.els))
      return done();
    const isCommand = async (name: string) =>
      !isDialog(s) &&
      (await this.commands()).some((c) => c.on && low(lastOf(c.path)) === low(name));
    let at = place(d, s.els);
    if (!at && d.do === 'choose' && (await isCommand(d.name))) return null;
    at ??= await this.readOff(d);
    // A small window without a button of its own to close it goes away with Escape.
    if (!at && d.do === 'press' && CLOSE.test(d.name) && isDialog(s))
      at = { step: { do: 'key', key: 'Escape' }, e: null };
    // A sheet or a drawing has no field to name: the keys go where the program takes them.
    if (!at && d.do === 'type' && !isDialog(s) && !s.els.some((e) => isField(e) && e.focused))
      at = { step: { do: 'type', text: d.text }, e: null };
    if (!at) {
      if (d.do === 'choose' || d.do === 'key' || d.do === 'type') return null;
      if (d.do === 'press' && (await isCommand(d.name))) return null;
      // It names a thing that is not there: nothing like it is pressed instead.
      if (task.tries++ < 2) {
        await sleep(700);
        return 'on';
      }
      this.did.push(
        `${part} -> failed: the window shows no ${quote(d.name)}, or more than one; its buttons: ${s.els
          .filter((e) => isButton(e) && e.name && !e.disabled)
          .slice(0, 12)
          .map((e) => quote(e.name.slice(0, 30)))
          .join(', ')}`,
      );
      return 'stuck';
    }
    const name = at.e?.name ?? '';
    if (d.do === 'set' && at.e) {
      const ok = await this.set({ e: at.e, n: Number(at.step.n) }, String(at.step.text));
      await sleep(300);
      return ok ? done() : 'stuck';
    }
    const line =
      d.do === 'key'
        ? `key ${d.key}`
        : d.do === 'type'
          ? `type ${quote(d.text.slice(0, 80))}`
          : d.do === 'choose' && at.step.do === 'set'
            ? `set ${quote(name)} = ${quote(d.name)}`
            : d.do === 'tick'
              ? `${d.on ? 'tick' : 'untick'} ${quote(name)}`
              : `press ${quote(d.name)}`;
    const out = await this.step(at.step, line.replace(/^(\w+)/, '$1s'));
    await sleep(500);
    const same = !out.error && d.do !== 'tick' && print(await this.look()) === print(s);
    this.did.push(
      `${line}${out.error ? ` -> failed: ${out.error}` : same ? ' (nothing seemed to change)' : ''}`,
    );
    if (!out.error) return done();
    return ++task.tries > 1 ? 'stuck' : 'on';
  }

  /**
   * A program may draw things itself and tell nobody (a tree, a list): then the letters on the
   * picture say where the name stands. Twice is no place.
   */
  private async readOff(d: Direct): Promise<{ step: Record<string, unknown>; e: null } | null> {
    if (d.do === 'key' || d.do === 'type' || d.do === 'set' || d.do === 'tick') return null;
    const found = (await this.job.hands.find?.(d.name).catch(() => [])) ?? [];
    const [spot] = found;
    if (!spot || found.length > 1) return null;
    const how = d.do === 'choose' ? 'press' : d.do;
    return { step: { do: 'at', x: spot.x, y: spot.y, how }, e: null };
  }

  /** The bot says itself what goes into the window this step opens, up to the button. */
  private spelledOut(task: Task): boolean {
    const more = this.queue.slice(this.queue.indexOf(task) + 1);
    for (const t of more) {
      const all = clauses(t.text).map(readDirect);
      if (all.some((d) => d === null || d.do === 'type')) return false;
      if (all.some((d) => d?.do === 'press')) return true;
    }
    // Only opened, and then something in it chosen or set: it stays open for that.
    return more.length > 0 && OPENS.test(task.text) && !pathsIn(task.text).length;
  }

  /** Every value of this step went into a window with an earlier one. */
  private doneAlready(task: Task): boolean {
    // "Part" in "Part > Boolean > Union" is a menu, not the "Part" that was chosen before.
    if (task.fix || task.text.includes(' > ')) return false;
    const values = [
      ...quoted(this.plan),
      ...pathsIn(this.plan),
      ...(noPaths(this.plan).match(/\d+(?:\.\d+)?/g) ?? []),
    ].filter((v) => task.text.includes(v));
    const set = this.did.filter((d) => d.startsWith('set ') && !d.includes('-> failed')).join(' ');
    return values.length > 0 && values.every((v) => set.includes(v));
  }

  /** The command for a step; '' when there is none, null when something has to come first. */
  private async choose(task: Task, every: Command[]): Promise<string | null> {
    const open = every.filter(
      (c) => c.on && !task.not.includes(c.path) && !(task.fix && this.tried.includes(c.path)),
    );
    // "Open the preferences" is not the command "Open".
    const opensFile =
      pathsIn(task.text).length > 0 || /\b(file|document|project|datei|projekt)\b/i.test(task.text);
    const said = opensFile
      ? task.text
      : task.text.replace(/^(open|show|öffne|zeige)\s+(?=\S)/i, '');
    const words = keywords(noPaths(said));
    const cand = candidates(said, this.plan, open);
    /** Every word of the command's name stands in the step. */
    const full = (path: string) => {
      const l = keywords(low(lastOf(path))).filter((x) => x.length > 2);
      return l.length && l.every((x) => words.some((y) => alike(x, y))) ? l : null;
    };
    // The step names a menu path itself: it is taken as it is.
    const wants = task.text.includes(' > ')
      ? keywords(low((lastOf(task.text).split(',')[0] ?? '').replace(/^[^"]*"|"$/g, '')))
      : null;
    const isNamed = (c: Command) => {
      const l = keywords(low(lastOf(c.path)));
      return (
        wants !== null &&
        l.length === wants.length &&
        wants.every((x) => l.some((y) => alike(x, y)))
      );
    };
    const named = open.filter(isNamed);
    if (named.length === 1 && named[0]) return named[0].path;
    // A program that has just started fills its menus late: looked at again before anything like it.
    if (wants && !named.length && !task.fix && task.tries < 3) {
      task.tries++;
      await sleep(900);
      return null;
    }
    // Or it gives the command's name in quotes.
    for (const v of quoted(task.text)) {
      const same = open.filter((c) => low(lastOf(c.path)) === low(v));
      if (same.length === 1 && same[0]) return same[0].path;
    }

    if (!cand.some((c) => full(c.path)) && !task.fix) {
      const off = every
        .filter((c) => !c.on && !task.not.includes(c.path) && full(c.path))
        .sort((a, b) => (full(b.path)?.length ?? 0) - (full(a.path)?.length ?? 0))[0];
      if (off && this.fixes < FIXES) {
        this.fixes++;
        this.told = `the command "${off.path}" is switched off, there is nothing it could work on yet`;
        this.did.push(this.told);
        await this.first(
          FIRST_OFF,
          `Task: ${this.plan}\nDone: ${this.did.slice(-6, -1).join('; ') || 'nothing'}\nStep: ${task.text}\n${this.told}`,
          'new document',
          [],
        );
        return null;
      }
    }
    if (task.fix && /select/i.test(this.told)) {
      const all = every.find(
        (c) =>
          c.on &&
          /^(select all|alles auswählen)$/i.test(low(lastOf(c.path))) &&
          !this.tried.includes(c.path),
      );
      if (all) return all.path;
    }
    if (!cand.length) return '';
    const custom = CUSTOM.find(([says]) => says.test(task.text.replace(/"[^"]*"/g, '')))?.[1];
    const usual = custom ? open.filter((c) => custom.test(low(lastOf(c.path)))) : [];
    // It is there but switched off: nothing like it is taken instead.
    const off = custom && every.find((c) => !c.on && custom.test(low(lastOf(c.path))));
    if (off && !usual.length && !task.fix) {
      if (task.tries++ < 2) {
        await sleep(900);
        return null;
      }
      this.did.push(`the command "${off.path}" is switched off`);
      return '';
    }
    if (usual.length === 1 && usual[0] && !task.fix)
      return task.half ? usual[0].path : this.oneOfTwo(task, usual[0].path, cand, full);
    // One command whose whole name of several words the step says: there is nothing to pick.
    const [sure, ...more] = cand.filter((c) => (full(c.path)?.length ?? 0) > 1);
    if (sure && !more.length && !task.fix)
      return task.half ? sure.path : this.oneOfTwo(task, sure.path, cand, full);
    const why = task.fix
      ? ' (the program asked for this; take the command that covers everything rather than one that needs a click with the mouse)'
      : '';
    const { command } = await this.model.judge(
      PICK,
      `Program: ${this.program}\nWhole task: ${this.plan}\nDone: ${this.did.slice(-5).join('; ') || 'nothing'}\nStep now: ${task.text}${why}\nCommands:\n${cand.map((c, i) => `${i + 1}. ${c.path}`).join('\n')}`,
      { command: 'integer' },
      10,
    );
    const path = cand[(command ?? 0) - 1]?.path ?? '';
    return path && !task.fix && !task.half ? this.oneOfTwo(task, path, cand, full) : path;
  }

  /** A step that names two commands: the first now, the other as a step of its own. */
  private oneOfTwo(
    task: Task,
    path: string,
    cand: (Command & { score: number })[],
    full: (path: string) => string[] | null,
  ): string {
    const own = full(path);
    // "Close the symbol editor" names what is closed, not a second command.
    if (!own || /^(close|quit|exit|leave|schließe|beende)\b/i.test(task.text)) return path;
    const other = cand
      .map((c) => ({ path: c.path, score: c.score, words: full(c.path) }))
      .find(
        (c) =>
          c.path !== path &&
          c.words &&
          c.score >= 6 &&
          !c.words.some((x) => own.some((y) => alike(x, y))),
      );
    if (!other?.words) return path;
    const where = (words: string[]) =>
      task.text.toLowerCase().indexOf((words[0] ?? '').slice(0, 4));
    // "a sphere through Create Primitives" is one command, the one it goes through.
    const through = (words: string[]) =>
      /\b(through|via|using|with|by|mit|über|durch)\s+(the\s+|dem\s+)?"?$/i.test(
        task.text.slice(0, where(words)),
      );
    if (through(other.words)) return other.path;
    if (through(own)) return path;
    const [one, two] =
      where(own) <= where(other.words)
        ? [{ path, words: own }, other]
        : [other, { path, words: own }];
    this.queue.splice(1, 0, {
      text: `${(two.words ?? []).join(' ')} ${two.path.split(' > ').at(-2) ?? ''}`,
      tries: 0,
      not: [one.path],
      half: true,
    });
    return one.path;
  }

  private async first(
    system: string,
    user: string,
    otherwise: string,
    not: string[],
  ): Promise<void> {
    const [line] = await this.model.lines(system, user, '[^\\n]{3,60}', 1, 30);
    this.queue.unshift({ text: line ?? otherwise, tries: 0, not, fix: true });
  }

  private async start(task: Task, path: string, before: Screen, key = false): Promise<End | null> {
    if (task.fix) this.tried.push(path);
    await this.job.before(key ? `presses ${path}` : `runs the command ${path}`);
    this.acts++;
    const out = key
      ? await this.job.hands.call<Done>('/n/act', { do: 'key', key: path })
      : await this.job.hands.call<Done>('/n/command', { path });
    this.did.push(`${key ? 'key ' : ''}${path}${out.error ? ` -> failed: ${out.error}` : ''}`);
    if (out.error) {
      task.not.push(path);
      return ++task.tries > 2 ? 'stuck' : null;
    }
    await sleep(500);
    let now = await this.look();
    if (print(now) === print(before)) {
      await sleep(700);
      now = await this.look();
      if (print(now) === print(before)) this.did.push('(nothing seemed to change)');
    }
    const r = await this.fill(task, before);
    if (r === 'said') return this.refused(task, path, before);
    if (r === 'ask') return 'ask';
    if (r === 'wrong') {
      task.not.push(path);
      return ++task.tries > 3 ? 'stuck' : null;
    }
    if (r === 'none') {
      if (isDialog(await this.look())) return 'stuck';
      const pairs = valuePairs(task.text);
      const [one] = pairs;
      if (one && !this.did.some((d) => d.startsWith('set ') && d.includes(one.value))) {
        const which = pairs.map((p) => `${p.words.join(' ')} ${p.value}`).join(', ');
        this.did.push(`found no place for ${which}`);
        // Made with other values than asked: it is taken back, and another command may ask for them.
        if (++task.tries > 2 || !(await this.takeBack(before))) return 'unsure';
        task.not.push(path);
        return null;
      }
    }
    this.drop(task);
    return null;
  }

  /** Undoes the last command. False if the window does not look as it did before. */
  private async takeBack(before: Screen): Promise<boolean> {
    const s = await this.look();
    if (print(s) === print(before)) return true;
    const undo = (await this.commands()).find(
      (c) => c.on && /^(undo|rückgängig)\b/i.test(lastOf(c.path)),
    );
    if (isDialog(s) || !undo) return false;
    await this.job.before(`runs the command ${undo.path}`);
    this.acts++;
    const out = await this.job.hands.call<Done>('/n/command', { path: undo.path });
    this.did.push(`${undo.path}${out.error ? ` -> failed: ${out.error}` : ''}`);
    await sleep(500);
    const names = (x: Screen) =>
      JSON.stringify(x.els.filter((e) => /cell|row/.test(e.role)).map((e) => e.name));
    return !out.error && names(await this.look()) === names(before);
  }

  /** The program said no. Often its window comes only once; else something has to come first. */
  private async refused(task: Task, path: string, before: Screen): Promise<End | null> {
    if (!task.again) {
      task.again = true;
      let s = await this.look();
      for (
        let i = 0;
        i < 25 && isDialog(s) && s.els.filter(isButton).every((e) => TURNS_BACK.test(e.name));
        i++
      ) {
        await sleep(800);
        s = await this.look();
      }
      const words = keywords(task.text).filter((w) => !/^(open|show|start|window|the)$/.test(w));
      const title = keywords(s.title);
      if (
        words.length &&
        s.title !== before.title &&
        words.every((w) => title.some((t) => alike(w, t)))
      )
        this.drop(task);
      return null;
    }
    if (++this.fixes > FIXES) return 'stuck';
    await this.first(
      FIRST_REFUSED,
      `Step: ${task.text}\nThe program said: ${this.told}`,
      'select all',
      [path],
    );
    return null;
  }

  /**
   * A window or a panel that came up: filled from the step, then confirmed. `old` is the screen
   * from before; without it a dialog was open already.
   */
  private async fill(task: Task, old: Screen | null): Promise<Filled> {
    const following = task.fix ? [] : this.following(task);
    const text = [task, ...following].map((t) => t.text).join(', ');
    const opens = this.onlyOpens(task, text);
    for (let round = 0; round < 5; round++) {
      const s = await this.look();
      const dialog = isDialog(s);
      const mine = dialog || !old ? at(s.els) : newIn(s, old);
      if (!mine.some(({ e }) => isField(e) || isButton(e))) return round ? 'ok' : 'none';
      const fields = mine.filter(({ e }) => isField(e) && !e.disabled);
      if (dialog && opens && this.isTheWindow(text, s.title)) return 'ok';
      if (dialog && !fields.length) {
        const said = await this.hear(task, s, mine, opens, old, round);
        if (said === 'more') continue;
        return said;
      }
      if (dialog) {
        const file = await this.fileWindow(text, s, mine, fields, opens);
        if (file === 'more') continue;
        if (file) return file;
      }
      if (opens || (old && !valuePairs(task.text).length && this.spelledOut(task))) return 'ok';
      // A list that offers what the step names comes first: other fields may come with it.
      const list = round < 3 ? this.listFor(text, fields) : undefined;
      if (list) {
        const set = await this.set(list, list.entry);
        await sleep(300);
        if (set) continue;
      }
      const { hits, pairs } = await this.setPairs(text);
      if (pairs.length && !dialog && hits < pairs.length) {
        this.did.push(
          `no field for ${pairs.map((p) => `${p.words.at(-1) ?? ''} ${p.value}`).join(', ')}`,
        );
        return 'none';
      }
      if (following.length && (hits || dialog)) for (const t of following) this.drop(t);
      if (!pairs.length && /\d|"/.test(text)) await this.setByModel(text, fields);
      const end = await this.confirm(mine, dialog);
      if (end !== 'more') return end;
    }
    return 'none';
  }

  /** The steps right after this one that only say what goes into its window. */
  private following(task: Task): Task[] {
    const more: Task[] = [];
    for (const t of this.queue.slice(this.queue.indexOf(task) + 1)) {
      const onlyValues =
        task.text.includes(' > ') &&
        !valuePairs(task.text).length &&
        valuePairs(t.text).length > 0 &&
        /^(create|add|erstelle|füge)\b/i.test(t.text);
      if ((!INTO.test(t.text) && !onlyValues) || pathsIn(t.text).length) break;
      // "Make a union of them (Part > Boolean > Union)" is a command, not a value.
      if (t.text.includes(' > ')) break;
      if (/^(make|use)\b/i.test(t.text) && !valuePairs(t.text).length && !quoted(t.text).length)
        break;
      // "Select all" is a command of its own, not an entry of a window.
      if (/^(select|wähle) (all|everything|alles)\b/i.test(t.text)) break;
      more.push(t);
    }
    return more;
  }

  private onlyOpens(task: Task, text: string): boolean {
    return OPENS.test(text) && !pathsIn(text).length && this.queue.at(-1) === task;
  }

  private isTheWindow(text: string, title: string): boolean {
    // "About FreeCAD" may come up as "About".
    const have = [...keywords(title), ...(title.trim() ? keywords(this.program) : [])];
    return keywords(lastOf(text))
      .filter((w) => !/^(open|show|window|dialog|the)$/.test(w))
      .every((w) => have.some((t) => alike(w, t)));
  }

  /** The program says or asks something. */
  private async hear(
    task: Task,
    s: Screen,
    mine: At[],
    opens: boolean,
    old: Screen | null,
    round: number,
  ): Promise<Filled | 'more'> {
    const text = mine
      .filter(({ e }) => e.role === 'static_text' && e.name.length > 3)
      .map(({ e }) => e.name)
      .join(' ');
    const buttons = mine.filter(
      ({ e }) => isButton(e) && !e.disabled && low(e.name) !== low(s.title),
    );
    const [first] = buttons;
    if (
      buttons.length === 1 &&
      first &&
      TURNS_BACK.test(first.e.name) &&
      !text.includes('?') &&
      round < 3
    ) {
      // It is still working.
      for (let i = 0; i < 25 && (await this.look()).title === s.title; i++) await sleep(800);
      return isDialog(await this.look()) ? 'more' : 'ok';
    }
    if (opens && buttons.length > 3) return 'ok';
    this.told = `${s.title}: ${text}`.slice(0, 300);
    this.did.push(`the program says: ${this.told}`);
    if (!first) return 'none';
    const forward = buttons.filter(({ e }) => !TURNS_BACK.test(e.name));
    const [only] = forward;
    if (forward.length === 1 && only && !(text.includes('?') && buttons.length > 1)) {
      await this.press(s, only.n);
      if (!/^ok$/i.test(only.e.name)) return 'ok';
      const { refused } = await this.model.judge(
        REFUSED,
        `Step: ${task.text}\nMessage: ${this.told}`,
        { refused: 'boolean' },
        10,
      );
      if (refused) return 'said';
      const now = await this.look();
      if (isDialog(now)) return 'more';
      return opens && old && now.title === old.title ? 'said' : 'ok';
    }
    // What would be lost or replaced is not the hand's to decide, unless the plan speaks of it.
    if (
      /overwrit|replace|already exists|überschreib|ersetz|delete|lösch/i.test(text) &&
      !/overwrit|replac|überschreib|ersetz|delet|lösch/i.test(this.plan)
    )
      return 'none';
    // An answer that changed nothing is not given again, and nobody asked for a web page.
    const useful = buttons.filter(({ e }) => !this.idle.has(`${s.title}|${e.name}`));
    const open = useful.filter(({ e }) => !ELSEWHERE.test(e.name));
    if (open.length) buttons.splice(0, buttons.length, ...open);
    else if (useful.length) buttons.splice(0, buttons.length, ...useful);
    const { button } = await this.model.judge(
      ANSWER,
      `Task: ${this.plan}\nThe program: ${this.told}\n${buttons.map((b, i) => `${i + 1}. ${b.e.name}`).join('\n')}`,
      { button: 'integer' },
      10,
    );
    const b = buttons[(button ?? 0) - 1];
    if (!b) return 'none';
    await this.press(s, b.n);
    if (print(await this.look()) === print(s)) this.idle.add(`${s.title}|${b.e.name}`);
    return isDialog(await this.look()) ? 'more' : 'ok';
  }

  /** A window that wants the name of a file: the whole path of the plan goes into it. */
  private async fileWindow(
    text: string,
    s: Screen,
    mine: At[],
    fields: At[],
    opens: boolean,
  ): Promise<Filled | 'more' | null> {
    const name = fields.find(
      ({ e }) => /^(file ?name|name|dateiname)\b/i.test(e.name) && e.role === 'text_field',
    );
    if (!name || !mine.some(({ e }) => isButton(e) && FILE_BUTTON.test(e.name))) return null;
    const cancel = async (r: Filled) => {
      const c = mine.find(({ e }) => isButton(e) && CANCEL.test(e.name));
      if (c) await this.press(s, c.n);
      return r;
    };
    const path = pathsIn(text)[0] ?? pathsIn(this.plan).at(-1);
    if (!path) {
      if (opens || quoted(this.plan).length) return null;
      this.did.push('the program wants a name and a place for a file, the plan gives none');
      return cancel('ask');
    }
    const ending = /\.(\w+)$/.exec(path)?.[1];
    const makes = (v: string) => new RegExp(`\\*\\.${ending ?? ''}\\b`, 'i').test(v);
    if (ending) {
      const kinds = fields.find(({ e }) => e.opts?.some((v) => /\*\.\w/.test(v)));
      if (kinds && !kinds.e.opts?.some((v) => makes(v) || /\*\.\*|\(\*\)/.test(v))) {
        this.did.push(`this command does not make .${ending} files`);
        return cancel('wrong');
      }
      const list = fields.find(({ e }) => e.opts?.some(makes));
      const kind = list?.e.opts?.filter(makes).sort((a, b) => a.length - b.length)[0];
      if (list && kind && kind !== list.e.value) {
        await this.set(list, kind);
        const again = (await this.look()).els.findIndex(
          (e) => e.name === name.e.name && e.role === name.e.role,
        );
        if (again >= 0) name.n = again;
      }
    }
    const file = ending
      ? path
      : `${path.replace(/\/$/, '')}/${quoted(text)[0] ?? quoted(this.plan)[0] ?? ''}`;
    await this.set(name, file);
    const now = await this.look();
    const go = now.els.findIndex((e) => isButton(e) && FILE_BUTTON.test(e.name) && !e.disabled);
    const started = Date.now();
    if (go >= 0) await this.press(now, go);
    if (isDialog(await this.look())) return 'more';
    return ending ? this.isWritten(file, started) : 'ok';
  }

  /** Saved is what lies on the disk and is new, not what a window said. */
  private async isWritten(file: string, since: number): Promise<Filled> {
    interface Seen {
      is?: { size: number; age: number } | null;
      near?: string[];
      inside?: { path: string; size: number; age: number } | null;
    }
    let seen: Seen = {};
    for (let i = 0; i < 12; i++) {
      seen = await this.job.hands.call<Seen>('/n/file', { path: file });
      if (seen.is?.size || seen.inside?.size) break;
      await sleep(500);
    }
    if (!seen.is?.size && seen.inside?.size && seen.inside.age < Date.now() - since + 5000) {
      this.did.push(`the program saved it in a folder of its own: ${seen.inside.path}`);
      return 'ok';
    }
    if (!seen.is?.size) {
      const near = seen.near?.length ? `, only ${seen.near.join(', ')}` : '';
      this.did.push(`the file ${file} is not there${near}`);
      return 'wrong';
    }
    if (seen.is.age > Date.now() - since + 5000)
      this.did.push(`the file ${file} was there before and is not new`);
    return 'ok';
  }

  private listFor(text: string, fields: At[]): (At & { entry: string }) | undefined {
    const words = keywords(text);
    return fields
      .flatMap((f) => {
        if ((f.e.opts?.length ?? 0) < 2) return [];
        const fit = (f.e.opts ?? []).filter((v) => {
          const own = keywords(v);
          return own.length > 0 && own.every((w) => words.includes(w));
        });
        return fit.length === 1 && fit[0] ? [{ ...f, entry: fit[0] }] : [];
      })
      .find((f) => low(f.entry) !== low(f.e.value));
  }

  /** Every "word number" of the step into the one field that carries the word. */
  private async setPairs(text: string): Promise<{ hits: number; pairs: Pair[] }> {
    const pairs = valuePairs(text);
    let hits = 0;
    for (const p of pairs) {
      const now = await this.look();
      const fit = at(now.els).filter(
        ({ e }) =>
          isField(e) && !e.disabled && !e.opts && p.words.some((w) => keywords(e.name).includes(w)),
      );
      const exact = fit.filter(({ e }) => keywords(e.name).length === 1);
      const whole = fit.filter(({ e }) => p.label && low(e.name) === low(p.label));
      const field = p.label
        ? whole[0]
        : fit.length === 1
          ? fit[0]
          : exact.length === 1
            ? exact[0]
            : undefined;
      if (field && (await this.set(field, p.value + (p.unit ? ` ${p.unit}` : '')))) hits++;
    }
    return { hits, pairs };
  }

  private async setByModel(text: string, fields: At[]): Promise<void> {
    // A field without a name is the page that is being written: no value of a step goes there.
    const open = fields.filter(({ e }) => !e.opts && e.name.trim()).slice(0, 24);
    if (!open.length) return;
    const lines = await this.model.lines(
      FILL_IN,
      `Step: ${text}\nFields:\n${open.map((x, i) => `${i + 1}. ${x.e.name} (now ${x.e.value ?? ''})`).join('\n')}`,
      '[0-9]{1,2} " = " [^\\n]{1,60}',
      6,
      90,
    );
    const used = new Set<number>();
    for (const l of lines) {
      const m = /^(\d+) = (.+)$/.exec(l);
      const field = m && open[Number(m[1]) - 1];
      if (!m || !field || used.has(field.n)) continue;
      const value = (m[2] ?? '').replace(/^"|"$/g, '');
      const number = /-?\d+(?:[.,]\d+)?/.exec(value)?.[0];
      // Only what the plan says itself.
      if (!low(this.plan).includes(low(number ?? value))) continue;
      used.add(field.n);
      const holds = field.e.value ?? '';
      const mm = holds.includes('mm') ? ' mm' : '';
      await this.set(field, number && /mm|°|\d/.test(holds) ? `${number}${mm}` : value);
    }
  }

  private async confirm(mine: At[], dialog: boolean): Promise<Filled | 'more'> {
    const s = await this.look();
    const order = ['create', 'save', 'ok', 'finish', 'apply'];
    const rank = (x: At) => (order.indexOf(low(x.e.name)) + 9) % 9;
    const [button] = at(s.els)
      .filter(
        ({ e }) =>
          isButton(e) &&
          GOES_ON.test(e.name) &&
          !e.disabled &&
          (dialog || mine.some((x) => x.e.name === e.name)),
      )
      .sort((a, b) => rank(a) - rank(b));
    if (!button) return 'none';
    await this.press(s, button.n);
    const now = await this.look();
    // Another window came up, or this one stayed: it is heard like the first.
    if (isDialog(now)) return 'more';
    // The panel stays open after "Create": it is closed, so that nothing is made twice.
    const close = now.els.findIndex((e) => isButton(e) && CLOSE.test(e.name));
    if (close >= 0 && now.els.some((e) => e.name === button.e.name)) await this.press(now, close);
    return 'ok';
  }
}

/** What the screen shows that it did not show before. */
function newIn(now: Screen, old: Screen): At[] {
  const before = new Map<string, number>();
  for (const e of old.els) before.set(kindOf(e), (before.get(kindOf(e)) ?? 0) + 1);
  return at(now.els).filter(({ e }) => {
    const left = before.get(kindOf(e)) ?? 0;
    if (left) before.set(kindOf(e), left - 1);
    return !left;
  });
}
