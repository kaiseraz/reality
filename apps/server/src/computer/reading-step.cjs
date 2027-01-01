// Runs reading.js in the page that the bot's browser shows, over its debugging port.
//   node reading-step.cjs <base64 of {code, url?, open?, tab?, site?}>
const CDP = 'http://127.0.0.1:9222';
const job = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'));
const late = setTimeout(() => process.exit(3), job.site === undefined ? 24_000 : 95_000);

(async () => {
  const tabs = (await (await fetch(`${CDP}/json`)).json()).filter(
    (t) => t.type === 'page' && !/^(devtools|chrome-ext)/.test(t.url),
  );
  const tab = tabs.find((t) => t.id === job.tab) ?? tabs.find((t) => t.url === job.url) ?? tabs[0];
  if (!tab) throw new Error('the browser shows no page');
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((ok, no) => {
    ws.onopen = ok;
    ws.onerror = () => no(new Error('the browser refused the connection'));
  });
  let calls = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    waiting.get(d.id)?.(d);
    waiting.delete(d.id);
  };
  const send = (method, params = {}) =>
    new Promise((ok, no) => {
      waiting.set(++calls, (d) => (d.error ? no(new Error(d.error.message)) : ok(d.result)));
      ws.send(JSON.stringify({ id: calls, method, params }));
    });
  const js = async (expression) => {
    const r = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails)
      throw new Error(r.exceptionDetails.exception?.description ?? 'the page failed');
    return r.result.value;
  };
  if (job.open) {
    await send('Page.bringToFront');
    const r = await send('Page.navigate', { url: job.open });
    if (r.errorText) throw new Error(r.errorText);
    for (let i = 0; i < 100; i++) {
      await new Promise((ok) => setTimeout(ok, 100));
      const s = await js('location.href + " " + document.readyState').catch(() => '');
      if ((job.site || s.startsWith(job.open)) && s.endsWith('complete')) break;
      if (job.site && i > 25 && s.endsWith('interactive')) break;
      if (job.site && i > 60) break;
    }
  }
  console.log(JSON.stringify({ tab: tab.id, ...(await js(job.code)) }));
  clearTimeout(late);
  ws.close();
})().catch((e) => {
  console.log(JSON.stringify({ error: String(e.message).slice(0, 300) }));
  process.exit(0);
});
