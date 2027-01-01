/**
 * How smoothly the tour of a real page goes by on the bot's desk, without a model: films it at 30
 * pictures a second and says how many of them differ while the page moves.
 *
 *   npx tsx apps/server/eval/tour-live.ts <folder for the film>
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tabCommand, tourCommand } from '../src/computer/reading.ts';
import { loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from '../test/db.ts';

const [folder = 'films'] = process.argv.slice(2);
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
  await pc.browse(bot.id, 'https://en.wikipedia.org/wiki/Formula_One_car');
  const { tab = '' } = JSON.parse(await pc.reading(bot.id, tabCommand())) as { tab?: string };
  const url = 'https://en.wikipedia.org/wiki/Formula_One_car';
  // Once before, so that the film shows the reading and not the loading.
  await pc.reading(bot.id, tourCommand(tab, url, []), 100);
  await pc.exec(
    bot.id,
    `SIZE=$(DISPLAY=:99 xdpyinfo | awk '/dimensions/{print $2}'); nohup ffmpeg -loglevel error -y -f x11grab -framerate 24 -video_size $SIZE -i :99 -t 24 -c:v libx264 -preset ultrafast -crf 20 -pix_fmt yuv420p /tmp/tour.mp4 >/tmp/film.log 2>&1 &`,
    20,
  );
  const said = await pc.reading(
    bot.id,
    tourCommand(tab, undefined, [
      { find: 'Early designs linked wings directly to the suspension, but several accidents' },
      { find: 'The driver has the ability to fine-tune many elements' },
      { find: 'During the 1950s and 1960s, Formula One tyres were treaded rubber' },
    ]),
    100,
  );
  console.log(said);
  await new Promise((r) => setTimeout(r, 14_000));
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
