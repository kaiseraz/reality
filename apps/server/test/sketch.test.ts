import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BotView, ChatState, LabSketch, SketchState } from '@reality/schemas';
import { buildApp } from '../src/app.ts';
import type { AgentModel, Block, TurnResult } from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import type { RunRequest, RunResult } from '../src/sandbox/docker-runner.ts';
import type { SketchBoard } from '../src/team/sketch.ts';
import {
  affected,
  bigChange,
  changed,
  profile,
  sketchTool,
  sketchTools,
  type SketchData,
  type SketchSummary,
  type SketchToolCtx,
} from '../src/team/sketch.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

const DATA: SketchData = {
  title: 'Rocket',
  description: '',
  limits: {},
  slots: [
    { id: 'tank', name: 'Tank', h: 500, max_mass_g: 2000, builder: 'Ada' },
    { id: 'engine', name: 'Engine', h: 200, max_mass_g: 1500, builder: 'Ben' },
    { id: 'fin', name: 'Fin', h: 100, max_mass_g: 500, builder: 'Cem' },
  ],
  interfaces: [
    { id: 'thrust', kind: 'bolts', between: ['tank', 'engine'], count: 12, size: 'M5' },
    { id: 'fin_root', kind: 'glue', between: ['tank', 'fin'] },
  ],
};

/** What the bench would say: the heights stacked, the masses summed, a check failed on demand. */
function summaryOf(d: SketchData): SketchSummary {
  const sum = (k: string) => d.slots.reduce((n, s) => n + Number(s[k] ?? 0), 0);
  const bad = d.slots.filter((s) => s.clash);
  return {
    slots: d.slots.length,
    solids: d.slots.length,
    interfaces: d.interfaces.length,
    mass_g: sum('max_mass_g'),
    size_mm: [100, 100, sum('h')],
    checks_passed: 9,
    checks_failed: bad.length,
    failed: bad.map((s) => ({
      title: 'No two slots share space',
      detail: `${s.id} is in the way`,
    })),
  };
}

const runner = {
  async run(req: RunRequest): Promise<RunResult> {
    const data = JSON.parse(readFileSync(req.inputs?.[0]?.hostPath ?? '', 'utf8')) as SketchData;
    const dir = await mkdtemp(join(tmpdir(), 'fake-sketch-'));
    const refused = data.slots.find((s) => s.refuse);
    const names = refused ? [] : ['scene.json', 'checks.json', 'model.glb', 'model.step', 'x.txt'];
    for (const n of names) await writeFile(join(dir, n), `{"${n}": ${data.slots.length}}`);
    return {
      status: refused ? 'failed' : 'succeeded',
      stdout: JSON.stringify(refused ? { error: 'Slot "Fin" needs a shape.' } : summaryOf(data)),
      stderr: '',
      outputs: names.map((name) => ({ name, path: join(dir, name), sizeBytes: 9 })),
      cleanup: () => rm(dir, { recursive: true, force: true }),
    } as unknown as RunResult;
  },
};

describe('a sketch and its changes (pure)', () => {
  it('merges items field by field, and takes the interfaces of a removed slot along', () => {
    const d = changed(DATA, {
      slots: [
        { id: 'tank', max_mass_g: 1900, builder: null, state: 'real' },
        { id: 'nose', name: 'Nose' },
      ],
      removeSlots: ['fin'],
    });
    expect(d.slots.map((s) => s.id)).toEqual(['tank', 'engine', 'nose']);
    // Nobody declares a slot real by writing it.
    expect(d.slots[0]).toEqual({ id: 'tank', name: 'Tank', h: 500, max_mass_g: 1900 });
    expect(d.interfaces.map((i) => i.id)).toEqual(['thrust']);
    expect(DATA.slots).toHaveLength(3);
  });

  it('knows whom a change touches', () => {
    const wider = changed(DATA, { slots: [{ id: 'engine', h: 201 }] });
    expect(affected(DATA, wider)).toEqual({ slots: ['engine'], neighbours: ['tank'] });
    const bolts = changed(DATA, { interfaces: [{ id: 'thrust', count: 8 }] });
    expect(affected(DATA, bolts)).toEqual({ slots: [], neighbours: ['tank', 'engine'] });
    // Who builds it is nothing its neighbours have to know.
    const given = changed(DATA, { slots: [{ id: 'fin', builder: 'Dora' }] });
    expect(affected(DATA, given)).toEqual({ slots: [], neighbours: [] });
  });

  it('asks again for a big change, not for a small one', () => {
    const was = { data: DATA, summary: summaryOf(DATA) };
    const big = (c: Parameters<typeof changed>[1]) => {
      const data = changed(DATA, c);
      return bigChange(was, { data, summary: summaryOf(data) });
    };
    expect(big({ slots: [{ id: 'fin', h: 105 }] })).toEqual([]);
    expect(big({ slots: [{ id: 'tank', h: 600 }] })[0]).toContain('900 mm tall instead of 800');
    expect(big({ slots: [{ id: 'tank', max_mass_g: 2500 }] })[0]).toContain('4.50 kg');
    expect(big({ slots: [{ id: 'eye', name: 'Eye' }] })).toEqual(['new: Eye']);
    expect(big({ slots: [{ id: 'valve', in: 'engine' }] })).toEqual([]);
    expect(big({ limits: { mass_g: 9000 } })).toEqual(['its limits changed']);
  });

  it('gives a builder its slot with both ends of every interface', () => {
    const text = profile(DATA, 'engine');
    expect(text).toContain('## Engine (engine)');
    expect(text).toContain('shares thrust with Tank (tank)');
    expect(text).toContain('"count":12');
    expect(text).not.toContain('fin_root');
  });

  it('lets only the lead write', () => {
    expect(sketchTools(true, false).map((t) => t.name)).toEqual(['write_sketch']);
    expect(sketchTools(false, true).map((t) => t.name)).toEqual([
      'read_sketch',
      'ask_sketch_change',
    ]);
    expect(sketchTools(false, false)).toEqual([]);
  });
});

