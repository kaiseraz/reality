import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Limits {
  cpus: number;
  memoryMb: number;
  pids: number;
  timeoutMs: number;
  /** Combined size cap for files written to /output. */
  maxOutputBytes: number;
  maxOutputFiles: number;
  /** Size of the writable in-memory /tmp. */
  tmpMb: number;
}

export const DEFAULT_LIMITS: Limits = {
  cpus: 1,
  memoryMb: 512,
  pids: 64,
  timeoutMs: 60_000,
  maxOutputBytes: 50 * 1024 * 1024,
  maxOutputFiles: 20,
  tmpMb: 64,
};

const MAX_STREAM_BYTES = 256 * 1024;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,149}$/;

export interface RunInput {
  /** File name inside /input. */
  name: string;
  hostPath: string;
}

/**
 * A host directory (bind mount) or a Docker volume. Volumes live inside Docker's VM,
 * which on Windows/macOS is far faster for many small files (capability layers).
 */
export type Mount =
  { hostPath: string; containerPath: string } | { volume: string; containerPath: string };

const SAFE_VOLUME = /^reality-[a-z0-9][a-z0-9_.-]{0,100}$/;
/**
 * Volumes Reality makes carry the database they belong to: several Reality instances (and test
 * databases) share one Docker host, and each may clean up only what is its own.
 */
export const VOLUME_OWNER_LABEL = 'reality.db';
const SAFE_OWNER = /^[A-Za-z0-9_.-]{1,63}$/;

const SAFE_RUNTIME = /^[a-z][a-z0-9._-]{0,63}$/;

function mountArg(m: Mount, readonly: boolean): string {
  const ro = readonly ? ',readonly' : '';
  if ('volume' in m) {
    if (!SAFE_VOLUME.test(m.volume)) throw new Error(`Unsafe volume name: ${m.volume}`);
    return `type=volume,source=${m.volume},target=${m.containerPath}${ro}`;
  }
  return `type=bind,source=${m.hostPath},target=${m.containerPath}${ro}`;
}

export interface RunRequest {
  code: string;
  inputs?: RunInput[];
  /** Additional read-only mounts (e.g. tested capability layers in M5). */
  readOnlyMounts?: Mount[];
  /**
   * Writable bind mounts. Only the trusted capability installer uses these (to build a
   * capability layer); analysis code never gets one.
   */
  writableMounts?: Mount[];
  /**
   * 'none' (default) or 'egress'. Egress is used only by the capability engine to
   * download wheels with pip — no package code runs during that step.
   */
  network?: 'none' | 'egress';
  /** Extra environment for the container. Never derived from the host environment. */
  env?: Record<string, string>;
  /**
   * Names of variables the container takes from the docker client's own environment, so a
   * secret's value never appears on a command line or in a process list.
   */
  passEnv?: string[];
  /** Another sandbox image than the default (Node servers). Same lockdown. */
  image?: string;
  /** Join this internal Docker network instead of having none. Its only way out is the gateway. */
  networkName?: string;
  /** Start under this container name (a tool server's name is on the gateway's list beforehand). */
  name?: string;
  /**
   * Survives a server restart: the run goes on in a detached container named after this key
   * and its code, and a run asked for again finds it still running, or its finished result.
   */
  durable?: string;
  limits?: Partial<Limits>;
}

export interface OutputFile {
  name: string;
  path: string;
  sizeBytes: number;
}

export interface RunResult {
  runId: string;
  image: string;
  exitCode: number | null;
  status: 'succeeded' | 'failed' | 'timed_out' | 'killed' | 'output_rejected';
  stdout: string;
  stderr: string;
  durationMs: number;
  outputs: OutputFile[];
  /** Why outputs were rejected, if they were. */
  outputErrors: string[];
  /** Host directory holding outputs; call cleanup() when done with them. */
  workDir: string;
  /** A durable run found again after a restart, running or finished, instead of started. */
  resumed?: boolean;
  cleanup: () => Promise<void>;
}

