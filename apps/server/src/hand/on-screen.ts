import { type Element, low as plainLow } from './screen.ts';

/**
 * A step of the bot that speaks of what stands in the program's window itself: 'set "Current" to 3',
 * 'press "Calculate"', 'tick "Heat bed"'. Such a step needs no model at all: the name decides, and
 * a name that is not there or is there twice is no match.
 */
export type Direct =
  | { do: 'set'; name: string; text: string }
  | { do: 'choose'; name: string; from?: string }
  | { do: 'tick'; name: string; on: boolean }
  | { do: 'press' | 'double' | 'menu'; name: string }
  | { do: 'key'; key: string }
  | { do: 'type'; text: string };

const KEYS: Record<string, string> = {
  strg: 'ctrl',
  control: 'ctrl',
  enter: 'Return',
  return: 'Return',
  esc: 'Escape',
  escape: 'Escape',
  tab: 'Tab',
  delete: 'Delete',
  backspace: 'BackSpace',
  space: 'space',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  pageup: 'Prior',
  pagedown: 'Next',
  home: 'Home',
  end: 'End',
};
const KEY =
  /^(?:press|hit|drücke)\s+(?:the\s+)?((?:(?:ctrl|control|strg|alt|shift)\s*\+\s*)*(?:[a-z0-9]|f\d{1,2}|enter|return|esc|escape|tab|delete|backspace|space|up|down|left|right|page ?up|page ?down|home|end))(?:\s+key)?$/i;
