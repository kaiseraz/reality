/* eslint-disable @typescript-eslint/no-unused-expressions -- crawl.cjs calls the function it is. */
// The text of a page as markdown, taken from the page itself: headings, lists, rows of tables with
// their columns, links, and what the page tells machines about its product. What is folded away
// (the tab "Specifications" of a shop) belongs to it; its menus and its foot do not.
(document, address) => {
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|IFRAME|NAV|FOOTER|BUTTON|SELECT|FORM|DIALOG)$/;
  const BLOCK =
    /^(P|DIV|SECTION|ARTICLE|MAIN|HEADER|ASIDE|UL|OL|TABLE|BLOCKQUOTE|PRE|FIGURE|FIGCAPTION|DETAILS|SUMMARY|ADDRESS|HR|DL)$/;
  const flat = (s) => s.replace(/\s+/g, ' ').trim();
  const out = [];
  let line = '';
  const end = () => {
    if (line.trim()) out.push(flat(line), '');
    line = '';
  };
  const cell = (e) =>
    flat(e.textContent || '')
      .replace(/\|/g, '/')
      .slice(0, 400);
  const row = (cells) => out.push(`| ${cells.join(' | ')} |`);

  const walk = (n) => {
    if (n.nodeType === 3) {
      line += n.data;
      return;
    }
    if (n.nodeType !== 1 || SKIP.test(n.tagName.toUpperCase())) return;
    const tag = n.tagName;
    // A formula as its author wrote it stands beside what the browser draws of it.
    if (/^math$/i.test(tag) || /\b(katex|mwe-math-element)\b/.test(n.getAttribute('class') || '')) {
      const tex = n.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
      if (tex) {
        line += ` $${flat(tex).replace(/\$/g, '')}$ `;
        return;
      }
    }
    if (tag === 'IMG') {
      picture(n);
      return;
    }
    if (n.getAttribute('role') === 'navigation') return;
    // Price and currency are often in pieces that only belong together for the eye.
    if (/^H[1-6]$/.test(tag)) {
      end();
      if (flat(n.textContent)) out.push(`${'#'.repeat(Number(tag[1]))} ${flat(n.textContent)}`, '');
      return;
    }
    if (tag === 'TABLE' && !n.querySelector('table')) {
      end();
      for (const [i, r] of [...n.rows].entries()) {
        const cells = [...r.cells].map(cell);
        if (!cells.some(Boolean)) continue;
        row(cells);
        if (i === 0 && cells.length > 1 && [...r.cells].every((c) => c.tagName === 'TH'))
          row(cells.map(() => '---'));
      }
      out.push('');
      for (const a of n.querySelectorAll('a[href]'))
        if (/\.pdf([?#]|$)/i.test(a.href)) out.push(`[${cell(a)}](${a.href})`, '');
      return;
    }
    if (tag === 'DL') {
      end();
      let name = '';
      for (const e of n.querySelectorAll('dt, dd'))
        if (e.tagName === 'DT') name = cell(e);
        else row([name, cell(e)]);
      out.push('');
      return;
    }
    if (tag === 'LI') {
      end();
      line = '- ';
      for (const c of n.childNodes) walk(c);
      if (line.trim() === '-') line = '';
      end();
      return;
    }
    if (tag === 'BR') {
      end();
      return;
    }
    if (tag === 'A' && n.href && flat(n.textContent)) {
      line += `[${flat(n.textContent).replace(/[[\]]/g, '')}](${n.href.replace(/[()\s]/g, encodeURIComponent)})`;
      return;
    }
    const block = BLOCK.test(tag);
    if (block) end();
    for (const c of n.childNodes) walk(c);
    if (block) end();
    else if (/^(TD|TH|SPAN|LABEL)$/.test(tag)) line += ' ';
  };

  // Pictures with words of their own, after the text: a drawing is found by what it is called.
  const pictures = new Map();
  const picture = (n) => {
    const width = Number(n.getAttribute('width')) || 999;
    const fig = n.closest('figure, .thumb, .gallerybox');
    const said =
      flat(fig?.querySelector('figcaption, .thumbcaption, .gallerytext')?.textContent || '') ||
      flat(n.getAttribute('alt') || n.getAttribute('title') || '');
    if (width < 120 || said.length < 6) return;
    const wide = (n.getAttribute('srcset') || n.getAttribute('data-srcset') || '')
      .split(/,\s+/)
      .map((s) => s.trim().split(/\s+/))
      .filter((s) => s[0])
      .sort((a, b) => Number.parseFloat(b[1] || '1') - Number.parseFloat(a[1] || '1'))[0]?.[0];
    try {
      const url = new URL(
        wide || n.getAttribute('data-src') || n.getAttribute('src') || '',
        n.baseURI,
      );
      if (/^https?:$/.test(url.protocol) && pictures.size < 60)
        pictures.set(url.href, said.replace(/[[\]]/g, '').slice(0, 240));
    } catch {
      // No address, no picture.
    }
  };

  // schema.org: how a page tells search engines name, price and measures of what it sells.
  const data = [];
  const say = (k, v) => {
    if (v !== undefined && v !== null && typeof v !== 'object' && flat(String(v)))
      data.push(`| ${k} | ${flat(String(v)).replace(/\|/g, '/').slice(0, 200)} |`);
  };
  const product = (p) => {
    say('Name', p.name);
    say('Brand', p.brand?.name ?? p.brand);
    say('SKU', p.sku ?? p.mpn);
    for (const o of [p.offers].flat().filter(Boolean).slice(0, 3)) {
      const price = o.price ?? o.lowPrice ?? [o.priceSpecification].flat()[0]?.price;
      if (price)
        say(
          'Price',
          `${String(price).replace(/(\.\d\d)0+$/, '$1')} ${o.priceCurrency ?? [o.priceSpecification].flat()[0]?.priceCurrency ?? ''}`,
        );
    }
    for (const k of ['weight', 'width', 'height', 'depth', 'material'])
      say(k, p[k]?.value ? `${p[k].value} ${p[k].unitText ?? p[k].unitCode ?? ''}` : p[k]);
    for (const a of [p.additionalProperty].flat().filter(Boolean).slice(0, 40))
      say(a.name, `${a.value ?? ''} ${a.unitText ?? ''}`);
  };
  const seek = (x, depth = 0) => {
    if (!x || typeof x !== 'object' || depth > 4) return;
    if (Array.isArray(x)) {
      for (const y of x.slice(0, 30)) seek(y, depth + 1);
      return;
    }
    if ([x['@type']].flat().some((t) => /^Product(Group)?$/.test(t))) {
      if (!data.length) product(x);
    } else for (const k of ['@graph', 'mainEntity']) seek(x[k], depth + 1);
  };
  for (const s of document.querySelectorAll('script[type="application/ld+json"]'))
    try {
      seek(JSON.parse(s.textContent));
    } catch {
      // Broken data is no data.
    }

  walk(document.body);
  end();
  if (pictures.size) out.push('## Pictures', '');
  for (const [url, said] of pictures)
    out.push(
      `![${said}](${url.replace(/[()\s]/g, (c) => ({ '(': '%28', ')': '%29' })[c] || '%20')})`,
      '',
    );
  const text = out.join('\n').replace(/\n{3,}/g, '\n\n');
  return {
    title: document.title,
    url: address,
    text: (data.length ? `## Product data\n\n${data.join('\n')}\n\n` : '') + text.slice(0, 400_000),
  };
};
