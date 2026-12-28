import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { computerImage, ensureImages, images } from './images.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const OWN = 'reality-computer:dev';

/** A docker that has some images and fails at getting others. */
function docker(has: string[], broken: string[] = []) {
  const got: string[] = [];
  const run = async (args: string[]) => {
    if (args[0] === 'image') return has.includes(args[2] as string);
    got.push(args.join(' '));
    return !broken.some((b) => args.includes(b));
  };
  return { run, got };
}

describe('the images Reality starts with', () => {
  it('builds each one the way its npm script does', () => {
    const { scripts } = JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as {
      scripts: Record<string, string>;
    };
    const known = Object.values(scripts).flatMap((s) => s.split(' && '));
    // The order of docker's options does not matter, what is given does.
    const words = (s: string) =>
      s
        .replace(/^docker /, '')
        .split(' ')
        .sort()
        .join(' ');
    for (const { get } of images(OWN)) {
      expect(known.map(words)).toContain(words(get.join(' ')));
    }
  });

  it('hands a build every other folder its Dockerfile copies from', () => {
    for (const { get } of images(OWN)) {
      const file = get.includes('-f') ? get[get.indexOf('-f') + 1] : `${get.at(-1)}/Dockerfile`;
      const text = readFileSync(`${root}${file}`, 'utf8');
      const stages = [...text.matchAll(/^FROM \S+ AS (\S+)/gm)].map((m) => m[1]);
      const from = [...text.matchAll(/--from=(\S+)/g)].map((m) => m[1] as string);
      for (const name of from.filter((n) => !stages.includes(n))) {
        const context = get.find((a: string) => a.startsWith(`${name}=`));
        expect(context, `${file} copies from ${name}`).toBeDefined();
        expect(existsSync(`${root}${context?.slice(name.length + 1)}`)).toBe(true);
      }
    }
  });

  it('leaves images alone that are there', async () => {
    const d = docker(images(OWN).map((i) => i.image));
    expect(await ensureImages(OWN, d.run, () => undefined)).toBeNull();
    expect(d.got).toEqual([]);
  });

  it('stops without a needed image and goes on without the others, saying so', async () => {
    const stopped = docker([], ['reality-sandbox-node:dev']);
    expect(await ensureImages(OWN, stopped.run, () => undefined)).toBe('reality-sandbox-node:dev');

    const lines: string[] = [];
    const d = docker([], ['reality-fem:dev', OWN]);
    expect(await ensureImages(OWN, d.run, (l: string) => lines.push(l))).toBeNull();
    expect(d.got).toHaveLength(5);
    expect(lines.filter((l) => l.includes('without'))).toEqual([
      expect.stringContaining('without strength calculations'),
      expect.stringContaining('without bot computers'),
    ]);
  });

  it('reads the computer image from .env, also with Windows line ends', () => {
    expect(computerImage(`A=1\r\nCOMPUTER_IMAGE=${OWN}\r\nB=2`)).toBe(OWN);
    expect(computerImage('# COMPUTER_IMAGE=x\nCOMPUTER_IMAGE=\n')).toContain('agent-infra/sandbox');
    expect(images('some/image:1').at(-1)?.get).toEqual(['pull', 'some/image:1']);
  });
});
