/**
 * A stage for a whole team without a model: every bot's words and tool calls are written down as
 * a script, and everything else is real (the engine that wakes them, their computers, the checks,
 * the sketch, the bench). A person at the other end answers the cards. Shows that the way from
 * "build me …" to the finished package works; says nothing about how well a model walks it.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BotView, ChatMessage } from '@reality/schemas';
import { buildApp } from '../../src/app.ts';
import type { AgentModel, TurnRequest, TurnResult } from '../../src/chat/model.ts';
import { loadConfig } from '../../src/config.ts';
import { RuleBasedPlanner } from '../../src/planner/rule-planner.ts';
import { createRuntime } from '../../src/runtime.ts';

export type Input = Record<string, unknown>;
/** A tool call, or what the bot says to end its turn. */
export type Step = [string, Input] | string;
export interface Heard {
  /** What the last tool answered. */
  last: string;
  /** What the bot reads at the start of its turn. */
  room: string;
  /** The project folder of the room. */
  folder: string;
  system: string;
}
export type Script = AsyncGenerator<Step, void, Heard>;
export const PASS = '[PASS]';

const t0 = Date.now();
export const say = (...a: unknown[]) =>
  console.log(`[${Math.round((Date.now() - t0) / 1000)} s]`, ...a);

/** Plays the scripts, each bot by its name. */
export class Cast implements AgentModel {
  readonly name = 'staged';
  readonly refused: string[] = [];
  calls = 0;
  private readonly scripts = new Map<string, Script>();
  private readonly started = new Set<string>();
  private readonly done = new Set<string>();
  add(name: string, script: Script) {
    this.scripts.set(name, script);
  }
  finished(name: string) {
    return this.done.has(name);
  }
  async turn(req: TurnRequest): Promise<TurnResult> {
    this.calls++;
    const answer = (step: Step): TurnResult => ({
      content:
        typeof step === 'string'
          ? [{ type: 'text', text: step }]
          : [{ type: 'tool_use', id: `s${this.calls}`, name: step[0], input: step[1] }],
      stop: typeof step === 'string' ? 'end' : 'tool_use',
      model: this.name,
      usage: { inputTokens: 0, outputTokens: 0 },
    });
    // An independent senior looks at the work.
    if (req.tools.some((t) => t.name === 'verdict'))
      return answer(['verdict', { faults: [], checked: ['the files and the lab runs'] }]);
    const name = /^You are ([^,]+),/.exec(req.system)?.[1] ?? '';
    const script = this.scripts.get(name);
    if (!script) {
      say(`(no script for "${name || req.system.slice(0, 80)}")`);
      return answer(PASS);
    }
    const m = req.messages.at(-1);
    const parts = Array.isArray(m?.content) ? m.content : [];
    const last = parts
      .map((r) =>
        'content' in r
          ? typeof r.content === 'string'
            ? r.content
            : JSON.stringify(r.content)
          : '',
      )
      .join('\n');
    if (parts.some((r) => 'is_error' in r && r.is_error)) {
      this.refused.push(`${name}: ${last}`);
      say(`  ${name} <- REFUSED ${last.slice(0, 600).replace(/\n/g, ' / ')}`);
    }
    if (req.messages.length > 1 && typeof m?.content === 'string') {
      say(`  ${name} <- NUDGED ${m.content.slice(0, 300)}`);
      return answer(PASS);
    }
    const heard: Heard = {
      last,
      room: String(req.messages[0]?.content ?? ''),
      folder: /\n(\S+) is shared by everyone in this chat/.exec(req.system)?.[1] ?? '',
      system: `${req.system}\n${req.volatile ?? ''}`,
    };
    if (!this.started.has(name)) {
      this.started.add(name);
      await script.next();
    }
    const next = await script.next(heard);
    if (next.done) {
      this.done.add(name);
      return answer(PASS);
    }
    const step = next.value;
    // Words other than a pass are the last of a script.
    if (typeof step === 'string' && step !== PASS) this.done.add(name);
    say(
      `  ${name} -> ${typeof step === 'string' ? step.slice(0, 160) : `${step[0]} ${JSON.stringify(step[1]).slice(0, 150)}`}`,
    );
    return answer(step);
  }
}

export interface Person {
  /** What the person says first. */
  asks: string;
  /** The answer to a question. */
  answer: (question: string, options: string[]) => string;
  /** The person's word on a sketch: empty when it is right, or what to change. */
  sketch: (version: number, seen: number) => string;
}

export async function openStage(cast: Cast, port: number, model: AgentModel = cast) {
  process.env.TEST_DATABASE_URL ??= 'postgres://reality:reality@localhost:5432/reality_stage';
  const { resetTestDatabase, TEST_DATABASE_URL } = await import('../../test/db.ts');
  await resetTestDatabase();
  const config = loadConfig({
    AUTH: 'off',
    DATABASE_URL: TEST_DATABASE_URL,
    ARTIFACT_DIR: await mkdtemp(join(tmpdir(), 'reality-stage-')),
    COMPUTERS: 'on',
    COMPUTER_IMAGE: process.env.COMPUTER_IMAGE ?? 'reality-computer:dev',
    PROJECT_FOLDERS: 'off',
    WEB_DIST: process.env.WEB_DIST ?? '',
  });
  const rt = await createRuntime(config, {
    planner: new RuleBasedPlanner(),
    analyst: null,
    synthesizer: null,
    chatModel: model,
    log: { error: (...a: unknown[]) => console.error('ERR', ...a) },
  });
  const app = buildApp(config, rt);
  await app.listen({ port, host: '127.0.0.1' });
  const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
    const r = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    if (r.statusCode >= 400) say(`HTTP ${r.statusCode} ${url} ${r.body.slice(0, 300)}`);
    return r.json() as unknown;
  };
  return { rt, app, call, port };
}
export type Stage = Awaited<ReturnType<typeof openStage>>;

