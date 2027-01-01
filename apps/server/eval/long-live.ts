/**
 * A long document read whole, without a model: how long every step takes, how much is found in it
 * and where, and a film of how the person sees it.
 *
 *   npx tsx apps/server/eval/long-live.ts <folder> <address of a PDF> <name of a part> ...
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { findings } from '../src/chat/findings.ts';
import { fetchCommand, stepResult, type Fetched } from '../src/computer/documents.ts';
import { SiteTour } from '../src/computer/site-tour.ts';
import { loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from '../test/db.ts';

const [folder = 'films', url = '', ...parts] = process.argv.slice(2);
await resetTestDatabase();
const runtime = await createRuntime(
  loadConfig({
    ...process.env,
    AUTH: 'off',
    COMPUTERS: 'on',
    DATABASE_URL: TEST_DATABASE_URL,
    ARTIFACT_DIR: await mkdtemp(join(tmpdir(), 'reality-tour-')),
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
const bot = await runtime.bots.create({ name: 'Volta', role: 'engineer' }, null);
await mkdir(folder, { recursive: true });
try {
  await pc.openWeb(bot.id, true);
  const time = async <T>(name: string, of: () => T | Promise<T>) => {
    const t = performance.now();
    const out = await of();
    console.log(name, Math.round(performance.now() - t), 'ms');
    return out;
  };
  const doc = await time('fetch', async () =>
    stepResult<Fetched>((await pc.exec(bot.id, fetchCommand(url), 200)).output),
  );
  console.log(doc?.pages, 'pages', doc?.chars, 'letters');
  const text = await time('carry', async () =>
    gunzipSync(await pc.readBytes(bot.id, `${doc?.text}.gz`, 8_000_000)).toString('utf8'),
  );
  const page = { url, title: doc?.title ?? '', text };
  const found = await time('find', () => parts.flatMap((p) => findings(page, [p], '')));
  console.log(
    found.length,
    'finds on',
    new Set(found.map((f) => f.page)).size,
    'pages, last on',
    Math.max(...found.map((f) => f.page ?? 0)),
  );
  const tour = new SiteTour(pc, bot.id);
  await tour.ready();
  await pc.exec(
    bot.id,
    `SIZE=$(DISPLAY=:99 xdpyinfo | awk '/dimensions/{print $2}'); nohup ffmpeg -loglevel error -y -f x11grab -framerate 24 -video_size $SIZE -i :99 -t 98 -c:v libx264 -preset ultrafast -crf 20 -pix_fmt yuv420p /tmp/tour.mp4 >/tmp/film.log 2>&1 &`,
    20,
  );
  tour.took(
    url,
    found.map((f) => ({
      find: f.text || f.title,
      ...(f.page ? { page: f.page } : {}),
      ...(f.cut ? { cut: f.cut } : {}),
    })),
  );
  await new Promise((r) => setTimeout(r, 100_000));
  const [mine = ''] = execFileSync('docker', [
    'ps',
    '--filter',
    'name=reality-bot-',
    '--format',
    '{{.Names}}',
  ])
    .toString()
    .split('\n');
  execFileSync('docker', ['cp', `${mine}:/tmp/tour.mp4`, join(folder, 'tour.mp4')]);
} finally {
  await pc.destroy(bot.id);
  await runtime.close();
}
