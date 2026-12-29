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
  /**
   * What the bench computed twice with a given part on it, for each part: values that moved when
   * the part was made a little different, and those that stayed, so were never computed from it.
   */
  measured: { shapes: string[]; values: Record<string, number>; typed: Record<string, string> }[];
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
  const measured: RunFacts['measured'] = [];
  if (preset?.engine === 'provebench') {
    // A script may be given a file and never open it: only what lay on the bench counts.
    const said = summaries.flatMap((s) => (s && typeof s === 'object' ? [s] : [])) as {
      on_bench?: unknown;
      twice?: Record<string, unknown>;
      from_file?: Record<string, { moved?: string[]; still?: string[]; why?: string }>;
    }[];
    const lay = new Set(said.flatMap((s) => (Array.isArray(s.on_bench) ? s.on_bench : [])));
    const sketch = params._sketch as { form: string; key: string } | undefined;
    const given = ((params._files ?? []) as { name: string; text: string }[]).flatMap((f) => {
      if (!lay.has(f.name) || !isStepText(f.text)) return [];
      const shape = shapeKey(f.text);
      shapes.add(shape);
      return [{ name: f.name, shapes: [shape] }];
    });
    if (sketch) given.push({ name: 'sketch.json', shapes: [sketch.form, sketch.key] });
    for (const f of given) {
      const m = {
        shapes: f.shapes,
        values: {} as Record<string, number>,
        typed: {} as Record<string, string>,
      };
      for (const s of said) {
        const by = s.from_file?.[f.name];
        for (const k of by?.moved ?? []) {
          const v = s.twice?.[k];
          if (typeof v === 'number' && Number.isFinite(v)) m.values[k] = v;
        }
        for (const k of by?.still ?? []) m.typed[k] = by?.why ?? '';
      }
      measured.push(m);
    }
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
  return { shapes: [...shapes], measured };
}
