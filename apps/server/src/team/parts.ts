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
 * tests stands behind it. A proof is met by a value a checked lab run of this very part reports,
 * never by a word.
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

/** The goal of a proof as it is written: "≥ 1.3". */
export const goalOf = (p: Proof): string => {
  const c = criterionOf(p);
  return c.success ? expectedText(c.data) : '';
};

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

/** What a checked run reports, and the parts it was made on (see run-shapes). */
export type PartEvidence = Evidence & {
  shapes: string[];
  /** Why the run counts for nothing: it did not finish, or Reality's own check of it failed. */
  refused?: string;
  /** Numbers that stayed the same when the part was changed, with what stopped the script if it did. */
  typed?: Record<string, string>;
};

/**
 * The checklist against the runs the builder names. A run counts when Reality's own check of it
 * passed (only such runs are evidence) and when this very part was in it: what a run says of
 * another shape, or of numbers somebody typed, proves nothing about this one.
 */
export function judgeProofs(
  proofs: Proof[],
  claims: Record<string, string>,
  evidence: PartEvidence[],
  shape: string,
  /** What was handed in: a part's file, or the sketch of the whole as it stands. */
  of: 'part' | 'sketch' = 'part',
): PartCheck[] {
  const whole = of === 'sketch';
  return proofs.map((p) => {
    const c = criterionOf(p);
    const base = { id: `proof_${p.id}`, title: p.what, ok: false };
    if (!c.success) return { ...base, detail: 'This proof cannot be checked: tell the lead.' };
    const want = `${p.field} ${expectedText(c.data)}`;
    const task = (claims[p.id] ?? '').trim().slice(0, 8).toLowerCase();
    if (task.length < 8) return { ...base, detail: `No run named for it. Needed: ${want}.` };
    const named = evidence.filter((e) => e.stepId.toLowerCase().startsWith(`${task}/`));
    const refused = named.find((e) => e.refused)?.refused;
    if (refused)
      return { ...base, task, detail: `Run ${task} does not count: ${refused} Needed: ${want}.` };
    const runs = named;
    if (!runs.length)
      return {
        ...base,
        task,
        detail: `Run ${task} is not a checked result of this chat. Needed: ${want}.`,
      };
    const on = runs.flatMap((e) => e.shapes);
    if (!on.includes(shape))
      return {
        ...base,
        task,
        detail: whole
          ? on.length
            ? `Run ${task} was made on another version of the sketch. Run it again on this one.`
            : `Run ${task} never had the sketch in it, only numbers. Run provebench with sketch: true and take them from SKETCH.`
          : on.length
            ? `Run ${task} was made on another shape than the one handed in. Run it on this file.`
            : `Run ${task} never had a part in it, only numbers. Give the run this very file.`,
      };
    const own = runs.filter((e) => e.shapes.includes(shape));
    const got = checkCriterion(c.data, p.id, own);
    const typed = own.find((e) => e.typed && p.field in e.typed)?.typed?.[p.field];
    if (got.actual === null && typed !== undefined)
      return {
        ...base,
        task,
        detail: typed
          ? `Reality ran ${task} again with the ${of} a little changed, to see ${p.field} move, and the script stopped (${typed}). Let it take every dimension from ${whole ? 'SKETCH' : 'the file'}.`
          : `Reality changed the ${of} a little and ${p.field} in run ${task} stayed the same: it, or its second method, was typed in. Compute both from ${whole ? 'SKETCH' : 'the file'}.`,
      };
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

/** How far the mass a run computed may be from the part's: alloys of one metal differ by this. */
const SAME_MASS = 0.07;

/**
 * The same file computed in steel is not the part in aluminium, nor is one of its solids all of it.
 * A run that says what the part weighs has to say what the part weighs in its slot.
 */
export function judgeMass(checks: PartCheck[], evidence: PartEvidence[], massG: number) {
  return checks.map((c): PartCheck => {
    if (!c.ok || !c.task || !(massG > 0)) return c;
    const kg = evidence
      .filter((e) => e.stepId.toLowerCase().startsWith(`${c.task}/`))
      .map((e) => e.values.mass_kg)
      .find((v) => typeof v === 'number');
    if (typeof kg !== 'number' || Math.abs(kg * 1000 - massG) <= SAME_MASS * massG) return c;
    return {
      ...c,
      ok: false,
      detail: `Run ${c.task} computed ${+(kg * 1000).toPrecision(4)} g, but the part weighs ${+massG.toPrecision(4)} g in the slot's material: another material, or only one of its solids. Run it as it will be built.`,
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

/** Why a named run counts for nothing, in the words of what refused it. */
export function refusedWhy(
  task:
    | {
        status: string;
        state?: {
          verification?: { status: string; detail?: string }[];
          stepResults?: { status: string; detail?: string }[];
        } | null;
      }
    | undefined,
): string {
  if (!task) return 'it is not a run of this chat.';
  if (task.status === 'failed' || task.status === 'cancelled') {
    const at = task.state?.stepResults?.find((r) => r.status === 'failed')?.detail;
    return at ? `it ended without a result (${at.slice(0, 400)}).` : `it was ${task.status}.`;
  }
  if (task.status !== 'completed')
    return 'it is not finished yet. Wait for its result, then hand the part in.';
  const failed = task.state?.verification?.find((c) => c.status === 'failed');
  if (failed)
    return `Reality's own check of it failed (${(failed.detail ?? 'no reason given').slice(0, 400)}).`;
  // It ended, but the run in it did not: that is the reason, and it can be run again.
  const broke = task.state?.stepResults?.find((r) => r.status === 'failed')?.detail;
  return broke
    ? `it ended without a result (${broke.split('\n')[0]?.slice(0, 400)}). Run it again.`
    : 'nothing checked it.';
}
