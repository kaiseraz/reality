import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LabCard } from '@reality/schemas';
import type { FileStore } from '../artifacts/file-store.ts';
import type { DockerRunner } from '../sandbox/docker-runner.ts';
import { PROVEBENCH_IMAGE } from './provebench.ts';

/**
 * Every result in the lab, on the bench. A board, an assembly or a part that another engine made
 * is read onto a provebench bench from the files it left: the parts and the stack as they are in
 * the file, the checks computed here, twice and by two methods. Nothing of the result's own
 * verdict is believed — it is checked again, and whatever cannot be measured from the files is
 * named in the bundle as not judged.
 *
 * The bundle is written once and kept with the task under the step below, so opening it later
 * costs nothing. It is derived: deleting those files only means the next open reads them again.
 */
export const ADOPT_STEP = 'adopted';

/** Files the bench can read: a board, a solid, and the reports that came with them. */
const READABLE = /\.(kicad_pcb|step|stp|json|txt)$/i;
const MAX_INPUTS = 24;
const MAX_INPUT_BYTES = 64 * 1024 * 1024;

export interface AdoptDeps {
  files: FileStore;
  runner: Pick<DockerRunner, 'run'>;
}

export interface AdoptResult {
  ready: boolean;
  /** The bundle's files, as the viewer asks for them. */
  files: string[];
  summary?: unknown;
  /** Why it could not be read, when it could not. */
  error?: string;
}

const CODE = String.raw`
import json, os, sys, traceback

try:
    from provebench.adopt import adopt, summary_of
except ImportError as e:
    print(json.dumps({"error": "The bench image is older than the bench itself (%s). Build it again: npm run bench:build" % e}), file=sys.stderr)
    raise SystemExit(3)

with open("/input/card.json", encoding="utf-8") as fh:
    card = json.load(fh)

files = "/tmp/files"
os.makedirs(files, exist_ok=True)
for name in os.listdir("/input"):
    if name != "card.json":
        os.symlink(os.path.join("/input", name), os.path.join(files, name))

try:
    scene = adopt(card, files, "/output")
except Exception as e:
    traceback.print_exc()
    print(json.dumps({"error": "%s: %s" % (type(e).__name__, e)}), file=sys.stderr)
    raise SystemExit(4)

read = (scene.get("adopted") or {})
summary = summary_of(scene, read)
with open("/output/adopted.json", "w", encoding="utf-8") as fh:
    json.dump({"read": read, "summary": summary}, fh)
print(json.dumps(summary))
`;

/** The bundle a task already has on the bench, if it has one. */
export async function adoptedFiles(deps: AdoptDeps, taskId: string): Promise<string[]> {
  const have = await deps.files.forStep(taskId, ADOPT_STEP);
  return have.some((f) => f.name === 'scene.json') ? have.map((f) => f.name) : [];
}

/**
 * Read a result onto the bench, unless it is there already. One run at a time per task: a second
 * caller waits for the first, so opening a result twice reads it once.
 */
const running = new Map<string, Promise<AdoptResult>>();

export async function adoptResult(
  deps: AdoptDeps,
  taskId: string,
  card: LabCard,
): Promise<AdoptResult> {
  const done = await adoptedFiles(deps, taskId);
  if (done.length > 0) return { ready: true, files: done };
  const already = running.get(taskId);
  if (already) return already;
  const work = read(deps, taskId, card).finally(() => running.delete(taskId));
  running.set(taskId, work);
  return work;
}

async function read(deps: AdoptDeps, taskId: string, card: LabCard): Promise<AdoptResult> {
  const sources = (card.files ?? []).filter((f) => READABLE.test(f.name)).slice(0, MAX_INPUTS);
  const inputs: { name: string; hostPath: string }[] = [];
  let bytes = 0;
  for (const f of sources) {
    const stored = await deps.files.get(f.id);
    if (!stored || stored.taskId !== taskId) continue;
    bytes += stored.sizeBytes;
    if (bytes > MAX_INPUT_BYTES) break;
    inputs.push({ name: stored.name, hostPath: deps.files.filePath(stored) });
  }
  // A result that left no file is not turned away: its numbers are built again on the bench.
  const dir = await mkdtemp(join(tmpdir(), 'adopt-'));
  try {
    // Only what the bench needs to describe the result: never the whole card.
    const brief = {
      title: card.title,
      engine: card.engine,
      domain: card.domain,
      params: card.params ?? {},
      // The numbers the result reported: the bench puts them on its model as claims and
      // measures them itself, so a card's own figures are checked, not believed.
      summary: card.summary ?? {},
    };
    const cardPath = join(dir, 'card.json');
    await writeFile(cardPath, JSON.stringify(brief), 'utf8');
    const result = await deps.runner.run({
      code: CODE,
      inputs: [...inputs, { name: 'card.json', hostPath: cardPath }],
      image: PROVEBENCH_IMAGE,
      limits: { timeoutMs: 180_000 },
    });
    try {
      if (result.status !== 'succeeded') {
        return { ready: false, files: [], error: failure(result.stderr, result.status) };
      }
      const stored: string[] = [];
      for (const out of result.outputs) {
        await deps.files.put(taskId, ADOPT_STEP, out.name, out.path);
        stored.push(out.name);
      }
      if (!stored.includes('scene.json')) {
        return { ready: false, files: stored, error: 'The bench wrote no scene.' };
      }
      return { ready: true, files: stored, summary: parse(result.stdout) };
    } finally {
      await result.cleanup();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The reason the bench prints as JSON on its last line, or the tail of what it said. */
function failure(stderr: string, status: string): string {
  const lines = stderr.trim().split('\n');
  for (const line of lines.slice(-3).reverse()) {
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && 'error' in parsed) {
        return String((parsed as { error: unknown }).error);
      }
    } catch {
      // Not the line with the reason on it.
    }
  }
  return `The bench ${status} while reading this result: ${lines.slice(-2).join(' ').slice(0, 300)}`;
}

function parse(stdout: string): unknown {
  const line = stdout.trim().split('\n').at(-1) ?? '';
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}
