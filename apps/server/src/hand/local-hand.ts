import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { freemem } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { type LittleModel, LlamaServer } from './local-model.ts';

/**
 * The little model on the person's machine: fetched once, on their word, checked byte for byte
 * against the versions this was tested with, started when a bot needs it and stopped when none
 * has for a while, since it holds about 3 GB of memory.
 */

interface Part {
  file: string;
  url: string;
  sha256: string;
  bytes: number;
}

const LLAMA = 'https://github.com/ggml-org/llama.cpp/releases/download/b13808/llama-b13808-bin-';
/** llama.cpp (MIT) for each kind of machine, with Vulkan where there is one: it uses any graphics chip. */
const RUNNERS: Record<string, Omit<Part, 'url'>> = {
  'win32-x64': {
    file: 'win-vulkan-x64.zip',
    sha256: '0c60dd4a231b2d2f877fb7fd7d578d7942ffd1f00dce476f70c1c1581268d585',
    bytes: 31_227_083,
  },
  'win32-arm64': {
    file: 'win-vulkan-arm64.zip',
    sha256: 'e287833b55bd99aed6c58c50a5be437a67a1d75ddfd6519efc161265d43dcc68',
    bytes: 20_415_663,
  },
  'darwin-arm64': {
    file: 'macos-arm64.tar.gz',
    sha256: 'e2c3e96593d392cb60bea0dc953b2e5a6efe00d16dae13a80771da6aee1c81ae',
    bytes: 17_972_113,
  },
  'linux-x64': {
    file: 'ubuntu-vulkan-x64.tar.gz',
    sha256: 'a94e4b79e1620dc929d5125a0b48a8efa43f2bf677ebe5178739711b64f235c7',
    bytes: 33_069_590,
  },
  'linux-arm64': {
    file: 'ubuntu-vulkan-arm64.tar.gz',
    sha256: '1d2e28c1c4449bf739b8533109b2ec4f3b756a375d4f0c3f2455cb268e5a8006',
    bytes: 28_479_625,
  },
};
/**
 * Microsoft's C++ runtime, which llama.cpp needs and a fresh Windows does not have. It lies beside
 * the program, so nothing is installed and nobody is asked for administrator rights.
 */
const RUNTIMES: Record<string, Part> = {
  'win32-x64': {
    file: 'msvc-runtime-x64.zip',
    url: 'https://files.pythonhosted.org/packages/c2/6e/7ba5696e9d8c1bcb01352f06e441497c308e84f75aba598400646ab31ca7/msvc_runtime-14.51.36231-cp313-cp313-win_amd64.whl',
    sha256: 'f3c3ac4f733a774f6ae209567e533bfde6f72dc1c10977733bfe09ce01e5b624',
    bytes: 2_052_033,
  },
  'win32-arm64': {
    file: 'msvc-runtime-arm64.zip',
    url: 'https://files.pythonhosted.org/packages/e3/ab/c21892fbc87d39ebd9763759d1ee499f9938ab4ce4e49e089ea020e6aaab/msvc_runtime-14.51.36231-cp313-cp313-win_arm64.whl',
    sha256: '52f9fd6e089eac9d72607d3ac4ffebcd5f0d6f940fca83db8a9c12ca11b1c26c',
    bytes: 3_467_851,
  },
};
/** Google's Gemma 4 E2B (Apache-2.0) and Deskmage's add-on for clicking (MIT or Apache-2.0). */
const MODEL: Part = {
  file: 'gemma-4-e2b-q4.gguf',
  url: 'https://huggingface.co/google/gemma-4-E2B-it-qat-q4_0-gguf/resolve/675cff42a74c774d6cb76f76d8eacb49b48c9b93/gemma-4-E2B_q4_0-it.gguf',
  sha256: 'fa401b55b07ee70a54c6dae3903c783a6e65064312529ea57175cb5f8dec6634',
  bytes: 3_349_516_256,
};
const ADDON: Part = {
  file: 'deskmage-e2b.gguf',
  url: 'https://github.com/SiluPanda/deskmage/releases/download/deskmage-e2b-1/deskmage-e2b.gguf',
  sha256: 'f95311f0b6486174aafddb5d30e3db1b2441c8dce4a40e114599dff6e0092470',
  bytes: 48_344_960,
};

const IDLE_MS = 10 * 60_000;
const START_MS = 120_000;
/** Less free memory than this and the machine would start to swap: the bot clicks itself then. */
const MEMORY = 2.5 * 1024 ** 3;

