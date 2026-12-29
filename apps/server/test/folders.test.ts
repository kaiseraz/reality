import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileStore, StoredFile } from '../src/artifacts/file-store.ts';
import type { Chat, ChatStore } from '../src/chat/store.ts';
import { maxComputers, type BotComputers } from '../src/computer/computers.ts';
import { folderName, folderProblem, ProjectFolders, targetIn } from '../src/projects/folders.ts';

describe('computers on one machine', () => {
  it('leaves room for the machine itself', () => {
    expect(maxComputers(8 * 1024 ** 3)).toBe(2);
    expect(maxComputers(15.8 * 1024 ** 3)).toBe(6);
    expect(maxComputers(32 * 1024 ** 3)).toBe(16);
    // Docker on Windows has only half of it.
    expect(maxComputers(15.8 * 1024 ** 3, 7.67 * 1024 ** 3)).toBe(4);
  });
});

describe('names and places', () => {
  it('refuses drives and system folders', () => {
    expect(folderProblem('relative/path')).toBeTruthy();
    expect(folderProblem(resolve('/'))).toBeTruthy();
    expect(folderProblem(process.platform === 'win32' ? 'C:\\Windows\\x' : '/etc/x')).toBeTruthy();
    expect(folderProblem(resolve('/some/own/folder'))).toBeNull();
  });

  it('makes a folder name of anything', () => {
    expect(folderName('Board: 5/5 "final"?')).toBe('Board 5 5 final');
    expect(folderName('...')).toBe('Project');
    expect(folderName('a'.repeat(100)).length).toBeLessThanOrEqual(48);
  });

  it('keeps every file inside the folder, whatever a bot names it', () => {
    const root = resolve('/project');
    expect(targetIn(root, 'a/b.txt')).toBe(resolve(root, 'a', 'b.txt'));
    expect(targetIn(root, '../evil.txt')).toBeNull();
    expect(targetIn(root, 'a/../../evil.txt')).toBeNull();
    expect(targetIn(root, 'x<y>.txt')).toBe(resolve(root, 'x_y_.txt'));
    expect(targetIn(root, 'CON.txt')).toBe(resolve(root, '_CON.txt'));
  });
});

describe('copying to the person', () => {
  let base = '';
  let folders: ProjectFolders;
  let chat: Chat;
  let stored: StoredFile[] = [];

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'reality-folders-'));
    chat = {
      id: '11111111-aaaa',
      ownerId: null,
      kind: 'group',
      title: 'My timer',
      botIds: [],
      hostFolder: null,
      updatedAt: '',
    };
    folders = new ProjectFolders({
      pool: { query: () => Promise.resolve({ rows: [] }) } as unknown as pg.Pool,
      store: {
        get: () => Promise.resolve(chat),
        subject: () => Promise.resolve(chat.title),
        setHostFolder: (_: string, path: string) => {
          chat = { ...chat, hostFolder: path };
          return Promise.resolve();
        },
      } as unknown as ChatStore,
      computers: {} as BotComputers,
      files: {
        forStep: () => Promise.resolve(stored),
        filePath: (f: StoredFile) => join(base, 'store', f.name),
      } as unknown as FileStore,
      dataDir: join(base, 'data'),
      root: join(base, 'Reality'),
    });
  });
  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  const deliver = async (text: string) => {
    await rm(join(base, 'store'), { recursive: true, force: true });
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(base, 'store'), { recursive: true });
    await writeFile(join(base, 'store', 'board.kicad_pcb'), text);
    await writeFile(join(base, 'store', 'build.json'), '{}');
    stored = [
      { name: 'board.kicad_pcb', sizeBytes: text.length },
      { name: 'build.json', sizeBytes: 2 },
    ] as StoredFile[];
    await folders.deliverResult(chat.id, 'task', 'results/task');
  };

  it('creates the folder when there is something to show, without working files', async () => {
    stored = [{ name: 'notes.txt', sizeBytes: 1 }] as StoredFile[];
    await folders.deliverResult(chat.id, 'task', 'results/task');
    expect(chat.hostFolder).toBeNull();

    await deliver('one');
    expect(chat.hostFolder).toBe(join(base, 'Reality', 'My timer'));
    const dir = join(chat.hostFolder ?? '', 'results', 'task');
    expect(await readdir(dir)).toEqual(['board.kicad_pcb']);
  });

  it("replaces Reality's own version, but never a file the person changed", async () => {
    const dir = join(chat.hostFolder ?? '', 'results', 'task');
    const file = join(dir, 'board.kicad_pcb');
    await deliver('two');
    expect(await readFile(file, 'utf8')).toBe('two');

    await writeFile(file, 'mine');
    await deliver('three');
    expect(await readFile(file, 'utf8')).toBe('mine');
    expect(await readFile(join(dir, 'board (Reality).kicad_pcb'), 'utf8')).toBe('three');

    await deliver('four');
    expect(await readFile(file, 'utf8')).toBe('mine');
    expect(await readFile(join(dir, 'board (Reality).kicad_pcb'), 'utf8')).toBe('four');
    expect((await folders.status(chat)).files[0]).toMatchObject({
      path: 'results/task/board (Reality).kicad_pcb',
      state: 'beside-yours',
    });
  });

  it('gives no one a folder on this machine unless they run it', async () => {
    const before = chat;
    chat = { ...chat, ownerId: 'someone', hostFolder: null };
    await deliver('five');
    expect(chat.hostFolder).toBeNull();
    chat = before;
    expect(existsSync(before.hostFolder ?? '')).toBe(true);
  });
});

