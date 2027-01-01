import { cutPage, reader, type Passage } from './passages.ts';

/**
 * Values out of pages without a model: the number with its unit that stands where the page speaks
 * of a property, with the words it stands in. Nothing is worked out and nothing is guessed: what a
 * page does not say stays empty, and where it says two things both are told.
 */

export interface Want {
  /** What is looked for, in words a page would use: "stall torque". */
  name: string;
  /** What other pages call it, in other languages too: ["Stillstandsmoment"]. */
  also?: string[];
  /** The units it may come in: ["kg·cm", "Nm"]. Without them the words beside the name are taken. */
  units: string[];
}

export interface Found {
  value: string;
  /** The place it stands in, as the page says it. */
  quote: string;
  /** What finds the place on the page again. */
  find: string;
  /** Of a document the page. */
  page?: number;
  /** The page does not use the whole name here: it may be another torque than the one wanted. */
  unsure?: boolean;
  /** Other values the same page gives for it. */
  also: string[];
}

const NUMBER = String.raw`[±~≈<>≤≥]?\s?[-−]?\d+(?:[.,\s’']\d{3})*(?:[.,]\d+)?`;
const MONEY = /^(€|\$|£|¥|eur|euro|usd|gbp|chf|dollar)s?$/i;
const SAME_MONEY: Record<string, string> = { '€': 'eur', euro: 'eur', $: 'usd', '£': 'gbp' };

const safe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A unit as pages write it: kg·cm, kg.cm, kg-cm, kg cm. */
function unitPattern(unit: string): string {
  const parts = unit
    .trim()
    .split(/[\s·.*⋅∙•×x-]+(?=\p{L})/u)
    .filter(Boolean)
    .map(safe);
  return parts.join(String.raw`[\s·.*⋅∙•×x-]{0,3}`);
}

/** A number with one of these units, or a range of two; money also with its sign before it. */
export function valuePattern(units: readonly string[]): RegExp | null {
  const all = units.map((u) => u.trim()).filter(Boolean);
  if (!all.length) return null;
  const money = all.filter((u) => MONEY.test(u));
  // Who writes € writes EUR as well.
  const more = money.flatMap((u) => {
    const key = SAME_MONEY[u.toLowerCase()] ?? u.toLowerCase();
    return [key, ...Object.entries(SAME_MONEY).flatMap(([a, b]) => (b === key ? [a] : []))];
  });
  const forms = [...new Set([...all, ...more])].sort((a, b) => b.length - a.length);
  const unit = `(?:${forms.map(unitPattern).join('|')})`;
  const after = String.raw`(?![\p{L}\d])`;
  const range = String.raw`(?:\s?(?:${unit})?\s?(?:-|–|—|~|/|±|\+/-|to|bis|…|\.\.\.?)\s?${NUMBER})?`;
  // "2.4 oz-in/g" is no torque but one for each gram.
  const each = money.length ? '' : String.raw`(?!\s?/\s?\p{L})`;
  const plain = String.raw`(?<![\d.,\p{L}])${NUMBER}${range}\s?${unit}${after}${each}`;
  const before = more.length
    ? String.raw`|(?<!\p{L})(?:${[...new Set([...money, ...more])].map(safe).join('|')})\s?${NUMBER}`
    : '';
  return new RegExp(`${plain}${before}`, 'giu');
}

/** As it reads, without the letters a document's own font could not say. */
const SIGN = /[€$£¥]|\b(eur|euro|usd|gbp|chf)\b/i;
const tidy = (s: string) => s.replace(/[\s\uFFFD\uE000-\uF8FF]+/g, ' ').trim();
const PRODUCT_DATA = 'Product data';
const bare = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\s·.*⋅∙•×-]+/g, '')
    .replace(',', '.');

/** The words round a value: the beginning of a long list does not show the one that is meant. */
function around(text: string, at: number, most = 180): string {
  const t = text.replace(/\s/g, ' ');
  if (t.length <= most) return tidy(t);
  const from = Math.max(0, Math.min(at - Math.round(most / 2), t.length - most));
  const cut = t.slice(from, from + most);
  // Whole words only.
  return tidy(
    `${from ? '… ' : ''}${from ? cut.replace(/^\S*\s/, '') : cut}`.replace(
      /\s\S*$/,
      from + most < t.length ? ' …' : '$&',
    ),
  );
}

/** What a page tells only machines stands nowhere for a person: the place where it shows the same. */
function seenAt(
  places: Passage[],
  best: { head: string; value: string; quote: string; find: string },
  money: boolean,
  closeness: (key: string) => number,
) {
  if (best.head !== PRODUCT_DATA) return { quote: best.quote, find: best.find };
  const number = /\d+(?:[.,]\d+)?/.exec(best.value)?.[0];
  const same =
    number && new RegExp(`(?<![\\d.,])${number.replace(/[.,]/, '[.,]')}(?![\\d]|[.,]\\d)`);
  // The same number means the same only beside its currency, or beside the name.
  const p =
    same &&
    places.find(
      (p) =>
        p.head !== PRODUCT_DATA &&
        same.test(p.raw) &&
        (money ? SIGN.test(p.raw) : p.key !== '' && closeness(p.key) >= 1),
    );
  return p
    ? { quote: around(p.raw, p.raw.search(same)), find: p.raw.slice(0, 300) }
    : { quote: `${best.quote} (what the page tells search engines)`, find: '' };
}

