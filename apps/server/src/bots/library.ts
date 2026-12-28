import type pg from 'pg';

/**
 * An expert's library. A model knows a field the way someone who once read about it does:
 * roughly, and sometimes wrongly in the detail that decides the result. An expert has the
 * sources: the standard, the handbook, the paper, the manual of its program, worked examples.
 * A bot puts those into its library in full; before it relies on a rule or a number it looks
 * the passage up and cites it. The library stays with the bot from job to job.
 *
 * And it proves what it can do: a worked example from a source, reproduced with its own
 * tools, where code compares the result with the answer the source gives.
 */

export interface LibrarySource {
  id: number;
  title: string;
  origin: string;
  chars: number;
}

export interface Passage {
  /** How the bot cites it: L<source>.<part>. */
  ref: string;
  title: string;
  text: string;
}

export interface Proof {
  task: string;
  sourceId: number | null;
  expected: number;
  got: number | null;
  passed: boolean;
  detail: string;
}

export const MAX_SOURCES = 80;
export const MAX_SOURCE_CHARS = 600_000;
const CHUNK_CHARS = 1400;

/** Splits a text into passages at paragraph ends, each about CHUNK_CHARS long. */
export function passagesOf(text: string): string[] {
  const clean = text
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
  const out: string[] = [];
  let cur = '';
  for (const para of clean.split(/\n{2,}/)) {
    const p = para.trim();
    if (!p) continue;
    if (cur && cur.length + p.length + 2 > CHUNK_CHARS) {
      out.push(cur);
      cur = '';
    }
    // One paragraph longer than a passage (a table, a wall of text) is cut by length.
    if (p.length > CHUNK_CHARS * 1.5) {
      if (cur) {
        out.push(cur);
        cur = '';
      }
      for (let i = 0; i < p.length; i += CHUNK_CHARS) out.push(p.slice(i, i + CHUNK_CHARS));
      continue;
    }
    cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur) out.push(cur);
  return out;
}

const THIN_SPACES = [0x2009, 0x202f, 0x00a0].map((c) => String.fromCharCode(c)).join('');

