/**
 * The web search of a bot: the plain page of the search engine every bot computer may reach,
 * read from that computer. Without it a researcher who was told to search the web had no tool
 * that searched, tried the engines it knew, and found them all closed.
 */

export interface WebHit {
  title: string;
  url: string;
  snippet: string;
}

const PAGE = 'https://lite.duckduckgo.com/lite/?q=';
/** Says what it is: whoever does not want a program asking may turn it away. */
const AGENT = 'Reality/1.0 (research assistant)';
/** The search of an encyclopedia that is open to programs, for when the engine is not. */
const OPEN_SEARCH = 'https://en.wikipedia.org/w/api.php';

/** The command that fetches the result page; the query never leaves its quotes. */
export function searchCommand(query: string): string {
  const q = encodeURIComponent(query).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `curl -sS -L --max-time 30 -A "${AGENT}" '${PAGE}${q}'`;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

const plain = (html: string): string =>
  html
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, e: string) => {
      if (!e.startsWith('#')) return ENTITIES[e.toLowerCase()] ?? all;
      const n = /^#x/i.test(e) ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all;
    })
    .replace(/\s+/g, ' ')
    .trim();

/** The results of the page, in its order, each address once and without the advertisements. */
export function readHits(html: string, limit = 8): WebHit[] {
  const out: WebHit[] = [];
  const seen = new Set<string>();
  // A result is its link and what follows it up to the next link: the snippet is in there.
  for (const part of html.split(/<a\b(?=[^>]*\bresult-link\b)/i).slice(1)) {
    const href = plain(/\bhref=["']([^"']+)["']/i.exec(part)?.[1] ?? '');
    const via = /[?&]uddg=([^&]+)/.exec(href)?.[1];
    let url = href;
    try {
      if (via) url = decodeURIComponent(via);
    } catch {
      continue;
    }
    if (!/^https?:\/\//i.test(url) || /duckduckgo\.com\/y\.js/i.test(url) || seen.has(url))
      continue;
    seen.add(url);
    out.push({
      url,
      title: plain(/^[^>]*>([\s\S]*?)<\/a>/i.exec(part)?.[1] ?? ''),
      snippet: plain(
        /class=["']result-snippet["'][^>]*>([\s\S]*?)<\/td>/i.exec(part)?.[1] ?? '',
      ).slice(0, 400),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** The page that asks for a human. It is taken at its word: nobody here tries to pass it. */
export const wantsHuman = (page: string): boolean =>
  /made by a human|bots use DuckDuckGo|anomaly-modal|complete the following challenge/i.test(page);

/** The pages an open encyclopedia has on a query; first all of its words, then any of them. */
export async function searchOpen(
  query: string,
  get: typeof globalThis.fetch = globalThis.fetch,
  limit = 6,
): Promise<WebHit[]> {
  const words = query.match(/[\p{L}\p{N}][\p{L}\p{N}.-]*/gu) ?? [];
  if (!words.length) return [];
  for (const text of [words.join(' '), words.join(' OR ')]) {
    const url = new URL(OPEN_SEARCH);
    url.search = new URLSearchParams({
      action: 'query',
      list: 'search',
      format: 'json',
      srlimit: String(limit),
      srsearch: text,
    }).toString();
    const res = await get(url, {
      headers: { 'user-agent': AGENT },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as {
      query?: { search?: { title?: unknown; snippet?: unknown }[] };
    };
    const hits = (body.query?.search ?? []).flatMap((x) =>
      typeof x.title === 'string'
        ? [
            {
              title: x.title,
              url: `https://en.wikipedia.org/wiki/${encodeURIComponent(x.title.replace(/ /g, '_'))}`,
              snippet: plain(typeof x.snippet === 'string' ? x.snippet : '').slice(0, 400),
            },
          ]
        : [],
    );
    if (hits.length) return hits;
  }
  return [];
}

/** What a search came to: its hits, a page that says there are none, or no answer. */
export interface WebAnswer {
  hits: WebHit[];
  none: boolean;
}

/**
 * One line for the searches of all bots. They leave from one address, and an engine that is asked
 * by several researchers in the same second answers one of them and turns the rest away. So one
 * search goes at a time, with a pause after it (a longer one after a refusal), and what a
 * colleague has just looked up is not asked again.
 */
export class SearchLine {
  private last: Promise<unknown> = Promise.resolve();
  private free = 0;
  /** Until then the engine wants humans only, and is left alone. */
  private closed = 0;
  private readonly known = new Map<string, { at: number; answer: WebAnswer }>();

  constructor(
    private readonly gapMs = 4_000,
    private readonly refusedMs = 20_000,
    private readonly keepMs = 30 * 60_000,
    private readonly closedMs = 30 * 60_000,
  ) {}

  ask(query: string, fetch: () => Promise<string>): Promise<WebAnswer> {
    const mine = this.last.then(() => this.next(query, fetch));
    this.last = mine.catch(() => undefined);
    return mine;
  }

  private async next(query: string, fetch: () => Promise<string>): Promise<WebAnswer> {
    const key = query.toLowerCase().replace(/\s+/g, ' ').trim();
    for (const [k, v] of this.known) if (Date.now() - v.at > this.keepMs) this.known.delete(k);
    const had = this.known.get(key);
    if (had) return had.answer;
    if (Date.now() < this.closed) return { hits: [], none: false };
    const wait = this.free - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    let answered = false;
    try {
      const page = await fetch();
      if (wantsHuman(page)) this.closed = Date.now() + this.closedMs;
      const hits = readHits(page);
      const answer = { hits, none: !hits.length && /no (more )?results/i.test(page) };
      answered = hits.length > 0 || answer.none;
      if (answered) this.known.set(key, { at: Date.now(), answer });
      return answer;
    } finally {
      this.free = Date.now() + (answered ? this.gapMs : this.refusedMs);
    }
  }
}

/** Whether a computer that may reach these domains may reach this address. */
export function reaches(allowed: string[], url: string): boolean {
  const host = new URL(url).hostname.toLowerCase();
  return allowed.some((d) => host === d || host.endsWith(`.${d}`));
}

/** What the bot reads: the hits, and which of their sites it still has to ask for. */
export function hitsText(query: string, hits: WebHit[], allowed: string[], open = false): string {
  const closed = [
    ...new Set(
      hits
        .filter((h) => !reaches(allowed, h.url))
        .map((h) => new URL(h.url).hostname.replace(/^www\./, '')),
    ),
  ];
  return [
    ...(open
      ? [
          'The web search engine lets no programs in right now, so these are the pages of an encyclopedia in English: search it with English words, and few of them. The references at the end of a page name the makers, data sheets and reports its numbers come from: open those too. Do not open the search engine in the browser.',
        ]
      : []),
    `${hits.length} results for "${query}" (what a result says is a hint, not a source: open the page and study it):`,
    ...hits.map(
      (h, i) =>
        `${i + 1}. ${h.title}\n   ${h.url}${reaches(allowed, h.url) ? '' : ' (not open to your computer yet)'}\n   ${h.snippet}`,
    ),
    ...(closed.length
      ? [
          `Not open yet: ${closed.join(', ')}. Ask only for the sites worth reading, all of them together: request_equipment while you equip yourself, ask_access later.`,
        ]
      : []),
  ].join('\n');
}
