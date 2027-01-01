import { readFileSync } from 'node:fs';
import type { Place } from '../chat/passages.ts';

/**
 * The bot's browser shows how a page is read (reading.js): all of it goes by, and what was taken
 * from it gets a frame. The text comes to the bot at once over another way, so without this a
 * person saw a page open and nothing happen. It costs no model call, and the bot never waits for it.
 */
const source = (name: string) =>
  readFileSync(new URL(`./${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** In brackets, so that the function can be called where it stands. */
const PAGE = `(${source('reading.js').trim().replace(/;$/, '')}\n)`;
const STEP = Buffer.from(source('reading-step.cjs'), 'utf8').toString('base64');

const run = (job: { code: string; url?: string; open?: string }) =>
  `echo ${STEP} | base64 -d > /tmp/reality-reading.cjs && "$(command -v node22 || command -v node)" /tmp/reality-reading.cjs ${Buffer.from(JSON.stringify(job), 'utf8').toString('base64')}`;

/** Once down the page and up again, so that all of it loads; says by how many letters it grew. */
export const skimCommand = (url: string) => run({ code: `${PAGE}('skim', [])`, url });

/** Reads the open page for the person who watches, with a frame round each of these places. */
export const showCommand = (url: string, places: readonly Pick<Place, 'find' | 'best'>[]) =>
  run({ code: `${PAGE}('show', ${JSON.stringify(places)})`, url });

/** The same for sheets of a document (doc-step.py), where the places lie on pictures of its pages. */
export const showSheetsCommand = (path: string, count: number, best: number) =>
  run({
    code: `${PAGE}('show', ${JSON.stringify(Array.from({ length: count }, (_, sheet) => ({ sheet, best: sheet === best })))})`,
    open: `file://${path}`,
  });
