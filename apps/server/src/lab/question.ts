import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { RecipeSpec } from '@reality/schemas';
import { z } from 'zod';
import { normalizeForQuote } from '../research/research-step.ts';
import { evaluate } from './formula.ts';
import { problems } from './params.ts';
import { MIN_PROOFS, Need, type Item } from './opinions.ts';

/**
 * Any question, turned into an experiment of its own.
 *
 *   question → what has to be computed → an exam with known answers → programs → verdict
 *
 * The recipes the bench ships are examples. A question none of them fits gets one made for it:
 * somebody (a model a person switched on, or a bot in a chat) says which quantity answers it,
 * from which inputs, for which variants, and on which cases the answer is already known. None of
 * that is believed as it arrives. A known answer from a formula is worked out here, from the
 * formula, never copied down. One from a measurement has to stand in the page it is said to come
 * from, word for word and with the number in it. And a formula that is simply wrong finds itself
 * alone: programs that do real physics will not hit it, so nobody passes and the run says so.
 */

const KEY = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;

/** Lists rather than maps throughout, so any model's structured output can carry it. */
export const Draft = z.object({
  verdict: z
    .enum(['ready', 'cannot'])
    .describe('cannot: no number a free program can compute answers this question.'),
  why: z.string().max(600).describe('For cannot: why, to the person who asked. Else empty.'),
  same_as: z
    .string()
    .max(80)
    .describe(
      'A quantity from <known>, if it is exactly the one needed: its inputs and exam are used as they are. Else empty.',
    ),
  title: z.string().max(120),
  field: z.string().max(60).describe('Field of science, e.g. acoustics.'),
  about: z.string().max(700).describe('What is computed and what it leaves out, in plain words.'),
  quantity: z
    .string()
    .max(40)
    .describe('Short name ending in its unit, letters, digits and _: sound_level_dB.'),
  unit: z.string().max(20),
  asks: z
    .string()
    .max(600)
    .describe('The quantity, defined so exactly that two strangers would compute the same number.'),
  measures: z.string().max(80).describe('The quantity in two to five words.'),
  best: z
    .enum(['max', 'min'])
    .describe('Whether the largest or the smallest is the one looked for.'),
  hypothesis: z.string().max(300).describe('A guess that the numbers could prove wrong.'),
  variant_label: z.string().max(30).describe('What one variant is called: beam, metal, circuit.'),
  inputs: z
    .array(
      z.object({
        key: z.string().max(41).describe('Name ending in its unit: length_mm.'),
        label: z.string().max(60),
        type: z.enum(['number', 'text']),
        unit: z.string().max(20),
        meaning: z.string().max(200),
      }),
    )
    .max(12),
  variants: z
    .array(
      z.object({
        name: z.string().max(60),
        values: z.array(z.string().max(120)).describe('One per input, in the order of inputs.'),
      }),
    )
    .max(6),
  formula: z.object({
    expression: z
      .string()
      .max(600)
      .describe(
        'Closed form over the number inputs giving the quantity in its unit; empty if none.',
      ),
    source: z.string().max(300).describe('Where it is published: author, work, equation.'),
    assumptions: z.string().max(400),
    covers_variants: z.boolean().describe('Whether its assumptions hold for the variants too.'),
    off_pct: z.number().describe('What the assumptions cost, in per cent of the value.'),
  }),
  proofs: z
    .array(
      z.object({
        name: z.string().max(120),
        values: z.array(z.string().max(120)).describe('One per input, in the order of inputs.'),
        measured: z.boolean().describe('false: the formula gives the answer. true: a page does.'),
        expect: z.number().describe('measured: the number in the quote. Else 0.'),
        source: z.string().max(300).describe('measured: who measured it, where published.'),
        url: z.string().max(500).describe('measured: the public page it stands on. Else empty.'),
        quote: z
          .string()
          .max(400)
          .describe('measured: the words of that page with the number in them, copied exactly.'),
      }),
    )
    .max(6),
  tolerance_pct: z.number().describe('How far off a sound program may be on the cases, up to 5.'),
});
export type Draft = z.infer<typeof Draft>;

/** Fields whose end nothing hangs on: a guess, a remark. What defines or proves is never cut. */
const REMARKS: Record<string, number> = {
  why: 600,
  title: 120,
  field: 60,
  about: 700,
  measures: 80,
  hypothesis: 300,
  variant_label: 30,
};

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : {};

/**
 * A draft as a bot writes it, put into the shape it is read in: 200 for "200", values by the name
 * of their input, a field left out that says nothing. No value is made up; what a plan cannot do
 * without is still asked for by name in settle().
 */
