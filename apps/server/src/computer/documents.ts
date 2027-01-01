import { readFileSync } from 'node:fs';

/**
 * Documents of the web, read on a bot's computer (doc-step.py): the text of a PDF, and a look at
 * a drawing or a picture. Data sheets, standards and blueprints are PDFs, and the browser gives
 * no text of those.
 */
const STEP = Buffer.from(
  readFileSync(new URL('./doc-step.py', import.meta.url), 'utf8').replace(/\r\n/g, '\n'),
  'utf8',
).toString('base64');

const quote = (s: string) => `'${s.replace(/'/g, `'"'"'`)}'`;
const run = (...args: string[]) =>
  `echo ${STEP} | base64 -d > /tmp/reality-doc.py && nice -n 10 python3 /tmp/reality-doc.py ${args.map(quote).join(' ')}`;

export const fetchCommand = (url: string) => run('fetch', url, pageName(url));

/** The pages of a PDF as a page for the browser, with these places on them to be framed. */
export const sheetsCommand = (
  path: string,
  url: string,
  places: readonly { page: number; find: string }[],
) => run('sheets', path, pageName(url), JSON.stringify(places));
export interface Sheets {
  path?: string;
  /** Which of the places were found, in the order they stand on the page. */
  marked?: number[];
}

/** Drawings as pictures to keep: those of the web, and pages of documents. */
export const picturesCommand = (
  wanted: readonly {
    url: string;
    page?: number;
    /** The caption of a figure, or the number of an equation: that piece of the page is cut out. */
    find?: string;
    /** What they belong to, and how many of that are enough. */
    of: string;
    most: number;
  }[],
) =>
  run(
    'pictures',
    JSON.stringify(
      wanted.map((w) => ({
        url: w.url,
        name: pageName(w.url),
        of: w.of,
        most: w.most,
        ...(w.page ? { page: w.page, find: w.find ?? '' } : {}),
      })),
    ),
  );
export interface Pictures {
  /** One packed file with all of them, by their number: every read is a call of its own. */
  pictures?: string;
}

export class LookError extends Error {}

/** A look at a file: a page of it, and of that a part (left, top, right, bottom as fractions). */
export function lookCommand(input: Record<string, unknown>): string {
  const path = typeof input.path === 'string' ? input.path.trim().slice(0, 500) : '';
  if (!path) throw new LookError('Give the path of the picture or PDF on your computer.');
  const page = Math.round(Number(input.page ?? 1));
  if (!Number.isFinite(page) || page < 1) throw new LookError('Pages count from 1.');
  let part = '';
  if (input.part !== undefined && input.part !== null) {
    const p = Array.isArray(input.part) ? input.part.map(Number) : [];
    const [l = NaN, t = NaN, r = NaN, b = NaN] = p;
    if (p.length !== 4 || !p.every((x) => x >= 0 && x <= 1) || r - l < 0.02 || b - t < 0.02) {
      throw new LookError(
        'part is [left, top, right, bottom] as fractions of the page from 0 to 1, e.g. [0.5, 0, 1, 0.5] for the upper right quarter.',
      );
    }
    part = p.join(',');
  }
  return run('look', path, String(page), part);
}

/**
 * Drawings with dimensions and no shape: a plotting library that leaves an unfilled shape without
 * its line writes a sheet of arrows and numbers round nothing, and says it went well. What is wrong
 * with the PDFs among `paths`, in words for the bot; '' when nothing is, or it cannot be told.
 */
export async function emptyDrawings(
  pc: {
    exec: (botId: string, command: string, timeout: number) => Promise<{ output: string }>;
  },
  botId: string,
  paths: string[],
): Promise<string> {
  const pdfs = paths.filter((p) => /\.pdf$/i.test(p)).slice(0, 10);
  if (!pdfs.length) return '';
  const out = await pc.exec(botId, run('drawings', ...pdfs), 60).catch(() => null);
  const empty = stepResult<{ empty?: Record<string, number[]> }>(out?.output ?? '')?.empty ?? {};
  const bad = Object.entries(empty).filter(([, pages]) => pages.length);
  if (!bad.length) return '';
  return `${bad.map(([p, pages]) => `${p.split('/').pop()}, page ${pages.join(', ')}`).join('; ')}: dimensions are there, but no outline of the part, so nobody can build from it. In matplotlib an unfilled patch (fc="none") has no line unless you give it one: ec="k". Draw it again and see every page with look_at before you hand it on.`;
}

/** A file name for an address, the same each time, so a page opened twice is kept once. */
export function pageName(url: string): string {
  const u = new URL(url);
  const plain = `${u.hostname.replace(/^www\./, '')}${u.pathname}${u.search}`
    .toLowerCase()
    .replace(/\.(pdf|html?)$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return plain.length > 90 ? `${plain.slice(0, 50)}-${plain.slice(-39)}` : plain || 'page';
}

export interface Fetched {
  kind: 'pdf' | 'picture' | 'file' | 'page' | 'none';
  path?: string;
  bytes?: number;
  title?: string;
  pages?: number;
  chars?: number;
  text?: string;
  /** Pages with next to no text: drawings, or scans. */
  drawn?: number[];
  why?: string;
}
export interface Looked {
  picture?: string;
  pages?: number;
  width?: number;
  height?: number;
  why?: string;
}

/** The one line of JSON the step prints; undefined when it did not run. */
export function stepResult<T>(output: string): T | undefined {
  const line = output
    .trim()
    .split('\n')
    .reverse()
    .find((l) => l.startsWith('{'));
  try {
    return line ? (JSON.parse(line) as T) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What a bot reads of a fetched document: the beginning of its text (`head`), or only the places
 * that speak of what it looks for.
 */
export function fetchedText(
  url: string,
  d: Fetched,
  head: string,
  found?: { wanted: string; places: readonly string[] },
): string {
  const mb = `${((d.bytes ?? 0) / 1e6).toFixed(1)} MB`;
  if (d.kind === 'picture')
    return `${url} is a picture (${mb}), kept as ${d.path}. See it with look_at.`;
  if (d.kind === 'file') return `${url} is a file to download (${mb}), kept as ${d.path}.`;
  const drawn = d.drawn ?? [];
  return [
    d.title || url,
    url,
    `A PDF of ${d.pages} pages, kept as ${d.path}; its text (${d.chars} characters) is in ${d.text}: search it with grep, and keep it with study when the work stands on it.`,
    ...(drawn.length
      ? [
          `Drawings or scans without text: page ${drawn.slice(0, 12).join(', ')}${drawn.length > 12 ? ' and more' : ''}. See them with look_at.`,
        ]
      : ['A drawing or a table is clearer to see than to read: look_at shows any page.']),
    '',
    ...(found
      ? [
          ...found.places,
          `\n(Only the places that speak of "${found.wanted}", from all ${d.pages} pages, each with its page. The rest is in ${d.text}.)`,
        ]
      : [head]),
    ...(!found && (d.chars ?? 0) > head.length
      ? [`\n(The beginning only; the rest is in ${d.text}.)`]
      : []),
  ].join('\n');
}
