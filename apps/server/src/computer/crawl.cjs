// Reads several pages side by side: first as they come from the site, without running anything of
// them, and only those that say too little that way in tabs of the bot's own browser, behind the one
// that is shown. A tab costs this small computer as much as twenty plain pages.
//   node crawl.cjs <base64 of {urls, skim, text, out, each, full}>   full: in tabs at once
// Writes [{url, title, text} or {url, why}] as JSON, packed, to `out`. What a site asks programs to
// leave alone (robots.txt) is left alone, and no site gets two visits at the same time.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const zlib = require('node:zlib');

const CDP = 'http://127.0.0.1:9222';
/** Loaded by a test there is no job. */
const started = require.main === module;
const job = started ? JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8')) : null;
const SIDE_BY_SIDE = 6;
const TABS = 2;
const AGENT = 'Mozilla/5.0 (compatible; Reality/1.0; research assistant)';
/** Only the words are read, so nothing else is loaded. */
const NOT_LOADED = 'jpg jpeg png webp avif gif svg ico mp4 webm mp3 woff woff2 ttf otf'
  .split(' ')
  .flatMap((e) => [`*.${e}`, `*.${e}?*`]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- robots.txt ---------- */

const rules = new Map();
const robots = (origin) => {
  if (!rules.has(origin))
    rules.set(
      origin,
      new Promise((ok) => {
        execFile(
          'curl',
          ['-sSL', '--fail', '-m', '8', '--max-filesize', '500000', '--', `${origin}/robots.txt`],
          (err, out) => ok(err ? [] : parse(String(out))),
        );
      }),
    );
  return rules.get(origin);
};

/** The rules for everyone, and for us by name if a site has such. */
function parse(text) {
  const groups = [];
  let g = null;
  let open = false;
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(user-agent|allow|disallow)\s*:\s*([^#]*)/i.exec(raw);
    if (!m) continue;
    const value = m[2].trim();
    if (/user-agent/i.test(m[1])) {
      if (!open) groups.push((g = { who: [], rules: [] }));
      g.who.push(value.toLowerCase());
      open = true;
    } else {
      open = false;
      if (g && value) g.rules.push({ allow: /^allow/i.test(m[1]), path: value });
    }
  }
  const mine = groups.filter((x) => x.who.includes('reality'));
  return (mine.length ? mine : groups.filter((x) => x.who.includes('*'))).flatMap((x) => x.rules);
}

/** The longest rule that fits decides, and of two equally long ones the one that allows. */
function mayRead(list, path) {
  let best = { allow: true, path: '' };
  for (const r of list) {
    const fits = new RegExp(
      `^${r.path
        .replace(/[.+?^{}()|[\]\\]/g, '\\$&')
        .replace(/\*+/g, '.*')
        .replace(/\$(?!$)/g, '\\$')}`,
    );
    if (!fits.test(path)) continue;
    if (r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))
      best = r;
  }
  return best.allow;
}

/* ---------- One page ---------- */

const run = (program, args, options) =>
  new Promise((ok) => execFile(program, args, options, (err, out) => ok(err ? null : out)));

/** A tab of its own in which the plain pages are taken apart; nothing of them runs there. */
let desk = null;
let deskGone = null;
let closeDesk = () => undefined;
let tabs = 0;
async function read(url) {
  const at = new URL(url);
  if (!mayRead(await robots(at.origin), at.pathname + at.search))
    return { url, why: 'the site asks programs to stay out (robots.txt)' };
  if (!job.full) {
    const page = await plain(url).catch(() => null);
    if (page?.why) return page;
    if (page && page.text.trim().length >= 800) return page;
  }
  // Few at a time, in the order they come.
  while (tabs >= TABS) await sleep(150);
  tabs++;
  try {
    return await inTab(url, async (js, { status }) => {
      if (status === 404 || status === 410) return { url, why: 'the page does not exist' };
      await js(job.skim).catch(() => undefined);
      let page = await js(`${job.text}(document, location.href)`);
      for (let i = 0; i < 4 && (page?.text ?? '').trim().length < 200; i++) {
        await sleep(900);
        page = await js(`${job.text}(document, location.href)`);
      }
      return page?.text ? { ...page, asked: url } : { url, why: 'no text on it' };
    });
  } finally {
    tabs--;
  }
}

async function plain(url) {
  const file = `${job.out}.${Math.random().toString(36).slice(2)}`;
  const said = await run('curl', [
    ...['-sSL', '--compressed', '-m', '15', '--max-filesize', '6000000', '-A', AGENT],
    ...['-H', 'Accept: text/html', '-H', 'Accept-Language: en,de;q=0.8', '-o', file],
    ...['-w', '%{http_code}\n%{content_type}\n%{url_effective}', '--', url],
  ]);
  if (said === null) return null;
  const [status, type = '', now = url] = String(said).split('\n');
  const bytes = fs.readFileSync(file);
  fs.unlinkSync(file);
  if (status === '404' || status === '410') return { url, why: 'the page does not exist' };
  if (status === '200' && /pdf/i.test(type)) return { url, document: true, why: 'a document' };
  if (status !== '200' || !/html/i.test(type)) return null;
  const named =
    /charset=["']?([\w-]+)/i.exec(type) ??
    /charset=["']?([\w-]+)/i.exec(bytes.subarray(0, 3000).toString('latin1'));
  let html;
  try {
    html = new TextDecoder(named?.[1] ?? 'utf-8').decode(bytes);
  } catch {
    html = bytes.toString('utf8');
  }
  desk ??= new Promise((ok, no) => {
    deskGone = inTab('about:blank', (js) => {
      ok(js);
      return new Promise((over) => (closeDesk = over));
    }).catch(no);
  });
  const page = await (
    await desk
  )(`(() => {
    const doc = new DOMParser().parseFromString(${JSON.stringify(html)}, 'text/html');
    if (!doc.querySelector('base')) {
      const base = doc.createElement('base');
      base.href = ${JSON.stringify(now)};
      doc.head.prepend(base);
    }
    return ${job.text}(doc, ${JSON.stringify(now)});
  })()`);
  return page?.text ? { ...page, asked: url, plain: true } : null;
}

/** Opens an address in a tab of its own, lets `use` work with it, and closes it. */
async function inTab(url, use) {
  const browser = await (await fetch(`${CDP}/json/version`)).json();
  const ws = new WebSocket(browser.webSocketDebuggerUrl);
  await new Promise((ok, no) => {
    ws.onopen = ok;
    ws.onerror = () => no(new Error('the browser refused the connection'));
  });
  let calls = 0;
  let sessionId;
  let status = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.method === 'Network.responseReceived' && d.params.type === 'Document' && !status)
      status = d.params.response.status;
    if (d.method === 'Page.javascriptDialogOpening')
      send('Page.handleJavaScriptDialog', { accept: false }).catch(() => undefined);
    // A file is no page: the browser would load it down and show that to the person.
    if (d.method === 'Fetch.requestPaused') {
      const { requestId, responseHeaders = [] } = d.params;
      const file = responseHeaders.some(
        ({ name, value }) =>
          (/^content-disposition$/i.test(name) && /attachment/i.test(value)) ||
          (/^content-type$/i.test(name) && /pdf|octet-stream|zip/i.test(value)),
      );
      (file
        ? send('Fetch.failRequest', { requestId, errorReason: 'Aborted' })
        : send('Fetch.continueRequest', { requestId })
      ).catch(() => undefined);
    }
    waiting.get(d.id)?.(d);
    waiting.delete(d.id);
  };
  const send = (method, params = {}) =>
    new Promise((ok, no) => {
      const id = ++calls;
      const late = setTimeout(() => no(new Error(`no answer (${method})`)), 15_000);
      waiting.set(id, (d) => {
        clearTimeout(late);
        if (d.error) no(new Error(d.error.message));
        else ok(d.result);
      });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  const js = async (expression) =>
    (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result
      .value;
  let targetId;
  try {
    // Nobody sees it, where the browser can do that; tabs that come and go are a flicker.
    ({ targetId } = await send('Target.createTarget', { url: 'about:blank', hidden: true }).catch(
      () => send('Target.createTarget', { url: 'about:blank', background: true }),
    ));
    ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
    // A tab behind the shown one would load its pictures and lists only when somebody looks.
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await send('Page.enable');
    await send('Network.enable');
    await send('Network.setBlockedURLs', { urls: NOT_LOADED });
    await send('Fetch.enable', {
      patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }],
    });
    const went = await send('Page.navigate', { url });
    if (went.errorText) return { url, why: 'the site did not open' };
    // Counters and advertising load for long after the words stand there.
    let was = -1;
    let still = 0;
    for (let i = 0; i < 60 && still < 6 && url !== 'about:blank'; i++) {
      await sleep(150);
      const [s, n] = (await js(
        '[document.readyState, document.body ? document.body.textContent.length : 0]',
      ).catch(() => null)) ?? ['', 0];
      if (s === 'complete') break;
      still = s === 'interactive' && n > 500 && n === was ? still + 1 : 0;
      was = n;
    }
    return await use(js, { status });
  } finally {
    sessionId = undefined;
    if (targetId) await send('Target.closeTarget', { targetId }).catch(() => undefined);
    ws.close();
  }
}

async function main() {
  const out = [];
  const queue = [...job.urls];
  const busy = new Set();
  const until = Date.now() + job.each * 1000;
  const worker = async () => {
    while (queue.length) {
      if (Date.now() > until) return;
      const i = queue.findIndex((u) => !busy.has(new URL(u).hostname));
      if (i < 0) {
        await sleep(200);
        continue;
      }
      const [url] = queue.splice(i, 1);
      const host = new URL(url).hostname;
      busy.add(host);
      out.push(
        await Promise.race([
          read(url).catch((e) => ({ url, why: String(e.message).slice(0, 200) })),
          sleep(45_000).then(() => ({ url, why: 'it took too long' })),
        ]),
      );
      await sleep(300);
      busy.delete(host);
    }
  };
  await Promise.all(Array.from({ length: SIDE_BY_SIDE }, worker));
  closeDesk();
  await Promise.race([deskGone, sleep(1000)]);
  for (const url of queue) out.push({ url, why: 'not read, time was up' });
  fs.writeFileSync(job.out, zlib.gzipSync(JSON.stringify(out)));
  console.log(JSON.stringify({ out: job.out, pages: out.length }));
  process.exit(0);
}

if (started)
  main().catch((e) => {
    console.log(JSON.stringify({ error: String(e.message).slice(0, 300) }));
    process.exit(0);
  });
module.exports = { parse, mayRead };
