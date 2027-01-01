import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BotView, ChatState, LabSketch, SketchState } from '@reality/schemas';
import { buildApp } from '../src/app.ts';
import type { AgentModel, Block, TurnResult } from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import type { RunRequest, RunResult } from '../src/sandbox/docker-runner.ts';
import type { SketchBoard } from '../src/team/sketch.ts';
import type { ResearchState } from '../src/team/research.ts';
import {
  affected,
  bigChange,
  changed,
  profile,
  sketchTool,
  sketchTools,
  type SketchData,
  type SketchLive,
  type SketchSummary,
  type SketchToolCtx,
} from '../src/team/sketch.ts';
import { shapeKey } from '../src/team/run-shapes.ts';
import type { Contract } from '../src/team/team.ts';
import { hasList, judgeMass, judgeProofs, proofsOf, refusedWhy } from '../src/team/parts.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

const FIT = { fit_only: 'it carries nothing here', bought: false };
const BURST = { id: 'burst', what: 'holds twice its pressure', field: 'burst_margin', min: 2 };
const EVIDENCE = [
  {
    id: 'E1',
    stepId: 'aaaaaaaa/simulate',
    values: { burst_margin: 2.4 },
    shapes: [shapeKey('v2')],
  },
  {
    id: 'E2',
    stepId: 'bbbbbbbb/simulate',
    values: { burst_margin: 1.4 },
    shapes: [shapeKey('big v1')],
  },
  {
    id: 'E3',
    stepId: 'cccccccc/simulate',
    values: { burst_margin: 2.6 },
    shapes: [shapeKey('v4')],
  },
  { id: 'E4', stepId: 'eeeeeeee/simulate', values: { burst_margin: 9 }, shapes: [] },
];

