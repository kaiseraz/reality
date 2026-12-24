import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DockerRunner } from '../sandbox/docker-runner.ts';

/**
 * Second opinions, and the gate in front of them.
 *
 * A bench is only as good as its right to disbelieve. The first program is Reality's own hand:
 * it is what the recipe asks for. Everything else that speaks about the same quantity is a
 * stranger — one this machine happened to have, or one Reality fetched because a run said it was
 * missing. A stranger's number is worth nothing on arrival, however famous the program is, and
 * however well it ran somewhere else.
 *
 * So nothing is wired to a recipe here. A run says which quantity it needs a second opinion on;
 * whoever offers one is asked first to compute a case whose answer is already known, and is held
 * to it. Hit, and the run's own numbers are taken. Missed, and the program is set aside with the
 * miss written down — not quietly skipped, because a program that fails a known case is the most
 * interesting thing the bench saw that day.
 *
 * The proof is run once per image, not once per run: it is keyed by what Docker says the image
 * is, so rebuilding an image under the same tag makes it prove itself again. A program that was
 * admitted a year ago on bytes that no longer exist has been admitted on nothing.
 */

/** A case whose answer is known without the program being asked: the entry exam. */
export interface ProofCase {
  /** What it is, in the words the protocol will carry. */
  name: string;
  /** What the program is given — the same shape a real run gives it. */
  input: unknown;
  /** The answer, known from a closed form, a measurement or a table. */
  expect: number;
  /** How far off it may be and still be right about this case. */
  tolerance_pct: number;
  /** Where the known answer comes from. Nothing is a known answer without this. */
  source: string;
}

/**
 * A program offering to speak about one quantity. It knows how to be asked and how to be read;
 * it does not know which recipe wants it, and no recipe knows about it.
 */
export interface Opinion {
  /** Short name, as the protocol and the page will say it. */
  id: string;
  /** The image it lives in. Absent from this machine, it simply does not offer. */
  image: string;
  /** The quantity it speaks about. A run asks by this, never by program name. */
  quantity: string;
  /** What its physics rests on, in its own words, for the bench to repeat. */
  basis: string;
  /** What it was tuned on, if anything. A fit agreeing with its own fit is not a second opinion. */
  fittedTo?: string;
  proof: ProofCase;
  /** Asks it. Anything that goes wrong is an empty answer, never a thrown run. */
  ask(
    runner: Pick<DockerRunner, 'run' | 'imageExists'>,
    input: unknown,
    write: (name: string, text: string) => Promise<string>,
  ): Promise<unknown[]>;
  /** Reads the proof case's number out of what came back. */
  read(rows: readonly unknown[]): number | undefined;
}

/** What happened at the gate, kept so a program's history is readable afterwards. */
export interface Admission {
  id: string;
  image: string;
  /** What Docker says the image is. The admission belongs to these bytes, not to the tag. */
  imageId: string;
  quantity: string;
  at: string;
  ok: boolean;
  proof: string;
  expected: number;
  got: number | null;
  off_pct: number | null;
  why: string;
}

export const ADMISSIONS = '_admissions.json';

export async function readAdmissions(dir: string): Promise<Admission[]> {
  try {
    const text = await readFile(join(dir, ADMISSIONS), 'utf8');
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) ? (parsed as Admission[]) : [];
  } catch {
    return []; // nobody has been to the gate here yet
  }
}

/** Newest first, one entry per program and image: the gate's own record, not a log of every run. */
async function remember(dir: string, entry: Admission): Promise<void> {
  const kept = (await readAdmissions(dir)).filter(
    (a) => !(a.id === entry.id && a.imageId === entry.imageId),
  );
  const all = [entry, ...kept].slice(0, 200);
  await writeFile(join(dir, ADMISSIONS), JSON.stringify(all, null, 2), 'utf8');
}

