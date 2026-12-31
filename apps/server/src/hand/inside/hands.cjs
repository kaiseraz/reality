// The hands, inside the bot's computer. They list what the front window shows, by name, and do one
// step at a time: in the browser over its debugging port, in other programs over the accessibility
// bus (ax.py). No model in here, and nothing is guessed: a step whose element is gone fails.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');

const PORT = Number(process.env.HANDS_PORT || 9701);
const CDP = 'http://127.0.0.1:9222';
const PAGE = fs.readFileSync(path.join(__dirname, 'page.js'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const low = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();

/* ---------- The browser ---------- */

let ws;
let target;
let calls = 0;
let asked = ''; // What a dialog of the page asked; it was answered with no.
let reply = null; // What the plan answers, if this step makes the page ask: { yes, text }.
let answered = ''; // The question that got this answer.
let round = 0; // Counts the pieces of work: what an earlier one chose in a list of many goes.
const waiting = new Map();
const known = new Set();

const send = (method, params = {}) =>
  new Promise((ok, no) => {
    const id = ++calls;
    const late = setTimeout(() => {
      waiting.delete(id);
      no(new Error(`the browser did not answer (${method})`));
    }, 20_000);
    waiting.set(id, (d) => {
      clearTimeout(late);
      if (d.error) no(new Error(d.error.message));
      else ok(d.result);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });

function leave() {
  try {
    ws?.close();
  } catch {
    // Closed already.
  }
  ws = undefined;
  target = undefined;
  known.clear();
  asked = '';
  round = Date.now();
}

async function connect() {
  const all = await (await fetch(`${CDP}/json`)).json();
  const tabs = all.filter((t) => t.type === 'page' && !/^(devtools|chrome-ext)/.test(t.url));
  // A tab that has just come up is where the work goes on, as for a person.
  const fresh = known.size ? tabs.find((t) => !known.has(t.id)) : undefined;
  for (const t of tabs) known.add(t.id);
  const mine = ws?.readyState === 1 && tabs.some((t) => t.id === target);
  const next = fresh && fresh.id !== target ? fresh : mine ? undefined : tabs[0];
  if (!next) {
    if (!mine) throw new Error('the browser shows no page');
    return;
  }
  try {
    ws?.close();
  } catch {
    // Closed already.
  }
  target = next.id;
  ws = new WebSocket(next.webSocketDebuggerUrl);
  await new Promise((ok, no) => {
    ws.onopen = ok;
    ws.onerror = () => no(new Error('the browser refused the connection'));
  });
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && waiting.has(d.id)) {
      waiting.get(d.id)(d);
      waiting.delete(d.id);
    }
    if (d.method === 'Page.javascriptDialogOpening') {
      // A plain message is read and closed. A question ("Really delete?") is the bot's to answer.
      const { type } = d.params;
      const message = String(d.params.message).slice(0, 300);
      const known =
        reply &&
        ((type === 'prompt' && reply.text !== undefined) || (type === 'confirm' && reply.yes));
      if (known) answered = message;
      else if (type !== 'alert') asked = message;
      send('Page.handleJavaScriptDialog', {
        accept: type === 'alert' || Boolean(known),
        ...(known && type === 'prompt' ? { promptText: reply.text } : {}),
      }).catch(() => undefined);
      // One answer for one question: a second one was not in the plan.
      if (known) reply = null;
    }
  };
  await send('Page.enable');
  await send('Page.bringToFront');
}

async function js(expression) {
  const r = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (r.exceptionDetails)
    throw new Error(r.exceptionDetails.exception?.description?.slice(0, 200) || 'the page failed');
  return r.result.value;
}

const quiet = (ms) => `new Promise((ok) => {
  let t = setTimeout(done, ${ms}); const end = setTimeout(done, 2500);
  const o = new MutationObserver(() => { clearTimeout(t); t = setTimeout(done, ${ms}); });
  function done() { o.disconnect(); clearTimeout(t); clearTimeout(end); ok(1); }
  o.observe(document, { subtree: true, childList: true, attributes: true });
})`;

/** Until the page has loaded and stands still. */
async function calm(ms = 120) {
  const from = Date.now();
  while (Date.now() - from < 12_000) {
    try {
      if ((await js('document.readyState')) !== 'loading') {
        await js(quiet(ms));
        return;
      }
    } catch {
      // It is between two pages.
    }
    await sleep(80);
  }
}

const KEYS = {
  Return: ['Enter', 13, '\r'],
  Enter: ['Enter', 13, '\r'],
  Escape: ['Escape', 27],
  Tab: ['Tab', 9],
  Down: ['ArrowDown', 40],
  Up: ['ArrowUp', 38],
  Left: ['ArrowLeft', 37],
  Right: ['ArrowRight', 39],
  BackSpace: ['Backspace', 8],
  Delete: ['Delete', 46],
  Page_Down: ['PageDown', 34],
  Page_Up: ['PageUp', 33],
  End: ['End', 35],
  Home: ['Home', 36],
};
const MODS = { ctrl: 2, control: 2, shift: 8, alt: 1 };

async function key(combo) {
  const parts = combo.split('+');
  const last = parts.pop();
  const modifiers = parts.reduce((m, p) => m | (MODS[p.toLowerCase()] || 0), 0);
  const named = Object.entries(KEYS).find(([n]) => n.toLowerCase() === last.toLowerCase())?.[1];
  const [name, code, text] = named ?? [last, last.toUpperCase().charCodeAt(0)];
  const p = {
    key: name,
    code: name,
    windowsVirtualKeyCode: code,
    modifiers,
    ...(text && !modifiers ? { text } : {}),
  };
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...p });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...p });
}

