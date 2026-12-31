import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** Where a bench shows on a bot's computer: its files, and the Provebench window to open on it. */
export interface BenchScreen {
  /** Copies a file from Reality's disk into the bot's computer (path under its home). */
  copyIn(botId: string, hostPath: string, path: string): Promise<void>;
  /** Brings a program on the bot's desktop to the front: the browser, or Provebench on a bench. */
  show(botId: string, app: 'browser' | 'provebench', bench?: string): Promise<void>;
}

export interface BenchSource {
  /** The output folder of the bench while it still runs; undefined once it ended. */
  liveDir(): string | undefined;
  /** The files it left, once stored. */
  stored(): Promise<{ name: string; path: string }[]>;
  /** Whether the task is over (done, failed or stopped). */
  over(): Promise<boolean>;
}

const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
/** Files still being written (the bench writes each to a .tmp and renames it). */
const PARTIAL = /\.(tmp|part)$/;

/** A bench that only reckons (a price, a torque) has no part to look at: its window stays empty. */
async function showsNothing(scene: string | undefined): Promise<boolean> {
  if (!scene) return false;
  try {
    const { parts } = JSON.parse(await readFile(scene, 'utf8')) as { parts?: unknown };
    return Array.isArray(parts) && !parts.length;
  } catch {
    return false; // half written, or none: it is shown as before
  }
}

/** The bench's folder name on the computer: what it is, and which task it came from. */
export function benchFolder(title: string, taskId: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${slug || 'bench'}-${taskId.replace(/[^a-z0-9]/gi, '').slice(0, 8)}`;
}

/**
 * Puts a bench on the bot's computer while it is built: its files land in ~/workspace/lab/<bench>
 * as they appear (the window streams them, the bot can open the STEP in FreeCAD afterwards), and
 * Provebench opens on it once there is something to show. Ends when the task is over and its
 * stored files are on the computer, or after `maxMs`.
 */
export async function followBench(
  screen: BenchScreen,
  botId: string,
  folder: string,
  source: BenchSource,
  opts: { everyMs?: number; maxMs?: number } = {},
): Promise<{ copied: number; shown: boolean }> {
  const every = opts.everyMs ?? 1500;
  const until = Date.now() + (opts.maxMs ?? 30 * 60_000);
  const seen = new Map<string, string>();
  let copied = 0;
  let shown = false;
  const put = async (name: string, path: string) => {
    if (!SAFE_FILE.test(name) || PARTIAL.test(name)) return;
    const s = await stat(path).catch(() => null);
    if (!s?.isFile()) return;
    const mark = `${s.size}:${s.mtimeMs}`;
    if (seen.get(name) === mark) return;
    // A file replaced while it was copied comes again on the next round.
    const ok = await screen.copyIn(botId, path, `~/workspace/lab/${folder}/${name}`).then(
      () => true,
      () => false,
    );
    if (!ok) return;
    seen.set(name, mark);
    copied++;
  };
  const open = async (scene: string | undefined) => {
    if (shown || !seen.has('live.json') || (await showsNothing(scene))) return;
    shown = true;
    await screen.show(botId, 'provebench', folder).catch(() => undefined);
  };
  while (Date.now() < until) {
    // Asked first: a bench that ended during this round still gets its stored files below.
    const over = await source.over();
    const dir = source.liveDir();
    if (dir && !over) {
      const names = await readdir(dir).catch(() => [] as string[]);
      // live.json last: when the window reads it, the files it names are there.
      for (const n of names.filter((n) => n !== 'live.json')) await put(n, join(dir, n));
      if (names.includes('live.json')) await put('live.json', join(dir, 'live.json'));
      await open(names.includes('scene.json') ? join(dir, 'scene.json') : undefined);
    } else if (over) {
      const files = await source.stored();
      for (const f of files.filter((f) => f.name !== 'live.json')) await put(f.name, f.path);
      const live = files.find((f) => f.name === 'live.json');
      if (live) await put(live.name, live.path);
      await open(files.find((f) => f.name === 'scene.json')?.path);
      break;
    }
    await new Promise((r) => setTimeout(r, every));
  }
  return { copied, shown };
}
