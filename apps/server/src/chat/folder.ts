import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type pg from 'pg';
import {
  KNOWLEDGE_KINDS,
  type KnowledgeFinding,
  type KnowledgeFolder,
  type KnowledgeKind,
  type KnowledgePart,
} from '@reality/schemas';
import { picturesCommand, stepResult, type Pictures } from '../computer/documents.ts';
import { SiteTour } from '../computer/site-tour.ts';
import { hostOf, isPdf, readAll, type CollectDeps } from './collect.ts';
import { chosen, findings, type Finding } from './findings.ts';
import { linksFor, reader } from './passages.ts';
import { pageKey } from './read-pages.ts';

/**
 * The knowledge folder of a project: what is known about the thing a team builds, part by part,
 * before anybody draws it. Drawings, files to load, rules, formulas, figures, what went wrong for
 * others, each with the place it was taken from, and openly what nobody found. It is put together
 * without a model, belongs to the chat, and everyone in it builds on the same one.
 */

export interface PartAsk {
  name: string;
  also: string[];
  searches: string[];
  urls: string[];
  shapes: [number, number][][];
  /** What is known not to be had, and what is taken instead. */
  gap: string;
}
export interface FolderAsk {
  about: string;
  parts: PartAsk[];
  needs: KnowledgeKind[];
}

export interface Gathered {
  parts: { ask: PartAsk; found: Finding[]; read: number }[];
  read: number;
  remembered: number;
  without: { url: string; why: string }[];
  unanswered: string[];
  closed: string[];
}

/** An address and what stands there, where the document itself is only called "print_final2". */
export interface Named {
  url: string;
  title: string;
}

export interface FolderDeps extends CollectDeps {
  /** Free full texts of studies, and of an encyclopedia the articles: both answer always. */
  papers: (query: string) => Promise<Named[]>;
  articles: (query: string) => Promise<Named[]>;
}

const SECONDS = 270;
const ROUND = 8;
const PAGES_PER_PART = 9;
const MOST_PAGES = 54;
const OF_ONE_SITE = 8;
/** Links a page gives for one part that are followed. */
const FURTHER = 2;
const DAYS = 30;

export const LABEL: Record<KnowledgeKind, string> = {
  drawing: 'Drawing',
  cad: 'CAD',
  rule: 'Rule',
  formula: 'Formula',
  value: 'Figure',
  lesson: 'Lesson',
  basics: 'How it works',
};
const MISSING: Record<KnowledgeKind, string> = {
  drawing: 'No drawing',
  cad: 'No CAD file',
  rule: 'No rule or standard',
  formula: 'No formula',
  value: 'No figures',
  lesson: 'Nothing about what went wrong for others',
  basics: 'No explanation of how it works',
};

/** What is searched for a part when the bot names nothing better. */
const searchesFor = (about: string, p: PartAsk): string[] => {
  const name = reader(about).share(p.name) > 0 ? p.name : `${about} ${p.name}`;
  return [
    `${name} technical drawing dimensions`,
    `${name} regulations requirements`,
    `${name} design calculation lessons learned`,
  ];
};

