import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { stepResult } from './documents.ts';
import { PAGE_SKIM } from './reading.ts';

/** Many pages at once in the bot's own browser (crawl.cjs), each as the text it says. */
const source = (name: string) =>
  readFileSync(new URL(`./${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const TEXT = `(${source('page-text.js').trim().replace(/;$/, '')}\n)`;
const STEP = Buffer.from(source('crawl.cjs'), 'utf8').toString('base64');

export interface Crawled {
  /** The address it came to, after every redirect. */
  url: string;
  asked?: string;
  title?: string;
  text?: string;
  /** As it came from the site, without a browser. */
  plain?: boolean;
  /** It is none of the web's pages but a PDF, which doc-step.py reads. */
  document?: boolean;
  /** Why there is nothing. */
  why?: string;
}

export interface CrawlComputer {
  exec: (
    botId: string,
    command: string,
    timeout: number,
    show?: string | false,
  ) => Promise<{ output: string; blocked?: string[] }>;
  readBytes: (botId: string, path: string, max: number) => Promise<Buffer>;
  reading: (botId: string, command: string, seconds?: number) => Promise<string>;
  /** Brings a window of the desk to the front. */
  show: (botId: string, app: 'browser') => Promise<unknown>;
}

export async function crawl(
  pc: CrawlComputer,
  botId: string,
  urls: readonly string[],
  seconds: number,
  /** In the browser at once: the plain page said too little. */
  full = false,
): Promise<Crawled[]> {
  if (!urls.length) return [];
  const out = `/tmp/reality-crawl-${Date.now().toString(36)}.json.gz`;
  const job = { urls, out, each: seconds, skim: PAGE_SKIM, text: TEXT, full };
  const packed = Buffer.from(JSON.stringify(job), 'utf8').toString('base64');
  const hosts = [...new Set(urls.map((u) => new URL(u).hostname.replace(/^www\./, '')))];
  const ran = await pc.exec(
    botId,
    `echo ${STEP} | base64 -d > /tmp/reality-crawl.cjs && nice -n 10 "$(command -v node22 || command -v node)" /tmp/reality-crawl.cjs ${packed}`,
    seconds + 50,
    `Reads ${urls.length} pages: ${hosts.join(', ')}`.slice(0, 280),
  );
  const done = stepResult<{ out?: string; error?: string }>(ran.output);
  if (!done?.out)
    return urls.map((url) => ({ url, why: done?.error ?? 'the browser did not answer' }));
  const all = await pc.readBytes(botId, done.out, 20_000_000);
  return JSON.parse(gunzipSync(all, { maxOutputLength: 80_000_000 }).toString('utf8')) as Crawled[];
}