describe('working in the person’s own project', () => {
  let base = '';
  let host = '';
  let folders: ProjectFolders;
  let chat: Chat;
  /** What the copy-in container would report, and what the bots changed for the copy-out. */
  let imported: { path: string; text: string; stamp: string }[] = [];
  let changed: { path: string; text: string; stamp: string }[] = [];
  let seenKnown: Record<string, string> = {};
  const said: string[] = [];
  const sha = (t: string) => createHash('sha256').update(t).digest('hex');

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'reality-project-'));
    host = join(base, 'my-app');
    await mkdir(host, { recursive: true });
    await writeFile(join(host, 'notes.md'), 'v1');
    chat = {
      id: '22222222-bbbb',
      ownerId: null,
      kind: 'dm',
      title: 'App',
      botIds: [],
      hostFolder: null,
      updatedAt: '',
    };
    const computers = {
      importProject: async (_o: unknown, _c: string, from: string, dir: string) => {
        expect(from).toBe(host);
        seenKnown = JSON.parse(await readFile(join(dir, 'known.json'), 'utf8')) as Record<
          string,
          string
        >;
        const out = imported.map((f) => ({
          path: f.path,
          size: f.text.length,
          stamp: f.stamp,
          sha: sha(f.text),
        }));
        await writeFile(join(dir, 'out.json'), JSON.stringify(out));
      },
      exportProject: async (_o: unknown, _c: string, dir: string) => {
        const out = await Promise.all(
          changed.map(async (f, i) => {
            await writeFile(join(dir, 'files', String(i)), f.text);
            return {
              path: f.path,
              size: f.text.length,
              stamp: f.stamp,
              sha: sha(f.text),
              file: i,
            };
          }),
        );
        await writeFile(join(dir, 'out.json'), JSON.stringify(out));
      },
    } as unknown as BotComputers;
    folders = new ProjectFolders({
      pool: { query: () => Promise.resolve({ rows: [] }) } as unknown as pg.Pool,
      store: {
        get: () => Promise.resolve(chat),
        subject: () => Promise.resolve(chat.title),
        setHostFolder: (_: string, path: string) => {
          chat = { ...chat, hostFolder: path };
          return Promise.resolve();
        },
        add: (_: string, m: { text: string }) => {
          said.push(m.text);
          return Promise.resolve();
        },
      } as unknown as ChatStore,
      computers,
      files: {} as FileStore,
      dataDir: join(base, 'data'),
      root: join(base, 'Reality'),
      mirrorMs: 0,
    });
  });
  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it('gives the bots the person’s files, without listing them as something that arrived', async () => {
    imported = [{ path: 'notes.md', text: 'v1', stamp: 's1' }];
    await folders.choose(chat, host);
    // choose copies in, then out, in the background; a sync after it waits for both.
    await folders.sync(chat.id);
    expect((await folders.status(chat)).files).toEqual([]);
    expect(await readFile(join(host, 'notes.md'), 'utf8')).toBe('v1');
  });

  it('brings a file the bots changed back over the original', async () => {
    changed = [{ path: 'notes.md', text: 'v2', stamp: 's2' }];
    await folders.sync(chat.id);
    expect(await readFile(join(host, 'notes.md'), 'utf8')).toBe('v2');
    expect((await folders.status(chat)).files).toEqual([
      { path: 'notes.md', size: 2, state: 'copied' },
    ]);
  });

  it('tells the copy-in what the bots last left, and keeps what the person changed', async () => {
    imported = [];
    await folders.refresh(chat);
    // The copy-in learns the bots' last stamp: a file still like that may take the person's version.
    expect(seenKnown).toMatchObject({ 'notes.md': 's2' });
    await writeFile(join(host, 'notes.md'), 'mine');
    changed = [{ path: 'notes.md', text: 'v3', stamp: 's3' }];
    await folders.sync(chat.id);
    expect(await readFile(join(host, 'notes.md'), 'utf8')).toBe('mine');
    expect(await readFile(join(host, 'notes (Reality).md'), 'utf8')).toBe('v3');
  });

  it('keeps the person’s change to a file the bots made, even after it was copied in', async () => {
    // The bots made report.md; the person adds a note; the next message copies it in.
    changed = [{ path: 'report.md', text: 'bots v1', stamp: 'r1' }];
    await folders.sync(chat.id);
    expect(await readFile(join(host, 'report.md'), 'utf8')).toBe('bots v1');
    await writeFile(join(host, 'report.md'), 'bots v1 + my note');
    imported = [{ path: 'report.md', text: 'bots v1 + my note', stamp: 'r1-mine' }];
    expect(await folders.refresh(chat)).toEqual(['report.md']);
    // A bot writes it again from what it had, without the note: it lands beside the person's.
    changed = [{ path: 'report.md', text: 'bots v2', stamp: 'r2' }];
    await folders.sync(chat.id);
    expect(await readFile(join(host, 'report.md'), 'utf8')).toBe('bots v1 + my note');
    expect(await readFile(join(host, 'report (Reality).md'), 'utf8')).toBe('bots v2');
    // The person is told where the bots' version went, once.
    expect(said.at(-1)).toContain('report.md → report (Reality).md');
    const before = said.length;
    changed = [{ path: 'report.md', text: 'bots v3', stamp: 'r3' }];
    await folders.sync(chat.id);
    expect(await readFile(join(host, 'report (Reality).md'), 'utf8')).toBe('bots v3');
    expect(said).toHaveLength(before);
    // Nothing changed since: the next copy-in has nothing to tell.
    imported = [];
    expect(await folders.refresh(chat)).toEqual([]);
  });
});
