import Fastify from 'fastify';
import pg from 'pg';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate.ts';
import { registerLabExperimentRoutes } from '../src/lab/experiment.ts';
import { evaluate } from '../src/lab/formula.ts';
import { Need } from '../src/lab/opinions.ts';
import { QuestionModel } from '../src/lab/question-model.ts';
import { itemsOf, QuestionDesk, settle, Draft } from '../src/lab/question.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

describe('formulas are worked out here', () => {
  it('reads arithmetic as it stands on paper', () => {
    expect(evaluate('1 + 2*3^2', {})).toBe(19);
    expect(evaluate('-x^2', { x: 3 })).toBe(-9);
    expect(evaluate('2^3^2', {})).toBe(512);
    expect(evaluate('2^-1', {})).toBe(0.5);
    expect(evaluate('1.5e-3*k / (a - b)', { k: 2, a: 5, b: 3 })).toBeCloseTo(1.5e-3);
    expect(evaluate('sqrt(max(4, 9)) + ln(exp(2)) + cos(pi)', {})).toBeCloseTo(4);
  });

  it('reaches nothing but the inputs, and says what is wrong', () => {
    for (const bad of [
      'process.exit()',
      'constructor',
      'x.y',
      '(1',
      '1 2',
      '',
      '1/0',
      'toString(1)',
      '__proto__',
      `${'('.repeat(500)}1${')'.repeat(500)}`,
    ])
      expect(() => evaluate(bad, { x: 1 }), bad).toThrow();
  });
});

const QUESTION = 'Which pendulum swings slowest?';
const DRAFT: Draft = {
  verdict: 'ready',
  why: '',
  same_as: '',
  title: 'How long a pendulum takes',
  field: 'mechanics',
  about: 'The time of one full swing, without air.',
  quantity: 'period_s',
  unit: 's',
  asks: 'the time of one full small swing of a point mass on a massless rod, without friction',
  measures: 'time of one swing',
  best: 'max',
  hypothesis: 'Four times the length takes twice as long',
  variant_label: 'pendulum',
  inputs: [
    { key: 'length_m', label: 'length', type: 'number', unit: 'm', meaning: 'pivot to mass' },
    { key: 'g_m_s2', label: 'gravity', type: 'number', unit: 'm/s²', meaning: 'free fall' },
  ],
  variants: [
    { name: 'short', values: ['1', '9.81'] },
    { name: 'long', values: ['4', '9.81'] },
  ],
  formula: {
    expression: '2*pi*sqrt(length_m/g_m_s2)',
    source: 'Huygens, Horologium Oscillatorium',
    assumptions: 'small swings',
    covers_variants: true,
    off_pct: 1,
  },
  proofs: ['0.5', '2', '9'].map((l) => ({
    name: `${l} m`,
    values: [l, '9.81'],
    measured: false,
    // What a model says the answer is, is not looked at.
    expect: 12345,
    source: '',
    url: '',
    quote: '',
  })),
  tolerance_pct: 2,
};
const noPage = async () => {
  throw new Error('nothing is read');
};
const why = async (over: Partial<Draft>, page: (u: string) => Promise<string> = noPage) => {
  const got = await settle(QUESTION, { ...DRAFT, ...over }, [], page);
  return 'why' in got ? got.why.join('\n') : JSON.stringify(got);
};