/** Where the element stands now, and whether it can be used. */
const find = (n) =>
  js(`(() => {
    const e = window.__els?.[${n}];
    if (!e || !e.isConnected) return { gone: true };
    e.scrollIntoView({ block: 'center', behavior: 'instant' });
    let r = e.getBoundingClientRect();
    if (r.width < 2 && e.labels?.[0]) r = e.labels[0].getBoundingClientRect();
    // A link over two lines has two boxes, and the middle of both lies beside it.
    const parts = [...e.getClientRects()].filter((b) => b.width > 3 && b.height > 3)
      .sort((a, b) => b.width * b.height - a.width * a.height);
    if (parts.length > 1) r = parts[0];
    let x = r.left + r.width / 2, y = r.top + Math.min(r.height / 2, 200);
    const top = e.ownerDocument.elementFromPoint(x, y);
    // Inside a page of the page: the hand counts from the corner of the outer one.
    for (let w = e.ownerDocument.defaultView; w.frameElement; w = w.parent) {
      const f = w.frameElement, b = f.getBoundingClientRect();
      x += b.left + f.clientLeft; y += b.top + f.clientTop;
    }
    const free = !top || e.contains(top) || top.contains(e)
      || [...(e.labels || [])].some((l) => l.contains(top)) || e.getRootNode() !== document;
    return { x, y, tag: e.tagName, type: e.type || '', covered: !free, checked: e.checked,
      off: !!e.disabled, on: /checkbox|switch|radio/.test(e.getAttribute('role') ?? '')
        ? e.getAttribute('aria-checked') === 'true' : null, opts: e.tagName === 'SELECT' ? [...e.options].map((o) => o.text.trim()) : null };
  })()`);

async function click(at, count = 1, button = 'left') {
  const p = { x: at.x, y: at.y, button };
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
  for (let clickCount = 1; clickCount <= count; clickCount++) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, clickCount });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p, clickCount });
  }
}

const changed = (more = '') => `
  e.dispatchEvent(new Event('input', { bubbles: true }));
  e.dispatchEvent(new Event('change', { bubbles: true })); ${more}`;

async function choose(n, at, text) {
  const want = low(text);
  const same = at.opts.findIndex((o) => low(o) === want);
  const like = at.opts.filter((o) => low(o).includes(want));
  const i =
    same >= 0 ? same : like.length === 1 ? at.opts.findIndex((o) => low(o).includes(want)) : -1;
  if (i < 0) throw new Error('the list has no such entry');
  await js(`(() => { const e = window.__els[${n}]; 
    if (e.multiple) {
      if (e.__round !== ${round}) for (const o of e.options) o.selected = false;
      e.__round = ${round}; e.options[${i}].selected = true;
    } else e.selectedIndex = ${i}; ${changed()} })()`);
  await calm();
}

/** Types into a field as a person does, the last letter with a real key, and reads it back. */
async function write(n, at, text) {
  await click(at);
  await js(`(() => { const e = window.__els[${n}]; e.focus(); e.select?.();
    if (e.isContentEditable) e.ownerDocument.getSelection().selectAllChildren(e); })()`);
  if (text === '') await key('Delete');
  else {
    const letters = [...text];
    const last = letters.pop();
    if (letters.length) await send('Input.insertText', { text: letters.join('') });
    if (/^[\x20-\x7e]$/.test(last)) {
      const p = { key: last, windowsVirtualKeyCode: last.toUpperCase().charCodeAt(0) };
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...p, text: last });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...p });
    } else await send('Input.insertText', { text: last });
  }
  await calm(60);
  const holds = await js(
    `(() => { const e = window.__els[${n}]; return e.value ?? e.innerText; })()`,
  );
  if (low(holds) !== low(text))
    throw new Error(`the field holds "${String(holds).slice(0, 60)}" now`);
}

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const GERMAN = { mär: 'mar', mrz: 'mar', mai: 'may', okt: 'oct', dez: 'dec' };

