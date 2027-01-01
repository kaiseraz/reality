/**
 * How a bot fills the knowledge folder of a project from real pages, without a model: says what it
 * found for each part and how long it took, keeps folder and drawings, and films the desk.
 *
 *   npx tsx apps/server/eval/folder-live.ts <folder for the results>
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { runTool } from '../src/chat/tools.ts';
import { KnowledgeFolders } from '../src/chat/folder.ts';
import { ReadPages } from '../src/chat/read-pages.ts';
import { loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from '../test/db.ts';

const [folder = 'films'] = process.argv.slice(2);
const wheel = (x: number, y: number): [number, number][] => [
  [x, y],
  [x + 17, y],
  [x + 17, y + 10],
  [x, y + 10],
];
const QUESTION = {
  about: 'Formula 1 car',
  parts: [
    {
      name: 'front wing',
      also: ['Frontflügel', 'front wing profile'],
      // What a bot finds with one search of its own.
      urls: [
        'https://www.formulastudent.de/fileadmin/user_upload/all/2024/rules/FS-Rules_2024_v1.1.pdf',
        'https://www.fia.com/regulation/category/110',
      ],
      shape: [
        [
          [0, 22],
          [8, 22],
          [8, 78],
          [0, 78],
        ],
      ],
    },
    {
      name: 'chassis',
      also: ['monocoque', 'survival cell'],
      shape: [
        [
          [8, 46],
          [60, 38],
          [90, 32],
          [90, 68],
          [60, 62],
          [8, 54],
        ],
      ],
    },
    {
      name: 'brake',
      also: ['brake disc', 'brakes', 'Bremsscheibe'],
      shape: [wheel(24, 14), wheel(24, 76), wheel(130, 12), wheel(130, 78)],
    },
    {
      name: 'suspension',
      also: ['wishbone', 'suspension geometry', 'Fahrwerk'],
      shape: [
        [
          [30, 24],
          [35, 24],
          [35, 42],
          [30, 42],
        ],
        [
          [30, 58],
          [35, 58],
          [35, 76],
          [30, 76],
        ],
        [
          [136, 22],
          [141, 22],
          [141, 40],
          [136, 40],
        ],
        [
          [136, 60],
          [141, 60],
          [141, 78],
          [136, 78],
        ],
      ],
    },
    {
      name: 'power unit',
      also: ['engine', 'combustion engine', 'Motor'],
      gap: 'The real engines are secret: a motorcycle engine, as Formula Student uses, takes its place.',
      shape: [
        [
          [90, 32],
          [120, 34],
          [150, 44],
          [150, 56],
          [120, 66],
          [90, 68],
        ],
      ],
    },
    {
      name: 'rear wing',
      also: ['Heckflügel', 'DRS'],
      shape: [
        [
          [156, 28],
          [166, 28],
          [166, 72],
          [156, 72],
        ],
      ],
    },
  ],
};

await resetTestDatabase();
const runtime = await createRuntime(
  loadConfig({
    ...process.env,
    AUTH: 'off',
    COMPUTERS: 'on',
    DATABASE_URL: TEST_DATABASE_URL,
    ARTIFACT_DIR: await mkdtemp(join(tmpdir(), 'reality-folder-')),
  }),
  {
    planner: new RuleBasedPlanner(),
    analyst: null,
    synthesizer: null,
    chatModel: null,
    log: { error: console.error },
  },
);
const pc = runtime.computers;
if (!pc) throw new Error('Computers are off or Docker is not available.');
const bot = {
  ...(await runtime.bots.create({ name: 'Volta', role: 'engineer' }, null)),
  autonomy: 'autonomous',
};
const chat = await runtime.chats.store.create(null, 'dm', 'Formel-Auto', [bot.id]);
const ctx = { chat: { id: chat.id, ownerId: null }, bot, team: [], chatSample: null };
const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
const folders = new KnowledgeFolders(pool, join(folder, 'pictures'));
const deps = {
  computers: pc,
  readPages: new ReadPages(pool),
  knowledgeFolders: folders,
  store: { add: async () => ({ id: 1 }) },
};
await mkdir(folder, { recursive: true });
const began = performance.now();
for (const name of ['reading', 'exec', 'readBytes', 'writeFile'] as const) {
  const was = (pc[name] as (...a: unknown[]) => Promise<unknown>).bind(pc);
  Object.assign(pc, {
    [name]: async (...a: unknown[]) => {
      const t = performance.now();
      return was(...a).finally(() => {
        const ms = performance.now() - t;
        if (ms > 1500)
          console.log(
            `  ${Math.round((t - began) / 1000)} s: ${name} ${Math.round(ms)} ms ${String(a[3] ?? '').slice(0, 160)}`,
          );
      });
    },
  });
}
try {
  await pc.openWeb(bot.id, true);
  await pc.exec(bot.id, 'true', 20);
  const film = '/tmp/folder.mp4';
  const [mine = ''] = execFileSync('docker', [
    'ps',
    '--filter',
    'name=reality-bot-',
    '--format',
    '{{.Names}}',
  ])
    .toString()
    .split('\n');
  // The camera needs a processor of its own, or it slows down what it films.
  execFileSync('docker', ['update', '--cpus', '3', mine]);
  await pc.exec(
    bot.id,
    `SIZE=$(DISPLAY=:99 xdpyinfo | awk '/dimensions/{print $2}'); nohup ffmpeg -loglevel error -y -f x11grab -framerate 24 -video_size $SIZE -i :99 -t 360 -vf scale=1280:-2 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -movflags +frag_keyframe+empty_moov ${film} >/tmp/film.log 2>&1 &`,
    20,
  );
  const from = performance.now();
  const out = await runTool(
    deps as unknown as Parameters<typeof runTool>[0],
    ctx as unknown as Parameters<typeof runTool>[1],
    'knowledge_folder',
    QUESTION,
  );
  console.log(
    `\n===== ${((performance.now() - from) / 1000).toFixed(1)} s, ${out.text.length} letters\n${out.text}`,
  );
  await writeFile(join(folder, 'folder.json'), JSON.stringify(await folders.get(chat.id), null, 1));
  const read = await pool.query('SELECT url, title, text FROM read_pages');
  await writeFile(join(folder, 'pages.json'), JSON.stringify(read.rows));
  await pc.exec(bot.id, 'sleep 6; pkill -INT ffmpeg; sleep 2', 25);
  execFileSync('docker', ['cp', `${mine}:${film}`, join(folder, 'folder.mp4')]);
} finally {
  await pc.destroy(bot.id);
  await pool.end();
  await runtime.close();
}
