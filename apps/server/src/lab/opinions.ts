import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { DockerRunner } from '../sandbox/docker-runner.ts';
import { labPrelude } from './engines.ts';
import { INSTRUMENT_BODY } from './instruments.ts';

/**
 * Second opinions, and the exam in front of them.
 *
 * A bench is only as good as its right to disbelieve. The first program is Reality's own hand:
 * it is what the recipe asks for. Everything else that speaks about the same quantity is a
 * stranger, and a stranger's number is worth nothing on arrival, however famous the program is.
 *
 * So a run does not name a program. It says what it needs computed and sets the exam itself: at
 * least three cases whose answers are known from a formula or a measurement. Whoever turns up
 * computes those first. It is not told they are an exam, and it is never shown the answers. The
 * same program then runs once more in an image without the instrument: a script that still
 * reaches the answers was doing the sum itself, and has seconded nobody.
 */

export const MIN_PROOFS = 3;

const ProofCase = z.object({
  /** What it is, in the words the protocol will carry. */
  name: z.string().min(1),
  /** What the program is given: the same keys a real run gives it. */
  input: z.record(z.string(), z.union([z.string(), z.number()])),
  /** The answer, known from a closed form, a measurement or a table. */
  expect: z.number(),
  tolerance_pct: z.number().positive().max(10),
  /** Where the known answer comes from. Nothing is a known answer without this. */
  source: z.string().min(1),
});
export type ProofCase = z.infer<typeof ProofCase>;

/** What a run would like to hear from somebody else, as the recipe declares it. */
export const Need = z.object({
  quantity: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{1,60}$/),
  unit: z.string().max(24),
  asks: z.string().min(10).max(600),
  /** Every key an item carries, and what it means. */
  inputs: z.record(z.string(), z.string()),
  /** Names of the program that answered first: it may not second itself. */
  not_by: z.array(z.string().min(2)).default([]),
  proofs: z.array(ProofCase).min(MIN_PROOFS),
});
export type Need = z.infer<typeof Need>;

export type Item = Record<string, string | number>;

const Answer = z.object({
  variant: z.string(),
  value: z.number(),
  err: z.number().nonnegative().optional(),
  version: z.string().max(200).optional(),
  settings: z.string().max(600).optional(),
  cite: z.string().max(300).optional(),
  fitted_to: z.string().max(300).optional(),
});
export type Answer = z.infer<typeof Answer>;

/** A program and the way to drive it, ready to be asked. */
export interface Seat {
  image: string;
  pythonPaths: string[];
  program: string;
}

type Runner = Pick<DockerRunner, 'run'>;

/** Enough for a real solve of a few items, and an end to one that never comes back. */
const LIMITS = { timeoutMs: 900_000, memoryMb: 3072, cpus: 2, pids: 256, tmpMb: 1024 };

const last = (text: string) => text.trim().slice(-500);

/**
 * Asks a program for a list of items, in their order. An item it left out is undefined. Names are
 * replaced by numbers on the way in, so a program cannot tell an exam from a run. Never throws.
 */
