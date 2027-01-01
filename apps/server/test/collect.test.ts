import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collect, collectedText, type CollectAsk } from '../src/chat/collect.ts';
import { pageKey, ReadPages } from '../src/chat/read-pages.ts';
import type { CrawlComputer } from '../src/computer/crawl.ts';
import { migrate } from '../src/db/migrate.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

/** A computer whose web is these pages; it writes down what it was asked to open. */
function computer(web: Record<string, { title?: string; text?: string; why?: string }>) {
  const opened: string[] = [];
  const sameTime: number[] = [];
  let screen = '';
  let file = Buffer.alloc(0);
  const pc: CrawlComputer = {
    exec: async (_bot, command) => {
      const packed = /reality-crawl\.cjs (\S+)$/.exec(command)?.[1];
      if (!packed) return { output: '{"kind":"none"}' };
      const job = JSON.parse(Buffer.from(packed, 'base64').toString('utf8')) as {
        urls: string[];
        out: string;
      };
      opened.push(...job.urls);
      sameTime.push(job.urls.length);
      file = gzipSync(
        JSON.stringify(
          job.urls.map((url) => ({ url, ...(web[url] ?? { why: 'the page does not exist' }) })),
        ),
      );
      return { output: JSON.stringify({ out: job.out }) };
    },
    readBytes: async () => file,
    reading: async (_bot, command) => {
      screen += Buffer.from(command.split(' ').at(-1) ?? '', 'base64').toString('utf8');
      return '{}';
    },
    show: async () => undefined,
  };
  return { pc, opened, sameTime, screen: () => screen };
}

const servo = (name: string, torque: string, weight: string) => ({
  title: `${name} | Shop`,
  text: `# ${name}\n\n| Stall torque | ${torque} |\n| Weight | ${weight} |\n\n${'More about this servo. '.repeat(20)}`,
});
const WEB = {
  'https://a.example/mg996r': servo('MG996R', '9.4 kg·cm', '55 g'),
  'https://b.example/ds3218': servo('DS3218', '20 kg·cm', '60 g'),
  'https://c.example/door': { title: 'Just a moment...', text: 'Verify you are human' },
  'https://d.example/blog': {
    title: 'Blog',
    text: 'Nothing of it here, only that a servo moves. '.repeat(20),
  },
};
const ASK: CollectAsk = {
  about: 'servo for an arm',
  searches: ['servo'],
  urls: [],
  wants: [
    { name: 'stall torque', units: ['kg·cm'] },
    { name: 'weight', units: ['g'] },
  ],
  pages: 16,
};
const search = async () => ({
  answered: true,
  hits: [...Object.keys(WEB), 'https://closed.example/x'].map((url) => ({
    url,
    title: '',
    snippet: '',
  })),
});