export function shaped(said: unknown): unknown {
  if (!said || typeof said !== 'object' || Array.isArray(said)) return said;
  const d = record(said);
  const text = (v: unknown) => (typeof v === 'number' ? String(v) : (v ?? ''));
  const number = (v: unknown) =>
    typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : (v ?? 0);
  const list = (v: unknown) => (Array.isArray(v) ? v : (v ?? []));
  const each = (v: unknown, f: (x: Record<string, unknown>) => unknown) =>
    Array.isArray(v) ? v.map((x) => (x && typeof x === 'object' ? f(record(x)) : x)) : list(v);
  const keys = Array.isArray(d.inputs) ? d.inputs.map((i) => String(record(i).key ?? '')) : [];
  const values = (row: Record<string, unknown>) => {
    const v = row.values ?? (keys.length && keys.every((k) => k in row) ? row : undefined);
    if (Array.isArray(v)) return v.map(text);
    // By name: only when every input is there, or a gap would shift the rest.
    const named = record(v);
    return keys.length && keys.every((k) => k in named) ? keys.map((k) => text(named[k])) : v;
  };
  const formula =
    typeof d.formula === 'string' ? { expression: d.formula } : record(d.formula ?? undefined);
  const out: Record<string, unknown> = {
    ...d,
    verdict: d.verdict ?? 'ready',
    same_as: text(d.same_as),
    quantity: text(d.quantity),
    unit: text(d.unit),
    asks: text(d.asks),
    inputs: each(d.inputs, (i) => ({
      ...i,
      label: text(i.label ?? i.key),
      type: i.type ?? 'number',
      unit: text(i.unit),
      meaning: text(i.meaning),
    })),
    variants: each(d.variants, (v) => ({ ...v, values: values(v) })),
    formula: {
      ...formula,
      expression: text(formula.expression),
      source: text(formula.source),
      assumptions: text(formula.assumptions),
      covers_variants: formula.covers_variants ?? false,
      off_pct: number(formula.off_pct),
    },
    proofs: each(d.proofs, (p) => ({
      ...p,
      values: values(p),
      measured: p.measured ?? false,
      expect: number(p.expect),
      source: text(p.source),
      url: text(p.url),
      quote: text(p.quote),
    })),
    tolerance_pct: number(d.tolerance_pct),
  };
  for (const [k, max] of Object.entries(REMARKS)) {
    const s = text(d[k]);
    out[k] = typeof s === 'string' && s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
  }
  return out;
}

/** A question as it is kept: everything a run needs, checked. */
export interface Plan {
  question: string;
  title: string;
  field: string;
  about: string;
  measures: string;
  best: 'max' | 'min';
  hypothesis: string;
  variant_label: string;
  inputs: { key: string; label: string; type: 'number' | 'text'; unit: string }[];
  variants: ({ name: string } & Item)[];
  need: Need;
  /** The closed form for the variants themselves, when there is one that covers them. */
  theory?: { expression: string; source: string; assumptions: string; off_pct: number };
}

/** Somebody who turns a question into a draft: a model, or a stand-in for one. */
export interface QuestionPlanner {
  draft(
    question: string,
    known: readonly Need[],
    refused: readonly { draft: unknown; why: string }[],
  ): Promise<unknown>;
}

const MAX_DRAFTS = 3;
const MAX_KEPT = 30;
const MAX_TOLERANCE = 5;
export const ASKED = 'q-';

/**
 * A draft as a plan, or every reason it is not one, in words that let whoever wrote it mend it.
 * `readPage` fetches a public page as text; it is asked only for answers said to be measured.
 */
