import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  asksForPerson,
  BotComputers,
  computerPath,
  isBackgroundHost,
  normalizeDomain,
  saysSomething,
  siteOf,
} from './computers.ts';
import { viewerFor } from '../chat/tools.ts';

describe('a page with little text', () => {
  it('is waited for only while it says nothing of its own', () => {
    expect(saysSomething('# Tickets Show Open Closed')).toBe(true);
    expect(saysSomething('')).toBe(false);
    expect(saysSomething('Shop')).toBe(false);
    expect(saysSomething('Loading the catalogue, one moment')).toBe(false);
    expect(saysSomething('You need to enable JavaScript to run this app.')).toBe(false);
  });
});

describe('paths and programs on a bot computer', () => {
  it('reads ~ as the home of the bot shell, and a bare name as the workspace', () => {
    expect(computerPath('~/workspace/show.pml')).toBe('/home/gem/workspace/show.pml');
    expect(computerPath('~')).toBe('/home/gem');
    expect(computerPath('show.pml')).toBe('/home/gem/workspace/show.pml');
    expect(computerPath(' /tmp/a.txt ')).toBe('/tmp/a.txt');
    expect(() => computerPath('  ')).toThrow();
  });

  it('opens each file type in its program, and a program the bot names for anything else', () => {
    expect(viewerFor('/x/board.kicad_pcb')).toBe('pcbnew');
    expect(viewerFor('/x/engine.STEP')).toBe('freecad');
    expect(viewerFor('/x/1TCA.pdb')).toBe('pymol');
    expect(viewerFor('/x/ligand.sdf')).toBe('pymol');
    expect(viewerFor('/x/case.vtu')).toBe('paraview');
    expect(viewerFor('/x/cavity.foam')).toBe('paraview');
    expect(viewerFor('/x/plate.msh')).toBe('gmsh');
    expect(viewerFor('/x/notes.txt')).toBeNull();
    expect(viewerFor('/x/rivers.geojson', 'qgis')).toBe('qgis');
  });
});

describe('bot computer access rules', () => {
  it('knows a page that asks for a person from a page about such checks', () => {
    expect(asksForPerson('Just a moment...', '# www.printables.com')).toBe(true);
    expect(asksForPerson('', '## Performing security verification\nThis website uses')).toBe(true);
    expect(asksForPerson('Shop', 'Please verify you are human to go on')).toBe(true);
    expect(asksForPerson('Shelf bracket', 'Holds 2 kg, four screws')).toBe(false);
    const article = `How sites verify you are human. ${'Long text about it. '.repeat(300)}`;
    expect(asksForPerson('Bot checks explained', article)).toBe(false);
  });

  it('asks once per site, not once per host a page reaches for', () => {
    expect(siteOf('upload.wikimedia.org')).toBe('wikimedia.org');
    expect(siteOf('https://en.wikipedia.org/wiki/Lipase')).toBe('wikipedia.org');
    expect(siteOf('news.bbc.co.uk')).toBe('bbc.co.uk');
    expect(siteOf('localhost')).toBeNull();
  });

  it('accepts plain domains and strips schemes, paths, ports and www', () => {
    expect(normalizeDomain('pypi.org')).toBe('pypi.org');
    expect(normalizeDomain('https://www.Wikipedia.org/wiki/Jet')).toBe('wikipedia.org');
    expect(normalizeDomain('*.github.com')).toBe('github.com');
    expect(normalizeDomain('files.pythonhosted.org:443')).toBe('files.pythonhosted.org');
  });

  it('refuses anything that is not a host name', () => {
    for (const bad of [
      '',
      'localhost',
      '127.0.0.1',
      '*',
      'pypi',
      'a b.org',
      'host.docker.internal:x',
    ]) {
      expect(normalizeDomain(bad), bad).toBeNull();
    }
  });

  it('treats the browser’s own background calls as noise, not as the bot’s requests', () => {
    expect(isBackgroundHost('accounts.google.com')).toBe(true);
    expect(isBackgroundHost('update.googleapis.com')).toBe(true);
    expect(isBackgroundHost('example.com')).toBe(false);
    expect(isBackgroundHost('notgoogle.com')).toBe(false);
  });
});

describe('a bot computer that is still starting', () => {
  /** The manager with its Docker side played: `start` puts the computer in its place, then waits. */
  const manager = () => {
    const m = new BotComputers({} as never, { namespace: 'test' } as never);
    return m as unknown as {
      live: Map<string, { checked: number }>;
      start: (id: string) => Promise<unknown>;
      ensure: (id: string) => Promise<unknown>;
      control: (method: string, path: string) => Promise<unknown>;
      controlPort: number;
    };
  };

  it('makes whoever asks meanwhile wait until it answers', async () => {
    const m = manager();
    let starts = 0;
    let up: () => void = () => undefined;
    m.start = async (id) => {
      starts++;
      const l = { checked: Date.now() };
      m.live.set(id, l);
      await new Promise<void>((r) => (up = r));
      return l;
    };
    const first = m.ensure('a');
    await new Promise((r) => setTimeout(r, 5));
    let second = false;
    const other = m.ensure('a').then(() => (second = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(second).toBe(false);
    up();
    await Promise.all([first, other]);
    expect(starts).toBe(1);
  });

  it('lets a command wait for the programs coming back, and nothing else', async () => {
    const m = manager() as unknown as {
      live: Map<string, object>;
      ensure: (id: string) => Promise<unknown>;
      cursor: () => Promise<number>;
      deniedSince: () => Promise<string[]>;
      execDirect: () => Promise<{ output: string; exitCode: number }>;
      exec: (id: string, command: string, s: number, show: false) => Promise<{ output: string }>;
    };
    let back: () => void = () => undefined;
    const tools = new Promise<void>((r) => (back = r));
    m.live.set('a', { container: 'c', checked: Date.now(), tools });
    m.cursor = () => Promise.resolve(0);
    m.deniedSince = () => Promise.resolve([]);
    let ran = false;
    m.execDirect = () => {
      ran = true;
      return Promise.resolve({ output: 'done', exitCode: 0 });
    };
    await m.ensure('a');
    const command = m.exec('a', 'python3 part.py', 10, false);
    await new Promise((r) => setTimeout(r, 20));
    expect(ran).toBe(false);
    back();
    expect((await command).output).toBe('done');
  });

  it('asks the gateway again when it drops the connection', async () => {
    let calls = 0;
    const server = createServer((req, res) => {
      if (++calls < 3) return void req.socket.destroy();
      res.end('{"ok":true}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const m = manager();
    m.controlPort = (server.address() as AddressInfo).port;
    await expect(m.control('POST', '/config')).resolves.toEqual({ ok: true });
    expect(calls).toBe(3);
    server.close();
  });
});
