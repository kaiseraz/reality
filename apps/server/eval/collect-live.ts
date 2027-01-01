/**
 * How a bot collects values from many real pages, for real and without a model: says what it gets,
 * how long it took, and asks the same again to see what was remembered. Films the desk meanwhile.
 *
 *   npx tsx apps/server/eval/collect-live.ts <folder for the films> [names of the questions to take]
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { runTool } from '../src/chat/tools.ts';
import { ReadPages } from '../src/chat/read-pages.ts';
import { loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from '../test/db.ts';

const [folder = 'films', ...only] = process.argv.slice(2);
const TORQUE = ['kg·cm', 'kgf·cm', 'kg/cm', 'kg', 'Nm', 'N·m', 'N·cm', 'oz-in'];
const QUESTIONS: Record<string, Record<string, unknown>> = {
  servo: {
    about: 'servo with metal gears for a robot arm',
    searches: ['MG996R servo specifications stall torque weight', 'DS3218 servo 20kg specs price'],
    values: [
      { name: 'stall torque', also: ['torque', 'Stellkraft', 'Drehmoment'], units: TORQUE },
      { name: 'weight', units: ['g', 'oz'] },
      { name: 'operating voltage', also: ['voltage', 'Betriebsspannung'], units: ['V', 'volts'] },
      { name: 'price', units: ['€', '$', '£'] },
    ],
  },
  /** Without a search, when the engine had enough of us. */
  known: {
    about: 'servo',
    urls: [
      'https://www.waveshare.com/mg996r-servo.htm',
      'https://components101.com/motors/mg996r-servo-motor-datasheet',
      'https://www.handsontec.com/dataspecs/motor_fan/MG996R.pdf',
      'https://www.adafruit.com/product/1142',
      'https://www.adafruit.com/product/154',
      'https://www.pololu.com/product/1057',
      'https://www.pololu.com/product/2144',
      'https://www.sparkfun.com/products/11965',
      'https://servodatabase.com/servo/towerpro/mg996r',
      'https://servodatabase.com/servo/hitec/hs-645mg',
      'https://www.dfrobot.com/product-1579.html',
      'https://www.berrybase.de/towerpro-mg996r-servo',
    ],
    values: [
      { name: 'stall torque', also: ['torque', 'Stellkraft', 'Drehmoment'], units: TORQUE },
      { name: 'weight', also: ['Gewicht'], units: ['g', 'oz'] },
      { name: 'speed', also: ['Stellzeit'], units: ['s/60°', 'sec/60°', 'sec', 's'] },
      { name: 'price', also: ['Preis'], units: ['€', '$', '£'] },
    ],
  },
  stepper: {
    about: 'NEMA 17 stepper motor',
    urls: [
      'https://www.pololu.com/product/2267',
      'https://www.pololu.com/product/1200',
      'https://www.adafruit.com/product/324',
      'https://www.sparkfun.com/products/9238',
      'https://www.omc-stepperonline.com/nema-17-bipolar-59ncm-84oz-in-2a-42x48mm-4-wires-w-1m-cable-connector-17hs19-2004s1',
      'https://components101.com/motors/nema17-stepper-motor',
    ],
    searches: ['NEMA 17 stepper motor 17HS4401 datasheet', 'NEMA 17 stepper holding torque buy'],
    values: [
      { name: 'holding torque', also: ['Haltemoment'], units: TORQUE },
      { name: 'rated current', also: ['current per phase'], units: ['A', 'mA'] },
      { name: 'step angle', also: ['Schrittwinkel'], units: ['°', 'deg', 'degree', 'degrees'] },
      { name: 'weight', units: ['g', 'kg'] },
    ],
  },
  driver: {
    about: 'stepper motor driver',
    urls: [
      'https://www.pololu.com/product/1182',
      'https://www.pololu.com/product/2133',
      'https://www.adafruit.com/product/6109',
      'https://www.sparkfun.com/products/12779',
    ],
    searches: ['A4988 stepper driver carrier', 'TMC2209 stepper driver specifications'],
    values: [
      { name: 'current per phase', also: ['motor current', 'RMS current'], units: ['A', 'mA'] },
      { name: 'motor voltage', also: ['operating voltage', 'supply voltage'], units: ['V'] },
      { name: 'price', units: ['€', '$'] },
    ],
  },
};

await resetTestDatabase();
const runtime = await createRuntime(
  loadConfig({
    ...process.env,
    AUTH: 'off',
    COMPUTERS: 'on',
    DATABASE_URL: TEST_DATABASE_URL,
    ARTIFACT_DIR: await mkdtemp(join(tmpdir(), 'reality-collect-')),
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
const ctx = { chat: { id: 'collect', ownerId: null }, bot, team: [], chatSample: null };
const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
const cards: unknown[] = [];
const deps = {
  computers: pc,
  readPages: new ReadPages(pool),
  store: {
    add: async (_chat: string, m: { card?: unknown }) => {
      if (m.card) cards.push(m.card);
      return { id: cards.length };
    },
  },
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
  for (const [name, input] of Object.entries(QUESTIONS)) {
    if (only.length && !only.includes(name)) continue;
    const film = `/tmp/${name}.mp4`;
    await pc.exec(
      bot.id,
      `SIZE=$(DISPLAY=:99 xdpyinfo | awk '/dimensions/{print $2}'); nohup ffmpeg -loglevel error -y -f x11grab -framerate 8 -video_size $SIZE -i :99 -t 75 -vf scale=1280:-2 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -movflags +frag_keyframe+empty_moov ${film} >/tmp/film.log 2>&1 &`,
      20,
    );
    for (const again of [false, true]) {
      const from = performance.now();
      const out = await runTool(
        deps as unknown as Parameters<typeof runTool>[0],
        ctx as unknown as Parameters<typeof runTool>[1],
        'collect_values',
        input,
      );
      const s = ((performance.now() - from) / 1000).toFixed(1);
      console.log(
        `\n===== ${name}${again ? ' again' : ''}: ${s} s, ${out.text.length} letters\n${again ? out.text.slice(0, 300) : out.text}`,
      );
    }
    // Long enough on the finished table, and a film has to be closed to be one.
    await pc.exec(bot.id, 'sleep 4; pkill -INT ffmpeg; sleep 2', 20);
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
  await writeFile(join(folder, 'cards.json'), JSON.stringify(cards, null, 1));
} finally {
  await pc.destroy(bot.id);
  await pool.end();
  await runtime.close();
}
