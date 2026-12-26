import { z } from 'zod';
import {
  checkCriterion,
  Criterion,
  expectedText,
  type Evidence,
} from '../verification/criteria.ts';

/**
 * What a part has to prove before it goes into the sketch. The list belongs to its slot: the lead
 * writes it before anybody builds, the person approves it with the sketch, and no fixed list of
 * tests stands behind it. A proof is met by a value a checked lab run reports, never by a word.
 */
const FIELDS = ['min', 'max', 'target', 'tolerance', 'tolerancePercent', 'equals'] as const;
const ProofShape = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,59}$/, 'lower case letters, digits, _ or -'),
    /** In the person's words: "holds 35 bar with twice the margin". */
    what: z.string().trim().min(4).max(200),
    field: z.string().trim().min(1).max(80),
    min: z.number().optional(),
    max: z.number().optional(),
    target: z.number().optional(),
    tolerance: z.number().optional(),
    tolerancePercent: z.number().optional(),
    equals: z.string().max(200).optional(),
  })
  .strict();
export type Proof = z.infer<typeof ProofShape>;

const criterionOf = (p: Proof) =>
  Criterion.safeParse(
    Object.fromEntries(['field', ...FIELDS].flatMap((k) => (k in p ? [[k, p[k as 'field']]] : []))),
  );

/** The checklist of a slot, or what is wrong with it. */
export function proofsOf(slot: Record<string, unknown>): Proof[] | string {
  if (slot.proofs === undefined) return [];
  const list = z.array(ProofShape).max(20).safeParse(slot.proofs);
  if (!list.success) {
    const i = list.error.issues[0];
    return `${i?.path.join('.') ?? ''}: ${i?.message ?? 'not a list of proofs'}`;
  }
  if (new Set(list.data.map((p) => p.id)).size !== list.data.length) return 'two have the same id';
  for (const p of list.data) {
    const c = criterionOf(p);
    if (!c.success) return `${p.id}: ${c.error.issues[0]?.message ?? 'cannot be checked'}`;
  }
  return list.data;
}

/** Whether a slot says what its part has to prove, or why fitting is all it has to do. */
export const hasList = (slot: Record<string, unknown>): boolean => {
  const p = proofsOf(slot);
  return (
    (Array.isArray(p) && p.length > 0) ||
    (typeof slot.fit_only === 'string' && slot.fit_only.trim().length >= 8)
  );
};

export interface PartCheck {
  id: string;
  title: string;
  ok: boolean;
  detail: string;
  /** For a proof: the run its value comes from. */
  task?: string;
}

/** A run a proof stood on once, and the shape it was made for. */
export interface UsedRun {
  proof: string;
  task: string;
  sha: string;
}

/**
 * The checklist against the runs the builder names. A run counts when Reality's own check of it
 * passed (only such runs are evidence) and when it was not already used for another shape: what
 * held for the last version says nothing about this one.
 */
export function judgeProofs(
  proofs: Proof[],
  claims: Record<string, string>,
  evidence: Evidence[],
  used: UsedRun[],
  sha: string,
): PartCheck[] {
  return proofs.map((p) => {
    const c = criterionOf(p);
    const base = { id: `proof_${p.id}`, title: p.what, ok: false };
    if (!c.success) return { ...base, detail: 'This proof cannot be checked: tell the lead.' };
    const want = `${p.field} ${expectedText(c.data)}`;
    const task = (claims[p.id] ?? '').trim().slice(0, 8).toLowerCase();
    if (task.length < 8) return { ...base, detail: `No run named for it. Needed: ${want}.` };
    const runs = evidence.filter((e) => e.stepId.toLowerCase().startsWith(`${task}/`));
    if (!runs.length)
      return {
        ...base,
        task,
        detail: `Run ${task} is not a checked result of this chat. Needed: ${want}.`,
      };
    if (used.some((u) => u.task === task && u.proof === p.id && u.sha !== sha))
      return {
        ...base,
        task,
        detail: `Run ${task} proved it for an earlier shape of this part. Run it again for this one.`,
      };
    const got = checkCriterion(c.data, p.id, runs);
    return {
      ...base,
      task,
      ok: got.status === 'met',
      detail:
        got.actual === null
          ? `Run ${task} reports no ${p.field}. Needed: ${want}.`
          : `${p.field} is ${typeof got.actual === 'number' ? +got.actual.toPrecision(5) : String(got.actual)}, needed ${expectedText(c.data)} (run ${task}).`,
    };
  });
}

/** What came back, for the builder: what passed in a number, what did not in words. */
export function reportText(checks: PartCheck[]): string {
  const bad = checks.filter((c) => !c.ok);
  return [
    `${checks.length - bad.length} of ${checks.length} checks passed.`,
    ...bad.map((c) => `- ${c.title}: ${c.detail}`),
  ].join('\n');
}