export async function settle(
  question: string,
  said: unknown,
  known: readonly Need[],
  readPage: (url: string) => Promise<string>,
): Promise<{ plan: Plan } | { cannot: string } | { why: string[] }> {
  const parsed = Draft.safeParse(shaped(said));
  if (!parsed.success) return { why: [problems(parsed.error)] };
  const d = parsed.data;
  if (d.verdict === 'cannot') return { cannot: d.why || 'No program here could answer this.' };

  const why: string[] = [];
  const same = d.same_as ? known.find((k) => k.quantity === d.same_as) : undefined;
  if (d.same_as && !same) why.push(`same_as: there is no known quantity ${d.same_as}`);
  const keys = d.inputs.map((i) => i.key);
  if (!keys.length) why.push('inputs: a computation needs at least one');
  for (const k of keys) if (!KEY.test(k)) why.push(`inputs: "${k}" is not a usable name`);
  if (keys.some((k) => k === 'name' || k === 'variant'))
    why.push('inputs: "name" and "variant" are taken');
  if (new Set(keys).size < keys.length) why.push('inputs: every key once');
  if (same && [...keys].sort().join() !== Object.keys(same.inputs).sort().join())
    why.push(`inputs: ${d.same_as} takes exactly ${Object.keys(same.inputs).join(', ')}`);
  for (const [n, v] of Object.entries({
    title: d.title,
    asks: d.asks,
    measures: d.measures,
    hypothesis: d.hypothesis,
    variant_label: d.variant_label,
    unit: d.unit,
  }))
    if (!v.trim() && !(same && (n === 'asks' || n === 'unit'))) why.push(`${n}: missing`);

  const row = (values: string[], where: string): Item | undefined => {
    if (values.length !== d.inputs.length) {
      why.push(`${where}: ${values.length} values for ${d.inputs.length} inputs`);
      return undefined;
    }
    const out: Item = {};
    for (const [n, input] of d.inputs.entries()) {
      const text = (values[n] ?? '').trim();
      const value = input.type === 'number' ? Number(text) : text;
      if (!text || (typeof value === 'number' && !Number.isFinite(value))) {
        why.push(`${where}: "${text}" is no ${input.type} for ${input.key}`);
        return undefined;
      }
      out[input.key] = value;
    }
    return out;
  };

  if (!d.variants.length) why.push('variants: at least one');
  const variants: Plan['variants'] = d.variants.flatMap((v) => {
    const it = row(v.values, `variant ${v.name}`);
    if (!v.name.trim()) why.push('variants: every one needs a name');
    return it ? [{ name: v.name.trim(), ...it }] : [];
  });
  if (new Set(variants.map((v) => v.name)).size < variants.length)
    why.push('variants: every name once');

  const expression = d.formula.expression.trim();
  const work = (it: Item, where: string): number | undefined => {
    try {
      return evaluate(expression, numbersOf(it));
    } catch (e) {
      why.push(`formula on ${where}: ${(e as Error).message}`);
      return undefined;
    }
  };
  if (expression && (!d.formula.source.trim() || !d.formula.assumptions.trim()))
    why.push('formula: it needs its source and its assumptions');

  let need = same;
  if (!same) {
    if (!(d.tolerance_pct > 0 && d.tolerance_pct <= MAX_TOLERANCE))
      why.push(`tolerance_pct: more than 0 and at most ${MAX_TOLERANCE}`);
    if (d.proofs.length < MIN_PROOFS)
      why.push(`proofs: at least ${MIN_PROOFS} cases with a known answer`);
    const proofs: Need['proofs'] = [];
    for (const p of d.proofs) {
      const it = row(p.values, `proof ${p.name}`);
      if (!it) continue;
      if (variants.some((v) => keys.every((k) => v[k] === it[k])))
        why.push(
          `proof ${p.name}: it is one of the variants, so the question would be its own exam`,
        );
      let expect: number | undefined;
      if (p.measured) {
        const no = await missing(p, readPage);
        if (no) why.push(`proof ${p.name}: ${no}`);
        else expect = p.expect;
      } else if (expression) expect = work(it, `proof ${p.name}`);
      else why.push(`proof ${p.name}: neither a formula nor a measurement gives its answer`);
      if (expect === undefined) continue;
      if (expect === 0)
        why.push(`proof ${p.name}: the answer is nought, which nothing can be a per cent off`);
      proofs.push({
        name: p.name.trim() || `case ${proofs.length + 1}`,
        input: it,
        expect,
        tolerance_pct: d.tolerance_pct,
        source: p.measured ? `${p.source.trim()}, ${p.url}` : d.formula.source.trim() || 'unstated',
      });
    }
    if (new Set(proofs.map((p) => JSON.stringify(p.input))).size < proofs.length)
      why.push('proofs: the same case twice');
    const known = proofs.map((p) => Math.abs(p.expect));
    // Cases that all have about the same answer are passed by a program that says one number.
    if (known.length && Math.max(...known) < 1.2 * Math.min(...known))
      why.push('proofs: their answers lie too close together to tell a program from a constant');
    if (!why.length) {
      const body = {
        unit: d.unit.trim(),
        asks: d.asks.trim(),
        inputs: Object.fromEntries(d.inputs.map((i) => [i.key, i.meaning.trim() || i.label])),
        proofs,
      };
      // Two questions may use one word for two things, so the name carries what it stands for.
      const mark = createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 6);
      const made = Need.safeParse({ quantity: `${d.quantity.trim()}__${mark}`, ...body });
      if (made.success) need = made.data;
      else why.push(...made.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
    }
  }

  const covers = Boolean(expression) && d.formula.covers_variants;
  if (covers) {
    if (!(d.formula.off_pct >= 0 && d.formula.off_pct <= 20))
      why.push('formula.off_pct: between 0 and 20, or it does not cover the variants');
    for (const v of variants) work(v, `variant ${v.name}`);
  }
  if (why.length || !need) return { why };
  return {
    plan: {
      question,
      title: d.title.trim(),
      field: d.field.trim() || 'open question',
      about: d.about.trim(),
      measures: d.measures.trim(),
      best: d.best,
      hypothesis: d.hypothesis.trim(),
      variant_label: d.variant_label.trim(),
      inputs: d.inputs.map(({ key, label, type, unit }) => ({
        key,
        label: label || key,
        type,
        unit,
      })),
      variants,
      need,
      ...(covers
        ? {
            theory: {
              expression,
              source: d.formula.source.trim(),
              assumptions: d.formula.assumptions.trim(),
              off_pct: d.formula.off_pct,
            },
          }
        : {}),
    },
  };
}