async function imageIdOf(
  runner: Pick<DockerRunner, 'run' | 'imageExists'> & { imageId?: (n: string) => Promise<string> },
  image: string,
): Promise<string> {
  // A runner that cannot say which bytes an image is leaves the tag standing for them: the gate
  // still works, it just cannot tell a rebuild from the build before it.
  try {
    return (await runner.imageId?.(image)) || image;
  } catch {
    return image;
  }
}

/**
 * Puts one program through the gate, or recalls that it already went through on these same bytes.
 * Never throws: a gate that falls over must not take the run with it.
 */
export async function admit(
  deps: { runner: Pick<DockerRunner, 'run' | 'imageExists'>; dir: string },
  opinion: Opinion,
  write: (name: string, text: string) => Promise<string>,
): Promise<Admission> {
  const image = opinion.image;
  const miss = (why: string, got: number | null, off: number | null): Admission => ({
    id: opinion.id,
    image,
    imageId: image,
    quantity: opinion.quantity,
    at: new Date().toISOString(),
    ok: false,
    proof: opinion.proof.name,
    expected: opinion.proof.expect,
    got,
    off_pct: off,
    why,
  });
  if (!(await deps.runner.imageExists(image)))
    return miss('the program is not on this machine', null, null);

  const imageId = await imageIdOf(deps.runner, image);
  const known = (await readAdmissions(deps.dir)).find(
    (a) => a.id === opinion.id && a.imageId === imageId && a.proof === opinion.proof.name,
  );
  if (known) return known;

  let got: number | undefined;
  try {
    // The exam writes under its own name: a run must be able to keep both files, and a reader
    // afterwards must be able to tell which numbers were the exam and which were the question.
    const examine = (name: string, text: string) => write(`exam-${opinion.id}-${name}`, text);
    got = opinion.read(await opinion.ask(deps.runner, opinion.proof.input, examine));
  } catch {
    got = undefined;
  }
  const entry: Admission =
    got === undefined || !Number.isFinite(got)
      ? {
          ...miss('it returned no number for a case it was asked to compute', null, null),
          imageId,
        }
      : (() => {
          const off = Math.abs((got - opinion.proof.expect) / opinion.proof.expect) * 100;
          const ok = off <= opinion.proof.tolerance_pct;
          return {
            id: opinion.id,
            image,
            imageId,
            quantity: opinion.quantity,
            at: new Date().toISOString(),
            ok,
            proof: opinion.proof.name,
            expected: opinion.proof.expect,
            got,
            off_pct: off,
            why: ok
              ? `it hit ${opinion.proof.name} within ${opinion.proof.tolerance_pct}%`
              : `it missed ${opinion.proof.name} by ${off.toFixed(2)}%, where ${opinion.proof.tolerance_pct}% was allowed`,
          };
        })();
  await remember(deps.dir, entry).catch(() => undefined);
  return entry;
}

/**
 * Every second opinion on one quantity, from whoever offers one. The first program's own id is
 * passed in so it is not asked to agree with itself, and anything that fails the gate contributes
 * nothing but its entry in the protocol.
 */
export async function secondOpinions(
  deps: { runner: Pick<DockerRunner, 'run' | 'imageExists'>; dir: string },
  offered: readonly Opinion[],
  need: { quantity: string; not: string; input: unknown },
  write: (name: string, text: string) => Promise<string>,
): Promise<{ rows: unknown[]; gate: Admission[] }> {
  const rows: unknown[] = [];
  const gate: Admission[] = [];
  for (const opinion of offered) {
    if (opinion.quantity !== need.quantity || opinion.id === need.not) continue;
    const entry = await admit(deps, opinion, write);
    gate.push(entry);
    if (!entry.ok) continue;
    try {
      rows.push(...(await opinion.ask(deps.runner, need.input, write)));
    } catch {
      // A second opinion that falls over is no second opinion. The run goes on without it.
    }
  }
  return { rows, gate };
}