/** The person sits there until the lead is through: reads what comes, answers every card. */
export async function perform(
  stage: Stage,
  cast: Cast,
  leadScript: Script,
  person: Person,
  minutes: number,
) {
  const { call, rt } = stage;
  const lead = ((await call('GET', '/api/bots')) as BotView[]).find((b) => b.isMain);
  if (!lead) throw new Error('no lead');
  cast.add(lead.name, leadScript);
  const chat = (await call('GET', `/api/bots/${lead.id}/chat`)) as { id: string };
  say(`Open: http://127.0.0.1:${stage.port}/#/chat/${chat.id}`);
  // FREE=1: everything is allowed, and the person answers the lead's questions and nothing else.
  const free = process.env.FREE === '1';
  if (free) await call('PUT', `/api/chats/${chat.id}/free`, { limitUsd: 20 });
  await call('POST', `/api/chats/${chat.id}/messages`, { text: person.asks });
  const shown = new Set<string>();
  let quiet = 0;
  let seen = 0;
  const stalls: string[] = [];
  const cards: Record<string, number> = {};
  const until = Date.now() + minutes * 60_000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 2000));
    await rt.chats.engine.tick();
    const all = await rt.chats.store.messages(chat.id);
    let acted = false;
    for (const m of all as ChatMessage[]) {
      const key = `${m.id}${m.card && 'status' in m.card ? m.card.status : ''}`;
      if (!shown.has(key)) {
        shown.add(key);
        const what = m.card ? `[${m.card.kind}] ${JSON.stringify(m.card).slice(0, 260)}` : m.text;
        if (m.role !== 'action') say(`${m.role}: ${what.slice(0, 420).replace(/\n/g, ' / ')}`);
        if (m.card) cards[m.card.kind] = (cards[m.card.kind] ?? 0) + 1;
      }
      const c = m.card;
      if (!c || !('status' in c)) continue;
      let word = '';
      if (c.kind === 'question' && c.status === 'open') word = person.answer(c.question, c.options);
      if (c.kind === 'team' && c.status === 'open') word = 'Hire';
      if (c.kind === 'access' && c.status === 'open') word = 'Allow';
      if (c.kind === 'equipment' && c.status === 'open') word = 'Allow';
      if (c.kind === 'contract' && c.status === 'review') word = 'Accept';
      if (c.kind === 'sketch' && c.status === 'open')
        word = person.sketch(c.version, seen++) || 'Approve';
      if (!word || (free && c.kind !== 'question')) continue;
      say(`PERSON: ${c.kind} -> ${word}`);
      await call('POST', `/api/chats/${chat.id}/answers/${m.id}`, { answer: word });
      acted = true;
    }
    const room = await rt.chats.store.get(chat.id);
    if (!room) throw new Error('The room is gone.');
    const state = await rt.chats.engine.state(room);
    const open = (await rt.chats.store.openRuns()).filter((x) => x.chatId === chat.id);
    if (cast.finished(lead.name) && !state.running && !open.length) break;
    quiet = acted || state.running || open.length ? 0 : quiet + 1;
    if (quiet > 20) {
      // Nobody works, nothing runs, nothing waits for the person: the job sits still.
      const said = (all as ChatMessage[]).at(-1);
      stalls.push(`after "${(said?.text || said?.card?.kind) ?? ''}"`.slice(0, 200));
      say(`STALL ${stalls.length}: ${stalls.at(-1)}`);
      quiet = 0;
      await call('POST', `/api/chats/${chat.id}/messages`, { text: 'Macht bitte weiter.' });
    }
    if (stalls.length > 25) break;
  }
  return { chatId: chat.id, lead, stalls, cards, finished: cast.finished(lead.name) };
}

const strip =
  'import re,sys,html;t=open(sys.argv[1],encoding="utf-8",errors="ignore").read();t=re.sub(r"(?s)<(script|style).*?</\\1>"," ",t);t=html.unescape(re.sub(r"<[^>]+>"," ",t));open(sys.argv[2],"w").write(re.sub(r"[ \\t]+"," ",re.sub(r"\\n\\s*\\n+","\\n",t)))';

/** Reads pages into the bot's library, the way every new specialist has to before it starts. */
export async function* library(pages: [string, string][]): Script {
  yield ['computer_write', { path: '~/tools/strip.py', content: strip }];
  for (const [title, url] of pages) {
    const at = `~/library/${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    yield [
      'computer_run',
      {
        command: `mkdir -p ~/library && curl -sSL --max-time 40 -A "Mozilla/5.0" -o ${at}.html "${url}" && python3 ~/tools/strip.py ${at}.html ${at}.txt && wc -c ${at}.txt`,
        purpose: `Liest ${title}`,
      },
    ];
    yield ['study', { title, origin: url, path: `${at}.txt` }];
  }
}

/** Starts a lab run and waits for its result as a bot does: its turn ends, the result wakes it. */
export async function* lab(
  stage: () => Stage,
  tool: string,
  input: Input,
): AsyncGenerator<Step, { id: string; heard: Heard }, Heard> {
  let heard = yield [tool, input];
  const id = /(?:task|check) ([0-9a-f-]{36})/.exec(heard.last)?.[1];
  if (!id) return { id: '', heard };
  for (;;) {
    const task = await stage().rt.tasks.get(id);
    if (task && ['completed', 'failed', 'cancelled'].includes(task.status)) return { id, heard };
    heard = yield PASS;
  }
}