/** What a durable run left when it ended, kept next to its outputs. */
interface DurableDone {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export class SandboxUnavailableError extends Error {}

/** Docker may not be on PATH for processes started before it was installed. */
export function resolveDockerBin(configured?: string): string {
  if (configured) return configured;
  const windowsDefault = 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe';
  if (process.platform === 'win32' && existsSync(windowsDefault)) return windowsDefault;
  return 'docker';
}

function exec(
  bin: string,
  args: string[],
  opts: { stdin?: string; timeoutMs?: number } = {},
): Promise<{ code: number | null; stdout: string; stderr: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    // No shell: arguments are passed verbatim, nothing is interpreted.
    const child = spawn(bin, args, { shell: false, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let truncated = false;
    const append = (current: string, chunk: Buffer) => {
      if (current.length >= MAX_STREAM_BYTES) {
        truncated = true;
        return current;
      }
      const next = current + chunk.toString('utf8');
      if (next.length > MAX_STREAM_BYTES) truncated = true;
      return next.slice(0, MAX_STREAM_BYTES);
    };
    child.stdout.on('data', (c: Buffer) => (stdout = append(stdout, c)));
    child.stderr.on('data', (c: Buffer) => (stderr = append(stderr, c)));
    // A stalled Docker must not stall everything behind it: nothing here waits without an end.
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      setTimeout(
        () =>
          resolve({ code: null, stdout, stderr: `${stderr}\nDocker did not answer.`, truncated }),
        5000,
      ).unref();
    }, opts.timeoutMs ?? 120_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, truncated });
    });
    if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
    else child.stdin.end();
  });
}

/** Kept free of long runs, so that a short check never waits for an hour of computing. */
const KEPT_FOR_QUICK = 2;

/**
 * The line in front of the lab. A team asks for a dozen strength runs at once; started together
 * they share the cpus until each of them is out of time. So as many run as there are cpus for,
 * the rest wait their turn, and a run's time only counts from when it starts.
 */
interface Place {
  cpus: number;
  mb: number;
  quick: boolean;
  go: () => void;
}

export class RunLine {
  private used = 0;
  private usedMb = 0;
  private readonly waiting: Place[] = [];

  constructor(
    private cpus: number,
    private memoryMb = Infinity,
  ) {}

  /** The machine has another number of cpus, or less memory for runs, than was thought. */
  resize(cpus: number, memoryMb?: number): void {
    if (cpus > 0) this.cpus = cpus;
    if (memoryMb && memoryMb > 0) this.memoryMb = memoryMb;
    this.next();
  }

  get running(): number {
    return this.used;
  }
  get inLine(): number {
    return this.waiting.length;
  }

  /** Waits for a place and returns how to give it back. `now`: it runs already, only count it. */
  async take(
    cpus: number,
    opts: { quick?: boolean; now?: boolean; memoryMb?: number } = {},
  ): Promise<() => void> {
    const quick = opts.quick ?? false;
    const mb = opts.memoryMb ?? 0;
    if (!opts.now && (this.inLineBefore(quick) || !this.fits(cpus, mb, quick))) {
      await new Promise<void>((go) => {
        const at = quick ? this.waiting.findIndex((w) => !w.quick) : -1;
        this.waiting.splice(at < 0 ? this.waiting.length : at, 0, { cpus, mb, quick, go });
      });
    } else {
      this.used += cpus;
      this.usedMb += mb;
    }
    let given = false;
    return () => {
      if (given) return;
      given = true;
      this.used -= cpus;
      this.usedMb -= mb;
      this.next();
    };
  }

  private inLineBefore(quick: boolean): boolean {
    return this.waiting.some((w) => w.quick || !quick);
  }

  private fits(cpus: number, mb: number, quick: boolean): boolean {
    // Alone, anything may run: a run bigger than the machine would wait forever.
    if (this.used === 0) return true;
    if (!quick && this.usedMb + mb > this.memoryMb) return false;
    return this.used + cpus <= this.cpus - (quick ? 0 : KEPT_FOR_QUICK);
  }

  private next(): void {
    for (let w = this.waiting[0]; w && this.fits(w.cpus, w.mb, w.quick); w = this.waiting[0]) {
      this.waiting.shift();
      this.used += w.cpus;
      this.usedMb += w.mb;
      w.go();
    }
  }
}

