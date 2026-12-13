#!/usr/bin/env node
/**
 * A still of a bundle in the viewer, for checking a look without a screen:
 *   node tools/shot.mjs compute_module out/shot.png [--size 1920x1080] [--scale 2] [--tour 4.5]
 * --tour t: start the tour (or the drawing) and step its clock to t seconds first.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'viewer', 'package.json'));
const puppeteer = require('puppeteer-core');
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const [bundle, file] = args;
const [W, H] = opt('size', '1920x1080').split('x').map(Number);
const scale = Number(opt('scale', '2'));
const tour = opt('tour', null);
const exe = [process.env.PROVEBENCH_BROWSER, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium']
  .filter(Boolean).find((p) => fs.existsSync(p));
const browser = await puppeteer.launch({ executablePath: exe, headless: true,
  args: ['--ignore-gpu-blocklist', '--hide-scrollbars'],
  defaultViewport: { width: Math.round(W / scale), height: Math.round(H / scale), deviceScaleFactor: scale } });
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(`${opt('url', 'http://localhost:5180')}/?bundle=${bundle}${tour ? '&record=1' : ''}`, { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('provebench-viewer')?.viewer?.scene, { timeout: 60000 });
  await new Promise((r) => setTimeout(r, 2500));
  if (tour) {
    await page.evaluate(() => document.querySelector('provebench-viewer').viewer.startRecording());
    const n = Math.round(Number(tour) * 30);
    for (let i = 0; i < n; i++) await page.evaluate(() => document.querySelector('provebench-viewer').viewer.stepFrame(1000 / 30));
    await new Promise((r) => setTimeout(r, 600));
  }
  await page.screenshot({ path: path.resolve(file) });
} finally {
  await browser.close();
}
