// `npm run desktop`: opens the app with Electron, and gets Electron first when it is not there.
// Electron's own installer unpacks with a library that needs Microsoft's C++ runtime, which many
// Windows computers do not have; it then fails with "Cannot find native binding". So on Windows
// the package is unpacked with the tar that comes with Windows.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

async function unpackOnWindows() {
  const home = path.dirname(require.resolve('electron/package.json'));
  const { version } = JSON.parse(readFileSync(path.join(home, 'package.json'), 'utf8'));
  const dist = path.join(home, 'dist');
  const mark = path.join(home, 'path.txt');
  if (existsSync(mark) && existsSync(path.join(dist, 'electron.exe'))) return;

  console.log('First start: getting the app window (Electron, about 160 MB)…');
  // Electron's own downloader: from its cache or its release page, checked by checksum.
  const get = createRequire(path.join(home, 'package.json')).resolve('@electron/get');
  const { downloadArtifact } = await import(pathToFileURL(get).href);
  const zip = await downloadArtifact({
    version,
    artifactName: 'electron',
    platform: 'win32',
    arch: process.arch,
    checksums: JSON.parse(readFileSync(path.join(home, 'checksums.json'), 'utf8')),
  });
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist);
  const tar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  const done = spawnSync(tar, ['-xf', zip, '-C', dist], { stdio: 'inherit', windowsHide: true });
  if (done.status !== 0) throw new Error(`Electron could not be unpacked from ${zip}`);
  // Written last: only then does Electron count as installed.
  writeFileSync(mark, 'electron.exe');
}

if (process.platform === 'win32') await unpackOnWindows();
const child = spawn(require('electron'), [path.join(here, '..'), ...process.argv.slice(2)], {
  stdio: 'inherit',
});
child.on('exit', (code) => process.exit(code ?? 1));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
