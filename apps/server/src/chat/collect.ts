import { gunzipSync } from 'node:zlib';
import { asksForPerson } from '../computer/computers.ts';
import { crawl, type CrawlComputer, type Crawled } from '../computer/crawl.ts';
import { fetchCommand, stepResult, type Fetched } from '../computer/documents.ts';
import { SiteTour } from '../computer/site-tour.ts';
import type { TourPlace } from '../computer/reading.ts';
import type { WebHit } from '../computer/web-search.ts';
import { linksFor, reader } from './passages.ts';
import { pageKey, type ReadPages } from './read-pages.ts';
import { findValue, placeLink, type Found, type Want } from './values.ts';

/**
 * Many pages for one question, in one step and without a model: it searches, reads the pages side
 * by side, takes out the values that were asked for, and gives a table in which every value leads
 * to the place it stands at. A researcher opened twenty-five pages one after the other for a robot
 * arm, and each was a step that had to be paid for with all that was read before.
 */

export interface CollectAsk {
  about: string;
  searches: string[];
  urls: string[];
  wants: Want[];
  pages: number;
}

export interface CollectedValue extends Found {
  link: string;
}
export interface CollectedRow {
  title: string;
  url: string;
  values: (CollectedValue | null)[];
  /** The day it was read, when that was not just now. */
  since?: string;
}
export interface Collected {
  rows: CollectedRow[];
  read: number;
  remembered: number;
  /** Pages that gave nothing, and why. */
  without: { url: string; why: string }[];
  /** Searches the engine gave no answer to, twice. */
  unanswered: string[];
  /** Sites that this bot may not open yet. */
  closed: string[];
}

export interface CollectDeps {
  pc: CrawlComputer;
  botId: string;
  ownerId: string | null;
  /** What a search finds; not answered when the engine was silent and this is from elsewhere. */
  search: (query: string) => Promise<{ hits: WebHit[]; answered: boolean }>;
  /** Whether the bot may open a site. */
  open: (host: string) => boolean;
  memory?: Pick<ReadPages, 'keep' | 'get' | 'about'>;
  now?: () => number;
}

export const MOST_PAGES = 30;
/** Pages read at once; after each such round the table on the screen grows. */
const ROUND = 8;
/** After this nothing new is begun: a bot that waits for minutes looks dead. */
const SECONDS = 150;
/** Of one site, so that one big shop is not the whole answer. */
const OF_ONE_SITE = 4;
const MOST_SHEETS = 8;
/** Words of a search that say nothing about the thing. */
const GENERAL =
  'specs spec specification specifications datasheet data sheet datenblatt technische daten buy kaufen price preis shop review comparison best';
const DAY_OLD = 1;
const WEEK_OLD = 7;

