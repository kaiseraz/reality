import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  folderAsk,
  folderText,
  gather,
  KnowledgeFolders,
  type FolderDeps,
} from '../src/chat/folder.ts';
import type { CrawlComputer } from '../src/computer/crawl.ts';
import { migrate } from '../src/db/migrate.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

const WEB: Record<string, { title: string; text: string }> = {
  'https://w.example/disc': {
    title: 'Brake disc | Racing Wiki',
    text: `# Brake disc

A brake disc is a ring of carbon or steel that turns with the axle, and two pads press on it from both sides until the car stands.

Our first brake disc cracked after two laps, because the holes were much too close to its edge.

![Technical drawing of a brake disc with its dimensions](https://w.example/disc.png)

![Technical drawing of a brake disc that is gone](https://w.example/gone.png)
`,
  },
  'https://r.example/rules': {
    title: 'Technical Regulations',
    text: `# Brakes\n\nThe diameter of a brake disc must not exceed 330 mm.\n\n# Wings\n\nThe width of a front wing must not exceed 2000 mm.\n`,
  },
};

/** A computer with this web; of the pictures asked for it gets the first. */
function computer() {
  let crawled = Buffer.alloc(0);
  const pc: CrawlComputer = {
    exec: async (_b, command) => {
      const packed = /reality-crawl\.cjs (\S+)$/.exec(command)?.[1];
      if (packed) {
        const job = JSON.parse(Buffer.from(packed, 'base64').toString('utf8')) as {
          urls: string[];
          out: string;
        };
        crawled = gzipSync(
          JSON.stringify(job.urls.map((url) => ({ url, ...(WEB[url] ?? { why: 'gone' }) }))),
        );
        return { output: JSON.stringify({ out: job.out }) };
      }
      if (command.includes("'pictures'"))
        return {
          output: JSON.stringify({ pictures: '/tmp/p.gz' }),
        };
      return { output: '{}' };
    },
    readBytes: async (_b, path) =>
      path === '/tmp/p.gz'
        ? gzipSync(JSON.stringify({ 0: Buffer.from('a picture').toString('base64') }))
        : crawled,
    reading: async () => '{}',
    show: async () => undefined,
  };
  return pc;
}

const ASK = folderAsk({
  about: 'race car',
  parts: [
    {
      name: 'brake disc',
      shape: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
        ],
      ],
      urls: Object.keys(WEB),
    },
    { name: 'front wing', gap: 'Profiles are secret: an open one is taken instead.' },
  ],
  needs: ['drawing', 'rule', 'formula'],
});
const deps = (): FolderDeps => ({
  pc: computer(),
  botId: 'b',
  ownerId: null,
  search: async () => ({ hits: [], answered: true }),
  papers: async () => [],
  articles: async () => [],
  open: () => true,
});

describe('the knowledge folder of a project', () => {
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
  let dir = '';
  let folders: KnowledgeFolders;
  beforeAll(async () => {
    await resetTestDatabase();
    await migrate(pool);
    await pool.query("INSERT INTO chats (id, kind, title, bot_ids) VALUES ('c1', 'dm', 'x', '{}')");
    dir = await mkdtemp(join(tmpdir(), 'reality-folder-'));
    folders = new KnowledgeFolders(pool, dir);
  });
  afterAll(async () => {
    await pool.end();
    await rm(dir, { recursive: true, force: true });
  });

  it('takes one shape given bare, and leaves out what is no shape and no part', () => {
    const ask = folderAsk({
      about: 'x',
      parts: [
        {
          name: 'a',
          shape: [
            [0, 0],
            [1, 0],
            [1, 1],
          ],
        },
        { name: 'A' },
        {
          name: 'b',
          shape: [
            [
              [0, 0],
              [1, 'x'],
              [2, 2],
            ],
          ],
        },
        {},
      ],
      needs: ['drawing', 'nonsense'],
    });
    expect(ask.parts.map((p) => [p.name, p.shapes.length])).toEqual([
      ['a', 1],
      ['b', 0],
    ]);
    expect(ask.needs).toEqual(['drawing']);
  });

  it('sorts one page into every part it speaks of, keeps drawings, and says what is missing', async () => {
    const d = deps();
    const f = await folders.add('c1', d, ASK, await gather(d, ASK));
    const [disc, wing] = f.parts;
    expect(disc?.findings.find((x) => x.kind === 'rule')?.text).toMatch(/330 mm/);
    expect(wing?.findings.find((x) => x.kind === 'rule')?.text).toMatch(/2000 mm/);
    expect(disc?.findings.some((x) => x.kind === 'lesson')).toBe(true);
    // The one that could not be fetched is no drawing.
    const drawings = disc?.findings.filter((x) => x.kind === 'drawing') ?? [];
    expect(drawings).toHaveLength(1);
    expect(await folders.picture('c1', drawings[0]?.picture ?? '')).not.toBeNull();
    expect(await folders.picture('c1', '../../secret')).toBeNull();
    expect(disc?.gaps).toEqual(['No formula found in public']);
    expect(wing?.gaps[0]).toMatch(/secret/);
    expect(wing?.gaps).toContain('No drawing found in public');
  });

  it('adds to a part and loses nothing of it', async () => {
    const ask = folderAsk({ about: 'race car', parts: [{ name: 'Brake disc' }, { name: 'seat' }] });
    const f = await folders.add('c1', deps(), ask, await gather(deps(), ask));
    expect(f.parts.map((p) => p.name)).toEqual(['brake disc', 'front wing', 'seat']);
    expect(f.parts[0]?.findings.some((x) => x.kind === 'drawing')).toBe(true);
    expect(f.parts[0]?.shapes).toHaveLength(1);
    expect(folderText(f)).toMatch(/## brake disc[\s\S]*Rule: [\s\S]*GAP: No formula/);
    expect(folderText(f, 'Front wing')).not.toMatch(/## brake disc/);
    expect(folderText(f, 'engine')).toMatch(/no part "engine"/);
  });
});