/** What a page says about one property; null when it says nothing. */
export function findValue(title: string, text: string, want: Want): Found | null {
  const pattern = valuePattern(want.units);
  const money = want.units.some((u) => MONEY.test(u.trim()));
  const names = [want.name, ...(want.also ?? [])].map(reader);
  const share = (s: string) => Math.max(...names.map((n) => n.share(s)));
  /** "Torque" names torque better than "Torque density" does. */
  const closeness = (key: string) =>
    Math.min(1, share(key) / Math.max(1, key.split(/\s+/).length / want.name.split(/\s+/).length));
  const hitAt = (s: string) => {
    const best = names.reduce((a, b) => (b.share(s) > a.share(s) ? b : a));
    return best.hitAt(s);
  };
  const found: {
    head: string;
    sure: number;
    value: string;
    score: number;
    quote: string;
    find: string;
    page?: number;
  }[] = [];
  const places = cutPage(text.replaceAll('º', '°'));
  for (const place of places) {
    // A price stands alone, so what follows it does not belong to it.
    const alone = money && place.key && !share(place.text);
    const p = alone ? { ...place, text: place.key, raw: place.key } : place;
    const own = share(p.text);
    const head = share(p.head);
    // The name stands in the place itself. Only for a price its sign says enough.
    if (!own && !(money && p.i < 60 && p.text.length < 60)) continue;
    const page = Number(/^Page (\d+)$/.exec(p.head)?.[1]) || undefined;
    const base = (own ? own * 3 : 0.9) + head * 0.5 + (p.key ? closeness(p.key) : 0) - p.i / 2000;
    const at = {
      head: p.head,
      sure: own ? Math.max(own, share(`${p.head} ${p.text}`)) : 1,
      quote: tidy(p.text).slice(0, 180),
      find: p.raw.slice(0, 300),
      ...(page ? { page } : {}),
    };
    if (!pattern) {
      // Without a unit: what stands beside the name in a row, or the place itself when it is short.
      const beside = p.key ? tidy(p.text.slice(p.key.length).replace(/^[\s:|]+/, '')) : '';
      const value =
        beside || (own > 0.6 && p.text.length < 140 && p.text !== p.head ? tidy(p.text) : '');
      if (value) found.push({ ...at, value: value.slice(0, 80), score: base + (beside ? 1 : 0) });
      continue;
    }
    const name = hitAt(p.text);
    for (const m of p.text.matchAll(pattern)) {
      // In a sentence with several numbers the nearest to the name is meant, and rather one behind it.
      const far = !own
        ? 0
        : name < 0
          ? 200
          : m.index >= name
            ? m.index - name
            : (name - m.index) * 2;
      found.push({
        ...at,
        quote: around(p.text, m.index),
        value: tidy(m[0]),
        score: base - Math.min(far, 400) / 120,
      });
      if (found.length > 400) break;
    }
  }
  found.sort((a, b) => b.score - a.score);
  const best = found[0];
  if (!best || best.score < 0.3) return null;
  const also = new Map<string, string>();
  for (const f of found.slice(1))
    if (f.score > best.score - 1 && bare(f.value) !== bare(best.value))
      also.set(bare(f.value), f.value);
  return {
    value: best.value,
    ...seenAt(places, best, money, closeness),
    ...(best.sure < 0.99 ? { unsure: true } : {}),
    ...(best.page ? { page: best.page } : {}),
    also: [...also.values()].slice(0, 2),
  };
}

/**
 * The address that opens a page at the place: browsers go to the words after #:~:text= and mark
 * them, and to a page of a PDF by its number.
 */
export function placeLink(url: string, f: Pick<Found, 'find' | 'page' | 'value'>): string {
  const clean = url.split('#')[0] ?? url;
  if (f.page) return `${clean}#page=${f.page}`;
  if (!f.find) return clean;
  const enc = (t: string) => encodeURIComponent(t).replace(/-/g, '%2D');
  // A row of a table: its cells do not stand in one text, so it is looked for from its name to the value.
  const [name = '', second] = f.find
    .split(' | ')
    .map((c) => c.trim())
    .filter(Boolean);
  if (second) return `${clean}#:~:text=${enc(name)},${enc(f.value)}`;
  const words = f.find.trim().split(/\s+/);
  if (words.length <= 12) return `${clean}#:~:text=${enc(words.join(' '))}`;
  return `${clean}#:~:text=${enc(words.slice(0, 6).join(' '))},${enc(words.slice(-4).join(' '))}`;
}