const DATA: SketchData = {
  title: 'Rocket',
  description: '',
  limits: {},
  no_proofs: 'nothing about the whole matters here',
  slots: [
    {
      id: 'tank',
      name: 'Tank',
      h: 500,
      max_mass_g: 2000,
      builder: 'Ada',
      proofs: [BURST],
      bought: false,
    },
    { id: 'engine', name: 'Engine', h: 200, max_mass_g: 1500, builder: 'Ben', ...FIT },
    { id: 'fin', name: 'Fin', h: 100, max_mass_g: 500, builder: 'Cem', ...FIT },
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

/** The slots of every run in which parts were tried. */
const benched: string[][] = [];
/** The fake bench tries parts too: a file that says "big" sticks out, one that says "clash" hits another. */
const runner = {
  async run(req: RunRequest): Promise<RunResult> {
    const read = (name: string) =>
      readFileSync(req.inputs?.find((i) => i.name === name)?.hostPath ?? '', 'utf8');
    const data = JSON.parse(read('sketch.json')) as SketchData;
    const job = JSON.parse(read('job.json')) as {
      real: Record<string, string>;
      fit: string[];
      draw: string;
      place?: Record<string, object>;
      hold?: string[];
    };
    benched.push(job.fit);
    const fits = Object.fromEntries(
      job.fit.map((slot) => {
        const h = Number(data.slots.find((s) => s.id === slot)?.h);
        const ok = !read(job.real[slot] ?? '').includes('big') && h >= 100;
        const inside = { id: 'inside', title: 'It stays in its space', ok };
        const detail = ok
          ? 'Nothing sticks out. It is smaller than its space: 9 of 10 mm along x.'
          : 'It sticks out by 3.0 mm.';
        return [slot, { ok, mass_g: 90, checks: [{ ...inside, detail }] }];
      }),
    );
    const draw =
      job.draw === 'always' ||
      (job.draw === 'fitting' &&
        Object.entries(fits).some(([slot, x]) => x.ok && !job.hold?.includes(slot)));
    const clash = Object.values(job.real).some((f) => read(f).includes('clash'));
    const summary = summaryOf(data);
    if (clash) summary.failed.push({ title: 'Nothing overlaps', detail: 'Two parts do.' });
    const dir = await mkdtemp(join(tmpdir(), 'fake-sketch-'));
    const refused = data.slots.find((s) => s.refuse);
    const names =
      refused || !draw ? [] : ['scene.json', 'checks.json', 'model.glb', 'model.step', 'x.txt'];
    for (const slot of Object.keys(job.place ?? {})) names.push(`placed-${slot}.step`);
    if (job.draw === 'package')
      names.push('buildplan.pdf', 'parts-list.csv', 'parts.zip', 'model.step');
    const pack = {
      sheets: 9,
      steps: 3,
      kinds: 3,
      parts: 3,
      mass_g: 270,
      checks_passed: 40,
      failed: [],
    };
    for (const n of names)
      await writeFile(
        join(dir, n),
        n.startsWith('placed-')
          ? `moved by ${JSON.stringify(job.place)}`
          : n === 'scene.json'
            ? JSON.stringify({
                sketch: {
                  slots: data.slots.map((s) => ({
                    id: s.id,
                    builder: s.builder,
                    state: s.id in job.real ? 'real' : 'sketch',
                  })),
                },
              })
            : `{"${n}": ${data.slots.length}}`,
      );
    return {
      status: refused ? 'failed' : 'succeeded',
      stdout: JSON.stringify(
        refused
          ? { error: 'Slot "Fin" needs a shape.' }
          : {
              fits,
              ...(draw ? { summary } : {}),
              ...(job.draw === 'package' ? { package: pack } : {}),
            },
      ),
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
    expect(d.slots[0]).toEqual({
      id: 'tank',
      name: 'Tank',
      h: 500,
      max_mass_g: 1900,
      proofs: [BURST],
      bought: false,
    });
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

  it('asks again when a checklist is loosened', () => {
    const was = { data: DATA, summary: summaryOf(DATA) };
    const data = changed(DATA, { slots: [{ id: 'tank', proofs: [{ ...BURST, min: 1.1 }] }] });
    expect(bigChange(was, { data, summary: summaryOf(data) })).toEqual([
      'another checklist for Tank',
    ]);
    // Nor is one written without the person seeing it.
    const bare = changed(DATA, { slots: [{ id: 'fin', fit_only: null }] });
    expect(bigChange({ data: bare, summary: summaryOf(bare) }, was)).toEqual([
      'another checklist for Fin',
    ]);
  });

  it('reads a checklist, and refuses one nobody could check', () => {
    expect(proofsOf({ proofs: [BURST] })).toEqual([BURST]);
    expect(hasList({ proofs: [] })).toBe(false);
    expect(hasList(FIT)).toBe(true);
    expect(proofsOf({ proofs: [{ id: 'x', what: 'is good', field: 'f' }] })).toContain('x:');
    expect(proofsOf({ proofs: [BURST, BURST] })).toContain('same id');
  });

  it('counts only a checked run, that reaches the value, and was made for this very shape', () => {
    const judge = (task: string, part = 'v2') =>
      judgeProofs([BURST], { burst: task }, EVIDENCE, shapeKey(part))[0];
    expect(judge('aaaaaaaa')).toMatchObject({ ok: true, task: 'aaaaaaaa' });
    expect(judge('bbbbbbbb', 'big v1')).toMatchObject({ ok: false });
    expect(judge('bbbbbbbb', 'big v1')?.detail).toContain('1.4');
    expect(judge('dddddddd')?.detail).toContain('not a checked result');
    expect(judge('')?.detail).toContain('No run named');
    expect(judge('aaaaaaaa', 'v3')?.detail).toContain('another shape');
    expect(judge('aaaaaaaa', ' v2\r\n')?.ok).toBe(true);
    // The best number of all, but only typed in.
    expect(judge('eeeeeeee')?.detail).toContain('never had a part in it');
    const typed = (why: string) =>
      judgeProofs(
        [BURST],
        { burst: 'ffffffff' },
        [
          { id: 'E5', stepId: 'ffffffff/simulate', values: {}, shapes: [shapeKey('v2')] },
          {
            id: 'E6',
            stepId: 'ffffffff/part',
            values: {},
            shapes: [shapeKey('v2')],
            typed: { burst_margin: why },
          },
        ],
        shapeKey('v2'),
      )[0];
    expect(typed('')).toMatchObject({ ok: false });
    expect(typed('')?.detail).toContain('typed in');
    expect(typed('ValueError: x')?.detail).toContain('ValueError: x');
  });

  it('says why a named run counts for nothing', () => {
    const why = refusedWhy({
      status: 'completed',
      state: { verification: [{ status: 'failed', detail: 'reactions do not balance' }] },
    });
    const run = { id: 'P1', stepId: 'cccccccc/refused', values: {}, shapes: [], refused: why };
    const got = judgeProofs([BURST], { burst: 'cccccccc' }, [run], shapeKey('v2'))[0];
    expect(got).toMatchObject({ ok: false, task: 'cccccccc' });
    expect(got?.detail).toContain('reactions do not balance');
    expect(refusedWhy({ status: 'running' })).toContain('not finished yet');
    expect(
      refusedWhy({
        status: 'failed',
        state: { stepResults: [{ status: 'failed', detail: 'no face matches' }] },
      }),
    ).toContain('no face matches');
    expect(refusedWhy(undefined)).toContain('not a run of this chat');
  });

  it('refuses a proof computed in another material, or on one of several solids', () => {
    const run = [{ id: 'B1', stepId: 'aaaaaaaa/simulate', values: { mass_kg: 0.27 }, shapes: [] }];
    const ok = [{ id: 'proof_x', title: 'x', ok: true, detail: '', task: 'aaaaaaaa' }];
    expect(judgeMass(ok, run, 268)[0]?.ok).toBe(true);
    expect(judgeMass(ok, run, 780)[0]).toMatchObject({ ok: false });
    expect(judgeMass(ok, [], 780)[0]?.ok).toBe(true);
  });

  it('gives a builder its slot with both ends of every interface', () => {
    const said = profile(DATA, 'engine', {
      engine: [{ id: 'thrust', holes: [[35, 0, 200]], along: [0, 0, 1] }],
    });
    expect(said).toContain("In your part's own frame: a hole for M5 at [35,0,200] along [0,0,1]");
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
      'prove_sketch',
      'submit_part',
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
  let pool: pg.Pool;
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
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    (board as unknown as { deps: { runner: unknown } }).deps.runner = runner;
    app = buildApp(config, rt);
    const lead = (await app.inject({ url: '/api/bots' })).json<BotView[]>().find((b) => b.isMain);
    const chat = await app.inject({ url: `/api/bots/${lead?.id}/chat` });
    chatId = chat.json<ChatState>().id;
  }, 60_000);
  afterAll(async () => {
    await app.close();
    await pool.end();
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
    const scene = await get('1/scene.json');
    expect(scene.json<{ sketch: { slots: unknown[] } }>().sketch.slots).toHaveLength(3);
    // The same version is drawn again when a part goes in: it is asked for each time.
    expect(scene.headers['cache-control']).toContain('no-cache');
    const again = await app.inject({
      url: `/api/chats/${chatId}/sketch/1/scene.json`,
      headers: { 'if-none-match': String(scene.headers.etag) },
    });
    expect(again.statusCode).toBe(304);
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
      part: async (from) => Buffer.from(from.file ?? ''),
      evidence: async () => EVIDENCE,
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

  it('is drawn first when the research is there, and changed any time', async () => {
    const other = '00000000-0000-4000-8000-000000000001';
    const draw = async (chat: string, state: ResearchState) =>
      (
        await sketchTool(
          board,
          { ...ctx('Reality'), chatId: chat, research: async () => state },
          'write_sketch',
          { slots: [], why: 'x' },
        )
      )?.text ?? '';
    expect(await draw(other, 'none')).toContain('Research first');
    expect(await draw(other, 'open')).toContain('still under way');
    // It got past the research, and failed on what it drew.
    for (const s of ['done', 'failed', 'declined'] as const)
      expect(await draw(other, s)).toContain('Not drawn');
    expect(await draw(chatId, 'none')).not.toContain('Research first');
  });

  it('tells the 3D view when to load again, at an address that stays', async () => {
    const get = () => app.inject({ url: `/api/chats/${chatId}/sketch/latest/live.json` });
    const news: string[] = [];
    const heard = board.onChange;
    board.onChange = (_, n) => void news.push(n);
    const before = (await get()).json<SketchLive>();
    expect(before).toMatchObject({ format: 'provebench.live/1', sketch: { real: 0, of: 3 } });
    expect(before.events.map((e) => e.text)).toContain('Version 2 is approved');
    await sketchTool(board, ctx('Reality'), 'write_sketch', {
      slots: [{ id: 'fin', job: 'keeps it straight' }],
      why: 'said what it is for',
    });
    board.onChange = heard;
    const after = (await get()).json<SketchLive>();
    expect(news).toEqual(['drawn']);
    expect(after.rev).toBeGreaterThan(before.rev);
    expect(after.sketch.version).toBe(before.sketch.version + 1);
    expect(after.events.at(-1)?.text).toContain('said what it is for');
    const scene = await app.inject({ url: `/api/chats/${chatId}/sketch/latest/scene.json` });
    expect(scene.statusCode).toBe(200);
    expect((await board.bundle(chatId))?.title).toBe('Rocket');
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

  const slots = async () => {
    const { version } = await state();
    const res = await app.inject({ url: `/api/chats/${chatId}/sketch/${version}/scene.json` });
    const all = res.json<{
      sketch: { slots: { id: string; state: string; progress?: Record<string, unknown> }[] };
    }>().sketch.slots;
    return Object.fromEntries(all.map((s) => [s.id, s]));
  };
  const hand = (
    bot: string,
    slot: string,
    file: string,
    task = '',
    told: string[] = [],
    place?: object,
  ) =>
    sketchTool(board, ctx(bot, told), 'submit_part', {
      slot,
      file,
      place,
      proofs: task ? [{ id: 'burst', task }] : [],
    });

  it('sends back a part that is not proven or does not fit, and says all of it at once', async () => {
    expect((await slots()).tank).toMatchObject({ state: 'working' });
    expect((await hand('Ben', 'tank', 'v0', 'aaaaaaaa'))?.text).toContain("Ada's");
    const out = await hand('Ada', 'tank', 'big v1', 'bbbbbbbb');
    expect(out?.isError).toBe(true);
    expect(out?.text).toContain('0 of 2 checks passed');
    expect(out?.text).toContain('burst_margin is 1.4');
    expect(out?.text).toContain('sticks out by 3.0 mm');
    expect((await slots()).tank).toMatchObject({
      state: 'working',
      progress: { passed: 0, total: 2, version: 1, status: 'rejected' },
    });
    expect((await state()).real).toBe(0);
  });

  it('puts the part in when everything passes', async () => {
    const told: string[] = [];
    const out = await hand('Ada', 'tank', 'v2', 'aaaaaaaa', told);
    expect(out?.isError).toBeUndefined();
    expect(told[0]).toContain('1 of 3 parts are real now. It is smaller than its space: 9 of 10');
    expect((await slots()).tank).toMatchObject({
      state: 'real',
      progress: { passed: 2, total: 2 },
    });
    expect(await state()).toMatchObject({ real: 1, toBuild: 3 });
    expect((await hand('Ada', 'tank', 'v2', 'aaaaaaaa'))?.text).toContain('already');
  });

  it('tries many parts in one run, and one that fails keeps no other out', async () => {
    const told: string[] = [];
    const own = { slots: ['engine', 'fin'].map((id) => ({ id, builder: 'Ben' })), why: 'both his' };
    await sketchTool(board, ctx('Reality'), 'write_sketch', own);
    benched.length = 0;
    const all = (parts: object[]) => sketchTool(board, ctx('Ben', told), 'submit_part', { parts });
    const out = await all([
      { slot: 'engine', file: 'big engine' },
      { slot: 'fin', file: 'fin v1' },
      { slot: 'tank', file: 'v2' },
      { slot: 'fin', file: 'fin v2' },
      { slot: 'engine' },
    ]);
    expect(benched).toEqual([['engine', 'fin']]);
    expect(out?.isError).toBeUndefined();
    expect(out?.text).toContain('2 of 3 parts are real');
    expect(out?.text).toContain('Engine is not built in');
    expect(out?.text).toContain("Ada's");
    expect(out?.text).toContain('named twice');
    expect(out?.text).toContain('Name the STEP file');
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('Ben built the real Fin');
    expect((await slots()).fin?.state).toBe('real');
    // Two that hit something: one after the other shows which, and the good one stays.
    benched.length = 0;
    const two = await all([
      { slot: 'engine', file: 'clash' },
      { slot: 'fin', file: 'fin v3' },
    ]);
    expect(benched).toEqual([['engine', 'fin'], ['engine'], ['fin']]);
    expect(two?.text).toContain('Two parts do.');
    expect(two?.text).toContain('It is in.');
    const parts = await board.parts(chatId);
    expect(parts.get('fin')).toMatchObject({ n: 2, status: 'fitted' });
    expect(parts.get('engine')).toMatchObject({ n: 2, status: 'rejected' });
    // As it was, for what comes next.
    await pool.query("DELETE FROM sketch_parts WHERE chat_id = $1 AND slot <> 'tank'", [chatId]);
    await sketchTool(board, ctx('Reality'), 'write_sketch', {
      slots: [{ id: 'fin', builder: 'Cem' }],
      why: 'back to Cem',
    });
  });

  it('keeps the good part when a new one fails, and does not take an old run for a new shape', async () => {
    const out = await hand('Ada', 'tank', 'v3', 'aaaaaaaa');
    expect(out?.text).toContain('another shape');
    expect((await slots()).tank?.state).toBe('real');
    expect((await state()).real).toBe(1);
  });

  it('sends back a part that hits a real neighbour, and calls the lead after three tries', async () => {
    const told: string[] = [];
    for (const k of [1, 2]) await hand('Ben', 'engine', `clash ${k}`, '', told);
    expect(told).toEqual([]);
    const third = await hand('Ben', 'engine', 'clash 3', '', told);
    expect(third?.text).toContain('Two parts do.');
    expect(third?.handoff).toEqual(['reality']);
    expect(told[0]).toContain('went back 3 times in a row. @Reality');
    expect((await slots()).engine?.state).toBe('working');
  });

  it('leaves a real part in when the lead sends its slot again as it was', async () => {
    await sketchTool(board, ctx('Reality'), 'write_sketch', {
      slots: [
        { id: 'tank', proofs: [Object.fromEntries(Object.entries(BURST).reverse())] },
        { id: 'fin', max_mass_g: 445 },
      ],
      why: 'the fin only',
    });
    expect(await state()).toMatchObject({ status: 'approved', real: 1 });
  });

  it('takes a real part out when its slot changes, once that change is approved', async () => {
    const lead = ctx('Reality');
    await sketchTool(board, lead, 'write_sketch', {
      slots: [{ id: 'tank', proofs: [{ ...BURST, min: 2.5 }] }],
      why: 'more margin',
    });
    // Another change before the approval does not make the first one forgotten.
    await sketchTool(board, lead, 'write_sketch', {
      slots: [{ id: 'fin', max_mass_g: 440 }],
      why: 'lighter',
    });
    expect((await state()).real).toBe(1);
    const told: string[] = [];
    await sketchTool(board, { ...ctx('Reality', told), away: true }, 'propose_sketch', {
      note: 'x',
    });
    expect(told[0]).toContain(
      'The real Tank came out of the sketch again: it has another checklist',
    );
    expect(told[0]).toContain('@Ada');
    expect((await slots()).tank).toMatchObject({
      state: 'working',
      progress: { status: 'outdated' },
    });
    expect((await state()).real).toBe(0);
    // Drawn about another origin: judged as it was handed in, kept where it belongs.
    expect((await hand('Ada', 'tank', 'v4', 'cccccccc', [], { by: 1 }))?.text).toContain(
      'place is',
    );
    const at = { at: [-125, 115, 0] };
    expect((await hand('Ada', 'tank', 'v4', 'cccccccc', [], at))?.isError).toBeUndefined();
    const { n } = (await board.parts(chatId)).get('tank')!;
    const kept = join((board as never as { deps: { dir: string } }).deps.dir, chatId, 'parts/tank');
    expect(readFileSync(join(kept, `${n}.step`), 'utf8')).toContain('[-125,115,0]');
    expect((await state()).real).toBe(1);
  });

  it('takes a part from a lab task of the room, and no word of a run that nothing checked', async () => {
    const id = 'dddddddd-1111-4111-8111-111111111111';
    await pool.query("INSERT INTO tasks (id, request, status) VALUES ($1, 'tank', 'completed')", [
      id,
    ]);
    await pool.query(
      `INSERT INTO task_files (id, task_id, step_id, name, media_type, size_bytes, sha256)
       VALUES ('f-tank', $1, 'simulate', 'model.step', 'model/step', 2, 'tank-sha')`,
      [id],
    );
    await mkdir(join(dir, 'files'), { recursive: true });
    await writeFile(join(dir, 'files', 'tank-sha'), 'v9');
    let checks = 0;
    vi.spyOn(rt.missions, 'evidence').mockImplementation(async () => ({
      evidence: [{ id: 'B1', stepId: 'dddddddd/simulate', values: { burst_margin: 3 } }],
      tasks: [{ id, request: 'tank', status: 'completed', passed: checks, checks, trusted: true }],
    }));
    const part = (task: string, run = 'dddddddd') =>
      use('submit_part', { slot: 'tank', task, proofs: [{ id: 'burst', task: run }] });
    await say('Hand in the tank', part('eeeeeeee'), part('dddddddd'));
    expect(model.seen).toContain('there is no lab task \\"eeeeeeee\\"');
    expect(model.seen).toContain('Run dddddddd does not count: nothing checked it');
    checks = 2;
    await say('Again', part('dddddddd'));
    expect(model.seen).toContain('It is in. All 2 checks passed');
    vi.restoreAllMocks();
  });

  it('counts a contract as met when every slot of the bot holds its real part', async () => {
    const met = (name: string) =>
      rt.team.precheck(
        { chatId, check: { type: 'part' } } as unknown as Contract,
        { id: name, name } as unknown as BotView,
      );
    expect([await met('Ada'), await met('Ben'), await met('Nobody')]).toEqual([true, false, false]);
  });

  it('hands the person the package to build it from when the last part goes in', async () => {
    model.next = [];
    expect((await board.package(chatId)) as { error: string }).toEqual({
      error: 'Not all of it is real yet: Engine, Fin.',
    });
    const told: string[] = [];
    const made: string[][] = [];
    const deliver = async (x: { files: { name: string; path: string }[] }) => {
      made.push(x.files.map((f) => f.name));
      expect(readFileSync(x.files[0]?.path ?? '', 'utf8')).toContain('buildplan.pdf');
    };
    const put = (bot: string, slot: string) =>
      sketchTool(board, { ...ctx(bot, told), deliver }, 'submit_part', {
        slot,
        file: `${slot} v1`,
        proofs: [],
      });
    expect((await put('Ben', 'engine'))?.handoff).toBeUndefined();
    expect(made).toEqual([]);
    const last = await put('Cem', 'fin');
    expect(last?.handoff).toEqual(['reality']);
    expect(made).toEqual([['buildplan.pdf', 'parts-list.csv', 'model.step', 'parts.zip']]);
    expect(told.at(-1)).toContain('All of it is real. The build package is in the chat');
    expect(told.at(-1)).toContain('3 assembly steps');
    expect(told.at(-1)).toContain('@Reality');
    // The lead makes it again after a change; nobody else does.
    expect((await sketchTool(board, ctx('Ada'), 'build_package', {}))?.isError).toBe(true);
    await say('Make the build plan again', use('build_package', {}));
    const files = (await app.inject({ url: `/api/chats/${chatId}` }))
      .json<ChatState>()
      .messages.flatMap((m) => (m.card?.kind === 'file' ? [m.card] : []));
    expect(files.map((f) => f.name)).toEqual(made[0]);
    expect(files[0]?.note).toContain('3 assembly steps');
  });

  it('is not proposed while a slot does not say what its part has to prove', async () => {
    const lead = ctx('Reality');
    await sketchTool(board, lead, 'write_sketch', {
      slots: [{ id: 'eye', name: 'Eye', h: 100, max_mass_g: 10 }],
      why: 'an eye',
    });
    const out = await sketchTool(board, lead, 'propose_sketch', { note: 'x' });
    expect(out?.isError).toBe(true);
    expect(out?.text).toContain('eye');
  });

  it('is not proposed while sizes of a bought part are guessed', async () => {
    const lead = { ...ctx('Reality'), reads: async () => null };
    const out = await sketchTool(board, lead, 'propose_sketch', { note: 'x' });
    expect(out?.isError).toBe(true);
    const drawn = await sketchTool(board, lead, 'write_sketch', {
      slots: [
        { id: 'eye', bought: { product: 'Eye M4', source: 'https://a.example/', size: '10 mm' } },
      ],
      why: 'bought',
    });
    expect(drawn?.text).toContain('nobody has read https://a.example/ yet');
    await sketchTool(board, lead, 'write_sketch', {
      slots: [{ id: 'eye', bought: false }],
      why: 'made',
    });
  });

  it('is not built to before the whole is proven, on this version and with the real masses', async () => {
    const lead = { ...ctx('Reality'), away: true };
    const flies = { id: 'flies', what: 'flies straight', field: 'stability_cal', min: 1.3 };
    const drawn = await sketchTool(board, lead, 'write_sketch', {
      slots: [{ id: 'eye', fit_only: 'carries nothing at all' }],
      proofs: [flies],
      why: 'has to fly straight',
    });
    expect(drawn?.text).toContain('not proven as a whole');
    expect((await sketchTool(board, lead, 'propose_sketch', { note: 'x' }))?.isError).toBe(true);

    let run: { form: string; key: string };
    let cal = 0.018;
    const prove = async (bot = 'Reality') =>
      sketchTool(
        board,
        {
          ...ctx(bot),
          evidence: async () => [
            {
              id: 'P1',
              stepId: 'ffffffff/part',
              values: { stability_cal: cal },
              shapes: [run.form, run.key],
            },
          ],
        },
        'prove_sketch',
        { proofs: [{ id: 'flies', task: 'ffffffff' }] },
      );
    run = (await board.numbers(chatId))!;
    // Reckoned right, and still an unstable rocket.
    expect((await prove())?.text).toContain('stability_cal is 0.018, needed ≥ 1.3');
    expect((await sketchTool(board, lead, 'propose_sketch', { note: 'x' }))?.isError).toBe(true);
    cal = 1.6;
    expect((await prove())?.isError).toBeUndefined();
    expect((await sketchTool(board, lead, 'propose_sketch', { note: 'x' }))?.isError).toBe(
      undefined,
    );
    expect((await state()).status).toBe('approved');

    // Another word for a part changes nothing; another fin does, whatever the old run said.
    await sketchTool(board, lead, 'write_sketch', {
      slots: [{ id: 'eye', name: 'Line eye' }],
      why: 'name',
    });
    expect((await board.latest(chatId))?.proven).toBe(true);
    await sketchTool(board, lead, 'write_sketch', {
      slots: [{ id: 'fin', max_mass_g: 441 }],
      why: 'heavier fin',
    });
    expect((await state()).status).toBe('approved');
    const eye = () =>
      sketchTool(board, ctx('Reality'), 'submit_part', { slot: 'eye', file: 'eye v1', proofs: [] });
    expect((await eye())?.text).toContain('not proven as a whole');
    expect((await prove())?.text).toContain('another version of the sketch');
    run = (await board.numbers(chatId))!;
    expect((await prove('Ada'))?.isError).toBeUndefined();
    expect((await eye())?.isError).toBeUndefined();

    // All real: the true masses count before the plan is handed over.
    expect(((await board.package(chatId)) as { error: string }).error).toContain('true masses');
    run = (await board.numbers(chatId))!;
    await prove();
    expect(await board.package(chatId)).toMatchObject({ sheets: 9 });
  });

  it('takes a part out whose slot has another shape now, though it would still lie inside', async () => {
    const lead = { ...ctx('Reality'), away: true };
    const told: string[] = [];
    await sketchTool(board, { ...lead, tell: async (t) => void told.push(t) }, 'write_sketch', {
      slots: [{ id: 'fin', shape: { type: 'box', size: [90, 5, 140] } }],
      why: 'wider fins',
    });
    expect(told[0]).toContain(
      'The real Fin came out of the sketch again: its slot has another shape',
    );
  });
});
