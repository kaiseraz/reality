/**
 * How a bot reads real pages, for real and without a model: opens each with a question, says what
 * the bot gets and how long it waited, whether the answer is in it, and films the desk meanwhile.
 *
 *   npx tsx apps/server/eval/reading-live.ts <folder for the films> [words of the pages to take]
 */
import { mkdir, mkdtemp } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTool } from '../src/chat/tools.ts';
import { loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from '../test/db.ts';

const [folder = 'films', ...only] = process.argv.slice(2);
/** The page, the question, and what the answer has to hold, looked up by hand. */
const PAGES: [string, string, string, RegExp][] = [
  [
    'night',
    'http://www.textfiles.com/directory.html',
    'Which directory is about ham radio and which about science?',
    /hamradio|ham radio/i,
  ],
  [
    'servo',
    'https://www.adafruit.com/product/154',
    'weight, torque and operating voltage of the servo',
    /(oz|kg|g)\b.*V|torque/is,
  ],
  [
    'big',
    'https://datasheets.raspberrypi.com/rp2040/rp2040-datasheet.pdf',
    'maximum voltage at IO pins and absolute maximum ratings of the RP2040',
    /Absolute Maximum|IOVDD.{0,40}3\.6/i,
  ],
  [
    'wiki',
    'https://en.wikipedia.org/wiki/Stepper_motor',
    'How many steps per revolution do hybrid steppers have, and what step angle?',
    /1\.8|200 steps|3\.6/,
  ],
  [
    'wiki-de',
    'https://de.wikipedia.org/wiki/Servo',
    'Wie lang ist der Impuls zur Ansteuerung eines Servos in ms?',
    /1,?5 ?ms|1 ?ms|20 ?ms/,
  ],
  [
    'polulu',
    'https://www.pololu.com/product/1182',
    'maximum current per phase of the A4988 with and without cooling',
    /1 A|2 A/,
  ],
  [
    'pdf',
    'https://www.ti.com/lit/ds/symlink/lm317.pdf',
    'maximum output current and reference voltage of the LM317',
    /Reference voltage.{0,60}1\.25/,
  ],
  [
    'dark',
    'https://docs.python.org/3/library/math.html',
    'What does math.hypot return, and since which version does it take several dimensions?',
    /hypot.{0,200}3\.8/s,
  ],
  [
    'github',
    'https://github.com/gbdev/awesome-gbdev',
    'Which emulators have debugging features?',
    /debug/i,
  ],
];

await resetTestDatabase();
const runtime = await createRuntime(
  loadConfig({
    ...process.env,
    AUTH: 'off',
    COMPUTERS: 'on',
    DATABASE_URL: TEST_DATABASE_URL,
    ARTIFACT_DIR: await mkdtemp(join(tmpdir(), 'reality-reading-')),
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
const ctx = { chat: { id: 'reading', ownerId: null }, bot, team: [], chatSample: null };
await mkdir(folder, { recursive: true });
if (process.env.TIMES)
  for (const name of ['browse', 'reading', 'exec', 'readBytes', 'writeFile'] as const) {
    const was = (pc[name] as (...a: unknown[]) => Promise<unknown>).bind(pc);
    Object.assign(pc, {
      [name]: async (...a: unknown[]) => {
        const t = performance.now();
        return was(...a).finally(() =>
          console.log(`    ${name} ${Math.round(performance.now() - t)} ms`),
        );
      },
    });
  }
try {
  await pc.openWeb(bot.id, true);
  for (const [name, url, look_for, right] of PAGES) {
    if (only.length && !only.includes(name)) continue;
    const film = `/tmp/${name}.mp4`;
    if (!process.env.TIMES)
      await pc.exec(
        bot.id,
        `SIZE=$(DISPLAY=:99 xdpyinfo | awk '/dimensions/{print $2}'); nohup ffmpeg -loglevel error -y -f x11grab -framerate 12 -video_size $SIZE -i :99 -t 26 -vf scale=1280:-2 -c:v libx264 -preset ultrafast -pix_fmt yuv420p ${film} >/tmp/film.log 2>&1 &`,
        20,
      );
    const from = performance.now();
    const out = await runTool(
      { computers: pc } as unknown as Parameters<typeof runTool>[0],
      ctx as unknown as Parameters<typeof runTool>[1],
      'computer_browse',
      { url, look_for },
    );
    const ms = Math.round(performance.now() - from);
    console.log(
      `\n===== ${name}: ${right.test(out.text) ? 'OK ' : 'BAD'} ${ms} ms, ${out.text.length} letters\n${out.text.slice(0, 2600)}`,
    );
    if (process.env.TIMES) continue;
    await new Promise((r) => setTimeout(r, Math.max(0, 28_000 - ms)));
    // A film is too large for the way files take; the newest computer is this one.
    const [mine = ''] = execFileSync('docker', [
      'ps',
      '--filter',
      'name=reality-bot-',
      '--format',
      '{{.Names}}',
    ])
      .toString()
      .split('\n');
    execFileSync('docker', ['cp', `${mine}:${film}`, join(folder, `${name}.mp4`)]);
  }
} finally {
  await pc.destroy(bot.id);
  await runtime.close();
}
