/* global document, window, location, scrollY, innerHeight, innerWidth, getComputedStyle */
// Runs in the page: what can be used and read, one entry per element, in reading order.
(() => {
  // A reading that still goes by for the person ends here: nothing may move under the hand.
  window.__realityReading?.stop();
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    if (
      el.checkVisibility &&
      !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    )
      return null;
    return r;
  };
  const txt = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const nameOf = (el) => {
    const a = el.getAttribute('aria-label');
    if (txt(a)) return txt(a);
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = txt(
        by
          .split(/\s+/)
          .map((i) => el.getRootNode().getElementById?.(i)?.innerText || '')
          .join(' '),
      );
      if (t) return t;
    }
    if (el.labels && el.labels.length) {
      const t = txt(
        [...el.labels]
          .map((l) =>
            [...l.childNodes]
              .filter((n) => !(n.nodeType === 1 && /^(SELECT|INPUT|TEXTAREA)$/.test(n.tagName)))
              .map((n) => n.textContent)
              .join(' '),
          )
          .join(' '),
      );
      if (t) return t;
    }
    if (/^(INPUT)$/.test(el.tagName) && /^(submit|button|reset)$/.test(el.type))
      return txt(el.value || el.type);
    // without a label of its own a field goes by the text beside it, as a person reads it: the text of the smallest box that holds this one field
    // a box to tick goes by the text right after it, else by the text of its row
    if (el.tagName === 'INPUT' && /^(checkbox|radio)$/.test(el.type)) {
      let n = el.nextSibling;
      while (n && !txt(n.textContent) && !(n.nodeType === 1 && /^(INPUT)$/.test(n.tagName)))
        n = n.nextSibling;
      const t = n && !(n.nodeType === 1 && /^INPUT$/.test(n.tagName)) ? txt(n.textContent) : '';
      if (t && t.length < 80) return t;
    }
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !txt(el.placeholder)) {
      let b = el.parentElement;
      for (
        let i = 0;
        i < 4 && b && b.querySelectorAll('input:not([type=hidden]),select,textarea').length === 1;
        i++, b = b.parentElement
      ) {
        const c = b.cloneNode(true);
        c.querySelectorAll('select,textarea,button,script,style').forEach((x) => x.remove());
        const t = txt(c.textContent);
        if (t && t.length < 80) return t;
        if (t) break;
      }
    }
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
      return txt(el.placeholder || el.title || el.name || '');
    // A sign alone ("⧉") says less than the words that come up over it.
    const own = txt(el.innerText || el.textContent);
    if (own && !/[\p{L}\p{N}]/u.test(own) && txt(el.title)) return txt(el.title);
    return (
      own ||
      txt(el.title) ||
      txt(
        el.querySelector('img[alt],svg[aria-label]')?.getAttribute('alt') ||
          el.querySelector('svg title')?.textContent,
      ) ||
      ''
    );
  };
  const roleOf = (el) => {
    const r = el.getAttribute('role');
    const t = el.tagName;
    const m = {
      button: 'button',
      link: 'link',
      checkbox: 'check_box',
      switch: 'check_box',
      radio: 'radio_button',
      textbox: 'text_field',
      searchbox: 'search_field',
      combobox: 'combo_box',
      menuitem: 'menu_item',
      menuitemcheckbox: 'menu_item',
      option: 'menu_item',
      tab: 'tab',
      slider: 'slider',
    };
    if (r && m[r] && !/^(INPUT|TEXTAREA|SELECT)$/.test(t)) return m[r];
    if (t === 'A' && el.hasAttribute('href')) return 'link';
    if (t === 'BUTTON' || t === 'SUMMARY') return 'button';
    if (t === 'SELECT') return 'pop_up_button';
    if (t === 'TEXTAREA') return 'text_area';
    if (t === 'INPUT') {
      const k = el.type;
      if (k === 'hidden' || k === 'file') return null;
      if (/^(submit|button|reset|image)$/.test(k)) return 'button';
      if (k === 'checkbox') return 'check_box';
      if (k === 'radio') return 'radio_button';
      if (k === 'range') return 'slider';
      if (k === 'password') return 'secure_text_field';
      if (k === 'search') return 'search_field';
      return 'text_field';
    }
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return 'text_area';
    if (/^H[1-6]$/.test(t)) return 'heading';
    // a small picture to press that says what it is, and anything that takes a press by itself
    if (
      /^(SPAN|DIV|I|TD|LI|IMG)$/.test(t) &&
      (el.title || el.getAttribute('aria-label') || el.hasAttribute('onclick')) &&
      !el.parentElement?.closest('a,button,label,[onclick]') &&
      !el.querySelector('a,button,input,select') &&
      getComputedStyle(el).cursor === 'pointer'
    )
      return 'button';
    // A key drawn as plain text: the hand over it says that it can be pressed.
    if (
      /^(SPAN|DIV|I|B|TD|LI|P|IMG)$/.test(t) &&
      getComputedStyle(el).cursor === 'pointer' &&
      getComputedStyle(el.parentElement).cursor !== 'pointer' &&
      !el.closest('a,button,label,select') &&
      !el.querySelector('a,button,input,select,textarea,label') &&
      txt(el.innerText || el.getAttribute('alt')).length > 0 &&
      txt(el.innerText).length <= 60
    )
      return 'button';
    return null;
  };
  const out = [];
  const els = [];
  const active = (() => {
    let a = document.activeElement;
    while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
    return a;
  })();
  const modal = [...document.querySelectorAll('dialog[open],[aria-modal="true"]')]
    .filter(vis)
    .pop();
  const add = (el, role, name, r, extra) => {
    const e = {
      role,
      name: name.slice(0, 300),
      y: Math.round(r.top + scrollY),
      in: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth,
      ...extra,
    };
    els.push(el);
    out.push(e);
  };
  const walk = (node, inside) => {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) {
        const s = txt(n.textContent);
        if (
          inside ||
          !s ||
          (s.length < 2 && !/\d/.test(s)) ||
          n.parentElement?.closest('label')?.control
        )
          continue;
        const p = n.parentElement;
        if (!p) continue;
        const r = vis(p);
        if (!r) continue;
        const last = out[out.length - 1];
        if (
          last &&
          last.role === 'static_text' &&
          last.block === (p.closest('p,li,td,th,dd,dt,div,section') || p) &&
          last.name.length < 300
        ) {
          last.name = (last.name + ' ' + s).slice(0, 300);
          continue;
        }
        add(p, 'static_text', s, r, { block: p.closest('p,li,td,th,dd,dt,div,section') || p });
        continue;
      }
      if (n.nodeType !== 1 || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD|SVG|svg)$/.test(n.tagName))
        continue;
      if (n.getAttribute('aria-hidden') === 'true') continue;
      const role = roleOf(n);
      let within = inside;
      if (role) {
        let r = vis(n);
        if (!r && (role === 'check_box' || role === 'radio_button') && n.labels?.[0])
          r = vis(n.labels[0]);
        if (
          !r &&
          (role === 'check_box' || role === 'radio_button') &&
          n.checkVisibility?.({ visibilityProperty: true })
        ) {
          const b = n.getBoundingClientRect();
          if (b.width > 5 && b.height > 5) r = b;
        }
        if (r) {
          const x = {};
          if (/^(INPUT|TEXTAREA)$/.test(n.tagName) && !/button|check|radio/.test(role))
            x.value = role === 'secure_text_field' ? undefined : n.value;
          else if (n.isContentEditable && role === 'text_area') x.value = txt(n.innerText);
          if (n.tagName === 'SELECT') {
            x.value = [...n.selectedOptions].map((o) => txt(o.text)).join(', ');
            if (n.multiple) x.many = true;
            x.opts = [...n.options].map((o) => txt(o.text)).slice(0, 40);
          }
          if (role === 'check_box' || role === 'radio_button')
            x.value = (n.checked ?? n.getAttribute('aria-checked') === 'true') ? '1' : '0';
          if (n === active) x.focused = true;
          if (n.disabled || n.getAttribute('aria-disabled') === 'true') x.disabled = true;
          if (n.getAttribute('aria-selected') === 'true') x.selected = true;
          if (role === 'button' || role === 'menu_item' || role === 'tab') {
            x.look = `${n.getAttribute('class') ?? ''}|${n.getAttribute('aria-pressed') ?? ''}`;
            // Drawn by the page itself: its colour is all that says it is chosen.
            if (!/^(BUTTON|A|INPUT|SUMMARY)$/.test(n.tagName))
              x.look += getComputedStyle(n).backgroundColor;
            if (
              /(^|[-_ ])(active|selected|checked|current|chosen|on)($|[-_ ])/.test(
                n.getAttribute('class') ?? '',
              ) ||
              n.getAttribute('aria-pressed') === 'true'
            )
              x.selected = true;
          }
          add(n, role, nameOf(n), r, x);
          within = role !== 'heading' || !n.querySelector('a,button');
        }
      }
      if (n.tagName === 'SELECT' && n === window.__open) {
        const r = n.getBoundingClientRect();
        [...n.options]
          .slice(0, 60)
          .forEach((o) =>
            add(o, 'menu_item', txt(o.text), r, { selected: o.selected || undefined }),
          );
      }
      if (n.tagName === 'SELECT' || n.tagName === 'TEXTAREA') continue;
      const fixedOut = getComputedStyle(n).display === 'none';
      if (fixedOut) continue;
      if (n.shadowRoot) walk(n.shadowRoot, within);
      // A page inside the page, if it is of the same site; another site's cannot be read from here.
      if (n.tagName === 'IFRAME') {
        const inner = vis(n) && n.contentDocument?.body;
        if (inner) walk(inner, false);
        continue;
      }
      walk(n, within);
    }
  };
  walk(modal || document.body, false);
  const same = new Map();
  out.forEach((e, i) => {
    if (/button|check_box|radio/.test(e.role) && e.name) {
      const k = e.role + '|' + e.name;
      same.set(k, [...(same.get(k) ?? []), i]);
    }
  });
  for (const g of same.values())
    if (g.length > 1 && g.length < 1500) {
      const t = g.map((i) => {
        let b = els[i].closest('li,tr,article,[role=row],[role=listitem]');
        if (!b && g.length < 60) {
          /* no row by name: the largest box that holds only this one of them */ const mates = g
            .map((k) => els[k])
            .filter((x) => x !== els[i]);
          let p = els[i].parentElement;
          while (p && p !== document.body && !mates.some((x) => p.contains(x))) {
            b = p;
            p = p.parentElement;
          }
        }
        if (!b) return '';
        const c = b.cloneNode(true);
        c.querySelectorAll('[title],button,script,style,select').forEach((x) => x.remove());
        c.querySelectorAll('td,th,div,p,li').forEach((x) => x.append(' '));
        const t = txt(c.textContent).replace(out[i].name, '').trim();
        out[i].row = t.slice(0, 200);
        return t.slice(0, 40);
      });
      if (t.every(Boolean) && new Set(t).size === t.length)
        g.forEach((i, k) => {
          out[i].name = `${out[i].name} (${t[k]})`.slice(0, 120);
        });
    }
  // A button that is alone of its name: what stands beside it says which entry it belongs to.
  out.forEach((e, i) => {
    if (!/button|link/.test(e.role) || !e.name || same.get(`${e.role}|${e.name}`)?.length !== 1)
      return;
    let b = els[i].parentElement;
    for (let k = 0; k < 5 && b && b !== document.body; k++, b = b.parentElement) {
      const t = txt(b.innerText);
      if (t.length <= e.name.length) continue;
      if (t.length < 200) e.row = t;
      return;
    }
  });
  window.__els = els;
  return {
    title: document.title,
    url: location.href,
    h: innerHeight,
    scrollY: Math.round(scrollY),
    full: document.documentElement.scrollHeight,
    els: out.map(({ block: _block, ...e }) => e),
  };
})();