/**
 * Runs untrusted Python in a locked-down container (see ADR 0004):
 * no network, read-only root filesystem, non-root user, all capabilities dropped,
 * no privilege escalation, CPU/memory/PID/time limits, and an empty environment.
 * Inputs are copied into a per-run directory mounted read-only; only /output and a
 * small /tmp are writable. Code arrives on stdin, never as a shell string.
 */
/** The label a run container carries its deadline in (ms since epoch); sessions carry none. */
export const DEADLINE_LABEL = 'reality.deadline';
/** How long past its own limit a run may go before a sweep kills it. */
const DEADLINE_GRACE_MS = 60_000;

export class DockerRunner {
  readonly bin: string;

  constructor(
    readonly image: string,
    opts: { dockerBin?: string; workRoot?: string; runtime?: string; owner?: string } = {},
  ) {
    this.bin = resolveDockerBin(opts.dockerBin);
    if (opts.owner !== undefined && !SAFE_OWNER.test(opts.owner)) {
      throw new Error(`Unsafe volume owner: ${opts.owner}`);
    }
    this.owner = opts.owner;
    this.workRoot = opts.workRoot ?? join(tmpdir(), 'reality-runs');
    if (opts.runtime !== undefined && !SAFE_RUNTIME.test(opts.runtime)) {
      throw new Error(`Unsafe container runtime name: ${opts.runtime}`);
    }
    this.runtime = opts.runtime;
  }

  private readonly workRoot: string;
  /** The database whose volumes this runner makes (their owner label). */
  readonly owner: string | undefined;
  /** Output folders of durable runs still going, by their durable key. */
  private readonly live = new Map<string, string>();

  /** Where a durable run still going writes its output, to watch it; undefined once it ended. */
  liveOutput(durable: string): string | undefined {
    return this.live.get(durable);
  }
  /** OCI runtime for sandboxes, e.g. "runsc" (gVisor): a user-space kernel between code and host. */
  readonly runtime: string | undefined;

  /** Throws SandboxUnavailableError if Docker or the image is missing. */
  async check(): Promise<void> {
    let result;
    try {
      result = await exec(this.bin, ['image', 'inspect', '--format', '{{.Id}}', this.image]);
    } catch (err) {
      throw new SandboxUnavailableError(`Docker is not available: ${(err as Error).message}`);
    }
    if (result.code !== 0) {
      throw new SandboxUnavailableError(
        `Sandbox image ${this.image} not found or Docker not running. Run: npm run sandbox:build`,
      );
    }
    if (this.runtime) {
      // A configured runtime that is missing must stop runs, not silently weaken isolation.
      const info = await exec(this.bin, ['info', '--format', '{{json .Runtimes}}']);
      const runtimes = info.code === 0 ? Object.keys(JSON.parse(info.stdout || '{}')) : [];
      if (!runtimes.includes(this.runtime)) {
        throw new SandboxUnavailableError(
          `Container runtime "${this.runtime}" is not installed in Docker (available: ${runtimes.join(', ') || 'none'}).`,
        );
      }
    }
  }