const numbersOf = (it: Item): Record<string, number> =>
  Object.fromEntries(
    Object.entries(it).filter((e): e is [string, number] => typeof e[1] === 'number'),
  );

/** Why a measured answer is not to be found where it is said to stand. Empty when it is. */
async function missing(
  p: Draft['proofs'][number],
  readPage: (url: string) => Promise<string>,
): Promise<string> {
  if (!p.source.trim() || !p.url.trim()) return 'a measured answer needs its source and its page';
  const words = normalizeForQuote(p.quote);
  if (words.split(' ').length < 3) return 'the quote is too short to be found again';
  const numbers = (p.quote.match(/-?\d+(?:[.,]\d+)?(?:[eE][+-]?\d+)?/g) ?? []).map((n) =>
    Number(n.replace(',', '.')),
  );
  if (!numbers.some((n) => Math.abs(n - p.expect) <= 1e-9 * Math.abs(p.expect)))
    return `${p.expect} does not stand in the quote`;
  try {
    const page = normalizeForQuote(await readPage(p.url));
    return ` ${page} `.includes(` ${words} `) ? '' : `the quote does not stand on ${p.url}`;
  } catch (e) {
    return `${p.url} could not be read: ${(e as Error).message}`;
  }
}

/** The numbers of one run on an asked question, or the reason they cannot be used. */
export function itemsOf(
  plan: Plan,
  variants: readonly Record<string, string | number | null>[],
): { rows: { name: string; params: Item; theory?: number }[] } | { error: string } {
  const rows: { name: string; params: Item; theory?: number }[] = [];
  for (const v of variants) {
    const name = String(v.name ?? '').trim();
    if (!name) return { error: 'Every variant needs a name.' };
    if (rows.some((r) => r.name === name))
      return { error: 'Every variant needs a name of its own.' };
    const params: Item = {};
    for (const i of plan.inputs) {
      const text = String(v[i.key] ?? '').trim();
      const value = i.type === 'number' ? Number(text) : text;
      if (!text || (typeof value === 'number' && !Number.isFinite(value)))
        return {
          error: `${name} needs ${i.type === 'number' ? 'a number' : 'a value'} for ${i.label}.`,
        };
      params[i.key] = value;
    }
    let theory: number | undefined;
    if (plan.theory) {
      try {
        theory = evaluate(plan.theory.expression, numbersOf(params));
      } catch (e) {
        return { error: `The formula gives nothing for ${name}: ${(e as Error).message}.` };
      }
    }
    rows.push({ name, params, ...(theory === undefined ? {} : { theory }) });
  }
  return { rows };
}

/** The form an asked question is run from: drawn like any other recipe's. */
const specOf = (id: string, p: Plan): RecipeSpec => ({
  id,
  title: p.title,
  field: p.field,
  about: p.about,
  measures: p.measures,
  unit: p.need.unit,
  best: p.best,
  question: p.question,
  hypothesis: p.hypothesis,
  variant_label: p.variant_label,
  fields: [
    { key: 'name', label: p.variant_label, type: 'text', required: true },
    ...p.inputs.map((i) => ({ ...i, required: true })),
  ],
  suggest: p.variants,
  max_variants: 6,
  computes: { quantity: p.need.quantity, unit: p.need.unit, asks: p.need.asks },
  asked: true,
  exam: p.need.proofs.map((c) => ({ name: c.name, expect: c.expect, source: c.source })),
});

