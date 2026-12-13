#!/usr/bin/env node
/**
 * Film a live build as it happens: the viewer on a bundle that a bot is building, in real time,
 * from its first preview until the work is done and checked (and a few seconds after).
 *
 *   node tools/record_live.mjs live_board --run "./pb.sh build examples/compute_module.py -o out/live_board --live --pace 0.15"
 *       -> out/videos/live_board_live.mp4: the page opens on the empty bench, filming starts,
 *          then the bot is started (--run), so the video has it all from the first part on.
 *   node tools/record_live.mjs live_board                     # film a bot already at work
 *
 * Options: --size 1600x900 --scale 1.25 --tail 8 (seconds after done) --max 1800 (seconds)
 *          --focus 0|1 (the viewer's focus mode, default 1) --fit 100 (seconds: a long middle is
 *          sped up to this length; the first --head 30 s and the end keep their real pace) --out file.mp4
 * Needs the viewer's dev server on :5180 and Chrome or Edge; frames come from the browser's own
 * screencast with their timestamps, so the video keeps the real pace.
 */
import { spawnSync } from 'node:child_process';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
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
  console.error('Usage: node tools/record_live.mjs <bundle> [--size 1600x900] [--scale 1.25] [--tail 4] [--max 900] [--focus 0|1] [--out file.mp4]');
  process.exit(2);
}
const [W, H] = opt('size', '1600x900').split('x').map(Number);
const scale = Number(opt('scale', '1.25'));
const tail = Number(opt('tail', '8')); // the viewer loads the last, fully checked revision a few seconds after done
const maxS = Number(opt('max', '1800'));
const focus = opt('focus', '1');
const run = opt('run', '');
const fit = Number(opt('fit', '0'));
const head = Number(opt('head', '30'));
const skip = opt('skip', ''); // seconds to leave out at the start (default: up to 2 s before the first result)
const encodeOnly = args.includes('--encode-only'); // the frames of the last filming again, e.g. with another --fit
const url = opt('url', 'http://localhost:5180');
const dir = path.join(root, 'out', bundle);
const out = path.resolve(opt('out', path.join(root, 'out', 'videos', `${bundle}_live.mp4`)));
// Frames outside the synced folders: a file held by a sync client must not stop the filming.
const frames = path.join(os.tmpdir(), `provebench_live_${bundle}`);

const executablePath = [
  process.env.PROVEBENCH_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean).find((p) => fs.existsSync(p));
if (!executablePath) throw new Error('No Chrome or Edge found; set PROVEBENCH_BROWSER.');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readLive = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'live.json'), 'utf8'));
  } catch {
    return null;
  }
};

const shots = []; // [file, timestamp s]
if (!encodeOnly) await film();
for (const line of fs.readFileSync(path.join(frames, 'times.txt'), 'utf8').split('\n')) {
  const [name, t] = line.split(' ');
  if (name && fs.existsSync(path.join(frames, name))) shots.push([path.join(frames, name), Number(t)]);
}
// The wait for the bot to start (a container, imports) is not worth watching.
{
  const meta = path.join(frames, 'first.txt');
  const from = skip !== '' ? shots[0][1] + Number(skip) : fs.existsSync(meta) ? Number(fs.readFileSync(meta, 'utf8')) - 2 : -Infinity;
  const keep = shots.filter(([, t]) => t >= from);
  if (keep.length > 1) shots.splice(0, shots.length, ...keep);
}
await encode();

