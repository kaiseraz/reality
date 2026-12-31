/**
 * The places of a page that speak of what a bot looks for, instead of its first 20,000 letters:
 * the question decides, no model. Tables keep the names of their columns, every place the heading
 * it stands under, and all of it stays word for word, so that the bot can judge and quote it.
 */

const STOP = new Set(
  'the and for with from into this that you can could please what which who how does much many tell open page are its use uses used was were has have had wie was ist der die das ein eine in von is of to me it on at under hat haben welche welcher welches viel viele wann wo hoch by an when where why'.split(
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
    .replace(/\[((?:[^\][]|\[[^\]]*\])*)\]\([^)]*\)/g, '$1')
    .replace(/\\([[\]()_*#|.-])/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();

interface Passage {
  text: string;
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

/** The page cut into places: paragraphs, list entries and rows, each with its heading. */
export function cutPage(text: string): Passage[] {
  const out: Passage[] = [];
  let head = '';
  let para: string[] = [];
  let columns: string[] | null = null;
  const add = (t: string, key = '') => {
    if (t.length > 1) out.push({ text: t, head, key, i: out.length });
  };
  const flush = () => {
    if (para.length) add(plain(para.join(' ')));
    para = [];
  };
  const lines = text.split(/\r?\n/);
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
    const label = p.text.length <= 40 && p.text !== p.head && !/[.!?:;,]$|\|/.test(p.text);
    return label && next && next.head === p.head && next.text.length <= 200
      ? { ...p, text: `${p.text}: ${next.text}`, key: p.text }
      : p;
  });
}

/** The best places for these words, in the order of the page, together at most `room` letters. */
export function passagesFor(want: string, title: string, text: string, room = 5000): string[] {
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
  const forms = words.map((w) => SAME.find((s) => s.includes(w)) ?? [w]);
  const hits = (s: string) => {
    const own = wordsOf(s);
    // "lengths", "Gesamtlänge", but not "designated" for "design".
    const same = (o: string, w: string) =>
      o === w ||
      (w.length > 3 &&
        ((o.startsWith(w) && o.length - w.length < 3) || (w.length > 4 && o.endsWith(w))));
    return forms.map((f) => f.some((w) => own.some((o) => same(o, w))));
  };
  const seen = all.map((p) => hits(p.text));
  const often = forms.map((_, k) => seen.filter((h) => h[k]).length);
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
    return { p, score: found || under ? score : p.i < 6 && p.text.length > 60 ? 0.2 : 0 };
  });
  const taken: Passage[] = [];
  const told = new Set<string>();
  let used = 0;
  for (const { p, score } of scored.sort((a, b) => b.score - a.score)) {
    if (score <= 0 || taken.length >= 12) break;
    const size = Math.min(p.text.length, 900) + p.head.length + 3;
    if (told.has(p.text) || p.text === p.head || used + size > room) continue;
    told.add(p.text);
    used += size;
    taken.push(p);
  }
  return taken
    .sort((a, b) => a.i - b.i)
    .map((p) => {
      const t = p.text.length > 900 ? `${p.text.slice(0, 600)} … ${p.text.slice(-280)}` : p.text;
      return p.head && p.head !== p.text ? `[${p.head}] ${t}` : t;
    });
}
