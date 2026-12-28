/**
 * npx tsx eval/desk-hands-live.ts [pictures folder]: do a bot's hands do what it says? On a real
 * bot computer the tool computer_input fills a form in the browser (umlauts, signs, Enter, a menu,
 * a double click, scrolling), and picks menus in KiCad and FreeCAD by their words. What arrived is
 * read back from the page or the screen, never from what the tool says it did. No model is called.
 * WEB=1 also reads two pages of Wikipedia, first thing on the fresh computer.
 * Uses its own scratch database (reality_deskeval); your bots are untouched.
 */
process.env.TEST_DATABASE_URL ??= 'postgres://reality:reality@localhost:5432/reality_deskeval';
process.env.COMPUTER_IMAGE ??= 'reality-computer:dev';
const { loadConfig } = await import('../src/config.ts');
const { createRuntime } = await import('../src/runtime.ts');
const { RuleBasedPlanner } = await import('../src/planner/rule-planner.ts');
const { runTool } = await import('../src/chat/tools.ts');
const { resetTestDatabase, TEST_DATABASE_URL } = await import('../test/db.ts');
const { mkdir, mkdtemp, rm, writeFile } = await import('node:fs/promises');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');

const pictures = process.argv[2];
await resetTestDatabase();
const dir = await mkdtemp(join(tmpdir(), 'reality-hands-'));
const runtime = await createRuntime(
  loadConfig({
    ...process.env,
    AUTH: 'off',
    COMPUTERS: 'on',
    DATABASE_URL: TEST_DATABASE_URL,
    ARTIFACT_DIR: dir,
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
const ctx = { chat: { id: 'hands', ownerId: null }, bot, team: [], chatSample: null };
let shots = 0;
const use = async (name: string, input: Record<string, unknown>) => {
  const t = performance.now();
  const out = await runTool(
    { computers: pc } as unknown as Parameters<typeof runTool>[0],
    ctx as unknown as Parameters<typeof runTool>[1],
    name,
    input,
  );
  const ms = Math.round(performance.now() - t);
  console.log(`  ${ms} ms  ${JSON.stringify(input).slice(0, 110)}`);
  if (process.env.VERBOSE || out.isError) console.log(`    ${out.text.slice(0, 1200)}`);
  if (pictures && out.image) {
    await mkdir(pictures, { recursive: true });
    await writeFile(join(pictures, `hands-${++shots}.jpg`), Buffer.from(out.image, 'base64'));
  }
  return out;
};
const results: [string, boolean, string][] = [];
const check = (what: string, ok: boolean, got: string) => {
  results.push([what, ok, got]);
  console.log(`${ok ? 'OK  ' : 'BAD '} ${what}${ok ? '' : `: ${got}`}`);
};

const PAGE = `<!doctype html><meta charset=utf-8><title>start</title>
<style>body{font:18px sans-serif;margin:30px}input,select,button{font:18px sans-serif;padding:6px}p{margin:14px 0}</style>
<p><label>Bauteil <input id=a size=50></label></p>
<p><label>Menge <input id=b size=10></label></p>
<p><button id=c>Teil speichern</button> <button id=d>Verwerfen</button> <span id=e>Doppelt hier</span></p>
<p>Datei Bearbeiten <b id=v>Ansicht</b> Einstellungen Hilfe</p>
<div style="height:2500px"></div><p id=z>Ganz unten</p>
<script>const log=[];const put=x=>{log.push(x);document.title='R|'+log.join('|')};
a.onkeydown=e=>{if(e.key==='Enter')put('a='+a.value);if(e.key==='Escape'){a.value='';put('leer')}};
c.onclick=()=>put('saved '+b.value);d.onclick=()=>put('dropped');e.ondblclick=()=>put('twice');v.onclick=()=>put('ansicht');
onscroll=()=>{if(scrollY>300&&!log.includes('down'))put('down')}</script>`;
/** What the page itself says happened: its title, read from the browser and not from the screen. */
const title = async () => {
  const r = await pc.exec(
    bot.id,
    `DISPLAY=:99 xdotool search --onlyvisible --name 'R[|]' getwindowname 2>/dev/null | head -1`,
    20,
  );
  return r.output.trim();
};

try {
  await pc.ensure(bot.id);
  if (process.env.WEB) {
    // The very first thing on a fresh computer: laying out its desk must not take the page away.
    await pc.allow(bot.id, 'wikipedia.org', null);
    for (const word of ['Merlin_(rocket_engine_family)', 'Cantilever']) {
      const page = await use('computer_browse', { url: `https://en.wikipedia.org/wiki/${word}` });
      const key = word.split('_')[0] ?? word;
      check(
        `reads ${key}`,
        !page.isError && page.text.split(key).length > 5,
        page.text.slice(0, 300),
      );
    }
  }
  await pc.writeFile(bot.id, '/home/gem/form.html', PAGE);
  // Opened the way a bot would by hand: the browser, its address bar, the address.
  const page = await use('computer_input', {
    actions: [
      { action: 'open', app: 'browser' },
      { action: 'key', keys: 'ctrl+l' },
      { action: 'type', text: 'file:///home/gem/form.html' },
      { action: 'key', keys: 'Enter' },
    ],
  });
  check('the address bar opens a page', page.text.includes('Bauteil'), page.text.slice(0, 600));
  const TEXT = 'Änderung Größe Ø 12 µm – 45° @ 3€ "x" {a} ~/ß';
  await use('computer_input', {
    actions: [
      { action: 'click_text', text: 'Bauteil' },
      { action: 'type', text: TEXT },
      { action: 'key', keys: 'Enter' },
    ],
  });
  const typed = await title();
  check('umlauts and signs arrive, Enter is pressed', typed.includes(`a=${TEXT}`), typed);
  await use('computer_input', {
    actions: [
      { action: 'key', keys: 'Tab' },
      { action: 'type', text: '24' },
      { action: 'click', text: 'Teil speichern' },
    ],
  });
  check('a click by the label', (await title()).includes('saved 24'), await title());
  await use('computer_input', { action: 'click_text', text: 'Ansicht' });
  check('one word in a line of them', (await title()).includes('ansicht'), await title());
  await use('computer_input', { action: 'double_click', text: 'Doppelt hier' });
  check('a double click on a text', (await title()).includes('twice'), await title());
  await use('computer_input', { action: 'scroll', direction: 'down', amount: 10 });
  check('scrolling without a position', (await title()).includes('down'), await title());
  const wrong = await use('computer_input', { action: 'key', keys: 'Entr' });
  check('an unknown key is an error', wrong.isError === true, wrong.text.slice(0, 200));

  for (const [app, menus] of [
    ['kicad', ['File', 'View', 'Tools', 'Preferences', 'Help']],
    ['freecad', ['File', 'Edit', 'View', 'Macro', 'Help']],
  ] as const) {
    if (process.env.ONLY === 'browser') break;
    const opened = await use('computer_input', { action: 'open', app });
    check(`${app} opens`, new RegExp(app, 'i').test(opened.text.split('Text on')[0] ?? ''), '');
    await use('computer_input', { action: 'key', keys: 'Esc' });
    // Each menu shows entries of its own: that is how the right one is known to be open.
    const seen = new Map<string, string>();
    for (const m of menus) {
      const out = await use('computer_input', { action: 'click_text', text: m });
      const at = /Clicked "([^"]*)" at (\d+), (\d+)/.exec(out.text);
      const words = (out.text.split('in pixels:\n')[1] ?? '').replace(/@\d+,\d+/g, '');
      seen.set(m, words);
      check(
        `${app}: menu ${m}`,
        !out.isError && at?.[1]?.toLowerCase() === m.toLowerCase(),
        at?.[0] ?? 'nothing',
      );
      await use('computer_input', { action: 'key', keys: 'Escape Escape' });
    }
    check(`${app}: every menu is another`, new Set(seen.values()).size === menus.length, '');
  }
} finally {
  const bad = results.filter(([, ok]) => !ok);
  console.log(`\n${results.length - bad.length} of ${results.length} right`);
  console.log(bad.length ? 'HANDS BAD' : 'HANDS GOOD');
  await pc.destroy(bot.id);
  await runtime.close();
  await rm(dir, { recursive: true, force: true });
  process.exit(bad.length ? 1 : 0);
}
