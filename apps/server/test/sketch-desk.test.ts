import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SketchLive } from '../src/team/sketch.ts';
import { SketchDesk } from '../src/team/sketch-desk.ts';

const CHAT = '0a2076e8-1bdc-4f4c-bb46-9999569938a5';
const FOLDER = 'small-rocket-0a2076e8';

describe('the sketch on the desktop of its lead', () => {
  let dir: string;
  let on: boolean;
  let busy: boolean;
  let rev: number;
  let done: string[];
  let desk: SketchDesk;
  let rooms: string[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'reality-desk-'));
    await mkdir(join(dir, '1'));
    for (const n of ['scene.json', 'model.glb']) await writeFile(join(dir, '1', n), n);
    on = true;
    busy = false;
    rev = 1;
    done = [];
    rooms = [];
    desk = new SketchDesk({
      board: {
        bundle: async () => ({
          dir: join(dir, '1'),
          botId: 'lead',
          title: 'Small rocket',
          live: { rev } as SketchLive,
        }),
        openOf: async (bot) => (bot === 'lead' ? [CHAT] : []),
        buildsIn: async (bot) => (bot === 'timo' ? [CHAT] : []),
      },
      screen: {
        isOn: () => on,
        ensure: async () => void ((on = true), done.push('on')),
        copyIn: async (_, from, to) => {
          const name = to.replace(`~/workspace/lab/${FOLDER}/`, '');
          done.push(name === 'live.json' ? `live ${await readFile(from, 'utf8')}` : name);
        },
        show: async (bot, app, bench) =>
          void done.push(`${bot === 'lead' ? '' : `${bot}: `}${app} ${bench}`),
      },
      dir: join(dir, 'desk'),
      busy: () => busy,
      rooms: () => rooms,
      everyMs: 5,
    });
  });
  afterEach(async () => {
    desk.close();
    await rm(dir, { recursive: true, force: true });
  });
  const OPEN = `provebench ${FOLDER}`;

  it('turns the computer on for the lead’s own drawing, and the window reads live.json last', async () => {
    on = false;
    busy = true;
    await desk.changed(CHAT, 'drawn');
    expect(done[0]).toBe('on');
    // These two are copied side by side, in any order.
    expect(done.slice(1, 3).sort()).toEqual(['model.glb', 'scene.json']);
    expect(done.slice(3)).toEqual(['live {"rev":1}', OPEN]);
  });

  it('wakes nothing for a part, and catches up when the computer comes on', async () => {
    on = false;
    await desk.changed(CHAT, 'real');
    expect(done).toEqual([]);
    on = true;
    await desk.started('somebody');
    expect(done).toEqual([]);
    await desk.started('lead');
    expect(done.at(-1)).toBe(OPEN);
  });

  it('brings a new part over at once, and comes to the front only when the lead is free', async () => {
    await desk.changed(CHAT, 'drawn');
    done = [];
    busy = true;
    rev = 2;
    await writeFile(join(dir, '1', 'scene.json'), 'one part is real');
    const shown = desk.changed(CHAT, 'real');
    await expect.poll(() => done).toEqual(['scene.json', 'live {"rev":2}']);
    // Another change while it waits joins the same turn.
    rev = 3;
    await desk.changed(CHAT, 'stands');
    await expect.poll(() => done.at(-1)).toBe('live {"rev":3}');
    expect(done).not.toContain(OPEN);
    busy = false;
    await shown;
    expect(done.at(-1)).toBe(OPEN);
  });

  it('comes to the front before the part flies in, when the window is open and the lead free', async () => {
    await desk.changed(CHAT, 'drawn');
    done = [];
    rev = 2;
    await desk.changed(CHAT, 'real');
    expect(done).toEqual([OPEN, 'live {"rev":2}']);
  });

  it('shows a builder where its part stands, at once and also when it came back', async () => {
    busy = true;
    await desk.started('timo');
    expect(done.at(-1)).toBe(`timo: ${OPEN}`);
    done = [];
    rev = 2;
    await desk.changed(CHAT, 'stands', 'timo');
    expect(done).toContain(`timo: ${OPEN}`);
    expect(done).not.toContain(OPEN);
  });

  it('does not open what a bot left unfinished elsewhere while it works on something new', async () => {
    rooms = ['another room'];
    await desk.started('lead');
    expect(done.at(-1)).toContain('live');
    expect(done).not.toContain(OPEN);
    rooms = [CHAT];
    await desk.started('lead');
    expect(done.at(-1)).toBe(OPEN);
  });

  it('leaves the window where it is when a part only went back', async () => {
    await desk.changed(CHAT, 'stands');
    expect(done).not.toContain(OPEN);
    expect(done.at(-1)).toContain('live');
  });
});
