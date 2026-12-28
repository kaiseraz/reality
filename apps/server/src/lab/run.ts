import { readFile } from 'node:fs/promises';
import type { PlanStep } from '@reality/schemas';
import { ArtifactRejectedError } from '../artifacts/artifact-store.ts';
import type { ExecutorDeps } from '../analysis/executor.ts';
import type { StepResult } from '../orchestrator/graph.ts';
import { buildLabCode, getLabEngine } from './engines.ts';
import { benchLibraries, PROVEBENCH_ENGINE } from './provebench.ts';

/**
 * Lines a person can read: native libraries (e.g. the CAD kernel) print colour codes and
 * banner lines of asterisks to stdout; keep only lines with words or numbers.
 */
function readable(stdout: string): string[] {
  return (
    stdout
      // eslint-disable-next-line no-control-regex -- strips terminal colour codes
      .replace(/\u001b\[[0-9;]*m/g, '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /[A-Za-z0-9]/.test(l) && !/^\*{3,}/.test(l))
  );
}

/**
 * What went wrong, before how: a program's own last words stand under a page of the lines that led
 * there, and whoever reads only the first line read "Traceback" and could mend nothing.
 */
export function reasonFirst(stderr: string): string {
  if (!stderr.includes('Traceback (most recent call last):')) return stderr;
  const lines = stderr.trimEnd().split('\n');
  const at = lines.findLastIndex((l) => /^\s/.test(l) || l.startsWith('Traceback'));
  const said = lines
    .slice(at + 1)
    .join(' ')
    .trim();
  return said ? `${said.replace(/^(RuntimeError|SystemExit|Exception): /, '')}\n${stderr}` : stderr;
}

const tail = (s: string, n = 1500) => (s.length > n ? `…${s.slice(-n)}` : s);
const told = (stderr: string) => {
  const all = reasonFirst(stderr);
  // The reason stays whole; what led there may be cut.
  return all === stderr
    ? tail(stderr)
    : `${all.slice(0, all.indexOf('\n')).slice(0, 800)}\n${tail(stderr)}`;
};

/**
 * A lab-agent step: runs a simulation engine in the sandbox (no network, no input data),
 * with any capability it needs mounted read-only, and stores its tables with provenance.
 * result.csv comes first, so the independent check reads the main result.
 */
export async function runLab(
  deps: ExecutorDeps,
  step: PlanStep,
  taskId: string,
): Promise<StepResult> {
  const engine = step.recipe ? getLabEngine(step.recipe.name) : undefined;
  if (!engine) {
    return {
      stepId: step.id,
      status: 'failed',
      detail: `Unknown lab engine "${step.recipe?.name ?? ''}".`,
    };
  }
  // The bench also mounts the libraries its bot fetched (get_library), for its script to import.
  const wanted = [
    ...engine.requires,
    ...(engine === PROVEBENCH_ENGINE ? benchLibraries(step.recipe?.params) : []),
  ];
  const resolved =
    wanted.length === 0
      ? { ok: true as const, mounts: [], paths: [] }
      : await deps.capabilities.mountsFor(wanted);
  if (!resolved.ok) {
    return {
      stepId: step.id,
      status: 'failed',
      detail: `Missing capability: ${resolved.missing.join(', ')} is not enabled.`,
    };
  }
  // An instrument run takes the image of the calibrated instrument it names, and its record.
  let params: unknown = step.recipe?.params;
  let image = engine.image;
  if (engine.instrument) {
    const wanted = String((params as { instrument?: unknown } | undefined)?.instrument ?? '');
    const got = deps.instruments
      ? await deps.instruments.forRun(taskId, wanted)
      : { ok: false as const, reason: 'Instruments are not available here.' };
    if (!got.ok) return { stepId: step.id, status: 'failed', detail: got.reason };
    params = { ...(params as object), _instrument: got.stamp };
    image = got.image;
  }
  const built = buildLabCode(engine, params, resolved.paths);
  if ('error' in built) return { stepId: step.id, status: 'failed', detail: built.error };

  const exec = await deps.sandbox.execute({
    taskId,
    stepId: step.id,
    kind: 'analysis',
    label: `lab:${engine.name}`,
    code: built.code,
    readOnlyMounts: resolved.mounts,
    ...(image ? { image } : {}),
    limits: { timeoutMs: 180_000, memoryMb: 1024, ...engine.limits },
    // A board takes minutes: a server restart meanwhile picks it up where it is, not anew.
    durable: `${taskId}:${step.id}`,
  });
  try {
    if (exec.result.status !== 'succeeded') {
      const why =
        exec.result.status === 'output_rejected'
          ? exec.result.outputErrors.join('; ')
          : told(
              // KiCad prints a page of wxWidgets debug lines; the reason is among the rest.
              exec.result.stderr
                .split('\n')
                .filter((l) => !/: Debug: |swig\/python detected a memory leak/.test(l))
                .join('\n')
                .trim() || `exit code ${exec.result.exitCode}`,
            );
      return {
        stepId: step.id,
        status: 'failed',
        detail: `Simulation ${exec.result.status}: ${why}`,
        runId: exec.record.id,
      };
    }
    // An instrument's numbers must come from the instrument: the same program without it must not
    // report them too (calibration asks the same of every case).
    if (engine.instrument && deps.instruments?.computesWithout) {
      const wrote = await deps.instruments.computesWithout(taskId, built.code, exec.summary);
      if (wrote) {
        return { stepId: step.id, status: 'failed', detail: wrote, runId: exec.record.id };
      }
    }
    if (engine.instrument)
      await deps.instruments
        ?.rememberRun?.(
          taskId,
          String((params as { instrument?: unknown }).instrument ?? ''),
          exec.summary,
        )
        .catch(() => undefined);
    if (wanted.length > 0) await deps.capabilities.recordUse?.(wanted);
    // A board that held a draft chip pack's rules is that pack's trial (its review is the other half).
    const packs = (
      exec.summary as
        { electrical?: { packs?: Record<string, { status?: string; held?: boolean }> } } | undefined
    )?.electrical?.packs;
    for (const [id, judged] of Object.entries(packs ?? {})) {
      if (judged.status === 'draft')
        await deps.chipPacks?.recordTrial(id, taskId, judged.held === true).catch(() => undefined);
    }
    // Binary results (CAD assemblies, meshes) go to the file store, tied to this step.
    if (deps.files) {
      for (const out of exec.result.outputs) {
        if (out.name.endsWith('.csv') || out.name === 'summary.json') continue;
        await deps.files.put(taskId, step.id, out.name, out.path);
      }
    }
    const outputs = exec.result.outputs
      .filter((o) => o.name.endsWith('.csv'))
      .sort((a, b) => (a.name === 'result.csv' ? -1 : b.name === 'result.csv' ? 1 : 0));
    const produced: string[] = [];
    for (const out of outputs) {
      try {
        const meta = await deps.artifacts.putCsv(
          taskId,
          `${engine.name}_${out.name}`,
          await readFile(out.path, 'utf8'),
          {
            kind: 'derived',
            runId: exec.record.id,
            stepId: step.id,
            recipe: engine.name,
            inputs: [],
          },
        );
        produced.push(meta.ref.id);
        await deps.onArtifact(taskId, meta);
      } catch (err) {
        if (!(err instanceof ArtifactRejectedError)) throw err;
      }
    }
    return {
      stepId: step.id,
      status: 'done',
      detail: readable(exec.result.stdout).slice(0, 8).join('\n') || 'Simulation completed.',
      runId: exec.record.id,
      artifacts: produced,
      ...(exec.summary !== undefined ? { summary: exec.summary } : {}),
    };
  } finally {
    await exec.result.cleanup();
  }
}
