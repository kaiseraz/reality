import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { FileStore } from '../artifacts/file-store.ts';
import type { LabPresets } from '../lab/plan.ts';

/**
 * Which part a lab run was made on. A bot names the run that proves its part; whether the run ever
 * saw that part is read here from what Reality itself stored: the file it handed to the run, and
 * the files the run made. The bot's word for it counts for nothing.
 */

/** A STEP file by its content: line ends and what surrounds it do not make another part of it. */
export const shapeKey = (step: string | Buffer): string =>
  createHash('sha256').update(step.toString('utf8').replace(/\r/g, '').trim()).digest('hex');

const isStepText = (s: string) => /^\s*ISO-10303-21\s*;/.test(s);
const isStepName = (s: string) => /\.(step|stp)$/i.test(s);
/** Beyond this a file is no part of a slot (see submit_part). */
const MAX_BYTES = 20 * 1024 * 1024;

function texts(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') {
    if (v.length >= 50) out.push(v);
  } else if (v && typeof v === 'object') for (const x of Object.values(v)) texts(x, out);
  return out;
}

export interface RunFacts {
  /** The parts it was made on, or made, by shapeKey. */
  shapes: string[];
  /** What the bench computed twice with the part on it: values a proof may stand on. */
  values: Record<string, number>;
}

export async function runFacts(
  deps: {
    presets: Pick<LabPresets, 'get'>;
    files: Pick<FileStore, 'forTask' | 'filePath' | 'tasksOf'>;
  },
  taskId: string,
  summaries: unknown[],
): Promise<RunFacts> {
  const shapes = new Set<string>();
  const made = async (id: string) => {
    for (const f of await deps.files.forTask(id))
      if (isStepName(f.name) && f.sizeBytes <= MAX_BYTES)
        shapes.add(shapeKey(await readFile(deps.files.filePath(f))));
  };
  await made(taskId);
  const preset = await deps.presets.get(taskId);
  const params = preset?.params ?? {};
  const values: Record<string, number> = {};
  if (preset?.engine === 'provebench') {
    // A script may be given a file and never open it: only what lay on the bench counts.
    const said = summaries.flatMap((s) => (s && typeof s === 'object' ? [s] : [])) as {
      on_bench?: unknown;
      twice?: unknown;
    }[];
    const lay = new Set(said.flatMap((s) => (Array.isArray(s.on_bench) ? s.on_bench : [])));
    for (const f of (params._files ?? []) as { name: string; text: string }[])
      if (lay.has(f.name) && isStepText(f.text)) shapes.add(shapeKey(f.text));
    for (const [k, v] of said.flatMap((s) => Object.entries((s.twice as object) ?? {})))
      if (typeof v === 'number' && Number.isFinite(v)) values[k] = v;
  } else {
    const given = texts(params);
    for (const t of given) if (isStepText(t)) shapes.add(shapeKey(t));
    // Another form of the same part (the board a STEP was drawn from): the task that made both
    // says so. One part picked out of an assembly is not the assembly.
    if (!params.part && given.length) {
      const shas = given.map((t) => createHash('sha256').update(t).digest('hex'));
      for (const id of await deps.files.tasksOf(shas)) if (id !== taskId) await made(id);
    }
  }
  return { shapes: [...shapes], values };
}