  /** Whether an image is there (the Node image is built on purpose, like the others). */
  async imageExists(name: string): Promise<boolean> {
    try {
      await exec(this.bin, ['image', 'inspect', name]);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * What Docker says an image actually is. A tag is a name somebody can reuse; this is the
   * build. Anything that trusts an image because it passed a test once has to know whether the
   * bytes under the tag are still the ones that passed.
   */
  async imageId(name: string): Promise<string> {
    const r = await exec(this.bin, ['image', 'inspect', '--format', '{{.Id}}', name]);
    return r.code === 0 ? r.stdout.trim() : '';
  }

  async volumeExists(name: string): Promise<boolean> {
    if (!SAFE_VOLUME.test(name)) return false;
    const r = await exec(this.bin, ['volume', 'inspect', '--format', '{{.Name}}', name]);
    return r.code === 0;
  }

  /**
   * Makes a volume with its owner's label before anything is written to it; one that exists
   * already is left as it is. Docker would make it unlabelled at the first mount.
   */
  async ensureVolume(name: string): Promise<void> {
    if (!SAFE_VOLUME.test(name)) throw new Error(`Unsafe volume name: ${name}`);
    if (!this.owner) return;
    await exec(this.bin, [
      'volume',
      'create',
      '--label',
      `${VOLUME_OWNER_LABEL}=${this.owner}`,
      name,
    ]);
  }

  /** This owner's volumes with when each was made. */
  async ownVolumes(owner = this.owner): Promise<{ name: string; createdAt: number }[]> {
    if (!owner || !SAFE_OWNER.test(owner)) return [];
    const ls = await exec(this.bin, [
      'volume',
      'ls',
      '-q',
      '--filter',
      `label=${VOLUME_OWNER_LABEL}=${owner}`,
    ]);
    const names = ls.stdout
      .split('\n')
      .map((s) => s.trim())
      .filter((n) => SAFE_VOLUME.test(n));
    if (ls.code !== 0 || names.length === 0) return [];
    const info = await exec(this.bin, [
      'volume',
      'inspect',
      '--format',
      '{{.Name}} {{.CreatedAt}}',
      ...names,
    ]);
    return info.stdout
      .split('\n')
      .map((l) => l.trim().split(' '))
      .filter((p) => p.length >= 2 && SAFE_VOLUME.test(p[0] ?? ''))
      .map(([name, ...when]) => ({
        name: name ?? '',
        createdAt: Date.parse(when.join(' ')) || Date.now(),
      }));
  }

  async removeVolume(name: string): Promise<void> {
    if (!SAFE_VOLUME.test(name)) throw new Error(`Unsafe volume name: ${name}`);
    await exec(this.bin, ['volume', 'rm', '-f', name]);
  }

  /**
   * A long-lived, interactive sandbox process (e.g. an MCP server speaking over stdio).
   * Same isolation as run(); the caller spawns `command args` and talks to its stdio.
   * `argv` is the program inside the container; code never passes through a shell.
   */
  async session(req: Omit<RunRequest, 'code'> & { argv: string[] }) {
    const prepared = await this.prepare({ ...req, code: '' });
    return {
      command: this.bin,
      args: [...prepared.args, ...req.argv],
      name: prepared.name,
      outputDir: prepared.outputDir,
      kill: () =>
        exec(this.bin, ['kill', prepared.name]).then(
          () => undefined,
          () => undefined,
        ),
      cleanup: () => rm(prepared.workDir, { recursive: true, force: true }),
    };
  }

  private line: RunLine | undefined;

  /** The line in front of this runner, as long as Docker has cpus. */
  runLine(): RunLine {
    if (this.line) return this.line;
    // This machine's own count to begin with: Docker may take seconds to answer, or have fewer.
    const line = new RunLine(cpus().length);
    this.line = line;
    void exec(this.bin, ['info', '--format', '{{.NCPU}} {{.MemTotal}}'], {
      timeoutMs: 20_000,
    }).then(
      (r) => {
        const [n, bytes] = r.stdout.trim().split(' ').map(Number);
        // The bots' computers live in the same memory: this much of it is for runs.
        line.resize(n ?? 0, ((bytes ?? 0) / 1024 ** 2) * 0.4);
      },
      () => undefined,
    );
    return line;
  }

  private lastSweep = 0;

  /**
   * Kills every run container past its deadline. The kill at a run's limit comes from this
   * process; when the process dies first (a crash, a restart, a test runner stopping a worker),
   * the container would compute on for hours and take the cpus from every run after it. Each
   * run carries its deadline as a label, so whichever process comes next stops it.
   */
  async sweep(now = Date.now(), only?: string): Promise<string[]> {
    const listed = await exec(this.bin, [
      'ps',
      '--filter',
      `label=${DEADLINE_LABEL}`,
      ...(only ? ['--filter', `name=^${only}$`] : []),
      '--format',
      `{{.Names}}\t{{.Label "${DEADLINE_LABEL}"}}`,
    ]).catch(() => null);
    if (!listed || listed.code !== 0) return [];
    const overdue = listed.stdout
      .split('\n')
      .map((line) => line.trim().split('\t'))
      .filter(([name, deadline]) => name && Number(deadline) > 0 && Number(deadline) < now)
      .map(([name]) => name as string);
    await Promise.all(overdue.map((name) => exec(this.bin, ['kill', name]).catch(() => undefined)));
    return overdue;
  }

  /** A sweep at most once a minute, never in the way of the run that asked. */
  private sweepNow(): void {
    if (Date.now() - this.lastSweep < 60_000) return;
    this.lastSweep = Date.now();
    void this.sweep().catch(() => undefined);
  }

  async run(req: RunRequest): Promise<RunResult> {
    this.sweepNow();
    if (req.durable) return this.runDurable(req, req.durable);
    const limits = { ...DEFAULT_LIMITS, ...req.limits };
    const leave = await this.runLine().take(limits.cpus, {
      quick: true,
      memoryMb: limits.memoryMb / 2,
    });
    try {
      const {
        runId,
        workDir,
        outputDir,
        name,
        args: prefix,
      } = await this.prepare(req, undefined, {
        deadline: Date.now() + limits.timeoutMs + DEADLINE_GRACE_MS,
      });
      const args = [
        ...prefix,
        'python',
        '-I', // isolated mode: ignore PYTHON* env vars and the user site directory
        '-',
      ];
      return await this.execute(req, limits, { runId, workDir, outputDir, name, args });
    } finally {
      leave();
    }
  }

  /**
   * A run that outlives the server: the container runs detached, its code read from /input,
   * and what it printed and its exit code are kept next to its outputs once it ends. Asked for
   * again (the task resumed after a restart), it is found by its key: still running, it is
   * waited for with the time it has left; finished, its result is taken as it is.
   */
  private async runDurable(req: RunRequest, durable: string): Promise<RunResult> {
    const limits = { ...DEFAULT_LIMITS, ...req.limits };
    const image = req.image ?? this.image;
    const key = createHash('sha256')
      .update(
        JSON.stringify([
          durable,
          image,
          req.code,
          req.readOnlyMounts ?? [],
          req.limits ?? {},
          req.env ?? {},
        ]),
      )
      .digest('hex')
      .slice(0, 24);
    const name = `reality-lab-${key}`;
    const workDir = join(this.workRoot, `lab-${key}`);
    const outputDir = join(workDir, 'output');
    const doneFile = join(workDir, 'done.json');
    const result = async (d: DurableDone, resumed: boolean): Promise<RunResult> => {
      const { outputs, errors } = await this.collectOutputs(outputDir, limits);
      const status: RunResult['status'] = d.timedOut
        ? 'timed_out'
        : d.exitCode === 137
          ? 'killed'
          : d.exitCode !== 0
            ? 'failed'
            : errors.length > 0
              ? 'output_rejected'
              : 'succeeded';
      return {
        runId: randomUUID(),
        image,
        exitCode: d.exitCode,
        status,
        stdout: d.stdout,
        stderr: d.stderr,
        durationMs: d.durationMs,
        outputs: errors.length > 0 ? [] : outputs,
        outputErrors: errors,
        workDir,
        resumed,
        cleanup: () => rm(workDir, { recursive: true, force: true }),
      };
    };
    try {
      return await result(JSON.parse(await readFile(doneFile, 'utf8')) as DurableDone, true);
    } catch {
      // Not finished before: it is still running, or it never started.
    }
    const look = () => exec(this.bin, ['inspect', '--format', '{{.State.StartedAt}}', name]);
    let state = await look();
    let resumed = state.code === 0;
    if (resumed && !(await lstat(outputDir).catch(() => null))) {
      // A cleanup cut short (a file held open on Windows, a run stopped midway) left the container
      // but took its output folder: taking that run over could only fail, so it starts afresh.
      await exec(this.bin, ['rm', '-f', name]).catch(() => undefined);
      resumed = false;
    }
    // Few runs use all they may: half of it is what one is counted with.
    const leave = await this.runLine().take(limits.cpus, {
      now: resumed,
      memoryMb: limits.memoryMb / 2,
    });
    try {
      if (!resumed) {
        // It waited its turn: the same run may have been started by another process meanwhile.
        state = await look();
        resumed = state.code === 0;
      }
      return await this.runDetached(req, durable, {
        limits,
        name,
        workDir,
        outputDir,
        doneFile,
        since: resumed ? Date.parse(state.stdout.trim()) || Date.now() : undefined,
        result,
      });
    } finally {
      leave();
    }
  }

  /** The run itself, once it has its place: started, or found again since `since`. */
  private async runDetached(
    req: RunRequest,
    durable: string,
    p: {
      limits: Limits;
      name: string;
      workDir: string;
      outputDir: string;
      doneFile: string;
      since: number | undefined;
      result: (d: DurableDone, resumed: boolean) => Promise<RunResult>;
    },
  ): Promise<RunResult> {
    const { limits, name, workDir, outputDir, doneFile, result } = p;
    const resumed = p.since !== undefined;
    const started = p.since ?? Date.now();
    if (!resumed) {
      await rm(workDir, { recursive: true, force: true });
      const prepared = await this.prepare(
        req,
        { workDir, name, detached: true },
        { deadline: Date.now() + limits.timeoutMs + DEADLINE_GRACE_MS },
      );
      await writeFile(join(prepared.inputDir, 'main.py'), req.code);
      const start = await exec(this.bin, [...prepared.args, 'python', '-I', '/input/main.py']);
      if (start.code !== 0) {
        return result(
          {
            exitCode: start.code,
            stdout: '',
            stderr: start.stderr,
            durationMs: 0,
            timedOut: false,
          },
          false,
        );
      }
    }
    const left = Math.max(5_000, limits.timeoutMs - (Date.now() - started));
    // While it runs, what it has written so far can be watched (the lab bench's live view).
    this.live.set(durable, outputDir);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      void exec(this.bin, ['kill', name]).catch(() => undefined);
    }, left);
    let waited;
    try {
      waited = await exec(this.bin, ['wait', name], { timeoutMs: left + 120_000 });
    } finally {
      clearTimeout(timer);
      this.live.delete(durable);
    }
    const code = Number.parseInt(waited.stdout.trim(), 10);
    const logs = await exec(this.bin, ['logs', name]);
    const done: DurableDone = {
      exitCode: Number.isFinite(code) ? code : null,
      stdout: logs.stdout,
      stderr: logs.stderr + (logs.truncated ? '\n[output truncated]' : ''),
      durationMs: Date.now() - started,
      timedOut,
    };
    await writeFile(doneFile, JSON.stringify(done));
    await exec(this.bin, ['rm', '-f', name]).catch(() => undefined);
    return result(done, resumed);
  }

