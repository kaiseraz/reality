#!/usr/bin/env node
/**
 * Record a bundle's tour as a video, frame by frame on the viewer's own clock.
 *
 *   node tools/record.mjs compute_module                 -> out/videos/compute_module.mp4
 *   node tools/record.mjs flex_circuit --size 1920x1080 --fps 30
 *
 * Needs the viewer's dev server (cd viewer && npx vite --port 5180) and an installed Chrome or
 * Edge (or PROVEBENCH_BROWSER=path). Frames are encoded with the ffmpeg in provebench:dev.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'viewer', 'package.json'));
const puppeteer = require('puppeteer-core');

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const bundle = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
if (!bundle) {
  console.error('Usage: node tools/record.mjs <bundle> [--size 1920x1080] [--fps 30] [--scale 2] [--url http://localhost:5180] [--out file.mp4]');
  process.exit(2);
}
const [W, H] = opt('size', '1920x1080').split('x').map(Number);
const fps = Number(opt('fps', '30'));
// The page is laid out at size/scale and drawn at scale× the pixels, so text and labels read
// at video size the way they do on a laptop screen (the video itself stays at --size).
const scale = Number(opt('scale', '2'));
const url = opt('url', 'http://localhost:5180');
const out = path.resolve(opt('out', path.join(root, 'out', 'videos', `${bundle}.mp4`)));
const frames = path.join(root, 'out', 'videos', `.frames_${bundle}`);

const candidates = [
  process.env.PROVEBENCH_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);
const executablePath = candidates.find((p) => fs.existsSync(p));
if (!executablePath) throw new Error('No Chrome or Edge found; set PROVEBENCH_BROWSER.');

fs.rmSync(frames, { recursive: true, force: true });
fs.mkdirSync(frames, { recursive: true });
const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--hide-scrollbars', `--force-device-scale-factor=${scale}`],
  defaultViewport: { width: Math.round(W / scale), height: Math.round(H / scale), deviceScaleFactor: scale },
});
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(`${url}/?bundle=${encodeURIComponent(bundle)}&record=1`, { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('provebench-viewer')?.viewer?.scene, { timeout: 60000 });
  await new Promise((r) => setTimeout(r, 2500)); // textures and fonts
  const ok = await page.evaluate(() => document.querySelector('provebench-viewer').viewer.startRecording());
  if (!ok) throw new Error(`The bundle "${bundle}" has no tour and no drawing.`);
  const t0 = Date.now();
  let n = 0;
  for (;;) {
    await page.evaluate((ms) => document.querySelector('provebench-viewer').viewer.stepFrame(ms), n ? 1000 / fps : 0);
    // Let CSS fades move on roughly with the video (they run on the page's own clock).
    await new Promise((r) => setTimeout(r, 1000 / fps));
    await page.screenshot({ path: path.join(frames, `${String(n).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 93 });
    n += 1;
    if (!(await page.evaluate(() => document.querySelector('provebench-viewer').viewer.touring))) break;
    if (n % fps === 0) process.stdout.write(`\r${(n / fps).toFixed(0)} s of video, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  console.log(`\n${n} frames`);
} finally {
  await browser.close();
}

fs.mkdirSync(path.dirname(out), { recursive: true });
const rel = (p) => path.relative(root, p).split(path.sep).join('/');
const mount = process.platform === 'win32' ? root.replace(/\\/g, '/') : root;
const r = spawnSync(
  'docker',
  ['run', '--rm', '-u', 'root', '-v', `${mount}:/w`, '-w', '/w', '--entrypoint', 'python', 'provebench:dev', '-c',
    `import imageio_ffmpeg, subprocess, sys
sys.exit(subprocess.call([imageio_ffmpeg.get_ffmpeg_exe(), '-y', '-loglevel', 'error', '-framerate', '${fps}',
  '-i', '${rel(frames)}/%05d.jpg', '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p',
  '-movflags', '+faststart', '${rel(out)}']))`],
  { stdio: 'inherit', env: { ...process.env, MSYS_NO_PATHCONV: '1' } },
);
if (r.status !== 0) process.exit(r.status ?? 1);
fs.rmSync(frames, { recursive: true, force: true });
console.log(`Wrote ${out}`);