/** Where questions become experiments, and are kept so they can be run again. */
export class QuestionDesk {
  constructor(
    private readonly deps: {
      pool: pg.Pool;
      readPage: (url: string) => Promise<string>;
      /** Absent: nobody here turns a free question into an experiment by itself. */
      planner?: QuestionPlanner;
    },
  ) {}

  get open(): boolean {
    return Boolean(this.deps.planner);
  }

  /** From a question to an experiment that can be run, or a refusal in plain words. */
  async ask(
    ownerId: string | null,
    question: string,
    known: readonly Need[],
  ): Promise<{ ok: true; spec: RecipeSpec } | { ok: false; reason: string }> {
    const { planner } = this.deps;
    if (!planner)
      return {
        ok: false,
        reason:
          'Turning a free question into an experiment takes a model, and that is switched off here (LAB_BUYING). A bot in a chat can do it, or pick one of the experiments below.',
      };
    const refused: { draft: unknown; why: string }[] = [];
    for (let n = 0; n < MAX_DRAFTS; n++) {
      const draft = await planner.draft(question, known, refused);
      const got = await settle(question, draft, known, this.deps.readPage);
      if ('cannot' in got) return { ok: false, reason: got.cannot };
      if ('plan' in got) return { ok: true, spec: await this.save(ownerId, got.plan) };
      refused.push({ draft, why: got.why.join('\n') });
    }
    return {
      ok: false,
      reason: `No experiment could be made of this that the bench would stand behind. Last reason: ${refused.at(-1)?.why.split('\n').slice(0, 3).join('; ') ?? 'none given'}.`,
    };
  }

  /** The same way in for a draft somebody else wrote, a bot in a chat for one. */
  async keep(
    ownerId: string | null,
    question: string,
    draft: unknown,
    known: readonly Need[],
  ): Promise<{ ok: true; spec: RecipeSpec; need: Need } | { ok: false; reason: string }> {
    const got = await settle(question, draft, known, this.deps.readPage);
    if ('cannot' in got) return { ok: false, reason: got.cannot };
    if ('why' in got) return { ok: false, reason: got.why.join('\n') };
    return { ok: true, spec: await this.save(ownerId, got.plan), need: got.plan.need };
  }

  async specs(ownerId: string | null): Promise<Record<string, RecipeSpec>> {
    return Object.fromEntries(
      (await this.rows(ownerId)).map((r) => [ASKED + r.id, specOf(ASKED + r.id, r.plan)]),
    );
  }

  /** What was asked before, so the same quantity need not be planned and examined twice. */
  async needs(ownerId: string | null): Promise<Need[]> {
    return (await this.rows(ownerId)).map((r) => r.plan.need);
  }

  async plan(ownerId: string | null, recipe: string): Promise<Plan | undefined> {
    const id = z.uuid().safeParse(recipe.slice(ASKED.length));
    if (!recipe.startsWith(ASKED) || !id.success) return undefined;
    const { rows } = await this.deps.pool.query<{ plan: Plan }>(
      'SELECT plan FROM bench_questions WHERE owner_key = $1 AND id = $2',
      [ownerId ?? '', id.data],
    );
    return rows[0]?.plan;
  }

  async forget(ownerId: string | null, recipe: string): Promise<boolean> {
    if (!(await this.plan(ownerId, recipe))) return false;
    await this.deps.pool.query('DELETE FROM bench_questions WHERE owner_key = $1 AND id = $2', [
      ownerId ?? '',
      recipe.slice(ASKED.length),
    ]);
    return true;
  }

  private async rows(ownerId: string | null): Promise<{ id: string; plan: Plan }[]> {
    const { rows } = await this.deps.pool.query<{ id: string; plan: Plan }>(
      'SELECT id, plan FROM bench_questions WHERE owner_key = $1 ORDER BY created_at DESC LIMIT $2',
      [ownerId ?? '', MAX_KEPT],
    );
    return rows;
  }

  private async save(ownerId: string | null, plan: Plan): Promise<RecipeSpec> {
    const id = randomUUID();
    await this.deps.pool.query(
      'INSERT INTO bench_questions (id, owner_key, plan) VALUES ($1, $2, $3)',
      [id, ownerId ?? '', JSON.stringify(plan)],
    );
    return specOf(ASKED + id, plan);
  }
}
