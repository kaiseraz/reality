// The Docker images Reality needs, described once for the desktop app and for Start.bat
// (which runs this file). An image that is there is left alone: bringing one up to date is
// a decision of its own (`npm run computer:build` and its like), since it can take long.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const UPSTREAM_COMPUTER = 'ghcr.io/agent-infra/sandbox:1.11.0';
const OWN_COMPUTER = 'reality-computer:dev';

/** Which image carries the bots' computers, as the text of .env says it. */
export function computerImage(env) {
  const line = env.split(/\r?\n/).find((l) => l.startsWith('COMPUTER_IMAGE='));
  return line?.slice('COMPUTER_IMAGE='.length).trim() || UPSTREAM_COMPUTER;
}

/**
 * Every image with the docker command that gets it. Without a needed one Reality cannot
 * start; without one of the others it starts and lacks what `without` names.
 */
export function images(computer) {
  const build = (image, ...args) => ({ image, get: ['build', '-t', image, ...args] });
  return [
    {
      ...build('reality-sandbox-python:dev', 'sandbox/python'),
      needed: true,
      what: 'the analysis sandbox, a few minutes',
    },
    {
      ...build('reality-sandbox-node:dev', 'sandbox/node'),
      needed: true,
      what: 'the sandbox for Node tools',
    },
    {
      ...build(
        'reality-provebench:dev',
        '-f',
        'sandbox/provebench/Dockerfile',
        'packages/provebench',
      ),
      what: 'the lab bench Provebench, a few minutes',
      without: 'the lab bench',
    },
    {
      ...build('reality-fem:dev', 'sandbox/fem'),
      what: 'the strength calculations, a few minutes',
      without: 'strength calculations',
    },
    {
      ...(computer === OWN_COMPUTER
        ? build(
            OWN_COMPUTER,
            '--build-context',
            'provebench=packages/provebench',
            'sandbox/computer',
          )
        : { image: computer, get: ['pull', computer] }),
      what: 'the computers of the bots, about 21 GB, this takes a while',
      without: 'bot computers',
    },
  ];
}

/**
 * Gets what is missing. `docker` runs one docker command and says whether it worked.
 * Returns the needed image that could not be had, or null.
 */
export async function ensureImages(computer, docker, log) {
  for (const { image, get, needed, what, without } of images(computer)) {
    if (await docker(['image', 'inspect', image], true)) continue;
    log(`First start: getting ${what}…`);
    if (await docker(get, false)) continue;
    if (needed) return image;
    log(`The image ${image} is missing; Reality runs without ${without} for now.`);
  }
  return null;
}

/** The text of .env, empty when there is none. */
export function envText() {
  try {
    return readFileSync(path.join(root, '.env'), 'utf8');
  } catch {
    return '';
  }
}

// Run by Start.bat: the builds show their own progress in its window.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const docker = (args, quiet) =>
    new Promise((resolve) => {
      const child = spawn('docker', args, { cwd: root, stdio: quiet ? 'ignore' : 'inherit' });
      child.on('error', () => resolve(false));
      child.on('exit', (code) => resolve(code === 0));
    });
  const failed = await ensureImages(computerImage(envText()), docker, (l) => console.log(`  ${l}`));
  if (failed) console.error(`  The image ${failed} could not be built.`);
  process.exitCode = failed ? 1 : 0;
}