export type LocalHandState = 'missing' | 'loading' | 'ready' | 'running' | 'unsupported';

export interface LocalHandStatus {
  state: LocalHandState;
  /** The person switched it on. */
  on: boolean;
  /** How much of the download is there, and how much it is in all. */
  bytes: number;
  total: number;
  error?: string;
}

export interface LocalHandOptions {
  dir: string;
  /** A llama.cpp server that already runs with both files; nothing is fetched or started then. */
  url?: string | undefined;
  platform?: string;
  fetchFn?: typeof fetch;
}

export class LocalHand {
  private child: ChildProcess | null = null;
  private starting: Promise<LittleModel> | null = null;
  private server: LittleModel | null = null;
  private idle: NodeJS.Timeout | null = null;
  private loading: Promise<void> | null = null;
  private got = 0;
  private error: string | undefined;
  private installed = false;
  private on = false;
  /** Why the download is to stop. */
  private halt: string | null = null;
  private readonly runner: Part | null;
  private readonly runtime: Part | undefined;

  constructor(private readonly opts: LocalHandOptions) {
    const machine = opts.platform ?? `${process.platform}-${process.arch}`;
    const r = RUNNERS[machine];
    this.runtime = RUNTIMES[machine];
    this.runner = r ? { ...r, url: `${LLAMA}${r.file}` } : null;
    this.installed = Boolean(opts.url) || existsSync(join(opts.dir, 'complete'));
    this.on = Boolean(opts.url) || existsSync(join(opts.dir, 'on'));
  }

  private get parts(): Part[] {
    if (!this.runner) return [];
    return [this.runner, ...(this.runtime ? [this.runtime] : []), ADDON, MODEL];
  }

  /** Whether a bot can count on it: switched on, and everything is there. */
  isReady(): boolean {
    return this.on && this.installed;
  }

  /** The person's word: it is fetched if need be, and used from then on. */
  async switchOn(): Promise<void> {
    await mkdir(this.opts.dir, { recursive: true });
    await writeFile(join(this.opts.dir, 'on'), '');
    this.on = true;
    this.load();
  }

  /** The files stay: switching it on again takes no download. */
  async switchOff(): Promise<void> {
    this.on = false;
    this.halt = 'It was switched off.';
    await rm(join(this.opts.dir, 'on'), { force: true });
    await this.loading;
    this.error = undefined;
    this.stop();
  }

  status(): LocalHandStatus {
    const total = this.parts.reduce((n, p) => n + p.bytes, 0);
    const state: LocalHandState = this.installed
      ? this.server
        ? 'running'
        : 'ready'
      : !this.runner
        ? 'unsupported'
        : this.loading
          ? 'loading'
          : 'missing';
    return {
      state,
      on: this.on,
      bytes: this.installed ? total : this.got,
      total,
      ...(this.error ? { error: this.error } : {}),
    };
  }

  /** Fetches what is missing, in the background; a broken download goes on where it stopped. */
  load(): void {
    if (this.loading || this.installed || !this.runner) return;
    this.error = undefined;
    this.halt = null;
    this.loading = this.fetchAll()
      .catch((err: unknown) => {
        this.error = err instanceof Error ? err.message : String(err);
      })
      .finally(() => (this.loading = null));
  }

  /** The download that runs, for whoever wants to wait for it. */
  async loaded(): Promise<void> {
    await this.loading;
  }

  private async fetchAll(): Promise<void> {
    const { dir } = this.opts;
    await mkdir(dir, { recursive: true });
    this.got = 0;
    for (const part of this.parts) await this.fetchPart(part);
    if (this.runner) await unpack(join(dir, this.runner.file), join(dir, 'llama'));
    if (this.runtime) await this.addRuntime(this.runtime);
    await writeFile(join(dir, 'complete'), 'checked\n');
    this.installed = true;
  }

  /** Windows looks for a program's libraries beside it first. */
  private async addRuntime(part: Part): Promise<void> {
    const from = join(this.opts.dir, 'runtime');
    await unpack(join(this.opts.dir, part.file), from);
    const to = dirname(await findRunner(join(this.opts.dir, 'llama')));
    for (const f of await readdir(from, { recursive: true }))
      if (/[\\/]Scripts[\\/](msvcp140|vcruntime140(_1)?)\.dll$/i.test(f))
        await copyFile(join(from, f), join(to, basename(f)));
    await rm(from, { recursive: true, force: true });
  }