  /** Per-run directories, copied inputs, and the locked-down `docker run` arguments. */
  private async prepare(
    req: RunRequest,
    fixed?: { workDir: string; name: string; detached: true },
    opts: { deadline?: number } = {},
  ) {
    const limits = { ...DEFAULT_LIMITS, ...req.limits };
    const runId = randomUUID();
    const workDir = fixed?.workDir ?? join(this.workRoot, runId);
    const inputDir = join(workDir, 'input');
    const outputDir = join(workDir, 'output');
    await mkdir(inputDir, { recursive: true });
    await mkdir(outputDir, { recursive: true });
    // A volume written to here may be a new one (a capability's layer): it is made with its label.
    for (const m of req.writableMounts ?? []) if ('volume' in m) await this.ensureVolume(m.volume);
    // The container runs as uid 10001; on Linux hosts the bind mount must be writable by it.
    await chmod(outputDir, 0o777);

    for (const input of req.inputs ?? []) {
      if (!SAFE_NAME.test(input.name)) throw new Error(`Unsafe input name: ${input.name}`);
      await copyFile(input.hostPath, join(inputDir, input.name));
    }

    const name = fixed?.name ?? req.name ?? `reality-run-${runId}`;
    const args = [
      'run',
      ...(fixed?.detached ? ['-d'] : ['--rm', '-i']),
      '--name',
      name,
      // When it must be gone by: a run whose process died is stopped by the next sweep().
      ...(opts.deadline ? ['--label', `${DEADLINE_LABEL}=${Math.round(opts.deadline)}`] : []),
      ...(this.runtime ? ['--runtime', this.runtime] : []),
      '--network',
      req.networkName ?? (req.network === 'egress' ? 'bridge' : 'none'),
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--user',
      '10001:10001',
      '--pids-limit',
      String(limits.pids),
      '--memory',
      `${limits.memoryMb}m`,
      '--memory-swap',
      `${limits.memoryMb}m`,
      '--cpus',
      String(limits.cpus),
      '--tmpfs',
      `/tmp:rw,nosuid,nodev,size=${limits.tmpMb}m`,
      '--mount',
      `type=bind,source=${inputDir},target=/input,readonly`,
      '--mount',
      `type=bind,source=${outputDir},target=/output`,
      ...(req.writableMounts ?? []).flatMap((m) => ['--mount', mountArg(m, false)]),
      ...(req.readOnlyMounts ?? []).flatMap((m) => ['--mount', mountArg(m, true)]),
      '--workdir',
      '/tmp',
      // Explicit, minimal environment; nothing from the host is inherited.
      '--env',
      'HOME=/tmp',
      '--env',
      'MPLCONFIGDIR=/tmp',
      ...Object.entries(req.env ?? {}).flatMap(([k, v]) => ['--env', `${k}=${v}`]),
      ...(req.passEnv ?? []).flatMap((k) => ['--env', k]),
      // The command given is what runs, not what an image starts by itself (a bot computer's desktop).
      '--entrypoint',
      '',
      req.image ?? this.image,
    ];
    return { runId, workDir, inputDir, outputDir, name, args };
  }