describe('collecting values from many pages', () => {
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
  beforeAll(async () => {
    await resetTestDatabase();
    await migrate(pool);
  });
  afterAll(() => pool.end());

  const run = (pc: CrawlComputer, ownerId: string | null = null) =>
    collect(
      {
        pc,
        botId: 'b1',
        ownerId,
        search,
        open: (host) => host !== 'closed.example',
        memory: new ReadPages(pool),
      },
      ASK,
    );

  it('reads them in one go, and says of every value where it stands', async () => {
    const c = computer(WEB);
    const got = await run(c.pc);
    expect(c.sameTime).toEqual([4]);
    expect(c.opened).not.toContain('https://closed.example/x');
    expect(got.closed).toEqual(['closed.example']);
    expect(got.rows.map((r) => [r.title, ...r.values.map((v) => v?.value)])).toEqual([
      ['MG996R', '9.4 kg·cm', '55 g'],
      ['DS3218', '20 kg·cm', '60 g'],
    ]);
    expect(got.rows[0]?.values[0]?.link).toMatch(/^https:\/\/a\.example\/mg996r#:~:text=Stall/);
    expect(got.without.map((w) => w.why).sort()).toEqual([
      'it says none of it',
      'the site asks for a person',
    ]);
    const text = collectedText(ASK, got);
    expect(text).toContain('| 1 | MG996R | 9.4 kg·cm | 55 g | https://a.example/mg996r |');
    expect(text).toContain('closed.example');
    expect(c.screen()).toContain('"open":"https://a.example/mg996r"');
  });

  it('opens nothing again that a colleague has read, but another person starts anew', async () => {
    const again = computer(WEB);
    const got = await run(again.pc);
    expect(again.opened).toEqual(['https://c.example/door']);
    expect(got).toMatchObject({ remembered: 3 });
    expect(got.rows).toHaveLength(2);
    const other = computer(WEB);
    await run(other.pc, 'somebody');
    expect(other.opened).toHaveLength(4);
  });

  it('asks a silent engine again meanwhile, and leaves out what is about something else', async () => {
    const camera = {
      title: 'Camera',
      text: `| Weight | 1180 g |\nIt focuses by servo.\n${'It takes pictures. '.repeat(20)}`,
    };
    const c = computer({ ...WEB, 'https://e.example/camera': camera });
    let asked = 0;
    const got = await collect(
      {
        pc: c.pc,
        botId: 'b1',
        ownerId: 'third',
        open: () => true,
        search: async () => ({
          answered: ++asked > 1,
          hits: ['https://e.example/camera', 'https://a.example/mg996r'].map((url) => ({
            url,
            title: '',
            snippet: '',
          })),
        }),
      },
      ASK,
    );
    expect(asked).toBe(2);
    expect(got.rows.map((r) => r.title)).toEqual(['MG996R']);
    expect(got.without).toEqual([
      { url: 'https://e.example/camera', why: 'it is about something else' },
    ]);
  });

  it('finds a long file again by what stands only on its last page', async () => {
    const memory = new ReadPages(pool);
    const long = Array.from({ length: 200_000 }, (_, i) => `word${i}`).join(' ');
    await memory.keep('long', {
      url: 'https://x.example/manual.pdf',
      title: 'Manual',
      text: `${'The flange turns. '.repeat(40_000)} torquewrench ${long}`,
    });
    expect(await memory.about('long', 'torquewrench', 30)).toHaveLength(1);
    const [kept] = await memory.get('long', ['https://x.example/manual.pdf'], 30);
    expect(kept?.text.endsWith('word199999')).toBe(true);
  });

  it('brings up pages read before when they are called what is asked for', async () => {
    const memory = new ReadPages(pool);
    const text = 'A4988 stepper motor driver, 2 A. Works with a stepper motor. '.repeat(10);
    await memory.keep('m', {
      url: 'https://x.example/driver',
      title: 'Stepper driver A4988',
      text,
    });
    await memory.keep('m', { url: 'https://x.example/motor', title: 'Stepper motor 17HS', text });
    const c = computer({});
    const got = await collect(
      {
        pc: c.pc,
        botId: 'b1',
        ownerId: 'm',
        open: () => true,
        search: async () => ({ hits: [], answered: true }),
        memory,
      },
      { ...ASK, about: 'stepper driver', searches: [], wants: [{ name: 'current', units: ['A'] }] },
    );
    expect(c.opened).toEqual([]);
    expect(got.remembered).toBe(1);
  });

  it('knows a page by its address without what counts visitors', () => {
    expect(pageKey('https://a.example/x?id=3&utm_source=y#top')).toBe('https://a.example/x?id=3');
  });
});

describe('robots.txt', () => {
  const { parse, mayRead } = createRequire(import.meta.url)('../src/computer/crawl.cjs') as {
    parse: (t: string) => { allow: boolean; path: string }[];
    mayRead: (r: { allow: boolean; path: string }[], path: string) => boolean;
  };
  it('is kept: the longest rule that fits decides', () => {
    const r = parse(
      'User-agent: GoodBot\nDisallow: /\n\nUser-agent: a\nUser-agent: *\nDisallow: /cart\nDisallow: /*?sort=\nAllow: /cart/help\nDisallow: /*.zip$',
    );
    expect(mayRead(r, '/product/1')).toBe(true);
    expect(mayRead(r, '/cart/1')).toBe(false);
    expect(mayRead(r, '/cart/help')).toBe(true);
    expect(mayRead(r, '/list?sort=price')).toBe(false);
    expect(mayRead(r, '/x.zip')).toBe(false);
    expect(mayRead(r, '/x.zip.html')).toBe(true);
    expect(mayRead(parse('User-agent: *\nDisallow: /'), '/')).toBe(false);
    expect(mayRead(parse('User-agent: *\nDisallow:'), '/')).toBe(true);
  });
});