describe('a question becomes an experiment', () => {
  it('works the known answers out itself and names the quantity for what it stands for', async () => {
    const got = await settle(QUESTION, DRAFT, [], noPage);
    if (!('plan' in got)) throw new Error(JSON.stringify(got));
    const { plan } = got;
    expect(plan.need.proofs.map((p) => p.expect)[1]).toBeCloseTo(2 * Math.PI * Math.sqrt(2 / 9.81));
    expect(plan.need.quantity).toMatch(/^period_s__[0-9a-f]{6}$/);
    expect(Need.safeParse(plan.need).success).toBe(true);
    const other = await settle(
      QUESTION,
      { ...DRAFT, asks: `${DRAFT.asks}, on the moon` },
      [],
      noPage,
    );
    expect('plan' in other && other.plan.need.quantity).not.toBe(plan.need.quantity);
    expect(itemsOf(plan, [{ name: 'a', length_m: '1', g_m_s2: 9.81 }])).toMatchObject({
      rows: [
        { name: 'a', params: { length_m: 1, g_m_s2: 9.81 }, theory: expect.closeTo(2.006, 3) },
      ],
    });
    expect(itemsOf(plan, [{ name: 'a', length_m: 1, g_m_s2: null }])).toMatchObject({
      error: expect.stringContaining('gravity'),
    });
    expect(itemsOf(plan, [{ name: 'a', length_m: 1, g_m_s2: 0 }])).toHaveProperty('error');
  });

  it('reads the same plan however a bot writes it down', async () => {
    const loose = {
      title: DRAFT.title,
      about: 'long '.repeat(300),
      quantity: DRAFT.quantity,
      unit: 's',
      asks: DRAFT.asks,
      measures: DRAFT.measures,
      best: 'max',
      hypothesis: DRAFT.hypothesis,
      variant_label: 'pendulum',
      inputs: DRAFT.inputs.map(({ key, unit, meaning }) => ({ key, unit, meaning })),
      variants: [
        { name: 'short', values: [1, 9.81] },
        { name: 'long', g_m_s2: 9.81, length_m: 4 },
      ],
      formula: { ...DRAFT.formula, off_pct: '1' },
      proofs: [0.5, 2, 9].map((l) => ({
        name: `${l} m`,
        values: { g_m_s2: 9.81, length_m: l },
      })),
      tolerance_pct: '2',
    };
    const [a, b] = await Promise.all([DRAFT, loose].map((d) => settle(QUESTION, d, [], noPage)));
    if (!a || !b || !('plan' in a) || !('plan' in b)) throw new Error(JSON.stringify([a, b]));
    expect(b.plan.variants).toEqual(a.plan.variants);
    expect(b.plan.need).toEqual(a.plan.need);
    // A value that is missing is asked for, never filled in.
    const gap = { ...loose, variants: [{ name: 'x', values: { length_m: 4 } }] };
    expect(JSON.stringify(await settle(QUESTION, gap, [], noPage))).toContain('variants[0].values');
    const none = { ...loose, asks: undefined, quantity: null };
    expect(JSON.stringify(await settle(QUESTION, none, [], noPage))).toContain('asks: missing');
  });

  it('refuses an exam that proves nothing', async () => {
    expect(await why({ proofs: DRAFT.proofs.slice(0, 2) })).toContain('at least 3');
    const same = { ...DRAFT.proofs[0]!, values: ['4', '9.81'] };
    expect(await why({ proofs: [same, ...DRAFT.proofs.slice(1)] })).toContain('its own exam');
    const near = ['2', '2.01', '2.02'].map((l) => ({ ...DRAFT.proofs[0]!, values: [l, '9.81'] }));
    expect(await why({ proofs: near })).toContain('too close together');
    expect(await why({ tolerance_pct: 40 })).toContain('tolerance_pct');
    expect(await why({ formula: { ...DRAFT.formula, expression: 'length_m*c' } })).toContain(
      '"c" is not one of the inputs',
    );
    expect(await why({ formula: { ...DRAFT.formula, expression: '' } })).toContain(
      'neither a formula nor a measurement',
    );
    expect(await why({ formula: { ...DRAFT.formula, source: '' } })).toContain('its source');
    expect(await why({ variants: [{ name: 'x', values: ['1'] }] })).toContain('1 values for 2');
  });

  it('believes a measured answer only when the page says it', async () => {
    const measured = [
      { l: '0.5', t: 1.42 },
      { l: '2', t: 2.84 },
      { l: '9', t: 6.02 },
    ].map(({ l, t }) => ({
      ...DRAFT.proofs[0]!,
      name: l,
      values: [l, '9.81'],
      measured: true,
      expect: t,
      source: 'A. Clock, 1901',
      url: 'https://example.org/swings',
      quote: `with ${l} m of thread it took ${t} s`,
    }));
    const page = async () => measured.map((m) => `Then, ${m.quote}.`).join('\n');
    const formula = { ...DRAFT.formula, expression: '' };
    expect(await why({ proofs: measured, formula }, page)).toContain('A. Clock, 1901, https://');
    expect(await why({ proofs: measured, formula }, async () => 'Something else.')).toContain(
      'does not stand on',
    );
    const wrong = measured.map((m) => ({ ...m, expect: m.expect + 1 }));
    expect(await why({ proofs: wrong, formula }, page)).toContain('does not stand in the quote');
    expect(await why({ proofs: measured, formula })).toContain('could not be read');
  });

  it('takes over the exam of a quantity the bench already knows', async () => {
    const got = await settle(QUESTION, DRAFT, [], noPage);
    if (!('plan' in got)) throw new Error('no plan');
    const known = got.plan.need;
    const again = { ...DRAFT, same_as: known.quantity, proofs: [], tolerance_pct: 0 };
    const reused = await settle('And on Mars?', again, [known], noPage);
    expect('plan' in reused && reused.plan.need).toEqual(known);
    expect(await settle('x', again, [], noPage)).toHaveProperty('why');
  });
});