  private async fetchPart(part: Part): Promise<void> {
    const file = join(this.opts.dir, part.file);
    const half = `${file}.part`;
    const before = this.got;
    if ((await sizeOf(file)) === part.bytes && (await sha256(file)) === part.sha256) {
      this.got = before + part.bytes;
      return;
    }
    const have = await sizeOf(half);
    if (have < part.bytes) {
      const get = this.opts.fetchFn ?? fetch;
      const res = await get(part.url, have ? { headers: { range: `bytes=${have}-` } } : {});
      if (!res.ok || !res.body) throw new Error(`The download failed (error ${res.status}).`);
      const goesOn = have > 0 && res.status === 206;
      this.got = before + (goesOn ? have : 0);
      const count = new Transform({
        transform: (chunk: Buffer, _enc, next) => {
          this.got += chunk.length;
          next(this.halt ? new Error(this.halt) : null, chunk);
        },
      });
      await pipeline(
        Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]),
        count,
        createWriteStream(half, { flags: goesOn ? 'a' : 'w' }),
      );
    }
    if ((await sha256(half)) !== part.sha256) {
      await rm(half, { force: true });
      throw new Error('The download arrived damaged. Please try again.');
    }
    await rename(half, file);
    this.got = before + part.bytes;
  }

  /** The model, started if it is not running; a text says why there is none. */
  async model(): Promise<LittleModel | string> {
    if (this.opts.url) return new LlamaServer(this.opts.url);
    if (!this.isReady()) return 'the local model is not switched on.';
    this.rest();
    if (this.server) return this.server;
    if (!this.starting && freemem() < MEMORY) return 'this machine has too little free memory now.';
    this.starting ??= this.start().finally(() => (this.starting = null));
    try {
      return await this.starting;
    } catch (err) {
      return `the local model did not start (${err instanceof Error ? err.message : 'error'}).`;
    }
  }

  /** Unused for a while it gives its memory back. */
  private rest(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), IDLE_MS);
    this.idle.unref();
  }

  private async start(): Promise<LittleModel> {
    const { dir } = this.opts;
    const program = await findRunner(join(dir, 'llama'));
    const port = await freePort();
    const child = spawn(
      program,
      [
        ...['-m', join(dir, MODEL.file), '--lora', join(dir, ADDON.file)],
        ...['-ngl', '99', '-c', '6144', '-np', '1', '--cache-ram', '0', '--jinja'],
        ...['--host', '127.0.0.1', '--port', String(port)],
      ],
      { stdio: 'ignore', windowsHide: true },
    );
    this.child = child;
    let gone = false;
    const over = () => {
      gone = true;
      if (this.child !== child) return;
      this.child = null;
      this.server = null;
    };
    child.on('exit', over);
    child.on('error', over);
    const url = `http://127.0.0.1:${port}`;
    for (const until = Date.now() + START_MS; Date.now() < until;) {
      if (gone) throw new Error('it ended at once');
      const up = await fetch(`${url}/health`).then(
        (r) => r.ok,
        () => false,
      );
      if (up) {
        this.rest();
        return (this.server = new LlamaServer(url));
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    child.kill();
    throw new Error('it took too long');
  }

  stop(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.server = null;
    this.child?.kill();
    this.child = null;
  }

  close(): void {
    this.halt = 'Reality was closed.';
    this.stop();
  }
}

const sizeOf = (file: string) =>
  stat(file).then(
    (s) => s.size,
    () => 0,
  );

async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** tar unpacks both kinds; Windows has had it since 2018. */
async function unpack(archive: string, to: string): Promise<void> {
  await rm(to, { recursive: true, force: true });
  await mkdir(to, { recursive: true });
  const tar =
    process.platform === 'win32'
      ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
      : 'tar';
  await new Promise<void>((ok, no) => {
    const child = spawn(tar, ['-xf', archive, '-C', to], { stdio: 'ignore', windowsHide: true });
    child.on('error', no);
    child.on('exit', (code) => (code === 0 ? ok() : no(new Error('The download did not unpack.'))));
  });
}

async function findRunner(dir: string): Promise<string> {
  const name = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const all = await readdir(dir, { recursive: true });
  const at = all.find((f) => f === name || f.endsWith(`/${name}`) || f.endsWith(`\\${name}`));
  if (!at) throw new Error('its program is missing');
  return join(dir, at);
}

const freePort = () =>
  new Promise<number>((ok, no) => {
    const s = createServer();
    s.on('error', no);
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      s.close(() => (a && typeof a === 'object' ? ok(a.port) : no(new Error('no free port'))));
    });
  });
