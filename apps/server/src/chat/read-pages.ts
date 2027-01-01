import type pg from 'pg';

/**
 * What the bots of one person have read, page by page: the next one that needs it takes it from
 * here, in no time and without asking the site again. It is a copy of what stood there on that day,
 * so each use says how old it may be.
 */
export interface KeptPage {
  url: string;
  title: string;
  text: string;
  readAt: Date;
}

const MOST_PAGES = 3000;
const MOST_CHARS = 8_000_000;
/** So much is searched as it stands: what a page is about stands at its beginning. */
const SEARCHED = 60_000;
/** Of the rest every word counts once: PostgreSQL's index of one text holds a megabyte. */
const MOST_WORDS = 400_000;
const ownerKey = (ownerId: string | null) => ownerId ?? 'local';

/** What is searched of a text, to its last page. */
export function searched(text: string): string {
  const rest = new Set(
    text
      .slice(SEARCHED)
      .toLowerCase()
      .match(/[\p{L}\p{N}]{2,60}/gu),
  );
  return `${text.slice(0, SEARCHED)} ${[...rest].join(' ').slice(0, MOST_WORDS)}`;
}

/** One page is one page, whatever a link adds to count its visitors. */
export function pageKey(url: string): string {
  const u = new URL(url);
  u.hash = '';
  for (const k of [...u.searchParams.keys()])
    if (/^(utm_|gclid|fbclid|msclkid|mc_[ce]id$|ref$|ref_$|srsltid)/i.test(k))
      u.searchParams.delete(k);
  return u.href;
}

export class ReadPages {
  constructor(private readonly pool: pg.Pool) {}

  async keep(
    ownerId: string | null,
    p: { url: string; title: string; text: string },
  ): Promise<void> {
    // PostgreSQL takes no zero byte in a text.
    const clean = (s: string) => s.replaceAll('\u0000', '');
    const key = ownerKey(ownerId);
    const text = clean(p.text).slice(0, MOST_CHARS);
    await this.pool.query(
      `INSERT INTO read_pages (owner_key, url, title, text, tsv)
       VALUES ($1, $2, $3, $4, to_tsvector('simple', $3 || ' ' || $5))
       ON CONFLICT (owner_key, url) DO UPDATE
          SET title = excluded.title, text = excluded.text, tsv = excluded.tsv, read_at = now()`,
      [key, pageKey(p.url), clean(p.title).slice(0, 300), text, searched(text)],
    );
    await this.pool.query(
      `DELETE FROM read_pages WHERE owner_key = $1 AND url IN (
         SELECT url FROM read_pages WHERE owner_key = $1 ORDER BY read_at DESC OFFSET ${MOST_PAGES})`,
      [key],
    );
  }

  /** Those of these pages that were read within so many days. */
  async get(ownerId: string | null, urls: readonly string[], days: number): Promise<KeptPage[]> {
    if (!urls.length) return [];
    const { rows } = await this.pool.query<KeptPage>(
      `SELECT url, title, text, read_at AS "readAt" FROM read_pages
        WHERE owner_key = $1 AND url = ANY($2) AND read_at > now() - make_interval(hours => $3)`,
      [ownerKey(ownerId), urls.map(pageKey), Math.round(days * 24)],
    );
    return rows;
  }

  /** Addresses of pages already read that speak of this, the best first. */
  async about(
    ownerId: string | null,
    words: string,
    days: number,
    limit = 6,
  ): Promise<{ url: string; title: string }[]> {
    const { rows } = await this.pool.query<{ url: string; title: string }>(
      `SELECT url, title FROM read_pages, plainto_tsquery('simple', $2) q
        WHERE owner_key = $1 AND tsv @@ q AND read_at > now() - make_interval(hours => $3)
        ORDER BY ts_rank_cd(tsv, q) DESC LIMIT $4`,
      [ownerKey(ownerId), words.slice(0, 300), Math.round(days * 24), limit],
    );
    return rows;
  }
}