describe('the desk', () => {
  let pool: pg.Pool;
  beforeAll(async () => {
    await resetTestDatabase();
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    await migrate(pool);
  });
  afterAll(async () => pool.end());
  beforeEach(async () => {
    await pool.query('TRUNCATE bench_questions');
  });

  it('tells the planner what was wrong until the plan holds, and gives up in words', async () => {
    const told: string[] = [];
    const drafts: unknown[] = [{ ...DRAFT, tolerance_pct: 50 }, DRAFT];
    const model = new QuestionModel({
      call: async (req) => {
        told.push(req.user);
        return { value: drafts.shift() } as never;
      },
    });
    const desk = new QuestionDesk({ pool, readPage: noPage, planner: model });
    const got = await desk.ask(null, QUESTION, []);
    expect(got).toMatchObject({ ok: true, spec: { asked: true, question: QUESTION } });
    expect(told[0]).toContain(QUESTION);
    expect(told[1]).toContain('tolerance_pct: more than 0');
    if (!got.ok) return;
    expect(got.spec.exam).toHaveLength(3);
    expect(got.spec.fields.map((f) => f.key)).toEqual(['name', 'length_m', 'g_m_s2']);
    expect(Object.keys(await desk.specs(null))).toEqual([got.spec.id]);
    expect(await desk.specs('somebody-else')).toEqual({});
    expect(await desk.forget('somebody-else', got.spec.id)).toBe(false);
    expect(await desk.forget(null, got.spec.id)).toBe(true);

    const stubborn = new QuestionDesk({
      pool,
      readPage: noPage,
      planner: { draft: async () => ({ ...DRAFT, proofs: [] }) },
    });
    expect(await stubborn.ask(null, QUESTION, [])).toMatchObject({
      ok: false,
      reason: expect.stringContaining('at least 3'),
    });
    const honest = new QuestionDesk({
      pool,
      readPage: noPage,
      planner: { draft: async () => ({ ...DRAFT, verdict: 'cannot', why: 'Taste is no number.' }) },
    });
    expect(await honest.ask(null, QUESTION, [])).toEqual({
      ok: false,
      reason: 'Taste is no number.',
    });
  });

  it('takes a plan a bot wrote on the same terms, with no model of its own', async () => {
    const desk = new QuestionDesk({ pool, readPage: noPage });
    const bad = await desk.keep('kim', QUESTION, { ...DRAFT, proofs: [] }, []);
    expect(bad).toMatchObject({ ok: false, reason: expect.stringContaining('at least 3') });
    expect(await desk.keep('kim', QUESTION, 'not a plan', [])).toMatchObject({ ok: false });
    const good = await desk.keep('kim', QUESTION, DRAFT, []);
    if (!good.ok) throw new Error(good.reason);
    expect(await desk.needs('kim')).toEqual([good.need]);
    // What a tool schema has to be, or no provider takes the tool at all.
    expect(JSON.stringify(z.toJSONSchema(Draft))).toContain('"type":"object"');
  });

  it('goes from a question through the form to the bench, and says when it is switched off', async () => {
    const dir = await import('node:fs/promises').then((fs) => fs.mkdtemp('lab-question-'));
    const { readFile, rm } = await import('node:fs/promises');
    const sent: unknown[] = [];
    const runner = {
      run: async (req: { code: string; inputs?: { hostPath: string }[] }) => {
        if (req.code.includes('SPECS'))
          return { status: 'succeeded', stdout: '{}', cleanup: async () => undefined } as never;
        sent.push(JSON.parse(await readFile(req.inputs![0]!.hostPath, 'utf8')));
        return {
          status: 'failed',
          stdout: '',
          stderr: '',
          cleanup: async () => undefined,
        } as never;
      },
    };
    const buyer = {
      buying: false,
      voices: async (_o: string | null, _n: Need, items: readonly unknown[]) => ({
        voices: items.map(() => [
          { value: 2, coarse: 2, program: 'A', version: '1', settings: '', cite: 'A' },
        ]),
        gate: [],
        why: '',
      }),
      needs: async () => [],
      list: async () => [],
    };
    const serve = (planner?: { draft: () => Promise<unknown> }) => {
      const app = Fastify();
      const questions = new QuestionDesk({
        pool,
        readPage: noPage,
        ...(planner ? { planner } : {}),
      });
      registerLabExperimentRoutes(app, { runner, dir, buyer, questions });
      return app;
    };
    const post = (app: ReturnType<typeof serve>, url: string, payload: object) =>
      app.inject({ method: 'POST', url, payload });
    try {
      const off = await post(serve(), '/api/lab/questions', { question: QUESTION });
      expect(off.statusCode).toBe(422);
      expect(off.json().message).toContain('switched off');

      const app = serve({ draft: async () => DRAFT });
      const spec = (await post(app, '/api/lab/questions', { question: QUESTION })).json();
      expect((await app.inject('/api/lab/experiments/recipes')).json()).toHaveProperty(spec.id);
      await post(app, '/api/lab/experiments', { recipe: spec.id, variants: spec.suggest });
      expect(sent[0]).toMatchObject({
        recipe: 'asked',
        asked: { measures: 'time of one swing', theory: { off_pct: 1 } },
        variants: [
          { name: 'short', params: { length_m: 1 }, theory: expect.closeTo(2.006, 3) },
          { name: 'long', voices: [{ value: 2 }] },
        ],
      });
      // Nobody hands the bench a plan the desk has not checked.
      const smuggled = { recipe: 'asked', asked: {}, variants: [{ name: 'x' }] };
      expect((await post(app, '/api/lab/experiments', smuggled)).statusCode).toBe(400);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