  private async execute(
    req: RunRequest,
    limits: Limits,
    p: { runId: string; workDir: string; outputDir: string; name: string; args: string[] },
  ): Promise<RunResult> {
    const { runId, workDir, outputDir, name, args } = p;
    const started = Date.now();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      void exec(this.bin, ['kill', name]).catch(() => undefined);
    }, limits.timeoutMs);
    let result;
    try {
      // The container is killed at its limit; this is for a Docker that no longer answers at all.
      result = await exec(this.bin, args, {
        stdin: req.code,
        timeoutMs: limits.timeoutMs + 120_000,
      });
    } finally {
      clearTimeout(timer);
    }
    const durationMs = Date.now() - started;

    const { outputs, errors } = await this.collectOutputs(outputDir, limits);
    const status: RunResult['status'] = timedOut
      ? 'timed_out'
      : result.code === 137
        ? 'killed' // SIGKILL: memory limit (OOM) or external kill
        : result.code !== 0
          ? 'failed'
          : errors.length > 0
            ? 'output_rejected'
            : 'succeeded';

    return {
      runId,
      image: this.image,
      exitCode: result.code,
      status,
      stdout: result.stdout,
      stderr: result.stderr + (result.truncated ? '\n[output truncated]' : ''),
      durationMs,
      outputs: errors.length > 0 ? [] : outputs,
      outputErrors: errors,
      workDir,
      cleanup: () => rm(workDir, { recursive: true, force: true }),
    };
  }

  /** Accepts only regular files with safe names, within count and size limits. */
  private async collectOutputs(dir: string, limits: Limits) {
    const outputs: OutputFile[] = [];
    const errors: string[] = [];
    let total = 0;
    const entries = await readdir(dir);
    if (entries.length > limits.maxOutputFiles) {
      errors.push(`Too many output files (${entries.length} > ${limits.maxOutputFiles}).`);
      return { outputs, errors };
    }
    for (const entry of entries.sort()) {
      const path = join(dir, entry);
      const info = await lstat(path);
      if (!info.isFile()) {
        errors.push(`Output "${entry}" is not a regular file.`);
        continue;
      }
      if (!SAFE_NAME.test(entry)) {
        errors.push(`Output name "${entry}" is not allowed.`);
        continue;
      }
      total += info.size;
      outputs.push({ name: entry, path, sizeBytes: info.size });
    }
    if (total > limits.maxOutputBytes) {
      errors.push(`Outputs exceed ${limits.maxOutputBytes} bytes.`);
    }
    return { outputs, errors };
  }
}
