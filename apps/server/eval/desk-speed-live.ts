/**
 * npx tsx eval/desk-speed-live.ts [pictures folder]: how long one desktop action takes. Starts a bot's computer,
 * opens KiCad and times computer_input steps (the same call the tool makes) several times, then
 * prints the medians. No model is called, so the model's own time is not in it.
 * Uses its own scratch database (reality_deskeval); your bots are untouched.
 */
import type { AgentMessage, AgentModel, Block } from '../src/chat/model.ts';
process.env.TEST_DATABASE_URL ??= 'postgres://reality:reality@localhost:5432/reality_deskeval';
process.env.COMPUTER_IMAGE ??= 'reality-computer:dev';
const { loadConfig } = await import('../src/config.ts');
const { buildApp } = await import('../src/app.ts');
const { createRuntime } = await import('../src/runtime.ts');
const { RuleBasedPlanner } = await import('../src/planner/rule-planner.ts');
const { resetTestDatabase, TEST_DATABASE_URL } = await import('../test/db.ts');
const { buildInputCommand, buildStepCode, parseStep } =
  await import('../src/computer/desktop-input.ts');
const { KICAD_MENUS_BACK } = await import('../src/lab/desktop.ts');
const { mkdir, mkdtemp, rm, writeFile } = await import('node:fs/promises');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');

const RUNS = Number(process.env.RUNS ?? 5);
/** Where pictures of the screen go, if given: npx tsx eval/desk-speed-live.ts [pictures folder]. */
const pictures = process.argv[2];

/**
 * A model without a model: it plays a fixed list of desktop tool calls, so the whole path a bot
 * takes (chat engine, tool, computer) is timed without paying for a model. Each gap between two
 * of its turns is one tool call as the bot waits for it.
 */
class ScriptedModel implements AgentModel {
  readonly name = 'scripted';
  turns: { at: number; results: string }[] = [];
  constructor(private readonly calls: { name: string; input: Record<string, unknown> }[]) {}
  turn(req: { messages: AgentMessage[] }) {
    const last = req.messages[req.messages.length - 1];
    const results = Array.isArray(last?.content)
      ? last.content
          .map((b) => (b.type === 'tool_result' ? JSON.stringify(b.content).slice(0, 160) : ''))
          .join(' ')
      : '';
    this.turns.push({ at: performance.now(), results });
    const call = this.calls[this.turns.length - 1];
    const content: Block[] = call
      ? [{ type: 'tool_use', id: `t${this.turns.length}`, name: call.name, input: call.input }]
      : [{ type: 'text', text: 'Done.' }];
    return Promise.resolve({
      content,
      stop: call ? ('tool_use' as const) : ('end' as const),
      model: 'scripted',
      usage: { inputTokens: 1, outputTokens: 1 },
    });
  }
}
const SCRIPT = [
  { name: 'computer_screen', input: {} },
  { name: 'computer_input', input: { action: 'click_text', text: 'File' } },
  { name: 'computer_input', input: { action: 'key', keys: 'Escape' } },
  {
    name: 'computer_input',
    input: {
      actions: [
        { action: 'click_text', text: 'View' },
        { action: 'key', keys: 'Escape' },
      ],
    },
  },
];
const scripted = new ScriptedModel(SCRIPT);
await resetTestDatabase();
const dir = await mkdtemp(join(tmpdir(), 'reality-desk-speed-'));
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
  chatModel: scripted,
  log: { error: console.error },
});
const app = buildApp(cfg, runtime);
const pc = runtime.computers;
if (!pc) throw new Error('Computers are off or Docker is not available.');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const times = new Map<string, number[]>();
const time = async <T>(name: string, f: () => Promise<T>): Promise<T> => {
  const t = performance.now();
  const r = await f();
  times.set(name, [...(times.get(name) ?? []), performance.now() - t]);
  return r;
};
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

try {
  const bot = (
    await app.inject({
      method: 'POST',
      url: '/api/bots',
      payload: { name: 'Volta', role: 'engineer' },
    })
  ).json<{ id: string }>();
  console.log('Starting the computer …');
  await pc.ensure(bot.id);
  await sleep(45_000);
  const step = (name: string, actions: string[]) =>
    time(name, async () => {
      const out = await pc.desktop(
        bot.id,
        buildStepCode({
          pre: KICAD_MENUS_BACK,
          actions,
          settle: actions.length > 0,
          read: true,
        }),
        120,
      );
      const r = parseStep(out);
      if (process.env.VERBOSE) console.log(`  ${name}: ${JSON.stringify(r.ms)}`);
      return r;
    });
  const key = (k: string) => buildInputCommand({ action: 'key', keys: k });
  // KiCad: a program with menus and text, as bots operate it, opened the way a bot opens it.
  const opened = await step('open KiCad (starts it)', [
    buildInputCommand({ action: 'open', app: 'kicad' }),
  ]);
  console.log(`  KiCad open: ${opened.windows.includes('KiCad') ? 'yes' : 'NO'}`);
  const shoot = async (name: string) => {
    if (!pictures) return;
    await mkdir(pictures, { recursive: true });
    const shot = await pc.thumbnail(bot.id);
    if (shot) await writeFile(join(pictures, `${name}.jpg`), shot);
  };
  await shoot('speed-1-kicad-opened');
  await step('open KiCad again (to the front)', [
    buildInputCommand({ action: 'open', app: 'kicad' }),
  ]);
  await step('first look (whole screen read)', []);
  for (let i = 0; i < RUNS; i++) {
    await step('look again, nothing changed', []);
    await step('open a menu', [key('alt+f')]);
    if (i === 0) await shoot('speed-2-menu-open');
    await step('close it', [key('Escape')]);
    await step('move the pointer', [buildInputCommand({ action: 'move', x: 640, y: 600 + i })]);
    await step('three actions in one call', [key('alt+f'), key('Escape'), key('alt+v')]);
    await step('close it', [key('Escape')]);
    await time('picture', () => pc.thumbnail(bot.id));
  }
  // The same through the chat, as a bot does it.
  const chat = (await app.inject({ url: `/api/bots/${bot.id}/chat` })).json<{ id: string }>();
  await app.inject({
    method: 'POST',
    url: `/api/chats/${chat.id}/messages`,
    payload: { text: 'Open the File menu in KiCad, close it, then the View menu.' },
  });
  for (let i = 0; i < 20 && scripted.turns.length <= SCRIPT.length; i++) {
    await runtime.chats.engine.idle(chat.id);
    await sleep(500);
  }
  console.log('\nThrough the chat (tool calls as a bot makes them), ms:');
  for (const [i, call] of SCRIPT.entries()) {
    const before = scripted.turns[i];
    const after = scripted.turns[i + 1];
    if (!before || !after) break;
    const took = Math.round(after.at - before.at);
    console.log(
      `  ${(call.name + ' ' + JSON.stringify(call.input)).slice(0, 80).padEnd(80)} ${took}`,
    );
    console.log(`    → ${after.results.slice(0, 150)}`);
  }
  console.log(`\nMedian of ${RUNS} runs, ms:`);
  for (const [name, xs] of times) console.log(`  ${name.padEnd(32)} ${Math.round(median(xs))}`);
} finally {
  await app.close();
  await runtime.close();
  await rm(dir, { recursive: true, force: true });
}