/** The ways a number is written in a source: 1250, 1,250, 1250.0, 1.25e3, 12,5 for 12.5. */
export function numberAppears(value: number, text: string): boolean {
  if (!Number.isFinite(value)) return false;
  const forms = new Set<string>();
  const add = (s: string) => {
    forms.add(s);
    forms.add(s.replace('.', ','));
  };
  add(String(value));
  for (let d = 0; d <= 4; d++) add(value.toFixed(d));
  add(value.toLocaleString('en-US', { maximumFractionDigits: 6 }));
  add(value.toLocaleString('de-DE', { maximumFractionDigits: 6 }));
  add(value.toExponential().replace('e+', 'e'));
  // Thin, narrow and non-breaking spaces, as typeset sources put them into numbers.
  const body = text.replace(new RegExp(`[${THIN_SPACES}]`, 'g'), ' ');
  for (const f of forms) {
    // Not as part of a longer number: 12.5 must not match inside 112.53.
    const escaped = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?<![\\d.,])${escaped}(?![\\d]|[.,]\\d)`).test(body)) return true;
  }
  return false;
}

/** The last number a program printed: by convention its answer. */
export function lastNumber(output: string): number | null {
  const found = output.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi);
  const last = found?.at(-1);
  if (last === undefined) return null;
  const n = Number(last);
  return Number.isFinite(n) ? n : null;
}

export class Library {
  constructor(private readonly pool: pg.Pool) {}

  async sources(botId: string): Promise<LibrarySource[]> {
    const { rows } = await this.pool.query<{
      id: string;
      title: string;
      origin: string;
      chars: number;
    }>('SELECT id, title, origin, chars FROM bot_library_sources WHERE bot_id = $1 ORDER BY id', [
      botId,
    ]);
    return rows.map((r) => ({
      id: Number(r.id),
      title: r.title,
      origin: r.origin,
      chars: r.chars,
    }));
  }

  /** Puts a source into the library in full; the same origin again replaces the old text. */
  async study(
    botId: string,
    s: { title: string; origin: string; text: string },
  ): Promise<{ ok: true; source: LibrarySource; passages: number } | { ok: false; why: string }> {
    const title = s.title.replace(/\s+/g, ' ').trim().slice(0, 200);
    const origin = s.origin.trim().slice(0, 500);
    const text = s.text.slice(0, MAX_SOURCE_CHARS);
    if (title.length < 3) return { ok: false, why: 'Give the source its real title.' };
    if (origin.length < 3) {
      return { ok: false, why: 'Say where it is from: its URL, DOI or full citation.' };
    }
    const parts = passagesOf(text);
    if (text.trim().length < 400 || parts.length === 0) {
      return {
        ok: false,
        why: 'That is too little text to be a source (under 400 characters). Give the document itself, as text: computer_browse keeps the text of a PDF it opens.',
      };
    }
    const have = await this.sources(botId);
    if (have.length >= MAX_SOURCES && !have.some((h) => h.origin === origin)) {
      return { ok: false, why: `Your library holds ${MAX_SOURCES} sources; that is its size.` };
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM bot_library_sources WHERE bot_id = $1 AND origin = $2', [
        botId,
        origin,
      ]);
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO bot_library_sources (bot_id, title, origin, chars)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [botId, title, origin, text.length],
      );
      const id = Number(rows[0]?.id);
      for (let n = 0; n < parts.length; n++) {
        await client.query(
          'INSERT INTO bot_library_chunks (source_id, bot_id, n, text) VALUES ($1, $2, $3, $4)',
          [id, botId, n + 1, parts[n]],
        );
      }
      await client.query('COMMIT');
      return {
        ok: true,
        source: { id, title, origin, chars: text.length },
        passages: parts.length,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /** The passages that fit a question best: all its words first, then any of them. */
  async consult(botId: string, query: string, limit = 5): Promise<Passage[]> {
    const q = query.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!q) return [];
    const run = (tsquery: string, arg: string) =>
      this.pool.query<{ source_id: string; n: number; title: string; text: string }>(
        `SELECT c.source_id, c.n, s.title, c.text
           FROM bot_library_chunks c JOIN bot_library_sources s ON s.id = c.source_id
          WHERE c.bot_id = $1 AND c.tsv @@ ${tsquery}
          ORDER BY ts_rank_cd(c.tsv, ${tsquery}) DESC LIMIT $3`,
        [botId, arg, limit],
      );
    let { rows } = await run(`plainto_tsquery('english', $2)`, q);
    if (rows.length === 0) {
      const words = q.match(/[\p{L}\p{N}]{3,}/gu) ?? [];
      if (words.length === 0) return [];
      ({ rows } = await run(`to_tsquery('english', $2)`, words.slice(0, 12).join(' | ')));
    }
    return rows.map((r) => ({
      ref: `L${r.source_id}.${r.n}`,
      title: r.title,
      text: r.text,
    }));
  }

  /** A source's whole text, for checking that an answer really stands in it. */
  async textOf(botId: string, sourceId: number): Promise<string | null> {
    const { rows } = await this.pool.query<{ text: string }>(
      'SELECT text FROM bot_library_chunks WHERE bot_id = $1 AND source_id = $2 ORDER BY n',
      [botId, sourceId],
    );
    return rows.length ? rows.map((r) => r.text).join('\n\n') : null;
  }

  /**
   * Puts a teammate's sources into this bot's library, passage for passage: what a researcher
   * read for the team, its engineers then find with consult. A source the bot has (same
   * origin) stays as it is; the library's size still holds. Returns how many were added.
   */
  async share(fromBotId: string, toBotId: string): Promise<number> {
    if (fromBotId === toBotId) return 0;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: have } = await client.query<{ n: string }>(
        'SELECT count(*) AS n FROM bot_library_sources WHERE bot_id = $1',
        [toBotId],
      );
      const room = Math.max(0, MAX_SOURCES - Number(have[0]?.n ?? 0));
      const { rows } = await client.query<{
        id: string;
        title: string;
        origin: string;
        chars: number;
      }>(
        `SELECT s.id, s.title, s.origin, s.chars FROM bot_library_sources s
          WHERE s.bot_id = $1
            AND NOT EXISTS (SELECT 1 FROM bot_library_sources t WHERE t.bot_id = $2 AND t.origin = s.origin)
          ORDER BY s.id LIMIT $3`,
        [fromBotId, toBotId, room],
      );
      for (const s of rows) {
        const { rows: made } = await client.query<{ id: string }>(
          `INSERT INTO bot_library_sources (bot_id, title, origin, chars)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [toBotId, s.title, s.origin, s.chars],
        );
        await client.query(
          `INSERT INTO bot_library_chunks (source_id, bot_id, n, text)
           SELECT $1, $2, n, text FROM bot_library_chunks WHERE source_id = $3 ORDER BY n`,
          [made[0]?.id, toBotId, s.id],
        );
      }
      await client.query('COMMIT');
      return rows.length;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async proofs(botId: string): Promise<Proof[]> {
    const { rows } = await this.pool.query<{
      task: string;
      source_id: string | null;
      expected: number;
      got: number | null;
      passed: boolean;
      detail: string;
    }>('SELECT * FROM bot_proofs WHERE bot_id = $1 ORDER BY created_at', [botId]);
    return rows.map((r) => ({
      task: r.task,
      sourceId: r.source_id === null ? null : Number(r.source_id),
      expected: r.expected,
      got: r.got,
      passed: r.passed,
      detail: r.detail,
    }));
  }

  async recordProof(botId: string, p: Proof): Promise<void> {
    await this.pool.query(
      `INSERT INTO bot_proofs (bot_id, task, source_id, expected, got, passed, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (bot_id, task) DO UPDATE SET source_id = $3, expected = $4, got = $5,
         passed = $6, detail = $7, created_at = now()`,
      [
        botId,
        p.task.slice(0, 300),
        p.sourceId,
        p.expected,
        p.got,
        p.passed,
        p.detail.slice(0, 600),
      ],
    );
  }
}
