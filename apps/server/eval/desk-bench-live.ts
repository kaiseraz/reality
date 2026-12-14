/**
 * npx tsx eval/desk-bench-live.ts [pictures folder]: does a bot's computer start on its desk, and
 * does a bench show there in Provebench while it is built? Starts a bot's computer from
 * COMPUTER_IMAGE (default reality-computer:dev), takes a picture of the desk, opens the browser
 * as browsing would, then builds a plate on the bench and follows it onto the desktop. No model
 * is called. Uses its own scratch database (reality_deskeval); your bots are untouched.
 * Needs Docker, Postgres, the computer image and the provebench image.
 */
process.env.TEST_DATABASE_URL ??= 'postgres://reality:reality@localhost:5432/reality_deskeval';
process.env.COMPUTER_IMAGE ??= 'reality-computer:dev';
const { loadConfig } = await import('../src/config.ts');
const { buildApp } = await import('../src/app.ts');
const { createRuntime } = await import('../src/runtime.ts');
const { LabPresets } = await import('../src/lab/plan.ts');
const { benchFolder, followBench } = await import('../src/lab/bench-desk.ts');
const { benchToDesk } = await import('../src/chat/tools.ts');
const { RuleBasedPlanner } = await import('../src/planner/rule-planner.ts');
const { resetTestDatabase, TEST_DATABASE_URL } = await import('../test/db.ts');
const { mkdir, mkdtemp, rm, writeFile } = await import('node:fs/promises');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const pg = (await import('pg')).default;

const out = process.argv[2] ?? join(tmpdir(), 'reality-desk-pictures');
await mkdir(out, { recursive: true });
await resetTestDatabase();
const dir = await mkdtemp(join(tmpdir(), 'reality-desk-eval-'));
const cfg = loadConfig({
  ...process.env,
  AUTH: 'off',
  COMPUTERS: 'on',
  DATABASE_URL: TEST_DATABASE_URL,
  ARTIFACT_DIR: dir,
});
const runtime = await createRuntime(cfg, {
  planner: new RuleBasedPlanner(),
  analyst: null,
  synthesizer: null,
  chatModel: null,
  log: { error: console.error },
});
const app = buildApp(cfg, runtime);
const computers = runtime.computers;
if (!computers) throw new Error('Computers are off or Docker is not available.');
const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const picture = async (botId: string, name: string) => {
  const png = await computers.thumbnail(botId);
  if (png) await writeFile(join(out, `${name}.jpg`), png);
  console.log(`  picture ${name}: ${png ? png.length : 0} bytes`);
};

const PLATE = `
from build123d import Box, Cylinder
live.say("A plate, then its bore")
plate = Box(60, 40, 8) - Cylinder(9, 8)
bench.add("plate", plate, group="plate", material="aluminium")
bore = bench.face("plate", type="cylinder", near=[9, 0, 0], radius=9)
bench.annotate("Bore", "diameter", [bore], claim=18)
bench.annotate("Plate width", "length", ["plate"], axis="x", claim=60)
`;

try {
  const bot = (
    await app.inject({
      method: 'POST',
      url: '/api/bots',
      payload: { name: 'Volta', role: 'engineer' },
    })
  ).json<{ id: string }>();
  console.log('Starting the computer …');
  await computers.ensure(bot.id);
  await sleep(45_000);
  await picture(bot.id, '1-desk');
  await computers.show(bot.id, 'browser');
  await sleep(3_000);
  await picture(bot.id, '2-browser');

  console.log('Building a plate on the bench …');
  const title = 'Plate with a bore';
  const task = await runtime.tasks.create('Build on the bench', { start: false, botId: bot.id });
  await new LabPresets(pool).set(task.id, 'provebench', { title, script: PLATE, who: 'Volta' });
  await runtime.tasks.start(task.id);
  await runtime.tasks.settled(task.id);
  const follow = followBench(computers, bot.id, benchFolder(title, task.id), {
    liveDir: () => runtime.sandbox.runner.liveOutput(`${task.id}:simulate`),
    stored: async () =>
      (await runtime.files.forStep(task.id, 'simulate')).map((f) => ({
        name: f.name,
        path: runtime.files.filePath(f),
      })),
    over: async () => {
      const t = await runtime.tasks.get(task.id);
      return !t || ['completed', 'rejected', 'failed', 'budget_exceeded'].includes(t.status);
    },
  });
  await runtime.tasks.decide(task.id, { approved: true, by: 'user' });
  await runtime.tasks.settled(task.id);
  const got = await follow;
  console.log(
    `  bench on the desk: ${got.copied} files, window ${got.shown ? 'open' : 'not open'}`,
  );
  await sleep(35_000);
  await picture(bot.id, '3-provebench');
  const pb = await computers.exec(
    bot.id,
    'pgrep -fc class=provebench; grep -iE "console|error|fail" /tmp/provebench-window.log | tail -15',
    10,
    false,
  );
  console.log('  provebench window:', String(pb.output ?? JSON.stringify(pb)).slice(0, 3000));
  // Without a graphics card the first 3D view after a new computer image can take a minute.
  await sleep(60_000);
  await picture(bot.id, '3b-provebench-later');
  console.log('Opening the part in FreeCAD …');
  const preset = await new LabPresets(pool).get(task.id);
  console.log(
    '  ' +
      (await benchToDesk(
        computers,
        runtime.files,
        bot.id,
        task.id,
        preset?.params ?? {},
        'freecad',
      )),
  );
  await sleep(90_000);
  await picture(bot.id, '4-freecad');
  const ls = await computers.exec(bot.id, 'ls ~/workspace/lab/*/', 10, false);
  console.log(ls.output);
} finally {
  await pool.end();
  await app.close();
  await runtime.close();
  await rm(dir, { recursive: true, force: true });
}
console.log(`Pictures in ${out}`);
