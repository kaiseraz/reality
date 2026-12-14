/**
 * npx tsx eval/desk-icons-live.ts [pictures folder]: do the icons on a bot's desk open their
 * programs? Starts a bot's computer from COMPUTER_IMAGE (default reality-computer:dev), double-clicks
 * each icon as a person would and takes a picture of what opened, then closes it again. No model
 * is called. Uses its own scratch database (reality_deskeval); your bots are untouched.
 */
process.env.TEST_DATABASE_URL ??= 'postgres://reality:reality@localhost:5432/reality_deskeval';
process.env.COMPUTER_IMAGE ??= 'reality-computer:dev';
const { loadConfig } = await import('../src/config.ts');
const { buildApp } = await import('../src/app.ts');
const { createRuntime } = await import('../src/runtime.ts');
const { RuleBasedPlanner } = await import('../src/planner/rule-planner.ts');
const { resetTestDatabase, TEST_DATABASE_URL } = await import('../test/db.ts');
const { mkdir, mkdtemp, rm, writeFile } = await import('node:fs/promises');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');

const out = process.argv[2] ?? join(tmpdir(), 'reality-desk-pictures');
await mkdir(out, { recursive: true });
await resetTestDatabase();
const dir = await mkdtemp(join(tmpdir(), 'reality-desk-icons-'));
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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The desk lays its icons out in one column from the top left, 116 pixels apart.
const ICONS = [
  { name: 'browser', y: 40, wait: 4_000, close: 'reality-browser --hide' },
  { name: 'provebench', y: 156, wait: 20_000, close: "pkill -f -- '--class=provebench'" },
  { name: 'freecad', y: 272, wait: 60_000, close: 'pkill -f freecad' },
  { name: 'kicad', y: 388, wait: 45_000, close: 'pkill -f kicad' },
];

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
  for (const icon of ICONS) {
    await computers.exec(
      bot.id,
      `DISPLAY=:99 xdotool mousemove 60 ${icon.y} click --repeat 2 --delay 120 1`,
      10,
      false,
    );
    await sleep(icon.wait);
    const shot = await computers.thumbnail(bot.id);
    if (shot) await writeFile(join(out, `icon-${icon.name}.jpg`), shot);
    const top = await computers.exec(
      bot.id,
      'DISPLAY=:99 xdotool getactivewindow getwindowname 2>/dev/null',
      10,
      false,
    );
    console.log(`  ${icon.name}: ${String(top.output ?? '').trim() || '(no window)'}`);
    await computers.exec(bot.id, `DISPLAY=:99 ${icon.close} 2>/dev/null; true`, 10, false);
    await sleep(2_000);
  }
} finally {
  await app.close();
  await runtime.close();
  await rm(dir, { recursive: true, force: true });
}
console.log(`Pictures in ${out}`);
