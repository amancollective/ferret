// The Ferret dashboard. On the project's website (or with #demo) it runs as a demo
// with a made-up brand, and nothing is saved or searched.
(() => {
  const $ = (id) => document.getElementById(id);
  const ROOT = new URL('../', location.href);
  const DEMO = location.hash === '#demo' || location.hostname.endsWith('github.io');
  const STATUS = { new: 'New', reviewing: 'Checking', copy: 'Confirmed copy', 'not-a-copy': 'Not a copy', 'notice-sent': 'Notice sent', gone: 'Taken down' };
  const DONE = ['not-a-copy', 'gone'];
  let state = null;
  let demo = null;
  let poll = null;
  let noticeFor = null;

  function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'text') e.textContent = v;
      else if (k === 'value') e.value = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid);
    return e;
  }
  let toastTimer;
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4000); }
  const when = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const lines = (s) => String(s).split('\n').map((x) => x.trim()).filter(Boolean);
  const showError = (id, msg) => { $(id).textContent = msg || ''; $(id).hidden = !msg; };

  async function api(path, { method = 'GET', body, raw, type } = {}) {
    if (DEMO) return demoApi(path, method, body);
    const headers = { Accept: 'application/json', ...(method !== 'GET' ? { 'X-Ferret': '1' } : {}) };
    if (body) headers['Content-Type'] = 'application/json';
    if (raw) headers['Content-Type'] = type;
    const res = await fetch(new URL(`api${path}`, ROOT), { method, headers, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || `Something went wrong (${res.status}).`); e.status = res.status; e.data = data; throw e; }
    return data;
  }

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    showError('login-error');
    try { await api('/login', { method: 'POST', body: { password: $('login-password').value } }); $('login-password').value = ''; await load(); } catch (err) { showError('login-error', err.message); }
  });
  $('logout').addEventListener('click', async () => { await api('/logout', { method: 'POST' }).catch(() => {}); location.reload(); });

  async function load() {
    if (DEMO && !demo) demo = await (await fetch(new URL('demo/demo.json', ROOT))).json();
    try { state = await api('/state'); } catch (e) {
      if (e.status === 401) {
        $('dash').hidden = true; $('login').hidden = false;
        if (e.data?.passwordSet === false) $('login-lead').textContent = 'The dashboard only opens on the computer running Ferret until FERRET_PASSWORD is set.';
        return;
      }
      return toast(e.message);
    }
    $('login').hidden = true; $('dash').hidden = false;
    $('demo-note').hidden = !DEMO;
    $('logout').hidden = DEMO || !state.setup.passwordSet;
    $('photo-note').hidden = DEMO || state.photos;
    const todo = !state.settings.keySet ? 'Add your search key in <a href="#settings">Settings</a>' : !state.brand.domains.length ? 'Add your own website under <a href="#brand">Brand</a>' : !state.products.length ? 'Add your first product under <a href="#products">Products</a>' : '';
    $('setup-note').hidden = DEMO || !todo;
    if (todo) $('setup-note').innerHTML = `${todo}, then press Scan now.`;
    $('csv').hidden = DEMO;
    renderScan(); renderFindings(); renderProducts(); renderBrand(); renderSettings();
    showTab();
  }

  const TABS = ['findings', 'products', 'brand', 'settings'];
  function showTab() {
    const tab = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'findings';
    for (const t of TABS) $(t).hidden = t !== tab;
    for (const a of document.querySelectorAll('#tabs a')) { if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
  }
  window.addEventListener('hashchange', () => { if (state) showTab(); });

  // ----- scanning -----
  function renderScan() {
    const s = state.scanning;
    $('scan').disabled = Boolean(s);
    $('scan').textContent = s ? 'Scanning…' : 'Scan now';
    $('scan-step').textContent = s ? s.step.slice(0, 70) : `${state.settings.searchesLeft} searches left this month`;
    clearTimeout(poll);
    if (s) poll = setTimeout(load, 2000);
  }
  $('scan').addEventListener('click', async () => {
    try { await api('/scan', { method: 'POST' }); await load(); } catch (e) { toast(e.message); }
  });

  // ----- findings -----
  function renderFindings() {
    const filter = $('filter').value;
    const shown = state.findings.filter((f) => (filter === 'all' ? true : filter === 'likely' ? f.level === 'likely' && !DONE.includes(f.status) : !DONE.includes(f.status))).sort((a, b) => b.score - a.score || String(b.lastSeen).localeCompare(String(a.lastSeen)));
    const open = state.findings.filter((f) => f.status === 'new').length;
    $('open-count').hidden = !open; $('open-count').textContent = open;
    const list = $('list');
    list.replaceChildren();
    if (!shown.length) list.append(el('div', { class: 'card empty' }, state.findings.length ? 'Nothing here with this filter.' : state.scans.length ? 'No copies found so far. Ferret will keep looking.' : 'No scans yet. Once you\'ve added a product, press Scan now.'));
    for (const f of shown) list.append(findingCard(f));
    const scans = $('scans');
    scans.replaceChildren(...(state.scans.length ? state.scans.slice(0, 6).map((x) => el('div', { text: scanLine(x) })) : [el('p', { class: 'mute', text: 'None yet.' })]));
  }
  $('filter').addEventListener('change', () => renderFindings());
  function scanLine(x) {
    const day = when(x.startedAt);
    const errors = x.errors ?? [];
    if (x.searches === undefined) return `${day}: didn't run. ${errors[0] ?? ''}`;
    let line = `${day}: ${x.searches} searches, ${x.pagesChecked ?? 0} pages read, ${x.found ?? 0} matches`;
    if (x.newLikely) line += `, ${x.newLikely} new likely ${x.newLikely === 1 ? 'copy' : 'copies'}`;
    if (errors.length) line += `. ${errors.length === 1 ? 'One problem' : `${errors.length} problems`}: ${errors[0]}`;
    return line;
  }

  function findingCard(f) {
    const card = el('article', { class: `card finding ${f.level}${DONE.includes(f.status) ? ' done' : ''}` });
    const status = el('select', { 'aria-label': 'Status', onchange: async () => { try { await api(`/findings/${f.id}`, { method: 'PUT', body: { status: status.value } }); await load(); } catch (e) { toast(e.message); } } },
      Object.entries(STATUS).map(([k, v]) => el('option', { value: k, text: v, selected: k === f.status })));
    const notes = el('textarea', { class: 'notes', rows: 1, placeholder: 'Notes, like who you sent it to', 'aria-label': 'Notes', value: f.notes || '' });
    notes.addEventListener('change', () => api(`/findings/${f.id}`, { method: 'PUT', body: { notes: notes.value } }).then(() => toast('Note saved.'), (e) => toast(e.message)));
    card.append(
      el('div', { class: 'f-head' },
        el('div', {}, el('div', { class: 'f-site mono', text: f.domain }), el('div', { class: 'f-title', text: f.title || f.url })),
        el('span', { class: `badge ${f.level}`, text: f.level === 'likely' ? `Likely copy · ${f.score}` : `Possible · ${f.score}` })),
      el('ul', { class: 'reasons' }, f.reasons.map((r) => el('li', { text: r }))),
      f.advice ? el('p', { class: 'advice', text: f.advice }) : null,
      el('div', { class: 'f-meta', text: `First seen ${when(f.firstSeen)}, last seen ${when(f.lastSeen)}${f.platform ? `. Runs on ${f.platform}` : ''}${f.price ? `. Price ${f.price}` : ''}${f.evidence ? '. A copy of the page is saved' : ''}.` }),
      el('div', { class: 'f-actions' },
        status,
        el('a', { class: 'btn small', href: f.url, target: '_blank', rel: 'noopener noreferrer', text: 'Open the page' }),
        el('button', { class: 'btn small', type: 'button', onclick: () => openNotice(f), text: 'Prepare a notice' }),
        el('button', { class: 'btn small', type: 'button', onclick: async () => { try { const r = await api(`/findings/${f.id}/recheck`, { method: 'POST' }); toast(r.gone ? 'The page is gone. Marked as taken down.' : 'The page is still up.'); await load(); } catch (e) { toast(e.message); } }, text: 'Check again' }),
        f.evidence && !DEMO ? el('a', { class: 'btn small', href: new URL(`api/findings/${f.id}/evidence`, ROOT).href, text: 'Download the saved copy' }) : null),
      notes);
    return card;
  }

  // ----- notices -----
  async function openNotice(f, kind = 'copyright') {
    noticeFor = f;
    for (const r of document.querySelectorAll('input[name=kind]')) r.checked = r.value === kind;
    $('notice-where').replaceChildren(el('span', { class: 'mute', text: 'Looking up who runs this site…' }));
    $('notice-text').value = '';
    if (!$('notice').open) $('notice').showModal();
    try {
      const n = await api(`/findings/${f.id}/notice`, { method: 'POST', body: { kind } });
      const c = n.contacts;
      $('notice-where').replaceChildren(
        n.advice ? el('div', {}, el('b', { text: 'Where to report it: ' }), n.advice) : null,
        c.registrar || c.registrarAbuse ? el('div', {}, el('b', { text: 'Domain registrar: ' }), `${c.registrar || 'unknown'}${c.registrarAbuse ? `, abuse contact ${c.registrarAbuse}` : ''}`) : null,
        c.host || c.hostAbuse ? el('div', {}, el('b', { text: 'Hosting company: ' }), `${c.host || 'unknown'}${c.hostAbuse ? `, abuse contact ${c.hostAbuse}` : ''}`) : null,
        !n.advice && !c.registrarAbuse && !c.hostAbuse ? el('div', { text: 'Ferret couldn\'t find a contact for this site. Look for a contact or legal page on the site itself.' }) : null,
        el('div', { class: 'mute', text: 'Contacts come from public registration records and can be out of date. Check them before you send.' }));
      $('notice-text').value = n.notice;
    } catch (e) { $('notice-where').replaceChildren(el('span', { class: 'error', text: e.message })); }
  }
  for (const r of document.querySelectorAll('input[name=kind]')) r.addEventListener('change', () => noticeFor && openNotice(noticeFor, r.value));
  $('notice-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('notice-text').value); toast('Copied. Fill in anything in [brackets] before you send it.'); } catch { $('notice-text').select(); toast('Select all and copy it yourself.'); }
  });
  $('notice-sent').addEventListener('click', async () => {
    if (!noticeFor) return;
    try { await api(`/findings/${noticeFor.id}`, { method: 'PUT', body: { status: 'notice-sent' } }); $('notice').close(); await load(); } catch (e) { toast(e.message); }
  });

  // ----- products -----
  const photoUrl = (p) => (DEMO ? new URL(`demo/${p.demoPhoto}`, ROOT).href : new URL(`api/products/${p.id}/photo?t=${encodeURIComponent(p.photo.at)}`, ROOT).href);
  function renderProducts() {
    const list = $('product-list');
    list.replaceChildren();
    if (!state.products.length) list.append(el('div', { class: 'card empty', text: 'No products yet.' }));
    for (const p of state.products) {
      list.append(el('div', { class: 'card product' },
        p.photo ? el('img', { src: photoUrl(p), alt: '' }) : el('div', { class: 'nophoto', text: 'No photo' }),
        el('div', {},
          el('h3', { text: p.name }),
          p.phrase ? el('p', { class: 'quiet', text: `"${p.phrase}"` }) : null,
          p.url ? el('p', { class: 'mute mono', text: p.url }) : null,
          el('div', { class: 'row' },
            el('button', { class: 'btn small', type: 'button', text: 'Edit', onclick: () => editProduct(p) }),
            el('button', { class: 'btn small', type: 'button', text: 'Remove', onclick: async () => { if (!confirm(`Stop watching ${p.name}?`)) return; try { await api(`/products/${p.id}`, { method: 'DELETE' }); await load(); } catch (e) { toast(e.message); } } })))));
    }
  }
  function editProduct(p) {
    const f = $('product-form');
    f.elements.id.value = p?.id ?? ''; f.elements.name.value = p?.name ?? ''; f.elements.phrase.value = p?.phrase ?? ''; f.elements.url.value = p?.url ?? ''; f.elements.photo.value = '';
    $('product-form-title').textContent = p ? `Edit ${p.name}` : 'Add a product';
    $('product-cancel').hidden = !p;
    showError('product-error');
    if (p) f.scrollIntoView({ behavior: 'smooth' });
  }
  $('product-cancel').addEventListener('click', () => editProduct(null));
  $('product-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = { name: f.elements.name.value, phrase: f.elements.phrase.value, url: f.elements.url.value };
    showError('product-error');
    try {
      const { product } = f.elements.id.value ? await api(`/products/${f.elements.id.value}`, { method: 'PUT', body }) : await api('/products', { method: 'POST', body });
      const file = f.elements.photo.files[0];
      if (file && !DEMO) await api(`/products/${product.id}/photo`, { method: 'PUT', raw: file, type: file.type });
      editProduct(null);
      toast('Saved. Ferret will look for it in the next scan.');
      await load();
    } catch (err) { showError('product-error', err.message); }
  });

  // ----- brand -----
  function renderBrand() {
    const f = $('brand-form');
    const b = state.brand;
    f.elements.name.value = b.name; f.elements.trademark.value = b.trademark;
    f.elements.domains.value = b.domains.join('\n'); f.elements.phrases.value = b.phrases.join('\n'); f.elements.excludes.value = b.excludes.join('\n');
    for (const k of ['name', 'email', 'address', 'phone']) f.elements[`c-${k}`].value = b.contact[k] ?? '';
  }
  $('brand-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    showError('brand-error');
    try {
      await api('/brand', { method: 'PUT', body: { name: f.elements.name.value, trademark: f.elements.trademark.value, domains: lines(f.elements.domains.value), phrases: lines(f.elements.phrases.value), excludes: lines(f.elements.excludes.value), contact: Object.fromEntries(['name', 'email', 'address', 'phone'].map((k) => [k, f.elements[`c-${k}`].value])) } });
      toast('Saved.');
      await load();
    } catch (err) { showError('brand-error', err.message); }
  });

  // ----- settings -----
  function renderSettings() {
    const f = $('settings-form');
    const s = state.settings;
    f.elements.service.value = s.service; f.elements.monthlySearches.value = s.monthlySearches; f.elements.schedule.value = s.schedule; f.elements.alertUrl.value = s.alertUrl;
    f.elements.key.value = '';
    f.elements.key.placeholder = s.keySet ? 'Saved. Type a new key to replace it.' : 'Paste your key';
    f.elements.key.disabled = s.keyFromServer;
    $('key-hint').textContent = s.keyFromServer ? 'Set on the server with FERRET_SEARCH_KEY.' : 'Kept on your server and never shown again.';
    $('usage').textContent = `${s.searchesLeft} of ${s.monthlySearches} searches left this month.`;
  }
  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    showError('settings-error');
    try {
      await api('/settings', { method: 'PUT', body: { search: { service: f.elements.service.value, key: f.elements.key.value }, monthlySearches: Number(f.elements.monthlySearches.value), schedule: f.elements.schedule.value, alertUrl: f.elements.alertUrl.value } });
      toast('Saved.');
      await load();
    } catch (err) { showError('settings-error', err.message); }
  });

  // ----- the demo: answers from demo.json, kept in memory -----
  async function demoApi(path, method, body) {
    const d = demo;
    const find = (id) => d.findings.find((f) => f.id === id);
    let m;
    await new Promise((r) => setTimeout(r, 120));
    if (path === '/state') return d;
    if (path === '/scan') {
      d.scanning = { step: 'Searching for "Vitamin C Serum" -site:glowlab.example' };
      setTimeout(() => { d.scanning = { step: 'Reading pages and comparing photos' }; }, 1500);
      setTimeout(() => { d.scanning = null; d.scans.unshift({ startedAt: new Date().toISOString(), searches: 9, pagesChecked: 31, found: d.findings.length, newLikely: 0, errors: [] }); }, 3500);
      return { scanning: d.scanning };
    }
    if ((m = /^\/findings\/(\w+)$/.exec(path))) { const f = find(m[1]); Object.assign(f, body); return { finding: f }; }
    if ((m = /^\/findings\/(\w+)\/notice$/.exec(path))) { const f = find(m[1]); return { ...d.notices[f.id] ?? d.notices.default, notice: (d.notices[f.id] ?? d.notices.default)[body.kind] }; }
    if ((m = /^\/findings\/(\w+)\/recheck$/.exec(path))) { const f = find(m[1]); return { finding: f, gone: f.status === 'gone' }; }
    if (path === '/products' && method === 'POST') { const p = { id: Math.random().toString(16).slice(2, 14), ...body, photo: null }; d.products.push(p); return { product: p }; }
    if ((m = /^\/products\/(\w+)$/.exec(path))) {
      if (method === 'DELETE') { d.products = d.products.filter((p) => p.id !== m[1]); return { ok: true }; }
      const p = d.products.find((x) => x.id === m[1]); Object.assign(p, body); return { product: p };
    }
    if (path === '/brand') { Object.assign(d.brand, body); return { brand: d.brand }; }
    if (path === '/settings') { Object.assign(d.settings, { ...body, service: body.search.service, keySet: true }); delete d.settings.search; return { ok: true }; }
    throw new Error('Not in the demo.');
  }

  load();
})();