const FIELD_FIRST =
  /^(?:(?:set|enter|type|write|put|fill(?: in)?|change|setze|trage|ändere)\b[^"]*)?"([^"]+)"[^"]*?\s*(?:\bto\b|=|:|\bwith\b|\bas\b|\bauf\b|\bmit\b|\bzu\b)\s*(?:"([^"]*)"|([^"]+))$/i;
const VALUE_FIRST =
  /^(?:enter|type|write|put|trage|schreibe)\s+(?:"([^"]*)"|(\S+))\s+(?:into|in|for|as)\s+(?:the\s+|das\s+)?(?:field\s+|feld\s+)?"([^"]+)"/i;
const TICK =
  /^(tick|check|enable|activate|turn on|switch on|untick|uncheck|disable|deactivate|turn off|switch off)\b[^"]*"([^"]+)"/i;
const PRESS =
  /^(press|click|push|hit|double[- ]click|right[- ]click|confirm|drücke|klicke|bestätige)\b[^"]*"([^"]+)"/i;
const CHOOSE =
  /^(?:select|choose|pick|open|go to|switch to|show|wähle|öffne)\b[^"]*"([^"]+)"(?:\s+(?:in|for|as|from|under|on|bei|unter)\b[^"]*"([^"]+)")?/i;
/** 'In "Country" choose "Austria"'. */
const CHOOSE_IN =
  /^(?:in|for|under|from|bei|unter|für)\b[^"]*"([^"]+)"[^"]*\b(?:select|choose|pick|wähle)\b[^"]*"([^"]+)"$/i;
/** 'Wähle bei "Land" "Österreich"'. */
const CHOOSE_AT =
  /^(?:select|choose|pick|wähle)\s+(?:in|for|under|from|at|bei|unter|für|im|aus)\b[^"]*"([^"]+)"[^"]*"([^"]+)"$/i;
const TYPE =
  /^(?:type|write|enter|schreibe|tippe)\s+(?:the text\s+)?"([^"]+)"(?:\s+(?:in|into|in das|in den)\b[^"]*\b(?:document|editor|text|page|window|sheet|cell|dokument|fenster|zelle))?$/i;

const low = (s: unknown) =>
  plainLow(
    String(s ?? '')
      .replace(/…|\.\.\.$/g, '')
      .replace(/[&:*]/g, ''),
  ).trim();

const ON_TAB =
  /^(?:on|in|auf|im)\s+(?:the\s+|dem\s+|der\s+)?(?:tab|page|section|reiter)\s+("[^"]+")\s*[,:]?\s*(?=\S)/i;

/** One step may say several things: cut at the commas and "and" outside the quotes. */
export function clauses(step: string): string[] {
  const held: string[] = [];
  const tab = ON_TAB.exec(step);
  if (tab) return [`Choose ${tab[1]}`, ...clauses(step.slice(tab[0].length))];
  const cut = step.replace(/"[^"]*"/g, (q) => `§${held.push(q) - 1}§`);
  const parts = cut
    .split(
      /\s*[,;]\s*(?:(?:and|then|und|dann)\s+)*|\s+(?:and|then|und|dann)\s+(?:then\s+|dann\s+)?/i,
    )
    .map((c) => c.replace(/§(\d+)§/g, (_m, i: string) => held[Number(i)] ?? '').trim())
    .filter(Boolean);
  // 'Tick "A", "B" and "C"': the same is done with each of them.
  return parts.reduce<string[]>((all, c) => {
    const same = /^"[^"]*"$/.test(c) ? all.at(-1) : undefined;
    all.push(same?.includes('"') ? same.replace(/"[^"]*"(?=[^"]*$)/, () => c) : c);
    return all;
  }, []);
}

/** Words that make a step more than one plain act: a condition, a repetition. */
const NOT_PLAIN =
  /\b(if|unless|until|till|while|when|once|twice|times|each|every|all of|not|only|again|falls|bis|solange|wenn|sobald|zweimal|mal|jede[ns]?|nicht|nur|nochmal)\b/i;

export function readDirect(clause: string): Direct | null {
  const c = clause.replace(/[.\s]+$/, '').replace(/[„“”]/g, '"');
  if (NOT_PLAIN.test(c.replace(/"[^"]*"/g, '""'))) return null;
  const key = KEY.exec(c)?.[1];
  if (key)
    return {
      do: 'key',
      key: key
        .split('+')
        .map((k) => k.trim())
        .map(
          (k) =>
            KEYS[k.toLowerCase().replace(' ', '')] ??
            (/^f\d/i.test(k) ? k.toUpperCase() : k.toLowerCase()),
        )
        .join('+'),
    };
  const field = FIELD_FIRST.exec(c);
  if (field?.[1]) return { do: 'set', name: field[1], text: (field[2] ?? field[3] ?? '').trim() };
  const value = VALUE_FIRST.exec(c);
  if (value?.[3]) return { do: 'set', name: value[3], text: value[1] ?? value[2] ?? '' };
  const tick = TICK.exec(c);
  if (tick?.[2])
    return {
      do: 'tick',
      name: tick[2],
      on: !/^(un|dis|deac|turn off|switch off)/i.test(tick[1] ?? ''),
    };
  const press = PRESS.exec(c);
  if (press?.[2])
    return {
      do: /^double/i.test(press[1] ?? '')
        ? 'double'
        : /^right/i.test(press[1] ?? '')
          ? 'menu'
          : 'press',
      name: press[2],
    };
  const typed = TYPE.exec(c);
  if (typed?.[1]) return { do: 'type', text: typed[1] };
  const inside = CHOOSE_IN.exec(c);
  if (inside?.[1] && inside[2]) return { do: 'choose', name: inside[2], from: inside[1] };
  const at = CHOOSE_AT.exec(c);
  if (at?.[1] && at[2]) return { do: 'choose', name: at[2], from: at[1] };
  const choose = CHOOSE.exec(c);
  if (choose?.[1])
    return { do: 'choose', name: choose[1], ...(choose[2] ? { from: choose[2] } : {}) };
  return null;
}

const isField = (e: Element) => /field|area|combo|slider/.test(e.role);

/** The one element of this name; -1 if there is none, or if more than one could be meant. */
function only(els: Element[], name: string, is: (e: Element) => boolean, parts = true): number {
  const all = els.flatMap((e, i) => (is(e) && !e.disabled ? [i] : []));
  const same = all.filter((i) => low(els[i]?.name) === low(name));
  if (same.length) return same.length === 1 ? (same[0] ?? -1) : -1;
  // "Replace" is not "Replace All": a button goes by its whole name, a shortcut behind it aside.
  const part = all.filter((i) =>
    parts
      ? low(els[i]?.name).includes(low(name))
      : low(els[i]?.name.replace(/\s*[([].*$/, '')) === low(name),
  );
  return part.length === 1 ? (part[0] ?? -1) : -1;
}

/** What the hands do for it on this screen; null when the window does not show what it names. */
export function place(
  d: Direct,
  els: Element[],
  /** Menus of a program are run as commands; a page has its own to press. */
  menus = false,
): { step: Record<string, unknown>; e: Element | null } | null {
  const act = (n: number, step: Record<string, unknown>) => {
    const e = els[n];
    return e ? { step: { ...step, n }, e } : null;
  };
  switch (d.do) {
    case 'key':
      return { step: { do: 'key', key: d.key }, e: null };
    case 'type': {
      // Into the text that is being written; a field next to it has a name to ask for.
      const areas = els.flatMap((e, i) => (e.role === 'text_area' && !e.disabled ? [i] : []));
      const n = els.findIndex((e) => e.focused && isField(e));
      const into = n >= 0 ? n : areas.length === 1 ? (areas[0] ?? -1) : -1;
      return into < 0 ? null : act(into, { do: 'type', text: d.text });
    }
    case 'set': {
      // A list to choose from is set too, but only to what it offers.
      const n = only(els, d.name, (e) => isField(e) || Boolean(menus && e.opts?.length));
      const entry = els[n]?.opts?.find((o) => low(o) === low(d.text));
      if (els[n]?.role === 'pop_up_button' && !entry) return null;
      return act(n, { do: 'set', text: entry ?? d.text });
    }
    case 'tick': {
      // A button that stays down is a switch too: pressed only if it is not as wanted yet.
      const down = only(els, d.name, (e) => /\|(true|false)/.test(e.look ?? ''));
      if (down >= 0 && els[down]?.role === 'button') {
        if (/\|true/.test(els[down]?.look ?? '') === d.on) return null;
        return act(down, { do: 'press' });
      }
      return act(
        only(els, d.name, (e) => /check_box|radio/.test(e.role)),
        {
          do: 'set',
          text: d.on ? 'on' : 'off',
        },
      );
    }
    case 'choose': {
      const from = d.from ? only(els, d.from, (e) => Boolean(e.opts)) : -1;
      const lists = els.flatMap((e, i) =>
        (from < 0 || i === from) && !e.disabled && e.opts?.some((o) => low(o) === low(d.name))
          ? [i]
          : [],
      );
      if (lists.length === 1) return act(lists[0] ?? -1, { do: 'set', text: d.name });
      const same = els.flatMap((e, i) =>
        /cell|row|tab|radio|link/.test(e.role) && !e.disabled && low(e.name) === low(d.name)
          ? [i]
          : [],
      );
      if (same.length) return same.length === 1 ? act(same[0] ?? -1, { do: 'press' }) : null;
      // 'Open the section "Heating"', 'choose the day "17"': drawn as a button, by its whole name.
      const button = menus
        ? els.flatMap((e, i) =>
            e.role === 'button' && !e.disabled && low(e.name) === low(d.name) ? [i] : [],
          )
        : [];
      return button.length === 1 ? act(button[0] ?? -1, { do: 'press' }) : null;
    }
    default: {
      const is = (e: Element) =>
        !isField(e) &&
        !/text|heading|dialog/.test(e.role) &&
        (menus || e.role !== 'menu_item') &&
        !(e.opts && e.opts.length > 1);
      let n = only(els, d.name, is, false);
      // The frame of a window has a button to close it too: either will do.
      if (n < 0 && /^(close|schließen)$/i.test(d.name))
        n = els.findLastIndex((e) => is(e) && !e.disabled && low(e.name) === low(d.name));
      return act(n, { do: d.do });
    }
  }
}
