// Runs Ferret.
//   /app/    the dashboard: findings, products, brand and settings
// Settings:
//   PORT, HOST             where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   FERRET_PASSWORD        the dashboard password (needed when not on your own computer)
//   FERRET_SEARCH_KEY      your Brave Search or SerpApi key (or enter it in Settings)
//   FERRET_SEARCH_SERVICE  brave or serpapi (or choose in Settings)
//   FERRET_DATA_DIR        where everything is kept (default ./data)
//   FERRET_TRUST_PROXY     set to 1 behind a proxy such as Render's
//   FERRET_SECRET          signs sign-in cookies (made and kept in the data folder if not set)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import dns from 'node:dns';
import { fileURLToPath } from 'node:url';
import { Store, InputError } from './src/store.js';
import { makeFetcher } from './src/page.js';
import { hashPhoto, canComparePhotos } from './src/photos.js';
import { searchWeb, SERVICES } from './src/search.js';
import { runScan, LIKELY } from './src/scan.js';
import { contactsFor, platformAdvice, draftNotice } from './src/takedown.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
const DAY = 86400e3;
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'demo', 'logo.svg', 'favicon.svg'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), fetch: doFetch = fetch, resolve, hosts, schedule = true } = {}) {
  const dir = dataDir ?? env.FERRET_DATA_DIR ?? path.join(here, 'data');
  const store = new Store(dir, { now });
  const password = env.FERRET_PASSWORD || '';
  const trustProxy = env.FERRET_TRUST_PROXY === '1';
  const auth = sessions(loadSecret(env, dir), { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const allowPrivate = env.FERRET_ALLOW_PRIVATE === '1';
  const getPage = makeFetcher({ allowPrivate, hosts });
  const getImage = makeFetcher({ allowPrivate, hosts, maxBytes: 6 * 1048576 });
  const lookup = resolve ?? ((d) => dns.promises.resolve4(d));
  const search = () => ({ service: env.FERRET_SEARCH_SERVICE || store.config.search.service, key: env.FERRET_SEARCH_KEY || store.config.search.key });
  let scanning = null; // {startedAt, step}

  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const remoteOf = (req) => (trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress);
  const isAdmin = (req) => {
    const s = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (s?.who === 'admin' && password && s.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readBody(req, max = 200000) {
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > max) throw new InputError('That\'s too big.'); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  async function readJson(req) {
    const b = await readBody(req);
    try { return JSON.parse(b.toString('utf8') || '{}'); } catch { throw new InputError("The request isn't valid JSON."); }
  }

  /** Reads a picture from the web and hashes it, or null if it isn't a picture. */
  async function hashImage(url) {
    const r = await getImage(url);
    if (r.status >= 400 || !/^image\//.test(r.type) || /svg/.test(r.type) || r.body.length < 200) return null;
    return hashPhoto(r.body);
  }

  async function alert(findings) {
    const url = store.config.alertUrl;
    if (!url || !findings.length) return;
    const text = `Ferret found ${findings.length} likely ${findings.length === 1 ? 'copy' : 'copies'} of ${store.brand.name || 'your products'}:\n${findings.slice(0, 10).map((f) => `• ${f.domain}: ${f.reasons[0] ?? ''}`).join('\n')}`;
    try { await doFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(15e3) }); } catch (e) { log(`Couldn't send the alert: ${e.message}`); }
  }

  /** Runs one scan. Only one runs at a time. */
  async function scan({ by = 'you' } = {}) {
    if (scanning) throw new InputError('A scan is already running.');
    const s = search();
    if (!s.key) throw new InputError(`Add your ${SERVICES[s.service]?.name ?? 'search'} key in Settings first.`);
    if (!store.brand.domains.length) throw new InputError('Add your own website under Brand first, so Ferret can leave it out.');
    if (!store.products.length && !store.brand.phrases.length) throw new InputError('Add a product, or a sentence from your website, so Ferret knows what to look for.');
    scanning = { startedAt: store.iso(), step: 'Starting' };
    const record = { id: crypto.randomBytes(6).toString('hex'), startedAt: scanning.startedAt, by };
    try {
      const photos = await canComparePhotos();
      const out = await runScan({
        brand: store.brand,
        products: store.products,
        deps: {
          searchesLeft: store.searchesLeft(),
          search: async (query) => { store.usage.searches++; store.save(); return searchWeb({ ...s, query, fetch: doFetch, base: env.FERRET_SEARCH_BASE || undefined }); },
          fetchPage: getPage,
          hashImage: photos ? hashImage : null,
          resolve: lookup,
        },
        onProgress: (step) => { scanning.step = step; },
      });
      const fresh = [];
      for (const f of out.findings) { const [rec, isNew] = store.record(f); if (isNew && rec.level === 'likely') fresh.push(rec); }
      Object.assign(record, { finishedAt: store.iso(), searches: out.searches, pagesChecked: out.candidates, found: out.findings.length, newLikely: fresh.length, errors: out.errors.slice(0, 20), photos });
      store.scans.unshift(record);
      store.scans = store.scans.slice(0, 100);
      store.save();
      await alert(fresh);
      return record;
    } catch (e) {
      Object.assign(record, { finishedAt: store.iso(), errors: [e.message] });
      store.scans.unshift(record);
      store.save();
      throw e;
    } finally { scanning = null; }
  }

  // Scheduled scans: checked every hour.
  const tick = () => {
    const every = { daily: DAY, weekly: 7 * DAY }[store.config.schedule];
    if (!every || scanning || !search().key || !store.brand.domains.length) return;
    const last = store.scans.find((x) => x.by === 'schedule' || x.by === 'you');
    if (last && now() - Date.parse(last.startedAt) < every - 3600e3) return;
    scan({ by: 'schedule' }).catch((e) => log(`Scheduled scan: ${e.message}`));
  };
  const timer = schedule ? setInterval(tick, 3600e3) : null;
  if (timer) timer.unref();

  const publicFinding = (f) => ({ ...f, advice: platformAdvice(f.platform), evidenceCount: store.evidenceFiles(f.id).length });

  async function api(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    let m;
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-ferret'] !== '1') return send(res, 403, { error: 'Sign in from the dashboard.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req);
      if (!password || !sameText(String(b.password ?? ''), password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set FERRET_PASSWORD to sign in from another computer.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('admin', version), { secure: trustProxy || req.socket.encrypted }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!isAdmin(req)) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && req.headers['x-ferret'] !== '1') return send(res, 403, { error: 'Changes must come from the dashboard.' });

    if (route === '/api/state' && method === 'GET') {
      const s = search();
      return send(res, 200, {
        brand: store.brand,
        products: store.products,
        findings: store.findings.map(publicFinding),
        scans: store.scans.slice(0, 20),
        scanning,
        settings: { service: s.service, keySet: Boolean(s.key), keyFromServer: Boolean(env.FERRET_SEARCH_KEY), alertUrl: store.config.alertUrl, schedule: store.config.schedule, monthlySearches: store.config.monthlySearches, searchesLeft: store.searchesLeft() },
        photos: await canComparePhotos(),
        setup: { passwordSet: Boolean(password) },
      });
    }
    if (route === '/api/settings' && method === 'PUT') { store.setSettings(await readJson(req)); return send(res, 200, { ok: true }); }
    if (route === '/api/brand' && method === 'PUT') return send(res, 200, { brand: store.setBrand(await readJson(req)) });
    if (route === '/api/products' && method === 'POST') return send(res, 201, { product: store.addProduct(await readJson(req)) });
    if ((m = /^\/api\/products\/([a-f0-9]{12})$/.exec(route))) {
      if (method === 'PUT') { const p = store.updateProduct(m[1], await readJson(req)); return p ? send(res, 200, { product: p }) : send(res, 404, { error: 'That product isn\'t here.' }); }
      if (method === 'DELETE') return store.removeProduct(m[1]) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'That product isn\'t here.' });
    }
    if ((m = /^\/api\/products\/([a-f0-9]{12})\/photo$/.exec(route))) {
      const p = store.product(m[1]);
      if (!p) return send(res, 404, { error: 'That product isn\'t here.' });
      if (method === 'GET') {
        if (!p.photo) return send(res, 404, { error: 'No photo yet.' });
        res.writeHead(200, { 'Content-Type': p.photo.type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return fs.createReadStream(store.photoPath(p.id)).pipe(res);
      }
      if (method === 'DELETE') return send(res, 200, { product: store.setPhoto(p.id, null) });
      if (method === 'PUT') {
        const type = String(req.headers['content-type'] ?? '').split(';')[0].trim();
        if (!IMAGE_TYPES[type]) throw new InputError('Use a JPEG, PNG, WebP or GIF photo.');
        if (!(await canComparePhotos())) throw new InputError('Photo matching needs ffmpeg on the server. Install it (or use the Docker image, which has it) and try again.');
        const data = await readBody(req, 12 * 1048576);
        let hashes;
        try { hashes = await hashPhoto(data); } catch { throw new InputError('Ferret couldn\'t read that photo. Try saving it as a JPEG or PNG.'); }
        return send(res, 200, { product: store.setPhoto(p.id, data, type, hashes) });
      }
    }
    if (route === '/api/scan' && method === 'POST') {
      if (scanning) return send(res, 409, { error: 'A scan is already running.' });
      const started = scan({ by: 'you' });
      started.catch((e) => { if (!(e instanceof InputError)) log(e); });
      // Answer straight away with any problem that stops the scan starting; otherwise it runs in the background.
      const early = await Promise.race([started.then(() => null, (e) => e), new Promise((r) => setTimeout(() => r(null), 50))]);
      if (early instanceof InputError) return send(res, 400, { error: early.message });
      return send(res, 202, { scanning: scanning ?? { step: 'Finished' } });
    }
    if ((m = /^\/api\/findings\/([a-f0-9]{12})$/.exec(route)) && method === 'PUT') {
      const f = store.setFinding(m[1], await readJson(req));
      return f ? send(res, 200, { finding: publicFinding(f) }) : send(res, 404, { error: 'That finding isn\'t here.' });
    }
    if ((m = /^\/api\/findings\/([a-f0-9]{12})\/notice$/.exec(route)) && method === 'POST') {
      const f = store.finding(m[1]);
      if (!f) return send(res, 404, { error: 'That finding isn\'t here.' });
      const b = await readJson(req);
      const kind = b.kind === 'trademark' ? 'trademark' : 'copyright';
      if (!f.contacts || b.refresh) {
        f.contacts = f.marketplace ? { registrar: '', registrarAbuse: '', host: '', hostAbuse: '', ip: '' } : await contactsFor(f.domain, { fetch: doFetch, base: env.FERRET_RDAP_BASE || undefined, resolve: lookup });
        store.save();
      }
      const product = (f.photo && store.product(f.photo.productId)) || store.products.find((p) => f.title?.toLowerCase().includes(p.name.toLowerCase())) || null;
      return send(res, 200, { kind, contacts: f.contacts, advice: f.marketplace ? `This is a listing on ${f.platform}. Marketplaces take reports through their own forms for rights owners; search "${f.platform} report intellectual property" and paste in the notice.` : platformAdvice(f.platform), notice: draftNotice({ kind, brand: store.brand, finding: f, product, contact: store.brand.contact }) });
    }
    if ((m = /^\/api\/findings\/([a-f0-9]{12})\/recheck$/.exec(route)) && method === 'POST') {
      const f = store.finding(m[1]);
      if (!f) return send(res, 404, { error: 'That finding isn\'t here.' });
      let gone = false;
      try { const r = await getPage(f.url); gone = r.status === 404 || r.status === 410; if (!gone && r.status < 400) store.record({ ...f, html: r.body.toString('utf8') }); } catch { gone = false; }
      if (gone) f.status = 'gone';
      f.checkedAt = store.iso();
      store.save();
      return send(res, 200, { finding: publicFinding(f), gone });
    }
    if ((m = /^\/api\/findings\/([a-f0-9]{12})\/evidence$/.exec(route)) && method === 'GET') {
      const files = store.evidenceFiles(m[1]);
      if (!files.length) return send(res, 404, { error: 'No saved copy of that page.' });
      const name = files.at(-1);
      // Sent as plain text, as a download, so the copied page never runs in your browser.
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="ferret-evidence-${name.replace(/\.html$/, '')}.html.txt"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return fs.createReadStream(path.join(dir, 'evidence', name)).pipe(res);
    }
    if (route === '/api/findings.csv' && method === 'GET') {
      const q = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`;
      const rows = [['Address', 'Site', 'Score', 'Why', 'Status', 'Platform', 'First seen', 'Last seen', 'Page copy saved (SHA-256)', 'Notes'].map(q).join(',')];
      for (const f of store.findings) rows.push([f.url, f.domain, f.score, f.reasons.join('; '), f.status, f.platform, f.firstSeen, f.lastSeen, f.evidence?.sha256, f.notes].map(q).join(','));
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="ferret-findings-${store.iso().slice(0, 10)}.csv"`, 'Cache-Control': 'no-store' });
      return res.end(`\uFEFF${rows.join('\r\n')}\r\n`);
    }
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? 400 : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      send(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  server.on('close', () => clearInterval(timer));
  Object.assign(server, { store, password, scan, isScanning: () => Boolean(scanning) });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', async () => {
    console.log(`Ferret is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No FERRET_PASSWORD set, so the dashboard only works from this computer.');
    if (!(await canComparePhotos())) console.log('  ffmpeg isn\'t installed, so Ferret will search by words only. Install ffmpeg to match photos.');
  });
  process.on('SIGTERM', () => process.exit(0));
  process.on('SIGINT', () => process.exit(0));
}