/**
 * A day or a time as people write it, in the form such a field takes. "03/04/2027" is read in the
 * order the browser itself shows dates in. Anything else stays as it is, never guessed.
 */
function plainDate(type, text, monthFirst) {
  const two = (x) => String(x).padStart(2, '0');
  const t = text.trim();
  if (type === 'time') {
    const m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?$/i.exec(t);
    if (!m) return /^\d:\d{2}$/.test(t) ? `0${t}` : text;
    return `${two((m[1] % 12) + (/p/i.test(m[3]) ? 12 : 0))}:${m[2] ?? '00'}`;
  }
  if (type !== 'date') return text;
  let y, m, d;
  const n = /^(\d{1,2})([./-])\s?(\d{1,2})\2\s?(\d{4})$/.exec(t);
  const w =
    /^(\d{1,2})(?:st|nd|rd|th)?\.?\s+(\p{L}{3})\p{L}*\.?,?\s+(\d{4})$/u.exec(t) ??
    /^(\p{L}{3})\p{L}*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/u.exec(t);
  if (n) {
    const [a, b] = [Number(n[1]), Number(n[3])];
    y = n[4];
    [m, d] = b > 12 || (a <= 12 && n[2] !== '.' && monthFirst) ? [a, b] : [b, a];
  } else if (w) {
    const word = (/\d/.test(w[1]) ? w[2] : w[1]).toLowerCase();
    y = w[3];
    m = MONTHS.indexOf(GERMAN[word] ?? word) + 1;
    d = Number(/\d/.test(w[1]) ? w[1] : w[2]);
  }
  return m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${two(m)}-${two(d)}` : text;
}

async function set(n, at, text) {
  if (at.opts) return choose(n, at, text);
  if (at.type === 'password') throw new Error('a password is the person’s to type');
  // A switch the page has drawn itself.
  if (at.on !== null && !/checkbox|radio/.test(at.type)) {
    if (at.on !== /^(1|true|on|yes|checked)$/i.test(text)) await click(at);
    return calm();
  }
  if (/checkbox|radio/.test(at.type)) {
    const on = /^(1|true|on|yes|checked)$/i.test(text);
    if (at.checked !== on) await click(at);
    return calm();
  }
  if (/^(date|time|month|color|range|week|datetime-local)$/.test(at.type)) {
    const monthFirst = await js(
      `new Intl.DateTimeFormat().formatToParts(0).find((p) => /day|month/.test(p.type)).type === 'month'`,
    );
    const value = plainDate(at.type, text, monthFirst);
    const held = await js(`(() => { const e = window.__els[${n}];
      const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      d.call(e, ${JSON.stringify(value)}); ${changed('return e.value;')} })()`);
    if (!held)
      throw new Error(
        `it takes ${at.type === 'date' ? 'YYYY-MM-DD' : `another form of ${at.type}`}`,
      );
    await calm();
    return held;
  }
  return write(n, at, text);
}

async function act(s) {
  asked = '';
  answered = '';
  reply = s.reply ?? null;
  if (s.do === 'go') {
    await send('Page.navigate', { url: s.url });
    await sleep(60);
    return calm(200);
  }
  if (s.do === 'key') {
    await key(s.key);
    return calm();
  }
  if (s.do === 'type') {
    const secret = await js(`document.activeElement?.type === 'password'`);
    if (secret) throw new Error('a password is the person’s to type');
    await send('Input.insertText', { text: s.text });
    return calm(60);
  }
  if (s.do === 'scroll') {
    await js(`scrollBy({ top: ${s.up ? -1 : 1} * innerHeight * 0.85, behavior: 'instant' })`);
    return calm();
  }
  const at = await find(s.n);
  if (at.gone) throw new Error('the screen changed');
  if (at.off) throw new Error('it is disabled');
  if (at.tag === 'OPTION') {
    await js(`(() => { const o = window.__els[${s.n}], e = o.closest('select');
      e.value = o.value; o.selected = true; window.__open = null; ${changed()} })()`);
    return calm();
  }
  if (at.covered && at.tag === 'A' && s.do === 'press') {
    await js(`window.__els[${s.n}].click()`);
    await sleep(60);
    return calm();
  }
  if (at.covered) throw new Error('something covers it');
  if (s.do === 'set') return set(s.n, at, s.text);
  if (at.tag === 'SELECT') return js(`void (window.__open = window.__els[${s.n}])`);
  await click(at, s.do === 'double' ? 2 : 1, s.do === 'menu' ? 'right' : 'left');
  await sleep(30);
  return calm();
}

/* ---------- Other programs ---------- */

let reader = null;
let rest = '';
const lines = [];

/** Asks the reader of the accessibility bus, which stays up between two questions. */
function native(question) {
  if (!reader) {
    rest = '';
    const run = [
      path.join(__dirname, 'desk.sh'),
      '/usr/bin/python3',
      path.join(__dirname, 'ax.py'),
    ];
    reader = spawn('bash', run, { stdio: ['pipe', 'pipe', 'inherit'] });
    reader.stdin.on('error', () => undefined);
    reader.stdout.on('data', (d) => {
      rest += d;
      for (let i = rest.indexOf('\n'); i >= 0; i = rest.indexOf('\n')) {
        const line = rest.slice(0, i);
        rest = rest.slice(i + 1);
        if (line.startsWith('{')) lines.shift()?.(JSON.parse(line));
      }
    });
    let spoke = false;
    reader.stdout.once('data', () => (spoke = true));
    reader.on('exit', () => {
      reader = null;
      const error = spoke
        ? 'the reader of this program stopped'
        : 'this computer cannot read programs, its image is from before that was possible';
      while (lines.length) lines.shift()({ error });
    });
  }
  return new Promise((ok) => {
    lines.push(ok);
    reader.stdin.write(`${JSON.stringify(question)}\n`);
  });
}

const run = (file, args) =>
  new Promise((ok) => {
    const env = { ...process.env, DISPLAY: process.env.DISPLAY || ':99' };
    execFile(file, args, { env, timeout: 5000 }, (_err, out) => ok(String(out ?? '').trim()));
  });

/** Which window is in front: a page of the browser, or a program. */
async function front() {
  const id = await run('xdotool', ['getactivewindow']);
  if (!id) return { kind: 'none', title: '' };
  const title = await run('xdotool', ['getwindowname', id]);
  const kind = /chrom/i.test(await run('xprop', ['-id', id, 'WM_CLASS'])) ? 'web' : 'program';
  // The lab bench is a page too, in a window of its own that the browser's port does not show.
  return { kind: /provebench/i.test(title) && !/chromium/i.test(title) ? 'none' : kind, title };
}

function fileThere(p) {
  let is = null;
  let near = [];
  let inside = null;
  try {
    const s = fs.statSync(p);
    is = { size: s.size, age: Date.now() - s.mtimeMs };
  } catch {
    // Not there.
  }
  try {
    near = fs.readdirSync(path.dirname(p)).filter((x) => x.startsWith(path.basename(p)));
  } catch {
    // No such folder.
  }
  // A program may give what it saves a folder of its own: "a/x.pro" lands as "a/x/x.pro".
  const { dir, name, ext } = path.parse(p);
  for (const sub of [name, name + ext])
    for (const file of [name + ext, name + ext + ext])
      try {
        const s = fs.statSync(path.join(dir, sub, file));
        if (s.isFile() && !inside)
          inside = { path: path.join(dir, sub, file), size: s.size, age: Date.now() - s.mtimeMs };
      } catch {
        // Not there either.
      }
  return { is, near: near.slice(0, 5), inside };
}

async function answer(url, body) {
  if (url === '/up') return { ok: true };
  if (url === '/front') return front();
  if (url === '/end') {
    leave();
    return { ok: true };
  }
  if (url === '/n/see') return native({ cmd: 'see' });
  if (url === '/n/menus') return native({ cmd: 'menus' });
  if (url === '/n/command') return native({ cmd: 'command', path: body.path });
  if (url === '/n/act') return native({ cmd: 'act', step: body });
  if (url === '/n/file') return fileThere(body.path);
  if (url === '/see') {
    await connect();
    return (await js(PAGE)) ?? { error: 'the page is loading' };
  }
  if (url === '/act') {
    await connect();
    const value = await act(body);
    if (asked) throw new Error(`the page asked "${asked}" and got no for an answer`);
    await connect();
    return {
      ok: true,
      ...(typeof value === 'string' ? { value } : {}),
      ...(answered ? { answered } : {}),
    };
  }
  return { error: 'unknown' };
}

http
  .createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    let out;
    try {
      out = await answer(req.url, text ? JSON.parse(text) : {});
    } catch (e) {
      out = { error: e.message };
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(out));
  })
  .listen(PORT, '127.0.0.1');
