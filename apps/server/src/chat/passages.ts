/**
 * The places of a page that speak of what a bot looks for, instead of its first 20,000 letters:
 * the question decides, no model. Tables keep the names of their columns, every place the heading
 * it stands under, and all of it stays word for word, so that the bot can judge and quote it.
 */

const STOP = new Set(
  'take takes does several about the and for with without from into this that you can could please what which who how does much many tell open page are its use uses used was were has have had wie was ist der die das ein eine in von is of to me it on at under hat haben welche welcher welches viel viele wann wo hoch by an when where why'.split(
    ' ',
  ),
);
/** Words a page may use for what the question calls otherwise. */
const SAME = [
  ['licence', 'license'],
  ['aluminium', 'aluminum'],
  ['colour', 'color'],
  ['height', 'tall', 'high', 'höhe', 'hoch'],
  ['length', 'long', 'länge', 'lang'],
  ['weight', 'heavy', 'mass', 'gewicht', 'masse', 'schwer'],
  ['width', 'wide', 'breite', 'breit'],
  ['depth', 'deep', 'tiefe', 'tief'],
  ['speed', 'fast', 'geschwindigkeit', 'schnell'],
  ['added', 'introduced', 'since', 'available', 'eingeführt', 'seit'],
  ['designed', 'design', 'designer', 'architect', 'engineer', 'entworfen', 'architekt'],
  ['published', 'released', 'publication', 'date', 'veröffentlicht', 'erschienen', 'datum'],
  ['founded', 'established', 'founder', 'gegründet', 'gründer'],
  ['maximum', 'max', 'highest', 'höchste', 'maximal'],
  ['minimum', 'min', 'lowest', 'niedrigste', 'minimal'],
  ['default', 'standard', 'voreinstellung'],
  ['price', 'cost', 'costs', 'preis', 'kostet'],
];

const wordsOf = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .split(/[^\p{L}\p{N}._-]+/u)
    .map((w) => w.replace(/^[._-]+|[._-]+$/g, ''))
    .filter(Boolean);