/** Reads for all parts at once: a rule book found for the brakes speaks of the wheels as well. */
export async function gather(
  d: FolderDeps,
  ask: FolderAsk,
  now: () => number = Date.now,
): Promise<Gathered> {
  const until = now() + SECONDS * 1000;
  const most = Math.min(MOST_PAGES, ask.parts.length * PAGES_PER_PART);
  const out: Gathered = {
    parts: ask.parts.map((p) => ({ ask: p, found: [], read: 0 })),
    read: 0,
    remembered: 0,
    without: [],
    unanswered: [],
    closed: [],
  };
  const queues = ask.parts.map((): string[] => []);
  const known = new Set<string>();
  const ofSite = new Map<string, number>();
  const closed = new Set<string>();
  const given = new Set<string>();
  const named = new Map<string, string>();
  const studies = new Set<string>();
  const add = (part: number, url: string, first = false) => {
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
    if (!first && n >= OF_ONE_SITE) return;
    known.add(key);
    // Who gave an address knows why.
    if (first) given.add(key);
    ofSite.set(host, n + 1);
    if (first) queues[part]?.unshift(key);
    else queues[part]?.push(key);
  };
  ask.parts.forEach((p, i) => p.urls.toReversed().forEach((u) => add(i, u, true)));

  const tour = new SiteTour(d.pc, d.botId);
  await tour.ready();

  // The searches run one after the other for the engine's sake; what they find is read meanwhile.
  let searching = true;
  const searches = ask.parts.map((p) =>
    p.searches.length ? p.searches : searchesFor(ask.about, p),
  );
  const looking = (async () => {
    for (const [i, p] of ask.parts.entries()) {
      const [articles, papers] = await Promise.all(
        [d.articles, d.papers].map((of) => of(`${ask.about} ${p.name}`).catch((): Named[] => [])),
      );
      for (const x of papers ?? []) studies.add(pageKey(x.url));
      for (const x of [...(articles ?? []), ...(papers ?? [])]) {
        add(i, x.url);
        named.set(pageKey(x.url), x.title);
      }
    }
    for (let n = 0; n < 4; n++)
      for (const [i, of] of searches.entries()) {
        const q = of[n];
        if (!q || now() > until - 40_000) continue;
        const r = await d.search(q).catch(() => ({ hits: [], answered: false }));
        if (!r.answered) out.unanswered.push(q);
        for (const h of r.hits.slice(0, 5)) add(i, h.url);
      }
  })().finally(() => (searching = false));

  // Many sites give nothing to programs: what counts is what came.
  const came = () => out.read + out.remembered;
  while (came() < most && now() < until) {
    const round: string[] = [];
    for (let any = true; any && round.length < ROUND;) {
      any = false;
      for (const q of queues) {
        const u = round.length < ROUND ? q.shift() : undefined;
        if (u) {
          round.push(u);
          any = true;
        }
      }
    }
    if (!round.length) {
      if (!searching) break;
      await Promise.race([looking, new Promise((r) => setTimeout(r, 1000))]);
      continue;
    }
    // A document is shown by its own sheets, once something is found in it.
    tour.reading(round.filter((u) => !isPdf(u) && !studies.has(u)));
    for (const read of await readAll(d, round, DAYS, until - now(), out)) {
      const page = { ...read, title: named.get(read.url) ?? read.title };
      const taken: Finding[] = [];
      const sorted = out.parts.map((p) =>
        findings(page, [p.ask.name, ...p.ask.also], given.has(page.url) ? '' : ask.about),
      );
      // The drawing of a wing in a paper on brakes belongs to the wing.
      const own = new Set(sorted.flat().flatMap((f) => (f.own ? [f.link + f.title] : [])));
      for (const [i, p] of out.parts.entries()) {
        const names = [p.ask.name, ...p.ask.also];
        const found = (sorted[i] ?? []).filter((f) => f.own || !own.has(f.link + f.title));
        if (!found.length) continue;
        p.read++;
        p.found.push(...found);
        taken.push(...found);
        // A page about the part leads to its drawings and papers.
        for (const l of linksFor(`${names.join(' ')} drawing dimensions`, '', page.text, page.url)
          .filter((l) => isPdf(l.url))
          .slice(0, FURTHER))
          add(i, l.url);
      }
      const says = [...new Map(taken.map((f) => [f.text, f])).values()];
      tour.took(
        page.url,
        says.map((f) => ({
          find: f.text || f.title,
          ...(f.page ? { page: f.page } : {}),
          ...(f.cut ? { cut: f.cut } : {}),
          ...(f.from ? { src: f.from } : {}),
        })),
      );
    }
  }
  out.closed = [...closed].slice(0, 8);
  await tour.done();
  return out;
}

/** The files of an address that is a drawing: fetched by the bot's computer, seen as a picture. */
async function picturesOf(
  d: Pick<CollectDeps, 'pc' | 'botId'>,
  drawings: readonly { f: Finding; of: string }[],
): Promise<Map<Finding, Buffer>> {
  const out = new Map<Finding, Buffer>();
  for (let i = 0; i < drawings.length; i += 30) {
    const some = drawings.slice(i, i + 30);
    const ran = await d.pc.exec(
      d.botId,
      picturesCommand(
        some.map(({ f, of }) => ({
          url: f.from ?? f.url,
          of: `${of} ${f.kind}`,
          most: 4,
          ...(f.page ? { page: f.page } : {}),
          ...(f.cut ? { find: f.cut } : {}),
        })),
      ),
      110,
      `Keeps ${some.length} drawings`,
    );
    const kept = stepResult<Pictures>(ran.output)?.pictures;
    if (!kept) continue;
    const all = JSON.parse(
      gunzipSync(await d.pc.readBytes(d.botId, kept, 20_000_000), {
        maxOutputLength: 60_000_000,
      }).toString('utf8'),
    ) as Record<string, string>;
    for (const [n, b64] of Object.entries(all)) {
      const f = some[Number(n)]?.f;
      if (f) out.set(f, Buffer.from(b64, 'base64'));
    }
  }
  return out;
}