export const isPdf = (url: string) => /\.pdf([?#]|$)/i.test(url);
export const hostOf = (url: string) => new URL(url).hostname.toLowerCase().replace(/^www\./, '');
/** Without what every page of a shop has behind its name. */
export const shortTitle = (t: string) =>
  (t.split(/\s[|–—·»:]\s|\s-\s(?=[^-]{2,30}$)/)[0] ?? t).replace(/\s+/g, ' ').trim().slice(0, 90);

export interface Page {
  url: string;
  title: string;
  text: string;
  since?: string;
  /** Read without a browser. */
  plain?: boolean;
}

export async function collect(d: CollectDeps, ask: CollectAsk): Promise<Collected> {
  const now = d.now ?? Date.now;
  const until = now() + SECONDS * 1000;
  const out: Collected = {
    rows: [],
    read: 0,
    remembered: 0,
    without: [],
    unanswered: [],
    closed: [],
  };
  // A price of last week is no price; a dimension is the same tomorrow.
  const days = ask.wants.some((w) =>
    w.units.some((u) => /^(€|\$|£|eur|usd|gbp|chf)$/i.test(u.trim())),
  )
    ? DAY_OLD
    : WEEK_OLD;

  const queue: string[] = [];
  const known = new Set<string>();
  const ofSite = new Map<string, number>();
  const closed = new Set<string>();
  const given = new Set<string>();
  const add = (url: string, asked = false) => {
    let key: string;
    let host: string;
    try {
      if (!/^https?:/i.test(url)) return;
      key = pageKey(url);
      host = hostOf(url);
    } catch {
      return;
    }
    if (known.has(key)) return;
    if (!d.open(host)) {
      closed.add(host);
      return;
    }
    const n = ofSite.get(host) ?? 0;
    if (asked) given.add(key);
    else if (n >= OF_ONE_SITE) return;
    known.add(key);
    ofSite.set(host, n + 1);
    queue.push(key);
  };
  for (const u of ask.urls) add(u, true);

  // The real pages go by in the browser, and nothing waits for it but the end.
  const tour = new SiteTour(d.pc, d.botId);
  const search = (q: string) => d.search(q).catch(() => ({ hits: [], answered: false }));
  const first = await Promise.all(ask.searches.map(search));
  // The first of every search before the second of any.
  for (let i = 0; i < 10; i++) for (const f of first) if (f.answered) add(f.hits[i]?.url ?? '');
  // An engine that was asked too fast answers a moment later: meanwhile the first pages are read.
  let late: Promise<void> | null = null;
  const silent = ask.searches.filter((_, i) => !first[i]?.answered);
  if (silent.length)
    late = Promise.all(
      silent.map(async (q) => {
        const found = await search(q);
        if (!found.answered) out.unanswered.push(q);
        for (const h of found.hits) add(h.url);
      }),
    ).then(() => undefined);
  // Of what was read before only what is called so: the motors of last time are no drivers.
  const asked = reader(ask.about);
  for (const p of (await d.memory?.about(d.ownerId, ask.about, days).catch(() => [])) ?? [])
    if (asked.share(p.title) >= 0.99) add(p.url);

  // Its tab is the one in front before others open behind it.
  await tour.ready();
  let sheets = 0;
  let begun = 0;
  const take = async (p: Page, into?: CollectedRow): Promise<CollectedRow> => {
    const row = into ?? {
      title: shortTitle(p.title) || hostOf(p.url),
      url: p.url,
      values: ask.wants.map(() => null),
      ...(p.since ? { since: p.since } : {}),
    };
    const taken: TourPlace[] = [];
    ask.wants.forEach((w, i) => {
      if (row.values[i]) return;
      const v = findValue(p.title, p.text, w);
      if (!v) return;
      row.values[i] = { ...v, link: placeLink(p.url, v) };
      taken.push({ find: v.find, ...(v.page ? { page: v.page } : {}) });
    });
    tour.took(p.url, taken);
    return row;
  };

  // What the values are called, other things say as well.
  const other = new Set(
    `${ask.wants.map((w) => w.name).join(' ')} ${GENERAL}`.toLowerCase().split(/\s+/),
  );
  const subject = [ask.about, ...ask.searches].map((s) =>
    reader(
      s
        .split(/\s+/)
        .filter((w) => !other.has(w.toLowerCase()))
        .join(' ') || s,
    ),
  );
  const about = (p: Page) => {
    if (given.has(p.url)) return true;
    // A camera's page has the word servo in it, too: once, and not in its name.
    const often = p.text.slice(0, 4000).split(/[\n.;|]+/);
    return subject.some(
      (s) =>
        s.share(p.title.replace(/\.(pdf|html?)$/i, '')) > 0 ||
        (s.share(p.text.slice(0, 1500)) >= 0.45 && often.filter((t) => s.share(t) > 0).length >= 3),
    );
  };
  while (begun < ask.pages && now() < until) {
    if (!queue.length) {
      await late;
      if (!queue.length) break;
    }
    const round = queue.splice(0, Math.min(ROUND, ask.pages - begun));
    begun += round.length;
    tour.reading(round.filter((u) => !isPdf(u)));
    const pages = await readAll(d, round, days, until - now(), out);
    const poor: { page: Page; row: CollectedRow }[] = [];
    // A shop may write its figures only in a browser: where most are missing it is opened there.
    const thin = pages.filter((p) => {
      const open = ask.wants.filter((w) => !findValue(p.title, p.text, w)).length;
      return p.plain && open > ask.wants.length / 2 && about(p);
    });
    if (thin.length && now() < until) {
      const again = await readAll(
        d,
        thin.map((p) => p.url),
        days,
        until - now(),
        { ...out, without: [] },
        true,
      );
      for (const p of again) {
        const i = pages.findIndex((x) => x.url === p.url);
        if (i >= 0 && p.text.length > (pages[i]?.text.length ?? 0)) pages[i] = p;
      }
    }
    for (const page of pages) {
      // A camera has a weight too. Who gave an address knows why.
      if (!about(page)) {
        out.without.push({ url: page.url, why: 'it is about something else' });
        continue;
      }
      const row = await take(page);
      if (row.values.every(Boolean)) out.rows.push(row);
      else poor.push({ page, row });
    }
    // What the page of a part does not say, its data sheet does.
    const further = poor.map(({ page, row }) => {
      const open = ask.wants.filter((_, i) => !row.values[i]).map((w) => w.name);
      const sheet = isPdf(page.url)
        ? undefined
        : linksFor(open.join(' '), page.title, page.text, page.url).find(
            (l) => l.sheet && d.open(hostOf(l.url)),
          );
      return { page, row, sheet: sheet && sheets++ < MOST_SHEETS ? sheet.url : undefined };
    });
    const asked = [...new Set(further.flatMap((f) => f.sheet ?? []))];
    const read =
      asked.length && now() < until
        ? await readAll(d, asked, WEEK_OLD * 12, until - now(), { ...out, without: [] })
        : [];
    for (const { page, row, sheet } of further) {
      const doc = sheet && read.find((p) => pageKey(p.url) === pageKey(sheet));
      if (doc) await take(doc, row);
      if (row.values.some(Boolean)) out.rows.push(row);
      else {
        out.without.push({ url: page.url, why: 'it says none of it' });
        // A list of things, not a thing: two of those it names.
        for (const l of linksFor(ask.about, '', page.text, page.url)
          .filter((l) => hostOf(l.url) === hostOf(page.url) && !l.sheet)
          .slice(0, 2))
          add(l.url);
      }
    }
  }
  const full = (r: CollectedRow) => r.values.filter(Boolean).length;
  out.rows.sort((a, b) => full(b) - full(a));
  out.closed = [...closed].slice(0, 8);
  await tour.done();
  return out;
}

/** The text of these pages: from what was read before, from the browser, and of documents. */
export async function readAll(
  d: CollectDeps,
  urls: readonly string[],
  days: number,
  ms: number,
  out: Pick<Collected, 'read' | 'remembered' | 'without'>,
  full = false,
): Promise<Page[]> {
  const had = full ? [] : ((await d.memory?.get(d.ownerId, urls, days).catch(() => [])) ?? []);
  const pages: Page[] = had.map((p) => ({
    url: p.url,
    title: p.title,
    text: p.text,
    since: p.readAt.toISOString().slice(0, 10),
  }));
  out.remembered += had.length;
  const rest = urls.filter((u) => !had.some((p) => p.url === pageKey(u)));
  const keep = async (p: Page) => {
    out.read++;
    pages.push(p);
    await d.memory
      ?.keep(d.ownerId, { url: p.url, title: p.title, text: p.text })
      .catch(() => undefined);
  };
  const seconds = Math.max(15, Math.min(60, Math.round(ms / 1000)));
  const documents = rest.filter(isPdf);
  const sites: Promise<Crawled[]> = crawl(
    d.pc,
    d.botId,
    rest.filter((u) => !isPdf(u)),
    seconds,
  ).catch((err: unknown) =>
    rest.filter((u) => !isPdf(u)).map((url) => ({ url, why: String(err).slice(0, 120) })),
  );
  // Two documents at a time: each keeps a processor busy for seconds.
  const read = async (urls: string[]) => {
    const next = urls.values();
    await Promise.all(
      [0, 1].map(async () => {
        for (const url of next) {
          const doc = await readDocument(d, url, Math.max(seconds, Math.min(150, ms / 1000))).catch(
            () => null,
          );
          if (doc) await keep(doc);
          else out.without.push({ url, why: 'the document could not be read' });
        }
      }),
    );
  };
  await read(documents);
  const came = await sites;
  // Some addresses do not say that a document lies there.
  await read(came.filter((p) => p.document).map((p) => p.url));
  for (const p of came.filter((p) => !p.document)) {
    const person = p.text !== undefined && asksForPerson(p.title ?? '', p.text);
    if (!p.text || person)
      out.without.push({
        url: p.asked ?? p.url,
        why: person ? 'the site asks for a person' : (p.why ?? 'no text on it'),
      });
    // Known by the address it was asked for, so that it is found again under it.
    else
      await keep({
        url: pageKey(p.asked ?? p.url),
        title: p.title ?? '',
        text: p.text,
        ...(p.plain ? { plain: true } : {}),
      });
  }
  return pages;
}

async function readDocument(d: CollectDeps, url: string, seconds: number): Promise<Page | null> {
  const ran = await d.pc.exec(d.botId, fetchCommand(url), seconds, `Reads the document ${url}`);
  const doc = stepResult<Fetched>(ran.output);
  if (doc?.kind !== 'pdf' || !doc.text || (doc.chars ?? 0) > 8_000_000) return null;
  const text = gunzipSync(await d.pc.readBytes(d.botId, `${doc.text}.gz`, 4_000_000), {
    maxOutputLength: 32_000_000,
  }).toString('utf8');
  return { url: pageKey(url), title: doc.title || (url.split('/').pop() ?? url), text };
}

/* ---------- What the bot and the person see ---------- */

const line = (s: string) => s.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();

/** The table for the bot: each value, and below it the words it stands in. */
export function collectedText(ask: CollectAsk, c: Collected): string {
  const some = c.rows.slice(0, 24);
  const why = new Map<string, string[]>();
  for (const w of c.without) why.set(w.why, [...(why.get(w.why) ?? []), hostOf(w.url)]);
  const quotes = some.flatMap((r, n) =>
    r.values.flatMap((v, i) =>
      v
        ? [
            `${n + 1} ${ask.wants[i]?.name}: "${v.quote}"${v.page ? ` (page ${v.page}, ${v.link})` : ''}${v.also.length ? `; the page also says ${v.also.join(', ')}` : ''}`,
          ]
        : [],
    ),
  );
  return [
    `${c.rows.length} of ${c.read + c.remembered} pages on "${ask.about}" say something of it${c.remembered ? ` (${c.remembered} read before by you or a colleague)` : ''}.`,
    '',
    ...(some.length
      ? [
          `| # | page | ${ask.wants.map((w) => line(w.name)).join(' | ')} | address |`,
          `|${' --- |'.repeat(ask.wants.length + 3)}`,
          ...some.map(
            (r, n) =>
              `| ${n + 1} | ${line(r.title)} | ${r.values.map((v) => (v ? `${line(v.value)}${v.unsure ? ' ?' : ''}` : '–')).join(' | ')} | ${r.url}${r.since ? ` (read ${r.since})` : ''} |`,
          ),
          '',
          'Where each value stands:',
          ...quotes.map((q) => line(q).slice(0, 320)),
          '',
          'Taken out by a program, word for word: check in the quoted words that a value is meant for the thing and the condition you need. "–" means the page does not say it, "?" that it does not use the whole name you gave. The person sees the table with a link to every place.',
        ]
      : []),
    ...(why.size
      ? [
          `Without a result: ${[...why].map(([w, hosts]) => `${w}: ${[...new Set(hosts)].slice(0, 8).join(', ')}`).join('; ')}.`,
        ]
      : []),
    ...(c.unanswered.length
      ? [
          `The search engine gave no answer to: ${c.unanswered.map((q) => `"${q}"`).join(', ')}. That does not mean that there is nothing.`,
        ]
      : []),
    ...(c.closed.length
      ? [`Not opened, because they are not allowed yet (ask_access): ${c.closed.join(', ')}.`]
      : []),
  ]
    .join('\n')
    .slice(0, 16_000);
}