/** A lead that does as told, once per turn, and keeps what it read. */
class Scripted implements AgentModel {
  readonly name = 'scripted';
  next: Block[][] = [];
  seen = '';
  async turn(req: {
    system: string;
    volatile?: string | undefined;
    messages: unknown[];
  }): Promise<TurnResult> {
    this.seen = req.system + (req.volatile ?? '') + JSON.stringify(req.messages);
    const content = this.next.shift() ?? [{ type: 'text', text: '[PASS]' } as Block];
    return {
      content,
      stop: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end',
      model: this.name,
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  }
}
let n = 0;
const use = (name: string, input: Record<string, unknown>): Block[] => [
  { type: 'tool_use', id: `t${++n}`, name, input },
];

describe('the sketch of a room (database)', () => {
  let rt: Runtime;
  let app: FastifyInstance;
  let dir: string;
  let chatId: string;
  let board: SketchBoard;
  const model = new Scripted();

  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-sketch-'));
    const config = loadConfig({
      AUTH: 'off',
      DATABASE_URL: TEST_DATABASE_URL,
      ARTIFACT_DIR: dir,
      COMPUTERS: 'off',
    });
    rt = await createRuntime(config, {
      planner: new RuleBasedPlanner(),
      analyst: null,
      synthesizer: null,
      chatModel: model,
      log: { error: () => {} },
    });
    // The bench itself is tested in packages/provebench; here it is told what to say.
    board = rt.sketches;
    (board as unknown as { deps: { runner: unknown } }).deps.runner = runner;
    app = buildApp(config, rt);
    const lead = (await app.inject({ url: '/api/bots' })).json<BotView[]>().find((b) => b.isMain);
    const chat = await app.inject({ url: `/api/bots/${lead?.id}/chat` });
    chatId = chat.json<ChatState>().id;
  }, 60_000);
  afterAll(async () => {
    await app.close();
    await rt.close();
    await rm(dir, { recursive: true, force: true });
  });

  const say = async (text: string, ...turns: Block[][]) => {
    model.next = turns;
    await app.inject({ method: 'POST', url: `/api/chats/${chatId}/messages`, payload: { text } });
    await rt.chats.engine.idle(chatId);
  };
  const state = async () =>
    (await app.inject({ url: `/api/chats/${chatId}/sketch` })).json<SketchState>();
  const cards = async () =>
    (await app.inject({ url: `/api/chats/${chatId}` }))
      .json<ChatState>()
      .messages.flatMap((m) => (m.card?.kind === 'sketch' ? [{ id: m.id, ...m.card }] : []));

  it('is written by the lead, drawn, and shown to the person', async () => {
    await say(
      'Build me a rocket',
      use('write_sketch', { ...DATA, why: 'first draft' }),
      use('propose_sketch', { note: 'A small one.' }),
    );
    expect(await state()).toMatchObject({ version: 1, status: 'waiting', slots: 3, massG: 4000 });
    expect(await cards()).toMatchObject([{ status: 'open', version: 1, note: 'A small one.' }]);
    const list = (await app.inject({ url: '/api/lab/sketches' })).json<LabSketch[]>();
    expect(list).toMatchObject([{ chatId, title: 'Rocket' }]);
  });

  it('serves what the bench wrote of it, and nothing else', async () => {
    const get = (path: string) => app.inject({ url: `/api/chats/${chatId}/sketch/${path}` });
    expect((await get('1/scene.json')).json()).toEqual({ 'scene.json': 3 });
    for (const path of ['1/x.txt', '1/sketch.json', '2/scene.json', '1/..%2f..%2fx'])
      expect((await get(path)).statusCode).toBe(404);
  });