export async function askProgram(
  runner: Runner,
  seat: Omit<Seat, 'image'> & { image?: string },
  need: Pick<Need, 'quantity' | 'unit'>,
  items: readonly Item[],
): Promise<{ answers: (Answer | undefined)[]; problem: string }> {
  const none = (problem: string) => ({ answers: items.map(() => undefined), problem });
  let result;
  try {
    result = await runner.run({
      code:
        labPrelude({
          program: seat.program,
          inputs: {
            quantity: need.quantity,
            unit: need.unit,
            items: items.map((it, n) => ({ ...it, variant: `case-${n + 1}` })),
          },
          _instrument: { python_paths: seat.pythonPaths },
        }) + INSTRUMENT_BODY,
      ...(seat.image ? { image: seat.image } : {}),
      limits: LIMITS,
    });
  } catch (e) {
    return none(last((e as Error).message));
  }
  try {
    if (result.status !== 'succeeded')
      return none(last(result.stderr) || `the program ${result.status}`);
    const file = result.outputs.find((o) => o.name === 'summary.json');
    if (!file) return none('the program wrote no summary');
    const said = JSON.parse(await readFile(file.path, 'utf8')) as {
      answers?: unknown;
      skipped?: unknown;
    };
    if (!Array.isArray(said.answers)) return none('the summary holds no list called answers');
    const good = said.answers.flatMap((a) => {
      const parsed = Answer.safeParse(a);
      return parsed.success ? [parsed.data] : [];
    });
    const answers = items.map((_, n) => good.find((a) => a.variant === `case-${n + 1}`));
    const missing = answers.filter((a) => !a).length;
    return {
      answers,
      problem: missing
        ? `${missing} of ${items.length} came back without a number${said.skipped ? `: ${last(JSON.stringify(said.skipped))}` : ''}`
        : '',
    };
  } catch (e) {
    return none(`the summary could not be read: ${(e as Error).message}`);
  } finally {
    await result.cleanup();
  }
}

export interface ExamCase {
  name: string;
  source: string;
  expected: number;
  got: number | null;
  off_pct: number | null;
  tolerance_pct: number;
  ok: boolean;
}

export interface Exam {
  ok: boolean;
  /** missed: it answered and was wrong. silent: it gave no number, which may be the machine. */
  outcome: 'passed' | 'missed' | 'silent' | 'did it itself';
  cases: ExamCase[];
  why: string;
  at: string;
}

/** The exam belongs to these bytes, this script and these questions. Any other is another exam. */
export const examKey = (imageId: string, program: string, need: Need): string =>
  createHash('sha256')
    .update(JSON.stringify([imageId, program, need.proofs]))
    .digest('hex');

/** Puts a program through the cases of a need. Never throws. */
export async function examine(runner: Runner, seat: Seat, need: Need): Promise<Exam> {
  const items = need.proofs.map((p) => p.input);
  const [asked, alone] = await Promise.all([
    askProgram(runner, seat, need, items),
    askProgram(runner, { program: seat.program, pythonPaths: [] }, need, items),
  ]);
  const mark = (answers: (Answer | undefined)[]): ExamCase[] =>
    need.proofs.map((p, n) => {
      const got = answers[n]?.value ?? null;
      const off = got === null ? null : (Math.abs(got - p.expect) / Math.abs(p.expect)) * 100;
      return {
        name: p.name,
        source: p.source,
        expected: p.expect,
        got,
        off_pct: off,
        tolerance_pct: p.tolerance_pct,
        ok: off !== null && off <= p.tolerance_pct,
      };
    });
  const cases = mark(asked.answers);
  const at = new Date().toISOString();
  const missed = cases.filter((c) => c.got !== null && !c.ok);
  if (missed.length)
    return {
      ok: false,
      outcome: 'missed',
      cases,
      at,
      why: missed
        .map(
          (c) =>
            `it missed ${c.name} by ${(c.off_pct ?? 0).toFixed(2)}%, where ${c.tolerance_pct}% was allowed`,
        )
        .join('; '),
    };
  if (cases.some((c) => !c.ok))
    return {
      ok: false,
      outcome: 'silent',
      cases,
      at,
      why: `it gave no number for a case it was asked: ${asked.problem}`,
    };
  if (mark(alone.answers).some((c) => c.ok))
    return {
      ok: false,
      outcome: 'did it itself',
      cases,
      at,
      why: 'the script reaches the same answers in an image without the program, so it works them out itself and the program said nothing',
    };
  return {
    ok: true,
    outcome: 'passed',
    cases,
    at,
    why: `it hit ${cases.length} of ${cases.length} known answers, the worst ${Math.max(...cases.map((c) => c.off_pct ?? 0)).toFixed(2)}% off`,
  };
}
