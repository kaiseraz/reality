import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import type { AgentModel, Block, TurnRequest } from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import { ComputerHands } from '../src/hand/computer-hands.ts';
import type { LocalHand } from '../src/hand/local-hand.ts';
import type { LittleModel } from '../src/hand/local-model.ts';
import type { Screen } from '../src/hand/screen.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

const PAGE = `<!doctype html><title>Order</title><h1>Order</h1>
<label>Material <select id=m><option>PLA</option><option>PETG</option></select></label>
<label>Name <input id=n></label> <label>Day <input type=date id=d></label> <label>Until <input type=date id=u></label> <label>At <input type=time id=t></label> <label><input type=checkbox id=x> Express</label>
<button onclick="out.textContent = 'Sent: ' + [n.value, m.value, x.checked, d.value, u.value, t.value].join(', ')">Send</button>
<div><b>Old order</b> <button onclick="old.textContent = 'Repeated'">Repeat</button></div>
<p id=old></p><iframe srcdoc="<label>Coupon <input id=c></label><button onclick='parent.old.textContent += String.fromCharCode(32) + c.value'>Use it</button>"></iframe>
<button onclick="if (confirm('Clear the old order?')) old.textContent += ' cleared'">Clear</button><p id=out></p>`;

/** The bot: opens the page, hands the clicking over, then only words. */
class Bot implements AgentModel {
  readonly name = 'big';
  readonly seen: TurnRequest[] = [];
  private readonly calls: [string, Record<string, unknown>][] = [
    ['computer_browse', { url: 'http://127.0.0.1:8899/order.html' }],
    [
      'operate_desktop',
      {
        steps: [
          'Set "Name" to "Volta"',
          'Choose the material "PETG"',
          'Press "Repeat" at the entry "Old order"',
          // Inside a page of the page, and a question in a box of the browser.
          'Set "Coupon" to "K7"',
          'Press "Use it"',
          'Press "Clear"',
          'Confirm the question',
          'Tick "Express"',
          // As people write them; the browser here shows the month first.
          'Set "Day" to "03/04/2027"',
          'Set "Until" to "17. März 2027"',
          'Set "At" to "2:30 PM"',
          'Press "Send"',
        ],
        done_when: 'The page shows "Sent" and "Repeated K7 cleared"',
      },
    ],
  ];
  async turn(req: TurnRequest) {
    this.seen.push(structuredClone(req));
    const next = this.calls.shift();
    const content: Block[] = next
      ? [{ type: 'tool_use', id: `b${this.seen.length}`, name: next[0], input: next[1] }]
      : [{ type: 'text', text: 'The order was sent.' }];
    return {
      content,
      stop: next ? ('tool_use' as const) : ('end' as const),
      model: this.name,
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  }
}

/** The little model, with answers that fit whatever numbers the page gave its elements. */
const little: LittleModel = {
  steps: async (_system, user) => {
    const n = (name: string) => new RegExp(`(\\d+) \\S+ "${name}"`).exec(user)?.[1] ?? '99';
    return user.includes('Sent: Volta')
      ? 'done It was sent.'
      : [
          `set ${n('Name')} "Name" = "Volta"`,
          `set ${n('Material')} "Material" = "PETG"`,
          `press ${n('Express')} "Express"`,
          `set ${n('Day')} "Day" = "03/04/2027"`,
          `set ${n('Until')} "Until" = "17. März 2027"`,
          `set ${n('At')} "At" = "2:30 PM"`,
          `press ${n('Send')} "Send"`,
        ].join('\n');
  },
  judge: async () => ({}),
  lines: async () => [],
};

/** On a real bot computer (needs the image): RUN_COMPUTER_TESTS=1. */
describe.skipIf(process.env.RUN_COMPUTER_TESTS !== '1')('the local hand on a real desktop', () => {
  let rt: Runtime;
  let dir: string;
  let botId = '';
  const bot = new Bot();
  const config = () =>
    loadConfig({
      AUTH: 'off',
      DATABASE_URL: TEST_DATABASE_URL,
      ARTIFACT_DIR: dir,
      PROJECT_FOLDERS: 'off',
      ...(process.env.COMPUTER_IMAGE ? { COMPUTER_IMAGE: process.env.COMPUTER_IMAGE } : {}),
    });

  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-local-hand-'));
    rt = await createRuntime(config(), {
      planner: new RuleBasedPlanner(),
      analyst: null,
      synthesizer: null,
      chatModel: bot,
      localHand: {
        isReady: () => true,
        model: async () => little,
        close: async () => {},
      } as unknown as LocalHand,
      log: { error: () => {} },
    });
  }, 120_000);
  afterAll(async () => {
    if (botId) await rt?.computers?.destroy(botId);
    await rt?.close();
    await rm(dir, { recursive: true, force: true });
  }, 120_000);

  it('fills a page the bot opened, without the bot looking at every click', async () => {
    const app = buildApp(config(), rt);
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
    botId = (await post('/api/bots', { name: 'Eddie', role: 'engineer' })).json<{ id: string }>()
      .id;
    const pc = rt.computers!;
    await pc.exec(
      botId,
      `mkdir -p /tmp/site && echo ${Buffer.from(PAGE).toString('base64')} | base64 -d > /tmp/site/order.html && (cd /tmp/site && nohup python3 -m http.server 8899 --bind 127.0.0.1 >/dev/null 2>&1 &)`,
      20,
    );
    const chat = (await app.inject({ url: `/api/bots/${botId}/chat` })).json<{ id: string }>();
    await post(`/api/chats/${chat.id}/messages`, { text: 'Order it.' });
    await rt.chats.engine.idle(chat.id);
    await rt.chats.engine.tick();
    await rt.chats.engine.idle(chat.id);

    const got = JSON.stringify(bot.seen[2]?.messages.at(-1));
    expect(got).toContain('The local helper says it is done');
    expect(got).toContain('Repeated K7 cleared');
    expect(got).toContain('Sent: Volta, PETG, true, 2027-03-04, 2027-03-17, 14:30');
    expect(got.match(/"type":"image"/g)).toHaveLength(1);
    const { messages } = (await app.inject({ url: `/api/chats/${chat.id}` })).json<{
      messages: { role: string; text: string }[];
    }>();
    const did = messages.filter((m) => m.role === 'action').map((m) => m.text);
    expect(did).toContain('on its desktop: sets "Name" to "Volta"');
    expect(did).toContain('on its desktop: presses "Repeat"');
    expect(did).toContain('on its desktop: presses "Send"');
    await app.close();
  }, 300_000);

  it('reads the buttons and menus of a program', async () => {
    const pc = rt.computers!;
    await pc.exec(botId, 'DISPLAY=:99 nohup pcmanfm /tmp >/dev/null 2>&1 &', 20);
    const hands = new ComputerHands((code, timeoutS) => pc.desktop(botId, code, timeoutS));
    let menus: { cmds?: { path: string }[] } = {};
    let screen: Partial<Screen> = {};
    for (let i = 0; i < 20; i++) {
      screen = await hands.call<Partial<Screen>>('/n/see');
      menus = await hands.call('/n/menus');
      if (menus.cmds?.length) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(screen.els?.length, JSON.stringify(screen).slice(0, 500)).toBeGreaterThan(3);
    expect(JSON.stringify(menus)).toContain('File');
  }, 60_000);
});