  it('hires nobody before the person has said yes', async () => {
    await say(
      'Go on',
      use('propose_team', {
        goal: 'Rocket',
        members: [
          {
            name: 'Ada',
            role: 'engineer',
            mission: 'Build the tank of the rocket.',
            deliverable: 'tank.step',
            check: { type: 'review' },
            budgetMinutes: 30,
          },
        ],
      }),
    );
    expect(model.seen).toContain('Nobody builds before the sketch is approved');
  });

  it('takes a change from the person to the lead, and a newer version replaces the old', async () => {
    const [card] = await cards();
    model.next = [
      use('write_sketch', { slots: [{ id: 'fin', max_mass_g: 450 }], why: 'lighter fins' }),
      use('propose_sketch', { note: 'Lighter.' }),
    ];
    const res = await app.inject({
      method: 'POST',
      url: `/api/chats/${chatId}/answers/${card?.id}`,
      payload: { answer: 'Make the fins lighter' },
    });
    expect(res.statusCode).toBe(200);
    await rt.chats.engine.idle(chatId);
    expect(model.seen).toContain('Make the fins lighter');
    expect((await cards()).map((c) => c.status)).toEqual(['changes', 'open']);
    expect(await state()).toMatchObject({ version: 2, status: 'waiting' });
  });

  it('is approved on the lab page, once, and only in its newest version', async () => {
    const decide = (version: number) =>
      app.inject({
        method: 'POST',
        url: `/api/chats/${chatId}/sketch/decide`,
        payload: { version, ok: true },
      });
    expect((await decide(1)).statusCode).toBe(409);
    expect((await decide(2)).json()).toMatchObject({ status: 'approved' });
    expect((await decide(2)).statusCode).toBe(409);
    await rt.chats.engine.idle(chatId);
    expect((await cards()).map((c) => c.status)).toEqual(['changes', 'approved']);
  });

  const ctx = (bot: string, told: string[] = []): SketchToolCtx => {
    const team = ['Reality', 'Ada', 'Ben', 'Cem'].map((name) => ({
      id: name.toLowerCase(),
      name,
      isMain: name === 'Reality',
    }));
    return {
      chatId,
      bot: team.find((b) => b.name === bot) ?? team[0]!,
      team,
      away: false,
      show: async () => {},
      tell: async (t) => void told.push(t),
    };
  };

  it('keeps the approval through a small change and tells whom it touches', async () => {
    const told: string[] = [];
    const out = await sketchTool(board, ctx('Reality', told), 'write_sketch', {
      slots: [{ id: 'engine', h: 205 }],
      why: 'longer nozzle',
    });
    expect(out?.isError).toBeUndefined();
    expect(out?.handoff).toEqual(['ada', 'ben']);
    expect(told[0]).toContain('longer nozzle');
    expect(told[0]).toContain('@Ada @Ben');
    expect((await state()).status).toBe('approved');
  });

  it('goes back to the person when small steps have added up', async () => {
    const out = await sketchTool(board, ctx('Reality'), 'write_sketch', {
      slots: [{ id: 'engine', h: 220 }],
      why: 'longer again',
    });
    // 15 mm more than the last version, but 20 more than what the person approved.
    expect(out?.text).toContain('820 mm tall instead of 800');
    expect((await state()).status).toBe('draft');
  });

  it('does not propose what fails, and keeps the sketch when a change cannot be drawn', async () => {
    const lead = ctx('Reality');
    const bad = await sketchTool(board, lead, 'write_sketch', {
      slots: [{ id: 'fin', clash: true }],
      why: 'try',
    });
    expect(bad?.text).toContain('fin is in the way');
    expect((await sketchTool(board, lead, 'propose_sketch', { note: 'x' }))?.isError).toBe(true);
    const { version } = await state();
    const none = await sketchTool(board, lead, 'write_sketch', {
      slots: [{ id: 'fin', refuse: true }],
      why: 'try',
    });
    expect(none?.text).toContain('Slot "Fin" needs a shape.');
    expect((await state()).version).toBe(version);
  });

  it('lets a specialist ask, not write', async () => {
    const told: string[] = [];
    const ada = ctx('Ada', told);
    expect((await sketchTool(board, ada, 'write_sketch', { why: 'x' }))?.isError).toBe(true);
    const out = await sketchTool(board, ada, 'ask_sketch_change', {
      slot: 'tank',
      change: '20 mm longer',
      why: 'the volume is short.',
    });
    expect(out?.handoff).toEqual(['reality']);
    expect(told[0]).toContain('Its neighbours: Engine, Fin.');
  });

  it('stands on the word of the lead when nobody is there to ask', async () => {
    const lead = { ...ctx('Reality'), away: true };
    await sketchTool(board, lead, 'write_sketch', {
      slots: [{ id: 'fin', clash: null }],
      why: 'fix',
    });
    const out = await sketchTool(board, lead, 'propose_sketch', { note: 'x' });
    expect(out?.waiting).toBeUndefined();
    expect((await state()).status).toBe('approved');
  });
});