async function film() {
// Without --run, wait for the bot's first preview; with it, start from an empty bench.
const start = Date.now();
if (run) fs.rmSync(dir, { recursive: true, force: true });
else
  while (!fs.existsSync(path.join(dir, 'scene.json')) || !readLive()) {
    if (Date.now() - start > 120000) throw new Error(`No live bundle at ${dir} after 2 minutes.`);
    await sleep(200);
  }

fs.rmSync(frames, { recursive: true, force: true });
fs.mkdirSync(frames, { recursive: true });
const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--hide-scrollbars'],
  defaultViewport: { width: Math.round(W / scale), height: Math.round(H / scale), deviceScaleFactor: scale },
});
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.evaluateOnNewDocument((f) => localStorage.setItem('pb-focus', f), focus);
  // Not networkidle: a live viewer asks for live.json all the time.
  await page.goto(`${url}/?bundle=${encodeURIComponent(bundle)}`, { waitUntil: 'domcontentloaded' });
  if (!run) await page.waitForFunction(() => document.querySelector('provebench-viewer')?.viewer?.scene, { timeout: 60000 });
  else await sleep(1500);
  const cdp = await page.createCDPSession();
  let last = Date.now();
  const keep = (data, t) => {
    const file = path.join(frames, `${String(shots.length).padStart(6, '0')}.jpg`);
    try {
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      shots.push([file, t]);
      fs.appendFileSync(path.join(frames, 'times.txt'), `${path.basename(file)} ${t}\n`);
      last = Date.now();
    } catch (e) {
      console.error('frame lost:', e.message);
    }
  };
  cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
    keep(data, metadata.timestamp);
    await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
  // The page only paints when something changes: keep it ticking so the video has a steady clock.
  const tick = setInterval(() => page.evaluate(() => document.body.style.setProperty('--pb-tick', String(Math.random()))).catch(() => {}), 1000 / 30);
  let bot = null;
  if (run) {
    const log = fs.openSync(path.join(root, 'out', `${bundle}_run.log`), 'w');
    // A POSIX shell, also on Windows (Git Bash), so ./pb.sh runs as it does in a terminal.
    bot = spawn(run, { cwd: root, shell: process.platform === 'win32' ? process.env.SHELL || 'bash' : true, stdio: ['ignore', log, log] });
    bot.on('exit', (c) => console.log(`\nthe bot exited with ${c}`));
  }
  let doneAt = 0;
  let stalls = 0;
  let first = false;
  for (;;) {
    await sleep(250);
    if (!first && (await page.evaluate(() => !!document.querySelector('provebench-viewer')?.viewer?.scene).catch(() => false))) {
      first = true;
      fs.writeFileSync(path.join(frames, 'first.txt'), String(Date.now() / 1000));
    }
    // The screencast can fall silent in a long session: then a screenshot keeps the film going,
    // and the screencast is started again.
    if (Date.now() - last > 1500) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 }).catch(() => null);
      if (shot) keep(shot.data, Date.now() / 1000);
      if (++stalls % 4 === 0) {
        await cdp.send('Page.stopScreencast').catch(() => {});
        await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: W, maxHeight: H, everyNthFrame: 1 }).catch(() => {});
      }
    }
    const j = readLive();
    if (j && j.state !== 'working' && !j.checking && !doneAt) doneAt = Date.now();
    if (doneAt && Date.now() - doneAt > tail * 1000) break;
    if (Date.now() - start > maxS * 1000) break;
    if (bot && bot.exitCode !== null && bot.exitCode !== 0 && !doneAt) doneAt = Date.now(); // it failed: film the end
    if (shots.length && shots.length % 150 === 0) process.stdout.write(`\r${shots.length} frames`);
  }
  clearInterval(tick);
  await cdp.send('Page.stopScreencast').catch(() => {}); // the page may be gone already: the frames are kept
  await sleep(300);
} finally {
  // Windows may still hold the browser's profile for a moment: that must not cost the film.
  await browser.close().catch((e) => console.error('closing the browser:', e.message));
}
shots.length = 0;
}

async function encode() {
if (shots.length < 2) throw new Error('No frames came.');

// Each frame lasts until the next one: an ffmpeg concat list with the real durations. With
// --fit, the middle (after the first --head s, before the last 15 s) runs faster to fit.
const t0 = shots[0][1];
const total = shots[shots.length - 1][1] - t0;
const tailS = 15;
const mid = Math.max(0, total - head - tailS);
const speed = fit && total > fit && mid > 0 ? Math.max(1, mid / Math.max(5, fit - head - tailS)) : 1;
const list = shots.map(([f, t], i) => {
  const next = i + 1 < shots.length ? shots[i + 1][1] : t + 1 / 30;
  const k = t - t0 > head && t - t0 < total - tailS ? speed : 1;
  return `file '${path.basename(f)}'\nduration ${Math.max(0.001, (next - t) / k).toFixed(4)}`;
});
if (speed > 1) console.log(`the middle runs ${speed.toFixed(1)}× faster`);
list.push(`file '${path.basename(shots[shots.length - 1][0])}'`);
fs.writeFileSync(path.join(frames, 'list.txt'), list.join('\n') + '\n');
console.log(`\n${shots.length} frames over ${(shots[shots.length - 1][1] - shots[0][1]).toFixed(1)} s`);

fs.mkdirSync(path.dirname(out), { recursive: true });
const rel = (p) => path.relative(root, p).split(path.sep).join('/');
const mount = process.platform === 'win32' ? root.replace(/\\/g, '/') : root;
const r = spawnSync(
  'docker',
  ['run', '--rm', '-u', 'root', '-v', `${mount}:/w`, '-v', `${frames.replace(/\\/g, '/')}:/f`, '-w', '/w', '--entrypoint', 'python', 'provebench:dev', '-c',
    `import imageio_ffmpeg, subprocess, sys
sys.exit(subprocess.call([imageio_ffmpeg.get_ffmpeg_exe(), '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0',
  '-i', '/f/list.txt', '-vf', 'fps=30,scale=${W}:${H}:flags=lanczos,format=yuv420p', '-c:v', 'libx264',
  '-preset', 'medium', '-crf', '20', '-movflags', '+faststart', '${rel(out)}']))`],
  { stdio: 'inherit', env: { ...process.env, MSYS_NO_PATHCONV: '1' } },
);
if (r.status !== 0) process.exit(r.status ?? 1);
console.log(`Wrote ${out} (the frames stay in ${frames} for --encode-only)`);
}