/** Markdown as it reads: links by their words, no marks. */
const plain = (s: string) =>
  s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[((?:[^\][]|\[[^\]]*\])*)\]\((?:[^()"]|\([^()]*\)|"[^"]*")*\)/g, '$1')
    .replace(/\\([[\]()_*#|.-])/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** A place of a page: as the bot reads it, and how to find it on the page to frame it there. */
export interface Place {
  text: string;
  /** What to look for on the page: the sentence, the row, the name with its value. */
  find: string;
  /** The heading it stands under; of a document the page. */
  head: string;
  /** Speaks of what was looked for; without it only the beginning, which says what the page is. */
  hit: boolean;
  /** The best of them: the reading ends there. */
  best: boolean;
  /** Says most of what was asked for, as far as words can tell. */
  whole: boolean;
}

export interface Passage {
  text: string;
  /** The same as it stands on the page, where the bot's text adds the names of columns. */
  raw: string;
  head: string;
  /** The first cell of a row of two: the name of what the second one says. */
  key: string;
  i: number;
}

const cells = (line: string) =>
  line
    .replace(/^\s*\||\|\s*$/g, '')
    .split(/(?<!\\)\|/)
    .map(plain);

/** Each word with the others a page may use for it. */
const formsOf = (words: string[]) => words.map((w) => SAME.find((s) => s.includes(w)) ?? [w]);

/** "lengths", "Gesamtlänge", but not "designated" for "design". */
const same = (o: string, w: string) =>
  o === w ||
  (w.length > 3 &&
    ((o.startsWith(w) && o.length - w.length < 3) || (w.length > 4 && o.endsWith(w))));

/** Tells how much of a name a text says, and where in it. */
export function reader(name: string): {
  share: (s: string) => number;
  /** Where the name ends, at the spot that says most of it; -1 when it says nothing of it. */
  hitAt: (s: string) => number;
} {
  const words = [...new Set(wordsOf(name).filter((w) => w.length > 1 && !STOP.has(w)))];
  const forms = formsOf(words.length ? words : wordsOf(name));
  const which = (o: string) => forms.flatMap((f, k) => (f.some((w) => same(o, w)) ? [k] : []));
  return {
    share: (s) => new Set(wordsOf(s).flatMap(which)).size / (forms.length || 1),
    hitAt: (s) => {
      let at = -1;
      let most = 0;
      const last: number[][] = [];
      for (const m of s.matchAll(/[\p{L}\p{N}._-]+/gu)) {
        last.push(wordsOf(m[0]).flatMap(which));
        if (last.length > 4) last.shift();
        if (!last.at(-1)?.length) continue;
        const n = new Set(last.flat()).size;
        if (n > most) [at, most] = [m.index + m[0].length, n];
      }
      return at;
    },
  };
}

/** The page cut into places: paragraphs, list entries and rows, each with its heading. */
/** "2.9.4. USB supply": a heading of a document, and no name of the value that follows. */
export const SECTION =
  /^\d{1,2}(\.\d{1,2}){1,4}\.?\s+(?=\p{Lu}|\d)(?!.*([.…]\s?\d+|[.,;:])$).{3,80}$/u;

export function cutPage(text: string): Passage[] {
  const out: Passage[] = [];
  let head = '';
  let para: string[] = [];
  let columns: string[] | null = null;
  const add = (t: string, key = '', raw = t) => {
    // "[edit]" beside a heading is a button.
    if (t.length > 1 && !/^\[[^\]]*\]$/.test(t))
      out.push({ text: t, raw, head, key, i: out.length });
  };
  const flush = () => {
    if (para.length) add(plain(para.join(' ')));
    para = [];
  };
  // A link written over several lines is one link; entries that only jump within the page are its
  // table of contents, not what it says.
  const lines = text
    .replace(/\r/g, '')
    .replace(
      /\[\s*((?:[^\][\n]|\n(?!\n\n))*?)\s*\]\(/g,
      (_, t: string) => `[${t.replace(/\s+/g, ' ')}](`,
    )
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[^\]\n]*\]\(#[^)\n]*\)\s*)+$/gm, '')
    .split('\n');
  for (const [n, line] of lines.entries()) {
    const title = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if (title) {
      flush();
      head = plain(title[1] ?? '').slice(0, 80);
      add(head);
      columns = null;
    } else if (/^\s*\|.*\|/.test(line)) {
      flush();
      if (/^[\s|:-]+$/.test(line)) continue;
      const row = cells(line);
      if (/^\s*\|[\s|:-]+$/.test(lines[n + 1] ?? '') && lines[n + 1]?.includes('-')) {
        columns = row;
        add(row.filter(Boolean).join(' | '), row.length === 2 ? row[0] : '');
      } else if (columns && row.length > 2)
        add(
          row.flatMap((c, i) => (c ? [columns?.[i] ? `${columns[i]}: ${c}` : c] : [])).join('; '),
          '',
          row.filter(Boolean).join(' | '),
        );
      else add(row.filter(Boolean).join(' | '), row.length === 2 ? row[0] : '');
    } else if (!line.trim()) flush();
    else if (/^\s*([-*+]|\d+[.)])\s/.test(line)) {
      flush();
      para = [line.replace(/^\s*([-*+]|\d+[.)])\s+/, '')];
    } else para.push(line);
  }
  flush();
  return out.map((p, n) => {
    // Many pages set a name and what it stands for one below the other: "Width", "90 ft".
    const next = out[n + 1];
    const label = p.text.length <= 40 && p.text !== p.head && !/[.!?:;,]$|\||: /.test(p.text);
    const heads = SECTION.test(p.text) || (next && /^[A-Z]{0,3}\d+(\.\d+)+\.?\s/.test(next.text));
    return label && !heads && next && next.head === p.head && next.text.length <= 200
      ? { ...p, text: `${p.text}: ${next.text}`, raw: `${p.raw} ${next.raw}`, key: p.text }
      : p;
  });
}

/** The best places for these words, in the order of the page, together at most `room` letters. */
export const passagesFor = (want: string, title: string, text: string, room = 5000): string[] =>
  placesFor(want, title, text, room).map((p) => p.text);

/** The same places with what it takes to show them on the page. */
export function placesFor(want: string, title: string, text: string, room = 5000): Place[] {
  const all = cutPage(text);
  const words = [...new Set(wordsOf(want).filter((w) => w.length > 1 && !STOP.has(w)))];
  // What the title says already tells no place of this page from another.
  const known = new Set(wordsOf(title));
  const weight = words.map((w) => (known.has(w) ? 0.3 : 1));
  const sum = weight.reduce((a, b) => a + b, 0) || 1;
  // The kind of answer that is looked for.
  const kind = /\b(year|when|wann|jahr|date|datum)\b/i.test(want)
    ? /\b(1[4-9]|20)\d\d\b/
    : /\bversion\b/i.test(want)
      ? /\d+\.\d+/
      : /\d/;
  const forms = formsOf(words);
  const hits = (s: string) => {
    const own = wordsOf(s);
    return forms.map((f) => f.some((w) => own.some((o) => same(o, w))));
  };
  const said = all.map((p) => hits(p.text));
  const often = forms.map((_, k) => said.filter((h) => h[k]).length);
  /**
   * A short line speaks of what stands above it: "Changed in version 3.8" under the name of a
   * function. So it counts with the rare words just above it, and is given together with them.
   */
  const above = all.map((p, n) => {
    if (p.text.length > 160 || !said[n]?.some(Boolean)) return -1;
    let to = -1;
    let most = 0;
    for (let k = n - 1; k >= Math.max(0, n - 4) && all[k]?.head === p.head; k--) {
      const adds =
        said[k]?.filter((x, w) => x && !said[n]?.[w] && weight[w] === 1 && (often[w] ?? 0) <= 4)
          .length ?? 0;
      if (adds > most) [to, most] = [k, adds];
    }
    return to;
  });
  const seen = said.map((h, n) => h.map((x, w) => x || Boolean(said[above[n] ?? -1]?.[w])));
  // A heading over nearly everything, like the page's own, tells no place from another either.
  const over = new Map<string, number>();
  for (const p of all) over.set(p.head, (over.get(p.head) ?? 0) + 1);
  const scored = all.map((p, n) => {
    const h = seen[n] ?? [];
    const found = h.reduce((s, x, k) => s + (x ? (weight[k] ?? 1) : 0), 0);
    const own = (over.get(p.head) ?? 0) <= Math.max(12, all.length / 3);
    const under = own ? hits(p.head).filter(Boolean).length : 0;
    const rare = h.reduce(
      (s, x, k) => s + (x ? (weight[k] ?? 1) * Math.log(1 + all.length / (often[k] || 1)) : 0),
      0,
    );
    const score =
      rare * (found / sum) +
      0.5 * under +
      (p.key && hits(p.key).some(Boolean) ? 1.5 : 0) +
      (kind.test(p.text) && found ? 0.8 : 0) -
      p.text.length / 3000;
    // The first lines say what the page is about, also when they use other words.
    return {
      p,
      found: found / sum,
      score: found || under ? score : p.i < 6 && p.text.length > 60 ? 0.2 : 0,
    };
  });
  /** Of a long paragraph the sentence that says it: a frame round all of it would show nothing. */
  const sentence = (raw: string) => {
    // A row is found as a whole.
    if (raw.length <= 160 || raw.includes(' | ')) return raw;
    const all = raw.split(/(?<=[.!?;])\s+(?=[\p{Lu}\d"„“(])/u);
    const worth = (s: string) => {
      const n = hits(s).reduce((a, x, k) => a + (x ? (weight[k] ?? 1) : 0), 0);
      return n + (n && kind.test(s) ? 0.5 : 0);
    };
    const best = all.reduce((a, b) => (worth(b) > worth(a) ? b : a), all[0] ?? raw);
    return best.slice(0, 300);
  };
  const taken: { p: Passage; found: number }[] = [];
  const covered = new Set<number>();
  const most = Math.max(0, ...scored.map((s) => s.score));
  const told = new Set<string>();
  let used = 0;
  for (const { p, score, found } of scored.sort((a, b) => b.score - a.score)) {
    if (score <= 0 || taken.length >= 12) break;
    const size = Math.min(p.text.length, 900) + p.head.length + 3;
    if (p.text === p.head || used + size > room) continue;
    if ([...told].some((t) => t.includes(p.text))) continue;
    // A weak place with nothing but words that stand all over the page ("Added in version") is one of
    // another part. One with a rarer word may be the next entry of a list, and stays.
    const words = seen[p.i]?.flatMap((x, k) => (x ? [k] : [])) ?? [];
    if (
      score < most * 0.3 &&
      taken.length &&
      words.every((k) => covered.has(k) && (often[k] ?? 0) > Math.max(12, all.length / 50))
    )
      continue;
    if (score >= most * 0.3) for (const k of words) covered.add(k);
    told.add(p.text);
    used += size;
    taken.push({ p, found });
  }
  const best = taken.find((t) => t.found > 0)?.p;
  return taken
    .sort((a, b) => a.p.i - b.p.i)
    .map(({ p, found }) => {
      const t = p.text.length > 900 ? `${p.text.slice(0, 600)} … ${p.text.slice(-280)}` : p.text;
      const over = all[above[p.i] ?? -1];
      const under = over && over.text !== p.head ? `(${over.text.slice(0, 90)}) ` : '';
      return {
        text: `${p.head && p.head !== p.text ? `[${p.head}] ` : ''}${under}${t}`,
        find: sentence(p.raw),
        head: p.head,
        hit: found > 0,
        best: p === best,
        whole: found > 0.6 && kind.test(p.text),
      };
    });
}

/** What the parts of a page are called, in its order. */
export function outline(text: string): string {
  const heads = [...text.matchAll(/^\s{0,3}#{1,4}\s+(.+)$/gm)].map((m) =>
    plain(m[1] ?? '').slice(0, 60),
  );
  return [...new Set(heads.filter((h) => h.length > 1))].slice(0, 40).join(' · ');
}

const SHEET = /data.?sheet|datenblatt/i;
const TELLS = /data.?sheet|datenblatt|spec(ification)?s?\b|technical|technische|manual|handbuch/i;

/**
 * Links of a page that lead on to what is looked for, the best first: those named with its words,
 * and the data sheets. Few, because each is one more page that somebody has to read.
 */
export function linksFor(
  want: string,
  title: string,
  text: string,
  base: string,
): { name: string; url: string; sheet: boolean }[] {
  const known = new Set(wordsOf(title));
  const words = [...new Set(wordsOf(want))].filter((w) => w.length > 2 && !STOP.has(w));
  const out = new Map<string, { name: string; url: string; sheet: boolean; score: number }>();
  for (const m of text.matchAll(/(?<!!)\[((?:[^\][]|\[[^\]]*\])*)\]\(\s*<?([^)\s>]+)>?[^)]*\)/g)) {
    const name = plain(m[1] ?? '').slice(0, 80);
    let url: URL;
    try {
      url = new URL(m[2] ?? '', base);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url.protocol)) continue;
    url.hash = '';
    if (url.href === base.split('#')[0] || !name) continue;
    const own = new Set(wordsOf(`${name} ${decodeSafe(url.pathname).replace(/[/_-]+/g, ' ')}`));
    const hit = words.filter((w) => own.has(w));
    const pdf = /\.pdf$/i.test(url.pathname);
    const named = TELLS.test(name) || (pdf && TELLS.test(url.pathname));
    // What the title says as well, every link of the page's own menu says too.
    const score = hit.reduce((s, w) => s + (known.has(w) ? 0.4 : 1), 0) + (named ? 1 : 0);
    if (score < 0.9) continue;
    const was = out.get(url.href);
    if (!was || was.score < score)
      out.set(url.href, {
        name,
        url: url.href,
        sheet: pdf && SHEET.test(`${name} ${url.pathname}`),
        score,
      });
  }
  return [...out.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(({ name, url, sheet }) => ({ name, url, sheet }));
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