interface KeptPart extends Omit<KnowledgePart, 'findings' | 'gaps'> {
  also: string[];
  findings: Finding[];
  read: number;
  gap: string;
}
interface Kept {
  title: string;
  needs: KnowledgeKind[];
  pages: number;
  parts: KeptPart[];
}

const nameKey = (s: string) => s.trim().toLowerCase();

export class KnowledgeFolders {
  constructor(
    private readonly pool: pg.Pool,
    private readonly dir: string,
  ) {}

  /** Puts what was gathered to what is there: nothing that was found before gets lost for less. */
  async add(
    chatId: string,
    d: Pick<CollectDeps, 'pc' | 'botId'>,
    ask: FolderAsk,
    got: Gathered,
  ): Promise<KnowledgeFolder> {
    // More than are kept, because not every one can be fetched.
    const wanted = got.parts.flatMap((p) =>
      chosen(p.found, 2)
        .filter((f) => f.kind === 'drawing' || f.cut)
        .map((f) => ({ f, of: p.ask.name })),
    );
    const pictures = await picturesOf(d, wanted).catch(() => new Map<Finding, Buffer>());
    const dir = join(this.dir, chatId);
    await mkdir(dir, { recursive: true });
    for (const [f, bytes] of pictures) {
      f.picture = `${createHash('sha256').update(bytes).digest('hex').slice(0, 24)}.webp`;
      await writeFile(join(dir, f.picture), bytes);
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Two bots may add to it at the same moment.
      await client.query(
        `INSERT INTO knowledge_folders (chat_id, data) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [chatId, JSON.stringify({ title: ask.about, needs: ask.needs, pages: 0, parts: [] })],
      );
      const { rows } = await client.query<{ data: Kept }>(
        'SELECT data FROM knowledge_folders WHERE chat_id = $1 FOR UPDATE',
        [chatId],
      );
      const data = rows[0]?.data ?? { title: ask.about, needs: ask.needs, pages: 0, parts: [] };
      data.pages += got.read + got.remembered;
      for (const p of got.parts) {
        const was = data.parts.find((x) => nameKey(x.name) === nameKey(p.ask.name));
        const all = [...(was?.findings ?? []), ...p.found].filter(
          (f) => (f.kind !== 'drawing' && !f.cut) || f.picture,
        );
        const next: KeptPart = {
          name: was?.name ?? p.ask.name,
          also: [...new Set([...(was?.also ?? []), ...p.ask.also])],
          shapes: p.ask.shapes.length ? p.ask.shapes : (was?.shapes ?? []),
          findings: chosen(all),
          read: (was?.read ?? 0) + p.read,
          gap: p.ask.gap || (was?.gap ?? ''),
        };
        if (was) Object.assign(was, next);
        else data.parts.push(next);
      }
      await client.query(
        'UPDATE knowledge_folders SET data = $2, updated_at = now() WHERE chat_id = $1',
        [chatId, JSON.stringify(data).replaceAll('\\u0000', '')],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    const now = await this.get(chatId);
    if (!now) throw new Error('The folder was deleted meanwhile.');
    return now;
  }

  async get(chatId: string): Promise<KnowledgeFolder | null> {
    const { rows } = await this.pool.query<{ data: Kept; at: Date }>(
      'SELECT data, updated_at AS at FROM knowledge_folders WHERE chat_id = $1',
      [chatId],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      title: row.data.title,
      pages: row.data.pages,
      updatedAt: row.at.toISOString(),
      parts: row.data.parts.map((p) => ({
        name: p.name,
        shapes: p.shapes,
        findings: p.findings.map(
          ({ score: _, from: __, cut: ___, own: ____, ...f }): KnowledgeFinding => f,
        ),
        gaps: [
          ...(p.gap ? [p.gap] : []),
          ...row.data.needs
            .filter((k) => !p.findings.some((f) => f.kind === k))
            .map((k) => `${MISSING[k]} found in public`),
        ],
      })),
    };
  }

  /** A kept drawing; only names this class gives. */
  async picture(chatId: string, name: string) {
    if (!/^[0-9a-f]{24}\.webp$/.test(name) || !/^[\w-]+$/.test(chatId)) return null;
    const path = join(this.dir, chatId, name);
    return (await stat(path).catch(() => null)) ? createReadStream(path) : null;
  }
}

/* ---------- For the bot ---------- */

const ROOM = 15_000;

/** The folder as a bot reads it: the most useful of every part, or all of one. */
export function folderText(f: KnowledgeFolder, only?: string): string {
  const parts = only ? f.parts.filter((p) => nameKey(p.name) === nameKey(only)) : f.parts;
  if (!parts.length)
    return `There is no part "${only}" in the folder. It has: ${f.parts.map((p) => p.name).join(', ')}.`;
  const room = Math.floor(ROOM / parts.length);
  let cut = false;
  const text = parts.map((p) => {
    const head = `## ${p.name}`;
    const gaps = p.gaps.map((g) => `- GAP: ${g}`);
    let left = room - head.length - gaps.join('\n').length;
    const lines: string[] = [];
    // One of each kind before the second of any.
    const order = KNOWLEDGE_KINDS.map((k) => p.findings.filter((x) => x.kind === k));
    for (let i = 0; i < 8; i++)
      for (const of of order) {
        const x = of[i];
        if (!x) continue;
        const at = `${x.source}${x.page ? `, page ${x.page}` : ''}`;
        const line = `- ${LABEL[x.kind]}: ${x.title}${x.text && x.text !== x.title ? ` — ${x.text}` : ''} (${at}; ${x.kind === 'cad' ? x.link : x.url})`;
        if (line.length > left) {
          cut = true;
          continue;
        }
        left -= line.length;
        lines.push(line);
      }
    return [head, ...lines, ...gaps].join('\n');
  });
  return [
    `Knowledge folder "${f.title}", from ${f.pages} pages. Everyone in this chat builds on it; the person sees it in the workbench.`,
    ...text,
    `Taken out by a program, word for word: check that a rule, a figure or a formula is meant for your case before you design with it. To see a drawing, open its address (computer_browse) and look at the page (look_at).${cut ? ' Not all of it is here: read one part for the rest.' : ''} A gap is a gap: say so, or name what is taken instead; never fill it from memory.`,
  ].join('\n\n');
}

/** What a bot wants gathered, within what one step may do. */
export function folderAsk(input: Record<string, unknown>): FolderAsk {
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const list = (v: unknown, n: number, max: number) =>
    (Array.isArray(v) ? v : [])
      .map((x) => str(x, max))
      .filter(Boolean)
      .slice(0, n);
  const needs = list(input.needs, 7, 20).filter((k): k is KnowledgeKind =>
    (KNOWLEDGE_KINDS as readonly string[]).includes(k),
  );
  const names = new Set<string>();
  return {
    about: str(input.about, 160),
    needs: needs.length ? needs : ['drawing', 'rule', 'formula', 'value', 'lesson'],
    parts: (Array.isArray(input.parts) ? (input.parts as Record<string, unknown>[]) : [])
      .map((p) => ({
        name: str(p?.name, 60),
        also: list(p?.also, 6, 60),
        searches: list(p?.searches, 4, 200),
        urls: list(p?.urls, 8, 2000),
        shapes: shapesOf(p?.shape),
        gap: str(p?.gap, 240),
      }))
      .filter((p) => p.name && !names.has(nameKey(p.name)) && names.add(nameKey(p.name)))
      .slice(0, 10),
  };
}

/** Polygons of finite points; what is none is left out. */
function shapesOf(v: unknown): [number, number][][] {
  if (!Array.isArray(v)) return [];
  const point = (q: unknown): q is [number, number] =>
    Array.isArray(q) &&
    q.length === 2 &&
    q.every((n) => typeof n === 'number' && Math.abs(n) <= 10_000);
  // One polygon given bare is one polygon.
  const all = (v.length && v.every(point) ? [v] : v) as unknown[];
  return all
    .filter((s): s is [number, number][] => Array.isArray(s) && s.length >= 3 && s.every(point))
    .slice(0, 12)
    .map((s) => s.slice(0, 40).map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]));
}
